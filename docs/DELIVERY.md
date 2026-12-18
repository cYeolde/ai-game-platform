# Museplay 交付说明、样例与验证手册

本手册汇总初始化样例与当前演示库实况、完成度与 Mock 边界、测试验证证据索引、环境变量明细及运维排障命令，配合 [README.md](../README.md) 审阅。

## 1. 初始化样例与演示库实况

### 全新空卷自动初始化的 3 款基线样例

全新环境首次执行 `docker compose up --build -d` 时，`init` 服务自动导入 `db/seeds/` 下的 3 款已发布游戏，无需配置模型凭证即可直接游玩：

| 游戏 | 来源与玩法 |
| --- | --- |
| 星星接力 (`star-catcher`) | 手工样例。用方向键、A / D 或拖动移动收集器，接住 5 颗星星获胜。 |
| 礁岸灯塔 (`lighthouse-maze`) | 手工样例。点击画布后用方向键在 45 秒内沿通道抵达右下角灯塔。 |
| 彩色货仓 (`game-4dd57572-612e-48b2-b61d-22689eb5b08b`) | **由 Create 真实生成、带图预览并发布的归档样例**（原任务 `042dcd42-3ebe-4829-8385-f1ec641d2d88`，版本 `87cc3913-d257-4e8c-b81b-a9adf8ad0a88`）。依次点击左、中、右三件货物；发现卡片明确标注 Create 来源。[样例溯源](evidence/p4/sample-provenance.json) |

`init` 将运行包上传至 MinIO 私有桶并回读校验字节，再在 PostgreSQL 事务中登记版本与发布指针；重跑 `docker compose run --rm init` 幂等校验既有对象并保留原发布时间与撤下状态，归档样例同时逐文件校验 SHA-256。

### 本地默认演示库当前在线作品（共 8 款）

除空卷自动导入的 3 款基线样例外，本地默认卷经真实模型与浏览器全链路入库与整理后，当前实际在线展示 **8 款作品**（基线样例《彩色货仓》在本机库已撤销下架，仅保留于 `db/seeds/` 供空卷自动初始化）：

- **基线样例（2 款）**：《星星接力》（`star-catcher`）、《礁岸灯塔》（`lighthouse-maze`）
- **一次性创作 (`create`，2 款)**：《星辉打砖块》、《橘猫宇航员》
- **多轮迭代 / 回滚 (`iterate`，2 款)**：《极光潜艇》（v1 → v2 线上版）、《柴犬滑板跑酷：30 秒挑战》（演示视频实录作品，v1 → v2 → 回滚 v1 线上版）
- **真实 Remix (`remix`，2 款)**：《星光古堡迷宫》（改编自《礁岸灯塔》）、《暗夜森林迷宫》（改编自《星光古堡迷宫》）

## 2. 完成度、Mock 范围与一周迭代规划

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

