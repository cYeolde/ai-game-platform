# Museplay 系统架构与设计文档

本文档对照[面试作业](../面试作业.md)的 7 项核心系统设计问题，以当前仓库已落地代码、SQL 迁移（`001`–`012`）和实测验证为依据，完整说明 Museplay 的总体架构、核心接口、数据模型、Multi-Agent 编排与架构取舍、远端产物协议、安全设计、OAuth 接入、失败恢复、可观测性与已知问题。

## 1. 总体架构与核心接口

```mermaid
flowchart LR
  Browser["浏览器 · 欢迎页 / 发现 / 游玩 / Studio / 账号"] --> Web["Web · React + Vite + Nginx (:5173)"]
  Web -->|"同源 /api 代理"| API["API · Fastify + Zod (api:3000)"]
  API --> PG[("PostgreSQL 17")]
  API -->|"S3_UPLOAD_* (仅 uploads/*)"| MinIO[("MinIO 私有桶")]
  API -->|"PKCE + state 回调"| GitHub["GitHub OAuth (已接通)"]
  API -->|"DNS MX 预检 + SMTP 验证码"| SMTP["SMTP 邮件服务"]

  Worker["Worker · 独立 Node 进程"] -->|"FOR UPDATE SKIP LOCKED + 租约"| PG
  Worker -->|"S3_WORKER_* (读 uploads/* 写 games/*)"| MinIO
  Worker -->|"Responses API (Planner/Coder/Patcher)"| Model["模型服务 (gpt-6.2-sol)"]
  Worker -->|"Unix Socket (无外网隔离)"| Smoke["Smoke 容器 (network_mode: none)"]

  Browser -->|"manifest / cover / sandbox iframe"| Runtime["Runtime · 独立运行域 (127.0.0.1:8081)"]
  Runtime -->|"校验发布指针或预览凭证"| PG
  Runtime -->|"S3_RUNTIME_* (只读 games/*)"| MinIO

  Init["init · 迁移 001–012 与样例导入"] --> PG
  Init --> MinIO
  Access["minio-runtime-access · 配置 3 组最小权限"] --> MinIO
```

### 服务边界与部署拓扑

| 服务 | 入口 | 核心职责 |
| --- | --- | --- |
| `web` | `http://localhost:5173` | 托管 React SPA 静态构建产物；通过 Nginx 同源反向代理 `/api` 至 `api:3000`，并覆写转发客户端地址。 |
| `api` | Compose 内网 `api:3000` | 账号会话、GitHub OAuth、图片素材上传与鉴权、草稿与作品管理、异步任务入队/轮询/历史/重试、预览签发与确认、版本发布与回滚、发现搜索分页、点赞收藏与 Play 埋点。 |
| `worker` | 无监听端口 | 独立异步进程，通过 PostgreSQL 行锁与租约领取生成任务，执行自研 Typed StateGraph 编排、Acorn AST 静态校验、调用独立 Smoke 服务、打包并逐文件回读上传至 MinIO。 |
| `smoke` | 共享 Unix Socket (`/app/smoke-ipc`) | 独立无网容器（`network_mode: none`、`read_only: true`、`cap_drop: [ALL]`、`mem_limit: 256m`、`pids_limit: 64`），在限时子进程与受限 Canvas 上对通过 AST 的脚本执行多帧、键盘与指针冒烟测试。 |
| `runtime` | `http://127.0.0.1:8081` | 与 Web 不同主机名的独立运行域 HTTP 服务，校验公开版本指针（含 10 分钟旧版宽限）或短期预览签名后，从私有 MinIO 桶读取对象并下发严格 CSP、禁缓存与 MIME 头。 |
| `postgres` / `minio` | 仅 Compose 内网 | 持久化关系型元数据、任务/检查点/事件/埋点，以及私有对象存储（AWS S3 SDK，可配置切换阿里云 OSS）。 |
| `init` / `minio-runtime-access` | 一次性初始化任务 | 以 PostgreSQL advisory lock 串行执行 `001`–`012` 迁移与 3 个基线样例导入（SHA-256 校验），随后自动创建 API/Worker/Runtime 三组最小权限 MinIO 凭据。 |

### 核心接口一览

