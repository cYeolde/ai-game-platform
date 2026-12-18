# Museplay 演示视频录制脚本（≤ 5 分钟）

本脚本对照[面试作业](../面试作业.md)第 5.7 节要求编写，完整覆盖：**Home 发现 → Auth 登录与会话保持 → 一句话带图 Create → Multi-Agent 进度与日志 → 预览与首发 → 口语化二改迭代（v1→v2）→ 访客 Play 动态加载与沙箱取证 → 数据库与前后端日志关联 → 退出权限验证**。

> **剪辑建议**：两次 AI 真实生成（v1 创作与 v2 二改）单次通常需 1–3 分钟，录制时正常录完，后期将长等待过程做 **8x–16x 快进或跳剪**（保留「提交任务 → 进度推进 → 阶段切换/自动修复 → 生成完成」的关键帧与真实计时），成片稳稳控制在 **4 分 30 秒 – 4 分 50 秒**内。

---

## 一、录前 3 分钟准备清单

1. **确认本地服务健康运行**（已填入真实模型、预览密钥及可选的 GitHub OAuth / SMTP 配置）：
   ```sh
   docker compose ps -a
   ```
   确保 `web`、`api`、`worker`、`smoke`、`runtime`、`postgres`、`minio` 均为 `Up (healthy)` / `Up`。
2. **准备两个浏览器窗口 + 一个终端窗口**：
   - **窗口 A（常规窗口，创作者视角）**：预先打开 `http://localhost:5173`，处于**未登录**状态；提前记住一组可用的邮箱密码（如已注册的创作者账号，或演示 GitHub OAuth 登录）。
   - **窗口 B（无痕窗口，访客视角）**：预先打开 `http://localhost:5173/discover`，并按 `Option+Cmd+I`（或 `F12`）提前打开 **DevTools → Network** 面板，筛选框填入 `127.0.0.1:8081`，勾选 `Preserve log` 或保持清空备用。
   - **窗口 C（终端窗口，字体调大至 14–16pt）**：进入仓库根目录，提前粘贴好下方「第 6 幕」的 SQL 与日志查询命令（先不回车，切过去直接按上下键回车）。
3. **准备好演示用图与两句话术**（把下面两句话放进剪贴板/便签，录屏时直接复制粘贴，避免打字耗时）：
   - **演示图片路径**：`docs/demo-assets/shiba-skater.jpg`（1024×1024 戴护目镜与红围巾的滑板小柴犬，486 KB）
   - **第一句（模拟普通用户一句话做游戏）**：
     ```text
     帮我用这张图做个小柴犬滑板跑酷，按空格跳过路障，撑过30秒就算赢。
     ```
   - **第二句（玩完 v1 后的口语化二改）**：
     ```text
     有点单调，帮我加点悬浮金币吃了能加分，再加个二段跳，顺便把背景改成黄昏日落。
     ```

---

## 二、逐段录制流程（目标成片 4 分 45 秒）

### 第 1 幕 · 欢迎页与发现广场（0:00 – 0:30，30 秒）
- **操作**：
  1. 在 **窗口 A** 展示欢迎页 `http://localhost:5173/`，点击探索进入 `/discover`。
  2. 向下轻扫列表，指出 3 款空卷自动初始化的基线样例（特别用鼠标指一下标注 Create 来源的《彩色货仓》）以及搜索框、标签筛选、游玩/点赞统计。
  3. 任选一个已有样例快速点进 Play 展示 3 秒画面后返回（或直接说明稍后对现场新生成的游戏完整演示 Play 动态加载）。
- **旁白要点**：
  > 「这是 Museplay 互动游戏平台，发现广场数据全部来自 PostgreSQL 与 MinIO 私有对象存储，内置 3 款自动初始化的基线样例，其中《彩色货仓》就是经 Create 链路真实生成归档的。」

