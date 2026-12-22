# Bot Projects Board (`bot-projects-board`)

Orca 右边侧栏常驻插件：**🤖 机器人任务拓扑工坊（含实时运行并发拓扑图）** + **⚙ Worker 并发监控（真实去重并发）** + **📅 项目规划视图（Planning View）** + **📋 Bot 项目与会话看板**四视图一键切换。默认打开「🤖 拓扑工坊」，将实时 Orca Items 与活跃 Workers 渲染为动态 SVG 赛博小机器人与带电流脉冲连线的自动分层 DAG 拓扑图；切到「📅 规划视图」一眼掌握各 Project / Track 完成率进度条、Due date 倒计时与优先级/截止日排序；切到「📋 看板列表」无损使用原有 **Bot → 挂载项目/Worktree → Agent 会话（Orca 托管 + 本机外部 agy / claude / codex）** 接管、分类与 JSON 导出功能。

## English / 英文界面

在插件设置中将 **Language / 界面语言** 设为 `English`，看板面板与底部状态栏即显示英文；默认 `简体中文`，行为不变。英文文案集中在 `panel/i18n/en.js`，未收录的新文案会继续显示中文。

Set **Language / 界面语言** to `English` in the plugin settings to show the board panel and the bottom status bar in English. Translations live in `panel/i18n/en.js`; any string not listed there stays Chinese.

## 功能（v0.9.3）

### v0.9.3 更新要点（实时并发拓扑默认恢复 3 列哑光 SVG 连线图 + 清单切换）
1. **默认展示 3 列哑光极简 SVG 实时并发拓扑图**：保留 Linear 哑光黑曜石暗色（`#0c0d10` / `#121417`、发丝边框、6px 微方块状态标）与瑞士白浅色双主题体系，清晰呈现 `L0 · BOT` → `L1 · 运行中任务` → `L2 · WORKER / 活跃对话` 三列节点与 `1.4px` 贝塞尔连线（运行 Worker 柔绿实线 `#34d399`、等待 Worker 柔琥珀实线 `#f59e0b`、活跃对话柔蓝虚线 `#60a5fa`，活跃链路附克制 `<animateMotion>` 微光点），子泳道对齐与空中间层平滑绕行杜绝节点重叠遮挡。
2. **「清单 / 拓扑图」与「⇄ 水平流 / ⇅ 垂直流」一键切换并持久化**：标题栏右上角新增 `清单 | 拓扑图` 切换（持久化至 `localStorage` 记住偏好，切回 `清单` 100% 保留 v0.9.2 左侧发丝树状清单），拓扑图模式支持 `⇄ 水平流`（默认 3 列从左到右，窄侧栏顺滑横向滚动）与 `⇅ 垂直流`（窄侧栏 `380px`/`420px` 一屏免横向滚动纵览）自由切换。
3. **无闪烁上下游链路高亮与完整交互一致**：鼠标悬停或键盘聚焦节点时实时高亮整条上下游链路（其余节点平滑降噪，不重建 SVG 不打断动效）；点击 Bot / Item / Worker / 对话与清单模式 100% 一致；零新增 `capabilities` 与 `settings`，支持免审批无感升级。

## 功能（v0.9.0）

### v0.9.0 更新要点（方案 A · Linear 极简一屏清单 + 哑光暗色精修）
1. **顶部收敛至 2 层极简结构**：单行标题栏（`Bot 项目看板` + 安静微方块状态胶囊 `■ 0 阻塞` / `■ N 待拍板` + 右侧折叠式 `筛选` 开关与 `↻` 刷新），搜索框、Bot/主机切换、状态筛选胶囊与壁纸外观选择器统一收纳至默认收起的 `.filter-drawer`；第 2 层采用无框 3 格 `1px` 发丝分隔 KPI 带（`运行并发` | `待拍板` | `可立刻并发`）+ Linear 平铺 Tab 栏。
2. **统一哑光黑曜石暗色体系与浅色瑞士白同步精修**：Canvas `#0B0C0E` / Surface `#121417` / Surface 2 `#181A1F` / Inset `#0E1013` + `1px` 发丝边框 + 等宽 `tabular-nums` 数字排版 + `6px` 克制微方块信号色；100% 保留全部离线二次元/极简壁纸资产与设置项，暗色启用壁纸时叠加干净哑光深色遮罩与 `rgba(18, 20, 23, 0.88)` 表面层。
3. **3 层实时拓扑树与 2 行极简发丝清单**：Bot → Item → Worker/对话实时运行拓扑改为无横向溢出的左侧发丝树状缩进清单；任务列表去重阴影与多层卡片墙，统一为 `#121417` 2 行发丝清单组，底部保持 1 行安静 `1px dashed` 外部定时等待收口条；零新增权限与设置项，100% 保留全部既有逻辑。

