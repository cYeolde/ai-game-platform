# AI 互动游戏平台

AI Agent 工程师面试作业仓库。当前 Demo 可在本地以访客身份从首页打开《星星接力》，在独立运行域加载并游玩。创作者可注册、提交带可选图片的任务，并查看 Worker 检查进度。

- [面试作业](面试作业.md)
- [项目规格与阶段进度](docs/SPEC.md)
- [系统架构与 OAuth 设计](docs/ARCHITECTURE.md)
- [AI 协作记录](docs/AI_COLLABORATION_LOG.md)
- [P1 验收证据](docs/evidence/p1/README.md)
- [P2 验收证据](docs/evidence/p2/README.md)

## 本地启动

需要 Docker Engine 与 Docker Compose v2 或更新版本。本机运行检查另需 Node.js 22.12+ 和 npm。首次构建会拉取基础镜像、npm 依赖和固定版本的 MinIO 服务端和客户端 Go 源码及依赖。

```sh
cp .env.example .env
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
```

Compose 默认值可直接用于本地演示。`POSTGRES_*` 配置数据库，`S3_*` 配置 S3 客户端与本地 MinIO，`WEB_ORIGIN` 和 `RUNTIME_ORIGIN` 配置浏览器来源。两处来源使用不同主机名。会话使用数据库中的随机凭证摘要。模型变量为 P3 预留。

`S3_ACCESS_KEY_ID` 和 `S3_SECRET_ACCESS_KEY` 用于桶和样例初始化，也供 API 写入及 Worker 读取创作者素材。`S3_RUNTIME_ACCESS_KEY_ID` 和 `S3_RUNTIME_SECRET_ACCESS_KEY` 为独立的 Runtime 只读身份。本地 `minio-runtime-access` 服务自动配置权限。使用外部 S3 兼容端点时，设置 `MINIO_PROVISION_RUNTIME=false`，在提供方创建 Runtime 只读身份并填入对应凭证。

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

打开 [Create](http://localhost:5173/create)，注册后输入游戏创意，可附一张最大 5 MiB 的 PNG、JPEG 或 WebP 图片。提交后可刷新当前任务地址查看留存的状态和日志。P2 会真的读取素材并核对摘要，完成输入检查后提示生成将在 P3 开放。
