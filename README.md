# File-based context continuation

Prompts the model to maintain durable working records in a designated folder (default `tasks`),
exposes a root-agent `context_records` lifecycle tool for any configured folder,
and provides a reply button and **Context records** in both sidebars to open a fresh session prefilled
with native `@file` / `@folder/` path references (never inlining file contents) and an opening prompt.

See [DESIGN.md](DESIGN.md) for product goals and acceptance criteria,
and [docs/README.md](docs/README.md) for the documentation index.
The host-agnostic core, filesystem record lifecycle, `fbcc` CLI, and stdio MCP server live
in [`@miorin/file-based-context-continuation`](../../packages/file-based-context-continuation/README.md).

## Features

- **Create a complete record in one call.** Pass Markdown as `body` to `context_records` with `action: "create"`.
  FBCC saves it verbatim in `tasks/YYYY-MM-DD-<slug>/README.md` and manages the title and stage in `.fbcc.json`.
  Omit `body` to use a template.
- **Records follow the project.** System prompt injection activates only in workspaces governed
  by a `.fbcc/config.json` (at the directory itself or in an ancestor covering it via `childRepos`,
  without crossing an uncovered `.git`/`.jj` boundary or going above `$HOME`).
  Uninitialized workspaces receive an empty prompt
  and show a one-click **Enable in this workspace** notice inside the records panel.
  The model can pass `workspace`, any path in another project, and every result names the workspace used.
- **Root-local boundary only**: Prompt injection, `context_records`, the reply button,
  and the right-sidebar **Context records** view are all restricted strictly to root sessions
  on the local execution host (all subagents and remote hosts excluded).
- **Trailing-cluster link matching & click-time Host verification**:
  Scans the final contiguous citation cluster (ignoring incidental earlier mentions,
  while bridging only single-line colon lead-ins ending in `:` or `：`) while keeping button visibility zero-RPC;
  clicking verifies targets via the owner route (`wd.ensure` + `statSync`),
  upgrading directory links missing a trailing `/` to `folder` chips.
- **Typed live configuration**: `prompt` and `opening` persist
  as `{ mode: 'builtin' | 'disabled' | 'custom', template? }` unions
in Schemastery volatile `Config` (no string-equality guessing against built-in defaults).
- **One-click reply continuation**: Click the **Continue from context** button on a reply to create a new session
  in the same workspace, insert deduplicated `@file` / `@folder/` references in first-seen order,
  append the opening prompt, and focus the composer without sending.
- Open **Context records** in the left sidebar or right-click a workspace
  and choose **Context continuation → Manage records**.
  Browsing, search, reading, archiving, and restoring never create a session.
  The list loads active records first with exact tab counts from the host and fetches archived records on demand.
  Clicking a row opens a shared summary modal (status and date tags, a bounded `README.md` lead
  or first-section excerpt, clickable companion files, and quick actions).
  Clicking the trailing `↗` button on a row (or a file chip in the modal) opens the full document:
  the master-detail Markdown reading pane on wide/narrow workbench views (with companion tabs up to 256 KiB UTF-8,
  raw HTML omitted, continue, copy `@` reference, archive/restore, and close controls).
  **Continue** creates a draft in the selected workspace without inheriting another session's agent preset
  or archiving that session, even with `⌥` / `Alt` held.
- Open **Context records** from the right-sidebar guide or press **Mod+Shift+E** (`⌘⇧E`
  on macOS, `Ctrl+Shift+E` elsewhere; rebindable in **Settings → Shortcuts**,
  unbound on Linux Web) to manage the session's current directory.
  The sidebar pins cited records, opens the same summary modal on row click,
  opens full documents and available stale references in the native file viewer via the `↗` button or modal links,
  and lets the row menu insert `@folder/` directly into the current draft without starting a new session.
- Rows share one borderless two-line layout with balanced titles, the short date and `↗` **Open README.md** button
  on the right, and always-visible compact icon actions aligned beneath the title start (followed
  by secondary metadata).
  Clean formal records archive in one click with an **Undo** toast.
  Every draft offers **Promote & archive** first. Choosing **Discard to deadbeef** asks for confirmation
  and warns how many items in `scratch/` will be permanently removed, if any.
  Archived records prioritize non-mutating **Read-only continue** and **Restore**,
  with **Restore & continue** and **Restore & promote** in the menu.
  Routine outcomes and errors use auto-dismissing native toasts; a compact external-reference warning bar appears only
  when old Markdown references remain.
- **Optional archive gesture**: Hold `⌥` / `Alt` while clicking the reply button or sidebar continue actions
  to archive the source session after switching.

## Configuration

The plugin detail page lets you hide the left-sidebar entry and **Manage records** on this device.
The session sidebar stays available.
You can also change these global defaults without restarting.

| Setting | Default | Notes |
| --- | --- | --- |
| Start new records as drafts | Off (`false`) | Keep exploratory notes of any length. For confirmed work, create a formal record with `placeholder: false` or promote an existing draft with `establish`. |
| Active record warning threshold | `40` | Each context folder counts active records, including drafts. Above this number both record views show a warning. `context_records` also warns on list, search, and successful creation or restoration. Set `0` to disable. |
| Injected system prompt | Built-in `tasks/` guidance | Supports `{{dir}}` and `{{lifecycle}}`. With drafts enabled, non-empty custom prompts without `{{lifecycle}}` receive the draft instructions at the end. Leave blank to pause prompt injection while keeping the reply action and Context records view. |
| New chat opening | Active UI language default | Prefilled after `@file` / `@folder/` chips and supports `{{dir}}`. Leave blank to prefill path references only; reset to track the interface language again. |

- **Workspace-level `.fbcc/config.json` menu**: Right-click a sidebar workspace and open **Context continuation**.
  The submenu adapts to four states:
  - **Not enabled**: **Enable in this workspace**, **Enable inside .fbcc/**, and **Manage records**.
  - **Inherited from `<parent>`**: **Manage records**, **Enable separate records here**,
    and **Enable separate records inside .fbcc/** (parent settings and disable are intentionally hidden
    so you cannot edit an ancestor by mistake).
  - **Enabled locally**: **Manage records**, **Use global default** (resets to `{}` so the workspace stays enabled),
    **Set paths…** (relative `contextDir` and `archiveRootDir` with non-overlap validation;
    blank resets to `tasks` / `archive`), **Start new records as drafts**, **Require record template**,
    and **Disable in this workspace**.
  - **Error**: keeps **Manage records** and displays the host's error message.

To keep everything out of the top level, set the paths to `.fbcc/tasks` and `.fbcc/archive`.
Enabling, disabling, or updating a workspace also refreshes cached sibling/child workspaces under the same root.
Details and precedence rules live in the shared package design doc.

## Limitations

- Reply link matching parses only Markdown links; unlinked plain-text paths and paths in code spans are ignored.
- Full record previews are limited to the registered local workspace
  or local root session directory (no agent resolution).
- The Host prompt section leaves `interpolate: false` and expands only `{{dir}}` and `{{lifecycle}}`,
  so custom `{{...}}` braces in user text stay literal and never fail prompt assembly.

## Development

Build the linked [FBCC library](../../packages/file-based-context-continuation/README.md) before building the plugin.
Both views use [Atelier](../../packages/dsh-atelier/README.md) for navigation and caching.

```sh
pnpm install --frozen-lockfile
npm run build && npm run check
npm pack --dry-run --json
```