## 功能（v0.8.1）

### v0.8.1 更新要点（外部等待与定时唤醒降噪）
1. **真实定时唤醒关联（Automation + `waitNote` 融合）**：Worker 采集阶段并行轻量读取 `orca automations list --json`（30s 缓存 + 非 JSON 文本回退），自动按「8 位 hex ID 前缀 → Automation 标题 `Item <n>` → `waitNote` 显式时间」三层优先级匹配启用态定时任务，在卡片与详情抽屉直显 `⏰ 今晚 21:15 自动启动` / `⏰ 12-15 10:30 自动启动` 或 `⚠️ 未设自动唤醒`（并同步修复真实 Orca CLI `wait.text` 字段解析）。
2. **拆分「⏳ 等上游」与「⏰ 外部等待」+ 独立可折叠降噪抽屉**：顶部筛选胶囊彻底区分真正的上游依赖阻塞（`⏳ 等上游`）与外部定时等待（`⏰ 外部等待`）；「🚀 并行独立工位」只展示真正活跃独立任务及无自动唤醒的孤立等待，已设自动启动的外部等待默认收纳至与「👑 已结项任务库」风格一致的可折叠抽屉（折叠态一行显示总数、全已设自动启动与最近唤醒项，展开后按唤醒时间升序排列；点顶部 `⏰ 外部等待` 胶囊自动展开并定位）。
3. **规划视图 / 看板列表与底部状态栏同步降噪**：规划视图与看板列表同步展示 `⏰ 自动启动时间` 徽章并默认折叠跨天定时挂起项；底部状态栏不再因健康的定时自动唤醒等待亮黄色 `warning` 灯（仅在存在待拍板、失联 Worker、真正上游阻塞或无自动唤醒孤立等待时告警，健康定时等待收纳至 Tooltip 明细）。

### v0.8.0 更新要点

- **⚙ 新增「Worker」独立维度与全 Bot 真实去重并发监控**：
  - **多源融合无遗漏采集（`src/workers-concurrency.ts`）**：并行聚合各 Bot 的 `orca bot work list --json`、`orca orchestration worker-list --json`（补齐精确 `agent/model`、`terminal` 句柄、`liveness`/`terminalState` 与 `workspace`）、`orca bot item list --all --json`（关联 Item 编号/标题/结束时间 `settledAt`）与工作区/分支元数据，自动识别并排除历史失效的远端 `pairing re-made` 幽灵记录，兼容配对主机，零新增 `orca-plugin.json` capability。
  - **独立「⚙ Worker」视图（带实时运行中数量角标）**：顶部 4 张真实并发 KPI 卡 + 去重公式条 + 各 Bot 实时并发分布条 + 状态筛选（`全部` / `🟢 运行中` / `🟡 等待中` / `✅ 近期完成` / `🔴 失败/停止`）与关键词搜索；默认将运行中与等待中 Worker 置顶，运行中卡片支持 1s 粒度平滑跳动计时；支持一键 `🎯 定位实时终端`（`worker.open` RPC：直达 `terminal.focus`，终端已释放时优雅回退至关联对话/工作区并给出明确提示，绝不静默）。
  - **严格去重的「真实总并发」全链路展示**：在顶部并发总览条、各视图副标题、Bot 卡片与 Orca 底部状态栏（`并发 N (XW+Y对话)` 与悬浮明细）同步展示「运行中 Worker + 正在执行中的活跃对话（已按 canonical ID / `terminalId` 严格去重，排除空闲与历史会话）」。
- **⚡ 修复并补齐「运行中」视图实时运行并发拓扑图**：
  - 根因修复：`v0.7.0` 仅对存在显式 Item 间 `depends_on` 依赖边的活跃项绘制 DAG 拓扑画布，导致所有运行中任务均为 `depends_on: none` 时点击「🟢 运行中」无拓扑图。
  - 全新 3 层泳道式 **「⚡ 实时运行并发拓扑图」**（`活跃 Bot → 运行中任务 Item（保留任务间依赖边）→ 运行中/等待中 Worker 与活跃对话`）：按 Bot 泳道垂直居中对齐，零连线交叉、像素级曲线贴合，支持 `⇄ 水平流` / `⇅ 垂直流` 切换，点击 Bot / Item / Worker / 对话节点均可直接筛选、打开详情或跳转终端/对话。
  - 完整沿用 `v0.7.0` 二次元离线壁纸与毛玻璃视觉体系，深浅双主题高对比度、0 JS 报错、69 项单元测试与 `orca plugin validate/check` 全绿通过。

