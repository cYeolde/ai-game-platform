# P4 样例与验证

2026-12-17，使用 Node 22、OrbStack、独立 Compose 项目和本机 Chrome。空卷样例、故障替身与真实模型使用独立项目。

| 验收 | 实测结果 |
| --- | --- |
| 安装与构建 | `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run build` 通过。Vitest 20 项通过。Chrome 的基础、显式替身和真实模型批次分别通过 9、3、2 项。 [输出](base-checks.txt) |
| 干净启动及升级 | Compose 配置检查和构建启动通过。PostgreSQL、MinIO、API 健康，两个初始化服务以 0 退出。独立旧卷先用 P3 镜像初始化，再原卷升级至迁移 005。原《星星接力》版本 ID 和发布时间逐字一致，升级后列出三个已发布样例。 |
| 三个样例 | 空卷游玩无需模型凭证。浏览器完成《星星接力》的一局并重开，通关《礁岸灯塔》及《彩色货仓》。浏览器记录包含独立 Runtime 路径和图像资源。 [首页](home-three-samples.png) · [接星星](star-catcher-end.png) · [迷宫胜利](lighthouse-win.png) · [货仓胜利](color-warehouse-win.png) · [网络请求](play-success.json) |
| Create 样例来源 | 从实际 P3 MinIO 导出《彩色货仓》原始版本 `87cc3913-d257-4e8c-b81b-a9adf8ad0a88`。留存任务、Agent 阶段、预览确认及发布时间。七个对象均按归档 SHA-256 导入，原素材与代码一并还原。 [来源](sample-provenance.json) · [对象摘要](../../../db/seeds/color-warehouse/sample.json) |
| 四类 Play 事件 | 对查 Chrome 请求与 PostgreSQL 行，核对真实就绪耗时、错误码、重开和重试换会话、重复上报仅一行。检查错误版本 404、非法字段 400、超限请求 413、跨源 403 和限流 429。测试令埋点返回 503，实际迷宫仍可通关。 [入库记录](play-database.json) |
| 失败与恢复 | 移除隔离 MinIO 的样例 manifest，浏览器收到真实 Runtime 404，入库 `MANIFEST_NOT_FOUND`，重新导入后点击重试恢复。MinIO 停止时素材上传返回 503。强停 Worker 后租约到期，同一任务第二次领取，终态停止轮询。 [Play 恢复](play-database.json) · [Worker 恢复](worker-recovery.json) |
| 校验与超时 | Vitest 覆盖语法、禁止的能力与注册协议。显式 Responses 替身连续返回三个语法不合法的候选，系统只发起两次修复，终态无版本。另一替身让 Planner 实际等待 45 秒并得到 `MODEL_TIMEOUT`，未进入 Coder。替身范围仅为 Planner/Coder HTTP 响应。 [修复耗尽](validator-exhausted.json) · [超时](model-timeout.json) |
| 权限和隔离 | 浏览器回归检查跨账号素材、任务、预览、发布的拒绝，检查发布前访客拒绝、iframe sandbox 和入口 CSP。对隔离 Runtime 发起两次签名请求，有效签名 200，实际过期签名 404。 [过期结果](preview-expiry.json) |
| 真实模型回归 | 真实 Responses 完成带图收集与键盘躲避，均经预览确认、发布及访客游玩。Planner 分别为 12.9 秒和 14.9 秒。Coder 分别为 30.7 秒和 42.4 秒，收集任务一次修复耗时 31.4 秒。保留 Planner 45 秒、Coder 单次 90 秒的期限。 [收集](real-collection.json) · [躲避](real-dodge.json) |

## 复跑

在空闲端口按 [README](../../../README.md) 启动新 Compose 项目。先执行 `npm run test:e2e`，默认 Playwright 输出目录为 `test-results`。抓取数据库事件和真实 404 用 `scripts/verify-p4-play.mjs`。它会在所指定的隔离项目中短暂移除正在测试的样例 manifest，然后重新导入。

```sh
PLAYWRIGHT_BASE_URL=http://localhost:25173 PLAYWRIGHT_CHANNEL=chrome \
  node scripts/verify-p4-play.mjs game-p4-clean /path/to/ports.yaml test-results
```

端口覆盖文件应与启动该项目时一致，同时设置对应的 `WEB_ORIGIN`、`RUNTIME_ORIGIN` 及 `PLAYWRIGHT_RUNTIME_ORIGIN`。Worker 恢复复用 `scripts/verify-p2-recovery.mjs`，运行时令该隔离项目的模型配置为空。显式测试替身和真实模型的复跑入口见 [P3 验收文档](../p3/README.md#复跑)，可分别限定 `tests/e2e/generation.spec.ts` 和 `tests/e2e/real-generation.spec.ts`。
