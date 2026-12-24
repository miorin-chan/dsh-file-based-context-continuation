# File-based context switching

Prompts the model to maintain durable working records in a designated folder (default `tasks`)
and cite those files at the end of its final response.
Whenever a finalized reply links files inside that folder, a **Branch from context files** button appears
in the reply action bar to open a fresh session prefilled with those `@file` references and an opening prompt.

See [DESIGN.md](DESIGN.md) for product goals and acceptance criteria,
and [docs/README.md](docs/README.md) for the documentation index.
The host-agnostic core, filesystem record lifecycle, `fbcs` CLI, and stdio MCP server live
in [`@miorin/file-based-context-switching`](../../packages/file-based-context-switching/README.md).

## Features

- **Default `tasks/` workflow**: Works out of the box with zero customization,
  mirroring a dated `tasks/YYYY-MM-DD-<slug>/README.md` record workflow while deferring
  to any workspace templates or helper scripts.
- **Root-only prompt injection**: Registers a single system-prompt section for root conversations
  and skips delegated subagents so child tasks spend zero tokens on record keeping.
- **Mechanical Markdown link matching**: Scans finalized replies for inline links,
  angle-bracket destinations, reference-style links, `file://` URIs, percent-encoded paths,
  and `#L` / `:line` suffixes while ignoring code fences, inline code spans, image embeds,
  trailing-slash directories, URLs, sibling prefixes (such as `tasks-old/` or `archive/tasks/`), and `..` escapes.
- **One-click session branching**: Creates a new session in the same workspace (inheriting the source preset
  when valid), inserts deduplicated `@file` references in first-seen order (quoting spaces
  and disambiguating duplicate basenames with their relative subpath), appends the opening prompt,
  switches to the new session, and focuses the composer without sending.
- **Optional archive gesture**: Hold `⌥` / `Alt` while clicking the button
  to archive the source session after switching.
  Works in read-only archived sessions as well (without the archive modifier).

## Configuration

Open the plugin detail page in DSH to edit the three live settings (changes apply without restarting):

| Setting | Default | Notes |
| --- | --- | --- |
| Context folder | `tasks` | Workspace-relative, POSIX absolute, or Windows drive path. Rejects roots, `..` traversal, quotes, and control characters. |
| Injected system prompt | Built-in `tasks/` guidance | Supports `{{dir}}` for the configured folder. Leave blank to pause prompt injection while keeping the reply button active. |
| New chat opening | Active UI language default | Prefilled after `@file` chips and supports `{{dir}}`. Leave blank to prefill file references only; reset to track the interface language again. |

## Limitations

- Only Markdown links are matched; unlinked plain-text paths and paths in code spans are ignored.
- The plugin does not create, read, or validate files on disk; it guides the model through the prompt
  and hands the cited paths to DSH's native `@file` reference draft mechanism.
- The Host prompt section leaves `interpolate: false` and expands only `{{dir}}`,
  so custom `{{...}}` braces in user text stay literal and never fail prompt assembly.

## Development

```sh
pnpm install --frozen-lockfile
npm run check
npm pack --dry-run --json
```
