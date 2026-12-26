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
  仅允许跨越引用块间的短冒号引导语、无句末标点的短粗体标签，或已带 `##` 父标题分区内的 `###` 及以下小标题）；
  点击时通过同源路由调用 `wd.ensure` 与磁盘 `statSync` 核验，自动把漏写尾斜杠的目录链接升级为带 `/` 的 `folder` 芯片。
- **类型化实时配置**：
  `prompt` 与 `opening` 以 `{ mode: 'builtin' | 'disabled' | 'custom', template? }` 可辨识联合持久化，
彻底告别用空串和内置文本比对猜状态。
- **一键接续按钮与 `/context-continue` 命令**：点击回复动作栏的**按上下文接续**按钮，
  或使用 `/context-continue`（选择器及 `/context-continue <记录名或短名>`），
  即可在同工作区创建新会话并插入去重后的 `@file` / `@folder/` 原子引用（选择器加载活跃记录与最近 20 条正式年份归档，
  活跃优先且始终排除 `deadbeef/` 废稿；带参直输仍可解析任意历史正式归档，并在内置模式下预填只读开场白）与开头提示，
  聚焦输入框且不自动发送。
- **顺手归档原会话**：按住 `⌥` / `Alt` 点击回复接续按钮会在切换到新会话后尝试归档原会话。

## 设置项

在插件详情页中即可修改以下四项实时设置（保存后无需重启立即生效）：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 上下文目录 | `tasks` | 支持工作区相对路径、嵌套路径、POSIX 绝对路径或 Windows 盘符路径；拒绝根目录、`..`、引号与控制字符。 |
| 新建记录默认设为占位 | 关闭（`false`） | 可选的 `.deadbeef` 占位习惯。开启后，`context_records` `create` 默认写入 `.deadbeef`，内置提示词同步切换为先占位、立项后晋升、放弃时分流归档的引导。 |
| 注入的系统提示词 | 内置 `tasks/` 指引 | 支持 `{{dir}}` 与 `{{lifecycle}}`；占位开关开启期间，未含这两者及 `.deadbeef` 的非空自定义模板会自动追加占位操作说明。留空可暂停提示词注入，保留按钮与命令。 |
| 新对话开头 | 当前界面语言内置默认文案 | 预填在 `@file` / `@folder/` 引用之后，支持 `{{dir}}`；显式留空则仅预填路径引用，恢复默认后继续跟随界面语言。 |

- **工作区级 `.dsh/context-continuation.json` 右键菜单**：在侧栏右键工作区打开**上下文接续**子菜单，
  可切换「新建记录默认设为占位」「要求存在记录模板」，或选择「使用全局默认」（全部清除时删除文件）。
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
