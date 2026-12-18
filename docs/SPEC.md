# Museplay 开发规格书

本文件是项目唯一的开发规格书，包含范围、技术约定、实施顺序和验收条件。第 1–7 节记录 MVP 基线及交付状态，48 小时安排以开题时刻为起点。第 8 节定义当前产品迭代。题面要求见[面试作业](../面试作业.md)。

## 1. 开工前锁定验收范围

- **玩家旅程**。访客打开 Home，在卡片上看到封面、标题、作者、简介、标签和发布时间，点击进入 Play，查看玩法提示，从对象存储加载并运行指定版本。Play 覆盖加载中、可游玩、加载失败、游戏结束和退出，支持重开或返回首页。
- **创作者旅程**。邮箱密码注册、登录、刷新恢复会话、退出。登录后在 Create 用聊天式输入提交创意，可附一张图片。提交后观察任务状态、当前步骤和 Agent 日志摘要。完成后先预览，再主动发布，随后用未登录窗口从 Home 进入 Play。
- **生成行为**。支持 Canvas 2D 小游戏。Coder Agent 根据规划真实生成受限的 `game.js`，实现具体的计时、得分、碰撞、移动和目标生成等玩法。用接物、躲避或限时收集等机制明显不同的创意做验收，实际游玩并核对生成代码和玩法。
- **示例数据**。至少 3 个可游玩游戏。2 个可由初始化脚本导入，至少 1 个由 Create 实际生成、预览、发布后导出为可恢复样例，保留生成来源、版本和脱敏证据。初始化后，3 个样例都走产品里的对象存储加载链路。
- **MVP 范围**。包含运行隔离、失败定位、最多两次 Coder 修复和轻量 Play 埋点。OAuth 接入设计纳入必交文档。新增产品能力按第 8 节的迭代范围安排。

## 2. 技术方案与接口

| 层 | 选定方案 | 理由 |
| --- | --- | --- |
| Web | React、Vite、TypeScript，Home、Play、Create、登录注册四组路由 | 页面少，可快速用浏览器验证完整旅程 |
| API | Node.js 22+、npm workspaces、TypeScript、Fastify、Zod，Web 开发代理与生产路由统一暴露 `/api` | API、数据结构和运行协议共用 TypeScript 校验 |
| 数据 | PostgreSQL，SQL 迁移，服务端会话与 HttpOnly Cookie | 会话刷新可恢复，可用事务提交版本与发布状态 |
| Worker | 独立 Node 进程，用 PostgreSQL 领取任务，自研顺序编排 | 阶段固定、进度需要落库，Compose 可少维护一个依赖 |
| Agent | OpenAI Responses API 适配器、Planner Agent、Coder Agent、Acorn AST Validator | 分别保留规划与代码工件，校验失败最多修复两次 |
| 存储与运行 | MinIO 私有桶、AWS S3 SDK、独立运行域 HTTP 服务、Canvas 2D Runtime Shell、sandbox iframe | 通过配置切换到 S3 兼容 OSS，运行页面隔离于业务页面 |
| 验证 | ESLint、TypeScript、Vitest、Playwright、Docker Compose | 覆盖协议、失败恢复与浏览器实际链路 |

```mermaid
flowchart LR
  Web[Web · Home / Create / Play] --> API[API · Auth / 游戏 / 任务]
  API --> DB[(PostgreSQL)]
  API --> S3[(MinIO 私有桶)]
  Worker[异步 Worker] --> DB
  Worker --> Agents[Planner → Coder → Validator → 打包]
  Agents --> Model[模型服务]
  Worker --> S3
  Web --> Runtime[运行域 HTTP 入口]
  Runtime --> DB
  Runtime --> S3
  Web --> Frame[沙箱 iframe]
  Frame --> Runtime
```

### Compose 服务与端口

| 服务 | 宿主机入口 | Compose 内部 |
| --- | --- | --- |
| Web | `http://localhost:5173` | `web:5173` |
| API | 经 Web 同源代理 `/api` | `api:3000` |
| Runtime | `http://127.0.0.1:8081` | `runtime:8081` |
| PostgreSQL | 仅 Compose 内网 | `postgres:5432` |
| MinIO | 仅 Compose 内网 | `minio:9000` |
| Worker | 无监听端口 | 通过内网访问数据库和对象存储 |

Web 与 Runtime 使用不同主机名。Runtime 独立提供游戏文件，不设置或使用业务会话；部署时配置对应的独立运行域和 Web 来源。对象存储统一通过 S3 SDK 访问，endpoint、region、凭证、桶和寻址方式均可配置，切换阿里云 OSS 时沿用对象键和协议。

### 数据、接口与状态

| 数据表 | 最低字段与约束 |
| --- | --- |
| `users`、`sessions` | 规范化邮箱唯一、密码哈希、显示名；会话关联用户并记录过期时间，退出撤销会话 |
| `games` | 作者、公开 slug、`published_version_id`、`published_at`。Home 和 Play 依据已发布版本查询 |
| `game_versions` | 游戏、来源任务或样例、状态、标题、简介、标签、玩法、封面键、manifest 键、创建时间、可空的 `superseded_at`。对象按版本存放 |
| `assets` | 上传者、对象键、媒体类型、大小、校验摘要。生成任务引用由当前用户拥有的素材 |
| `generation_jobs` | 用户、游戏、创意、素材引用、状态、当前步骤、尝试次数、租约、结果版本、错误码、时间戳 |
| `agent_events` | 任务、尝试编号、Agent、阶段、事件类型、时间、耗时、摘要及可用的 token 用量 |
| `play_events` | `id`、`play_session_id`、`game_id`、`version_id`、`event_type`、`created_at`，以及按事件约束的可空 `duration_ms` 和 `error_code`。同一会话同一事件去重，重开生成新会话 ID |

