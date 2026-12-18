# P5 · 48 小时提交前终版收口与全链路实测证据

2026-12-18，对照[面试作业](../../../面试作业.md)、[开发规格书](../../SPEC.md)与[仓库规则](../../../AGENTS.md)完成最终红线审查、重复作品清理、三种真实创作链路（一次性创作 / 多轮迭代创作 / 真实 Remix）端到端实测、缺陷修复及文档收口。

## 1. 题面与 AGENTS.md 红线核查

| 红线项 | 核查方式与实测结果 |
| --- | --- |
| 1. 禁止硬编码游戏 / 本地路径替代对象存储 | 全仓库扫描 `apps/`、`packages/`、`scripts/` 无硬编码公开数组与本地游戏组件；`/api/games` 与 `/api/discover` 仅查询 PostgreSQL 已发布 `ready` 版本；所有公开与预览资源均由独立运行域 `http://127.0.0.1:8081` 经 AWS S3 SDK 从私有 MinIO 桶读取。 |
| 2. 禁止黑盒单次调用或固定模板 | 四次真实生成任务均在 PostgreSQL `agent_events` 留下完整可追踪阶段记录（`SafetyGuard` → `Worker` 素材校验 → `Planner`/`IterationPlanner` → `Coder`/`Patcher` → `Acorn AST Validator` → `HeadlessSmokeTester` → 打包上传），并记录真实 Token 用量与阶段耗时。 |
| 3. 禁止无限制 iframe 执行 | 实测 `http://127.0.0.1:8081/games/251c6928-28ba-4b2b-997c-be8ed08dff8e/versions/93be435c-4d7f-43f0-aaac-ad6ee3a6bd57/index.html` 响应头包含严格 CSP（`default-src 'none'`、版本级 `script-src`/`img-src`/`style-src`、`connect-src 'none'`、`base-uri 'none'`、`form-action 'none'`、`frame-ancestors http://localhost:5173`、`sandbox allow-scripts`），以及 `X-Content-Type-Options: nosniff`、`Referrer-Policy: no-referrer`、`Cache-Control: no-store`。父页 iframe 显式设置 `sandbox="allow-scripts"` 与 `referrerPolicy="no-referrer"`。 |
| 4. 禁止错误时静默降级 Mock | 扫描 `apps/`、`packages/`、`scripts/` 仅存 `apps/worker/src/responses.ts:141` 的显式标记 `testFixture: env.OPENAI_TEST_FIXTURE === 'true'`（用于隔离测试标记，默认 Compose 未设置且出错时不自动降级）。首轮复杂提示词触发 150s 超时时真实落库 `MODEL_TIMEOUT` 并暴露错误；校验不通过时真实触发最多 2 次模型修复。 |
| 5. 核心旅程、数据真实性与 OAuth | 访客发现→游玩、创作者注册→创作→预览→发布→访客游玩两条核心旅程全通；GitHub OAuth 在 `.env` 注入真实凭证后 `/api/auth/providers` 返回 `{"github":{"enabled":true},"google":{"enabled":false}}`；Google OAuth 设计已完整写入[系统架构文档](../../ARCHITECTURE.md)。 |

## 2. 默认库重复作品清理

- 核对默认 PostgreSQL 数据库已发布列表时发现两份由历史验收账号生成的同名《轨道闪避》。
- 使用官方维护命令撤下较旧的重复版本：
  - `docker compose exec -T api npm run revoke-version -- 375a73cf-d089-4419-ba24-7ea8f3e1307b f9d8c152-8bf4-47e3-8535-165492ba8b56 "清理重复的轨道闪避验收作品，保留较新版本"`
- 复核撤下结果：`GET /api/games/game-375a73cf-d089-4419-ba24-7ea8f3e1307b` 返回 `404`，Runtime `manifest.json` 返回 `404`。

## 3. 三种真实创作链路端到端实测（真实 `gpt-6.2-sol` + 真实 MinIO + 真实浏览器）

以真实注册创作者 `星光工坊`（`studio@museplay.dev`）在默认 Compose 环境执行三种完整创作路径，全程使用真实模型、真实图片上传、真实 Acorn AST 校验、真实无网 Smoke 容器与真实浏览器预览发布，最后退出登录以访客身份核验发现广场与 Play 游玩。

