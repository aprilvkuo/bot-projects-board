# Bot Projects Board (`bot-projects-board`)

Orca 右边侧栏常驻插件：自动跟随当前切换的 Bot 展示专属看板，并支持“全部 Bot”总览、一键跳转和按 Bot 自定义模块。

## 功能

- **自动跟随当前 Bot（`当前 Bot` Tab）**：在 Orca 左侧切到任意 Bot（或其名下的某个 worktree）时，右边侧栏自动切换为该 Bot 的专属看板。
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
- **全部 Bot 总览（`全部 Bot` Tab）**：展示所有 Bot 及各自名下项目、支持搜索过滤和未归属工作区折叠列表。
- **一键跳转 & 实时刷新**：点击任意项目或“打开 Bot”直接切换工作区；监听 `workspace.created` / `workspace.removed` / `workspace.changed` 自动刷新。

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