### 第 2 幕 · Auth 登录与刷新会话保持（0:30 – 0:55，25 秒）
- **操作**：
  1. 未登录状态下直接点击顶部「创作」，展示系统自动拦截并跳转到 `/login`（顺手切一眼 `/register` 展示真实邮箱验证码 + GitHub OAuth 入口，若不演示现场收邮件直接回 `/login`）。
  2. 在 `/login` 用邮箱密码登录（或点击 GitHub 登录），成功跳回 `/studio`。
  3. 按 `Cmd+R` **刷新页面**，展示登录态与用户菜单稳定保持。
- **旁白要点**：
  > 「受保护的创作者中心仅对登录用户开放。系统支持真实邮箱验证码注册与 GitHub OAuth，会话采用服务端 HttpOnly Cookie，刷新页面后状态稳定保持。」

### 第 3 幕 · 一句话带图创作 v1、进度日志与预览发布（0:55 – 2:10，75 秒，等待期剪辑）
- **操作**：
  1. 在 `/studio` 点击上传区，选择 `docs/demo-assets/shiba-skater.jpg`，画面显示柴犬滑板缩略图预览。
  2. 在创意框输入（或粘贴）：
     > `帮我用这张图做个小柴犬滑板跑酷，按空格跳过路障，撑过30秒就算赢。`
  3. 点击「开始生成」提交任务。
  4. **录下关键进度帧**：展示顶部状态从 `等待领取` → `构建中`，五段进度条依次推进（1. 理解创意与素材 → 2. 编写互动游戏代码 → 3. 玩法与稳定性检查 → 4. 打包游戏资源 → 5. 试玩就绪）。
  5. 任务进入「试玩就绪」后，**展开「查看技术日志」**，停顿 3–4 秒让画面清晰显示 `SafetyGuard` → `Planner` → `Coder` → `Acorn AST Validator` → `HeadlessSmokeTester` → 打包上传（若触发自动修复徽章，顺势口播强调最多 2 次结构化诊断自动修复）。
  6. 在右侧**试玩预览区**点击画布，按几下 `Space` 让滑板柴犬跳过障碍，展示上传图片已真实渲染在游戏内。
  7. 点击「**发布到广场**」，确认发布成功（记下或让 URL 中的 `jobId`/`gameId` 入镜）。
- **旁白要点**：
  > 「我模拟普通用户只传一张滑板柴犬图、用一句话提出需求。后端通过自研状态图拆成安全检查、多模态 Planner 规划、Coder 编码、Acorn AST 静态校验和无网 Smoke 容器冒烟五个阶段，失败会自动回传诊断最多修复两次。生成完毕后，先在独立预览域试玩确认图片已真实绘制，再主动发布上线。」

### 第 4 幕 · 口语化二改迭代（v1 → v2）与原子切换线上版本（2:10 – 3:15，65 秒，等待期剪辑）
- **操作**：
  1. 直接在当前创作页（或从「作品管理」点「继续迭代」），指一下**附图槽位**：系统通过版本血缘自动继承了 `v1` 的滑板柴犬图，无需重新上传。
  2. 在迭代输入框填入：
     > `有点单调，帮我加点悬浮金币吃了能加分，再加个二段跳，顺便把背景改成黄昏日落。`
  3. 点击提交迭代，快进等待期，完成后展示左侧**创作历史时间轴**出现 `v2` 与 `Patcher` 变更摘要。
  4. 在右侧预览 `v2`：点击画布演示**黄昏日落背景、空中二段跳、吃到悬浮金币分数上涨**（与刚才的 v1 形成一眼可见的对比！）。
  5. 点击「**切换线上版本**」，展示 `v2` 成为当前线上版本（同时 `v1` 仍保留在历史列表中可随时回滚）。
- **旁白要点**：
  > 「发布后我又提了一句口语化二改：加金币、二段跳和黄昏背景。系统自动沿用 v1 附图，由 IterationPlanner 和 Patcher 读取可信基版代码做增量演进。预览确认三种改动全部生效后，一键原子切换线上版本，且旧版在 10 分钟宽限期内不会让在途玩家 404。」

