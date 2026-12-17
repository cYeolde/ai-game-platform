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
