# Museplay 系统架构

## P1 · 公开游戏

```mermaid
flowchart LR
  Browser["浏览器 · 欢迎页 / 发现 / Play"] --> Web["Web · Nginx"]
  Web -->|同源 /api| API["API · Fastify"]
  API --> DB[("PostgreSQL")]
  Browser -->|manifest / sandbox iframe| Runtime["Runtime · 独立运行域"]
  Runtime -->|校验已发布版本| DB
  Runtime -->|读取版本包| MinIO[("MinIO 私有桶")]
  Init["初始化 · SQL 迁移与样例"] --> DB
  Init --> MinIO
  Access["初始化 · Runtime 只读身份"] --> MinIO
```

- `GET /api/games` 返回已发布卡片。卡片包含标题、作者、简介、标签、封面地址和发布时间。详情 `GET /api/games/:slug` 额外返回玩法说明和指定版本的 manifest 地址。
- `users → games → game_versions` 表达作者与版本。复合外键约束发布指针只能指向同一游戏的版本。API 和 Runtime 同时要求版本为 `ready` 且游戏已有发布时间。
- 初始化以 PostgreSQL advisory lock 串行执行。版本化 SQL 与迁移记录在同一事务提交。样例对象写入后从 S3 回读并比较字节，随后在数据库事务登记版本和发布指针。重跑时复用同一版本与发布时间，发现同键内容差异时报告初始化失败。
- 版本包前缀为 `games/{gameId}/versions/{versionId}/`。样例包含 manifest、HTML、Shell、CSS、游戏脚本和封面。Runtime 校验 ID、发布状态、路径和 MIME，经 S3 SDK 读取对象。本地初始化为 Runtime 单独配置存储身份，允许读取样例桶下的 `games/*` 并列举该桶。列举权限让 MinIO 对缺失对象返回明确的 `NoSuchKey`。切换 S3 兼容端点时沿用相同对象键，权限由提供方配置。
- Web 从 API 得到 manifest 地址，校验独立主机、版本及包入口，再加载沙箱 iframe。Runtime 对 manifest 仅开放已配置 Web 来源的跨域读取。HTML 使用默认拒绝的 CSP，开放该版本的两份脚本与 CSS，禁止连接和表单提交，并将嵌入来源限定为 Web。Runtime 将已配置的 Web origin 写入响应 HTML 的 meta 元素，Shell 以该来源为消息目标。页面给 iframe 加 `sandbox="allow-scripts"`，同时检查消息来源窗口、沙箱来源、会话值和消息结构。
- Shell 管理 Canvas、键盘与指针输入、时间步和绘图。它向 Play 通知就绪、失败和游戏结束。Play 对加载设超时，提供重试、重开和返回发现广场。Runtime 日志记录成功、缺失或读取失败的对象键，请求与证据可按版本路径关联。

## P2 · 账号与任务

- 邮箱规范化后唯一。密码用随机盐和 scrypt 派生。服务端在 PostgreSQL 存储会话凭证的 SHA-256 摘要，使用 7 天有效的 HttpOnly、SameSite=Strict Cookie。Web 使用 HTTPS 时设置 Secure。退出删除会话记录。
- 上传 API 只接受单张 PNG、JPEG 或 WebP，完整解码并重新编码，限制 5 MiB 与 4096 像素边长。素材写入私有桶的 `uploads/{userId}/{assetId}.{ext}`。数据库记录归属、媒体类型、尺寸、长度及摘要。API 仅可写入和清理素材，Worker 可读素材，Runtime 可读版本包。任务事务创建草稿游戏，外键约束任务、作者和素材归属。
- Worker 用 `FOR UPDATE SKIP LOCKED` 领取任务。租约为 30 秒，每 10 秒续约，最多领取 3 次。进度、终态与对应事件原子提交，写入需匹配当前领取标记和未过期租约。Create 保留 URL 中的任务 ID，每 1.5 秒轮询，在终态停止。
- Worker 从私有桶读回素材并核对媒体类型、长度和摘要。素材缺失或完整性检查失败时返回 `ASSET_UNAVAILABLE`。依赖请求中断时，任务可在租约到期后重领。上传素材请求无法确认时，API 返回 `ASSET_UPLOAD_FAILED`，并记录待核查对象键。

## P3 · 生成、预览和发布