- **Mock 范围**：**默认运行环境、在线演示库及所有端到端真实模型验收均不使用任何 Mock**。仅有隔离自动化测试套件在显式挂载 `tests/fixtures/compose.*.yaml` 时启用局部 HTTP/TCP 测试替身（用于确定性验证模型超时/连续语法错误、离线 OAuth 与 SMTP 边界），且任务日志明确标注，生产代码严禁错误时自动降级。
- **尚未接通 / 设计态项**：
  - Google OAuth（已完成完整方案设计并预留数据库约束与状态表，详见 [系统设计文档](ARCHITECTURE.md#6-google-与-github-oauth-接入与设计)，未接入 Google Cloud 凭证）；
  - 公网线上部署地址（当前提供完整本地 Docker Compose 一键运行与验收方案）。

### 再给一周的优先迭代计划

1. **云端生产部署与可观测增强（Day 1–2）**：接入真实云端域名（分离 Web 与 Runtime 独立子域 + HTTPS/HSTS）、切换到阿里云 OSS/S3 托管桶，将 `/api/play-events` 限流与任务队列监控接入 Redis + Prometheus/Grafana，并补充孤立对象前缀定时巡检清理任务。
2. **Runtime 能力升级与硬隔离强化（Day 3–4）**：在保持向后兼容的前提下为 Runtime Shell 扩展 `roundRect`、`arc`、`gradient`、`imageEx` 与受控程序化 `playSfx(...)` 音效原语；同时探索将游戏 `update` 逻辑迁入受限 Web Worker 线程，补齐浏览器硬 CPU 限时中断能力。
3. **创作者体验与风控闭环（Day 5–7）**：接通 Google OAuth 凭证；支持多图/精灵表素材与生成阶段流式预览反馈；引入服务端无头渲染首帧自动截图封面与自动化内容安全复检队列，完善平台维护后台 UI。

## 3. 测试验证与阶段证据索引

### 自动化检查命令

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

会注册账号、生成或发布作品的自动化验收在独立 Compose 项目与空数据卷中执行，保持默认演示站点干净稳定。

### P0–P5 与专项实测证据

| 阶段 / 主题 | 验收重点与实测路径 |
| --- | --- |
| P0 · 规格与探测 | [SPEC · P0 模型探测](SPEC.md#p0-模型探测)（真实 `gpt-6.2-sol` 文本 `4,985ms` 与多模态图片识别 `5,117ms` 实测） |
| P1 · Compose 与远端 Play | [P1 验收证据](evidence/p1/README.md)（独立运行域、MinIO SHA-256 对账、匿名 403、浏览器 Network 证据） |
| P2 · Auth、素材与 Worker 租约 | [P2 验收证据](evidence/p2/README.md)（会话撤销、越权拒绝、强杀 Worker 租约恢复） |
| P3 · 真实 Multi-Agent 生成与发布 | [P3 验收证据](evidence/p3/README.md)（两种不同玩法真实生成、附图渲染、预览确认与权限隔离） |
| P4 · 样例还原、Play 埋点与恢复 | [P4 验收证据](evidence/p4/README.md)（3 款样例、4 类 Play 事件入库、Runtime 404 恢复、修复耗尽与超时） |
| 产品迭代 · 画廊、草稿与互动 | [UI 迭代证据](evidence/ui-refresh/README.md)（Liquid Glass 改版、草稿并发锁、分页、点赞收藏与 10 分钟旧版宽限） |
| 多轮版本迭代与 Smoke 校验 | [迭代与 Smoke 证据](evidence/version-iteration/README.md)（StateGraph、独立无网 Smoke、版本切换/回滚、真实模型运行故障修复） |
| 搜索统计、Play Remix 与 GitHub OAuth | [加分项证据](evidence/bonus-polish/README.md)（搜索/标签/统计、Play Remix 溯源、GitHub OAuth 全流程 29 项 E2E） |
| P5 · 终版收口与全链路实测 | [P5 终版收口证据](evidence/p5/README.md)（红线审计、去重、一次性/迭代/Remix 三链路真实生成入库、Remix 换图 Bug 修复） |
| 真实邮箱注册校验（SMTP + DNS MX） | [SPEC · 第 11 节](SPEC.md#11-真实邮箱注册校验smtp--dns-mx--验证码)（迁移 `012`、DNS MX/Null MX 预检、通用 SMTP 验证码、50 项单测与 30 项隔离 E2E 全通） |

## 4. 环境变量明细与运维排障

### 环境变量与存储最小权限

本地 `.env`（已被 `.gitignore` 忽略，模板见 [.env.example](../.env.example)）中与业务功能相关的扩展配置：

| 环境变量 | 是否必填 | 用途 |
| --- | --- | --- |
| `OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL` | 生成必填 | Worker 调用 OpenAI Responses API（目标模型 `gpt-6.2-sol`）。 |
| `OPENAI_REASONING_EFFORT` | 可选 | 模型与网关支持时指定思考强度（`none` / `minimal` / `low` / `medium` / `high` / `xhigh`），留空使用网关默认值。 |
| `PREVIEW_SIGNING_KEY` | 预览必填 | API 与 Runtime 签发/验证 10 分钟预览凭证的密钥，可用 `openssl rand -hex 32` 生成。 |
| `SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM` | 注册必填 | 启用真实邮箱注册校验（DNS MX 预检 + 通用 SMTP 发送 6 位验证码）；留空时严格返回 `503 EMAIL_NOT_CONFIGURED`。另支持 `SMTP_TIMEOUT_MS` 与 `EMAIL_CODE_IP_HOURLY_LIMIT`。 |
| `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` | 可选 | 启用真实 GitHub OAuth 登录与账号绑定（回调 `${WEB_ORIGIN}/api/auth/oauth/github/callback`）；留空直访返回 `503 OAUTH_NOT_CONFIGURED`。 |
| `MODEL_PRICING_JSON` | 可选 | 填写匹配模型名、费率版本及每百万 Token 美元单价，供 Studio 展示估算成本覆盖状态。 |

对象存储采用三组最小权限身份拆分：`S3_ACCESS_KEY_ID`/`S3_SECRET_ACCESS_KEY` 仅用于初始化；API 使用 `S3_UPLOAD_*` 读写 `uploads/*`；Worker 使用 `S3_WORKER_*` 读素材并写/回读 `games/*`；Runtime 使用 `S3_RUNTIME_*` 只读 `games/*`。本地由 `minio-runtime-access` 自动配置；切换外部 S3/阿里云 OSS 时设 `MINIO_PROVISION_RUNTIME=false` 并在云端配置对应角色。

### 维护者下架与日志/数据库对账命令

- **下架异常或违规版本**：

```sh
docker compose exec -T api npm run revoke-version -- GAME_ID VERSION_ID "下架原因"
```

- **关联查询服务日志、线上版本与生成任务**：

```sh
docker compose logs --tail=60 web api worker runtime
docker compose exec -T postgres psql -U game -d game -c "SELECT g.slug, v.title, v.version_number, g.publication_revision, g.remixed_from_version_id IS NOT NULL AS is_remix, v.manifest_key FROM games g JOIN game_versions v ON v.id = g.published_version_id ORDER BY g.published_at DESC LIMIT 10;"
docker compose exec -T postgres psql -U game -d game -c "SELECT j.id AS job_id, j.mode, j.status, j.step, count(e.id) AS events, sum(e.input_tokens) AS in_tok, sum(e.output_tokens) AS out_tok FROM generation_jobs j LEFT JOIN agent_events e ON e.job_id = j.id GROUP BY j.id ORDER BY j.created_at DESC LIMIT 5;"
```
