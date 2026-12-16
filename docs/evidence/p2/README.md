# P2 验收证据

2026-12-17（Asia/Shanghai），在 OrbStack 上用独立的 `game-p2` Compose 项目和新建的 PostgreSQL、MinIO 卷验收。Web 使用 `http://localhost:15173`，Runtime 使用 `http://127.0.0.1:18081`。

| 实测 | 结果 |
| --- | --- |
| npm 安装、lint、类型检查、单测和构建 | `npm ci`、`npm run lint`、`npm run typecheck`、`npm test`（3 项）、`npm run build` 均通过。构建有 React Router 和 Zod 的打包提示。 |
| Compose 启动和迁移 | `docker compose config --quiet`、`docker compose up --build -d`、`docker compose ps -a` 通过。API、PostgreSQL、MinIO 健康，Web、Runtime、Worker 运行，两个初始化容器以 0 退出。PostgreSQL 确认登记了 001 和 002，重建后复用已有卷启动成功。 |
| Chrome 端到端 | `npm run test:e2e` 共 4 项通过。两项涵盖注册、错密码、登录、刷新、退出和旧 Cookie 撤销、非法图片与大小限制、未登录和跨账号拒绝。另两项回归访客游玩和加载重试。 |
| 私有素材 | 一张 1120 × 700 PNG 上传并重新编码后为 71,457 字节。Worker 读回并完整核对摘要，匿名请求到同一个 MinIO 对象返回 403。 |
| Worker 中断 | 启动两个实例，短暂停住 MinIO 以观察持续处理。只有一个 Worker 获得租约，续约推迟截止时间约 10 秒。强制停止该实例（退出码 137）并恢复 MinIO，另一实例在租约到期后第 2 次领取并读回图片。所有者仍可查询同一任务。见 [实际恢复事件](worker-recovery.json)。 |
| 过期与预算耗尽 | 在隔离的 PostgreSQL schema 中调用正式队列函数。并行领取仅一个成功，旧标记的续约、进度与终态写入均被拒绝，三次领取耗尽后任务进入 `failed / WORKER_RETRY_EXHAUSTED`。见 [实测输出](lease-checks.json)。 |

[Create 截图](create-job.png)和[真实任务响应](create-job.json)来自浏览器验收。P2 的 Worker 完成输入检查后记录 `GENERATION_NOT_AVAILABLE`，游戏生成与结果版本由 P3 接入。

## 复现

默认端口未占用时在仓库根目录执行。测试脚本为租约验证创建临时数据库 schema，并在退出时清理。

```sh
npm ci
npm run lint
npm run typecheck
npm test
npm run build
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
npx playwright install chromium
npm run test:e2e
docker compose exec -T api node --input-type=module - < scripts/verify-job-leases.mjs
```

用自定义端口复跑时，令 Compose 暴露的宿主端口与 `WEB_ORIGIN` 和 `RUNTIME_ORIGIN` 一致，再为 Playwright 设置相应的 `PLAYWRIGHT_BASE_URL` 和 `PLAYWRIGHT_RUNTIME_ORIGIN`。本次使用 `PLAYWRIGHT_CHANNEL=chrome`。

## P2 复核

新增 Playwright 用例覆盖非法文本、空白创意、异常任务/素材 ID、图片类型伪装、截断、超宽、重复文件以及 Nginx 请求大小上限。PNG、JPEG、WebP 均由真实 API 入桶，Worker 下载后完成摘要核对。测试覆盖素材和任务的账号隔离、会话撤销和请求来源拒绝。

[故障恢复脚本](../../../scripts/verify-p2-recovery.mjs)使用真实 Chrome、PostgreSQL 和 MinIO。脚本暂停 MinIO、强制停止并启动运行中的 Worker，验证排队中、运行中和终态刷新，以及终态后停止轮询。它还验证数据库和公开 API 的草稿隔离、素材身份的对象范围、素材对象缺失、MinIO 停机与恢复、过期会话和跨服务权限。测试只操作专用项目 `game-p2-review` 和其中由测试创建的任务。

下列命令使用备用端口保留默认项目。安装 Playwright Chromium 或在本机已有 Chrome 时设置 `PLAYWRIGHT_CHANNEL=chrome`。

```sh
cat > /tmp/game-p2-review-ports.yaml <<'YAML'
services:
  web:
    ports: !override
      - "127.0.0.1:15173:5173"
  runtime:
    ports: !override
      - "127.0.0.1:18081:8081"
YAML
export WEB_ORIGIN=http://localhost:15173 RUNTIME_ORIGIN=http://127.0.0.1:18081
export PLAYWRIGHT_BASE_URL="$WEB_ORIGIN" PLAYWRIGHT_RUNTIME_ORIGIN="$RUNTIME_ORIGIN"
docker compose -p game-p2-review -f compose.yaml -f /tmp/game-p2-review-ports.yaml up --build -d
npm run test:e2e
docker compose -p game-p2-review -f compose.yaml -f /tmp/game-p2-review-ports.yaml exec -T api node --input-type=module - < scripts/verify-job-leases.mjs
node scripts/verify-p2-recovery.mjs /tmp/game-p2-review-ports.yaml
```

复跑结果为 Vitest 3 项、Playwright 6 项、真实数据库租约验证及独立故障恢复脚本全部通过。故障恢复中，运行中的 Worker 退出码为 137，同一任务在第 2 次领取后结束，终态观测到 0 次额外轮询。MinIO 中断时，Worker 保持可重领状态。恢复后重领，并区分出确实已删除的对象。[复核脚本输出](review-recovery.json)