| 创作模式 | 作品与版本 | `jobId` | `versionId` | Token（输入 / 输出） | 总耗时与校验过程 | 线上验证结果 |
| --- | --- | --- | --- | --- | --- | --- |
| 一次性创作 (`create`) | 《星辉打砖块》v1 | `989b6353-8862-4faf-9f70-d8c1db4638ed` | `f985bcec-98ca-4a9b-8110-9cf2fcc5556a` | 7,808 / 8,884 | `186.6s`：Planner `18.8s` → Coder `90.2s` → AST 拦截 `CALL_FORBIDDEN` → 自动修复 1 次 (`77.2s`) → AST 通过 → Smoke 通过 (`268ms`) | 浏览器预览确认附图绘制并首发，`game-f2ae3a0d-b913-4e99-8b19-61b2253c2194` 访客可玩 |
| 迭代创作 · 首发 (`create`) | 《极光潜艇》v1 | `66e02dbc-6629-47ae-94b4-16f4dfad9064` | `1766c637-30bb-4514-932b-ad5674501b43` | 10,517 / 13,213 | `273.8s`：Planner `20.8s` → Coder `134.9s` → AST 拦截 `EXECUTION_COMPLEXITY` → 自动修复 1 次 (`117.5s`) → AST 通过 → Smoke 通过 (`265ms`) | 浏览器预览确认、方向键试玩并首发 v1（`publication_revision = 1`） |
| 迭代创作 · 升级 (`iterate`) | 《极光潜艇》v2 | `baec05e8-6701-4177-9816-796614fb742f` | `4eaebfca-905e-4147-b4fe-f90661a93b1c` | 31,326 / 15,773 | `323.7s`：沿用 v1 附图 → IterationPlanner `29.5s` → Patcher `146.5s` → AST 拦截 `EXECUTION_COMPLEXITY` → 自动修复 1 次 (`147.2s`) → Smoke 通过 (`230ms`) | 浏览器预览确认新增直进潜航、空格极光冲刺护盾能量条与双倍金星珍珠，点击「切换线上版本」后 `publication_revision = 2`，数据库确认 v1 已写入 `superseded_at` |
| 真实二创 (`remix`) | 《星光古堡迷宫》v1（改编自《礁岸灯塔》） | `7d0a3f59-6efb-4a61-b869-e586ff1d87ee` | `93be435c-4d7f-43f0-aaac-ad6ee3a6bd57` | 3,905 / 3,671 | `81.7s`：从 `/play/lighthouse-maze` 点击 Remix 并上传星光晶灯替换附图 → IterationPlanner `25.5s` → Patcher `55.5s` → **零修复一次通过 AST 与 Smoke (`410ms`)** | 浏览器预览并首发；访客在 `/play/game-251c6928-28ba-4b2b-997c-be8ed08dff8e` 看到「改编自 礁岸灯塔」溯源链接并正常从 `127.0.0.1:8081` 加载游玩 |

### 全链路联调中发现并即时修复的真实缺陷

1. **Remix 换图上传字段不匹配 Bug（高优）**：在浏览器实测 `/studio/remix/lighthouse-maze` 选择「上传新图片替换」时，`POST /api/assets` 返回 `400 IMAGE_REQUIRED`。定位为 `apps/web/src/remix.tsx` 使用了 `body.set('file', file)`，而服务端 `apps/api/src/assets.ts` 严格校验字段名为 `image`。已修复为 `body.append('image', file)`，重建部署 `web` 后在真实浏览器中复测上传返回 `201` 并成功完成《星光古堡迷宫》生成发布；同时在 `tests/e2e/remix-ui.spec.ts` 补充了换图上传回归断言。
2. **极窄屏（≤480px）登录态顶栏挤压**：视觉巡检窄屏页面时发现登录态新增「账号」链接后 3 列 grid 发生文字重叠。已将 `apps/web/src/styles.css` `@media (max-width: 480px)` 的 `.site-nav` 调整为可横向滑动的弹性布局，保持整页无横向溢出。

## 4. 最终库内容与构建验收

- **默认站公开作品（共 9 款，全部来自真实数据库与私有 MinIO，无重复）**：
  - 3 款初始化基线样例：《星星接力》（手工）、《礁岸灯塔》（手工）、《彩色货仓》（Create 归档样例）
  - 6 款真实 AI 生成并发布的线上作品：《星光古堡迷宫》（真实 Remix）、《星辉打砖块》（一次性创作）、《极光潜艇》（多轮迭代 v2 线上版）、《橘猫宇航员》、《轨道闪避》、《星星落篮》
- **干净 Node 22 容器全量基础校验**：
  - `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`（5 个测试文件、45 项单元测试全部通过）、`npm run build`（产物 `/assets/index-C52M4PGj.js`、`index-D1sTKdzY.css`）及 `docker compose config --quiet` 全部通过。
- **默认 Compose 站点更新与核验**：
  - 重建并更新 `web` 服务，保留默认 `game_postgres-data` 与 `game_minio-data` 卷，核对页面资源、API 健康、9 款作品封面与 Play 游玩链路正常。
