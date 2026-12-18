# AI 协作记录

从功能实现开始记录。每完成一个可验证的步骤就补一条，保留关键 Prompt、人工判断和验收证据，方便面试时复现。记录必要的错误信息，提交前移除密钥、令牌和个人数据。

## 新条目模板

复制以下小节，每个任务保留与验收直接相关的细节。没有出现 AI 错误时可如实写「未发现」，验证未完成时写明待验证项。

### YYYY-MM-DD · 任务名称

- **目标、工具和模型**。本步要交付什么，用了哪个工具、模型及推理强度？
- **关键 Prompt**。贴实际发过的关键 Prompt，带上重要约束和必要上下文。
- **AI 贡献**。AI 负责了哪些设计、实现、排查或验证？哪些输出直接采用，哪些需要调整？
- **AI 出错与人工修正**。原输出有什么问题？人工如何发现、取舍和修正？修正由谁执行？
- **Review 与验证**。人工审查了哪些关键逻辑？执行了什么命令、测试或手工流程，结果如何？
- **证据与待办**。记录提交号、文件、日志或截图路径，以及待验证事项。

## 交付前汇总

- **使用的工具与场景**。全周期使用 **Codex（GPT-6 / GPT-6.2 Sol）** 与 **Antigravity（Gemini，High 推理强度）** 协作完成架构推演、前后端与 Worker/Runtime 编码、SQL 迁移、单测与 E2E 用例编写、缺陷定位及文档同步；配套使用 **OrbStack Docker Compose**、**PostgreSQL 17**、**MinIO**、**Vitest**、**Playwright（Chromium / Chrome）** 与内置浏览器进行全链路真实依赖验证。
- **AI 贡献比例与估算口径**。按代码与测试/文档初稿产出范围估算，**AI 贡献约 90%–93%**（负责规格落地代码、11 份 SQL 迁移、StateGraph 编排、Acorn AST Validator、Smoke 容器、React Liquid Glass 前端、45 项单测与 12 份 Playwright E2E 规格及文档起草），**人工贡献约 7%–10%**（负责拆解里程碑与红线边界、架构与安全取舍拍板、视觉与交互体验评审、真实浏览器与多轮生成手感实测、发现逻辑漏洞并定向要求重构及最终验收入库）。
- **关键 Prompt 与代表性人工修正案例**。
  1. **P1 只读红线复核与最小权限拆分**：人工要求「先别改代码，对照红线只读 review」，暴露出初版 Runtime 复用 MinIO 管理员凭证及 Shell 从 URL fragment 取来源的问题，随即拆分为独立只读身份并由 Runtime 注入 `<meta name="game-web-origin">`。
  2. **P3 多模态入参决策与服务端预览确认**：人工评审 P3 方案时拍板「有附图时让 Planner 直接读图」，并在严格工程复核中发现初版仅靠前端按钮强制先预览、缺乏服务端闭环，随即补齐 `preview_grants` 会话绑定、Shell `asset-drawn` 实绘上报及发布事务强校验。
  3. **P3 批量 AST 诊断与 40k 复杂度预算**：针对《接星星》《橘猫宇航员》真实生成多次触碰复杂度和单条报错耗尽修复机会的问题，人工要求「一次收多条具体诊断并写明修法」，将 Validator 升级为单轮最多返回 12 条行列级诊断、加权预算调优至 40,000，并将 Coder/Patcher 超时延长至 150 秒。
  4. **卡片内上滑抽屉与默认站验收规范**：人工视觉巡检明确「抽屉在卡片内展开且尺寸不变」，并在发现默认 5173 站点未同步重建后，将「验收后必部署并核验默认站、写库自动化走隔离卷」沉淀为 `AGENTS.md` 硬规则。
  5. **多轮迭代附图血缘重构**：人工追问三次迭代附图继承逻辑并指出「上传新图与勾选移除互斥却允许同时操作不合理」，拍板采用方案 A——后端 PostgreSQL 递归 CTE 追溯版本真实附图血缘 + 前端单槽位所见即所得交互。
  6. **P5 真实全链路测试捕获 Remix 换图上传 Bug**：在最终收口跑通 Play 页 Remix 并选择「上传新图片替换」时，真实浏览器立即触发 `400 IMAGE_REQUIRED`，定位到 `apps/web/src/remix.tsx` 误用 `FormData` 字段名 `file` 而非后端要求的 `image`（原 E2E 仅测了 `inherit` 未覆盖 `replace`），当场修复、重建部署并补齐 E2E 回归用例。
- **Review 和测试方法**。建立四层递进校验：① 干净 Node 22 容器执行 `npm ci`、`eslint`、`tsc --noEmit`、45 项 Vitest 单测与 `vite build`；② 隔离 Compose 项目执行空卷 `001→011` 初始化、历史卷原地升级、故障注入（Worker 强杀、MinIO 暂停、模型超时、AST/Smoke 修复耗尽、OAuth 重放/抢绑/防锁死）与 29+ 项 Playwright E2E；③ 默认环境零 Mock 跑通真实 `gpt-6.2-sol` 的一次性创作、多轮迭代升级与真实 Remix 全链路及访客游玩；④ 提交前逐一执行 `git status`、`git diff --cached` 与密钥泄露扫描，确保仓库无 `.env` 或真实凭证。

## 2026-12-16 · P1 Compose 与远端 Play