### v0.7.0 更新要点

- **✨ 新增「二次元精选」高清离线插画壁纸与专属毛玻璃质感**：
  - 随插件内置 4 张轻量高画质 WebP 插画（`806×1080`、总计仅 ~247 KB，完全离线存于 `panel/assets/wallpapers/`，零外链断图风险）：
    - **`anime-auto`（二次元 · 随主题，默认）**：深色主题自动切换「暮色星轨」，浅色主题自动切换「晴空樱雪」；
    - **`anime-twilight`（暮色星轨）**：新海诚风彗星星空海港（深色绝配）；
    - **`anime-cyber`（霓虹雨夜）**：赛博雨夜天台散景（深色推荐）；
    - **`anime-sakura`（晴空樱雪）**：镰仓海岸晴空樱吹雪（浅色绝配）；
    - **`anime-study`（午后窗景）**：温暖白纱窗边日系光影（浅色推荐）。
  - 外观浮层分组升级为 **「✨ 二次元精选」**（置顶，带真实插画缩略图与深/浅/自动角标）+ **「🎨 极简氛围」**（完整保留 6 套矢量氛围壁纸与纯净关闭）+ 自定义 URL / 本地选图。
  - 新增 `html.wallpaper-anime` 专属二次元毛玻璃调优：柔和星光/樱粉/天青 1px 描边与渐变暗角遮罩（默认遮罩 `38%`、背景模糊 `2px`），让二次元插画清晰透出的同时确保深浅双主题下文字、徽章与拍板面板保持高对比度可读性。
  - `orca-plugin.json` 中 `wallpaperPreset` 补齐 `enum` 与中文 `enumLabels` 下拉选项，默认 `anime-auto`，零新增系统 capability。

### v0.6.0 更新要点

- **看板视觉全面美化：内置 6 套离线壁纸 + 自定义壁纸 + 通透毛玻璃质感**：
  - **6 套完全离线、深浅双主题独立调优的内置氛围壁纸**：`极光微光 (aurora)`、`深海网格 (abyss-grid)`、`晨雾暖纸 (warm-paper)`、`星尘暮色 (stardust)`、`建筑等高 (topo-geo)`、`棱镜光幕 (cyber-prism)`，全部使用轻量内嵌 SVG/CSS 渲染，零外链断图风险，并支持一键切换至「纯净关闭 (`none`)」模式。
  - **支持自定义壁纸**：支持输入 `http(s)://` 图片链接（带有效性探活报错提示）或选择本地图片（大图自动 Canvas 压缩并校验体积上限），杜绝静默失败。
  - **顶栏「🎨 外观与壁纸」快捷浮层 + Orca 插件设置双向持久化**：随时切换预设、调整**遮罩浓度（0–90%）**与**背景模糊度（0–24px）**、一键恢复默认，并自动同步至 Orca 插件 Settings（`wallpaperPreset` / `wallpaperCustomUrl` / `wallpaperOverlayOpacity` / `wallpaperBlur`）与本地快速缓存。
  - **毛玻璃（Glassmorphism）与深浅双主题高对比度保障**：开启壁纸后，顶栏、筛选条、卡片、拓扑画布、规划分组、详情抽屉与拍板面板自动启用通透毛玻璃与 1px 高光描边，并针对深色与浅色主题分别提升文字、次要元信息、优先级徽章（`P0`–`P3`）、Linear 徽章与状态胶囊的对比度。
- **全视图修复并升级「待拍板（`needs_you`）」交互与跳转闭环**：
  - **规划视图分组头 `🟡 N 待拍板` 升级为可点击按钮**（同步支持点击 `🔒 阻塞` / `🔥 临期`）：点击后立即高亮聚焦该分组并打开第一条待拍板事项的拍板详情面板；顶部筛选栏新增独立的 **`🟡 待拍板`** 筛选胶囊（带实时角标与跨 Bot 提示）；每条待拍板任务行高亮展示并附带快捷 `💬 去拍板` 按钮。
  - **顶栏全局 `🟡 N 待拍板` 快捷胶囊 + 底部状态栏直达聚焦**：任一视图顶部存在待拍板项时均提供一键直达入口；点击底部状态栏待拍板提醒也会自动定位到待拍板项。
  - **拍板面板与 `dag.openItem` 边界加固**：修复无结构化选项时拍板面板空白问题，新增实时预选答复预览与「📄 仅复制答复」按钮，支持多主机同名 Item 编号消歧；`dag.openItem` 在 `chatId` 缺失时自动调用 `orca bot item show` 反查，原对话已关闭时优雅降级至 Bot 活跃主对话/工作区并给出明确提示。