| API | 约定 |
| --- | --- |
| `POST /api/auth/register`、`POST /api/auth/login`、`GET /api/auth/session`、`POST /api/auth/logout` | 注册或登录建立会话，退出撤销。非法表单、重复邮箱和认证失败有明确 UI 反馈 |
| `POST /api/assets` | 接收单张图片，完成类型、体积、解码和所有权检查后返回 `assetId` |
| `POST /api/jobs`、`GET /api/jobs/:id` | 发送创意和素材 ID 后返回 `202` 与 `jobId`。按所有权返回当前步骤、事件摘要、结果和错误。Create 每 1–2 秒轮询，终态停止，URL 保留任务 ID 方便刷新恢复 |
| `GET /api/games/:gameId/versions/:versionId/preview`、`POST /api/games/:gameId/versions/:versionId/preview/confirm`、`POST /api/games/:gameId/publish` | 预览为作者会话签发短期运行地址。入口读取后，Web 在验证 Shell 消息后确认预览。首次发布在事务内校验当前会话的有效确认，重复发布同一版本返回同一结果 |
| `GET /api/games`、`GET /api/games/:slug` | 公开读取已发布游戏与指定发布版本的元信息、玩法和 manifest 地址 |
| `POST /api/play-events` | 公开 Play 的 Web 父页上报，允许访客调用。校验游戏与发布版本、事件字段和大小，限流并幂等写入，成功返回 `204`。预览沿用任务和运行日志 |

- **任务状态**。`pending → running → succeeded / failed`。阶段从真实事件推导，按规划、实现、验证、打包、上传推进。Worker 以事务领取任务，运行时续约；到期任务重新领取或在重试预算耗尽后标记失败。旧 Worker 写结果前核验当前领取标记，每次尝试使用独立对象前缀或新版本 ID。
- **提交边界**。先完成对象上传和可读性校验，再在同一数据库事务提交版本和任务成功状态。发布事务校验版本归属与就绪状态，更新公开版本指针和发布时间。上传或落库中断时记录对象前缀，供维护者清理无引用产物。
- **错误约定**。API 返回稳定错误码、面向用户的提示和请求 ID。Job 额外提供失败步骤和任务 ID。发布、任务和版本归属均由服务端校验。
- **Play 事件**。`load_start` 标记开始请求 manifest，`load_ready` 在收到 Shell 就绪信号时记录从开始到就绪的整数毫秒耗时，`load_error` 使用受控错误码，`game_over` 在收到结束信号时记录。加载失败优先展示错误，埋点失败不阻塞游玩。事件表只保留协议定义的字段。

### 远端产物协议

- 版本路径为 `games/{gameId}/versions/{versionId}/`。包含 `manifest.json`、`index.html`、`runtime-shell.js`、Coder 生成并经 Validator 验收的 `game.js`、封面与 `assets/`。打包器用可信模板生成入口，并安全序列化 Shell 所需的版本数据。素材复制到版本内，所有公开和预览资源都通过独立运行域读取。
- manifest 包含 `protocolVersion`、`gameId`、`versionId`、`entry`、`title`、`instructions`、`cover` 及以素材 ID 标识的资源清单。使用受校验的同包相对路径。运行服务按版本前缀读取对象并设置正确的 MIME。前端校验协议版本、版本 ID 和入口。
- **封面**。有效的用户封面图经解码和转码后保存为 `cover.webp`。用户未上传封面时，打包器用已转义的游戏标题和校验后的主题色生成 `cover.svg`。SVG 来自固定模板，禁用脚本、外链和用户 SVG 输入。封面和其他必需对象一起通过上传可读性校验才允许发布。Home 图片加载出错时用卡片内的标题和主题色兜底，避免出现破图。
- 公开 Play 根据 API 提供的版本地址，从运行域取 manifest 并加载 iframe 入口及资源。运行服务只转发符合发布记录的对象，允许 Web 来源跨域读取 manifest。预览使用短期、限定版本前缀的签名地址，同一包的相对资源继承路径中的预览凭证。预览响应禁用缓存和 Referrer，运行日志记录对象键并去除签名。浏览器 Network 和运行服务日志可对应到对象键。
- 公开列表和详情只返回当前发布版本。Runtime 允许仍处于公开状态的作品读取被替代且仍为 `ready` 的旧版对象，从 `superseded_at` 起最多 10 分钟。撤销版本立即返回 `404`。公开对象响应保留 `no-store`。后续更新公开版本时，发布事务须在切换指针的同时为旧版写入 `superseded_at`。本次通过隔离环境的测试事务验证该约定。
- iframe 使用 `sandbox="allow-scripts"` 和严格 CSP。以 `default-src 'none'` 为基线，按运行包限定脚本与图片来源，`connect-src 'none'`，禁止内联业务脚本和动态执行，用 `frame-ancestors` 限定 Web 来源。业务凭证不进入运行域脚本或静态包。

### Runtime Shell 与 game.js 契约

| 接口 | 约定 |
| --- | --- |
| `defineGame({ init, update, render })` | `game.js` 注册一次，Shell 在开始前验证三个同步回调。文件加载顺序为 Shell 后 game.js |
| `init({ width, height, seed, assets }) → state` | 初始化游戏状态。Shell 提供已登记素材元信息的只读快照，字段含素材 ID、媒体类型及图像尺寸 |
| `update(state, dtMs, input) → void \| { outcome: 'win' \| 'lose', score?, reason? }` | 每帧推进状态。Shell 提供有限的帧间毫秒值、键盘和指针快照。终态分数为有限数值，原因采用限长文本，Shell 只发送一次结束信号 |
| `render(state, draw) → void` | 调用 `clear / rect / circle / line / text / image`。Shell 持有实际 Canvas context，`image` 仅接收 manifest 登记的素材 ID |

Shell 负责加载素材、计时、输入、渲染调用、重开和异常捕获。父页在 iframe 加载前生成随机会话值，Shell 以配置的 Web origin 为目标发送 `ready`、`runtime-error` 和 `game-over`。父页验证 iframe 窗口引用、沙箱来源、会话值和消息结构，再更新界面和触发埋点。加载就绪以 Shell 初始化成功为准，父页设置超时。MVP 的校验、浏览器隔离和限时冒烟验收覆盖可观测运行故障，硬 CPU 配额列入已知问题。

