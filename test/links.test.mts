import assert from 'node:assert/strict'
import test from 'node:test'
import {
  extractAssistantMarkdown,
  extractContextFiles,
  formatFileMentionPath,
  parseMarkdownFileDestination,
  scanMarkdownLinkDestinations,
} from '../lib/links.js'

test('extractAssistantMarkdown joins non-empty text blocks', () => {
  assert.equal(
    extractAssistantMarkdown([
      { kind: 'reasoning', text: 'internal' },
      { kind: 'text', text: 'First paragraph.' },
      { kind: 'text', text: '' },
      { kind: 'text', text: 'Second paragraph.' },
    ]),
    'First paragraph.\n\nSecond paragraph.',
  )
})

test('scanMarkdownLinkDestinations handles inline, angle, reference links and skips code/images', () => {
  const md = [
    'See [readme](tasks/a/README.md "title"), [spaced](<tasks/my task/notes.md>),',
    'and [ref link][plan], plus [collapsed][] and [shortcut].',
    'Skip `inline [code](tasks/ignored-inline.md)` and ![img](tasks/ignored.png).',
    'Nested [![thumb](tasks/thumb.png)](tasks/wrapped.md).',
    '```md',
    '[fenced](tasks/ignored-fence.md)',
    '```',
    '~~~',
    '[tilde](tasks/ignored-tilde.md)',
    '~~~',
    '',
    '[plan]: <tasks/a/plan.md>',
    '[collapsed]: tasks/a/collapsed.md',
    '[shortcut]: tasks/a/shortcut.md',
  ].join('\n')

  assert.deepEqual(scanMarkdownLinkDestinations(md), [
    'tasks/a/README.md',
    'tasks/my task/notes.md',
    'tasks/a/plan.md',
    'tasks/a/collapsed.md',
    'tasks/a/shortcut.md',
    'tasks/wrapped.md',
  ])
})

test('parseMarkdownFileDestination supports file://, percent escapes, and line suffixes while rejecting URLs and dirs', () => {
  assert.equal(parseMarkdownFileDestination('tasks/a.md#L12-L30'), 'tasks/a.md')
  assert.equal(parseMarkdownFileDestination('tasks/a.md:42:5'), 'tasks/a.md')
  assert.equal(parseMarkdownFileDestination('tasks/my%20note.md:10'), 'tasks/my note.md')
  assert.equal(parseMarkdownFileDestination('file:///Users/demo/tasks/a%20b.md#L3'), '/Users/demo/tasks/a b.md')
  assert.equal(parseMarkdownFileDestination('file:///C:/work/tasks/a.md'), 'C:/work/tasks/a.md')
  assert.equal(parseMarkdownFileDestination('https://example.com/tasks/a.md'), undefined)
  assert.equal(parseMarkdownFileDestination('dsh-session:abc'), undefined)
  assert.equal(parseMarkdownFileDestination('mailto:a@example.com'), undefined)
  assert.equal(parseMarkdownFileDestination('#section-only'), undefined)
  assert.equal(parseMarkdownFileDestination('tasks/a.md?raw=1'), undefined)
  assert.equal(parseMarkdownFileDestination('tasks/dir/'), undefined)
  assert.equal(parseMarkdownFileDestination('tasks/%E0%A4%A.md'), undefined)
  assert.equal(parseMarkdownFileDestination('tasks/bad\u0007.md'), undefined)
})

test('extractContextFiles enforces segment boundary, deduplicates, preserves order, quotes spaces, and disambiguates basenames', () => {
  const md = [
    '- [Task A](</repo/tasks/2026-12-24-alpha/README.md#L10-L20>)',
    '- [Duplicate A](tasks/2026-12-24-alpha/README.md:5)',
    '- [Task B](tasks/2026-12-24-beta/README.md)',
    '- [Spaced](<tasks/my folder/plan notes.md>)',
    '- [Dir](tasks/2026-12-24-alpha/)',
    '- [Root](tasks)',
    '- [Sibling](tasks-old/README.md)',
    '- [Archive](archive/tasks/2026-12-24-alpha/README.md)',
    '- [Escape](tasks/../README.md)',
    '- [External](https://example.com/tasks/a.md)',
  ].join('\n')

  assert.deepEqual(
    extractContextFiles({ markdown: md, contextDir: 'tasks', cwd: '/repo' }),
    [
      {
        path: '/repo/tasks/2026-12-24-alpha/README.md',
        subpath: '2026-12-24-alpha/README.md',
        displayPath: 'tasks/2026-12-24-alpha/README.md',
        label: '2026-12-24-alpha/README.md',
        mention: '@/repo/tasks/2026-12-24-alpha/README.md',
      },
      {
        path: '/repo/tasks/2026-12-24-beta/README.md',
        subpath: '2026-12-24-beta/README.md',
        displayPath: 'tasks/2026-12-24-beta/README.md',
        label: '2026-12-24-beta/README.md',
        mention: '@/repo/tasks/2026-12-24-beta/README.md',
      },
      {
        path: '/repo/tasks/my folder/plan notes.md',
        subpath: 'my folder/plan notes.md',
        displayPath: 'tasks/my folder/plan notes.md',
        label: 'plan notes.md',
        mention: '@"/repo/tasks/my folder/plan notes.md"',
      },
    ],
  )
})

test('extractContextFiles works with relative contextDir without cwd and with absolute contextDir', () => {
  assert.deepEqual(
    extractContextFiles({
      markdown: '[Note](records/spec.md) [Out](../records/escape.md)',
      contextDir: 'records',
    }),
    [{
      path: 'records/spec.md',
      subpath: 'spec.md',
      displayPath: 'spec.md',
      label: 'spec.md',
      mention: '@records/spec.md',
    }],
  )

  assert.deepEqual(
    extractContextFiles({
      markdown: '[Shared](</shared/ctx/topic/plan.md>)',
      contextDir: '/shared/ctx/',
      cwd: '/other/repo',
    }),
    [{
      path: '/shared/ctx/topic/plan.md',
      subpath: 'topic/plan.md',
      displayPath: 'topic/plan.md',
      label: 'plan.md',
      mention: '@/shared/ctx/topic/plan.md',
    }],
  )
})

test('extractContextFiles handles Windows drive case-insensitivity and formatFileMentionPath rejects quotes', () => {
  assert.deepEqual(
    extractContextFiles({
      markdown: '[Spec](file:///c:/work/tasks/spec.md)',
      contextDir: 'tasks',
      cwd: 'C:\\work',
    }),
    [{
      path: 'c:/work/tasks/spec.md',
      subpath: 'spec.md',
      displayPath: 'tasks/spec.md',
      label: 'spec.md',
      mention: '@c:/work/tasks/spec.md',
    }],
  )

  assert.equal(formatFileMentionPath('/tmp/tasks/bad"name.md'), undefined)
  assert.equal(formatFileMentionPath('/tmp/tasks/a b.md'), '@/tmp/tasks/a b.md'.replace('@', '@"') + '"')
})
