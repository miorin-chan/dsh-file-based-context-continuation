# File-based context continuation

Prompts the model to maintain durable working records in a designated folder (default `tasks`),
exposes a root-agent `context_records` lifecycle tool for any configured folder,
and provides both a reply action button and a `/context-continue` slash command to open a fresh session prefilled
with native `@file` / `@folder/` path references (never inlining file contents) and an opening prompt.

See [DESIGN.md](DESIGN.md) for product goals and acceptance criteria,
and [docs/README.md](docs/README.md) for the documentation index.
The host-agnostic core, filesystem record lifecycle, `fbcc` CLI, and stdio MCP server live
in [`@miorin/file-based-context-continuation`](../../packages/file-based-context-continuation/README.md).

## Features

- **Default `tasks/` workflow**: Works out of the box with zero customization,
  mirroring a dated `tasks/YYYY-MM-DD-<slug>/README.md` workflow while reusing workspace templates when present.
- **Root-local boundary only**: Prompt injection, `context_records`, the reply button,
  and `/context-continue` are all restricted strictly to root sessions on the local execution host (all subagents
  and remote hosts excluded).
- **Trailing-cluster link matching & click-time Host verification**:
  Scans the final contiguous citation cluster (ignoring incidental earlier mentions,
  while bridging short colon lead-ins, short strong labels without sentence-ending punctuation,
  or `###` and deeper subsection headings inside an enclosing `##` citation section)
  while keeping button visibility zero-RPC; clicking verifies targets via the owner route (`wd.ensure` + `statSync`),
  upgrading directory links missing a trailing `/` to `folder` chips.
- **Typed live configuration**: `prompt` and `opening` persist
  as `{ mode: 'builtin' | 'disabled' | 'custom', template? }` unions
in Schemastery volatile `Config` (no string-equality guessing against built-in defaults).
- **One-click reply continuation & `/context-continue` command**: Click the **Continue from context** button
  on a reply or run `/context-continue` (picker or `/context-continue <record-or-slug>`)
  to create a new session in the same workspace, insert deduplicated `@file` / `@folder/` references
  in first-seen order (the `/context-continue` picker loads active records plus the 20
  most recent formal archived records, active first and excluding `deadbeef/` discards;
  direct `/context-continue <record-or-slug>` still resolves any historical formal archive
  and prefills a read-only opening prompt in built-in mode), append the opening prompt,
  and focus the composer without sending.
- **Optional archive gesture**: Hold `⌥` / `Alt` while clicking the reply button to archive the source session
  after switching.

## Configuration

Open the plugin detail page in DSH to edit the four live settings (changes apply without restarting):

| Setting | Default | Notes |
| --- | --- | --- |
| Context folder | `tasks` | Workspace-relative, nested, POSIX absolute, or Windows drive path. Rejects roots, `..` traversal, quotes, and control characters. |
| Start new records as placeholders | Off (`false`) | Opt-in `.deadbeef` workflow. When enabled, `context_records` `create` writes `.deadbeef` by default and the built-in prompt switches to placeholder/promotion guidance. |
| Injected system prompt | Built-in `tasks/` guidance | Supports `{{dir}}` and `{{lifecycle}}`. While placeholder mode is on, non-empty custom templates without `{{lifecycle}}` or `.deadbeef` append the placeholder rules automatically. Leave blank to pause prompt injection while keeping the reply action and command. |
| New chat opening | Active UI language default | Prefilled after `@file` / `@folder/` chips and supports `{{dir}}`. Leave blank to prefill path references only; reset to track the interface language again. |

- **Workspace-level `.dsh/context-continuation.json` menu**: Right-click a sidebar workspace
  and open **Context continuation** to toggle **Start new records as placeholders**,
  **Require record template**, or reset to **Use global default** (removing the file when empty).
  Details and precedence rules live in the shared package design doc.

## Limitations

- Reply link matching parses only Markdown links; unlinked plain-text paths and paths in code spans are ignored.
- `context_records` and `/context-continue` operate only on sessions running on the local execution host.
- The Host prompt section leaves `interpolate: false` and expands only `{{dir}}` and `{{lifecycle}}`,
  so custom `{{...}}` braces in user text stay literal and never fail prompt assembly.

## Development

```sh
pnpm install --frozen-lockfile
npm run build && npm run check
npm pack --dry-run --json
```
