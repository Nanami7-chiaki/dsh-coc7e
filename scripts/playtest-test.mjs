// playtest-test.mjs — 测试自动对跑辅助：完整记录（思考/工具参数/结果/正文/用量）、玩家提示词与流程收尾。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-playtest-${Date.now()}`)
fs.mkdirSync(tmpHome, { recursive: true })
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const PT = await import('../lib/playtest.js')

let pass = 0
let fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log(`  ✓ ${msg}`) } else { fail++; console.log(`  ✗ ${msg}`) }
}

C.ensureDirs()
const ws = path.join(tmpHome, 'ws')
fs.mkdirSync(path.join(ws, '.coc7e', 'sheets'), { recursive: true })
fs.writeFileSync(path.join(ws, '.coc7e', 'sheets', '林恩·哈珀.json'), JSON.stringify({
  name: '林恩·哈珀', occupation: '私家侦探', gender: '女', age: 28, era: '1920s',
  attributes: { STR: 50, CON: 60, SIZ: 65, DEX: 40, APP: 55, INT: 70, POW: 55, EDU: 60 },
  derived: { hp: { current: 12, max: 12 }, san: { current: 55, max: 99 } },
  skills: { '侦查': 70, '聆听': 50 }, weapons: [], items: [], background: '曾在大城市做私家侦探。',
}), 'utf8')

C.importModule({ title: '对跑测试模组', text: '## 第一幕\n\n一间上锁的屋子，窗外是雨夜。\n', autoSplit: false })

const captured = { restricted: [], prompts: [], kpMounts: [] }
let disposed = 0

function addEvents(agent, who, input) {
  const evs = agent._events
  let seq = evs.length
  let step = 1
  const turn = agent._turn = (agent._turn ?? 0) + 1
  const push = (type, data) => evs.push({ type, seq: seq++, time: Date.now(), data })
  push('user/message', { role: 'user', content: [{ type: 'text', text: input }] })
  if (who === 'kp') {
    push('assistant/message', { turn, step, message: { role: 'assistant', content: [
      { type: 'reasoning', text: '先查一下角色卡与模组信息。' },
      { type: 'tool-call', id: 'call_1', name: 'coc_check', arguments: '{"skill":"侦查","bonus":1}' },
      { type: 'tool-call', id: 'call_2', name: 'coc_log', arguments: '{"action":"get"}' },
    ] }, usage: { inputTokens: 100, outputTokens: 20, cacheReadTokens: 10, cacheWriteTokens: 0, totalTokens: 130 } })
    push('tool/call', { turn, step, callId: 'call_1', name: 'coc_check', arguments: '{"skill":"侦查","bonus":1}' })
    push('tool/result', { turn, step, message: { role: 'tool', toolCallId: 'call_1', content: [{ type: 'text', text: '侦查 奖励骰：掷出 32，目标 50，≤50 成功。' }], isError: false } })
    push('tool/call', { turn, step, callId: 'call_2', name: 'coc_log', arguments: '{"action":"get"}' })
    push('tool/result', { turn, step, message: { role: 'tool', toolCallId: 'call_2', content: [{ type: 'text', text: '还没有进行中的战役。' }], isError: false } })
    step++
    push('assistant/message', { turn, step, message: { role: 'assistant', content: [
      { type: 'reasoning', text: '检定通过，开始写正文。' },
      { type: 'text', text: '雨点敲着窗玻璃。\n\n【本局结束】' },
    ] }, usage: { inputTokens: 120, outputTokens: 30, cacheReadTokens: 10, cacheWriteTokens: 0, totalTokens: 160 } })
  } else {
    push('assistant/message', { turn, step, message: { role: 'assistant', content: [
      { type: 'reasoning', text: '简短说明我的决定即可。' },
      { type: 'text', text: '我想先检查一下门框和窗台。' },
    ] }, usage: { inputTokens: 80, outputTokens: 12, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 92 } })
  }
  push('turn/end', { turn, reason: { kind: 'completed' } })
}

