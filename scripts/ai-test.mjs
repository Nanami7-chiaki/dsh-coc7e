// ai-test.mjs — 用假的 agents 服务验证「独立 AI 精读会话」的完整流程：
// 注册 reader_* 工具 → 模拟模型调用工具写卷与索引 → 会话结束 → meta 状态落盘。
// 用法：node scripts/ai-test.mjs（自动使用临时 DSH_HOME）
import fs from 'node:fs'
import path from 'node:path'
import { useTempHome, removeTempHome } from './test-harness.mjs'

const tmpHome = useTempHome('ai')
process.on('exit', () => removeTempHome(tmpHome))
const C = await import('../lib/core.js')
const { startAiSplit } = await import('../lib/reader.js')

const mod = C.importModule({
  title: 'AI 精读流程测试',
  text: '# 第一幕：雨夜入镇\n\n调查员在雨夜抵达小镇。\n\n# 第二幕：灯塔\n\n灯塔下藏着秘密。\n',
  autoSplit: false,
})
console.log('imported:', mod.id, 'parts:', mod.parts)

const events = []
const created = []
const agents = {
  async create({ sessionId, meta, agentOptions, setup }) {
    const registered = new Map()
    const sections = []
    const agentCtx = {
      tools: { register: (t) => registered.set(t.name, t), restrict: () => {} },
      systemPrompt: { section: (s) => sections.push(s), getSectionOrder: () => 0 },
    }
    await setup(agentCtx)
    let idleResolve
    const idle = new Promise((r) => { idleResolve = r })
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
            if (String(sessionId).startsWith('coc7e-review')) {
              await registered.get('reviewer_outline').execute({})
              await registered.get('reviewer_read_index').execute({})
              await registered.get('reviewer_report').execute({ part: 'part-01', markdown: 'mock review' })
              await registered.get('reviewer_finish').execute({ summary: 'mock review done' })
            } else {
              const outline = await registered.get('reader_outline').execute({})
              console.log('outline lines:', outline.text.split('\n').length)
              await registered.get('reader_read').execute({ from: 1, to: 2 })
              await registered.get('reader_write_part').execute({
                title: '第一幕：雨夜入镇',
                from: 1,
                to: 2,
                markdown: '## 场景\n\n- 雨夜入镇\n\n### NPC\n\n- 旅店老板（原文未给出数据）',
              })
              await registered.get('reader_write_index').execute({ markdown: '# 目录索引\n\n- part-01 第一幕' })
              await registered.get('reader_finish').execute({ note: '测试完成' })
            }
            events.push({ type: 'turn/end', data: { reason: { kind: 'completed' } } })
          } catch (err) {
            events.push({ type: 'turn/end', data: { reason: { kind: 'error', error: { message: String(err?.message ?? err) } } } })
          } finally {
            idleResolve()
          }
        })()
      },
    }
    created.push({ sessionId, meta, agentOptions, tools: [...registered.keys()], sections })
    return { agent, dispose: async () => {} }
  },
}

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
if (!created[0].tools.includes('reader_outline') || !created[0].tools.includes('reader_finish')) throw new Error('reader tools not registered')
if (!created[0].sections.some((s) => s.name === 'coc7e:reader')) throw new Error('reader prompt section missing')

for (let i = 0; i < 100; i++) {
  const meta = C.readJson(path.join(C.DIRS.modules, mod.id, 'module.json'))
  if (meta.aiSplit?.status !== 'running') break
  await new Promise((r) => setTimeout(r, 50))
}

const meta = C.readJson(path.join(C.DIRS.modules, mod.id, 'module.json'))
const indexExists = fs.existsSync(path.join(C.DIRS.modules, mod.id, 'index.md'))
const parts = fs.readdirSync(path.join(C.DIRS.modules, mod.id, 'parts'))
console.log('final aiSplit:', JSON.stringify({ status: meta.aiSplit?.status, error: meta.aiSplit?.error, parts: meta.aiSplit?.parts?.length, note: meta.aiSplit?.note }))
console.log('index.md exists:', indexExists, 'part files:', parts.join(', '))
console.log('listModules:', JSON.stringify(C.listModules().find((m) => m.id === mod.id)))
if (meta.aiSplit?.status !== 'done') throw new Error('AI split did not finish: ' + JSON.stringify(meta.aiSplit))
if (!indexExists || parts.length !== 1) throw new Error('AI split outputs missing')
if (meta.parts?.mode !== 'ai' || meta.parts?.count !== 1) throw new Error('meta.parts not updated: ' + JSON.stringify(meta.parts))
console.log('AI_TEST_OK')
