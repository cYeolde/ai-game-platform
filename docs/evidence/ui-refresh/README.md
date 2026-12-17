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

## 第二、三阶段

- 第二阶段从保存附图草稿到真实生成、预览、发布和访客通关。并发编辑冲突可恢复，早于当前草稿修订的版本仍可预览并被发布接口拒绝。 [草稿与作品管理验收](studio.md)
- 第三阶段在 Node 22 容器验证 npm 安装、lint、类型检查、20 项单测和生产构建。默认 Compose 项目升级并启动，Web 同源健康接口返回正常。
- 最终 Chrome 回归共 17 项通过。隔离项目显式使用 Responses 测试替身，两项真实模型用例分别在配置真实模型的默认项目通过。
- Chrome 验证发现游标无重复、加载更多、播放跨页及返回卡片焦点。验证访客从游玩页注册并回跳、跨账号互动隔离、幂等互动、刷新恢复和从个人收藏移除作品。 [浏览器用例](../../../tests/e2e/discovery.spec.ts)
- 使用已有撤下命令撤销隔离 Compose 中的测试版本。随后发现流、收藏与互动状态读取均过滤该作品，详情、Runtime manifest 和新增互动返回 `404`。
- 默认项目使用真实 Responses 跑通旧 `/create` 入口的闪避游戏。发布后访客从分页发现页进入游戏并获胜，Playwright 用时约 58 秒。 [真实模型用例](../../../tests/e2e/real-generation.spec.ts)