function makeAgent(sessionId, who) {
  const events = []
  const session = {
    get seq() { return events.length },
    readEvents: async (a, b) => events.slice(a, b),
  }
  const agent = {
    session,
    _events: events,
    _turn: 0,
    ctx: { get: (name) => (name === 'sessionTitle' ? { rename: () => {} } : undefined) },
    followup: (msg) => {
      const text = (msg?.content ?? []).map((c) => c.text ?? '').join('\n')
      addEvents(agent, who, text)
    },
    whenIdle: async () => {},
  }
  return agent
}

function makeAgentCtx(sessionId) {
  return {
    tools: {
      restrict: (o) => { captured.restricted.push({ sessionId, restrict: o }) },
      register: () => {},
    },
    systemPrompt: {
      section: (o) => { captured.prompts.push({ sessionId, section: o }) },
      getSectionOrder: () => 10,
    },
  }
}

const presets = {
  list: async () => [{ id: 'coc7e-keeper', name: '守秘人', broken: undefined }],
  resolve: async () => ({ id: 'coc7e-keeper' }),
  mount: async (_ctx, id) => { captured.kpMounts.push(id) },
}
const agentsService = {
  create: async (opts) => {
    const who = String(opts.sessionId).includes('-kp-') ? 'kp' : 'player'
    await opts.setup(makeAgentCtx(opts.sessionId))
    const agent = makeAgent(opts.sessionId, who)
    return { agent, dispose: async () => { disposed++ } }
  },
  resume: async () => { throw new Error('not used') },
}
const mockHost = {
  get(name) {
    if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock-provider', model: 'mock-flash', reasoningEffort: 'high' }) }
    if (name === 'agentPresets') return presets
    if (name === 'agents') return agentsService
    return undefined
  },
}

const started = await PT.startPlaytest(mockHost, { moduleId: '对跑测试模组', cwd: ws, playerSheetName: '林恩·哈珀', maxExchanges: 3 })
console.log('[1] 启动自动对跑')
ok(started.testId.startsWith('pt-'), '返回 testId')
ok(started.kpSessionId.startsWith('coc7e-play-kp-') && started.playerSessionId.startsWith('coc7e-play-pc-'), '会话 id 前缀正确')
ok(captured.kpMounts.includes('coc7e-keeper'), 'KP 会话通过 presets.mount 挂载守秘人预设')
ok(!captured.kpMounts.includes('chat'), '玩家会话不挂载内置 chat 预设（压缩由 billion-context 负责）')

for (let i = 0; i < 100; i++) {
  const s = C.readJson(started.stateFile)
  if (s && ['ended', 'error', 'max-exchanges'].includes(s.status)) break
  await new Promise((r) => setTimeout(r, 30))
}
const st = PT.playtestStatus()
console.log('[2] 流程与状态')
ok(st?.status === 'ended', `对跑在结束标记后收尾（实际 ${st?.status}）`)
ok(st?.error === '', '无错误')
ok(st?.exchanges === 1, `仅跑 1 轮（实际 ${st?.exchanges}）`)
ok(disposed === 2, '两个会话句柄均已 dispose')

console.log('[3] 玩家提示词（第一人称、简短决策、不叙事）')
const pp = captured.prompts.find((p) => p.sessionId === started.playerSessionId)
ok(!!pp?.section?.text, '玩家会话注入了自定义提示词')
const ptxt = pp?.section?.text ?? ''
for (const kw of ['第一人称', '玩家口吻', '只做决定，不写故事', '1–3 句话', '不编造', '第三人称', '我想先检查窗台和地板', '不要描写场景与环境']) {
  ok(ptxt.includes(kw), `提示词含「${kw}」要求`)
}
ok(!ptxt.includes('你用自然、简洁的中文写调查员的台词、行动与意图'), '旧版宽泛提示词已移除')
ok(ptxt.includes('compress') && ptxt.includes('billion-context'), '玩家提示词说明只用 compress 工具压缩上下文')
ok(JSON.stringify(captured.restricted.find((p) => p.sessionId === started.playerSessionId)?.restrict?.allow) === JSON.stringify(['compress']), '玩家会话只放行 compress 工具')
ok(!captured.restricted.find((p) => p.sessionId === started.kpSessionId), 'KP 会话未被 restrict 工具')

