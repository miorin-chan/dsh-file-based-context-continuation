import assert from 'node:assert/strict'
import test from 'node:test'
import { extractReadmeSummary } from '../src/client/summary.ts'

test('extractReadmeSummary prefers lead prose and tracks trailing substantive sections', () => {
  const multi = [
    '# Auth Flow Review',
    '- Status: in-progress',
    '- Started: 2026-12-24',
    '',
    'Confirmed callback parameter validation issue in OAuth handler.',
    'Regression tests still need to be added.',
    '',
    '## Details',
    'Long investigation transcript here.',
  ].join('\n')
  assert.deepEqual(extractReadmeSummary(multi), {
    excerpt: 'Confirmed callback parameter validation issue in OAuth handler.\nRegression tests still need to be added.',
    hasMore: true,
  })

  const shortOnly = '# Quick Note\n\nSingle concise takeaway.\n'
  assert.deepEqual(extractReadmeSummary(shortOnly), {
    excerpt: 'Single concise takeaway.',
    hasMore: false,
  })
})

test('extractReadmeSummary falls back to first substantive H2 section demoted to H3', () => {
  const templated = [
    '# 某项改造任务',
    '',
    '- 状态：进行中',
    '- 开始日期：2026-12-29',
    '- 相关会话/负责人：',
    '',
    '## 目标',
    '',
    '统一两端操作按钮与概要弹窗。',
    '',
    '## 范围',
    '',
    '- 做：共享组件与路由',
    '',
    '## 完成标准',
    '',
    '- [ ] 全部测试通过',
  ].join('\n')

  assert.deepEqual(extractReadmeSummary(templated), {
    excerpt: '### 目标\n\n统一两端操作按钮与概要弹窗。',
    hasMore: true,
  })
})

test('extractReadmeSummary returns empty excerpt for untouched placeholder templates', () => {
  const stub = [
    '# <任务名>',
    '',
    '- 状态：占位',
    '- 开始日期：YYYY-MM-DD',
    '- 相关会话/负责人：',
    '',
    '## 目标',
    '',
    '（一句话：这次要回答/交付什么）',
    '',
    '## 完成标准',
    '',
    '- [ ]',
    '',
    '## 结论',
    '',
    '(fill in after completion)',
  ].join('\n')

  assert.deepEqual(extractReadmeSummary(stub), {
    excerpt: '',
    hasMore: false,
  })
})

test('extractReadmeSummary truncates long fenced code blocks and closes open fences', () => {
  const fenced = [
    '# Debug Log',
    '',
    'Captured sample payload:',
    '```ts',
    'const line1 = 1',
    'const line2 = 2',
    'const line3 = 3',
    'const line4 = 4',
    'const line5 = 5',
    '```',
  ].join('\n')

  const result = extractReadmeSummary(fenced, { maxLines: 4, maxChars: 200 })
  assert.equal(result.hasMore, true)
  assert.equal(
    result.excerpt,
    ['Captured sample payload:', '```ts', 'const line1 = 1', 'const line2 = 2', '```'].join('\n'),
  )
})
