# Museplay · AI 互动游戏平台

访客从发现广场按关键词或标签浏览已发布游戏，并在独立运行域动态加载游玩；登录后可点赞、收藏、绑定 GitHub OAuth，或在创作者中心通过自然语言与图片完成**一次性创作、多轮版本迭代、历史回滚与 Play 页一键 Remix 二创**，经 Multi-Agent 工作流、Acorn AST 校验与独立无网 Smoke 冒烟测试后，预览并主动发布上线。

## 面试必交清单索引

对照[面试作业](面试作业.md)第 5 节的 11 项必交要求：

| # | 必交项 | 入口与摘要 |
| --- | --- | --- |
| 1 | **源码仓库** | [https://github.com/cYeolde/ai-game-platform](https://github.com/cYeolde/ai-game-platform)（40+ 次规范化 Conventional Commits） |
| 2 | **Demo** | 本地一键运行完整版：Web [http://localhost:5173](http://localhost:5173) · 独立 Runtime `http://127.0.0.1:8081` |
| 3 | **启动方式** | Docker Compose 一键编排全部服务（见下方「本地启动」） |
| 4 | **测试数据** | 空卷自动导入 3 款基线样例（含 Create 真实生成归档《星辉打砖块》）；本地演示库在线 8 款真库作品 → [样例与演示库实况](docs/DELIVERY.md#1-初始化样例与演示库实况) |
| 5 | **环境变量** | [.env.example](.env.example)（真实密钥仅存本地 `.env`；扩展配置明细见 [交付手册](docs/DELIVERY.md#4-环境变量明细与运维排障)） |
| 6 | **系统设计文档** | [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)（架构、接口、数据模型、Agent 编排取舍、产物协议、安全、OAuth、恢复与已知问题） |
| 7 | **演示视频** | [Bilibili 演示视频（BV1PjUez3Ebn）](https://www.bilibili.com/video/BV1PjUez3Ebn/)（≤5 分钟，覆盖完整旅程与数据库/日志对账；分镜见 [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)） |
| 8 | **技术栈说明** | 见下方「技术栈与选型理由」 |
| 9 | **测试与验证证据** | 50 项单测、30 项隔离 E2E 与 P0–P5 全阶段实测 → [测试与证据索引](docs/DELIVERY.md#3-测试验证与阶段证据索引) |
| 10 | **完成度说明** | 全部 MVP + 多项加分项、零 Mock 默认环境与一周迭代计划 → [完成度与规划](docs/DELIVERY.md#2-完成度mock-范围与一周迭代规划) |
| 11 | **AI 协作记录** | [docs/AI_COLLABORATION_LOG.md](docs/AI_COLLABORATION_LOG.md)（协作总览、贡献比例、关键 Prompt、人工修正与阶段证据） |

## 本地启动

前置条件：Docker Engine + Docker Compose v2+（本机开发检查另需 Node.js 22.12+ 与 npm）。

```sh
cp .env.example .env
docker compose config --quiet
docker compose up --build -d
docker compose ps -a
```

- 默认配置即可直接启动并游玩全部自动初始化的基线样例；`WEB_ORIGIN` 与 `RUNTIME_ORIGIN` 须使用不同主机名。
- 启用真实 AI 生成、预览、真实邮箱注册校验或 GitHub OAuth，请在本地 `.env` 填入对应变量后重新执行 `docker compose up --build -d`：
  - **AI 生成 / 预览**：`OPENAI_API_KEY`、`OPENAI_BASE_URL`、`OPENAI_MODEL`、`PREVIEW_SIGNING_KEY`
  - **邮箱注册校验**：`SMTP_HOST`、`SMTP_PORT`、`SMTP_SECURE`、`SMTP_USER`、`SMTP_PASS`、`SMTP_FROM`（留空严格返回 `503`）
  - **可选增强**：`GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET`、`OPENAI_REASONING_EFFORT`、`MODEL_PRICING_JSON`（完整说明见 [docs/DELIVERY.md](docs/DELIVERY.md#4-环境变量明细与运维排障)）

| 服务 | 访问方式与职责 |
| --- | --- |
| Web | [http://localhost:5173](http://localhost:5173)（发现广场 `/discover`、创作者中心 `/studio`、作品管理 `/studio/works`、收藏 `/me/bookmarks`、账号 `/me/account`） |
| API | 同源 `/api`，转发 Compose 内部 `api:3000` |
| Runtime | `http://127.0.0.1:8081`（独立运行域，只读提供游戏包与严格 CSP） |
| Worker / Smoke | Compose 内部异步任务进程 + 无网隔离冒烟容器（`network_mode: none`） |
| PostgreSQL / MinIO | 仅开放给 Compose 内网；`init` 自动执行 `001`–`012` 迁移与样例导入，`minio-runtime-access` 配置三组最小权限 |

## 技术栈与选型理由

| 层次 | 选型 | 选型理由 |
| --- | --- | --- |
| **前端 Web** | React 19、Vite 7、TypeScript、React Router、Nginx | 组件化与构建高效；Nginx 同源代理 `/api` 规避业务接口 CORS 并透传真实客户端地址。 |
| **后端 API & Runtime** | Node.js 22+、npm workspaces、TypeScript、Fastify 5、Zod 4 | 全栈共享 `packages/contracts` 强类型与 Zod 运行期校验；API 与独立运行域进程/域名解耦。 |
| **数据库** | PostgreSQL 17 + 12 个版本化 SQL 迁移（`001`–`012`） | 强事务与行锁统一支撑发布切换、草稿乐观锁、验证码原子核销、递归 CTE 血缘与 Worker 租约队列。 |
| **对象存储** | MinIO 私有桶 + AWS S3 SDK | 私有桶隔离 + 三组最小权限凭证；端点与寻址方式全可配置，可无缝切换至阿里云 OSS 或 AWS S3。 |
| **Agent 编排** | 自研 Typed StateGraph + Acorn AST Validator + 无网 Smoke 容器 | 纯 TS 状态图与 PG 检查点共享事务及 `claim_id` fencing，崩溃续跑、修复预算与单测确定性更强。 |
| **模型服务** | OpenAI Responses API 适配器（`gpt-6.2-sol`，`store: false`） | 统一支持多模态（Planner 读 768px 缩略图）与结构化输出，隔离规划、编码/迭代与最多 2 次批量修复。 |
| **运行沙箱** | 独立运行域 + `iframe sandbox="allow-scripts"` + 严格 CSP + Canvas Shell | 源隔离 + 语法白名单 + 无网冒烟 + 浏览器沙箱纵深防御，阻断生成脚本外联或访问业务 Cookie。 |
| **验证与部署** | ESLint、TypeScript、Vitest、Playwright、Docker Compose | 一键容器交付；单测覆盖 AST/Smoke/OAuth/SMTP/契约，Playwright 覆盖真实浏览器端到端旅程。 |

## 常用验证与文档导航

```sh
npm ci && npm run lint && npm run typecheck && npm test && npm run build
npm run test:e2e
```

- [docs/DELIVERY.md](docs/DELIVERY.md)：初始化样例与演示库实况、完成度与一周规划、测试证据索引、环境变量明细及运维排障命令
- [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md)：系统架构图、核心接口、数据模型、Multi-Agent 编排取舍、安全与 OAuth 设计
- [docs/AI_COLLABORATION_LOG.md](docs/AI_COLLABORATION_LOG.md)：AI 协作总览、贡献比例、关键 Prompt 与代表性人工修正
- [docs/SPEC.md](docs/SPEC.md)：完整开发规格书与 P0–P5 阶段验收矩阵
- [docs/DEMO_SCRIPT.md](docs/DEMO_SCRIPT.md)：≤5 分钟演示视频完整分镜脚本
