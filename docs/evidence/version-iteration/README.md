# 多轮版本迭代验收

## 1 · 迁移与状态图

- Node 22 容器完成 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`（29 项通过）、`npm run build`。测试容器只读挂载已有证据目录，供耗时回归测试读取基线。
- 隔离项目 `game-versions-check` 完成 Compose 配置检查、构建和启动。PostgreSQL、MinIO 和 API 健康，初始化与存储授权容器退出码均为 0。再次运行初始化并从 MinIO 回读三个样例。
- `scripts/verify-job-leases.mjs` 使用独立 PostgreSQL schema 安装至 008、插入历史记录并升级至 009。验证了公开指针、归档来源、版本号和任务文本的回填。并发领取仅一方成功，旧领取无法写 graph checkpoint。第二次领取保留修复预留，耗尽时写入失败且版本数为零。
- 同一脚本在隔离数据库和 MinIO 跑通 create、iterate、remix，验证 Planner/Coder 和 IterationPlanner/Patcher 的事件、父版本和序号。模型响应使用显式 Responses fixture。
- Chrome Playwright 执行 `generation.spec.ts`、`public-play.spec.ts`，9 项通过。模型响应使用 Compose P3 fixture，其余为实际服务。包含附图预览与发布、静态修复耗尽、模型调用超时、访客加载和游玩。真实 Responses 验收列在步骤 4。

## 2 · Runtime 与 Smoke

- Node 22 容器运行全套 npm 检查，35 项单测通过。新增用例验证 AST 合法的输入触发异常、修复后通过、非有限状态、黑屏/出界和附图未绘制。
- 隔离 Compose 的 Smoke 经 Unix socket 健康检查，重启后仍通过。通过 Worker 连接实际执行服务复查三种模式及租约 fencing。
- Chrome Playwright 执行 `smoke-generation.spec.ts`、`public-play.spec.ts`、`p4-play.spec.ts`，11 项通过。显式 Responses fixture 校验修复请求中的实际冒烟诊断。交替静态和运行失败的任务用完两次预算且没有上传。三个原样例均完成浏览器游玩。
- API 重建后首次浏览器场次收到 Nginx 502。重启隔离 Web 服务刷新 API 地址后，完整复跑通过。

## 3 · API 与 Studio

- Node 22 npm 安装、lint、类型检查、35 项单测和构建通过。隔离 Compose 完成配置检查、重建与启动，API、PostgreSQL、MinIO 和 Smoke 均健康。
- Chrome Playwright 执行 `studio.spec.ts` 和 `version-iteration.spec.ts`，4 项通过。验证旧深链、三轮迭代、访客看到线上指针对应的 iframe、历史回滚、公开时间保留、双标签发布竞争仅一方成功、两种非 create 首发、旧草稿修订拒绝、跨用户历史拒绝、重试幂等和 Token 汇总。模型调用使用显式 Responses fixture。
- `scripts/verify-version-grace.mjs` 在隔离项目验证公开旧包仍可读、私有包不可读、宽限到期、Play 重试、撤销立即生效。

## 4 · 真实模型与故障注入

Node 22 完成 npm 全套检查，35 项单测通过。真实 Responses 和显式故障注入分别使用独立 Compose 项目和卷，依赖服务健康。

| 场次 | 任务 ID | 版本 ID | 输入 / 输出 Token | 结果 |
| --- | --- | --- | --- | --- |
| 真实 Create | `b22d5cc8-cf41-47c8-ad68-b1e6cab7c317` | `8a16ccbf-633c-47c5-8e5c-ee856b806ce7` | 1374 / 1614 | v1，36 秒 |
| 真实 Iterate | `bfbd54a2-d7e1-463c-8d3f-6512845f155b` | `2f722be3-bfad-4eb0-b662-bf50650cc113` | 4722 / 1785 | v2，40 秒，Chrome 预览、首次发布、访客获胜 |
| 真实 Coder 故障修复 | `39d0101f-71e6-41c6-ae7a-f79c01d7d5a9` | `30607101-3b46-4340-b1e4-8bbdb40f7c42` | 4080 / 3663 | 80 秒，一次修复后通过复检，Chrome 预览获胜 |

故障驱动通过专用 Compose 覆盖文件启用。它对一份通过静态校验的真实 Coder 响应加入空对象访问，记录 `SMOKE_UPDATE_EXCEPTION`，真实 Responses 收到诊断并修复。开发期间模型与产物提交先通过，首次浏览器预览遇到宿主端口冲突。改用已确认空闲的 Runtime 端口后复跑。另一次访客输入未获得预期结果，单独回放该版本证实可获胜，随后在用例中显式检查画布焦点，完整真实迭代场次复跑通过。

## 5 · 回归与默认站点

- 干净 Node 22 环境完成 `npm ci`、lint、类型检查、35 项单测和构建。独立 Compose 的新卷通过启动与健康检查。
- Chrome 通过 `npm run test:e2e` 顺序执行功能场次，25 项全部通过。模型替身显式启用。并行预跑时，超时场次占住单 Worker，使后续 Smoke 任务在队列中超时。改为顺序运行后通过。旧深链测试将创意断言限定到任务日志，同一创意也显示在新增的需求时间线。
- 原有两条真实 Responses 核心创作旅程均通过。附图收集首轮在 Coder 返回 `MODEL_HTTP_ERROR`，真实复跑通过。避障场次通过。两条均从创作到访客获胜。两项新真实模型场次见上节。
- 默认项目保留 `game_postgres-data` 和 `game_minio-data`，迁移 009 已入库。首次升级识别出两个手工样例的线上 Shell 与用于隔离开发的历史字节不同。对照升级前源码编译结果后，初始化为新卷固定经过核对的 Shell，接受两种已验证历史字节，原 MinIO 对象继续使用。默认项目和先前隔离项目均已复测初始化。
- 默认 `http://localhost:5173` 提供 `/assets/index-BpA6GU_1.js`，含生成下一版、切换线上版本和一键重试。API 与 Smoke 健康，未登录访问私有版本历史返回 401。两项默认站 Chrome 验收覆盖三个样例，均从 MinIO 加载并完成游玩。写入账号、生成和发布的用例使用隔离项目。
