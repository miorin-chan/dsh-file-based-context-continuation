# 文件化上下文接续（`dsh-file-based-context-continuation`）

## 问题与目标

长对话在多轮排查、设计与实现后会积累大量过程噪音，直接继续对话会拖慢响应并稀释注意力；
而仅靠用户在技能或提示词里反复叮嘱模型「把记录写进 `tasks/` 并在结尾列出链接」，既耗费口舌，
又缺少开箱即用的记录工具与跨会话交接入口。

本插件把这套工作方式收拢为一处独立、开箱即用的工具能力：

1. **宿主提示词引导与生命周期工具**：在根会话注入精炼、可自定义的系统提示词，
   指导模型把有效工作记录写入用户指定的目录（默认 `tasks`）并在回复结尾引用；同时向根会话暴露 `context_records` 工
   具（`list` / `search` / `create` / `establish` / `archive` / `restore` / `audit`），直接复用共享包的记
   录生命周期与滑动窗口查询能力（owner 界面路由通过 `surface: 'ui'` 与 `allowWindow: false` 保持全量列表，
   模型工具默认窗口行为见[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#核心不变量)）
   并跟随实时 `contextDir` 与会话工作目录。
2. **尾簇链接匹配、宿主目录核验与一键接续**：
   客户端默认仅从回复末尾连续的引用块提取 Markdown 文件或目录链接（跳过正文过程里的历史顺带提及，
   仅允许跨越引用块间的短冒号引导语，所有标题与无冒号短句均作为边界），按钮显隐纯前端零 RPC；点击接续时经同源
   owner 路由调用 `wd.ensure` 与磁盘 `statSync` 核验（把漏写尾斜杠的目录链接自动升级为带 `/` 的 `folder` 芯片），
   具体文件插入原生 `file` 芯片、目录插入 `folder` 芯片。
3. **工作区与会话共用「上下文记录」**。
   用户从左侧栏或工作区右键菜单的「上下文接续 → 管理记录」进入全局页，也可以在本地根会话的右侧栏管理当前目录的记录。
   两端首屏仅加载进行中记录并借助顶层 `counts` 显示分页计数，切换至「已归档」时再按需加载归档与可选 `deadbeef/` 记录；
   长列表按 80 条渐进展开，支持搜索与键盘方向键导航。
   记录采用无边框两行轻量行布局（标题经 `BalancedText` 平衡字重，副行省去重复日期前缀，
   当前会话引用过的记录置顶并以品牌色细线与圆点安静标记，静置显示短日期、悬停/聚焦/触屏切为紧凑图标组）。
   活跃记录支持一键**接续**与**归档**（干净正式记录单击直归档；`.deadbeef` 或非空 `scratch/` 在按钮旁弹出原生菜单消歧，
   避免撑开行布局），更多菜单与右键菜单提供**插入当前会话草稿**（会话右栏）、**复制 `@` 引用**与**晋升为正式记录**；
   已归档记录以无副作用的**只读接续**为主快捷操作，辅以**恢复**，并在菜单中提供**恢复并接续**与**恢复并晋升**。
   常规操作结果与错误经 `shell.overlay` 的原生 `Toast` 自动消退（归档附「撤销」），
   仅在归档或恢复检出残留外部 Markdown 引用时于列表上方显示可收起的单行引用告警条（切分段/搜索时自动清除）。
   入口、导航、阅读位置与刷新规则见 [Atelier 设计](../../packages/dsh-atelier/DESIGN.md)。

选用 *context continuation* 而非 *context switching* 的完整理由见
[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#命名定案为何采用-context-continuation)。

## 典型体验与默认行为

- **零配置直接可用**：默认目录为 `tasks`，且「新建记录默认设为占位」默认关闭（直接建立正式记录，
  不强迫使用 `.deadbeef`）；按需开启该开关后，默认写入 `.deadbeef` 并切换到包含 `list` → 保留占位 → `establish` /
  `archive` 状态机的提示词（自定义非空模板也支持 `{{lifecycle}}`，未包含时自动追加）。
  默认开头提示随界面语言自动提供自然文案。
- **不干扰琐碎对话、子智能体与远程宿主**：提示词、`context_records` 工具、
  回复接续按钮与右侧栏「上下文记录」视图均严格限定为本地执行宿主的根会话（所有 `subagent` 均排除），
  且提示词明确跳过一次性简单问答；没有命中目录内文件链接的回复不显示接续按钮。
- **工作区管理**。没有会话时也可在选定工作区浏览、预览、归档与恢复。
  点击记录行在右侧主从阅读分栏中渲染 Markdown（宽屏并排、窄屏滑入覆盖并支持返回与 `Esc` 关闭），
  存在伴生文档时可在阅读头按芯片切换查看，并提供接续、复制 `@` 引用、归档/恢复与关闭控件；
  残留外部引用仅显示可复制的文件名与行号。
  接续使用所选工作区的配置创建草稿，不借用其他会话的智能体预设，也不归档其他会话。
- **会话管理**。右栏按会话当前目录读取（默认 `Mod+Shift+E` 打开或收起，可在设置 → 快捷键中改键，
  Linux 浏览器版默认不绑定），置顶当前对话引用的活跃记录，单击整行或可打开的旧路径引用进入原生预览。
  独立目录会话没有所属工作区时不显示全局跳转。
- **安全与可逆交接**：`context_records` 写入操作（`create` / `establish` / `archive` / `restore` 且
  非 `dryRun`）按 `sandboxPolicy` 校验所有受影响目录（含外部绝对 `contextDir` 及对应归档目录），
  在 `read-only` 或越界 `workspace-write` 时通过 `approval` 请求单次授权；接续动作默认仅新建并打开草稿、
  不自动发送，按住 `⌥`/`Alt` 点击回复按钮或右侧栏接续按钮可同时归档当前会话。
- **类型化配置、工作区路径管理与暂停**。
  详情页提供本机的左侧栏入口开关和全局默认设置（新建记录默认设为占位、
  系统提示词与新对话开头，其中提示词与新对话开头以 `{ mode: 'builtin' | 'disabled' | 'custom', template? }`
持久化），不再提供全局路径管理，所有全局字段随 live volatile `Config` 即时生效。
侧栏工作区右键菜单「上下文接续」直接读写该工作区的 `.dsh/context-continuation.json`（只传 `workspaceId`，
由宿主通过 `workspaceRegistry` 解析目录并触发 `system-prompt/change`），提供**管理记录**（定位到该工作区的全局标签）、
**设置路径…**（挂载于 `shell.overlay` 的原生 `Modal`，编辑相对 `contextDir` 与 `archiveRootDir`，
拒绝绝对路径、`..` 与活跃/归档目录重叠，留空回退默认 `tasks` / `archive`）、
切换「新建记录默认设为占位」「要求存在记录模板」及「使用全局默认」（清空时删除文件）；
窗口聚焦时对已缓存工作区做节流刷新，独立 `cwd` 会话按 `session-config-get` 读取目录覆盖，
避免外部改动配置文件后接续按钮失步。
规则边界与优先级见[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#核心不变量)。

## 边界

- 链接匹配只做机械的 Markdown 解析与目录前缀边界校验，不猜测未加链接的纯文本路径。
- 记录界面只向宿主指定 `workspaceId` 或 `sessionId` 之一。
  宿主按标识确定本地根目录和有效配置，拒绝非 owner 请求、越界路径与符号链接逃逸。
  两端仅在真实目录、记录目录与归档目录均一致时共享列表。
  工作区预览仅接受记录目录及可选的一至两段非点、非 `scratch/` 常规伴生文件路径，读取前 256 KiB UTF-8 文本，
  截断时明确提示；正文渲染禁用原始 HTML（`omitHtml`）。
- 不改动 DSH 本体或私有实现，启停时完整释放提示词段、工具注册、owner 路由与界面入口。
- 详情页仅展示一两句简介、一张结果图和原生设置面板，完整说明与限制放在 `README.md` / `README.zh.md`。
- 本插件作为 DSH 薄适配层，目录校验、提示词模板展开、八语默认开场白、Markdown 链接解析与记录生命周期均复
  用共享包 [`@miorin/file-based-context-continuation`](../../packages/file-based-context-continuation/DESIGN.md)：
  浏览器端仅调用零依赖的 `./core` 决定按钮显隐，宿主端提示词装配、
  `context_records` 工具与同源 owner 路由则委托 `./node` 的 `ContextContinuationService`、
  领域错误码（`ContextErrorCode` / `httpStatusForContextErrorCode`）与双模态渲染器 `formatContextResult`；
  CLI（`fbcc`）与 stdio MCP Server 归属该共享包。

## 验收标准

- 默认配置下启用插件，根会话系统提示词包含 `tasks/` 记录与结尾引用要求，根会话可见 `context_records` 工具；
  子智能体会话不包含该段提示词也不可见/不可调用该工具。
- `context_records` 在默认 `tasks` 或工作区 `.dsh/context-continuation.json` 配置的相对 `contextDir`（含
  嵌套 `docs/context`）与 `archiveRootDir` 下均能完成 `list`、`search`、`create`、`establish`、`archive`、
  `restore` 与 `audit`，并在 `read-only` 下触发审批门控、拒绝非本地执行宿主。
- 工作区没有会话时，右键**管理记录**可直接浏览、搜索、预览、归档与恢复，全程不创建会话。
  选择接续只在选定工作区创建草稿，即使按住 `⌥`/`Alt` 也不归档其他会话。
- 右栏置顶当前对话引用过的记录，单击记录行或可打开的旧路径引用进入原生预览，
  全局页在右侧主从分栏渲染 Markdown 与伴生文档。
  两端首屏按需加载活跃记录并显示准确分段计数，均可完成接续、归档（干净记录直归档并附带撤销的 Toast，
  `.deadbeef` 与非空 `scratch/` 经原生菜单消歧）、恢复、恢复并接续、只读接续、复制 `@` 引用及晋升，
  并仅在检出旧路径外部引用时显示可收起告警条。
- 回复未链接指定目录内的文件或子目录（含仅链接 `contextDir` 根目录）时，
  回复动作栏不渲染接续按钮；命中合法链接时渲染按钮，
  点击在同工作区新建会话并按目标类型预填去重 `file` / `folder` 芯片与开头文字（`⌥`/`Alt` 点击尝试归档原会话）。
- 在工作区右键菜单修改相对 `contextDir` / `archiveRootDir` 或在详情页修改全局默认设置后无需重启即可生效；
  停用插件后所有注册项全部撤回。
