# Changelog

## Unreleased

- Require explicit `.fbcc/config.json` opt-in for system-prompt injection;
  uninitialized workspaces receive an empty prompt and show an inline **Enable in this workspace** notice
  in the records panel.
- Add `workspace-enable` and `workspace-disable` route actions, guard `workspace-config-set` and `workspace-disable`
  to locally enabled workspaces (refusing uninitialized or inherited workspaces), and return `enabled`,
  `inherited`, `rootDir`, `localRootDir`, `contextPath`, and `effective` metadata on config and list responses.
- Update the workspace context menu to four states (Off, Inherited, Local, Error keeping **Manage records**
  and the host error message), sync cached sibling/child workspaces after enable/disable/update,
  and surface actionable host errors on menu mutations and handoff verification failures.
- Fetch `session-config-get` in `SessionRecords` whenever a session's `cwd` differs from its workspace root
  so `data-current="true"` pins citations against the effective `contextPath`.
- Follow the shared package `.git`/`.jj` boundary, `$HOME` ceiling, and `childRepos` opt-in rules,
  and expand `{{dir}}` in custom `opening` templates to the absolute `contextPath` for subfolder handoffs.
- Read workspace settings from `.fbcc/config.json`.
  Move an existing `.dsh/context-continuation.json` there; the old path is no longer read.
- Resetting a workspace to the global defaults keeps the file as `{}`.
- Let `context_records` work in another project through `workspace`, any path in it, and report the workspace used.
- Use the nearest `.fbcc/` at or above the session folder in the tool, system prompt, record pages and workspace menu.
  Writing above the session folder asks for approval when the sandbox requires it.
- Report a `.fbcc/` folder without `config.json` and how to restore it, instead of showing no records.
- Report an invalid `config.json` with the reason, instead of ignoring it, and never overwrite it.
- Refuse a folder change or reset in the workspace menu while the old folders still hold records,
  as `fbcc init` does, instead of hiding them.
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
