# 搜索统计、Play 页 Remix 入口与 GitHub OAuth 验收

2026-12-18，使用 Node 22 容器、OrbStack Docker Compose、PostgreSQL 17、MinIO 与 Playwright Chromium 验收。所有写入账号、生成、发布与 OAuth 联调的自动化用例均在隔离 Compose 项目（`game-bonus-check`）与独立数据卷执行；默认站点仅执行非写入健康、接口及访客回归核验。

| 检查项 | 实测结果 |
| --- | --- |
| 基础构建与单测 | Node 22 容器执行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`（5 个文件、45 项单测通过，含 [oauth.test.ts](../../../tests/oauth.test.ts) 6 项新增校验）与 `npm run build`（前端产物 `/assets/index-C0iTVRjE.js`）全部通过。`docker compose config --quiet` 通过。 |
| 迁移与索引 | 隔离空卷完成 `001 → 011` 初始化，默认旧卷完成 `009 → 010 → 011` 原地升级。PostgreSQL 核对 5 个新增索引（`play_events_game_ready_idx`、`game_likes_game_id_idx`、`games_remixed_from_idx`、`oauth_accounts_user_id_idx`、`oauth_states_expires_idx`）均就绪。 |
| 搜索与统计（M1） | 隔离环境实测 `/api/discover` 返回 `availableTags`、`playCount`、`likeCount`；关键词搜索命中标题/简介/作者/标签，通配符 `q=%_` 返回空数组，超长 `q` 返回 `400`；[discovery.spec.ts](../../../tests/e2e/discovery.spec.ts) 4 项通过，验证游玩完成（`load_ready`）后 `playCount` 精确 `+1`，点赞实时联动与刷新一致，跨页「下一款」保留筛选条件。 |
| Play Remix 入口与溯源（M2） | [remix-ui.spec.ts](../../../tests/e2e/remix-ui.spec.ts) 通过：访客从 Play 页点「Remix」跳登录并回跳 `/studio/remix/star-catcher`，发起二创（模型响应使用显式 `responses-fixture`）、预览并发布，公开 Play 展示「改编自 星星接力」并可跳转；跨作者尝试 Remix 他人未发布草稿被拒（`404 BASE_VERSION_UNAVAILABLE`）。在隔离项目对测试源作品执行 `npm run revoke-version` 后，子 Remix 作品保持 `200` 可玩且 `remixedFrom` 自动省略。 |
| GitHub OAuth（M3） | 未配置凭证时默认站 `/api/auth/providers` 返回 `{ github: { enabled: false }, google: { enabled: false } }`，直访 `/api/auth/oauth/github` 返回 `503 OAUTH_NOT_CONFIGURED`。隔离项目显式挂载跨源测试替身 [compose.github-oauth.yaml](../../../tests/fixtures/compose.github-oauth.yaml)（浏览器跨源重定向 `localhost:58273 ↔ 127.0.0.1:58888`，校验 PKCE S256 与 `SameSite=Lax/Strict`），[github-oauth.spec.ts](../../../tests/e2e/github-oauth.spec.ts) 覆盖取消授权、未验证主邮箱拒绝、首次建档、无密码拒解绑（`409 LAST_AUTH_METHOD`）、state 重放拒绝、复登复用原用户、同邮箱本地账号拒自动合并、密码复核绑定并轮换会话、防他人抢绑（`OAUTH_ALREADY_BOUND`）与密码复核解绑，全部通过。 |
| 全量隔离回归 | 隔离 Compose 顺序执行 10 个 E2E 规格共 29 项用例（含 `create.spec.ts` 全量 4 项）全部通过。显式测试替身仅限于 `responses-fixture` 与隔离 OAuth 桩服务，PostgreSQL、MinIO、Runtime、Worker、Smoke 与浏览器均运行真实服务。 |
| 默认站点部署（M4） | 执行 `docker compose up --build -d` 重建并升级默认站点 `http://localhost:5173`，保留原 `game_postgres-data` 与 `game_minio-data` 卷（7 款既有已发布作品与历史游玩次数完整保留）。访问默认入口核对前端版本 `/assets/index-C0iTVRjE.js`、API 健康、搜索 `q=灯塔`、`503 OAUTH_NOT_CONFIGURED`，并运行 [public-play.spec.ts](../../../tests/e2e/public-play.spec.ts) 6 项访客回归全部通过。 |

## 真实 GitHub OAuth 启用方式

本仓库已实现完整的真实 GitHub OAuth 流程（默认指向 `https://github.com/login/oauth/authorize`、`https://github.com/login/oauth/access_token` 与 `https://api.github.com`）。在 GitHub OAuth App 中将 Authorization callback URL 设为 `http://localhost:5173/api/auth/oauth/github/callback`，并在本地 `.env` 填入真实 `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET` 后执行 `docker compose up -d api` 即可在线演示真实授权回调与账号绑定。
