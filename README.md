# Bot Projects Board (`bot-projects-board`)

Orca 右边侧栏常驻插件：自动跟随当前切换的 Bot 展示专属看板，完整呈现 **Bot → 挂载项目/Worktree → Agent 会话（Antigravity/agy、Claude、Codex 等）** 层级视图，并提供专门的 **会话分析** 视图、结构化 JSON 导出、一键跳转和按 Bot 自定义模块。

## 功能（v0.3.0）

- **自动跟随当前 Bot（`当前 Bot` Tab）**：
  - 在 Orca 左侧切到任意 Bot（或其名下的某个 worktree）时，右边侧栏自动切换为该 Bot 的专属看板。
  - 顶部汇总卡片一目了然展示：挂载项目数、总会话数、运行中会话数，以及按 Agent 类型分布（`agy` / `claude` / `codex` / `其他`）与子代理数量。
  - **Bot 主会话 & 挂载项目会话树**：在 Bot 主目录（`botHome`）和每个挂载项目下直接展示启动的 Agent 会话，包含 Agent 类型标签、状态标记、标题/Prompt 摘要、当前工具（`toolName`）、子代理数、短 `orcaSessionId` 与相对活跃时间；点击任意会话可优先聚焦对应终端（支持 `terminal.focus` 时）或自动跳转到对应工作区。
- **Agent 会话分析（`会话分析` Tab）**：
  - 支持在 **当前 Bot** 与 **全部 Bot** 之间切换范围。
  - 支持按 Agent 类型筛选（`全部` / `agy` / `claude` / `codex` / `其他`）、按状态筛选（`全部` / `运行中` / `已完成`），以及按 `orcaSessionId`、Prompt、项目/仓库名、Worktree 名或 `toolName`（含子代理）实时搜索。
  - 按最近活跃时间倒序展示会话分布汇总与列表；点击任意会话可打开内联 **会话详情分析面板**（结构化元数据键值表、Prompt/最近回复摘要、嵌套子代理树和 JSON 视图），并支持将单条或当前筛选范围内的全部会话元数据导出为标准 JSON 文件（供后续 agy/claude/codex 轨迹分析使用）。
- **按 Bot 定制不同看板**：支持两种配置方式（可叠加，插件设置优先）：
  1. **插件设置 `Per-bot custom board config (JSON)`**（推荐，同时支持本地和远端配对服务器上的 Bot）：
     ```json
     {
       "rsi-kaggle": {
         "title": "RSI Kaggle 看板",
         "subtitle": "Kaggle 自动化竞赛与实验",
         "metrics": [
           { "label": "主项目", "value": "kaggle-auto", "tone": "accent" }
         ],
         "sections": [
           {
             "title": "快捷入口",
             "items": [
               { "title": "Kaggle Dashboard", "description": "查看本地缓存榜单", "url": "https://kaggle.egguo.com/" }
             ]
           }
         ]
       },
       "系统看板": {
         "title": "系统运维看板",
         "subtitle": "GPU 节点与任务状态",
         "sections": [
           {
             "title": "运维入口",
             "items": [
               { "title": "GPU Ops", "description": "多机 GPU 池监控", "url": "https://ops.egguo.com/" }
             ]
           }
         ]
       }
     }
     ```
  2. **本地 Bot 目录下的 `board.json`**（`~/.orca/bots/<bot>/board.json`），结构与上面单个 Bot 对象完全一致。
- **全部 Bot 总览（`全部 Bot` Tab）**：展示所有 Bot 及各自名下项目和会话统计，支持按 Bot/项目/分支/会话关键词过滤与未归属工作区折叠列表。
- **Host 降级兼容 & 实时刷新**：当本机无法调用 `orca` CLI 时自动降级为 `host-only` 模式，不崩溃并保留工作区跳转能力；监听 `workspace.created` / `workspace.removed` / `workspace.changed` 自动刷新。

## 在本地 Orca 桌面端安装 & 更新

1. 在本地 Orca 桌面端打开 **Settings → Plugins**，开启 **Turn on plugins**。
2. 安装（首次会提示权限确认，核对无误后加上 `--approve <fingerprint>`）：
   ```bash
   orca plugin install https://github.com/aprilvkuo/bot-projects-board
   ```
3. 打开右边侧栏面板：
   ```bash
   orca plugin open aprilvkuo.bot-projects-board --panel bot-projects-board
   ```
4. 更新到最新版：
   ```bash
   orca plugin update aprilvkuo.bot-projects-board
   ```
