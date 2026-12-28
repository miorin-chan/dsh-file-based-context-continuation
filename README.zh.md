# 文件化上下文接续

通过可自定义的宿主系统提示词引导模型把有效工作记录写入指定目录（默认 `tasks`），
向根会话暴露适配任意目录的 `context_records` 生命周期工具，并提供回复动作栏接续按钮与 `/context-continue` 斜杠命令，
一键新建会话并预填原生 `@file` / `@folder/` 路径芯片（不内联正文）与开头提示。

产品目标与验收标准见 [DESIGN.md](DESIGN.md)，文档索引见 [docs/README.md](docs/README.md)。
宿主无关核心逻辑、文件系统记录生命周期、`fbcc` CLI 与 stdio MCP Server 由共享包
[`@miorin/file-based-context-continuation`](../../packages/file-based-context-continuation/README.zh.md) 提供。

## 功能

- **默认承接 `tasks/` 工作流**：无需自定义即可开箱使用，贴合 `tasks/YYYY-MM-DD-<slug>/README.md` 的记录习惯，
  并自动复用工作区既有模板。
- **严格限定本地根会话**：提示词注入、`context_records` 工具、
  回复接续按钮与 `/context-continue` 命令均仅限本地执行宿主的根会话（排除全部子智能体与远程执行宿主）。
- **尾簇匹配与点击时宿主核验**：按钮显隐零 RPC 且默认只扫描回复末尾连续引用块（跳过正文过程里的无关历史链接，
  仅允许跨越引用块间的短冒号引导语，所有标题与无冒号短句均作为边界）；
  点击时通过同源路由调用 `wd.ensure` 与磁盘 `statSync` 核验，自动把漏写尾斜杠的目录链接升级为带 `/` 的 `folder` 芯片。
- **类型化实时配置**：
  `prompt` 与 `opening` 以 `{ mode: 'builtin' | 'disabled' | 'custom', template? }` 可辨识联合持久化，
彻底告别用空串和内置文本比对猜状态。
- **一键接续按钮与 `/context-continue` 命令**：点击回复动作栏的**按上下文接续**按钮，
  或使用 `/context-continue`（选择器及 `/context-continue <记录名或短名>`），
  即可在同工作区创建新会话并插入去重后的 `@file` / `@folder/` 原子引用（选择器仅列活跃记录；
  带参直输也支持解析任意正式年份归档记录，始终排除 `deadbeef/` 废稿）与开头提示，聚焦输入框且不自动发送。
- **右侧栏「上下文记录」视图**：从右侧栏引导页、默认未绑定的快捷键，或侧栏工作区右键**上下文接续 → 管理记录**打开。
  可浏览进行中与已归档记录（按需勾选显示 `deadbeef/`），
  自动置顶当前会话引用过的记录，点击标题或旧路径引用直接调用原生文件预览，
  一键执行**接续**与**归档**（重型 `.deadbeef` 支持一步**正式归档**或**归入废稿**，
  非空 `scratch/` 在行内展开确认），并在已归档视图中提供**恢复并接续**（主操作）、**恢复**与**只读接续**。
- **顺手归档原会话**：按住 `⌥` / `Alt` 点击回复接续按钮或右侧栏接续动作会在切换到新会话后尝试归档原会话。

## 设置项

在插件详情页中即可修改以下三项全局实时设置（保存后无需重启立即生效）：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 新建记录默认设为占位 | 关闭（`false`） | 可选的 `.deadbeef` 占位习惯。开启后，`context_records` `create` 默认写入 `.deadbeef`，内置提示词同步切换为先占位、立项后晋升、放弃时分流归档的引导。 |
| 注入的系统提示词 | 内置 `tasks/` 指引 | 支持 `{{dir}}` 与 `{{lifecycle}}`；占位开关开启期间，未含这两者及 `.deadbeef` 的非空自定义模板会自动追加占位操作说明。留空可暂停提示词注入，保留按钮与命令。 |
| 新对话开头 | 当前界面语言内置默认文案 | 预填在 `@file` / `@folder/` 引用之后，支持 `{{dir}}`；显式留空则仅预填路径引用，恢复默认后继续跟随界面语言。 |

- **工作区级 `.dsh/context-continuation.json` 右键菜单**：在侧栏右键工作区打开**上下文接续**子菜单，
  可点击**管理记录**直达右侧栏视图，或打开**设置路径…**配置工作区相对 `contextDir` 与 `archiveRootDir`（拒绝绝对路径、
  `..` 与重叠路径，留空回退 `tasks` / `archive`），也可切换「新建记录默认设为占位」「要求存在记录模板」，
  或选择「使用全局默认」（全部清除时删除文件）。
  字段边界与优先级见[共享包 `DESIGN.md`](../../packages/file-based-context-continuation/DESIGN.md#核心不变量)。

## 限制

- 回复按钮仅匹配 Markdown 链接，不猜测纯文本或代码片段里的路径。
- `context_records` 与 `/context-continue` 仅适用于本地执行宿主上的会话。
- 提示词段使用 `interpolate: false` 并仅自行展开 `{{dir}}` 与 `{{lifecycle}}`，
  因此自定义文本里的其他 `{{...}}` 花括号会原样保留，不会触发组装报错。

## 开发与检查

```sh
pnpm install --frozen-lockfile
npm run build && npm run check
npm pack --dry-run --json
```