### v0.5.8 更新要点

- **全新轻量化「📅 规划视图（Planning View）」与三视图一键切换**：
  - **纯函数规划元数据解析（`src/planning.ts`）**：自动解析每个 Orca Item（含活跃与已结项）的 `project:` / `track:` / 标题前缀 `[P0 · rsi]`（无标签按所属 Bot 或 `未分组` 兜底）、优先级（`P0`–`P3`）以及截止日（`due: YYYY-MM-DD` / `deadline:` / `截止:` 及明确的 `12-14 截止` / `倒计时` 上下文，严格排除普通时间戳与版本号误判），实时计算相对本地日期的 `daysRemaining` 与四级紧迫度（已逾期 / 今天截止 / `1..7` 天临期高亮 / 常规）。
  - **Project / Track 完成率进度条与分组汇总**：按 Project / Track 或按 Bot 一键切换分组，展示完成率进度条（`Done / Total · %`，已结项计入进度条分子且可按需展开）、运行中 / 待拍板 / 阻塞 / Ready / 临期状态胶囊，以及高信息密度任务行（`#ID`、优先级徽章、状态灯、`🔒 等 #xxx` 阻塞提示、Due date 倒计时徽章，点击行直达详情抽屉与所属 Bot 对话）。
  - **一键排序与快速筛选**：支持 **`优先级 (P0→P3)`** | **`截止日升序`** | **`最近活跃`** 一键排序，以及 `全部活跃` / `🔥 临期 / 高优` / `⏳ 阻塞项` 快速聚焦。
  - **同步增强「🤖 拓扑工坊」并精简顶栏**：拓扑卡片与详情抽屉紧凑展示 `P0`–`P3` 优先级与 Due date 倒计时徽章；静默保留已有 Linear `EGG-xx` 链接解析与卡片/抽屉直达徽章，移除顶部筛选栏常驻的 `Linear N` 胶囊以释放空间。
  - **零回归保障**：新增 `src/planning.test.ts` 覆盖解析、排序、进度汇总、严格 JSON 与面板 UI 交互，保持 `v0.5.5`–`v0.5.7` 跨配对主机、默认全部 Bot、运行中对话去重与底部状态栏 100% 零回归。

### v0.5.7 更新要点

- **完整支持跨配对主机（Paired Orca Server，如 MacBook 配对查看 Mac mini）**：
  - **修复客户端无本地 `~/.orca/bots` 时看板为空的根因**：解析 `orca bot list --json` 返回的 `server: { name, on }` 归属信息，并结合 `orca host list --json`、`orca environment list --json` 与 `orca worktree ps` 的 `hostScope.omittedHostSelectors` 自动发现已配对远端主机；对全部远端 Bot 的 `bot item list`、`bot work list`、`bot item show`、`bot chats`、`bot chats open` 与 `worktree ps` 自动透传 `--environment <selector>`，不再误查客户端本机运行时。
  - **容错与离线主机隔离**：为远端配对调用提升超时阈值并增加 30s 离线主机退避（手动刷新立即穿透），单台离线配对主机不会拖慢或阻塞在线主机与本机的状态栏/面板刷新；同主机隔离依赖解析，消除跨主机相同 Item 编号误连边；不同主机同名 Bot 自动消歧为 `<name> (<host>)`。
  - **极简自适应主机标识 UI**：仅本机单主机时保持界面零变动；客户端连接单台配对主机时在顶栏显示紧凑的 `🔗 <主机名>` 来源胶囊；多主机并存时自动出现主机切换下拉（`全部主机 / 本机 / 🔗 远端主机`）并在看板列表与详情抽屉标注远端来源。
  - **补齐回归测试**：新增 `src/paired-hosts.test.ts` 覆盖 MacBook（0 本地 Bot）配对 Mac mini、离线主机隔离、同名 Bot 消歧与面板 UI 切换。

### v0.5.6 更新要点