```mermaid
flowchart LR
  Create["Create"] -->|"签发预览 / 发布"| API["API"]
  Create -->|"提交 / 轮询"| API
  API --> PG[("PostgreSQL · 任务 / 工件 / 版本")]
  Worker["Worker"] -->|"领取 / 提交版本"| PG
  Worker -->|"独立请求"| Planner["Responses · Planner"]
  Worker -->|"独立请求"| Coder["Responses · Coder"]
  Coder --> AST["Acorn Validator"]
  AST -->|"失败时提交诊断"| Coder
  AST -->|"通过"| Pack["打包与回读"]
  Pack --> S3[("MinIO 私有桶")]
  Create -->|"短期签名路径"| Runtime["Runtime · 独立运行域"]
  Home["Home / Play"] -->|"发布版本路径"| Runtime
  Runtime --> PG
  Runtime --> S3
```

- Worker 校验上传图片后，用其生成最长边 768 像素的 WebP 缩略图。Planner 的 Responses 请求包含创意、素材 ID、媒体类型、尺寸和该缩略图。无附图任务仅发送文本。Coder 的请求包含经 Zod 校验的设计、Runtime 能力说明及素材 ID，修复时另附上一份候选和结构化诊断。图片缩略图只发给 Planner。所有调用使用 `store: false`，Planner 超时 45 秒，Coder 与 Patcher 每次超时 150 秒。支持 Responses 思考强度的模型和网关可配置 `OPENAI_REASONING_EFFORT`，留空时省略该字段。
- `generation_checkpoints` 保存规划、最近候选、校验诊断、已通过的摘要和规则版本。Worker 在发起修复前持久化保留序号，每个任务最多消耗两次。进程中断后复用已提交的工件。`agent_events` 记录各阶段、耗时和模型返回的可用 token 用量。浏览器只展示受控摘要。
- Acorn Validator 核验单次注册、同步回调、局部绑定、受限语法与绘图、素材引用以及静态执行成本。Worker 只解析源码。通过后的源码与固定 HTML、Shell、CSS、manifest、封面及登记素材组成版本包。自带素材的封面转码为 WebP，无素材的封面由固定 SVG 模板生成。
- `generation_package_attempts` 在上传前保存候选版本。每次领取使用独立对象前缀，Worker 逐项读回核对 MIME、长度和 SHA-256。数据库短事务检查当前领取，写入 `ready` 版本、成功状态和完成事件。候选版本无引用时，可用任务领取序号和版本记录核查孤立前缀。数据库提交结果不明时先按结果版本对账。维护清理应等待旧领取失效及在途请求结束。
- `POST /api/jobs` 在账号行锁内检查配额。每个账号最多有 2 个排队或运行的任务，每小时最多接受 10 个新任务。Create 重试未确认的提交时复用 `Idempotency-Key` 和已上传素材 ID。存储中断按阶段保存可重试错误，领取用尽后用仍适用的阶段错误解释终态。
- `GET /api/games/:gameId/versions/:versionId/preview` 要求作者会话和就绪版本，返回有效期 10 分钟的签名 manifest 路径。Runtime 记录预览入口已读取。Web 收到对应 iframe 的就绪消息后通过 `POST /api/games/:gameId/versions/:versionId/preview/confirm` 提交确认。首次发布在游戏行锁事务内核对同一会话、版本和有效确认。重复发布同一版本返回首次发布时间。预览确认依赖可信 Web 客户端报告，服务端可核实入口已读取。Home、Play 和公开 Runtime 从当前发布指针读取。维护者可撤销已就绪的草稿或已发布版本，数据库保留原因和时间。
- API 与 Runtime 共享独立预览签名密钥。每份签名有独立随机值。Runtime 对包内每一文件分别验签，并查询版本和签发会话是否仍有效。持有地址的浏览器在签发会话有效期间可以读取对象，退出该会话或撤销版本会拒绝后续访问。Runtime 禁用缓存与 Referrer，服务日志记录去掉签名的对象键。部署时应对代理访问日志中的签名路径做脱敏。
- 预览与公开 Play 复用 `sandbox="allow-scripts"`、版本范围 CSP、Shell 消息校验和等待超时。Shell 约束每帧绘图调用、绘图参数和持久游戏状态大小。对新生成的附图版本，Web 等待 Shell 报告有正面积的附图绘制与画布相交后才提交确认。实际素材像素和玩法结果由浏览器验收。旧版本继续使用上传时的 Shell。
- API 的对象存储身份只负责上传素材。Worker 读取 `uploads/*`，写入和回读 `games/*`。Runtime 只读 `games/*`。Compose 内的服务当前共用数据库角色，应用通过权限查询和数据库约束隔离作者操作。沙箱和静态预算约束脚本执行，浏览器硬 CPU 配额仍属已知问题。
- [P3 联调记录](evidence/p3/README.md)包含真实 PostgreSQL、MinIO 和浏览器验证。测试专用 Responses 替身仅通过独立 Compose 配置启用，任务事件和 Worker 日志会标识。两种真实模型玩法均完成预览、发布和访客游玩。

