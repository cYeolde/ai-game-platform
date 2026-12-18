# Museplay · AI 互动游戏平台

访客从欢迎页进入发现广场，按关键词或标签浏览已发布游戏并在独立运行域游玩；登录后可点赞、收藏、管理账号（含 GitHub OAuth 绑定），或在创作者中心通过自然语言与图片素材完成**一次性创作、多轮版本迭代、历史回滚与 Play 页一键 Remix 二创**，经 Multi-Agent 工作流、Acorn AST 静态校验与独立无网 Smoke 冒烟测试后，预览并主动发布到发现广场。

## 面试必交清单索引

对照[面试作业](面试作业.md)第 5 节的 11 项必交要求：

| # | 必交项 | 状态与路径 |
| --- | --- | --- |
| 1 | **源码仓库** | [https://github.com/cYeolde/ai-game-platform](https://github.com/cYeolde/ai-game-platform)（40 次规范化 Conventional Commits，完整覆盖 P0–P5 与各项迭代验收） |
| 2 | **Demo** | 本地一键运行完整版：Web [http://localhost:5173](http://localhost:5173) · 独立 Runtime `http://127.0.0.1:8081`（完整启动与验证见下方「本地启动」） |
| 3 | **启动方式** | Docker Compose 一键编排 Web、API、Worker、Smoke、Runtime、PostgreSQL、MinIO 及自动初始化（见下方「本地启动」） |
| 4 | **测试数据** | 空卷首次启动自动导入 3 款基线样例（含 1 款真实 Create 归档《彩色货仓》）；默认演示库另含 6 款真实生成/迭代/Remix 线上作品（见下方「初始化样例与演示库」） |
| 5 | **环境变量** | [.env.example](.env.example)（完整列出变量名称与用途，所有真实密钥均位于仓库外 `.env`） |
| 6 | **系统设计文档** | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（完整回答总体架构与接口、数据模型、Agent 编排与取舍、远端产物协议、安全设计、OAuth 接入与设计、失败恢复、可观测性与已知问题） |
| 7 | **演示视频** | [Bilibili 演示视频（BV1PjUez3Ebn）](https://www.bilibili.com/video/BV1PjUez3Ebn/)（≤5 分钟，覆盖发现、登录、带图生成、迭代切换、访客 Play 动态加载、数据库与服务日志对账及退出守卫；完整分镜见 [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)） |
| 8 | **技术栈说明** | 见下方「技术栈与选型理由」 |
| 9 | **测试与验证证据** | 见下方「测试与验证证据索引」（含 P1–P5 全部阶段实测日志、截图与 SQL 核验） |
| 10 | **完成度说明** | 见下方「完成度、Mock 范围与一周迭代规划」 |
| 11 | **AI 协作记录** | [docs/AI_COLLABORATION_LOG.md](docs/AI_COLLABORATION_LOG.md)（含协作总览、贡献比例、关键 Prompt、典型人工修正与阶段证据） |

## 本地启动

需要 Docker Engine 与 Docker Compose v2 或更新版本。本机运行开发检查另需 Node.js 22.12+ 和 npm。首次构建会拉取基础镜像、npm 依赖和固定版本的 MinIO 服务端与客户端 Go 源码及依赖。

```sh
cp .env.example .env
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
```

Compose 默认值可直接用于本地演示与游玩全部基线样例。`POSTGRES_*` 配置数据库，`S3_*` 配置 S3 客户端与本地 MinIO（切换阿里云 OSS 时沿用对象键与协议），`WEB_ORIGIN` 和 `RUNTIME_ORIGIN` 配置浏览器来源（两处来源必须使用不同主机名）。会话凭证在数据库仅存 SHA-256 摘要。

要执行真实 AI 生成（Create / Iterate / Remix）、预览与 GitHub OAuth，请在本地 `.env`（仓库外，已被 `.gitignore` 忽略）中设置：

| 环境变量 | 是否必填 | 用途 |
| --- | --- | --- |
| `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL` | 生成必填 | Worker 调用 OpenAI Responses API（目标模型 `gpt-6.2-sol`）。 |
| `OPENAI_REASONING_EFFORT` | 可选 | 模型与网关支持时指定思考强度（`none` / `minimal` / `low` / `medium` / `high` / `xhigh`），留空使用网关默认值。 |
| `PREVIEW_SIGNING_KEY` | 预览必填 | API 与 Runtime 签发/验证 10 分钟预览凭证的密钥，可用 `openssl rand -hex 32` 生成。 |
| `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` | 可选 | 启用真实 GitHub OAuth 登录与账号绑定（回调地址填 `${WEB_ORIGIN}/api/auth/oauth/github/callback`）；留空时显式禁用，直访返回 `503 OAUTH_NOT_CONFIGURED`。 |
| `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM` | 注册必填 | 启用真实邮箱注册校验（DNS MX 预检 + 通用 SMTP 发送 6 位验证码，支持 QQ/163 465 SSL、Gmail/Outlook 587 STARTTLS 及阿里云邮件推送）；留空时严格禁用邮箱注册并返回 `503 EMAIL_NOT_CONFIGURED`。另支持可选 `SMTP_TIMEOUT_MS` 与 `EMAIL_CODE_IP_HOURLY_LIMIT`。 |
| `MODEL_PRICING_JSON` | 可选 | 填写匹配模型名、费率版本及每百万 Token 美元单价，供 Studio 展示估算成本覆盖状态。 |

配置后执行 `docker compose up --build -d` 生效。

存储采用最小权限拆分：`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` 仅用于初始化；API 使用 `S3_UPLOAD_*` 读写 `uploads/*`；Worker 使用 `S3_WORKER_*` 读取素材并写入/回读 `games/*`；Runtime 使用 `S3_RUNTIME_*` 只读 `games/*`。本地 `minio-runtime-access` 服务自动配置三组身份；切换外部 S3/OSS 时设置 `MINIO_PROVISION_RUNTIME=false` 并在云端配置对应角色。

| 服务 | 访问方式 |
| --- | --- |
| Web | [http://localhost:5173](http://localhost:5173) |
| API | 同源 `/api`，Compose 内部 `api:3000` |
| Worker | Compose 内部运行，通过 PostgreSQL 租约领取任务 |
| Smoke | Compose 内部无网隔离容器（`network_mode: none`），经共享 Unix Socket 向 Worker 提供运行期冒烟测试 |
| Runtime | `http://127.0.0.1:8081`（独立运行域） |
| PostgreSQL、MinIO | 仅开放给 Compose 内网（`postgres:5432`、`minio:9000`） |
| 初始化 | `init` 串行执行 `001`–`012` 迁移与样例导入后正常退出，`minio-runtime-access` 随后配置三组存储身份 |

## 初始化样例与演示库

### 全新空卷自动初始化的 3 款基线样例

全新环境首次执行 `docker compose up --build -d` 会通过 `init` 自动导入 3 款已发布游戏，无需配置模型凭证即可直接游玩：

| 游戏 | 来源与玩法 |
| --- | --- |
| 星星接力 (`star-catcher`) | 手工样例。用方向键、A / D 或拖动移动收集器，接住 5 颗星星获胜。 |
| 礁岸灯塔 (`lighthouse-maze`) | 手工样例。点击画布后用方向键在 45 秒内沿通道抵达右下角灯塔。 |
| 彩色货仓 (`game-4dd57572-612e-48b2-b61d-22689eb5b08b`) | **由 Create 真实生成、带图预览并发布的归档样例**（原任务 `042dcd42-3ebe-4829-8385-f1ec641d2d88`，版本 `87cc3913-d257-4e8c-b81b-a9adf8ad0a88`）。依次点击左、中、右三件货物；发现卡片明确标注 Create 来源。 [样例溯源](docs/evidence/p4/sample-provenance.json) |

`init` 从 `db/seeds/` 导入运行包，上传至 MinIO 私有桶并回读校验字节，再在 PostgreSQL 事务中登记版本与发布指针；重跑 `docker compose run --rm init` 幂等校验既有对象并保留原发布时间与撤下状态，归档样例同时逐文件校验 SHA-256。

### 本地默认演示库扩展作品（真实全链路入库）

在 3 款基线样例之外，本地默认卷还通过真实模型与浏览器完整跑通并入库了 6 款不重复的线上作品（详见 [P5 全链路实测证据](docs/evidence/p5/README.md)）：
- **一次性创作 (`create`)**：《星辉打砖块》（带自定义星辉徽章图）、《橘猫宇航员》、《星星落篮》、《轨道闪避》
- **多轮迭代创作 (`iterate`)**：《极光潜艇》（v1 首发 → 沿用附图迭代升级 v2 并切换线上版本，v1 自动标记 `superseded_at`）
- **真实 Remix (`remix`)**：《星光古堡迷宫》（从《礁岸灯塔》Play 页发起二创并上传星光晶灯换图，公开详情展示「改编自 礁岸灯塔」溯源链接）

## 技术栈与选型理由

| 层次 | 选型 | 选型理由 |
| --- | --- | --- |
| **前端 Web** | React 19、Vite 7、TypeScript、React Router、Nginx | 组件化与路由清晰，Vite 生产构建极快；Nginx 同源代理 `/api` 规避业务接口 CORS 并透传真实客户端地址。 |
| **后端 API & Runtime** | Node.js 22+、npm workspaces、TypeScript、Fastify 5、Zod 4 | API、Worker、Runtime 与 Web 共享 `packages/contracts` 强类型与 Zod 运行期校验；API 与独立运行域按职责拆分进程和域名。 |
| **数据库** | PostgreSQL 17 + 12 个版本化 SQL 迁移（`001`–`012`） | 强事务与行锁（`FOR UPDATE` / `SKIP LOCKED`）同时支撑发布指针切换、草稿乐观锁、邮箱验证码原子消费、递归 CTE 附图血缘与 Worker 租约队列，避免引入额外 Redis 维护成本。 |
| **对象存储** | MinIO 私有桶 + AWS S3 SDK（`@aws-sdk/client-s3`） | 私有桶隔离 + 三组最小权限凭证；endpoint、region、bucket、寻址方式全可配置，可零代码修改迁移至阿里云 OSS 或 AWS S3。 |
| **Agent 编排** | 自研 Typed StateGraph（`apps/worker/src/state-graph.ts`）+ Acorn AST Validator + 独立无网 Smoke 容器 | 相比重型 Python 框架，纯 TypeScript 状态图与 PostgreSQL 检查点共享事务与 `claim_id` fencing，崩溃断点续跑、修复预算控制和单测确定性更强。 |
| **模型服务** | OpenAI Responses API 适配器（`gpt-6.2-sol`，`store: false`） | 统一支持多模态（Planner 接收 768px WebP 缩略图）与结构化 JSON 输出，明确区分规划、编码、迭代改写与最多两次批量诊断修复。 |
| **运行沙箱** | 独立运行域（`127.0.0.1:8081`）+ `iframe sandbox="allow-scripts"` + 版本级严格 CSP + Canvas 2D Runtime Shell | 源隔离 + 语法/能力白名单 + 无网冒烟 + 浏览器沙箱纵深防御，确保生成脚本无法访问业务 Cookie 或发起网络请求。 |
| **验证与部署** | ESLint、TypeScript、Vitest、Playwright、Docker Compose | 一键容器化交付；单元测试覆盖 AST/Smoke/OAuth/契约，Playwright 覆盖真实浏览器核心旅程与隔离回归。 |

## 核心功能与运维命令

- **玩家体验**：[欢迎页](http://localhost:5173/) → [发现广场](http://localhost:5173/discover)（关键词搜索、服务端标签筛选、游标分页、游玩/点赞统计、卡片内上滑抽屉）→ 沉浸式 Play 页（动态加载远端产物、4 类 Play 事件埋点、点赞、收藏、一键 Remix）。
- **创作者工作区**：[创作者中心](http://localhost:5173/studio)（带图草稿保存、五段实时进度与耗时、自动修复徽章、折叠日志、多轮迭代与历史版本回滚）· [作品管理](http://localhost:5173/studio/works) · [我的收藏](http://localhost:5173/me/bookmarks) · [账号设置与 GitHub OAuth 绑定](http://localhost:5173/me/account)。
- **维护者下架异常/违规版本**：

```sh
docker compose exec -T api npm run revoke-version -- GAME_ID VERSION_ID "下架原因"
```

- **演示与排障关联查询**（在演示视频或现场审查时核对数据库记录与运行日志）：

```sh
docker compose logs --tail=60 web api worker runtime
docker compose exec -T postgres psql -U game -d game -c "SELECT g.slug, v.title, v.version_number, g.publication_revision, g.remixed_from_version_id IS NOT NULL AS is_remix, v.manifest_key FROM games g JOIN game_versions v ON v.id = g.published_version_id ORDER BY g.published_at DESC LIMIT 10;"
docker compose exec -T postgres psql -U game -d game -c "SELECT j.id AS job_id, j.mode, j.status, j.step, count(e.id) AS events, sum(e.input_tokens) AS in_tok, sum(e.output_tokens) AS out_tok FROM generation_jobs j LEFT JOIN agent_events e ON e.job_id = j.id GROUP BY j.id ORDER BY j.created_at DESC LIMIT 5;"
```

## 开发检查与测试验证

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

- 自动化测试中会注册账号、生成或发布作品的场次使用独立 Compose 项目与空数据卷（保留默认站点干净可演示）。
- 仅在明确启用隔离测试配置（如 `tests/fixtures/compose.p3.yaml`、`compose.github-oauth.yaml`、`compose.smtp.yaml`、`compose.real-smoke-fault.yaml`）时才挂载显式测试替身，用于确定性验证超时、修复耗尽、SMTP 边界与 OAuth 边界；**所有正式启动、默认环境及真实生成验收均零 Mock**。

### 测试与验证证据索引

| 阶段 / 主题 | 验收重点与实测路径 |
| --- | --- |
| P0 · 规格与探测 | [docs/SPEC.md · P0 模型探测](docs/SPEC.md#p0-模型探测)（真实 `gpt-6.2-sol` 文本 `4,985ms` 与多模态图片识别 `5,117ms` 实测） |
| P1 · Compose 与远端 Play | [docs/evidence/p1/README.md](docs/evidence/p1/README.md)（独立运行域、MinIO SHA-256 对账、匿名 403、浏览器 Network 证据） |
| P2 · Auth、素材与 Worker 租约 | [docs/evidence/p2/README.md](docs/evidence/p2/README.md)（会话撤销、越权拒绝、强杀 Worker 租约恢复） |
| P3 · 真实 Multi-Agent 生成与发布 | [docs/evidence/p3/README.md](docs/evidence/p3/README.md)（两种不同玩法真实生成、附图渲染、预览确认与权限隔离） |
| P4 · 样例还原、Play 埋点与恢复 | [docs/evidence/p4/README.md](docs/evidence/p4/README.md)（3 款样例、4 类 Play 事件入库、Runtime 404 恢复、修复耗尽与超时） |
| 产品迭代 · 画廊、草稿与互动 | [docs/evidence/ui-refresh/README.md](docs/evidence/ui-refresh/README.md)（Liquid Glass 改版、草稿并发锁、分页、点赞收藏与 10 分钟旧版宽限） |
| 多轮版本迭代与 Smoke 校验 | [docs/evidence/version-iteration/README.md](docs/evidence/version-iteration/README.md)（StateGraph、独立无网 Smoke、版本切换/回滚、真实模型运行故障修复） |
| 搜索统计、Play Remix 与 GitHub OAuth | [docs/evidence/bonus-polish/README.md](docs/evidence/bonus-polish/README.md)（搜索/标签/统计、Play Remix 溯源、GitHub OAuth 全流程 29 项 E2E） |
| **P5 · 终版收口与全链路实测** | [docs/evidence/p5/README.md](docs/evidence/p5/README.md)（红线审计、去重、一次性/迭代/Remix 三链路真实生成入库、Remix 换图 Bug 修复与 45 项单测通过） |
| 真实邮箱注册校验（SMTP + DNS MX） | [docs/SPEC.md · 第 11 节](docs/SPEC.md#11-真实邮箱注册校验smtp--dns-mx--验证码)（迁移 `012`、DNS MX/Null MX 预检、通用 SMTP 验证码、5 项新增单测至 50 项与 30 项隔离 E2E 全通） |

## 完成度、Mock 范围与一周迭代规划

### 已完成范围

- **全部 MVP 必选功能**：邮箱密码注册/登录/刷新恢复/退出与页面/API 守卫；Home / Discover 真实数据库展示与 3 款可玩基线样例（含 1 款 Create 归档样例）；独立运行域 + MinIO 私有桶动态加载 Play 页与 4 种界面态；聊天式多模态 Create（图片上传 + 768px 缩略图送审规划）+ Multi-Agent 编排 + 实时阶段进度与日志 + 预览确认 + 主动发布。
- **已落地的加分项**：
  - 搜索与服务端标签筛选、游标分页、`playCount` / `likeCount` 实时统计、点赞与个人收藏；
  - 4 类前后端 Play 核心业务埋点（`load_start`、`load_ready`、`load_error`、`game_over`）；
  - 草稿保存（乐观锁并发控制）、作品管理、任务历史、一键重试、Token 与估算成本统计；
  - 多轮版本迭代（`IterationPlanner` + `Patcher`）、按版本递归血缘附图继承/替换/移除、线上版本原子切换、历史回滚与 10 分钟旧版读取宽限；
  - Play 页一键 Remix 二创工作区与公开「改编自」溯源（源作品下架自动隐藏）；
  - 纵深安全沙箱（Acorn AST 白名单 + 40k 复杂度预算 + 独立无网 Smoke 容器 + `sandbox="allow-scripts"` + 版本级严格 CSP + 三组最小权限 S3 身份 + 维护者下架命令）；
  - **真实邮箱注册校验**：DNS MX（含 RFC 7505 Null MX）域名预检 + 通用 SMTP（465 SSL / 587 STARTTLS）发送 6 位验证码，支持 60 秒冷却、单邮箱/单 IP 频控、5 次错码锁定与注册事务内 `FOR UPDATE` 原子消费（未配置 SMTP 时严格返回 `503 EMAIL_NOT_CONFIGURED`）；
  - **GitHub OAuth 真实接通**（PKCE S256、`SameSite=Lax` 跨站绑定、单次原子 `state`、已验证主邮箱、防自动合并接管、密码复核绑定/解绑与防锁死 `409 LAST_AUTH_METHOD`）。

### 未完成与 Mock 范围

- **Mock 范围**：**默认运行环境、在线演示库及所有端到端真实模型验收均不使用任何 Mock**。仅有隔离自动化测试套件在显式挂载 `tests/fixtures/compose.*.yaml` 时启用局部 HTTP 测试替身（限定于模拟模型固定超时/连续语法错误或离线 OAuth 提供方回调），且任务日志明确标注「测试模型替身」，生产代码严禁错误时自动降级。
- **尚未接通 / 设计态项**：
  - Google OAuth（已完成完整方案设计并预留数据库约束与状态表，详见 [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md#6-google-与-github-oauth-接入与设计)，未接入 Google Cloud 凭证）；
  - 公网线上部署地址（当前提供完整本地 Docker Compose 一键运行与验收方案）。

### 再给一周的优先迭代计划

1. **云端生产部署与可观测增强（Day 1–2）**：接入真实云端域名（分离 Web 与 Runtime 独立子域 + HTTPS/HSTS）、切换到阿里云 OSS/S3 托管桶，将 `/api/play-events` 限流与任务队列监控接入 Redis + Prometheus/Grafana，并补充孤立对象前缀定时巡检清理任务。
2. **Runtime 能力升级与硬隔离强化（Day 3–4）**：在保持向后兼容的前提下为 Runtime Shell 扩展 `roundRect`、`arc`、`gradient`、`imageEx` 与受控程序化 `playSfx(...)` 音效原语，大幅提升生成游戏表现力；同时探索将游戏 `update` 逻辑迁入受限 Web Worker 线程，补齐浏览器硬 CPU 限时中断能力。
3. **创作者体验与风控闭环（Day 5–7）**：接通 Google OAuth 凭证；支持多图/精灵表素材与生成阶段流式预览反馈；引入服务端无头渲染首帧自动截图封面与自动化内容安全复检队列，完善平台维护后台 UI。