### 第 5 幕 · 访客窗口 Home → Play 动态加载与沙箱取证（3:15 – 4:00，45 秒）
- **操作**：
  1. 切换到**窗口 B（未登录无痕窗口）**，刷新 `/discover`。
  2. 看到刚发布的新游戏排在最前面，封面正是滑板柴犬图，展示标题、作者、简介、标签与发布时间。
  3. 清空 Network 列表后，点击卡片进入 Play 页。
  4. **停留 5 秒展示 DevTools Network**：清晰看到请求发往独立运行域 `http://127.0.0.1:8081/games/{gameId}/versions/{versionId}/`，依次动态拉取 `manifest.json`、`index.html`、`runtime-shell.js`、`game.js` 与 `assets/...`；顺手点开 `index.html` 的 Response Headers，展示 `Content-Security-Policy`（含 `default-src 'none'`、`connect-src 'none'`、`sandbox allow-scripts`）。
  5. 点击画布试玩 5–8 秒（展示二段跳吃金币，可撞障碍触发游戏结束界面，展示「再来一局」与「返回发现广场」入口）。
- **旁白要点**：
  > 「切到未登录访客窗口，刷新发现广场就能看到刚上线的 v2 版本。从 Network 可以验证，所有游戏脚本与图片全部通过独立运行域 `127.0.0.1:8081` 从私有 MinIO 动态加载，并受 `sandbox="allow-scripts"` 与严格版本级 CSP 隔离。」

### 第 6 幕 · 数据库记录、服务日志关联与退出拦截（4:00 – 4:45，45 秒）
- **操作**：
  1. 切换到**窗口 C（终端）**，依次执行以下三条命令（约 25–30 秒）：

     **① 核对数据库作品、v1→v2 版本切换、对象存储路径与 Play 埋点：**
     ```sh
     docker compose exec -T postgres psql -U game -d game -c "
     SELECT g.slug, v.version_number AS ver, v.title,
            (v.id = g.published_version_id) AS is_live,
            v.superseded_at IS NOT NULL AS superseded,
            v.manifest_key
     FROM games g
     JOIN game_versions v ON v.game_id = g.id
     ORDER BY v.created_at DESC
     LIMIT 4;
     "
     ```

     **② 核对最近两次 Multi-Agent 生成任务（create + iterate）、事件数、Token 与 Play 埋点：**
     ```sh
     docker compose exec -T postgres psql -U game -d game -c "
     SELECT j.mode, j.status, j.step, count(e.id) AS events,
            coalesce(sum(e.input_tokens),0) AS in_tok,
            coalesce(sum(e.output_tokens),0) AS out_tok
     FROM generation_jobs j
     LEFT JOIN agent_events e ON e.job_id = j.id
     GROUP BY j.id
     ORDER BY j.created_at DESC
     LIMIT 2;
     SELECT event_type, duration_ms, created_at
     FROM play_events
     ORDER BY created_at DESC
     LIMIT 5;
     "
     ```

     **③ 核对前后端服务日志（Web Nginx 访问日志、API 状态、Worker 任务领取、Runtime 从 S3/MinIO 提供对象的脱敏日志）：**
     ```sh
     docker compose logs --tail=20 web
     docker compose logs --tail=25 worker runtime api
     ```
  2. 切回**窗口 A（已登录窗口）**，点击右上角「**退出登录**」，再在地址栏输入 `http://localhost:5173/studio` 回车，展示立即被拦截回 `/login`（10 秒）。
- **旁白要点**：
  > 「最后从数据库和容器日志做端到端对账：可以看到同一款游戏的 v1 已被标记 `superseded`，线上指针指向 v2 及对应 MinIO `manifest_key`；create 和 iterate 两次任务都保留了完整的 Agent 事件与 Token 用量，访客游玩也写入了 `load_start`、`load_ready` 埋点。退出登录后再访问创作中心会被服务端和前端守卫拦截。演示结束，谢谢！」

---

## 三、录制完成后交付收尾

1. 将视频上传至网盘/视频平台并确认公开可访问，把链接填入 [README.md](../README.md) 顶部必交清单第 7 项与「未完成与 Mock 范围」。
2. 勾选 [docs/SPEC.md](SPEC.md) P5 进度表中最后一项复选框。
3. 执行 `git push origin main` 将全部本地提交同步至 GitHub 远端，并确认仓库公开可见。