| 分组 | 端点 | 职责与边界 |
| --- | --- | --- |
| 认证与 OAuth | `POST /api/auth/email-codes`、`POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/session`、`POST /api/auth/logout`<br>`GET /api/auth/providers`、`GET /api/auth/account`<br>`GET /api/auth/oauth/github`、`GET /api/auth/oauth/github/callback`<br>`POST /api/auth/oauth/github/link-start`、`DELETE /api/auth/oauth/github` | 注册前执行 DNS MX 预检与通用 SMTP 6 位验证码校验（未配置返回 `503 EMAIL_NOT_CONFIGURED`，不静默降级）；邮箱规范化与 scrypt 密码哈希、7 天 `HttpOnly; SameSite=Strict` 服务端会话 Cookie；GitHub OAuth（PKCE S256 + `SameSite=Lax` 浏览器绑定 Cookie + 密码复核绑定/解绑 + 会话轮换）。 |
| 发现与游玩 | `GET /api/games`、`GET /api/games/:slug`<br>`GET /api/discover?cursor=&limit=&q=&tag=`<br>`POST /api/play-events` | 读取已发布 `ready` 版本卡片/详情（含 `playCount`、`likeCount` 与仍公开源作品的 `remixedFrom`）；支持转义关键词搜索、服务端标签筛选、键集分页与 `availableTags`；接收同源访客 4 类 Play 事件（进程内限流 + 会话幂等去重）。 |
| 互动与收藏 | `GET /api/me/game-interactions?gameIds=…`<br>`PUT / DELETE /api/games/:gameId/like`<br>`PUT / DELETE /api/games/:gameId/bookmark`<br>`GET /api/me/bookmarks?cursor=` | 登录态幂等点赞/收藏与个人收藏游标分页，过滤已撤下作品；写操作校验同源来源、会话与作品公开状态并在游戏行锁内与下架串行。 |
| 素材管理 | `POST /api/assets`、`GET /api/assets/:assetId` | 仅接受单张 PNG/JPEG/WebP（≤5 MiB、≤4096 px），经 `sharp` 完整解码重编码并计算 SHA-256 后写入 `uploads/{userId}/{assetId}.{ext}`；读取严格校验作者归属并禁缓存。 |
| 草稿与作品 | `POST /api/studio/drafts`、`GET / PATCH / DELETE /api/studio/drafts/:gameId`<br>`GET /api/studio/works?tab=&cursor=` | 同一事务创建作品与草稿，按 `revision` 乐观锁防并发覆盖（冲突返回 `409`）；删除草稿校验未公开且无 Remix 衍生引用后原子级联清理；作品列表按草稿/已发布分页返回。 |
| 生成与版本历史 | `POST /api/jobs`、`GET /api/jobs/:id`、`POST /api/jobs/:id/retry`<br>`GET /api/games/:gameId/versions`、`GET /api/games/:gameId/jobs` | 支持 `create`、`iterate`、`remix` 三种模式、`Idempotency-Key` 幂等与账号行锁配额（单账号并发 ≤2、每小时 ≤10）；版本列表通过 PostgreSQL 递归 CTE 沿 `parent_version_id` 与 `asset_policy` 解析各版实际生效附图（不向跨作者泄漏私有素材 ID）。 |
| 预览与发布 | `GET /api/games/:gameId/versions/:versionId/preview`<br>`POST /api/games/:gameId/versions/:versionId/preview/confirm`<br>`POST /api/games/:gameId/publish` | 为作者当前会话签发 10 分钟短期预览地址；前端收到沙箱 iframe `ready`（带图版另需 `asset-drawn`）后提交确认；发布在游戏行锁事务中校验所有权、当前会话有效预览确认与 `create` 首次发布草稿修订一致性，原子切换 `published_version_id` 并为旧线上版写入 `superseded_at`。 |
| 独立运行域 | `GET /games/:gameId/versions/:versionId/*`<br>`GET /preview/:token/games/:gameId/versions/:versionId/*` | 校验 UUID、允许文件白名单、公开指针（含 10 分钟旧版宽限）或 HMAC 预览签名 + 活跃会话，按版本前缀从 MinIO 读取并返回严格 CSP/MIME 响应。 |

## 2. 数据模型

