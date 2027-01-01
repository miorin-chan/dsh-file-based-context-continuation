# Changelog

## Unreleased

- Anchor sessions strictly to their start directory (`session.header.cwd` / `row.cwd`)
  and require `.fbcc/config.json` directly there: remove upward lookup, repo boundary checks, `childRepos`,
  `workspace` on the DSH `context_records` tool, and `inherited` / `localRootDir` / `contextPath` state
  and sibling cache sync.
- Hide `context_records` from scoped sessions whose start directory lacks `.fbcc/`,
  suppress the reply **Continue from context** button when a workspace/session snapshot has `enabled: false`,
  and return an empty list on UI `list` so unequipped panels keep their one-click enable notice.
- Add `workspace-enable` and `workspace-disable` route actions and simplify the workspace context menu
  to three states (Off, Enabled, Error keeping **Manage records** and the host error message).
- Read workspace settings from `.fbcc/config.json`; resetting a workspace keeps `{}`.
- Report a `.fbcc/` folder without `config.json` or an invalid `config.json` instead of falling back or overwriting it,
  and refuse folder changes or resets while the old folders hold records.
- Name failures as the other hosts do: `invalid-input` and `write-denied` replace `invalid-arguments`
  and `sandbox-denied`.

## 0.1.2 — 2026-12-30

- Create records from complete Markdown, confirm before discarding drafts and warn when too many records are active.

## 0.1.1 — 2026-12-29

- Add unified record summary modal and below-title row actions.
- Expose windowed list and search in context_records.
- Declare exact context_records output schema and honor omitted file counts.
- Bind right-sidebar context records toggle to Mod+Shift+E by default.
- Redesign context records management ui with master-detail reader and scoped loading.

## 0.1.0 — 2026-12-29

- Initial public release for the DSH 0.4.0 release line.
- Inject a customizable system prompt and expose a root-local `context_records` lifecycle tool (`list`,
  `create`, `establish`, `archive`, `restore`, `audit`) backed by `@miorin/file-based-context-continuation`,
  defaulting to `tasks/` with optional `.deadbeef` placeholder mode.
- Add the **Continue from context** reply action that matches trailing contiguous Markdown citation links,
  verifies targets on the host (upgrading directory links to `folder` chips),
  and opens a new session prefilled with deduplicated `@file` / `@folder/` references and an opening prompt;
  hold `⌥` / `Alt` to archive the source session after switching.
- Add **Context records** views in both the left sidebar (workspace-scoped management and `README.md` preview)
  and the right session sidebar (session-scoped view pinning cited records with native file preview),
  supporting search, active and archived filtering, optional `deadbeef/` display,
  archiving with placeholder promotion or discard and inline `scratch/` confirmation,
  and restore actions (**Restore & continue**, **Restore**, **Read-only continue**).
- Configure global defaults (left-sidebar visibility, placeholder mode,
  and typed `{ mode: 'builtin' | 'disabled' | 'custom', template? }` prompt and opening templates) in the detail page,
and per-workspace `.dsh/context-continuation.json` overrides via the workspace context menu.
