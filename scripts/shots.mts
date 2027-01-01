import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  bySel,
  chatNode,
  clickControl,
  composer,
  pointerAway,
  sendMessage,
  type Pilot,
} from '@miorin/dsh-plugin-shots'

const card = bySel('[data-composer-card]')

export default {
  locales: ['zh', 'en'],
  model: ({ pick }) => ({
    title: pick('登录流程排查', 'Auth flow review'),
    reply: pick(
      '已完成本轮排查并更新记录：\n\n- [2026-12-24-auth-flow/](tasks/2026-12-24-auth-flow/)\n- [plan.md](tasks/2026-12-24-auth-flow/plan.md)',
      'Finished this round and updated the records:\n\n- [2026-12-24-auth-flow/](tasks/2026-12-24-auth-flow/)\n- [plan.md](tasks/2026-12-24-auth-flow/plan.md)',
    ),
  }),
  async seed({ home, workspace }, { pick }) {
    await mkdir(join(workspace, '.fbcc'), { recursive: true })
    await writeFile(join(workspace, '.fbcc', 'config.json'), '{}\n', 'utf8')
    const taskDir = join(workspace, 'tasks', '2026-12-24-auth-flow')
    await mkdir(taskDir, { recursive: true })
    const title = pick('登录流程排查', 'Auth flow review')
    await writeFile(join(taskDir, '.fbcc.json'), JSON.stringify({ version: 1, title, stage: 'established' }))
    await writeFile(
      join(taskDir, 'README.md'),
      pick(
        '# 登录流程排查\n\n已确认回调参数校验问题，待补充回归测试。\n',
        '# Auth flow review\n\nConfirmed callback parameter check issue; regression test pending.\n',
      ),
      'utf8',
    )
    await writeFile(
      join(taskDir, 'plan.md'),
      pick(
        '# 下一步计划\n\n1. 修复回调解析\n2. 补充单测并验收\n',
        '# Next steps\n\n1. Fix callback parsing\n2. Add unit tests and verify\n',
      ),
      'utf8',
    )
    const patch = join(home, 'profiles/web/cordis.patch.yml')
    await writeFile(
      patch,
      (await readFile(patch, 'utf8')).replace('name: Fixture model', `name: ${pick('演示模型', 'Demo model')}`),
      'utf8',
    )
  },
  scenes: [{
    id: 'main',
    async capture(page, { locale, pick }) {
      const opening = pick('先阅读上述上下文记录', 'Read the referenced context above')
      const replyMarker = 'tasks/2026-12-24-auth-flow'
      const editor = bySel(composer)
      if (!await page.eval(`Boolean((${editor})?.innerText.includes(${JSON.stringify(opening)}))`)) {
        const prompt = pick('整理当前登录排查进展并记录到任务目录。', 'Summarize the auth investigation in the task folder.')
        await sendMessage(page, prompt, locale)
        await page.waitFor(`Boolean(${chatNode('2026-12-24-auth-flow/')}) && Boolean(${chatNode('plan.md')})`, 30_000)
        await page.hover(chatNode('plan.md'))
        await clickControl(page, bySel('.dsh-fbcc-btn'), 'Continue from context')
        await page.waitFor(
          `(${editor})?.innerText.includes('2026-12-24-auth-flow/') && (${editor})?.innerText.includes('plan.md') && (${editor})?.innerText.includes(${JSON.stringify(opening)}) && !(${chatNode(replyMarker)})`,
          20_000,
        )
      }
      await pointerAway(page)
      const witness = await page.waitFor(`(() => {
        const draft = (${editor})?.innerText.trim()
        return draft?.includes('2026-12-24-auth-flow/') && draft.includes('plan.md') && draft.includes(${JSON.stringify(opening)}) && { draft }
      })()`)
      return { finder: card, padding: 16, isolate: true, witness }
    },
  }],
} satisfies Pilot