当前数据库经过 12 个版本化 SQL 迁移（`db/migrations/001_published_games.sql` 至 `012_email_verification.sql`），以 PostgreSQL 外键、复合外键、行锁与触发器保障状态一致性。

```mermaid
erDiagram
  users ||--o{ sessions : "has"
  users ||--o{ oauth_accounts : "binds"
  users ||--o{ oauth_states : "initiates"
  email_verification_codes }o..o| users : "verifies_email"
  users ||--o{ assets : "uploads"
  users ||--o{ games : "authors"
  games ||--o| game_drafts : "has_draft"
  games ||--o{ game_versions : "contains"
  games ||--o{ generation_jobs : "runs"
  game_versions ||--o{ game_versions : "parent_version"
  game_versions ||--o{ games : "remixed_from"
  generation_jobs ||--o| generation_checkpoints : "persists"
  generation_jobs ||--o{ generation_package_attempts : "uploads"
  generation_jobs ||--o{ agent_events : "logs"
  game_versions ||--o{ preview_grants : "authorizes"
  games ||--o{ play_events : "records"
  users ||--o{ game_likes : "likes"
  games ||--o{ game_likes : "liked_by"
  users ||--o{ game_bookmarks : "bookmarks"
  games ||--o{ game_bookmarks : "bookmarked_by"
```

| 数据表 | 关键字段与完整性约束 |
| --- | --- |
| `users`、`sessions`、`email_verification_codes` | 规范化小写邮箱唯一、`password_hash`（OAuth 纯建档可空）、`email_verified_at`、`display_name`；`sessions` 存 `token_hash`（SHA-256）与过期时间，退出即删除；`email_verification_codes` 存盐值与 SHA-256 验证码摘要、过期时间、重试计数与原子消费时间。 |
| `oauth_accounts`、`oauth_states` | `oauth_accounts` 设 `(provider, provider_user_id)` 与 `(user_id, provider)` 双唯一约束；`oauth_states` 存 `state_hash`、`browser_binding_hash`、PKCE `code_verifier`、`return_to`，绑定态外键关联 `sessions(token_hash) ON DELETE CASCADE`，回调单次原子消费。 |
| `assets` | `id`、`user_id`、`object_key`、`media_type`、`byte_size`、`width`、`height`、`sha256`；复合外键保证草稿与任务仅引用本人素材。 |
| `games` | `author_id`、`slug` 唯一、`published_version_id`、`published_at`、`publication_revision`、`remixed_from_version_id`；复合外键 `(id, published_version_id) → game_versions(game_id, id)` 防止跨作品错指。 |
| `game_versions` | `game_id`、`version_number`（由触发器在作品行锁下自增）、`parent_version_id`、`source`（`seed`/`generation`）、`source_job_id`、`archived_source_job_id`、`status`（`ready`/`revoked`）、元信息（标题/简介/标签/玩法/主题色）、`cover_key`、`manifest_key`、`design_json`、`change_summary`、`source_sha256`、`superseded_at`、`revoked_at`/`revocation_reason`。 |
| `game_drafts` | `game_id` 主键、`user_id`、`prompt`、`asset_id`、`revision` 乐观锁、`updated_at`；确保创意与附图归属当前作者。 |
| `generation_jobs` | `user_id`、`game_id`、`mode`（`create`/`iterate`/`remix`）、`base_version_id`、`asset_policy`（`inherit`/`remove`/`replace`）、`prompt`/`asset_id`/`draft_revision` 快照、`status`（`pending`/`running`/`succeeded`/`failed`）、`step`、`attempts`、`claim_id`、`lease_expires_at`、`result_version_id`、`error_code`、`idempotency_key`。 |
| `generation_checkpoints`、`generation_package_attempts` | `generation_checkpoints` 持久化 `next_node`、`guard_decision`、`design`、`planning`、`candidate`、`diagnostics`、`validated_sha256`/`validator_version`、`smoke_sha256`/`smoke_version` 与 `repairs_reserved`（跨崩溃保留修复预算）；`generation_package_attempts` 登记每次上传候选前缀以供孤立对象对账。 |
| `agent_events` | `job_id`、`attempt`、`agent`、`step`、`event_type`、`summary`、`duration_ms`、`diagnostic_codes`、`model_name`、`input_tokens`、`output_tokens`、`created_at`。 |
| `preview_grants` | `token_hash`、`session_hash`、`game_id`、`version_id`、`expires_at`、`entry_served_at`、`confirmed_at`；绑定作者会话，退出级联失效。 |
| `play_events` | `play_session_id`、`game_id`、`version_id`、`event_type`（`load_start`/`load_ready`/`load_error`/`game_over`）、`duration_ms`、`error_code`；按 `(play_session_id, event_type)` 去重，建 `play_events_game_ready_idx` 部分索引支撑 `playCount` 实时聚合。 |
| `game_likes`、`game_bookmarks` | 联合主键 `(user_id, game_id)` 保证幂等，建 `game_likes_game_id_idx` 支撑 `likeCount` 聚合与收藏游标分页。 |

