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

- **Default `tasks/` workflow**: Works out of the box with zero customization,
  mirroring a dated `tasks/YYYY-MM-DD-<slug>/README.md` workflow while reusing workspace templates when present.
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
  Selecting a row opens a master-detail Markdown reading pane (side-by-side on wide views,
  slide-over with Back / `Esc` on narrow views) supporting companion document tabs (up to 256 KiB UTF-8,
  raw HTML omitted) along with continue, copy `@` reference, archive/restore, and close controls.
  **Continue** creates a draft in the selected workspace without inheriting another session's agent preset
  or archiving that session, even with `⌥` / `Alt` held.
- Open **Context records** from the right-sidebar guide or press **Mod+Shift+E** (`⌘⇧E`
  on macOS, `Ctrl+Shift+E` elsewhere; rebindable in **Settings → Shortcuts**,
  unbound on Linux Web) to manage the session's current directory.
  The sidebar pins cited records, opens rows and available stale references in the native file viewer,
  and lets the row menu insert `@folder/` directly into the current draft without starting a new session.
- Rows use borderless two-line styling with balanced titles and hover/focus icon actions (always visible on touch).
  Clean active records archive in one click with an **Undo** toast;
  `.deadbeef` placeholders and non-empty `scratch/` directories open an anchored menu
  to choose **Promote & archive** or **Discard to deadbeef** explicitly.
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
| Start new records as placeholders | Off (`false`) | Opt-in `.deadbeef` workflow. When enabled, `context_records` `create` writes `.deadbeef` by default and the built-in prompt switches to placeholder/promotion guidance. |
| Injected system prompt | Built-in `tasks/` guidance | Supports `{{dir}}` and `{{lifecycle}}`. While placeholder mode is on, non-empty custom templates without `{{lifecycle}}` or `.deadbeef` append the placeholder rules automatically. Leave blank to pause prompt injection while keeping the reply action and Context records view. |
| New chat opening | Active UI language default | Prefilled after `@file` / `@folder/` chips and supports `{{dir}}`. Leave blank to prefill path references only; reset to track the interface language again. |

- **Workspace-level `.dsh/context-continuation.json` menu**: Right-click a sidebar workspace
  and open **Context continuation** to jump to **Manage records**, open **Set paths…** (relative `contextDir`
  and `archiveRootDir` with non-overlap validation; blank resets to `tasks` / `archive`),
  toggle **Start new records as placeholders**, **Require record template**,
  or reset to **Use global default** (removing the file when empty).
  Details and precedence rules live in the shared package design doc.

## Limitations

- Reply link matching parses only Markdown links; unlinked plain-text paths and paths in code spans are ignored.
- Workspace records and previews are limited to the registered local workspace directory.
- The Host prompt section leaves `interpolate: false` and expands only `{{dir}}` and `{{lifecycle}}`,
  so custom `{{...}}` braces in user text stay literal and never fail prompt assembly.

## Development

Build [Atelier](../../packages/dsh-atelier/README.md) before building the plugin.
Both views use its navigation and cache.

```sh
pnpm install --frozen-lockfile
npm run build && npm run check
npm pack --dry-run --json
```
