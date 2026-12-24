import assert from 'node:assert/strict'
import test from 'node:test'
import type { Context, Volatile } from '@deepseek-ai/cordis'
import type { AssembleContext, PromptSection } from '@deepseek-ai/dsh-system-prompt'
import { DEFAULT_PROMPT_TEMPLATE } from '@miorin/file-based-context-switching/core'
import { apply, Config, inject, name, type HostConfig } from '../index.js'
import { PROMPT_RETIREMENT, PROMPT_SECTION_NAME } from '../lib/dsh.js'

function makeVolatile<T>(initial: T) {
  let value = initial
  return {
    volatile: {
      get: () => value,
    } as Volatile<T>,
    set: (next: T) => { value = next },
  }
}

function createMockHost() {
  const sections: PromptSection[] = []
  const disposers: string[] = []
  const listeners = new Map<string, (() => void)[]>()
  const emitted: string[] = []
  const autoConfigured: { auto: boolean }[] = []

  const ctx = {
    fiber: { id: 'fbcs-fiber' },
    systemPrompt: {
      getSectionOrder: (key: string) => (key === 'DELIVERABLE_FILE_REFERENCES' ? 9000 : 1000),
      section(section: PromptSection) {
        sections.push(section)
        return () => {
          const idx = sections.indexOf(section)
          if (idx >= 0) sections.splice(idx, 1)
          disposers.push(`section:${section.name}`)
        }
      },
    },
    inject(deps: readonly string[], callback: (scope: unknown) => void) {
      if (deps.includes('settings')) {
        callback({
          effect(fn: () => () => void) {
            const cleanup = fn()
            disposers.push('settings-registered')
            return cleanup
          },
          settings: {
            configure(opts: { auto: boolean }) {
              autoConfigured.push(opts)
              return () => { disposers.push('settings-disposed') }
            },
          },
        })
      }
    },
    effect(fn: () => () => void, label?: string) {
      const cleanup = fn()
      return () => {
        cleanup()
        if (label !== undefined) disposers.push(label)
      }
    },
    on(event: string, listener: () => void) {
      const list = listeners.get(event) ?? []
      list.push(listener)
      listeners.set(event, list)
      return () => {
        const idx = list.indexOf(listener)
        if (idx >= 0) list.splice(idx, 1)
      }
    },
    emit(event: string) {
      emitted.push(event)
    },
  }

  return {
    ctx: ctx as unknown as Context,
    sections,
    disposers,
    emitted,
    autoConfigured,
    fire(event: string) {
      for (const listener of [...(listeners.get(event) ?? [])]) listener()
    },
  }
}

test('Host plugin registers section, disables auto settings page, skips subagents, and cleans up', () => {
  assert.equal(name, 'dsh-file-based-context-switching')
  assert.deepEqual(inject, ['systemPrompt'])
  assert.ok(Config)

  const dir = makeVolatile('tasks')
  const prompt = makeVolatile(DEFAULT_PROMPT_TEMPLATE)
  const opening = makeVolatile('')
  const config: HostConfig = {
    contextDir: dir.volatile,
    promptTemplate: prompt.volatile,
    openingTemplate: opening.volatile,
  }

  const host = createMockHost()
  const cleanups: (() => void)[] = []
  const origEffect = host.ctx.effect
  host.ctx.effect = ((fn: () => () => void, label?: string) => {
    const cleanup = origEffect(fn, label)
    cleanups.push(cleanup)
    return cleanup
  }) as Context['effect']

  apply(host.ctx, config)

  assert.deepEqual(host.autoConfigured, [{ auto: false }])
  assert.equal(host.sections.length, 1)

  const section = host.sections[0]!
  assert.equal(section.name, PROMPT_SECTION_NAME)
  assert.equal(section.order, 9050)
  assert.equal(section.interpolate, false)
  assert.equal(section.retirement, PROMPT_RETIREMENT)
  assert.equal(typeof section.text, 'function')

  const render = section.text as (context: AssembleContext) => string
  assert.ok(render({}).includes('tasks/'))
  assert.ok(!render({}).includes('{{dir}}'))
  assert.ok(render({ session: { header: { origin: 'user' } } } as AssembleContext).includes('tasks/'))
  assert.equal(render({ session: { header: { origin: 'subagent' } } } as AssembleContext), '')

  // Volatile update triggers system-prompt/change only when effective text changes.
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, [])

  dir.set('notes/active')
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, ['system-prompt/change'])
  assert.ok(render({}).includes('notes/active/'))

  prompt.set('   ')
  host.fire('loader/volatile-update')
  assert.deepEqual(host.emitted, ['system-prompt/change', 'system-prompt/change'])
  assert.equal(render({}), '')

  // Unloading disposes section registration.
  for (const dispose of cleanups) dispose()
  assert.equal(host.sections.length, 0)
})