## 3. Multi-Agent 编排与架构取舍

### 声明式 Typed StateGraph 工作流

Worker 在 `apps/worker/src/state-graph.ts` 与 `apps/worker/src/generation.ts` 中运行自研声明式状态图，每个节点在 PostgreSQL `claim_id` fencing 下持久化检查点与事件，确保任何阶段中断后均可断点续跑且不超支修复预算。

```mermaid
flowchart TD
  Start([Worker 领取任务]) --> Guard["SafetyGuard<br/>前置规则检查"]
  Guard -->|拦截| FailBlock([failed: CONTENT_BLOCKED])
  Guard -->|通过| Input["Input 节点<br/>读 MinIO 素材 / 读可信基版源码"]
  Input -->|create| Planner["Planner Agent<br/>合规判定 + GameDesign (含 768px 附图)"]
  Input -->|iterate / remix| IterPlanner["IterationPlanner Agent<br/>合规判定 + 保留规则 + 变更清单 + GameDesign"]
  Planner -->|block| FailBlock
  IterPlanner -->|block| FailBlock
  Planner -->|allow| Coder["Coder Agent<br/>根据 GameDesign 与契约生成 game.js"]
  IterPlanner -->|allow| Patcher["Patcher Agent<br/>消费基版源码 + 变更计划输出完整候选与摘要"]
  Coder --> Static["Acorn AST Validator<br/>语法 / 白名单 / 绘图作用域 / 素材引用 / 40k 复杂度预算"]
  Patcher --> Static
  Static -->|拒绝: 返回至多 12 条行列诊断| Repair{"Repair 节点<br/>repairs_reserved < 2 ?"}
  Static -->|通过| Smoke["HeadlessSmokeTester<br/>无网容器 + 限时子进程 + 确定性键鼠/绘帧检测"]
  Smoke -->|拒绝: 返回运行期诊断| Repair
  Repair -->|是: 预留计数 +1 并回传源码与诊断| CoderOrPatcher["Coder / Patcher 修复"]
  CoderOrPatcher --> Static
  Repair -->|否: 耗尽 2 次预算| FailVal([failed: VALIDATION_FAILED])
  Smoke -->|通过| Pack["Packager & Uploader<br/>构建包 → 上传 MinIO → 逐文件 SHA-256 回读 → 事务提交 ready 版本"]
  Pack --> Done([succeeded])
```

### 各 Agent 分工与交接产物

