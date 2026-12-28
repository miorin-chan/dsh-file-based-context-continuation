# 文件化上下文接续（`dsh-file-based-context-continuation`）

## 问题与目标

长对话在多轮排查、设计与实现后会积累大量过程噪音，直接继续对话会拖慢响应并稀释注意力；
而仅靠用户在技能或提示词里反复叮嘱模型「把记录写进 `tasks/` 并在结尾列出链接」，既耗费口舌，
又缺少开箱即用的记录工具与跨会话交接入口。

本插件把这套工作方式收拢为一处独立、开箱即用的工具能力：

1. **宿主提示词引导与生命周期工具**：在根会话注入精炼、可自定义的系统提示词，
   指导模型把有效工作记录写入用户指定的目录（默认 `tasks`）并在回复结尾引用；
   同时向根会话暴露 `context_records` 工具（`list` / `create` / `establish` / `archive` / `restore` / `audit`），
   直接复用共享包的记录生命周期能力并跟随实时 `contextDir` 与会话工作目录。
2. **尾簇链接匹配、宿主目录核验、一键接续与 `/context-continue` 命令**：
   客户端默认仅从回复末尾连续的引用块提取 Markdown 文件或目录链接（跳过正文过程里的历史顺带提及，
   仅允许跨越引用块间的短冒号引导语，所有标题与无冒号短句均作为边界），按钮显隐纯前端零 RPC；
   点击接续时经同源 owner 路由调用 `wd.ensure` 与磁盘 `statSync` 核验（把漏写尾斜杠的目录链接自动升
   级为带 `/` 的 `folder` 芯片），具体文件插入原生 `file` 芯片、目录插入 `folder` 芯片；
   `/context-continue` 命令同样仅限本地执行宿主的根会话（含禁止可续聊子智能体），
   选择器仅加载活跃记录（避免全量扫盘与截断困惑），
   带参直输 `/context-continue <记录名或短名>` 仍可解析活跃记录或任意历史正式归档（始终排除 `deadbeef/` 废稿）。
3. **右侧栏「上下文记录」视图与工作区右键跳转**：
   在右侧栏注册「上下文记录」页签（含引导页卡片与默认未绑定的切换快捷键），不额外新增斜杠命令。
   页签仅在可见时按需加载当前本地根会话所属工作区（或独立 `cwd`）的全部记录，
   通过分段控件切换「进行中」与「已归档」（默认隐藏 `deadbeef/`，可勾选展开），
   自动把当前对话中引用的活跃记录标为「当前会话」并置顶，点击记录标题或旧路径引用提示可直接用右侧栏原生文件预览打开；
   活跃记录支持**接续**与**归档**（重型 `.deadbeef` 提供一步**正式归档**与**归入废稿**，
   非空 `scratch/` 在卡片内展开确认后再清理）；已归档记录以**恢复并接续**为主操作，
   辅以**恢复**与正式归档专属的**只读接续**。
   左侧栏工作区右键菜单「上下文接续」顶部提供**管理记录**跳转入口。

