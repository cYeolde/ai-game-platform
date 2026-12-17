# Museplay · AI 互动游戏平台

访客从欢迎页进入发现广场，按标签浏览已发布游戏并在独立运行域游玩。登录后可点赞和收藏。创作者可保存带图草稿、继续编辑、查看五段生成进度和任务日志，预览后主动发布。

- [面试作业](面试作业.md)
- [项目规格与阶段进度](docs/SPEC.md)
- [系统架构与 OAuth 设计](docs/ARCHITECTURE.md)
- [AI 协作记录](docs/AI_COLLABORATION_LOG.md)
- [P1 验收证据](docs/evidence/p1/README.md)
- [P2 验收证据](docs/evidence/p2/README.md)
- [P3 真实生成、发布与联调证据](docs/evidence/p3/README.md)
- [P4 样例、Play 事件与恢复验证](docs/evidence/p4/README.md)
- [产品迭代验收](docs/evidence/ui-refresh/README.md)
- [多轮版本迭代验收](docs/evidence/version-iteration/README.md)
- [搜索统计、Remix 入口与 GitHub OAuth 验收](docs/evidence/bonus-polish/README.md)

## 本地启动

需要 Docker Engine 与 Docker Compose v2 或更新版本。本机运行检查另需 Node.js 22.12+ 和 npm。首次构建会拉取基础镜像、npm 依赖和固定版本的 MinIO 服务端和客户端 Go 源码及依赖。

```sh
cp .env.example .env
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
```

Compose 默认值可直接用于本地演示。`POSTGRES_*` 配置数据库，`S3_*` 配置 S3 客户端与本地 MinIO，`WEB_ORIGIN` 和 `RUNTIME_ORIGIN` 配置浏览器来源。两处来源使用不同主机名。会话使用数据库中的随机凭证摘要。示例游戏可直接游玩。要执行 Create 生成与预览，在本地 `.env` 或 Compose 的进程环境设置以下变量。

- `OPENAI_API_KEY`、`OPENAI_BASE_URL` 和 `OPENAI_MODEL` 供 Worker 调用 Responses。使用可用的网关、密钥和模型名。
- `PREVIEW_SIGNING_KEY` 供 API 与 Runtime 签发和验证预览凭证。用 `openssl rand -hex 32` 生成 32 字节随机密钥。
- `GITHUB_CLIENT_ID` 与 `GITHUB_CLIENT_SECRET`（可选）供 API 启用真实 GitHub OAuth 登录与账号绑定。在 GitHub OAuth App 中将回调地址设为 `${WEB_ORIGIN}/api/auth/oauth/github/callback`（本地默认为 `http://localhost:5173/api/auth/oauth/github/callback`）；留空时 GitHub OAuth 显式禁用。

配置后运行 `docker compose up --build -d`。

`S3_ACCESS_KEY_ID` 和 `S3_SECRET_ACCESS_KEY` 用于初始化。API 使用 `S3_UPLOAD_*` 写入、读取和清理 `uploads/*`，Worker 使用 `S3_WORKER_*` 读取素材并写入和回读 `games/*`，Runtime 使用 `S3_RUNTIME_*` 读取 `games/*`。本地 `minio-runtime-access` 服务自动配置三个独立身份。使用外部 S3 兼容端点时，设置 `MINIO_PROVISION_RUNTIME=false`，在提供方创建对应角色并填写凭证。

