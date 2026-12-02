# Bot Projects Board (`bot-projects-board`)

Orca 右边侧栏常驻插件：按 Bot 分组展示每个 Bot 名下挂载的项目 / git worktree、分支与运行状态，支持搜索过滤和一键跳转。

## 功能

- **按 Bot 分组展示**：自动列出所有 Bot 及每个 Bot 下挂载的 git worktree（含 0 项目的 Bot）。
- **一键跳转**：点击任意项目或“打开 Bot”直接切换到对应的 Orca 工作区。
- **实时同步**：监听 `workspace.created` / `workspace.removed` / `workspace.changed` 自动刷新，也支持手动点刷新按钮。
- **搜索与过滤**：按 Bot 名、项目名、分支或 host 快速筛选。
- **可配项（Orca Settings → Plugins → Bot Projects Board）**：
  - `showUnassigned`：是否同时显示未归属任何 Bot 的工作区（默认开启）。
  - `environment`：指定某个已配对的远端环境（留空则查询全部可达 host）。
  - `orcaCliPath`：如果 `orca` 不在 `PATH` 里，可手动指定完整路径。

## 在本地 Orca 桌面端安装

> 注意：Orca 插件运行在本地桌面端（远端 headless `orcad` 不提供插件服务）。

1. 在本地 Orca 桌面端打开 **Settings → Plugins**，开启 **Turn on plugins**。
2. 在本地终端直接从 GitHub 安装（首次会输出权限确认命令，核对无误后加上 `--approve <fingerprint>` 再跑一次）：

```bash
orca plugin install https://github.com/aprilvkuo/bot-projects-board
```

3. 打开右边侧栏面板：

```bash
orca plugin open aprilvkuo.bot-projects-board --panel bot-projects-board
```

4. 后续有更新时，一键同步：

```bash
orca plugin update aprilvkuo.bot-projects-board
```