## 3. Multi-Agent 工作流实施约定

| 步骤 | 输入与输出 | 通过条件 |
| --- | --- | --- |
| Planner Agent | 创意与素材描述 → 经 Zod 校验的 `GameDesign`，包含机制、操作、目标、胜负规则和素材用途 | 玩法可表达，胜负条件明确，素材用途具体 |
| Coder Agent | `GameDesign`、Runtime 契约和已登记素材 → 真实 `game.js` 源码 | 独立模型调用，消费规划工件，代码实现具体游戏机制 |
| Validator 与修复 | Acorn 解析 JS，执行 AST 与协议校验。失败将原代码和 `{ code, line, column, message }` 反馈给 Coder，最多两次修复，每次从头校验 | 通过 JS 语法、能力白名单、注册协议和素材引用检查；修复预算用尽进入 `failed` |
| 打包与保存 | 通过 Validator 的 `game.js` → 可运行对象包、manifest、封面、版本记录 | 包对象均可读才开放预览，由真实浏览器用于运行验收 |

- Validator 使用 AST 符号和成员白名单核验，拒绝未知全局、动态属性逃逸、代码动态构造、模块导入和协议外调用。禁止 `fetch`、`XMLHttpRequest`、`WebSocket`、`eval`、`Function`、`window.parent`、`document.cookie` 等。对代码体积、注册次数、回调签名、绘图和素材引用做显式检查。生成代码在受限浏览器环境运行，Worker 负责解析、检查、打包和上传。
- 图片上传按 PNG/JPEG/WebP 白名单处理，校验真实类型、文件大小和解码尺寸，使用系统生成的对象键。有附图时，Planner 同时接收素材元信息和经校验、最长边 768 像素的 WebP 缩略图。Coder 通过登记 ID 使用图像。Create 显示缩略图发送与发布后图片可读的提示，架构文档记录接口和数据范围。
- 创意和素材说明按不可信数据处理。凭证只进入服务端配置。事件记录阶段、耗时、脱敏摘要和可用用量。可疑发布内容由维护者按游戏 ID 撤下并保留处置记录。
- 模型调用每步设超时。允许的局部 Mock 仅通过显式配置启用，在页面、日志和完成度中标明，并沿用真实任务编排、校验、持久化和发布。真实请求、校验或测试失败时禁止自动切换 Mock、降级或跳过校验。

### P0 模型探测

Node.js 22+ 下，将 `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL` 注入当前进程环境后执行 `node scripts/probe-model.mjs`。使用 HR 给定的 API base URL 和模型名，作业目标为 `gpt-6.2-sol`。`OPENAI_BASE_URL` 支持 HTTP 和 HTTPS，拒绝 `.example` 占位域名、非法 URL，以及含凭证、查询参数或片段的 URL。脚本只向配置的 Responses API 发起请求，分别验证文本应答和合成图片颜色识别，记录 HTTP 状态、响应结构、探测结果和毫秒耗时。脚本不输出请求体、原始响应、URL 或凭证。

本地通过公司提供的 HTTP 中转地址调用 `gpt-6.2-sol` 的 Responses API。以下耗时为脚本记录的单次端到端耗时。

| 探测 | 结果 | HTTP 状态 | 耗时 | 实测验证 |
| --- | --- | --- | --- | --- |
| 文本 | `passed` | 200 | 4,985 ms | 响应结构通过校验，返回预期文本 |
| 图片 | `passed` | 200 | 5,117 ms | 响应结构通过校验，正确识别合成测试图的颜色 |

## 4. 48 小时执行顺序

| 时段 | 开发动作 | 离开该阶段前验证 |
| --- | --- | --- |
| 0–2h | 锁定玩法范围、数据模型、Runtime 契约、Compose 端口，准备探测和提交规范 | P0 文件定稿；有凭证时记录真实探测结果，缺配置时登记待测项 |
| 2–8h | 建 Compose、迁移和存储初始化；放入一个可玩包；实现 Home、Play、运行域入口与最小加载状态 | 访客点开样例可操作，Network 可见 manifest、入口和 bundle，运行服务能关联 MinIO 对象键。提交启动和游玩链路 |
| 8–15h | 实现 Auth、图片上传、聊天式 Create、任务 API、Worker 领取和进度轮询 | 注册、刷新、退出、未登录拒绝和素材所有权验证通过。Worker 真实事件能驱动状态，重启后可查询任务。提交账号和任务基础 |
| 15–24h | 接入两个 Agent、AST 校验与限次修复、产物打包上传、版本写入、预览与发布 | 用新创意完成一次登录至访客游玩的全链路，附图实际出现在游戏里。保存任务 ID、版本 ID 和证据。提交生成与发布闭环 |
| 24–34h | 准备并还原三个样例、替换占位 UI、完善异常反馈和安全校验、执行集成与浏览器验证 | 失败能从页面和日志定位，按实测耗时校准任务超时，新环境可初始化 3 个样例。提交测试与样例 |
| 34–42h | 用全新 Compose 环境按 README 复跑，整理设计、栈、测试、完成度、AI 协作和 OAuth 说明，定稿演示脚本 | 从干净环境可启动，证据与提交一致，所有交付路径可访问 |
| 42–48h | 录制五分钟内演示、检查链接和权限、留时间修复阻塞核心旅程的问题 | 提交记录、README、视频、可运行 Demo 和证据齐备 |

每个开发阶段按同一循环执行。

1. 列出用户动作、通过条件和可恢复的失败行为，明确本次改动范围。
2. 让 AI 按该范围实现，审查数据归属、事务边界、状态转换、密钥以及错误路径。
3. 跑目标测试和构建，通过真实入口做一次联调，记录复现命令、结果和证据。
4. 更新 `docs/AI_COLLABORATION_LOG.md`，填写实际 Prompt、AI/人工贡献、审查和修复情况。按 `AGENTS.md` 的暂存与安全自检流程提交。