- **打通 Orca Items ↔ Linear (`EGG-xx`) ↔ 看板三端联动**：
  - **自动解析 Linear Issue 链接**：在 `src/dag.ts` 新增纯函数 `parseLinearIssueFromUrl` / `parseLinearIssueFromText` / `extractLinearIssue`，优先从 Orca Item 的 `links`（兼容 `ref` / `url` / `href` 及字符串数组，支持标准 `https://linear.app/<ws>/issue/<KEY>` 与带中文/英文 slug 后缀链接并自动规范化去重）提取 Linear Issue Key 与规范 URL，无链接时自动回退解析 `description`；`DagNode.linearIssue` 保持严格 JSON 零 `undefined` 键，并在 `DagStats` 输出活跃关联计数 `linearLinkedCount`。
  - **紧凑可点击的 `EGG-xx` 直达徽章**：
    - 在「🤖 拓扑工坊」DAG 节点卡片与独立工位卡片底部元信息区渲染紧凑靛蓝 `EGG-xx` 徽章（不撑大卡片、不触发卡片选中），悬停提示 `在 Linear 打开 EGG-xx`，点击调用 `orca.shell.openExternal` 安全直达 Linear Issue；
    - 在节点详情抽屉元信息区同步展示可点击的 `Linear: EGG-xx ↗` 徽章；
    - 在「📋 看板列表」待你拍板列表行同步紧凑展示 `EGG-xx` 直达徽章；
    - 顶部状态筛选区仅在存在已关联 Linear 项时自动出现轻量的 `Linear N` 筛选胶囊，点击可一键聚焦已关联 Linear 的活跃任务。

### v0.5.5 更新要点

- **彻底修复「运行中对话」翻倍误报与 `monitoring` / 子 Worker 过滤**：
  - 新增统一规范化 ID 提取（`extractCanonicalIds`），跨 `sessionId`、`terminalId`、`paneKey`、`address`、`orcaSessionId` 提取全部裸 UUID 与前缀剥离 ID；Host `agents.list` 与 CLI `worktree ps` 共享任意规范化 ID 即严格合并去重，并优先保留非泛化的真实对话标题（结合 `orca bot chats` 补齐），彻底消除 ×2 翻倍与 `未命名对话` 噪声。
  - 严格过滤 `workingMode === "monitoring"`（如等待子 Worker 汇报的协调者会话）与 `parentPaneKey != null`（子 Worker），并在跨源合并时保留该排除标记，避免 Host 侧缺失字段导致重新放行。
- **点开面板默认优先展示「全部 Bot（all）」**：
  - 首次打开右侧看板、请求 `dag.get` 未指定单 Bot、或点击底部状态栏（`bot-projects-board.openPanel` 推送 `panel.focusScope`）均默认展示「全部 Bot（all）」，与底部状态栏全局数字 1:1 对齐；顶部下拉框把「全部 Bot」置于首位，仍可随时手动切换到单个 Bot。
- **面板顶部直接展开「💬 运行中对话 (N)」列表（支持一键跳转与点击标题栏折叠）**：
  - 在「🤖 拓扑工坊」与「📋 看板列表」视图顶部，当存在运行中对话时自动直接展开紧凑列表，清晰展示所属 Bot 徽章、真实对话标题、Agent 类型与运行时长以及一键跳转按钮；点击标题栏即可折叠/展开，无运行中对话时默认收起不占版面。

### v0.5.4 更新要点

- **新增「运行中对话窗口（Active Chats）」独立统计与展示（与后台 Worker 严格去重，零双算）**：
  - **精准采集与防双算**：联合 Orca Host API（`workspace.list({ includeStatus: true })`、`agents.list({ workspaceId })`）与 `orca worktree ps` / `orca bot chats` / `orca bot work list`，识别正在执行的 Bot 对话标签页（如 `main`、`rsi`、`rsi2`、`bot看板`、`Qwen4 部署`、定时自动化会话等），并通过 `task` / `taskTitle` / Worker 派发前导语及 `orca bot work list` 交叉比对严格排除后台 Worker（且绝不误排协调者对话 `source.title`）。
  - **底部状态栏清晰分列展示**：
    - 同时运行：`运行 2W + 1对话`（后接卡点如 `· 2阻塞 · 6等待`）；
    - 仅 Worker 运行：`运行 2W`；
    - 仅对话运行（0W）：`运行 1对话`（保持活跃高亮 `success` 或按卡点升级 `warning`/`danger`，不再误报「全部空闲」）；
    - 悬停 Tooltip 在 256 字符上限内独立呈现 `💬 对话(N): bot/标题` 与 `▶ 运行(MW): ...`。
  - **双视图看板同步上线与一键直达**：
    - 「🤖 拓扑工坊」顶部总览条新增脉冲高亮的 **「💬 运行中对话 Z」** 胶囊（支持跨 Bot 全局数提示），点击展开实时对话列表，点击单条对话直接切换至对应 Bot 工作区并聚焦该对话标签页；
    - 「📋 看板列表」顶部总览栏、当前 Bot 卡片及全部 Bot 卡片同步展示全局与各 Bot 的 **「💬 对话运行中 Z」** 徽章与可点击跳转列表；
    - `dag.get` 与 `board.get` 协议扩展 `chatStats` 字段并全量保持严格 JSON 归一化。

