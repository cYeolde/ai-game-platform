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

## Museplay 前端回归

| 检查 | 实测 |
| --- | --- |
| 干净安装与构建 | Node 22.24.0 容器执行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run build`，全部通过，Vitest 20 项通过 |
| Compose | `docker compose config --quiet` 和 `docker compose up --build -d` 通过。隔离项目使用新卷启动，数据库、MinIO、API、Runtime、Worker 和 Web 就绪，两个初始化服务以状态 0 退出 |
| 常规浏览器回归 | `npm run test:e2e` 在隔离项目通过 18 项，两项真实模型用例按配置跳过。显式 Responses 测试替身用于隔离回归，任务队列、校验、对象存储和浏览器均走实际服务 |
| 真实生成 | 使用真实 Responses 单独执行两项 Chrome 用例，均通过。带图收集和闪避作品均完成生成、预览、发布及访客通关 |
| 页面几何 | Chrome 实测 1280 × 900 和 1024 × 600 下样例 Play 单屏且玩法条完整可见。390 × 844 登录态下欢迎、发现、创作、作品管理、收藏和 Play 顶栏无遮挡，页面宽度均为 390px |
| 发现交互与安全 | 验证欢迎页 CTA 和滚轮进入发现、真实封面、筛选与原位恢复、Canvas 焦点、独立 Runtime 资源、CSP、iframe 沙箱、四类 Play 事件和预览发布边界 |

首轮回归在全局平滑滚动期间读取到 `scrollY=0`，随后定位入场位移对 Canvas 点击坐标及返回位置的影响。最终版本即时执行程序滚动，页面转场采用淡入，欢迎页仍以独立转场进入发现广场。

## 定向修复与公开版本读取宽限

- 干净的 Node 22.24.0 容器执行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run build` 全部通过。Vitest 共 23 项通过，包含真实任务事件的终态耗时断言。
- 隔离 Compose 项目使用独立数据卷，配置检查和镜像构建通过。PostgreSQL、MinIO、Web、API、Runtime、Worker 与 Responses 测试替身均启动，两个初始化服务以状态 0 退出。
- Chrome 执行 `npm run test:e2e`，20 项通过，2 项真实 Responses 用例按配置跳过。前端覆盖转场取消、按所选标签跨页查找、筛选恢复和 390 px 卡片字段。生成回归使用显式 Responses 测试替身。 [玩家用例](../../../tests/e2e/public-play.spec.ts) · [发现用例](../../../tests/e2e/discovery.spec.ts)
- 在同一隔离项目用真实 PostgreSQL、MinIO 和 Chrome 验证切版。旧版 manifest 请求发出后切换数据库指针，旧包仍可玩。三个公开查询返回新版，从未发布的候选返回 `404`。以数据库时间验证宽限起点、9 分钟和 10 分钟，确认旧 manifest、入口、脚本和封面到期返回 `404`。从旧地址加载失败后点击重试，浏览器加载新版。调用维护者撤销命令后，处于宽限内的旧版立即返回 `404`。 [集成验证脚本](../../../scripts/verify-version-grace.mjs)

复跑版本宽限时，使用名为 `museplay-boundary` 的隔离 Compose 项目和空数据卷，将下列地址设为该项目的 Web 与 Runtime 浏览器入口。

```sh
PLAYWRIGHT_BASE_URL=http://localhost:56173 \
PLAYWRIGHT_RUNTIME_ORIGIN=http://127.0.0.1:56881 \
PLAYWRIGHT_CHANNEL=chrome \
node scripts/verify-version-grace.mjs museplay-boundary
```

## 卡片内作品信息抽屉

- Chrome 在 1280 px 和 390 px 下验证抽屉完整覆盖封面，长简介可在面板内滚动，标题与关闭按钮保持可见。开合前后所有卡片的宽高和网格位置一致，关闭后焦点回到「作品信息」按钮。 [浏览器用例](../../../tests/e2e/public-play.spec.ts)
- 干净 Node 22 容器通过 `npm ci`、lint、类型检查、23 项单测和生产构建。隔离 Compose 中完成 Web 重建，Chrome 回归 21 项通过，2 项真实 Responses 用例按配置跳过。
