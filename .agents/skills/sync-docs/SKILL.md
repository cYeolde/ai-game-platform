---
name: sync-docs
description: Review this game's repository and synchronize README.md and docs/ARCHITECTURE.md with implemented code and verified commands. Use after changes to APIs, migrations, Agent orchestration, the game runtime, or Docker Compose, or during interview delivery prep.
---

# 同步项目文档

更新 `README.md` 与 `docs/ARCHITECTURE.md`。使用 `docs/SPEC.md` 理解设计目的和题目验收项，以当前仓库和实际验证为实现依据。

1. 检查当前 Git 状态，读取仓库目录、依赖与脚本、Docker Compose 和 Dockerfile、环境变量示例、SQL 迁移与样例、API 路由和校验器、Agent 编排、Runtime Shell、产物协议、测试和已保存的证据。按真实入口追踪一次登录、提交任务、生成、存储、预览、发布和 Play 的调用关系。
2. 更新 `docs/ARCHITECTURE.md`。用 Mermaid 画出实际组件与数据流。整理核心接口、数据库模型、Agent 阶段与修复预算、对象键和 manifest、加载及预览协议、运行隔离、失败恢复、任务与 Play 可观测性、已知问题。将规划中的组件明确标注为设计或待实现。
3. 在架构文档单列 Google 与 GitHub OAuth 设计。覆盖授权入口、state 与 PKCE、回调与服务端换取身份、用户信息和邮箱验证、已登录账号绑定与解绑、提供方身份唯一约束、会话建立、失败处理及扩展位置。标明实际接通状态。
4. 更新 `README.md`。保留准确的现有内容，集中列出启动前置条件、环境配置名称、可用命令与端口、初始化样例和来源、验证流程、栈说明、文档链接、已存在的演示及证据路径。未提供的 URL、测试结果和示例来源明确标为待补。
5. 对照路由、迁移、配置及脚本复核文档。检查相对链接，按可用环境验证引用的命令，区分已运行结果和待验证项目。报告实际改动及待补证据。

只编辑这两份目标文档，保留用户已有改动。源代码、SQL 或配置缺失时，明确写出缺口。禁止编造功能、端口、表、探测结果、凭证或证据，禁止输出真实密钥或敏感原始日志。