### v0.5.3 更新要点

- **全面修复与增强「需要你 / 待你拍板」交互闭环（覆盖拓扑工坊 & 看板列表双视图）**：
  - **详情抽屉结构化拍板与一键跳转**：完整解析 Orca Item 的 `chatId`、`question.gist` 与 `question.decisions[].replies[]`，在详情抽屉中渲染可点击预选的决策方案按钮（含推荐标记），支持「📋 复制所选并前往对话拍板」与「💬 直接打开对话窗口」（新增 `dag.openItem` RPC，自动切换至所属 Bot 工作区并聚焦对应对话标签页）。
  - **跨 Bot 待拍板直达提醒与空态反馈**：当其他 Bot 存在 `needs_you` 任务而当前 Bot 为 0 时，顶部展示可点击的跨 Bot 提醒条，点击「🟡 待你拍板」筛选胶囊不再停留在纯变暗画布，而是直接给出清晰空态提示与跨 Bot 一键直达按钮。
  - **「📋 看板列表」全入口可点击**：顶部汇总栏、当前 Bot 卡片及全部 Bot 卡片均新增可点击的 `🟡 需要你` 徽章按钮（为 0 时同样可点击并显示清晰空态提示），支持展开内联拍板详情、跳转 Bot 对话或直达拓扑工坊节点。
  - **消除 15s 后台轮询吞点击问题**：后台无变化刷新不再重绘整个 `root.innerHTML`（仅原位更新同步时间），并修复并发强制刷新竞态与页脚版本号显示。

### v0.5.2 更新要点

- **新增 Orca 桌面端底部状态栏（Status Bar）**：即使右侧看板未展开，也通过后台轻量轮询（默认 15s，可在设置中调整或开关）实时展示全局运行中 Worker 数、可并发 Ready 数与分级卡点告警：
  - **🔴 `danger`**：存在「待你拍板（Needs You）」高优卡点（如 `运行 3W · 卡点 1 待拍板`）；
  - **🟡 `warning`**：存在失联 Worker（自动剔除已结项与 >7 天归档噪声）、依赖阻塞或外部等待（如 `运行 4W · 3等待`、`运行 3W · 2阻塞 · 1失联W`）；
  - **🟢 `success`**：无卡点且有任务在跑（如 `运行 3W · 2可并发`）；
  - **⚪ `neutral`**：全部空闲或仅有待启动 Ready 任务。
- **悬停多行卡点明细与点击直达面板**：鼠标悬停状态栏展示按 Bot 统计的运行/总 Worker、按优先级排列的具体卡点编号与摘要（严格控制在 Orca 256 字符上限内）；点击状态栏一键打开右侧「🤖 机器人任务拓扑工坊」面板。

### v0.5.1 更新要点

- **修复 `board.get answered with a non-JSON value` 报错**：消除 `sanitizeBotConfig` 对可选字段写入 `undefined` 键的问题，新增递归严格 JSON 归一化 `toStrictJsonValue` 覆盖所有面板 RPC 响应与广播，并增强 `orca` CLI 输出的 ANSI/告警噪声容错与 `board.get`/`dag.get` 顶层防御性降级。
- **补齐「运行中 / 总 Worker」全局与按 Bot 统计展示**：复用 `orca bot work list`（带 10s 轻量缓存与单 Bot 故障隔离），在「🤖 拓扑工坊」与「📋 看板列表」顶部总览条、副标题与 Bot 卡片中清晰区分展示运行中 Worker、已结束 Worker 与总 Worker 数（避免与 Item 数量混淆）。

### 0. 机器人任务拓扑工坊（Bot DAG Command Deck，默认主视图）