| 角色 | 输入 | 强类型输出（Zod 校验） | 超时与约束 |
| --- | --- | --- | --- |
| `SafetyGuard` | 原始自然语言创意/修改指令 | 规则通过或 `CONTENT_BLOCKED` | 本地同步规则检查，阻断明显违规与注入模式。 |
| `Planner` / `IterationPlanner` | 创意文本、可选 768px WebP 缩略图与素材元信息；迭代/Remix 另附可信基版源码与原设计 | 判别联合体：`{ decision: 'block', reasonCode }` 或 `{ decision: 'allow', design, preservedRules?, changes? }` | Responses API `store: false`，超时 `45s`；图片缩略图仅发给规划阶段，降低编码阶段上下文膨胀。 |
| `Coder` / `Patcher` | 已校验的 `GameDesign`、`coderContract` 能力契约、已登记素材 ID；迭代另附基版源码；修复另附上次候选源码与完整 `diagnostics[]` | `Coder` 输出纯 JS `game.js`；`Patcher` 输出 `{ source, changeSummary }` | Responses API `store: false`，超时 `150s`；支持可选 `OPENAI_REASONING_EFFORT`。 |
| `Acorn AST Validator` | 候选 JS 源码 + 目标 `assetId` | 最多 12 条 `{ code, line, column, message }` 批量诊断，通过时绑定 `validated_sha256` 与 `validator_version` | 严格符号/成员/循环/嵌套/绘图作用域/素材调用白名单 + 40,000 加权 AST 节点复杂度预算。 |
| `HeadlessSmokeTester` | 通过 AST 的候选源码 + 素材尺寸元信息 | 运行期诊断列表（含帧号与场景），通过时绑定 `smoke_sha256` 与 `smoke_version` | 独立无网容器 + 限时子进程，检测初始化异常、更新异常、非有限坐标/状态、零有效绘制及附图未绘制。 |

### 架构选型与取舍（为何选择自研 Typed StateGraph + PostgreSQL 队列）

| 对比维度 | 当前自研方案（Typed StateGraph + PG 队列 + Responses 适配器） | LangGraph / CrewAI / AutoGen 等重型框架 | 单次黑盒 Prompt / 固定填表模板 |
| --- | --- | --- | --- |
| **持久化与崩溃恢复** | 检查点、修复预算、`claim_id` 租约 fencing 与 `agent_events` 全部在同一 PostgreSQL 事务内原子落库，无额外 Redis/Broker 运维负担。 | 引入独立 Checkpointer 适配层或 Python 微服务，跨语言维护与事务一致性成本高（48 小时内易失控）。 | 无阶段边界，中断即重来，无法展示真实 Agent 分工。 |
| **类型安全与确定性控制** | 与 API、Runtime 共享 TypeScript + Zod 4 契约；状态转移受静态 `edges` 白名单约束，杜绝无限循环和静默降级。 | 抽象层较厚，版本变动频繁，调试底层超时、错误码与原始 Token 用量链路更长。 | 无法表达真实自由创意，违反题面红线。 |
| **可观测性与验证** | 每个节点的耗时、诊断码、Token 用量直接落表供 UI 展示和 SQL 对账，单测可用纯函数注入模型替身验证所有边界。 | 往往依赖外部 SaaS 追踪平台，难以在本地一键 Compose 中离线复现。 | 缺乏结构化诊断与自动修复闭环。 |

**取舍结论**：本项目的编排拓扑清晰且强依赖「事务边界 + 确定性校验修复预算 + 跨重启恢复」，采用轻量、零外部编排依赖的自研 Typed StateGraph + PostgreSQL `SKIP LOCKED` 队列，在 48 小时内获得了最高的工程确定性、可测试性与单 Compose 栈可部署性。

## 4. 远端产物协议与 Runtime Shell 契约

- **对象存储路径协议**：每个版本独立存放在 `games/{gameId}/versions/{versionId}/`，包含 `manifest.json`、`index.html`、`runtime-shell.js`、`runtime.css`、`game.js`、封面（有用户图时经解码转码为 `cover.webp`；无图时用固定转义模板生成无脚本 `cover.svg`）以及 `assets/{assetId}.{ext}`。上传后 Worker 逐文件回读校验 MIME、长度与 SHA-256，全部通过才在数据库提交 `ready` 版本。
- **`manifest.json` 协议**：包含 `protocolVersion`、`gameId`、`versionId`、`entry`（`index.html`）、`title`、`instructions`、`cover` 及登记素材清单，仅允许同包受控相对路径。Web 父页在加载 iframe 前先校验独立运行域主机名、协议版本、游戏/版本 ID 与入口路径。
- **公开访问与旧版宽限**：公开列表与详情始终指向 `games.published_version_id`。版本迭代切换线上指针时，发布事务为原线上版本写入 `superseded_at`；Runtime 允许仍处于公开状态的作品继续读取被替代的 `ready` 旧版对象最多 **10 分钟**，避免在途玩家资源 404。维护者执行 `revoke-version` 撤销后立即返回 `404`。
- **短期预览协议**：`GET /api/games/:gameId/versions/:versionId/preview` 使用独立 `PREVIEW_SIGNING_KEY` 为作者当前会话签发 10 分钟有效的 `/preview/{token}/games/{gameId}/versions/{versionId}/manifest.json`。Runtime 逐文件验签并核验会话与版本均有效，记录 `entry_served_at`，禁缓存禁 Referrer，日志脱敏仅记对象键。
- **Canvas 2D Runtime Shell 契约**：
  - `defineGame({ init(config), update(state, dtMs, input), render(state, draw) })` 仅允许注册一次，三个回调均须同步。
  - `input` 提供归一化按键快照 `keys`、单帧边沿 `justPressed` 与 `pointer`（`x`、`y`、`down`、`justPressed`）。
  - `draw` 提供受限白名单方法：`clear`、`rect`、`circle`、`line`、`text`、`image`（仅接受 manifest 登记素材 ID）；Shell 持有真实 Canvas Context，每帧限制最多 2,048 次绘图调用与受控状态体积。
  - Shell 从 Runtime 注入的 `<meta name="game-web-origin">` 读取目标源，仅向该来源发送带随机会话值的 `ready`、`asset-drawn`、`runtime-error`、`game-over` 消息；父页严格校验 `event.origin === 'null'`、`event.source === iframe.contentWindow` 与 `session` 匹配。