- **目标、工具和模型**。用 Codex（GPT-6）实现并验证访客从 Home 到独立运行域游玩，使用终端、Docker Compose、Vitest 和 Playwright。
- **关键 Prompt**。「请先读 `AGENTS.md` 和 `docs/SPEC.md`，我们开始执行 P1。先在对话里给一份简洁的实施计划（涉及文件、关键设计、验收方式），等我确认后再写代码。全部实现并自测通过后，同步勾选 `SPEC.md`，按 `AGENTS.md` 的防密钥规范显式暂存并完成本地commit」。
- **分工**。用户确认 P1 实施和验收范围。AI 实现 Compose、迁移、样例、公开接口、Runtime、页面与自动化验证。
- **验证中的修正**。公共 MinIO 镜像无法匿名拉取，改用固定官方源码版本构建。浏览器首轮测试发现跨域沙箱未自动取得键盘焦点，页面增加点击画面提示，测试按访客实际操作进入并校验得分。
- **验证与证据**。完成 npm 验证、空卷 Compose 启动、Playwright 游玩与失败重试、重复初始化和 MinIO 私有访问检查。[P1 验收证据](evidence/p1/README.md)

### 2026-12-17 · P1 OrbStack 复核与修正

- **目标、工具和模型**。用 Codex（GPT-6）、OrbStack、Docker Compose、PostgreSQL、AWS S3 SDK、Vitest 和 Playwright 复核 P1 的真实运行链路，并修复复核发现的两处问题。
- **关键 Prompt**。「我在本机装了Orbstack了，可以直接跑docker命令。然后先别改代码，对照 AGENTS.md 和 docs/SPEC.md 的 P1 验收项做一次只读的review，重点核查一下是不是独立运行域、动态加载，数据库是不是真实入库了，每项给出真实验收证据，检查有没有降级漏项硬编码等等」。用户选中复核发现后要求「修复一下」。
- **AI 贡献**。核对 Home 和 Play 的数据来源、PostgreSQL 发布记录及 Runtime 的 MinIO 读取链路。为 Runtime 增加独立的 MinIO 只读身份，由 Compose 初始化。Runtime 将配置的 `WEB_ORIGIN` 注入入口 HTML，Shell 据此发送消息。初始化把已有样例的发布指针切换到新版，保留原发布时间。
- **AI 出错与人工修正**。用户安装 OrbStack、要求先做只读复核，再明确授权修复。AI 发现初版 Runtime 复用了 MinIO 管理员凭证，Shell 从 URL fragment 读取消息目标来源。复核时首轮浏览器测试命中占用相同宿主机端口的 Lima 实例，AI 比对 API 和 OrbStack 数据库的发布时间后定位到端口冲突，改用临时代理直连 OrbStack 容器重测。
- **Review 与验证**。只读 SQL 查到迁移、样例与发布版本，API 字段与入库记录一致。六份 Runtime 响应与 MinIO 原件的 SHA-256 逐一匹配，匿名读取返回 `403`。修复后在既有 OrbStack 卷上重新构建并启动 Compose，验证 Runtime 读取返回 `200`、带防覆盖条件的写入返回 `403`、缺失对象返回 `404`，权限初始化可重复执行。lint、类型检查、3 项 Vitest 测试、构建和 2 项 Playwright 测试通过，浏览器验证了新版消息来源、实际游玩和失败重试。
- **证据与待办**。P1 初版提交为 `c4a9225`。本条修复已在 OrbStack 的既有卷上验证，修复尚待提交。[P1 初版验收证据](evidence/p1/README.md) · [新版浏览器断言](../tests/e2e/public-play.spec.ts)

### 2026-12-17 · P2 Auth 与任务

- **目标、工具和模型**。用 Codex（GPT-6）、OrbStack、PostgreSQL、MinIO、Vitest 和 Playwright 实施账号、素材、任务及租约恢复。
- **关键 Prompt**。「请先读AGENTS.md和docs/SPEC.md，我们开始执行 P2，先在对话里给一份简洁的实施计划（涉及文件、核心接口、Worker 租约/状态机制、验收方式），等我确认后再写代码」。用户确认「按计划开始」。
- **分工**。用户确认阶段范围和计划。AI 实现数据库迁移、会话和素材 API、Create、Worker 状态流转及测试，审查越权、租约与事务边界。
- **验证中的修正**。首轮 Playwright 的 API 测试把文件路径作为表单文本传递，命中了上传限制。将测试参数改成包含图片字节、文件名和 MIME 的文件字段，从最终构建复跑。
- **验证与证据**。npm 检查与构建通过，Chrome 共 4 项端到端测试通过。独立 Compose 启动成功，验证匿名素材访问拒绝、双 Worker 续约与接管、拒绝旧写入和领取预算耗尽。[P2 验收证据](evidence/p2/README.md)

### 2026-12-17 · P2 反向验收复核

