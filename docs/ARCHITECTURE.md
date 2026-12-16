# 系统架构

## P1 · 公开游戏

```mermaid
flowchart LR
  Browser["浏览器 · Home / Play"] --> Web["Web · Nginx"]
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
- Shell 管理 Canvas、键盘与指针输入、时间步和绘图。它向 Play 通知就绪、失败和游戏结束。Play 对加载设超时，提供重试、重开和返回首页。Runtime 日志记录成功、缺失或读取失败的对象键，请求与证据可按版本路径关联。

## P2 · 账号与任务

- 邮箱规范化后唯一。密码用随机盐和 scrypt 派生。服务端在 PostgreSQL 存储会话凭证的 SHA-256 摘要，使用 7 天有效的 HttpOnly、SameSite=Strict Cookie。Web 使用 HTTPS 时设置 Secure。退出删除会话记录。
- 上传 API 只接受单张 PNG、JPEG 或 WebP，完整解码并重新编码，限制 5 MiB 与 4096 像素边长。素材写入私有桶的 `uploads/{userId}/{assetId}.{ext}`。数据库记录归属、媒体类型、尺寸、长度及摘要。API 仅可写入和清理素材，Worker 可读素材，Runtime 可读版本包。任务事务创建草稿游戏，外键约束任务、作者和素材归属。
- Worker 用 `FOR UPDATE SKIP LOCKED` 领取任务。租约为 30 秒，每 10 秒续约，最多领取 3 次。进度、终态与对应事件原子提交，写入需匹配当前领取标记和未过期租约。Create 保留 URL 中的任务 ID，每 1.5 秒轮询，在终态停止。
- P2 Worker 从私有桶读回素材并核对长度和摘要，记录真实的领取、输入检查和重领事件。生成阶段返回 `GENERATION_NOT_AVAILABLE`，素材缺失或完整性检查失败时返回 `ASSET_UNAVAILABLE`。依赖请求中断时，领取在租约到期后可重试。上传请求无法确认时，API 返回 `ASSET_UPLOAD_FAILED`，并记录待核查对象键。

## 后续阶段设计

P3 接入 Planner 与 Coder 的独立 Responses API 调用。Planner 输出经 Zod 校验的设计工件，Coder 使用该工件生成 `game.js`。Acorn Validator 校验生成代码并返回结构化错误，最多两次修复。打包后校验对象可读，再事务提交版本和任务。预览使用限定版本及有效期的地址，发布事务更新公开版本指针。

P4 补齐三个样例与公开 Play 的四类事件。事件通过游戏 ID、版本 ID 与游玩会话 ID 关联，游戏加载失败优先在界面展示。浏览器沙箱与 CSP 约束运行能力，硬 CPU 配额仍是已知限制。

## Google 与 GitHub OAuth 设计

OAuth 接入尚处于设计阶段。登录页分别走 `/api/auth/oauth/google` 与 `/api/auth/oauth/github`。服务端为每次发起生成单次、短期有效的 `state` 和 PKCE S256 材料，绑定当前浏览器，并保存受限的返回页。Google OIDC 请求同时带 nonce。回调先验证并消费 state，再在服务端用授权码和 verifier 换取身份，客户端只收到业务会话 Cookie。

Google 以验证签名、issuer、audience、时效与 nonce 后的 ID token `sub` 标识账号，邮箱采用 `email_verified`。GitHub 从 `/user` 取稳定数字 ID，从授权的邮箱接口选已验证的主邮箱。只有已验证邮箱可用于新账号建档，缺少可用邮箱时引导完成验证。

`oauth_accounts` 存储 `user_id`、`provider` 和 `provider_user_id`，对 `(provider, provider_user_id)` 设唯一约束。已有绑定直接恢复对应业务用户。同邮箱的已有本地用户先登录并重新证明账号控制权，随后从账号设置主动绑定。在事务内检查提供方身份归属，绑定或新建成功后轮换业务会话。解绑要求重新认证，且账号保有可用登录方式。

授权拒绝、回调过期、提供方失败或身份冲突时返回登录页并提示可重试原因。提供方适配器封装授权地址、换码和身份校验，新增提供方时复用会话、绑定事务和错误映射。