## 5. 安全设计

| 安全面 | 落地防护机制 |
| --- | --- |
| **素材上传安全** | 仅白名单允许 PNG/JPEG/WebP、单文件 ≤5 MiB、边长 ≤4096 px；经 `sharp` 完整解码并重新编码清除畸形头/载荷，重命名为系统 UUID 键存入私有桶；禁用用户 SVG 上传。 |
| **提示词注入与内容审核** | 创意与基版源码均按 JSON 数据载荷传入并标记为不可信输入；`SafetyGuard` 前置规则拦截 + `Planner`/`IterationPlanner` 合并合规判定（阻断真实伤害、越权指令与密钥窃取，放行虚构街机战斗），拦截记录 `CONTENT_BLOCKED`；已发布作品支持维护者 `revoke-version` 即时下架并留存审计原因。 |
| **生成代码执行隔离（纵深防御）** | 第一层：**Acorn AST Validator** 拒绝 `fetch`/`XMLHttpRequest`/`WebSocket`/`eval`/`Function`/`window`/`document`/动态属性访问/原型链属性/模块导入，限制循环次数（≤128）、嵌套乘积（≤512）与 40,000 加权复杂度预算；第二层：**独立 Smoke 容器** 在 `network_mode: none`、`read_only: true`、`cap_drop: [ALL]`、`mem_limit: 256m`、`pids_limit: 64` 下限时实跑验证；第三层：**浏览器沙箱** 独立运行域（`127.0.0.1:8081`）+ `iframe sandbox="allow-scripts"` + 严格版本级 CSP（`default-src 'none'; connect-src 'none'; frame-ancestors http://localhost:5173; sandbox allow-scripts`）。 |
| **密钥与最小权限** | 真实 API Key、预览签名密钥与 OAuth 密钥仅通过服务端环境变量注入且永不进入前端包或运行包；MinIO 拆分为三组独立凭证：`S3_UPLOAD_*`（API 仅读写 `uploads/*`）、`S3_WORKER_*`（Worker 读 `uploads/*` 读写 `games/*`）、`S3_RUNTIME_*`（Runtime 仅读 `games/*`）；密码采用随机盐 `scrypt`，会话与预览凭证数据库仅存 SHA-256 摘要。 |
| **权限隔离与资源限额** | 草稿、素材、任务、版本历史与预览均在服务端按作者 `user_id` 校验；跨作者 Remix 仅允许访问源作品当前公开或曾公开的 `ready` 版本；`POST /api/jobs` 在用户行锁内限制并发 ≤2、每小时 ≤10；`POST /api/play-events` 校验同源来源并执行每客户端 120 次/分、每进程 6,000 次/分限流。 |
| **邮箱注册真实性与防刷** | 注册发码前校验 DNS MX（拒绝无 MX 与 RFC 7505 Null MX）；通过公网强制 TLS 的 SMTP 发送 6 位随机验证码并在库内仅存加盐 SHA-256 摘要；执行同邮箱 60 秒冷却、小时发码上限、单 IP 频控、5 次错码锁定与注册事务 `FOR UPDATE` 原子消费；未配置 SMTP 时严格返回 `503 EMAIL_NOT_CONFIGURED`，绝不静默跳过校验。 |