- **关键 Prompt**。「请从『主链路、负向/异常输入、权限与越权、刷新/重启恢复』四个维度反向找漏」，补齐实现与测试，用真实服务运行全量检查。
- **实现与审查**。Codex 核对 SPEC、面试作业与 AGENTS.md，修复非法文本触发数据库错误、上传失败反馈和临时依赖中断的任务处理，拆分素材与游戏包的存储身份。
- **验证中的修正**。故障脚本最初用 Compose 启动单个 Worker 时触发对暂停中 MinIO 的依赖检查，改为启动已选定的容器。Vitest 3 项、Playwright 6 项、数据库租约和故障恢复脚本通过。[P2 验收证据](evidence/p2/README.md#p2-复核)

### 2026-12-17 · P2 阶段验收归档

- **目标、工具和模型**。交付并复核账号会话、图片上传、任务查询和 Worker 租约恢复。使用 Codex（GPT-6）、Docker Compose（OrbStack）、PostgreSQL、MinIO、Vitest 和 Playwright（Chrome）。
- **关键 Prompt**。「请先读AGENTS.md和docs/SPEC.md，我们开始执行 P2，先在对话里给一份简洁的实施计划（涉及文件、核心接口、Worker 租约/状态机制、验收方式），等我确认后再写代码」。用户回复「按计划开始」，验收后要求「请从『主链路、负向/异常输入、权限与越权、刷新/重启恢复』四个维度反向找漏」并明确「不要用 Mock 或跳过断言凑数」。
- **AI 贡献**。AI 实现数据库迁移、会话与素材 API、Create 轮询和 Worker 租约，并编写测试。复核时补上非法文本校验和上传错误反馈，将 API、Worker、Runtime 拆为独立存储身份，并让临时读取中断后的任务可在租约到期后重领。
- **AI 出错与人工修正**。用户确认实施范围，指定恢复默认 5173 端口并停止旧 Lima 实例，再要求按四个维度复核。AI 编写的首轮上传测试误把文件路径当成普通表单字段，后改为发送实际图片字节。故障脚本最初通过 Compose 启动 Worker，误触发暂停中 MinIO 的依赖检查，AI 改为启动指定 Worker 容器并重跑。
- **Review 与验证**。对照验收矩阵检查会话撤销、素材和任务归属、草稿可见性、旧领取标记与重试上限。最终通过 npm 安装、lint、类型检查、构建、Compose 空卷启动、3 项 Vitest、6 项 Playwright 和两项真实依赖验证。强制终止 Worker 后，同一任务在第 2 次领取后结束，终态观测到 0 次额外轮询。
- **证据与待办**。P2 实现提交为 `e8d8012`，复核修复提交为 `befc414`。真实生成成功、预览和发布由 P3 验收。[P2 验收记录](evidence/p2/README.md) · [故障恢复输出](evidence/p2/review-recovery.json)

### 2026-12-17 · P3 生成与发布实现

- **关键 Prompt**。「请先只读研究 AGENTS.md、docs/SPEC.md 和当前已实现的全部相关代码，独立为 P3（生成与发布）设计一份详尽、可直接落地的实施方案」。用户随后明确「重新评估下取舍 3，有附图时是不是让 Planner 直接读图更好？其余按计划开始」。
- **分工与估算**。Codex 依据已确认方案完成迁移、Agent、校验、打包、预览、发布及验证代码。按本轮新增和修改实现工作量估算，AI 约 95%，人工约 5%。人工部分主要为定义阶段范围和调整 Planner 的图像输入。
- **审查与修正**。将修复计数按任务保存，使用旧领取和并发发布用例检查数据库边界。用 Playwright 截取 Canvas，检查已上传图片的实际像素。重跑 P2 卷升级以核对种子版本、发布时间和存储策略。
- **验证与待办**。Node 22 检查、Compose 空卷启动与 P2 卷升级、八项浏览器回归和两项真实模型端到端验收均通过。首轮真实生成暴露了额外开局操作及按键名称不一致，收紧了提示词、Validator 和用例的操作契约。可控的修复上限、真实任务事件和游戏对象证据均已归档。[P3 证据](evidence/p3/README.md)

### 2026-12-17 · P1–P3 工程复核与修正

- **关键 Prompt**。「作为严格的工程 Reviewer，对照 `面试作业.md`、`AGENTS.md` 和 `docs/SPEC.md`」，重点审查 P3 的 Agent、Validator、预览、事务和前端交互，并在确认后修改。用户要求验证全程禁止 Mock。
- **人工与 AI 分工**。用户确认修复范围。Codex 添加会话绑定的预览授权与发布前置检查、生成提交幂等与配额、运行预算和状态刷新，并在隔离 Compose 项目验证真实依赖。
- **验证中的修正**。首轮 P3 试跑遗漏隔离环境的预览签名配置，同账号第二会话的测试请求包含多余字段。为 API 与 Runtime 注入共同的随机签名密钥，按登录输入协议发送字段后复跑。P1 与 P2 改用独立队列，隔开真实模型作业的等待时间。[P3 复核证据](evidence/p3/README.md#工程复核)

### 2026-12-17 · P3 严格复核的踩坑与修复

- **目标、工具和模型**。在 reviewP3 会话用 Codex、Docker Compose（OrbStack）、PostgreSQL、MinIO、Vitest、Chrome 和真实 Responses 核对 P3 的生成、预览、发布与恢复链路。该会话记录的 Codex 模型为 GPT-6.2 Sol，推理强度为 medium。
- **关键 Prompt**。「请作为严格的工程 Reviewer……重点排查一下题面红线/遗漏、安全隔离、事务边界等等，禁止mock。分别给出问题和修复建议，确认后再开始改」。
- **AI 贡献**。静态审查追到发布事务、Runtime 资源准入、生成配额和租约终态，用户确认后由 AI 实现修复。首次发布要求同一会话、同一版本的预览确认。退出撤销该会话的预览授权。任务提交增加幂等与账号配额，存储重领保留具体阶段错误，Create 恢复焦点时刷新公开状态。
- **AI 出错与人工修正**。初版只靠页面按钮强制先预览，静态校验也只确认脚本出现附图调用。用户要求用真实依赖复核，AI 在服务器发布事务加预览确认，在可信 Shell 增加绘制回报与资源预算。撤下样例后重初始化会恢复公开指针，改为在首次登记或符合旧版本迁移条件时设置指针。首轮验收漏配预览签名、第二会话登录带多余字段，补配并改成标准请求。真实生成与存储恢复测试争用同一队列，拆到独立队列后复跑。
- **Review 与验证**。真实 Chrome 完成两款游戏的预览、发布与访客胜利。另验证了跨会话拒绝、退出撤销、同版本幂等发布、并发提交、样例撤下后重初始化及真实存储中断后重领。修复次数耗尽由实际 Validator 和 PostgreSQL 复核。通过的两个真实模型用例均在首轮通过校验。
- **证据与待办**。复核修复提交为 b5813b4。预览确认依赖客户端回报，浏览器硬 CPU 配额仍属已知限制。[工程复核](evidence/p3/README.md#工程复核)

### 2026-12-17 · P3 生成诊断与批量修复反馈

- **目标、工具和模型**。用 Codex、Acorn、Vitest、Docker Compose 和真实 Responses 排查接星星任务的校验失败，减少两次模型修复机会被逐条报错用完。
- **关键 Prompt**。「检查一下失败原因」「你帮我处理修复好这个边界问题呀」「检查一下还没有因为诊断信息太笼统导致coder不懂怎么修的问题，把规则写具体，而且最好收多条诊断，避免一次只能修一条耗光机会了」。
- **AI 贡献**。从 PostgreSQL 读取末版候选的诊断，追到辅助函数接收绘图参数后调用绘图方法。补齐绘图作用域、循环上限、下标和参数数量的规则与修法。Validator 继续检查可独立访问的语句和回调，每份候选最多生成 12 条诊断。Coder 在一次修复请求里收到整批行列和修改要求。任务事件展示诊断数量，绘图违规同时显示原因。
- **AI 出错与人工修正**。真实接星星脚本最终在辅助函数内调用绘图方法。首版只报通用调用拒绝，页面还提示简化玩法。用户指出应该在既定修复次数内提供更多具体信息，AI 据此写明绘图应直接留在 render 中，辅助函数只算坐标等普通数据。复跑首稿另用了不支持的 break，规则补充了用条件或标志位改写的方法。
- **Review 与验证**。前一轮用原创意和仓库样例图走真实接口，一次修复后取得可读预览包。本轮通过确定性样本验证同一候选的多个独立错误一次返回、作用域与循环预算继续生效、诊断数量上限及整批传给 Coder。Node 22 容器的安装、lint、类型检查、20 项 Vitest 测试和构建均通过。
- **证据与待办**。Acorn 无法解析候选时先报告语法错误，后续候选解析成功后才能检查 AST。历史检查点只保有末版候选及诊断。[回归用例](../tests/generation.test.ts)

### 2026-12-17 · P4 样例、Play 埋点与验收

- **关键 Prompt**。「读AGENTS.md、docs/SPEC.md和题面，开始执行 P4阶段，先给出一份实施计划，包括改动清单、验证方式等，我review后再开始」及「开始实施」。
- **分工与估算**。用户确定阶段和实施范围，保留计划 review。Codex 实现样例、初始化、埋点和测试并整理文档。按本次提交的代码与文档行计算，预计 AI 起草占九成以上。既有的生成样例按原版归档，未计入本轮实现占比。
- **工具与修复**。Codex 使用 Docker Compose、Chrome、Playwright、Vitest、psql 和 S3 SDK。原 P3 记录中的首选版本已不在当前卷，按实际已发布记录导出另一版《彩色货仓》。Fastify 的代理配置首轮类型检查拒绝数字参数，改用单跳信任函数后复跑。
- **审查与证据**。核对归档对象摘要、初始化幂等与 P3 旧卷、浏览器埋点和数据库行。分别验证真实 MinIO 中断、显式模型超时和真实模型端到端。 [验收记录](evidence/p4/README.md)

### 2026-12-17 · 产品迭代第一阶段

- **关键 Prompt**。用户给出五张 UI 参考图，要求先制定页面重构、路由、草稿及互动计划，再回复「按计划开始」。
- **分工**。用户确定产品方向、视觉原则和实施顺序。Codex 更新仓库规则与规格，重构发现、游玩、创作者中心和认证页，补充移动端触屏切换与返回位置的回归用例。
- **复核**。首轮浏览器回归发现创意表单和输入框同名，导致按标签定位有歧义。去掉表单的重复名称并复测。使用隔离的空卷 Compose 验证实际账号、素材、队列和运行包；单独验证真实模型生成。 [页面重构验收](evidence/ui-refresh/README.md)

### 2026-12-17 · 产品迭代第二、三阶段

- **关键 Prompt**。「把计划中全阶段重构完成」。用户授权完成已确认的路由、数据、API 和界面方案。
- **分工**。Codex 实现草稿与修订号、作品管理、游标分页、点赞、收藏和登录回跳。根据浏览器回归把创意字段的标签独立于输入内容，跨页播放断言等待路由切换，并让草稿发布回归能覆盖同队列中的 Planner 超时用例。
- **验证范围**。依据真实 PostgreSQL、MinIO、Runtime 和 Chrome 验证权限、并发、游标与撤下。真实模型分别回归带图草稿和旧创作入口。校验失败和超时回归用隔离配置显式启用已有 Responses 测试替身。 [产品迭代验收](evidence/ui-refresh/README.md#第二三阶段)

### 2026-12-17 · Museplay 前端验收

- **人工视觉评审反馈**。拆分独立欢迎页和发现广场，修复固定顶栏遮挡，加强真实背板模糊的毛玻璃卡片，并让桌面游玩页单屏容纳画布、互动栏和玩法说明。创作页统一展示五个生成节点、自动修复徽章和折叠日志。
- **接手与修正**。Codex 先审查九个前端文件，再按用户确认同步 E2E 路由。回归发现平滑滚动和入场位移影响移动端原位恢复及 Canvas 焦点，改为程序滚动即时到位和页面淡入。返回广场保留筛选、卡片位置与焦点。沿用原有业务、安全头和越权断言。
- **验证**。干净 Node 22 安装、lint、类型检查、20 项单测、构建和 Compose 启动通过。Chrome 隔离回归 18 项通过，另外两项真实模型用例在配置真实 Responses 的项目通过。 [Museplay 验收](evidence/ui-refresh/README.md#museplay-前端回归)

### 2026-12-17 · 定向修复与公开版本切换

- **目标、工具和模型**。用 Codex（GPT-6）、Docker Compose、Vitest 和 Playwright 修复生成耗时、欢迎页转场和标签过滤，补全发现卡片信息。用 PostgreSQL、MinIO 和 Chrome 搭建并验证公开版本切换的 Runtime 边界。
- **关键 Prompt**。「本次做一次**定向修复与边界加固**（暂不引入多轮对话 UI，仅修复已发现的前端问题并补齐更新已发布版本的 Runtime/发布边界底座）。先给出简短改动清单与验收方案，我确认后再改代码」。用户回复「确认」。
- **AI 贡献**。根据任务事件区分终态总耗时与步骤耗时，清理欢迎页离开后的跳转定时器，沿用选中标签跨页查找下一款，并在卡片首屏展示简介、核心标签与日期。增加 `superseded_at` 迁移和 Runtime 旧版读取宽限，公开接口继续读取当前版本。
- **AI 出错与人工修正**。原页面把 Worker 上报的终态总耗时再次加进明细合计。《轨道闪避》的历史事件算出 89.4 秒，终态实际为 44.8 秒。用户明确了顶部和各阶段的计时口径，Codex 按该口径修正。本机 `node_modules/@types` 存在重复目录，导致标准类型检查报错，改用干净容器重装依赖并运行原命令。隔离项目首次启动遇到端口占用，改用空闲端口。首轮集成脚本在读取 manifest JSON 后再次取消已锁定的响应流，改为仅取消未读取的响应体后复跑。
- **Review 与验证**。干净 Node 22 容器通过安装、lint、类型检查、23 项单测和生产构建。隔离 Compose 的 Chrome 回归 20 项通过，2 项真实模型用例按配置跳过。真实 PostgreSQL 和 MinIO 联调验证了在途旧包、10 分钟到期、撤销立即返回 `404`、公开 API 返回新版，以及 Play 重试加载新版。
- **证据与待办**。本地提交 `95d6f4b`。正式切版入口和多轮创作留待后续迭代。 [定向修复验收](evidence/ui-refresh/README.md#定向修复与公开版本读取宽限) · [切版集成脚本](../scripts/verify-version-grace.mjs)

### 2026-12-17 · 卡片抽屉与默认网站验收

- **目标、工具和模型**。用 Codex（GPT-6）、Playwright 和 Docker Compose 将作品详情放进卡片内的毛玻璃抽屉，验证长简介滚动及网格尺寸，并同步默认网站。
- **关键 Prompt**。「把作品信息的展开方式改成**卡片内**上滑抽屉，**保持卡片尺寸完全不变**」。用户在验收后反馈「网站没更新」，随后明确「记住每次测试验收要更新到默认网站」。
- **AI 贡献**。实现抽屉开合、正文滚动、关闭按钮和键盘焦点恢复。补充桌面和窄屏的布局回归，随后核对默认站与隔离站各自提供的静态资源，重建默认 Web 服务并更新仓库规则。
- **AI 出错与人工修正**。首轮回归代码读取卡片的 `offsetTop` 和 `offsetLeft` 时使用了包含 SVG 的元素类型，改为按 HTML 卡片类型取值后通过构建。首次交付只更新并验证了隔离站，用户在默认入口仍看到旧版。Codex 比较两个入口的前端资源版本，确认默认容器仍运行旧包，重建后在 `localhost:5173` 复测。初次部署探测也在容器刚启动时收到空响应，待健康接口就绪后再完成浏览器检查。
- **Review 与验证**。Chrome 在 1280 px 和 390 px 下确认抽屉可滚动，开合前后卡片尺寸与网格位置一致。隔离环境回归 21 项通过，2 项真实模型用例按配置跳过。默认站提供新版前端资源，抽屉用例单独通过。
- **证据与待办**。抽屉相关提交为 `6a3cd03`、`792fc9f`，默认网站验收规则提交为 `65afd2a`。 [抽屉验收](evidence/ui-refresh/README.md#卡片内作品信息抽屉) · [默认站验收规则](../AGENTS.md#验证命令)

### 2026-12-17 · 清理默认站重复验收作品

- **目标、工具和模型**。用 Codex（GPT-6）、Docker Compose、PostgreSQL 和默认站 API 查明《彩色货仓》重复显示的来源，并保留正式样例。
- **关键 Prompt**。「为什么这么多个彩色货仓游戏」。查明来源后，用户要求「把重复的游戏删了，留一个即可」。
- **AI 贡献**。只读核对默认站公开列表、作品来源、作者归属和生成任务。将一份归档种子样例与三份同名验收作品区分开，使用维护者撤销命令下架三份验收作品。
- **AI 出错与人工修正**。此前真实模型回归在默认项目用同一提示词反复创建并公开发布作品，留下三份独立记录。用户从发现页发现重复并指定保留一份。Codex 下架对应测试版本，并把创建账号、生成或发布作品的自动化验收安排到隔离项目和数据卷。
- **Review 与验证**。默认站的 `/api/games` 和 `/api/discover` 均只返回一份《彩色货仓》。保留样例的 manifest 返回 `200`，三个旧作品详情地址均返回 `404`。
- **证据与待办**。撤销操作保留验收任务和版本审计记录。后续运行真实生成回归时沿用隔离验收流程。 [真实生成用例](../tests/e2e/real-generation.spec.ts) · [归档样例来源](evidence/p4/sample-provenance.json)

### 2026-12-17 · 多轮版本迭代与运行期校验

- 用户确认自研 Typed StateGraph、版本原子切换、独立 Smoke 服务和五步验收。用户把模型合规合并到规划响应，将新绘图和音效延后，并确认 Remix 通过 API 交付。
- Codex 实现 SQL 迁移、fencing、生成与修复、API 和 Studio。人工确认阶段范围并保留原样例包。验收使用 Node 22、隔离 Compose、Chrome、显式测试响应和真实 Responses。
- 构建与复跑发现隔离端口占用、浏览器输入焦点和旧断言命中重复文本。使用空闲端口、明确激活画布并将断言限定到任务日志。各场次和错误记录见[多轮版本迭代验收](evidence/version-iteration/README.md)。

### 2026-12-18 · 《橘猫宇航员》生成与计时修复

- 用户在默认站两次复现静态复杂度拒绝和修复超时。Codex 补发 Coder/Patcher 开始事件，让 Studio 按秒更新累计时间，按同一领取中的首尾事件计算失败步骤耗时，并从任务时间单独计算终态总耗时。Coder/Patcher 请求上限提高到 150 秒。思考强度留空时继续使用模型网关默认值。
- Validator 加权回调预算从 20,000 调整至 40,000，保留固定循环和嵌套上界以及隔离 Smoke。生成提示建议缩小实体、星星数组，并提醒使用小写 WASD。
- 干净 Node 22 安装、lint、类型检查、39 项单测和构建通过。隔离 Compose 的 5 项 Chrome 回归包含模型超时和版本迭代。另用真实 Responses 和原附图通过生成、预览、发布及访客加载。验收任务为 `6e173c50-1be7-4490-b481-9a21eb8ce5dc`，版本为 `f8de4bae-af9c-4a6a-b2c9-7205468f0b3d`。Planner 18.3 秒、Coder 97.3 秒，首稿仍收到 `UNSUPPORTED_INPUT_KEY` 和 `EXECUTION_COMPLEXITY`，一次修复耗时 82.9 秒并通过 AST 和 Smoke。任务总耗时 198.9 秒，Chrome 确认计时运行时递增、终态锁定、附图已加载且版本可发布。
- 默认 Compose 已重建并保留原 PostgreSQL 与 MinIO 卷。Chrome 核对 `/assets/index-DhhaeG_a.js` 和样例游戏就绪，默认 Worker 核对 Validator 版本为 8。
- **用户反馈与验收边界**。用户报告两次复现时 Planner 均约 16.5 秒，Coder 为 73–85 秒，首稿触发 `EXECUTION_COMPLEXITY`，首次修复请求在 90 秒超时。验收沿用原提示词，真实发布在隔离项目完成。可选思考强度参数由适配器测试覆盖，真实复跑沿用网关默认值。修复提交为 `2e55dba`。

### 2026-12-18 · 前端交互细节打磨与迭代附图血缘重构

- **目标、工具和模型**。用 Antigravity（Gemini，High 推理强度）、Docker Compose（OrbStack）、Node 22、PostgreSQL、Vitest 和内置浏览器打磨前端视觉一致性与微交互，并重构多轮迭代的附图交互与后端按版本血缘解析。
- **关键 Prompt**。第一轮要求「创作游戏界面去掉右侧 AI 创作 / 作品管理 / 我的收藏 切换；详细扫描按钮、卡片、输入框等效果并优化适配；已发布作品继续迭代时，“需求历史”改为“创作历史”，把“版本 v1 · 星星落篮（线上）”改美观」。第二轮用户追问第三次迭代时基版附图的继承关系，指出「上传新图 + 同时勾选移除基版附图直接报错拦截，这符合逻辑吗，重新思考设计一下」，对比方案后确认「执行方案 A」。
- **AI 贡献**。第一轮移除创作页冗余子导航并在草稿/迭代页保留语义标题与返回入口，重构「创作历史」时间轴卡片与磨砂胶囊版本选择器（含线上状态光晕），修复发现页与游玩页已点赞/已收藏按钮 hover 样式被覆盖的 CSS 优先级问题、作品卡片底部三元素对齐错位及重试/生成按钮撑满整行问题，并为桌面端右侧预览卡片增加 `sticky` 吸顶。第二轮在不改表的前提下，于 `GET /api/games/:gameId/versions` 增加 PostgreSQL 递归 CTE，沿 `parent_version_id` 与 `asset_policy` 追溯每个版本真实生效的附图（返回 `hasAsset` 及仅对作者可见的 `assetId`，避免跨作者 Remix 泄露私有素材 ID），将前端迭代表单重构为单一“所见即所得”附图槽位，支持直接预览当前版本附图、拖拽替换、一键移除与恢复及版本切换自动联动。
- **AI 出错与人工修正**。原有“上传框 + 移除基版附图复选框”拆分结构把后端互斥枚举直接暴露给用户，导致可做出非法组合并在提交时报错，且无法直观看到当前版本有无附图、继承自哪一版。用户从多轮迭代视角发现交互逻辑缺陷并要求重新设计；AI 反思后给出方案 A（后端血缘解析 + 前端所见即所得附图槽位）和方案 B（纯前端三选一），由用户拍板采用方案 A 后由 AI 落地。首轮视觉巡检截图亦发现左侧滚动历史时右侧预览留白，随即补充桌面端 `sticky` 吸顶并复验。
- **Review 与验证**。两轮改动均在 Node 22 容器通过 `npm run lint`、`npm run typecheck`、`npm run build` 和 `npm test`（4 个测试文件、39 项测试全通）。在默认 PostgreSQL 实测递归 CTE 对 10 条既有版本的带图/无图判定准确；重建并部署默认 Compose 的 `api`（healthy）与 `web` 服务（保留既有数据库与对象存储卷），内置浏览器只读访问 `http://localhost:5173` 核对最新构建资源（`index-pKkrjjea.css`、`index-C67aPk9_.js`）、`/api/games/:gameId/versions` 返回 `200` 及多页面无横向溢出。
- **证据与待办**。前端打磨本地提交为 `cce32d7`，方案 A 附图血缘与交互重构本地提交为 `3c471c1`。隔离环境多轮换图/移除附图的完整端到端回归可按需补跑。[version-history.ts](../apps/api/src/version-history.ts) · [studio-history.tsx](../apps/web/src/studio-history.tsx) · [image-upload.tsx](../apps/web/src/image-upload.tsx) · [create.tsx](../apps/web/src/create.tsx) · [styles.css](../apps/web/src/styles.css)

### 2026-12-18 · 搜索统计、Play 页 Remix 入口与 GitHub OAuth

- **目标、工具和模型**。用 Antigravity（Gemini，High 推理强度）、Node 22 容器、Docker Compose（OrbStack）、PostgreSQL 17、MinIO、Vitest 和 Playwright Chromium 补齐发现广场搜索与游玩/点赞统计、Play 页 Remix 二创入口与溯源、以及真实 GitHub OAuth 授权登录与账号绑定/解绑。
- **关键 Prompt**。用户先要求「对照一下文档和题面，下一步还需要优化什么加分项」，随后指定「先补搜索 + 游玩/点赞统计 、 Play 页 Remix 入口和GitHub OAuth，先做简介完整的计划，更新相关开发和记录文档，要求你不要只给提纲，自己把核心契约、状态与事务边界、安全/权限隔离、失败与重试恢复、涉及文件以及验证清单都推演完整，不要触碰红线。待我review后再执行」，审核后确认「采用GitHub OAuth 真实凭证，其他按计划全量进行」。
- **AI 贡献**。设计并落地迁移 `010`（游玩与点赞索引、`games.remixed_from_version_id` 及回填）与迁移 `011`（`oauth_accounts` 与带会话级联删除的 `oauth_states`）；扩展 `GET /api/discover` 支持转义后的 `q` 搜索、`tag` 筛选、`availableTags` 与按页聚合的 `playCount`/`likeCount`；在 Play 页新增「Remix」入口与 `/studio/remix/:slug` 二创工作区，在公开 API 仅对仍公开源作品返回 `remixedFrom`，并收紧 Worker 跨作者 Remix 基版读取边界；实装 GitHub OAuth（PKCE S256、`SameSite=Lax` 浏览器绑定 Cookie、单次原子消费 `state`、已验证主邮箱校验、同邮箱拒自动合并、密码复核绑定/解绑与会话轮换、防锁死 `409 LAST_AUTH_METHOD`）及 `/me/account` 账号设置页。
- **AI 出错与人工修正**。静态类型检查首轮发现 `discovery.ts` 联合解析后的 `q` 窄化报错以及 `github-oauth.mjs` 在 `checkJs` 下的隐式 `any`，随即拆分查询分支并补全 JSDoc 类型后通过。首轮 Playwright `github-oauth.spec.ts` 在退出登录后因 `/login` 页面与导航栏同时存在「登录」链接触发 strict mode 冲突，改为校验路由跳回 `/login` 后全量通过。
- **Review 与验证**。Node 22 容器通过 `npm ci`、`npm run lint`、`npm run typecheck`、45 项 Vitest 单测和生产构建；隔离 Compose（显式启用 `responses-fixture` 与跨源 `github-oauth-fixture`，其余均为真实服务）完成 `001 → 011` 初始化及 29 项 Playwright 端到端用例全通，并实测撤销源作品后子 Remix 作品隐藏 `remixedFrom`。随后重建默认 Compose 站点 `http://localhost:5173`（保留原数据库与 MinIO 卷），完成 `009 → 011` 原地升级、未配置 OAuth 返回 `503 OAUTH_NOT_CONFIGURED` 核验与 6 项访客浏览器回归。
- **证据与待办**。在本地 `.env` 填入真实 `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET` 并重启 `api` 即可在线演示真实 GitHub 授权回调。[验收证据](evidence/bonus-polish/README.md) · [oauth.ts](../apps/api/src/oauth.ts) · [remix.tsx](../apps/web/src/remix.tsx) · [account.tsx](../apps/web/src/account.tsx)

### 2026-12-18 · P5 终版收口、真实全链路验证与文档补齐

- **目标、工具和模型**。用 Antigravity（Gemini，High 推理强度）、Node 22 容器、OrbStack Docker Compose、PostgreSQL 17、MinIO、内置浏览器及真实 `gpt-6.2-sol` 完成 48 小时提交前终版审计、默认库去重、三种真实创作链路（一次性创作 / 多轮迭代 / 真实 Remix）全通验证、缺陷修复与全套交付文档补齐。
- **关键 Prompt**。「帮我准备最后的收口吧。通读代码和文档，题面，目前是不是已经可以作为48小时提交版本了。如果是，帮我按照题面要求把所需要交付的文档都补充完整，查漏补缺。对照题面和spec、agent.md中的开发红线进行测试，确认没有mock凑数的等等，保证展示的均为真实入库的内容。删除库中重复游戏，可以再制作一些美观且可玩性高的游戏，通过真实remix、迭代创作、一次性创作分别进行，正好测试一下链路是不是全通的」。
- **AI 贡献**。逐项对照 `面试作业.md` 11 项必交项、7 项系统设计问题与 `AGENTS.md` 5 条红线完成代码与文档审计，排查出缺失项（README 缺少 GitHub 链接、技术栈选型理由表、完成度与一周迭代规划、视频入口；`ARCHITECTURE.md` 缺少 Agent 框架取舍对比与统一数据/接口/安全/已知问题索引，且残留「Remix 仅通过 API 发起」过期描述；`AI_COLLABORATION_LOG.md` 顶部「交付前汇总」仍为占位模板）。使用官方 `revoke-version` 下架重复的旧版《轨道闪避》；制作 3 张自定义游戏配图并通过真实注册账号、真实上传、真实模型与真实浏览器完整生成并发布了《星辉打砖块》（一次性创作）、《极光潜艇》v1→v2（多轮迭代并原子切换线上版本）及《星光古堡迷宫》（Play 页真实 Remix《礁岸灯塔》+ 替换附图）；补全 `docs/evidence/p5/README.md` 并同步更新 `README.md`、`docs/ARCHITECTURE.md`、`docs/AI_COLLABORATION_LOG.md` 与 `docs/SPEC.md`。
- **AI 出错与人工修正**。真实浏览器端到端跑通 Play 页 Remix 换图时，直接暴露了上一轮 AI 遗漏的真实 Bug：`apps/web/src/remix.tsx` 用 `body.set('file', file)` 上传图片，被后端 `/api/assets` 严格校验为 `400 IMAGE_REQUIRED`（字段名须为 `image`）；立即修复为 `body.append('image', file)`、重建 `web` 容器并在真实浏览器复测返回 `201` 且成功完成《星光古堡迷宫》生成发布，同步为 `tests/e2e/remix-ui.spec.ts` 补上换图上传回归断言。另在窄屏截图中发现登录态新增「账号」链接导致 ≤480px 顶栏文字轻度重叠，同步将 `.site-nav` 调整为无溢出可横滑弹性布局。
- **Review 与验证**。全源码扫描确认无静默 Mock 与硬编码游戏列表；验证 Runtime 响应头严格下发版本级 CSP 与 `sandbox allow-scripts`；实测默认库 9 款已发布作品均来自 PostgreSQL 与 MinIO 且无重复，GitHub OAuth 在 `.env` 配置真实凭证后 `/api/auth/providers` 返回 `enabled: true`；干净 Node 22 容器通过 `npm ci`、`npm run lint`、`npm run typecheck`、45 项 Vitest 单测及 `npm run build`（`index-C52M4PGj.js`、`index-D1sTKdzY.css`）；独立空卷 Compose 与默认站点 `http://localhost:5173` 核验全部通过。
- **证据与待办**。仅剩录制 5 分钟以内演示视频（参考 `docs/SPEC.md` 4 分 50 秒脚本）、填入 README 视频链接并执行 `git push` 推送至 GitHub 远端。[P5 终版收口证据](evidence/p5/README.md) · [remix.tsx](../apps/web/src/remix.tsx) · [remix-ui.spec.ts](../tests/e2e/remix-ui.spec.ts)
