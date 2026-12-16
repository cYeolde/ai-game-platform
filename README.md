# AI 互动游戏平台

AI Agent 工程师面试作业仓库。当前 Demo 可在本地以访客身份从首页打开《星星接力》，在独立运行域加载并游玩。创作者可注册、提交带可选图片的创意，查看 Planner 与 Coder 的生成进度，预览后主动发布游戏。

- [面试作业](面试作业.md)
- [项目规格与阶段进度](docs/SPEC.md)
- [系统架构与 OAuth 设计](docs/ARCHITECTURE.md)
- [AI 协作记录](docs/AI_COLLABORATION_LOG.md)
- [P1 验收证据](docs/evidence/p1/README.md)
- [P2 验收证据](docs/evidence/p2/README.md)
- [P3 真实生成、发布与联调证据](docs/evidence/p3/README.md)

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

配置后运行 `docker compose up --build -d`。

`S3_ACCESS_KEY_ID` 和 `S3_SECRET_ACCESS_KEY` 用于初始化。API 使用 `S3_UPLOAD_*` 写入和清理 `uploads/*`，Worker 使用 `S3_WORKER_*` 读取素材并写入和回读 `games/*`，Runtime 使用 `S3_RUNTIME_*` 读取 `games/*`。本地 `minio-runtime-access` 服务自动配置三个独立身份。使用外部 S3 兼容端点时，设置 `MINIO_PROVISION_RUNTIME=false`，在提供方创建对应角色并填写凭证。

| 服务 | 访问方式 |
| --- | --- |
| Web | [http://localhost:5173](http://localhost:5173) |
| API | 同源 `/api`，Compose 内部 `api:3000` |
| Worker | Compose 内部运行，通过 PostgreSQL 领取任务 |
| Runtime | `http://127.0.0.1:8081` |
| PostgreSQL、MinIO | Compose 内网 `postgres:5432` 与 `minio:9000` |
| 初始化 | `init` 执行迁移和样例导入，成功时正常退出，`minio-runtime-access` 随后配置 Runtime 权限 |

打开首页，点击《星星接力》，用方向键或 A / D 移动收集器，也可在画面中拖动。接住 5 颗星星获胜，漏掉 3 颗结束。样例来自 `db/seeds/star-catcher/`，初始化将其上传至私有桶并登记为已发布版本。重复初始化会校验包内容并保留发布时间。已有 P1 样例会自动切换到新版 Shell 所在的版本。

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

Playwright 默认连接已启动的 Compose 环境。可用 `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e` 使用本机 Chrome。访客测试的截图和网络记录位于 `test-results/`。

Web 采用 React、Vite 和 TypeScript，由 Nginx 提供静态页面及同源 API 代理。API 与 Runtime 使用 Fastify、Zod 和 PostgreSQL，Runtime 通过 AWS S3 SDK 访问 MinIO。Canvas Shell 通过受限绘图接口承载游戏脚本。

打开 [Create](http://localhost:5173/create)，注册后输入游戏创意，可附一张最大 5 MiB 的 PNG、JPEG 或 WebP 图片。提交后可刷新当前任务地址查看留存的状态和日志。Worker 会从私有桶读回图片并核对摘要。Planner 接收创意、素材元信息和最长边 768 像素的 WebP 缩略图。Coder 根据规划和素材 ID 编写游戏脚本。游戏就绪后，从 Create 打开预览并实际操作，再发布到 Home。公开游戏包包含实际使用的图片。

维护者可按明确的游戏和版本 ID 撤销已就绪的草稿或已发布包。撤下原因会存入版本记录。

```sh
docker compose exec -T api npm run revoke-version -- GAME_ID VERSION_ID "下架原因"
```

[P3 验收记录](docs/evidence/p3/README.md)记录浏览器联调、失败用例和真实模型复跑步骤。