## 6. Google 与 GitHub OAuth 接入与设计

**当前接通状态**：**GitHub OAuth 已完整实现并实际接通**（在 `.env` 配置真实 `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET` 后即启用；未配置时 `GET /api/auth/providers` 显式返回 `enabled: false`，直访授权入口返回 `503 OAUTH_NOT_CONFIGURED`，不静默降级）。**Google OAuth 处于设计就绪态**，数据库约束（`provider IN ('github', 'google')`）、状态表与扩展接口已预留。

- **登录与绑定发起**：
  - 登录入口：`GET /api/auth/oauth/{provider}`；已登录绑定入口：`POST /api/auth/oauth/{provider}/link-start`（要求同源变更检查并通过 `scrypt` 重新校验本地密码证明控制权）。
  - 服务端生成 32 字节随机 `state`、32 字节浏览器绑定令牌与 PKCE S256（`code_verifier` / `code_challenge`），校验站内白名单 `return_to` 后写入 `oauth_states`（10 分钟过期）。浏览器绑定令牌通过 `oauth_binding`（`HttpOnly; SameSite=Lax; Path=/api/auth/oauth`）下发，避免跨站顶层重定向丢失 `SameSite=Strict` 业务 Cookie；绑定流程额外关联 `session_hash REFERENCES sessions(token_hash) ON DELETE CASCADE`，退出即自动作废。
- **回调验证与身份换取**：
  - `GET /api/auth/oauth/{provider}/callback` 统一清理 `oauth_binding` 并响应 `Cache-Control: no-store`、`Referrer-Policy: no-referrer`。
  - 使用单条 `DELETE ... RETURNING` 原子消费 `oauth_states` 并核对 `browser_binding_hash` 与有效期，防止重放与并发双提交。
  - 服务端携 `code_verifier` 向提供方换取 `access_token`（10 秒超时）：GitHub 调用 `/user` 与 `/user/emails` 仅采纳 `primary && verified` 主邮箱；Google 接入时对应调用 OIDC Token Endpoint 校验 ID Token 签名、`iss`/`aud`/`nonce` 与 `email_verified === true`。`access_token` 用后即弃，不落库不写日志。
- **账号建档、防接管与解绑**：
  - `oauth_accounts` 强制 `(provider, provider_user_id)` 与 `(user_id, provider)` 双唯一约束。
  - 登录命中已绑定记录直接复用原用户并轮换 `game_session`（`SameSite=Strict`）；未绑定但命中已有本地邮箱时**拒绝自动合并**（返回 `EMAIL_EXISTS_LINK_REQUIRED`），要求用户先本地登录并在 `/me/account` 输入本地密码后主动绑定，彻底防止未验证邮箱接管攻击。
  - 解绑 `DELETE /api/auth/oauth/{provider}` 在用户行锁内校验本地密码，并保证用户至少保留一种登录方式（无密码且无其他已绑渠道时返回 `409 LAST_AUTH_METHOD`），成功后轮换会话。
- **扩展 Google OAuth 位置**：复用 `oauth_accounts`、`oauth_states`、PKCE 与会话轮换事务，只需在 `apps/api/src/oauth.ts` 新增 `GoogleOAuthConfig` 与 OIDC 身份交换适配器并注册 `/api/auth/oauth/google*` 路由即可。

## 7. 失败恢复与一致性边界

