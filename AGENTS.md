# 仓库开发规则

## 规格与技术栈

- `docs/SPEC.md` 是唯一的开发规格书。`面试作业.md` 定义 MVP 验收基线，历史进度见 SPEC 的 P0–P5 表，产品迭代按 SPEC 的当前范围与阶段验收执行。
- 使用 Node.js 22+、npm workspaces 和 TypeScript。Web 使用 React、Vite，API 与独立 Runtime HTTP 服务使用 Fastify、Zod。
- 数据使用 PostgreSQL 和版本化 SQL 迁移。业务会话使用服务端会话与 HttpOnly Cookie。Worker 通过 PostgreSQL 领取任务并记录阶段。
- 模型使用 OpenAI Responses API 适配器。Planner 与 Coder 分开调用，Coder 生成 `game.js`，Acorn AST Validator 校验。失败回传结构化错误，最多修复两次。
- 游戏使用轻量 Canvas 2D Runtime Shell。私有 MinIO 桶通过 AWS S3 SDK 访问，endpoint、region、凭证、桶和寻址方式可配置以切换到阿里云 OSS。
- Docker Compose 编排。Web 入口 `localhost:5173`，同源 `/api` 转发 `api:3000`，运行域 `127.0.0.1:8081`，PostgreSQL 与 MinIO 仅开放给 Compose 内网。

## 目录约束

| 路径 | 职责 |
| --- | --- |
| `apps/web/` | 游戏发现、游玩、创作者中心、作品管理、个人收藏和认证 UI |
| `apps/api/` | Auth、素材、任务、游戏、发布、埋点及 SPEC 规定的草稿与互动 API |
| `apps/worker/` | 任务领取、Agent 编排、Validator、打包及上传 |
| `apps/runtime/` | 独立运行域、预览鉴权、对象读取和安全响应头 |
| `packages/runtime-shell/`、`packages/contracts/` | 可信 Canvas Shell、共享运行与接口协议 |
| `db/migrations/`、`db/seeds/` | 按序 SQL 迁移、可重复的样例初始化 |
| `tests/e2e/` | Playwright 核心用户旅程 |
| `scripts/`、`docs/` | 运维与探测工具、设计与验收证据 |
| `.agents/skills/` | 仓库级 Codex Skills |

## 题面红线

1. 禁止 Play 硬编码本地游戏组件、Home 使用前端固定数组、本地文件路径替代对象存储。发布和预览均走 MinIO 私有桶与独立运行域，公开列表来自后端数据库。
2. 禁止把 Create 简化为单次黑盒调用、纯假数据或固定填表模板。Agent 必须有独立阶段及可追踪的交接产物。
3. 禁止放开 iframe 无限制执行。必须使用 `sandbox="allow-scripts"`、独立运行域和严格 CSP，生成 JS 必须经 Validator 通过后打包。
4. 禁止在错误时偷偷切换 Mock、降级或跳过校验。局部 Mock 只能显式启用并注明模拟范围与验证证据。
5. 按 SPEC 当前产品迭代范围安排页面、草稿、作品管理、点赞和收藏。新增范围须经用户确认。以两条题面用户旅程为回归基线。OAuth 设计仍属必交文档。

## 验证命令

- P0 执行 `node --check scripts/probe-model.mjs`。模型配置已注入时执行 `node scripts/probe-model.mjs` 并在 SPEC 记录脱敏的真实结果。
- 自 P1 起建立根 npm scripts。基础验证用 `npm ci`、`npm run lint`、`npm run typecheck`、`npm test` 与 `npm run build`。
- 自 P1 起用 `docker compose config --quiet`、`docker compose up --build -d`、`docker compose ps` 验证启动。按阶段补齐 Playwright 并用 `npm run test:e2e` 验证用户旅程。
- 每次通过运行验收后，将已验收的版本部署到默认 Compose 网站 `http://localhost:5173`，重建并更新受影响的服务，保留默认数据库和对象存储卷。交付前访问默认入口，核对实际提供的版本并验证本次改动。会注册账号、生成或发布作品的自动化验收使用隔离项目和数据卷。
- 每阶段按 SPEC 验收并记录真实结果。禁止把尚未建立的命令、未运行的测试或模拟请求记为通过。

## Git 安全提交

1. 每个 Milestone 验收通过后由执行者完成本地 `git commit`，使用清晰的 Conventional Commits，例如 `docs:`、`feat:`、`test:`。没有用户明确指令严禁 `git push`。
2. 先用 `git status` 和暂存路径清单检查已有状态。逐个执行 `git add <具体文件路径>`，包含本阶段涉及的删除路径。严禁 `git add -A` 或 `git add .`。
3. 提交前必须重新执行 `git status`、`git diff --cached` 和 `git diff --cached --check`。核对暂存文件和变更内容，确认没有 `.env`、真实 API Key（含 `sk-` 前缀和 `OPENAI_API_KEY` 的真实值）、Token、Cookie、私钥或敏感日志。`.env.example` 的凭证只能为空或示例占位符。
4. 检测到疑似密钥立即中止提交，向用户报告涉及路径和凭证类型，严禁回显实际值。