console.log('[4] 完整记录（思考过程、工具参数与结果、正文、Token）')
const tr = fs.readFileSync(started.transcriptFile, 'utf8')
ok(tr.includes('### 思考过程'), '含思考过程小节')
ok(tr.includes('先查一下角色卡与模组信息。') && tr.includes('检定通过，开始写正文。'), 'KP 两步思考过程均记录')
ok(tr.includes('### 工具调用与结果'), '含工具调用与结果小节')
ok(tr.includes('#### 1. `coc_check`（第 1 步）'), '工具调用含名称与步骤')
ok(tr.includes('"skill": "侦查"') && tr.includes('"bonus": 1'), '工具参数完整且格式化')
ok(tr.includes('侦查 奖励骰：掷出 32，目标 50，≤50 成功。'), '工具结果文本完整记录')
ok(tr.includes('还没有进行中的战役。'), '第二个工具结果也记录')
ok(tr.includes('雨点敲着窗玻璃。'), 'KP 正文记录')
ok(tr.includes('### Token 用量') && tr.includes('输入 220（缓存命中 20，缓存写入 0），输出 50，合计 290'), 'Token 用量累计两步（220/20/50/290）')
ok(tr.includes('### 输入（开场设定）'), '首轮记录发给 KP 的开场设定')
ok(tr.includes('## 第 1 轮 · 玩家') && tr.includes('简短说明我的决定即可。') && tr.includes('我想先检查一下门框和窗台。'), '玩家回合含思考与正文')
ok(!tr.includes('第 1 次尝试'), '首轮标题不显示尝试序号')

console.log('[5] 续跑接口（agents.resume 路径的会话重建）')
const resumeCalls = []
agentsService.resume = async (opts) => {
  resumeCalls.push(opts.resumeSessionId)
  const who = String(opts.resumeSessionId).includes('-kp-') ? 'kp' : 'player'
  await opts.setup(makeAgentCtx(opts.resumeSessionId))
  const agent = makeAgent(opts.resumeSessionId, who)
  if (who === 'player') {
    // 预置玩家会话里的上一轮输出，供 resume 从事件推导
    agent._events.push(
      { type: 'user/message', seq: 0, data: { role: 'user', content: [{ type: 'text', text: '上一轮输入' }] } },
      { type: 'assistant/message', seq: 1, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '上一轮玩家的输出。' }] } } },
    )
  }
  return { agent, dispose: async () => { disposed++ } }
}
const stPath = started.stateFile
const saved = JSON.parse(fs.readFileSync(stPath, 'utf8'))
saved.status = 'max-exchanges'
saved.finishedAt = ''
fs.writeFileSync(stPath, JSON.stringify(saved, null, 2), 'utf8')
const res = await PT.resumePlaytest(mockHost, { testId: started.testId, extraExchanges: 2 })
ok(res.resumed === true && resumeCalls.length === 2, 'resumePlaytest 恢复两个会话')
ok(res.startRound === 1, '从上一轮 exchanges 继续')
ok(captured.kpMounts.filter((id) => id === 'coc7e-keeper').length >= 2, '续跑再次挂载守秘人预设')
for (let i = 0; i < 100; i++) {
  const s2 = C.readJson(started.stateFile)
  if (s2 && ['ended', 'error', 'max-exchanges'].includes(s2.status)) break
  await new Promise((r) => setTimeout(r, 30))
}
ok(C.readJson(started.stateFile)?.status === 'ended', '续跑继续到结束标记正常收尾')

console.log(`\n结果：${pass} 通过，${fail} 失败`)
if (fail) process.exit(1)
