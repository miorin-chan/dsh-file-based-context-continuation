import assert from 'node:assert/strict'
import test from 'node:test'
import {
  DEFAULT_CONFIG,
  DEFAULT_CONTEXT_DIR,
  DEFAULT_PROMPT_TEMPLATE,
  expandDirPlaceholder,
  hasUserOverride,
  normalizeContextDir,
  resolveOpeningText,
  resolvePromptText,
  validateContextDir,
} from '../lib/config.js'

test('validateContextDir accepts relative, POSIX absolute, and Windows drive paths', () => {
  assert.deepEqual(validateContextDir('tasks'), { ok: true, normalized: 'tasks' })
  assert.deepEqual(validateContextDir('  ./tasks/records/  '), { ok: true, normalized: 'tasks/records' })
  assert.deepEqual(validateContextDir('/Users/demo/notes/'), { ok: true, normalized: '/Users/demo/notes' })
  assert.deepEqual(validateContextDir('C:\\work\\context dir\\'), { ok: true, normalized: 'C:/work/context dir' })
  assert.deepEqual(validateContextDir('docs//active/./notes'), { ok: true, normalized: 'docs/active/notes' })
})

test('validateContextDir rejects empty, root, traversal, and control/quote paths', () => {
  assert.deepEqual(validateContextDir('   '), { ok: false, reason: 'empty' })
  assert.deepEqual(validateContextDir('/'), { ok: false, reason: 'root' })
  assert.deepEqual(validateContextDir('.'), { ok: false, reason: 'root' })
  assert.deepEqual(validateContextDir('./'), { ok: false, reason: 'root' })
  assert.deepEqual(validateContextDir('C:/'), { ok: false, reason: 'root' })
  assert.deepEqual(validateContextDir('//server/share/tasks'), { ok: false, reason: 'root' })
  assert.deepEqual(validateContextDir('../tasks'), { ok: false, reason: 'traversal' })
  assert.deepEqual(validateContextDir('tasks/../secrets'), { ok: false, reason: 'traversal' })
  assert.deepEqual(validateContextDir('tasks/"bad"'), { ok: false, reason: 'control-or-quote' })
  assert.deepEqual(validateContextDir('tasks\nnotes'), { ok: false, reason: 'control-or-quote' })
})

test('normalizeContextDir falls back to default tasks directory on invalid inputs', () => {
  assert.equal(normalizeContextDir(undefined), DEFAULT_CONTEXT_DIR)
  assert.equal(normalizeContextDir('../outside'), DEFAULT_CONTEXT_DIR)
  assert.equal(normalizeContextDir('./work/tasks/'), 'work/tasks')
})

test('expandDirPlaceholder replaces only {{dir}} and preserves other braces verbatim', () => {
  assert.equal(
    expandDirPlaceholder('Store notes in {{dir}}/ and keep {{other}} literal ({{dir}}).', 'records'),
    'Store notes in records/ and keep {{other}} literal (records).',
  )
})

test('resolvePromptText expands default or custom template and pauses on blank string', () => {
  const defaultRendered = resolvePromptText({})
  assert.ok(defaultRendered.includes('tasks/'))
  assert.ok(!defaultRendered.includes('{{dir}}'))
  assert.equal(DEFAULT_CONFIG.promptTemplate, DEFAULT_PROMPT_TEMPLATE)

  assert.equal(
    resolvePromptText({ contextDir: 'notes/active/', promptTemplate: 'Use {{dir}}/ and keep {{raw}}.' }),
    'Use notes/active/ and keep {{raw}}.',
  )
  assert.equal(resolvePromptText({ contextDir: 'tasks', promptTemplate: '   \n  ' }), '')
})

test('hasUserOverride and resolveOpeningText distinguish uncustomized default from explicit empty override', () => {
  assert.equal(hasUserOverride(undefined, 'openingTemplate'), false)
  assert.equal(hasUserOverride({}, 'openingTemplate'), false)
  assert.equal(hasUserOverride({ openingTemplate: '' }, 'openingTemplate'), true)

  assert.equal(
    resolveOpeningText({
      contextDir: 'notes',
      configuredOpening: '',
      hasOpeningOverride: false,
      localizedDefaultOpening: 'Read files in {{dir}}/.',
    }),
    'Read files in notes/.',
  )
  assert.equal(
    resolveOpeningText({
      contextDir: 'notes',
      configuredOpening: '',
      hasOpeningOverride: true,
      localizedDefaultOpening: 'Read files in {{dir}}/.',
    }),
    '',
  )
  assert.equal(
    resolveOpeningText({
      contextDir: 'notes',
      configuredOpening: '  Continue from {{dir}}/ ({{custom}})  ',
      hasOpeningOverride: true,
      localizedDefaultOpening: 'Default opening',
    }),
    'Continue from notes/ ({{custom}})',
  )
})