## P4 · 样例还原与 Play 事件

- `init` 导入两个手工样例与一个真实 Create 归档版本。归档包含原始游戏与版本 ID、原发布时的独立运行包和 SHA-256。空环境用样例作者展示，还原版本用 `archived_source_job_id` 关联脱敏的原任务证据。已有该生成版本的环境保留原作者、生成任务关联和发布状态。
- 公开 Play 在请求 manifest 前发送 `load_start`，收到可信 Shell 就绪信号后发送 `load_ready` 和实际耗时。加载或运行失败发送带受控错误码的 `load_error`。实际结束发送 `game_over`。每次重开或重试生成新的游玩会话 UUID。预览继续依赖任务和运行日志。
- `POST /api/play-events` 接受同源访客请求，校验事件字段与当前发布版本。Nginx 覆盖转发的客户端地址，API 对每个客户端每分钟最多接受 120 个请求，每进程最多 6,000 个。限流状态只存在于进程内。
- PostgreSQL 按游玩会话和事件类型去重。事件表保存会话 ID、游戏及版本 ID、事件类型、服务端时间，以及适用的耗时或错误码。前端异步发送，事件提交失败时界面仍可正常游玩。 [P4 实测](evidence/p4/README.md)

## 产品迭代 · 草稿、发现与互动

```mermaid
flowchart LR
  Studio["创作者中心 / 作品管理"] -->|"草稿修订 / 生成 / 发布"| API["同源 API"]
  Discover["欢迎页 / 发现 / 游玩 / 我的收藏"] -->|"真实封面 / 游标分页 / 点赞 / 收藏"| API
  API --> PG[("PostgreSQL · 草稿 / 任务 / 发布 / 互动")]
  Worker["Worker"] -->|"读取任务快照并提交版本"| PG
  Worker -->|"校验后打包"| S3[("MinIO 私有桶")]
  Studio -->|"短期预览地址"| Runtime["独立 Runtime"]
  Discover -->|"公开版本地址"| Runtime
  Runtime -->|"核对版本授权"| PG
  Runtime -->|"读取包"| S3
```

- `/studio/drafts/:gameId` 按作者恢复草稿。生成任务保存提交时的创意、素材 ID 与修订号，后续草稿修改不影响在跑的任务。草稿保存、按修订生成和发布持同一游戏行锁，冲突返回 `409`，界面可读取最新修订并保留当前编辑。旧未发布任务回填草稿，兼容旧任务链接与提交形状。
- `/studio/works` 仅查询当前作者。草稿按更新时间分页，已发布按发布时间分页。首次发布要求当前草稿修订、同一作者会话的有效预览确认及就绪版本。
- 欢迎页 `/` 取发现接口的首批封面预览，探索 CTA 与向下浏览手势切到 `/discover`。广场标签从已加载的发布卡片派生。返回广场时恢复已加载页、筛选、卡片位置与焦点。
- `/studio` 从任务状态、当前步骤和事件映射五段进度。显示的百分比按阶段映射。执行阶段汇总各自的步骤耗时，顶部优先采用终态事件记录的总耗时。修复徽章来自真实修复事件，折叠区保留任务 ID、创意与技术日志。
- 桌面 Play 将沙箱画布、竖排互动栏和玩法信息装入一个视口。移动端采用纵向布局。固定顶栏由 Web 外壳为各路由统一预留高度。
- `GET /api/discover` 和 `GET /api/me/bookmarks` 按微秒时间戳和游戏 UUID 做键集分页。发现按发布时间，收藏按收藏时间。公开列表、详情和互动读取沿用当前的已就绪发布状态。Runtime 额外核验版本对象键，并为仍公开的作品提供 10 分钟的旧版对象读取宽限。撤销可立即终止版本读取。
- 点赞、收藏使用 `(user_id, game_id)` 唯一键，`PUT` 与 `DELETE` 幂等。写操作验证同源请求、会话和作品可见性，并与撤下操作按游戏行锁排序。互动与收藏查询仅返回本人状态。撤下后接口过滤该作品，数据库可保留已有互动记录。 [验收记录](evidence/ui-refresh/README.md)

## Google 与 GitHub OAuth 接入与设计

GitHub OAuth 已实际接通并上线（需在服务端配置 `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET`，未配置时 `GET /api/auth/providers` 返回 `enabled: false` 且直访授权入口返回 `503 OAUTH_NOT_CONFIGURED`）。Google OAuth 保持设计态并预留相同提供方接口与数据约束。

