# P3 生成与发布验收

2026-12-17（Asia/Shanghai），使用 OrbStack、Node 22、原生 Chrome 与隔离的 Compose 项目验收。

| 检查 | 结果 |
| --- | --- |
| 基础检查 | 在干净的 Node 22 容器执行 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 和 `npm run build`，全部通过。Vitest 15 项通过。 |
| Compose 空卷 | `docker compose config --quiet`、`docker compose up --build -d` 和 `docker compose ps -a` 通过。API、PostgreSQL、MinIO 健康，Web、Runtime、Worker 运行，两项初始化以 0 退出。 |
| P2 卷升级 | 用提交 `7a2b245` 在隔离项目创建实际 P2 数据卷，再用同一 PostgreSQL 和 MinIO 卷升级。迁移 001、002、003 均登记。样例版本 ID 与发布时间逐字匹配，公开 manifest 返回 200，MinIO 访问策略重新配置成功。 |
| 浏览器回归 | 显式测试替身环境下 `npm run test:e2e -- --workers=2` 通过 8 项。P3 用例覆盖缩略图请求、附图 Canvas 像素、修复、私有预览、跨账号拒绝、重复发布及访客胜利。另测无效候选三次均被拒绝，只发起两次修复，任务无版本。 |
| 数据库租约和版本 | 正式队列函数在隔离的 PostgreSQL schema 通过双领取拒绝、旧领取拒写、跨领取修复计数、不同候选前缀及原子版本提交。见 [租约证据](lease-integration.json)。 |
| P2 故障回归 | 在升级后的真实服务中暂停 MinIO、强制结束 Worker 后，同一任务第二次领取。终态 0 次额外轮询。存储不可用、素材删除和会话过期分别按预期返回。见 [恢复输出](recovery.json)。 |
| 预览过期与撤下 | 实际 Runtime 请求验证，新签名返回 200，过期签名返回 404。下架测试版本后，已签发预览、公开对象和公开详情均返回 404。 |
| 真实模型网关 | P0 探测对真实网关返回两次 HTTP 200。文本 1,715 ms，合成图像 1,786 ms。 |
| 真实模型端到端 | 2 项通过。带图《彩色货仓》点击收集三件货物获胜，无图《轨道闪避》用方向键避开障碍并存活六秒获胜。两个游戏均从 Create 提交，先在私有预览中获胜，再发布并从新访客的 Home 进入 Play 获胜。 |

[Test Responses 联调输出](fixture-run.json)与[浏览器预览截图](preview-fixture.png)来自显式测试替身。替身只提供 Planner 和 Coder 的 Responses 输出。真实适配器、Validator、Worker、PostgreSQL、MinIO、API 和浏览器照常运行。测试场景使用生成的合成图片。路由与截图证据省略了预览签名、Cookie 和网关配置。

Planner 从合成图识别到亮洋红色底和青色圆形，规划把两者用于货物设计。浏览器截图从 Canvas 采样检出了素材特征色。两个任务的事件、版本、对象请求和操作结果见 [彩色货仓](real-collection.json)、[预览画面](real-collection-preview.png)、[收集胜利](real-collection-play.png)、[轨道闪避](real-dodge.json)和[闪避胜利](real-dodge-play.png)。

首轮真实任务均产出了版本。《轨道闪避》曾因辅助函数参数约束触发一次实际修复。首轮浏览器验收发现生成脚本加入了额外的开局操作，部分按键标签与 Shell 不一致。随后同步了提示词和 Validator 的参数及按键契约，明确测试创意的操作要求，真实模型复跑两项均通过。修复次数上限由显式替身的三个连续拒绝用例和真实 PostgreSQL 的重领验证覆盖。

## 复跑

可在空闲端口创建独立项目。真实模型与测试替身使用不同 Compose 项目和数据卷。先按 [README](../../../README.md) 配置模型网关与预览签名。

```sh
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
docker compose exec -T api node --input-type=module - < scripts/verify-job-leases.mjs
P3_REAL_MODEL=1 npm run test:e2e -- tests/e2e/real-generation.spec.ts --workers=2
```

替身用例通过专用覆盖文件启用。它只对 Compose 内网提供 Responses 路由，任务事件会标明使用了测试替身。使用默认端口前先确认端口空闲。

```sh
docker compose -p game-p3-fixture -f compose.yaml -f tests/fixtures/compose.p3.yaml up --build -d
P3_TEST_FIXTURE=1 npm run test:e2e -- --grep-invert 'P3 real Responses' --workers=2
```

自定义端口时同步设置 `WEB_ORIGIN`、`RUNTIME_ORIGIN`、`PLAYWRIGHT_BASE_URL` 和 `PLAYWRIGHT_RUNTIME_ORIGIN`。本机已有 Chrome 时可设置 `PLAYWRIGHT_CHANNEL=chrome`。

## 工程复核

- Node 22 容器执行 `npm ci`、lint、类型检查和构建通过。实际 Validator、预览签名和 Play 协议共 15 项通过。
- 在独立的 Compose 项目和 PostgreSQL schema 中验证迁移 004、领取与旧领取拒写、可重试存储错误的终态，以及两次修复均被拒绝时任务失败且无版本。后者用实际 Validator 校验三份代码样本，再由 Worker 从终态检查点继续，验证数据库状态。
- 使用真实 Chrome、PostgreSQL 和 MinIO 复跑 5 项访客游玩、会话、拥有者权限与图片检查。并发提交验证同一幂等键返回同一任务，变更内容返回 409，第三个活跃任务返回 429。撤下样例后重跑初始化，公开指针仍为空。
- 真实 Responses 和 Chrome 端到端 2 项通过，《轨道闪避》存活 6 秒获胜，《彩色货仓》检出附图的画布像素并收齐 3 件货物。两个版本均经私有预览、发布及访客游玩。测试同时验证预览前发布返回 409、跨会话确认拒绝、退出导致旧地址失效，以及同版本重复发布响应一致。两份通过的候选均在首轮通过 Validator。
- `scripts/verify-p2-recovery.mjs` 在独立 Compose 中暂停 MinIO 并强制结束 Worker，验证租约续期、第二次领取和终态停止轮询。另一次存储中断真实产生 `retryable_error` 事件，恢复后缺失素材以 `ASSET_UNAVAILABLE` 结束。