- **双视图一键切换**：顶部工具栏提供 `🤖 拓扑工坊`（默认）与 `📋 看板列表` 一键切换，完整保留原有看板能力。
- **动态 SVG 动画赛博小机器人**：纯内联 SVG + CSS 动画，玻璃拟态霓虹质感，自动适配 Orca 深/浅色主题：
  - **🟢 运行中（Working）**：天线脉冲辐射、眼睛眨动、敲代码微动效 + 卡片霓虹扫光；
  - **⚡ 可立刻并发（Ready）**：跃跃欲试微跳动 + 绿色呼吸脉冲 `READY 可并发` 徽章；
  - **⏳ 等待上游（Blocked）**：戴护目镜扫描 + 迷你信号灯闪烁 + 虚线电流脉冲连线；
  - **🟡 待你拍板（Needs You）**：挥舞高亮提示旗 + 脉动提醒信标；
  - **✅ 已结项（Done）**：戴小皇冠 + 胜利手势，默认收纳折叠以保持画布清爽，支持一键展开完整依赖链。
- **真实依赖拓扑自动解析与防环布局**：
  - 实时通过 Orca CLI 读取 `bot list`、`bot item list --all`、`bot item show`（按 `lastEventId` 缓存零冗余）与 `bot work list`。
  - 自动解析标题、描述、Done means、等待说明与评论中的中英文依赖写法：`depends_on: #N / item:N / N / [N, M]`、`blocked by #N`、`依赖 Item N / #N / item:N`、`排在 Item N / #N`、`阻塞于 Item N`、`前置 Item N`、`待 Item N ... 后`、`item:N`；自动去重、排除自环并通过三色 DFS 安全断环防止死循环。
  - 按最长路径拓扑分层（`L0 源头执行 → L1 一级接力 → L2 二级接力`），绘制平滑 SVG 三次贝塞尔曲线与流动能量粒子；支持水平流/垂直流切换与窄侧栏自适应。
  - 顶部状态统计胶囊（`全部活跃` / `运行中` / `可立刻并发` / `等待上游` / `待你拍板` / `已结项折叠开关`）一键筛选高亮；点击任意节点展开底部详情抽屉，查看实时 Worker、可跳转上下游阻塞项、Done means 与最新备注。

### 1. 会话与工作区一键接管（Orca 内部 + 外部 agy / claude / codex）

- **Orca 内部接管**：
  - 在 `全部 Bot` 视图中，针对未归属工作区或其他 Bot 名下的 git worktree，支持一键 **接管到当前 Bot**（底层执行 `orca worktree set --worktree <id> --parent-worktree <botHomeId> --json`）。
  - 在 `会话分析` 详情面板中，对 Orca 托管会话支持：
    - **跳转会话/工作区**（优先 `terminal.focus`，回退 `workspace.open`）
    - **接管到当前 Bot**（将其所属 worktree 挂载到当前 Bot 并刷新看板）
    - **发送接管提示**（通过 `orca orchestration send --to <address> --subject "接管会话" --body ...` 向目标会话发送交接提示）
- **外部 `agy` / `claude` / `codex` 会话发现与一键 Resume 接管**：
  - 快速、有界、非阻塞扫描本机外部会话（默认每个 provider 仅扫描最近 60 条，仅读取文件头/尾小块，不读取多 MB 完整日志，目录缺失时安全跳过）：
    - **Antigravity (`agy`)**：扫描 `~/.gemini/antigravity-cli/brain/` 与 `conversations/`，提取 UUID、mtime、Prompt 与工作目录；接管命令 `agy --resume <id>`。
    - **Claude Code (`claude`)**：扫描 `~/.claude/projects/*/*.jsonl`（有界头尾分块读取），提取 `sessionId`、`cwd`、`gitBranch`、`customTitle` / `summary` 与首个用户 Prompt；接管命令 `claude --resume <id>`。
    - **Codex (`codex`)**：扫描 `~/.codex/sessions/**/rollout-*.jsonl`（有界头部读取），提取 UUID、`cwd` 与首个用户 Prompt；接管命令 `codex resume <id>`。
  - **自动去重与工作区匹配**：若外部会话 ID 已存在于活跃的 Orca 会话中，则自动关联而不重复显示；其余外部会话按 `cwd` 自动最长前缀匹配到已有 Orca worktree / Repo / Bot。
  - **一键接管到 Orca**：点击 **在 Orca 中接管 (Resume)** 后，自动选择最佳目标 worktree（显式指定 → `cwd` 匹配 → 当前/目标 Bot 主目录），通过 `orca terminal create --worktree <selector> --title "<agent>:<shortId>" --command "<resumeCmd>" --focus --keep-open --json` 在 Orca 内启动接管终端（当 `cwd` 与 worktree 目录不同且存在时自动安全拼接 `cd '<cwd>' && <resumeCmd>`）。

### 2. 会话自动分类、手动持久化分类与分组视图

- **内置 7 个分类**（支持在设置或详情面板新增自定义分类）：
  - `dev`（开发实现）
  - `debug`（排查修复）
  - `review`（评审审查）
  - `research`（调研分析）
  - `ops`（运维监控）
  - `inbox`（待接管）
  - `archive`（已归档）