- **发起与跨站绑定**：登录入口 `GET /api/auth/oauth/github` 与已登录主动绑定入口 `POST /api/auth/oauth/github/link-start`（要求同源变更检查并通过 `scrypt` 校验当前本地密码）均生成 32 字节随机 `state`、32 字节浏览器绑定令牌和 PKCE S256 材料，连同受白名单校验的 `return_to` 写入 `oauth_states`（10 分钟过期）。浏览器绑定令牌通过 `oauth_binding`（`HttpOnly; SameSite=Lax; Path=/api/auth/oauth`）下发，避免跨站顶层回调被 `SameSite=Strict` 截断；绑定流程同时通过 `session_hash REFERENCES sessions(token_hash) ON DELETE CASCADE` 绑定发起会话，中途退出自动失效。
- **回调与身份换取**：`GET /api/auth/oauth/github/callback` 统一清理 `oauth_binding` 并设 `Cache-Control: no-store` 与 `Referrer-Policy: no-referrer`。先以单条 `DELETE ... RETURNING` 原子消费 `oauth_states`（防重放与并发双提交），再由服务端带 `code_verifier` 换取 `access_token` 并调用 `/user` 与 `/user/emails`（10 秒超时）。仅采用 `primary && verified` 的主邮箱；`access_token` 用后即弃，不落库也不记录日志。
- **建档、防接管与解绑**：`oauth_accounts` 对 `(provider, provider_user_id)` 与 `(user_id, provider)` 均设唯一约束。登录命中已绑定身份直接复用该用户并轮换 `game_session`（`SameSite=Strict`）；未绑定但命中已有本地邮箱时拒绝自动合并（返回 `EMAIL_EXISTS_LINK_REQUIRED`），要求用户先本地登录并在 `/me/account` 输入密码证明控制权后再绑定。解绑 `DELETE /api/auth/oauth/github` 在用户行锁内校验本地密码并保证至少保留一种登录方式（无密码且无其他渠道时返回 `409 LAST_AUTH_METHOD`），成功后轮换会话。新增 Google 等提供方时复用 `oauth_states`、`oauth_accounts` 与会话轮换事务。

## 搜索、统计与 Play 页 Remix 入口

- **搜索与统计**：迁移 `010` 为 `play_events (game_id) WHERE event_type = 'load_ready'` 与 `game_likes (game_id)` 建索引。公开游戏查询按页聚合去重 `load_ready` 游玩数（`playCount`）与实时点赞数（`likeCount`），无需维护易漂移的冗余计数器。`GET /api/discover` 支持 `q`（转义 `%`、`_`、`\` 后匹配标题、简介、作者与标签）与 `tag` 精确筛选，维持 `(published_at DESC, id DESC)` 键集分页并返回全站热门 `availableTags`。
- **Remix 入口与溯源**：`games.remixed_from_version_id` 在 Remix 建作品时原子写入并回填历史记录，删除草稿同步校验无衍生引用，Worker 跨作者读取 Remix 基版收紧为仅限当前公开或曾公开的版本。Play 页右侧提供「Remix」入口（未登录经安全回跳链登录后直达 `/studio/remix/:slug`），提交复用 `POST /api/jobs`（`mode: 'remix'` + `Idempotency-Key`）。公开 API 仅在源作品当前仍公开且已发布版本为 `ready` 时返回 `remixedFrom: { slug, title, author }`，源作品下架或私密时自动隐藏。

## 多轮版本迭代

- 发布指针与版本工件独立。每份生成结果保存在独立 MinIO 前缀，包含父版本、新设计和变更摘要。作者通过同一发布接口更新或回滚，游戏行锁和发布修订串行化操作。浏览器仍访问稳定 slug，并按当前指针加载版本包。旧版对象宽限只适用于已公开后被替换的版本。
- Worker 用声明式 TypeScript StateGraph 执行规则检查、条件规划与生成、AST、Smoke 和上传。模型合规决定与规划一次返回。候选、修复预留、当前节点和事件按领取标记落库。AST 与 Smoke 绑定同一份源码摘要，两类诊断共享修复预算。
- Smoke 在无外部网络的独立服务中运行。Worker 经共享 Unix socket 发送通过 AST 的候选。Smoke 用限时 Node 子进程、独立上下文和受限 Canvas 验证状态、键盘及指针场景和绘制。原样例继续使用各自固定的 Shell。
- 作者从 Studio 恢复任务历史、选择历史版本、预览、重试或发布。Remix 从公开版本或作者自己的就绪版本派生独立作品，当前通过 API 发起。跨作者工作只消费公开包及公开元数据。