**进度调整。** 24 小时仍未跑通新创意的公开游玩时，优先排查真实模型、任务状态、产物访问和发布断点，缩小玩法和界面范围。34 小时后以两条用户旅程和干净环境复现为主要验收。

## 5. 验收矩阵与证据

| 验收 | 实际操作 | 通过信号与取证 |
| --- | --- | --- |
| 干净启动 | 新 Compose 项目和空卷，从 README 配置、构建、迁移、初始化样例 | 服务健康，3 个样例都能玩。保留命令、健康状态和初始化日志 |
| Auth | 注册、错密码、登录、刷新、退出；退出后再次打开 Create 和调用任务 API | 会话按预期持续与撤销，提示清楚，未授权入口被拦截 |
| 新创意与素材 | 上传图片，提交新创意，观察阶段，完成后刷新任务页并进入预览 | Agent 摘要有实际产物差异，游戏可操作且显示指定素材，任务和版本能关联 |
| 发布与访客访问 | 发布前用访客访问列表和预览地址以外的公开游戏路径，发布后用新访客窗口进 Home 和 Play | 发布前公开不可见，发布后卡片字段齐全并能游玩；记录入库行、版本和对象地址 |
| 动态播放 | 捕获浏览器 manifest、入口、JS、资源请求，完成一次胜负流程后重开、退出，核对四种 Play 事件 | 远端请求与版本一致，UI 状态正确，成功游玩的事件有实际耗时，失败事件有错误码 |
| 玩法差异 | 用两条玩法要求不同的创意生成并游玩各自结果 | 可从配置摘要和实际操作证明规则差异，例如目标、碰撞结果或胜负条件 |
| 失败与恢复 | 验证语法无效、禁止 API、协议无效、模型超时、上传失败和产物 404；重启运行中的 Worker | 结构化错误最多反馈两次，耗尽后任务失败；过期租约能恢复或失败；Play 能重试或返回 |
| 权限和隔离 | 用另一用户访问素材、任务、预览或发布；验证预览凭证过期、iframe 属性和运行域响应头 | 服务端拒绝越权；公开游玩可访问发布版本，隔离配置可检查 |
| 可观测性 | 从 UI 的任务 ID 查 Worker 事件、数据库版本、对象键与运行日志 | 一条生成任务可端到端关联，无密钥或敏感数据出现在证据中 |

自动化先覆盖 AST、协议与路径校验、任务成功提交、发布可见性和所有权。环境联调覆盖注册至发布至访客游玩的主路径。统一保存测试和构建输出、截图、失败日志及环境说明，放在 `docs/evidence/` 并由 README 索引。

### 维护者现场排障顺序

1. 从 Create 的任务 ID 查状态、阶段、尝试次数、租约和最近错误。结合 Worker 日志判断模型、校验、上传或结果提交在哪一步失败。
2. 从任务找到版本 ID 与对象前缀，检查 manifest、入口、资源响应与发布指针。用对应对象键定位缺失、无权限或 MIME 错误。
3. 按故障选择重新提交生成、重试发布或重试 Play。异常游戏包和内容可通过维护命令撤下。清理前先核对对象前缀有无版本引用，保留处置记录。

## 6. 提交打包

| 必交项 | 提交前检查 |
| --- | --- |
| 1. 源码仓库 | README 链接到 GitHub；至少 3 次可审阅的 Git 提交 |
| 2. Demo | 填写已验证的线上地址。选择本地方案时，提供地址、入口、启动和完整验证方式 |
| 3. Compose 一键启动 | 记录前置条件、`.env` 配置和 `docker compose up --build`。Compose 包含 Web、API、Worker、Postgres、MinIO，以及迁移和桶初始化所需步骤 |
| 4. 示例 | 空环境能初始化至少 3 个样例，标注由 Create 实际生成并发布的样例、复现方法和证据 |
| 5. 环境变量 | `.env.example` 附用途，覆盖 DB、对象存储、Web/运行地址、会话和模型配置；真实密钥保存在仓库外 |
| 6. 系统设计 | `docs/` 记录架构图、接口、数据模型、Agent 分工与方案取舍、存储协议、OAuth、失败恢复、安全、可观测性和已知问题 |
| 7. 演示视频 | README 给出可访问链接，时长不超过 5 分钟。覆盖 Auth、Create、预览、发布、Home、Play、产物请求、数据库记录和前后端服务日志 |
| 8. 技术栈 | README 或设计文档列出前端、后端、数据库、对象存储、Agent、模型和部署方式及选型理由 |
| 9. 测试证据 | 记录已执行命令、结果、手工步骤、关键截图或日志路径 |
| 10. 完成度 | 写清已完成、未完成和 Mock 范围，以及再给一周的优先迭代 |
| 11. AI 协作 | 汇总实际工具、核心 Prompt、AI 贡献比例与估算口径、审查验证方式及代表性人工修复 |

**OAuth 文档最小内容。** 说明 Google 与 GitHub 的登录入口、授权请求、state 校验、回调和服务端换取身份、会话创建，以及邮箱来源与验证规则。设计 `oauth_accounts(user_id, provider, provider_user_id)` 和提供方身份唯一约束。绑定已有账号要求用户证明对现有账号的控制权，记录解绑与新增提供方的扩展位置。

### 4 分 50 秒录制脚本

| 时间 | 镜头 |
| --- | --- |
| 0:00–0:30 | 展示 Home 和三个示例，点击一个即可操作 |
| 0:30–1:00 | 邮箱注册或登录，刷新确认会话，进入 Create |
| 1:00–2:15 | 现场输入新创意、上传图片、提交任务，展示真实状态与 Agent 摘要。保留关键状态镜头，长等待可剪接 |
| 2:15–3:10 | 打开预览，实际操作并展示图片如何被使用，主动发布 |
| 3:10–4:00 | 切到访客窗口，刷新 Home，点进 Play，展示对象请求并操作游戏 |
| 4:00–4:50 | 用同一任务标识展示数据库、对象路径、前后端服务日志，展示退出后访问 Create 的结果 |