| 故障场景 | 系统处理与用户恢复路径 |
| --- | --- |
| **模型输出异常 / 超时** | Planner 45s、Coder/Patcher 150s 超时或网关错误返回稳定错误码（`MODEL_TIMEOUT`、`MODEL_HTTP_ERROR`、`PLANNER_INVALID_OUTPUT` 等）并保留阶段耗时；创作者可在 Studio 一键重试（`POST /api/jobs/:id/retry` 幂等创建关联新任务）。 |
| **AST 或 Smoke 校验失败** | 收集最多 12 条行列/帧号诊断批量反馈给 Coder/Patcher；最多修复 2 次（预算持久化于 `generation_checkpoints.repairs_reserved`），耗尽后进入终态 `failed`（`VALIDATION_FAILED`），不产生脏版本。 |
| **Worker 进程崩溃 / 依赖短暂中断** | 30 秒租约每 10 秒续约，崩溃后租约到期由新 Worker 重领（最多 3 次），依据 `generation_checkpoints` 跳过已完成节点并复用原修复预算；旧 Worker 写入前校验 `claim_id` 防止脑裂覆盖。 |
| **上传中断 / 落库异常** | 上传前先写入 `generation_package_attempts` 登记独立前缀；逐文件回读失败可重领；数据库提交前检查 `claim_id`，维护者可按无引用尝试前缀对账清理孤立对象。 |
| **并发保存与发布竞争** | 草稿保存校验 `revision`（冲突返回 `409` 且前端保留未保存输入）；发布在游戏行锁内串行，重复发布同一版本幂等返回原发布结果；过时草稿修订在 `create` 首次发布时被服务端拒绝。 |
| **Play 加载失败 / 运行崩溃** | 父页设 12 秒启动超时并捕获 `MANIFEST_NOT_FOUND`、`MANIFEST_UNAVAILABLE`、`MANIFEST_INVALID`、`START_TIMEOUT`、`RUNTIME_ERROR`；展示明确中文提示与「重试」「返回发现广场」入口，并异步上报 `load_error`（埋点失败不阻塞游玩）。 |

## 8. 可观测性与维护者排障

- **端到端链路关联**：通过 UI URL 或日志中的单个 `jobId`，可在演示和排障中完整串联：
  1. **任务与阶段日志**：查询 `generation_jobs` 与 `agent_events`（状态、阶段、尝试次数、诊断码、Token 用量、耗时）。
  2. **版本与发布记录**：经 `generation_jobs.result_version_id` 关联 `game_versions` 与 `games`（`slug`、`published_version_id`、`publication_revision`、`remixed_from_version_id`）。
  3. **对象存储与运行域日志**：经 `game_versions.manifest_key` 定位 MinIO `games/{gameId}/versions/{versionId}/*` 并在 `docker compose logs runtime` 中按脱敏后的 `objectKey` 核对浏览器 Network 请求。
  4. **玩家游玩埋点**：查询 `play_events` 核对 `load_start`、`load_ready`（含毫秒耗时）、`load_error` 与 `game_over`。
- **内容处置**：维护者可执行 `docker compose exec -T api npm run revoke-version -- GAME_ID VERSION_ID "下架原因"` 原子下架违规或异常版本，立即使公开列表、详情、收藏及 Runtime 读取返回 `404` 并保留审计记录。

## 9. 已知问题与当前边界

1. **浏览器内硬 CPU 配额**：AST 复杂度预算（40,000 加权节点）、循环上限、独立 Smoke 容器超时与 Shell 每帧 2,048 次绘图上限已覆盖绝大部分死循环与重绘故障，但浏览器单线程内针对极端构造的硬 CPU 配额仍属 Web 沙箱固有边界（后续可引入 Web Worker 逻辑隔离子线程）。
2. **预览确认信任前端父页**：服务端核验预览入口已由 Runtime 下发且会话匹配，但 `preview/confirm` 仍依赖可信 Web 父页在收到 `ready` / `asset-drawn` 后回调；防恶意自建客户端绕过预览需结合服务端无头渲染截图签章。
3. **Play 埋点限流为进程内状态**：`/api/play-events` 限流保存在单实例内存中，多副本水平扩展时需迁至共享存储（如 Redis 或网关层限流）。
4. **Compose 内数据库角色共用**：MinIO 已拆分三组最小权限凭证，PostgreSQL 在单机 Compose 中由应用权限校验与外键约束隔离，生产部署可进一步按 API/Worker/Runtime 拆分数据库角色。
5. **扩展能力边界**：Google OAuth 保持设计态待接入 OIDC 凭证；Canvas Runtime 高级绘图原语（如 `arc`、`gradient`、`roundRect`）与独立 `playSfx` 音效接口规划在后续版本迭代。
