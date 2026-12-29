// review-test.mjs — 用假的 agents 服务验证「AI 精读完成后自动进入 AI 审查子阶段」的完整流程：
// 精读会话写卷与索引 → 完成 → 自动开启审查会话 → 注册 reviewer_* 工具 → 改卷/写报告/完成 → 落盘 review/report.md。
// 用法：node scripts/review-test.mjs（自动使用临时 DSH_HOME）
import fs from 'node:fs'
import path from 'node:path'
import { useTempHome, removeTempHome } from './test-harness.mjs'

const tmpHome = useTempHome('ai')
process.on('exit', () => removeTempHome(tmpHome))
const C = await import('../lib/core.js')
const { startAiSplit } = await import('../lib/reader.js')

const mod = C.importModule({
  title: 'AI 审查流程测试',
  text: '# 第一幕：雨夜入镇\n\n调查员在雨夜抵达小镇，旅店老板名叫周伯。\n\n# 第二幕：灯塔\n\n灯塔下藏着秘密，守塔人老陈知道真相。\n',
  autoSplit: false,
})
console.log('imported:', mod.id, 'parts:', mod.parts)

const created = []

function makeAgents() {
  return {
    async create({ sessionId, meta, agentOptions, setup }) {
      const registered = new Map()
      const sections = []
      const agentCtx = {
        tools: { register: (t) => registered.set(t.name, t), restrict: () => {} },
        systemPrompt: { section: (s) => sections.push(s), getSectionOrder: () => 0 },
      }
      await setup(agentCtx)
      const isReview = String(sessionId).startsWith('coc7e-review')
      let idleResolve
      const idle = new Promise((r) => { idleResolve = r })
      const events = []
      const session = {
        get seq() { return events.length },
        readEvents: async (start, end) => events.slice(start, end),
      }
      const agent = {
        session,
        ctx: { get: (name) => (name === 'sessionTitle' ? { rename: () => {} } : undefined) },
        whenIdle: () => idle,
        followup() {
          void (async () => {
            try {
              if (isReview) {
                await registered.get('reviewer_outline').execute({})
                await registered.get('reviewer_read_index').execute({})
                const outline = await registered.get('reviewer_outline').execute({})
                const m = outline.text.match(/\[(part-\d+)\]/)
                if (!m) throw new Error('no part in outline: ' + outline.text)
                const pid = m[1]
                await registered.get('reviewer_read_part').execute({ part: pid })
                await registered.get('reviewer_read_source').execute({ from: 1, to: 2 })
                await registered.get('reviewer_rewrite_part').execute({ part: pid, markdown: '## 审查修订\n\n- 旅店老板周伯（原文一致）\n- 守塔人老陈（原文一致）' })
                await registered.get('reviewer_report').execute({ part: pid, markdown: '未发现事实错误；补全了 NPC 姓名。' })
                await registered.get('reviewer_report').execute({ part: 'index', markdown: '索引与分卷一致。' })
                await registered.get('reviewer_finish').execute({ summary: '共检查 1 卷，修订 1 卷。' })
                events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
              } else {
                await registered.get('reader_outline').execute({})
                await registered.get('reader_read').execute({ from: 1, to: 2 })
                await registered.get('reader_write_part').execute({ title: '第一幕：雨夜入镇', from: 1, to: 2, markdown: '## 场景\n\n- 雨夜入镇\n\n### NPC\n\n- 旅店老板周伯' })
                await registered.get('reader_write_index').execute({ markdown: '# 目录索引\n\n- part-01 第一幕' })
                await registered.get('reader_finish').execute({ note: '测试完成' })
                events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
              }
            } catch (err) {
              events.push({ type: 'turn/end', data: { reason: { kind: 'error', error: { message: String(err?.message ?? err) } } } })
            } finally {
              idleResolve()
            }
          })()
        },
      }
      created.push({ sessionId, meta, agentOptions, tools: [...registered.keys()], sections, isReview })
      return { agent, dispose: async () => {} }
    },
  }
}

const agents = makeAgents()
const host = {
  get(name) {
    if (name === 'agents') return agents
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'deepseek-account', model: 'deepseek-flash' }) }
    return undefined
  },
}

const started = await startAiSplit(host, mod.id)
console.log('startAiSplit:', JSON.stringify(started))
if (!started.started) throw new Error('expected AI split to start: ' + JSON.stringify(started))
if (!created[0].tools.includes('reader_outline')) throw new Error('reader tools not registered')

async function waitFor(fn, label, tries = 200) {
  for (let i = 0; i < tries; i++) {
    if (await fn()) return
    await new Promise((r) => setTimeout(r, 50))
  }
  throw new Error('timeout waiting for ' + label)
}

await waitFor(() => created.some((c) => c.isReview), 'review session')
const reviewCreated = created.find((c) => c.isReview)
console.log('review tools:', reviewCreated.tools.join(','))
if (!reviewCreated.tools.includes('reviewer_rewrite_part') || !reviewCreated.tools.includes('reviewer_finish')) throw new Error('reviewer tools not registered')
if (!reviewCreated.sections.some((s) => s.name === 'coc7e:reviewer')) throw new Error('reviewer prompt section missing')

await waitFor(() => {
  const meta = C.readJson(path.join(C.DIRS.modules, mod.id, 'module.json'))
  return meta.review?.status !== 'running'
}, 'review finish')

const meta = C.readJson(path.join(C.DIRS.modules, mod.id, 'module.json'))
const reportPath = path.join(C.DIRS.modules, mod.id, 'review', 'report.md')
const report = fs.existsSync(reportPath) ? fs.readFileSync(reportPath, 'utf8') : ''
const partPath = path.join(C.DIRS.modules, mod.id, 'parts', 'part-01.md')
const partText = fs.existsSync(partPath) ? fs.readFileSync(partPath, 'utf8') : ''
const backupPath = path.join(C.DIRS.modules, mod.id, 'review', 'before', 'part-01.md')
console.log('final review:', JSON.stringify({ status: meta.review?.status, error: meta.review?.error, reviewed: meta.review?.reviewedParts, changes: meta.review?.changes?.length, summary: meta.review?.summary }))
console.log('report exists:', fs.existsSync(reportPath), 'len:', report.length, 'backup exists:', fs.existsSync(backupPath))
if (meta.review?.status !== 'done') throw new Error('review did not finish: ' + JSON.stringify(meta.review))
if (!meta.aiSplit?.parts?.length) throw new Error('aiSplit parts missing')
if (!report.includes('AI 审查报告') || !report.includes('审查摘要')) throw new Error('review report missing content')
if (!partText.includes('审查修订')) throw new Error('part was not rewritten: ' + partText.slice(0, 120))
if (!meta.review.reviewedParts.includes('index')) throw new Error('index review not recorded')
if (!meta.review.changes?.length) throw new Error('changes not recorded')
if (!fs.existsSync(backupPath)) throw new Error('review/before backup missing')
console.log('listModules review:', JSON.stringify(C.listModules().find((m) => m.id === mod.id).review))
console.log('REVIEW_TEST_OK')