- **自动分类（`categorySource: 'auto'`）**：无手动覆盖时，根据 `source`、标题/Prompt、`toolName`、`repo` 与分支关键词自动归类（如报错/修复 → `debug`、PR/评审/审计 → `review`、GPU/监控/运维 → `ops`、调研/分析/实验 → `research`、未归类外部会话 → `inbox`、其余 Orca 会话 → `dev`）。
- **手动分类与持久化（`categorySource: 'manual'`）**：
  - 在会话详情面板一键点击任意分类按钮即可重新归类，或点击 **恢复自动分类** 清除覆盖；还支持自定义新分类名、标签（`tags`）和备注（`note`）。
  - 元数据原子写入 `~/.orca/plugin-data/bot-projects-board/session-meta.json`，外部会话接管进入 Orca 后按 canonical session ID 自动继承原有分类与备注。
- **多维度筛选与分组（`会话分析` Tab）**：
  - **来源筛选**：`全部` / `Orca 托管` / `外部待接管`
  - **Agent 筛选**：`全部` / `agy` / `claude` / `codex` / `其他`
  - **分类筛选**：`全部分类` + 各分类实时计数
  - **分组视图**：`按分类`（默认）/ `按项目` / `按 Agent` / `按来源` / `不分组`

### 3. 结构化 JSON 分析导出

点击 **导出分析 JSON**（或单条会话的 **导出此会话 JSON**）通过 `files.saveAs` 导出标准 JSON，兼容 Orca 托管与外部会话，每条记录包含：

```json
{
  "source": "external",
  "category": "inbox",
  "categorySource": "auto",
  "tags": ["gpu"],
  "note": "Started outside Orca",
  "assignedBot": null,
  "sessionId": "extc5555-6666-7777-8888-999900001111",
  "orcaSessionId": null,
  "externalSessionId": "extc5555-6666-7777-8888-999900001111",
  "bot": "rsi-kaggle",
  "botName": "rsi-kaggle",
  "repo": "kaggle-auto",
  "matchedRepo": "kaggle-auto",
  "matchedWorktreeId": "repo::/tmp/kaggle-auto",
  "worktree": "kaggle-auto",
  "worktreeId": "repo::/tmp/kaggle-auto",
  "cwd": "/tmp/kaggle-auto",
  "agentType": "claude",
  "agentBucket": "claude",
  "takeoverCommand": "claude --resume extc5555-6666-7777-8888-999900001111",
  "state": "idle",
  "title": "External CLI backlog task",
  "updatedAt": 1700000480000,
  "prompt": "Continue investigating pipeline bottleneck"
}
```

### 4. 自动跟随 Bot、极简活跃聚焦布局（Active-First）、稳定防抖动 & 自定义看板

- **自动跟随当前 Bot（`当前 Bot` Tab — 极简聚焦版）**：
  - 顶部单行摘要条直观展示 **`活跃工作区数 · 真实项目数 (unique repos) · 空闲工作区数`**，并提供一键跳转至 `会话分析` 的入口，去除冗余统计卡片。
  - 首屏仅展示 **活跃工作区**（单行紧凑显示仓库/名称、状态与 Agent 标签，不在项目下堆叠冗长会话树）；全部空闲/已完成的历史 worktree 自动收入默认折叠的 **`空闲 / 历史工作区 (N)`**；自定义 `board.json` 模块亦默认折叠收纳。
  - Bot 与工作区采用确定性排序（`repo → name → id` / Bot 名称），并在 Worker 侧做结构指纹去重广播，避免轮询刷新或瞬态时间戳跳动导致列表抖动。
- **插件设置项**：
  - `showUnassigned`：是否在 `全部 Bot` 显示未归属工作区
  - `discoverExternalSessions`：是否开启外部 `agy / claude / codex` 会话扫描（默认开启）
  - `maxExternalSessions`：每个 provider 最多扫描的最近会话数（默认 `60`）
  - `externalSessionDirs`：可选 JSON 覆盖扫描目录（`{"agy":"...","claude":"...","codex":"..."}`）
  - `customCategoriesJson`：可选 JSON 数组添加自定义分类（`[{"id":"kaggle","label":"Kaggle 实验","tone":"accent"}]`）
  - `environment` / `orcaCliPath` / `botConfigsJson`：远端配对环境、CLI 路径及按 Bot 自定义看板配置（本地 Bot 亦支持 `<bot-home>/board.json`）。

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