**提交前复跑。** 按 README 在独立环境启动并初始化，打开视频链接，检查 GitHub 和 Demo 可访问，再对照验收矩阵把实际完成情况及证据填回 README。

## 7. 六阶段 Milestone 进度表（P0–P5）

| 阶段 | 验收勾选 | 提交证据 |
| --- | --- | --- |
| P0 · 规格与探测 | ☑ 规格、项目规则、忽略规范、Skill 和探测脚本齐备<br>☑ 真实 Responses 文本及图片探测通过 | 安全自检、P0 本地提交及本规格的脱敏实测结果 |
| P1 · Compose 与远端 Play | ☑ Compose 可启动，初始游戏可从 Home 打开<br>☑ 浏览器 Network 证实独立运行域从 MinIO 提供对象 | [真实启动、浏览器请求、MinIO 对象键和可玩截图](evidence/p1/README.md) |
| P2 · Auth 与任务 | ☑ 注册、会话恢复、退出和页面/API 权限通过<br>☑ 图片上传、任务状态、Worker 进度与重启恢复通过 | [权限、真实任务与租约恢复证据](evidence/p2/README.md) |
| P3 · 生成与发布 | ☑ 两个 Agent 完成真实生成，Validator 校验与两次修复上限已验证<br>☑ 两种真实生成玩法完成预览、发布与访客游玩 | [P3 真实模型与联调证据](evidence/p3/README.md) |
| P4 · 验证与样例 | ☑ 空环境有三个可玩样例并标注 Create 来源<br>☑ 四类 Play 事件、错误恢复和安全隔离验收通过 | [测试输出、样例来源与事件记录](evidence/p4/README.md) |
| P5 · 面试交付 | ☑ 复跑 README、红线审计与三模式真实全链路验收通过，文档与证据齐备<br>☑ 录制 ≤5 分钟演示视频并填入 README（[BV1PjUez3Ebn](https://www.bilibili.com/video/BV1PjUez3Ebn/)）<br>☐ 执行 `git push` 同步远端仓库 | [P5 终版收口与全链路实测证据](evidence/p5/README.md) |

### 多轮版本迭代 Milestone

按下表顺序执行。每步运行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build`、Compose 配置/构建/健康检查和对应 Playwright 真实依赖用例。保存脱敏证据，验收通过后勾选并显式暂存、检查暂存内容和本地提交。自动化写入使用独立 Compose 项目和卷。必验场次配置缺失时报错。真实模型与显式 fixture 分别记录结果。

| 步骤 | 交付与通过条件 | 实测 |
| --- | --- | --- |
| 1 · 迁移与状态图 | 空库及 `008 → 009` 升级和重复初始化通过。已有版本 ID、公开指针、归档来源及样例字节可读。三种模式按图路由，规划合规分支通过单测，旧领取无法落库，断点恢复保留修复预算。 | ☑ [实际结果](evidence/version-iteration/README.md) |
| 2 · Runtime 与 Smoke | 隔离 Smoke 服务经 Unix socket 健康检查。`justPressed` 按帧生效。真实 AST 通过的固定坏候选被 Smoke 拒绝，修复候选重新通过两道校验，交替失败合计最多修复两次。三个旧样例仍可玩。 | ☑ [实际结果](evidence/version-iteration/README.md) |
| 3 · API 与 Studio | 登录创作、v1 发布、v2 及 v3 迭代、历史预览与回滚、另一用户访问拒绝、并发冲突、重复提交及重试幂等通过。验证草稿 v2 首发、Remix v1 首发和过时 `create` 草稿版本拒绝发布。访客通过原 slug 读取当前包，旧包宽限及撤销行为可验证。 | ☑ [实际结果](evidence/version-iteration/README.md) |
| 4 · 真实模型与故障注入 | 独立运行真实 Responses 的 Create、Iterate、预览、发布和访客游玩。另以明确标记的测试驱动给一份候选注入运行故障，证实真实模型收到 Smoke 诊断、修复后重新通过并可试玩。 | ☑ [实际结果](evidence/version-iteration/README.md) |
| 5 · 回归与默认站点 | 通过两条题面旅程及三个样例。将通过验收的版本部署至 `http://localhost:5173`，保留数据库和 MinIO 默认卷，访问默认入口核对线上版本与本阶段功能。 | ☑ [实际结果](evidence/version-iteration/README.md) |

## 8. 产品迭代

玩家从欢迎页进入发现广场或创作者中心。发现广场按页加载已发布作品，游玩后可继续探索，登录后可点赞和收藏。创作者在独立工作区提交创意、查看生成状态、试运行并发布，也可保存草稿后从作品管理继续创作。作品管理限本人作品。平台维护者沿用现有版本撤销机制。

### 页面与路由

全站采用浅色画廊与 Liquid Glass 风格，共用半透明面板、背板模糊、圆角和固定顶栏。内容区为顶栏预留空间，发现卡片在画廊宽度充足时显示四列，较窄视口逐级减少列数。键盘与触屏可访问开玩入口。

| 路由 | 页面 | 阶段 |
| --- | --- | --- |
| `/` | 独立欢迎页。提供探索与创作入口，底部封面来自已发布作品。点击探索或向下浏览手势触发淡出并进入 `/discover` | 一 |
| `/discover` | 独立发现广场。卡片显示真实封面、标题、作者、一行简介、核心标签、发布日期和开玩入口。完整简介在卡片内的上滑抽屉显示，长内容在抽屉内滚动，开合时卡片尺寸固定。标签由已加载作品生成，在客户端筛选已加载内容 | 一 |
| `/play/:slug` | 桌面单屏沉浸布局，画布外有右侧互动栏和底部玩法说明。移动端纵排。从发现进入时按原标签筛选查找下一款，可跨过无匹配的分页。返回时恢复筛选和浏览位置。每次仅运行一个 iframe | 一 |
| `/studio` | 创作者中心。按 `job.status`、`job.step` 与 `job.events` 展示五个节点，覆盖创意规划、编写、校验与修复、打包上传、试玩就绪。各阶段显示实际记录的步骤耗时。顶部在排队和运行时每秒更新，终态锁定服务端任务总耗时。失败日志按同一领取内的阶段开始和结束计时。修复徽章取自任务事件，技术日志可展开。旧 `/create?job=…` 继续受会话保护并可恢复任务 | 一 |
| `/login`、`/register` | 共用 Liquid Glass 认证布局，登录后返回允许的站内页面。Google 和 GitHub 入口提供接入说明 | 一 |
| `/studio/drafts/:gameId` | 恢复本人草稿及关联任务，生成、预览并主动发布 | 二 |
| `/studio/works` | 草稿与已发布作品列表，展示草稿附图或当前公开版本的封面，提供继续编辑、删除草稿或打开公开作品 | 二 |
| `/me/bookmarks` | 收藏游戏列表，仅展示当前公开可玩的作品 | 三 |

### 数据与接口

| 数据变更 | 字段与约束 |
| --- | --- |
| `game_drafts` | `game_id` 主键，`user_id`、`prompt`、可空 `asset_id`、`revision`、`created_at`、`updated_at`。复合外键约束作品和素材归属，按修订号检查并发保存 |
| `generation_jobs.draft_revision` | 可空，草稿提交时记录修订号。任务继续保存提交时的 `prompt` 与 `asset_id`。从旧未发布作品最近任务回填草稿，保留任务 ID、版本和公开链接 |
| `game_likes`、`game_bookmarks` | `user_id`、`game_id`、`created_at`，主键为 `(user_id, game_id)`。以作品为互动目标，收藏列表按收藏时间和作品 ID 分页 |

| 接口 | 行为 |
| --- | --- |
| `POST /api/studio/drafts` | 同一事务创建作品与草稿，返回 `gameId` 和 `revision`。创建和保存至少需要一段非空创意或一张本人图片 |
| `GET`、`PATCH /api/studio/drafts/:gameId` | 读取或保存本人草稿，保存需提交 `revision`。冲突返回 `409`，页面保留未保存的编辑 |
| `DELETE /api/studio/drafts/:gameId` | 在同一事务删除本人未公开的作品、草稿及关联任务和版本，成功返回 `204`。仍公开或被其他作品引用时返回 `409` |
| `GET /api/studio/works?tab=&cursor=` | 分页读取本人草稿或已发布作品及最近任务状态。草稿包含附图 ID，已发布作品包含当前公开版本的封面 URL |
| `GET /api/assets/:assetId` | 按当前会话校验素材归属，从私有桶读取附图并禁止缓存 |
| `POST /api/jobs`、`GET /api/jobs/:id` | 增加按草稿修订提交的入口，保留原请求与任务查询。继续执行任务配额、幂等和所有权检查 |
| `GET /api/discover?cursor=&limit=` | 返回 `{ items, nextCursor }`，按发布时间和作品 ID 稳定分页。沿用现有已发布版本查询条件，保留现有游戏列表和详情 API |
| `GET /api/me/game-interactions?gameIds=…` | 批量返回当前会话的互动状态，私有响应禁止缓存 |
| `PUT`、`DELETE /api/games/:gameId/like` 和 `/bookmark` | 幂等地设置或取消互动，验证会话、请求来源和作品公开状态 |
| `GET /api/me/bookmarks?cursor=` | 分页返回个人收藏，过滤已撤下作品 |

生成游戏需要文字创意。首次发布时检查草稿内容，并校验生成结果的提交修订与当前草稿一致。旧修订任务仍可回看。首轮沿用现有首次发布规则、作者会话确认、Sandbox 和 Runtime 安全检查。数据库迁移采用版本化 SQL。

### 实施顺序与验收

| 阶段 | 交付 | 通过条件 |
| --- | --- | --- |
| 一 · 页面重构 | 使用现有真实 API 改造发现、游玩、创作与认证 | 桌面和移动端布局可用，发现与游玩可往返。两条 MVP 旅程、旧任务深链、键盘、触屏以及加载失败重试通过 |
| 二 · 草稿与作品管理 | 接入草稿、续写、作品列表和当前修订发布 | 验证刷新后恢复、旧任务兼容、跨账号隔离、并发保存和过时修订发布拒绝 |
| 三 · 分页与互动 | 接入发现分页、点赞、收藏和个人收藏 | 验证分页边界、登录回跳、重复请求幂等、刷新后一致，以及撤销后的公开入口与收藏列表 |

每阶段执行 `AGENTS.md` 中的 npm、Compose、Playwright 和 Git 检查，保存实际验证结果。

各阶段实测记录见[产品迭代验收](evidence/ui-refresh/README.md)。

**草稿管理补充验收。** 2026-12-18 通过 `npm ci`、Lint、类型检查、39 项单元测试及生产构建。隔离 Compose 使用显式 Responses 测试替身，26 项 Playwright 用例串行通过，覆盖草稿、创作、首发、版本迭代和访客游玩。浏览器验证了空内容提示、仅图片保存、附图渲染、跨账号访问拒绝和一键删除后刷新。隔离 PostgreSQL 直查确认带生成结果的草稿删除后，作品、草稿、任务、版本、打包尝试、检查点和 Agent 事件对应行数全部归零。历史空草稿的首次发布请求返回 `400 EMPTY_DRAFT`。默认 Compose 重建后已核对网页资源、API 健康状态和公开列表，保留原数据库及 MinIO 卷。

**已发布封面补充验收。** 2026-12-18 通过依赖安装、Lint、类型检查、39 项单元测试及生产构建。隔离 Compose 使用显式 Responses 测试替身，草稿、访客游玩和版本迭代共 11 项 Playwright 用例通过。浏览器实际加载首发版本、切换后的版本及回滚后的版本封面，并验证图片请求失败时显示标题。

## 9. 多轮版本迭代

### 数据与发布

- `game_versions` 保存连续版本序号、父版本、设计和变更摘要。按作品行锁分配序号，上传并逐文件回读成功后，与任务成功状态一并提交。迁移以 `(created_at, id)` 排序回填历史序号，从现有规划 checkpoint 回填可用设计，保留未知的历史规划为空。两个手工样例使用固定 Shell 字节，归档样例继续校验原包。
- `generation_jobs` 保存 `create`、`iterate` 或 `remix` 模式，以及基版、需求与生效素材选择。Iterate 接受本人作品的 `ready` 基版，Remix 接受本人 `ready` 版本或其他作品当前公开的 `ready` 版本并创建新作品。跨作者上下文限公开元数据及公开包。每个作品同时接受一个活跃任务，沿用账号配额。重试创建关联原任务的新任务。
- 发布以游戏行锁和 `publication_revision` 原子切换公开指针。首次发布的旧草稿修订校验只适用于 `create`。所有新指针目标要属于该作品、处于 `ready` 且已由当前作者会话预览确认。版本切换与回滚推进修订并保留 `published_at`，旧公开包继续享有 10 分钟读取宽限。相同目标请求可幂等重放。

### 生成与运行

- 保留 Node 22、TypeScript、Zod 4、Responses 适配器和 PostgreSQL 租约。自研 Typed StateGraph 使用声明式节点及条件边。节点工件、下一步和事件在 `claim_id` fencing 下持久化。老任务沿用已有工件和修复预算，当前静态和冒烟规则决定是否重跑校验。
- SafetyGuard 先做轻量规则检查。模型合规判定合并在 Planner / IterationPlanner 的同一次调用中，分别用严格 Zod 判别联合体约束 `allow + design` 和 `block + reasonCode`。迭代允许分支增加 `preservedRules` 和 `changes`。明确拦截记录 `CONTENT_BLOCKED`。模型异常沿用对应错误码。
- Create 走 Planner 与 Coder。Iterate 和 Remix 读取可信定位的实际基版代码及素材，再走 IterationPlanner 与 Patcher，输出完整候选和摘要。Acorn 静态校验通过后执行 Headless Smoke。两道校验的结构化诊断共用两次修复预算。打包要求候选摘要匹配两道校验凭据。
- Smoke 使用独立 Node 服务和共享 Unix socket。Dockerfile 固定 Worker 与 Smoke 的 UID/GID。Smoke 容器使用 `network_mode: none`、`read_only: true`、受限 `/tmp` tmpfs 及进程和内存限制。启动清理残留 socket，健康检查通过 socket 请求；每候选在限时子进程中使用受限 Canvas 和确定性键盘、指针场景检测异常、非有限值、零有效绘制及附图未绘制。
- 本阶段 Runtime 协议只增加 `input.justPressed.includes(key)` 和 `input.pointer.justPressed`，保留旧包协议和隔离。`roundRect`、`polygon`、`arc`、`gradient`、`imageEx` 和独立 `playSfx(...)` 属于下一阶段。

### API 与工作区

- 扩展 `POST /api/jobs` 和 `GET /api/jobs/:id`，保留旧提交形状。详情公开给作者本人，包含模式、规划与变更、落库 Token 及估算成本覆盖状态。增加作品版本历史、任务历史和 `POST /api/jobs/:id/retry`。历史使用游标分页。
- `/studio` 与 `/studio/drafts/:gameId` 显示多轮指令、版本选择和预览发布，作品管理提供已发布作品的继续迭代入口。保留 `/create?job=…` 与 `/studio?job=…` 恢复。Remix 本期通过 API 发起，派生作品可在 Studio 编辑。Play 的 Remix 入口属于下一阶段。

### 模型生成稳定性修正

- 首次 Coder 或 Patcher 请求前记录 `coding/started`。修复前沿用已记录的修复开始事件。
- Planner 超时 45 秒，Coder 和 Patcher 每次超时 150 秒。网关支持时可通过 `OPENAI_REASONING_EFFORT` 配置思考强度，留空时省略该字段。
- 静态回调预算为 40,000 加权 AST 节点，循环与嵌套上界和隔离 Smoke 共同约束生成脚本的运行量。生成提示建议采用 16–24 个实体、至多 24 颗背景星，并使用小写 WASD 字面量。

## 10. 搜索统计、Remix 入口与 GitHub OAuth

本阶段按用户确认范围补齐三项能力：发现广场搜索与游玩/点赞统计、Play 页 Remix 二创入口与溯源展示，以及 GitHub OAuth 授权登录与账号绑定/解绑。

### 搜索、筛选与游玩/点赞统计

- `GET /api/discover` 扩展可选参数 `q`（1–60 字符，转义 `%`、`_`、`\` 后按标题、简介、作者与标签匹配）与 `tag`（精确匹配 `tags`），维持 `(published_at DESC, id DESC)` 键集分页，并返回 `availableTags` 供标签栏在筛选时保持稳定。`/api/me/bookmarks` 维持 `{ items, nextCursor }` 形状不变。
- `GET /api/games`、`GET /api/games/:slug` 与 `GET /api/discover` 的作品对象增加 `playCount`（`play_events` 中 `event_type = 'load_ready'` 的去重会话计数）与 `likeCount`（`game_likes` 实时计数），由部分索引和外键索引支撑查询。`PUT / DELETE /api/games/:gameId/like|bookmark` 继续返回 `204`，前端同步更新点赞计数。
- Discover 提供关键词搜索栏、服务端标签筛选与清空筛选入口；Play 页「下一款」沿用当前搜索词与标签筛选跨页查找。

### Play 页 Remix 二创入口与派生溯源

- `games` 增加 `remixed_from_version_id` 外键，Remix 建作品时原子写入并回填历史 Remix 作品。删除草稿同步校验无其他作品经该字段引用。Worker 跨作者读取 Remix 基版收紧为仅允许源作品当前公开版本或已被替代的曾公开版本。
- 公开卡片与详情仅在源作品当前仍公开且已发布版本为 `ready` 时返回 `remixedFrom: { slug, title, author }`，源作品私密或被撤下时自动省略，不泄漏私密或违规标题。
- Play 页右侧栏新增「Remix」入口，未登录先跳登录并回跳 `/studio/remix/:slug`；`/studio/remix/:slug` 展示源作品信息、修改需求与素材继承/移除/替换策略，提交至现有 `POST /api/jobs`（`mode: 'remix'` + `Idempotency-Key`）后进入 Studio 进度与发布流程。

### GitHub OAuth 授权登录与账号绑定

- 新增 `oauth_accounts`（唯一约束 `(provider, provider_user_id)` 与 `(user_id, provider)`）与 `oauth_states`（单次消费、10 分钟过期、绑定浏览器 Cookie 与发起会话，`session_hash` 外键级联删除）。
- `GET /api/auth/providers` 暴露渠道启用状态。仅当服务端配置真实 `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET` 时启用 GitHub OAuth；未配置时直访授权路由返回 `503 OAUTH_NOT_CONFIGURED`，不静默降级。
- 登录入口 `GET /api/auth/oauth/github` 使用 PKCE S256、随机 `state` 与 `SameSite=Lax; HttpOnly` 浏览器绑定 Cookie；回调 `GET /api/auth/oauth/github/callback` 原子消费 `oauth_states`、服务端换取身份并仅采用已验证主邮箱（`primary && verified`），`access_token` 用后即弃。命中已绑定身份直接登录并轮换 `game_session`；命中未绑定的已有本地邮箱时拒绝自动合并并返回 `EMAIL_EXISTS_LINK_REQUIRED`。
- 新增 `/me/account`（账号设置）与 `GET /api/auth/account`、`POST /api/auth/oauth/github/link-start`、`DELETE /api/auth/oauth/github`。绑定与解绑均要求当前会话并通过本地密码重新验证控制权，操作成功后轮换业务会话；无本地密码且无其他登录方式时拒绝解绑并返回 `409 LAST_AUTH_METHOD`。

### 阶段验收表

| 阶段 | 交付与通过条件 | 实测 |
| --- | --- | --- |
| M1 · 搜索与统计 | 迁移 `010` 升级与空库通过。搜索标题/简介/作者/标签及特殊字符转义通过，服务端标签筛选与跨页下一款通过，`playCount` / `likeCount` 实时与刷新一致。 | ☑ [实际结果](evidence/bonus-polish/README.md) |
| M2 · Play Remix 入口与溯源 | Play 页未登录回跳与登录发起 Remix、Studio 生成/预览/发布、公开溯源展示、撤销源作品后自动隐藏溯源及跨作者未发布基版拒绝通过。 | ☑ [实际结果](evidence/bonus-polish/README.md) |
| M3 · GitHub OAuth | 迁移 `011` 通过。未配置返回 `503`；跨站回调登录建档、复登、同邮箱拒合并、密码复核绑定/解绑、防抢绑、重放 state 拒绝与防锁死（`409 LAST_AUTH_METHOD`）在隔离环境通过。 | ☑ [实际结果](evidence/bonus-polish/README.md) |
| M4 · 文档与默认站点 | 同步更新架构、README 与 AI 协作记录，重建默认 Compose 站点 `http://localhost:5173`（保留默认卷）核对上线版本。 | ☑ [实际结果](evidence/bonus-polish/README.md) |

## 11. 真实邮箱注册校验（SMTP + DNS MX + 验证码）

本阶段按用户确认范围补齐真实邮箱注册校验：

- **数据迁移（`012_email_verification.sql`）**。`users` 新增可空 `email_verified_at`（历史本地账号保留兼容，新注册与 GitHub 已验证主邮箱写入验证时间）；新增 `email_verification_codes`（存盐值与 SHA-256 摘要后的 6 位验证码、过期时间、尝试次数与消费时间）。
- **发信与预检（`apps/api/src/email.ts`）**。实现通用 SMTP 客户端（支持 465 隐式 TLS、587 `STARTTLS`、`AUTH PLAIN` / `AUTH LOGIN` 与 UTF-8 MIME Base64 编码，公网凭据强制 TLS）。发码前通过 `dns.promises.resolveMx` 校验域名并拒绝 RFC 7505 Null MX 与无 MX 域名（`400 EMAIL_DOMAIN_INVALID`）；SMTP `RCPT TO` 拒收（`550`/`553`/`554` 等）返回 `400 EMAIL_RECIPIENT_REJECTED`；发信认证失败返回 `502 EMAIL_SMTP_AUTH_FAILED`。
- **严格模式与防刷**。未配置 `SMTP_HOST` / `SMTP_FROM` 时，`GET /api/auth/providers` 暴露 `emailVerification: { enabled: false }`，`POST /api/auth/email-codes` 与 `POST /api/auth/register` 均返回 `503 EMAIL_NOT_CONFIGURED`，不静默降级。发码限制同邮箱 60 秒冷却（`429 EMAIL_CODE_COOLDOWN` + `Retry-After`）、每小时 5 次与单 IP 频控；验证码 10 分钟有效、最多尝试 5 次（`400 EMAIL_CODE_LOCKED`），注册事务内 `FOR UPDATE` 原子消费。
- **前端与测试**。`/register` 新增 6 位邮箱验证码输入、倒计时发码按钮及未配置 SMTP 提示；`/me/account` 展示邮箱验证状态。单元测试（`tests/email-verification.test.ts`）与隔离 Compose 真实 TCP SMTP 测试桩（`tests/fixtures/compose.smtp.yaml`、`tests/e2e/email-verification.spec.ts` 及全量 11 个规格 30 项 E2E）均已通过。