选用 *context continuation* 而非 *context switching* 的完整理由见
[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#命名定案为何采用-context-continuation)。

## 典型体验与默认行为

- **零配置直接可用**：默认目录为 `tasks`，且「新建记录默认设为占位」默认关闭（直接建立正式记录，
  不强迫使用 `.deadbeef`）；按需开启该开关后，默认写入 `.deadbeef` 并切换到包含 `list` → 保留占位 → `establish` /
  `archive` 状态机的提示词（自定义非空模板也支持 `{{lifecycle}}`，未包含时自动追加）。
  默认开头提示随界面语言自动提供自然文案。
- **不干扰琐碎对话、子智能体与远程宿主**：提示词、`context_records` 工具、
  回复接续按钮与 `/context-continue` 均严格限定为本地执行宿主的根会话（所有 `subagent` 均排除），
  且提示词明确跳过一次性简单问答；没有命中目录内文件链接的回复不显示接续按钮。
- **安全与可逆交接**：`context_records` 写入操作（`create` / `establish` / `archive` / `restore` 且
  非 `dryRun`）按 `sandboxPolicy` 校验所有受影响目录（含外部绝对 `contextDir` 及对应归档目录），
  在 `read-only` 或越界 `workspace-write` 时通过 `approval` 请求单次授权；接续动作默认仅新建并打开草稿、
  不自动发送，按住 `⌥`/`Alt` 点击回复按钮或右侧栏接续按钮可同时归档当前会话。
- **类型化配置、工作区路径管理与暂停**：详情页设置面板仅编辑全局默认（新建记录默认设为占位、
  系统提示词与新对话开头，其中提示词与新对话开头以 `{ mode: 'builtin' | 'disabled' | 'custom', template? }`
持久化），不再提供全局路径管理，所有全局字段随 live volatile `Config` 即时生效。
侧栏工作区右键菜单「上下文接续」直接读写该工作区的 `.dsh/context-continuation.json`（只传 `workspaceId`，
由宿主通过 `workspaceRegistry` 解析目录并触发 `system-prompt/change`），
提供**管理记录**（切到该工作区会话并打开右侧栏「上下文记录」视图）、
**设置路径…**（挂载于 `shell.overlay` 的原生 `Modal`，编辑相对 `contextDir` 与 `archiveRootDir`，
拒绝绝对路径、`..` 与活跃/归档目录重叠，留空回退默认 `tasks` / `archive`）、
切换「新建记录默认设为占位」「要求存在记录模板」及「使用全局默认」（清空时删除文件）；
窗口聚焦时对已缓存工作区做节流刷新，独立 `cwd` 会话按 `session-config-get` 读取目录覆盖，
避免外部改动配置文件后接续按钮失步。
规则边界与优先级见[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#核心不变量)。

## 边界

- 链接匹配只做机械的 Markdown 解析与目录前缀边界校验，不猜测未加链接的纯文本路径。
- `context_records` 与 `/context-continue` 仅操作本地执行宿主的会话，并拒绝越界路径、符号链接逃逸与非 owner 请求。
- 不改动 DSH 本体或私有实现，启停时完整释放提示词段、工具注册、owner 路由、斜杠命令与界面入口。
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
- `context_records` 在默认 `tasks` 或工作区 `.dsh/context-continuation.json` 配置的相对 `contextDir`（含嵌套
  `docs/context`）与 `archiveRootDir` 下均能完成 `list`、`create`、`establish`、`archive`、`restore` 与 `audit`，
  并在 `read-only` 下触发审批门控、拒绝非本地执行宿主。
- `/context-continue` 在八种语言中均可被搜索命中，
  支持 `popupSelect` 列表选择与 `/context-continue <记录名或短名>` 带参直输，拒绝未知记录与附件且不误发普通聊天消息。
- 右侧栏「上下文记录」视图与工作区右键菜单**管理记录**可在本地根会话下浏览活跃与归档记录（按需显示 `deadbeef/`），
  将当前对话引用过的记录置顶，点击标题或旧路径引用打开原生文件预览，并完成接续、
  归档（含重型 `.deadbeef` 一步晋升/丢弃与非空 `scratch/` 内联确认）、恢复并接续、恢复及只读接续。
- 回复未链接指定目录内的文件或子目录（含仅链接 `contextDir` 根目录）时，
  回复动作栏不渲染接续按钮；命中合法链接时渲染按钮，
  点击在同工作区新建会话并按目标类型预填去重 `file` / `folder` 芯片与开头文字（`⌥`/`Alt` 点击尝试归档原会话）。
- 在工作区右键菜单修改相对 `contextDir` / `archiveRootDir` 或在详情页修改全局默认设置后无需重启即可生效；
  停用插件后所有注册项全部撤回。
