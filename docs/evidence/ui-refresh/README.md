# 页面重构验收 · 2026-12-17

| 项目 | 实际结果 |
| --- | --- |
| Node 22 基础验证 | 一次性容器的 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run build` 均通过，Vitest 共 20 项通过 |
| Compose | 运行 `docker compose config --quiet`、`docker compose up --build -d`、`docker compose ps`，Web、API、Worker、Runtime、PostgreSQL 和 MinIO 启动。另用隔离项目和新卷完成迁移及样例初始化 |
| Chrome 基础回归 | 10 项通过。隔离项目的 PostgreSQL、MinIO、Runtime、账号和任务均使用真实服务，模型凭证留空。需模型配置的 5 项按现有测试条件跳过，其中 3 项使用显式测试模型，2 项使用真实模型 |
| 玩家 | 访客读取三个样例，验证键盘操作、结算、重开、错误重试和 Play 埋点。390 px 触屏测试验证 Canvas 可获焦、下一款只挂载一个 iframe，以及返回发现后恢复原卡片和焦点 |
| 创作者 | 验证 `/studio` 登录回跳、实际素材读取和任务状态、历史 `/create?job=…` 的访问、退出和重新登录。校验跨账号、异常输入与文件类型拒绝 |
| 真实模型和发布 | 已配置模型的本地服务另跑带图收集用例，1 项通过。真实 Planner、Coder 和 Validator 完成生成。预览中验证附图像素，确认发布校验与重复发布，访客从发现页打开新作品并通关。 [脱敏结果](real-publish.json) |

浏览器脚本及截图生成位置见[访客验收](../../../tests/e2e/public-play.spec.ts)与[创作者验收](../../../tests/e2e/create.spec.ts)。
