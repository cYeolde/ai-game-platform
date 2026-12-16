# P1 验收证据

2026-12-16 在 macOS ARM64 上使用临时 Lima Linux VM、Docker Compose v5.8.1、本机 Node.js 22.22.2 和 Chrome 159 执行。Compose 项目使用新卷和本地示例配置。

| 验证 | 实际结果 |
| --- | --- |
| `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`、`npm run build` | 通过，Vitest 共 3 项 |
| `docker compose config --quiet`、`docker compose up --build -d`、`docker compose ps -a` | 通过，PostgreSQL、MinIO、API 健康，初始化退出码 0，Web 和 Runtime 运行 |
| `PLAYWRIGHT_CHANNEL=chrome npm run test:e2e` | 2 项通过。访客打开样例，用键盘接住星星，完成一局后重开并退出。第二项由测试主动中断一次 manifest 请求，页面重试后从真实运行域加载并就绪 |
| `docker compose run --rm --no-deps -T init` | 通过，对象回读一致，游戏详情及发布时间保持一致 |
| 从 MinIO 容器对样例 manifest 发起匿名请求 | HTTP 403 |

- [首页](home.png)、[游玩中](play.png)、[结算](game-over.png)
- [浏览器 Network](browser-network.json) 记录六个独立运行域对象请求，均为 HTTP 200。
- [Runtime 对象读取记录](runtime-objects.json) 与 Network 按对象键对应，只保留时间、请求 ID、公开对象键、状态和事件。