| 服务 | 访问方式 |
| --- | --- |
| Web | [http://localhost:5173](http://localhost:5173) |
| API | 同源 `/api`，Compose 内部 `api:3000` |
| Worker | Compose 内部运行，通过 PostgreSQL 领取任务 |
| Runtime | `http://127.0.0.1:8081` |
| PostgreSQL、MinIO | Compose 内网 `postgres:5432` 与 `minio:9000` |
| 初始化 | `init` 执行迁移和样例导入，成功时正常退出，`minio-runtime-access` 随后配置 Runtime 权限 |

### 初始化样例

空卷首次启动会自动导入三个已发布游戏。从欢迎页点击「开始探索」进入发现广场即可游玩，使用样例无需配置模型凭证。

| 游戏 | 来源与操作 |
| --- | --- |
| 星星接力 | 手工样例。用方向键或 A / D 移动收集器，也可在画面中拖动。接住 5 颗星星获胜。 |
| 礁岸灯塔 | 手工样例。点击画布后用方向键移动，沿通道抵达右下角的灯塔。 |
| 彩色货仓 | 由 Create 真实生成、带图预览并发布的归档版本。依次点击左、中、右三件货物。发现卡片的作品信息标注 Create 来源。 [样例来源](docs/evidence/p4/sample-provenance.json) |

`init` 从 `db/seeds/` 导入运行包，写入 MinIO 私有桶并回读，再向 PostgreSQL 写入游戏和版本。重新运行 `docker compose run --rm init` 会核对已有对象并保留发布时间和下架状态。归档样例同时校验每个对象的 SHA-256。

浏览器 Network 中可看到同源 API 返回卡片和版本信息，以及独立运行域返回的 manifest、HTML、Shell 和游戏脚本。运行服务使用对象键记录读取结果。

```sh
docker compose logs init runtime
docker compose down
```

## 开发检查

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Playwright 默认连接已启动的 Compose 环境。可用 `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e` 使用本机 Chrome。访客测试的截图和网络记录位于 `test-results/`。验证四类 Play 事件及实际 Runtime 404 的命令见 [P4 验收记录](docs/evidence/p4/README.md)。

Web 采用 React、Vite 和 TypeScript，由 Nginx 提供静态页面及同源 API 代理。API 与 Runtime 使用 Fastify、Zod 和 PostgreSQL，Runtime 通过 AWS S3 SDK 访问 MinIO。Canvas Shell 通过受限绘图接口承载游戏脚本。

在创作者中心输入创意，可附一张最大 5 MiB 的 PNG、JPEG 或 WebP 图片。可直接生成，也可先保存草稿，再从作品管理继续。页面保留任务深链供刷新恢复。Worker 从私有桶读回图片并核对摘要，Planner 读取校验后的缩略图，Coder 根据规划生成脚本。游戏就绪后先预览，再主动发布到发现页。公开游戏包包含实际使用的图片。 [创作者中心](http://localhost:5173/studio) · [作品管理](http://localhost:5173/studio/works)

在发现广场可按关键词与标签搜索已发布作品，查看游玩与点赞统计，在游玩页点赞、收藏或直接点击「Remix」发起二创。登录后可在「我的收藏」与「账号设置」管理收藏和 GitHub OAuth 绑定。 [欢迎页](http://localhost:5173/) · [发现广场](http://localhost:5173/discover) · [我的收藏](http://localhost:5173/me/bookmarks) · [账号设置](http://localhost:5173/me/account)

维护者可按明确的游戏和版本 ID 撤销已就绪的草稿或已发布包。撤下原因会存入版本记录。

```sh
docker compose exec -T api npm run revoke-version -- GAME_ID VERSION_ID "下架原因"
```

[P3 验收记录](docs/evidence/p3/README.md)记录浏览器联调、失败用例和真实模型复跑步骤。

## 多轮版本迭代

在创作者中心打开作品，选定一个就绪版本并提交修改需求。新版本生成后，可切换预览、更新线上版本或重新发布历史版本。访客或创作者也可从公开游玩页点击「Remix」进入 `/studio/remix/:slug` 发起二创（同时保留带幂等键的任务 API 入口），生成并发布的作品会展示公开源作品的「改编自」溯源链接。

验收命令和结果见[多轮版本迭代验收](docs/evidence/version-iteration/README.md)。`MODEL_PRICING_JSON` 可选，填写匹配的模型名、费率表版本及每百万 Token 的美元单价，例如 `{"model":"model-name","version":"2026-12","inputPerMillionUsd":1,"outputPerMillionUsd":3}`。界面会标注估价的覆盖情况。
