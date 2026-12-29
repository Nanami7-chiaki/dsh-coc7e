// playtest.js — 测试辅助：在宿主进程内创建 KP 与玩家两个 AI 会话进行自动对跑，并记录完整过程
// （思考过程、工具调用参数与结果、正文、Token 用量），供人工审核与后续回归测试使用。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as C from './core.js'

let currentRun = null

const nowIso = () => new Date().toISOString()
const playDir = () => path.join(C.DATA, 'playtest')
const runDir = (id) => path.join(playDir(), id)

function defaultRoute(host) {
  try {
    const service = host?.get?.('agentDefaultModel')
    const sel = service?.currentSelection?.()
    const provider = typeof sel?.provider === 'string' ? sel.provider.trim() : ''
    const model = typeof sel?.model === 'string' ? sel.model.trim() : ''
    if (provider && model) return { provider, model, ...(typeof sel.reasoningEffort === 'string' ? { reasoningEffort: sel.reasoningEffort } : {}) }
  } catch { /* ignore */ }
  return null
}

async function sessionLength(session) {
  if (typeof session?.seq === 'number') return session.seq
  let low = 0
  let high = 1
  const hasEventAt = async (seq) => {
    try { return ((await session?.readEvents?.(seq, seq + 1)) ?? []).length > 0 } catch { return false }
  }
  while (await hasEventAt(high - 1)) { low = high; high *= 2 }
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (await hasEventAt(mid)) low = mid + 1
    else high = mid
  }
  return low
}

async function eventsSince(session, from) {
  const end = await sessionLength(session)
  const out = []
  let start = from
  while (start < end) {
    const upto = Math.min(end, start + 128)
    let page = []
    // DSH 0.3.0-rc.4：会话事件读取改为异步 readEvents（旧的 eventAt/snapshotEvents 已弃用）。
    try { page = (await session.readEvents(start, upto)) ?? [] } catch { page = [] }
    for (const ev of page) out.push(ev)
    start = upto
  }
  return out
}

function contentText(message) {
  const out = []
  for (const c of message?.content ?? []) {
    if (c?.type === 'text' && typeof c.text === 'string') out.push(c.text)
  }
  return out.join('\n')
}

function prettyArgs(raw) {
  try { return JSON.stringify(JSON.parse(raw), null, 2) } catch { return String(raw ?? '') }
}

function fenceFor(text, lang = '') {
  const s = String(text ?? '')
  const runs = s.match(/`+/g) ?? []
  const longest = runs.reduce((m, r) => Math.max(m, r.length), 0)
  const fence = '`'.repeat(Math.max(3, longest + 1))
  return `${fence}${lang}\n${s}\n${fence}`
}

/** 从一轮的会话事件中提取：思考过程、正文、工具调用（含参数与对应结果）与 Token 用量。 */
function collectTurn(events) {
  const calls = []
  const items = []
  const usage = { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 }
  let endReason
  let eventCount = 0
  let text = ''
  const callById = new Map()

  for (const ev of events) {
    if (!ev) continue
    eventCount++
    if (ev.type === 'assistant/message') {
      const d = ev.data ?? {}
      const u = d.usage
      if (u && typeof u === 'object') {
        for (const k of Object.keys(usage)) if (Number.isFinite(u[k])) usage[k] += u[k]
      }
      const blocks = d.message?.content ?? []
      const step = d.step
      let stepText = ''
      for (const c of blocks) {
        if (!c) continue
        if (c.type === 'reasoning' && typeof c.text === 'string' && c.text.trim()) {
          items.push({ kind: 'reasoning', step, text: c.text.trim() })
        } else if (c.type === 'text' && typeof c.text === 'string' && c.text.trim()) {
          stepText += (stepText ? '\n\n' : '') + c.text.trim()
          items.push({ kind: 'text', step, text: c.text.trim() })
        } else if (c.type === 'tool-call') {
          const name = String(c.name ?? c.toolName ?? '?')
          const id = String(c.id ?? c.callId ?? '')
          calls.push(name)
          const item = { kind: 'call', step, id, name, arguments: c.arguments, result: null, isError: false }
          items.push(item)
          if (id) callById.set(id, item)
        }
      }
      if (stepText.trim()) text = stepText.trim()
    } else if (ev.type === 'tool/result') {
      const m = ev.data?.message ?? {}
      const id = String(m.toolCallId ?? ev.data?.callId ?? '')
      let item = id ? callById.get(id) : undefined
      if (!item) {
        for (let i = items.length - 1; i >= 0; i--) {
          if (items[i].kind === 'call' && items[i].result === null) { item = items[i]; break }
        }
      }
      if (item) {
        item.result = contentText(m)
        item.isError = Boolean(m.isError ?? ev.data?.isError ?? ev.data?.error)
      }
    } else if (ev.type === 'turn/end') {
      endReason = ev.data?.reason
    }
  }
  return { items, text, calls, usage, endReason, eventCount }
}

function renderDetail(out) {
  const parts = []
  const reasoning = out.items.filter((i) => i.kind === 'reasoning')
  const calls = out.items.filter((i) => i.kind === 'call')

  parts.push('### 思考过程', '')
  parts.push(reasoning.length ? reasoning.map((r) => `（第 ${r.step ?? '?'} 步）\n\n${r.text}`).join('\n\n') : '（无）', '')

  parts.push('### 正文', '', out.text || '（无文本输出）', '')

  parts.push('### 工具调用与结果', '')
  if (!calls.length) {
    parts.push('（无）', '')
  } else {
    calls.forEach((c, i) => {
      parts.push(`#### ${i + 1}. \`${c.name}\`（第 ${c.step ?? '?'} 步）`, '')
      parts.push(`- 调用 ID：\`${c.id || '?'}\``, '')
      parts.push('参数：', '', fenceFor(prettyArgs(c.arguments), 'json'), '')
      parts.push(`结果${c.isError ? '（错误）' : ''}：`, '', fenceFor(c.result ?? '（无结果）', 'text'), '')
    })
  }

  parts.push('### Token 用量', '')
  parts.push(`- 输入 ${out.usage.inputTokens}（缓存命中 ${out.usage.cacheReadTokens}，缓存写入 ${out.usage.cacheWriteTokens}），输出 ${out.usage.outputTokens}，合计 ${out.usage.totalTokens}`, '')
  return parts.join('\n')
}

function reasonFailure(reason, idleError) {
  if (reason?.kind === 'error') return (typeof reason?.error?.message === 'string' && reason.error.message) || (idleError instanceof Error && idleError.message) || '模型请求出错'
  if (reason?.kind === 'aborted') return '会话被中止'
  if (reason?.kind === 'max-tokens') return '输出超出长度上限'
  if (reason?.kind === 'refusal' || reason?.kind === 'blocked') return '模型拒绝继续'
  if (!reason && idleError) return idleError instanceof Error ? idleError.message : String(idleError)
  return ''
}

/* ---------------- 超时 / 停止控制 ---------------- */
const AI_TIMEOUT_ENV = 'DSH_COC7E_AI_TIMEOUT_MS'
const DEFAULT_AI_TIMEOUT_MS = 15 * 60 * 1000

/** 等待 AI 会话 whenIdle() 的超时（毫秒）：DSH_COC7E_AI_TIMEOUT_MS，非法值回退 15 分钟。 */
function aiTimeoutMs() {
  const raw = process.env[AI_TIMEOUT_ENV]
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_AI_TIMEOUT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : DEFAULT_AI_TIMEOUT_MS
}

function makeRun(fields) {
  let resolveStop
  let resolveDone
  const stopPromise = new Promise((r) => { resolveStop = r })
  const done = new Promise((r) => { resolveDone = r })
  return {
    ...fields,
    stop: false,
    stopReason: '',
    finalized: false,
    settled: false,
    stopPromise,
    done,
    _stopResolve: resolveStop,
    _doneResolve: resolveDone,
  }
}

function stopRun(run, reason) {
  if (!run || run.stop) return false
  run.stop = true
  run.stopReason = reason
  try { run._stopResolve() } catch { /* ignore */ }
  return true
}

/** 等待 whenIdle()：与超时、手动停止竞争；超时时主动把本次运行标记为 timeout。 */
async function waitForIdle(run, agent) {
  const timeoutMs = aiTimeoutMs()
  let timer
  const idle = Promise.resolve().then(() => agent.whenIdle()).then(
    () => ({ kind: 'idle' }),
    (error) => ({ kind: 'idle-error', error }),
  )
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => {
      resolve({ kind: 'timeout', timeoutMs })
      stopRun(run, 'timeout')
    }, timeoutMs)
  })
  const stopped = run.stopPromise.then(() => ({ kind: 'stopped' }))
  try {
    return await Promise.race([idle, timeout, stopped])
  } finally {
    clearTimeout(timer)
  }
}

function emptyTurn(from, failure = '') {
  return {
    items: [], text: '', calls: [],
    usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0 },
    failure, endReason: null, eventCount: 0, from, to: from,
  }
}

function writeState(state) {
  try {
    const dir = runDir(state.testId)
    fs.mkdirSync(dir, { recursive: true })
    const { _dir, ...clean } = state
    fs.writeFileSync(path.join(dir, 'state.json'), JSON.stringify(clean, null, 2), 'utf8')
    fs.writeFileSync(path.join(playDir(), 'current.json'), JSON.stringify({ testId: state.testId }), 'utf8')
  } catch { /* ignore */ }
}

function appendTranscript(dir, text) {
  try { fs.appendFileSync(path.join(dir, 'transcript.md'), text, 'utf8') } catch { /* ignore */ }
}

function playerSheetText(sheet) {
  const pick = {
    name: sheet.name, occupation: sheet.occupation, gender: sheet.gender, age: sheet.age, era: sheet.era,
    attributes: sheet.attributes, derived: sheet.derived, skills: sheet.skills,
    weapons: sheet.weapons ?? [], items: sheet.items ?? [], background: sheet.background ?? '', assets: sheet.assets ?? null,
  }
  return JSON.stringify(pick)
}

function playerPersona(sheet) {
  return [
    '你是《克苏鲁的呼唤》第七版（CoC 7e）的玩家，不是守秘人（KP）。KP 会叙述世界、扮演 NPC 并裁定检定；你只控制下面这名调查员（角色卡 JSON）：',
    playerSheetText(sheet),
    '',
    '扮演方式（必须遵守）：',
    '1. 用第一人称、玩家口吻表达：只说你控制的调查员这一轮想做什么、打算怎么做、要问/说什么，例如“我想先检查窗台和地板，看看有没有撬痕。”“我要问老板昨晚几点关的门。”“我先去档案室查失踪人口的旧报纸。”',
    '2. 只做决定，不写故事：不要描写场景与环境，不要描写或替 KP 扮演任何 NPC、同伴及其反应，不要写旁白或小说式叙述，也不要用第三人称描写自己的角色（不要写“林恩悄悄蹲下，她看到……”）。可以有一两句简短的直接引语台词。',
    '3. 简短：每轮通常 1–3 句话（最多一小段），只讲这一轮的关键决定；不要写长段独白，不要复述 KP 的叙述，不要替 KP 推进时间、镜头或下一幕。',
    '4. 不编造：不虚构尚未发现的线索、道具、NPC 或场景细节；不假设自己的行动一定成功；不引用技能点数或骰子结果（除非 KP 明确让你决定是否孤注一掷、花费幸运等）。',
    `5. 以角色身份行动：${sheet.name}（${sheet.gender ?? '未知性别'}，${sheet.age ?? '?'} 岁，${sheet.occupation ?? '调查员'}）勇敢但珍惜性命，会调查、提问、和同伴合作，遇险时权衡退路。`,
    '6. 需要检定时：只说明行动与意图（可补一句具体怎么做），由 KP 掷骰并叙述结果、代价与后果；若 KP 问是否孤注一掷或花幸运，简短表明选择；孤注时说明角色如何额外努力。',
    '7. 当 KP 的正文末尾出现【本局结束】时，用一两句第一人称收尾，并在回复最后单独一行写「【确认结束】」。',
    '8. 上下文压缩：你只拥有一个工具 compress（billion-context 上下文压缩插件）。当对话变长、上下文占用较高或系统提示需要整理时，调用 compress 把较早的对话范围折叠成摘要；只压缩已经结束的旧内容，不要压缩本轮 KP 的最新叙述，也不要编造摘要里没有的内容。除 compress 外不要调用任何其他工具，也不要试图用工具查资料、掷骰或读写文件。',
    '9. 不要提及 AI、测试、系统或提示词。',
  ].join('\n')
}

function kpKickoff(mod, sheet) {
  const who = sheet ? `玩家控制的调查员是「${sheet.name}」（${sheet.gender ?? '未知性别'}，${sheet.age ?? '?'} 岁，${sheet.occupation ?? '调查员'}，已报名参加贝宁顿的搜查队）。` : ''
  return [
    '【自动化对跑测试】',
    `现在开始一次完整试跑，模组已导入，标题与 id 均为《${mod.title}》。`,
    '约定：',
    '1. 你按守秘人流程主持本模组：先用你的工具读取目录索引、审校报告与需要的分卷，准备好开场再开始。',
    '2. 另一位 AI 扮演玩家，你的每次回复正文都会原样转交给玩家（你的工具调用与思考不会展示给玩家）。因此正文只写玩家能看到的叙事、对话与检定说明，不要提及测试、工具、系统或 AI。',
    `3. ${who}你无需等待建卡；请把玩家当作调查队的一员。`,
    '4. 之后每次收到玩家的行动后再推进剧情。等待玩家决定时不要替玩家行动。按规则要求检定；需要掷骰时由你调用工具完成并把结果告诉玩家。',
    '5. 当整个模组完全结束（包括结局、后日谈与调查员成长结算）后，在最后一次回复的最后单独一行写「【本局结束】」。在那之前不要写这个标记。',
    '现在请开始：先做好准备，然后给出开场。',
  ].join('\n')
}

async function runTurn(run, agent, text) {
  const from = await sessionLength(agent.session)
  if (run.stop) return { ...emptyTurn(from), stopped: true }
  agent.followup({ role: 'user', content: [{ type: 'text', text }], source: { kind: 'user' } })
  const idle = await waitForIdle(run, agent)
  if (idle.kind === 'timeout') {
    const failure = `等待模型响应超时（${idle.timeoutMs} 毫秒），已停止自动对跑。`
    run.timeoutError = failure
    return { ...emptyTurn(from, failure), timedOut: true }
  }
  if (idle.kind === 'stopped' || run.stop) return { ...emptyTurn(from), stopped: true }
  const idleError = idle.kind === 'idle-error' ? idle.error : undefined
  const events = await eventsSince(agent.session, from)
  const out = collectTurn(events)
  const failure = reasonFailure(out.endReason, idleError)
  return { ...out, failure, from, to: await sessionLength(agent.session) }
}

function logTurn(state, round, who, input, out, ms, attempt = 1) {
  const text = out.text || '（无文本输出）'
  const calls = out.calls?.length ? out.calls.join('、') : '无'
  const sections = [
    '',
    '---',
    '',
    `## 第 ${round} 轮 · ${who}${attempt > 1 ? `（第 ${attempt} 次尝试）` : ''}`,
    '',
    `- 时间：${nowIso()}（用时 ${Math.round(ms / 1000)} 秒）`,
    `- 工具调用：${calls}`,
    `- 失败：${out.failure || '无'}`,
    '',
  ]
  if (who === 'KP' && round === 1 && attempt === 1) {
    sections.push('### 输入（开场设定）', '', input, '')
  }
  sections.push(renderDetail(out), '')
  appendTranscript(state._dir, sections.join('\n'))
  state.updatedAt = nowIso()
  state.last = { who, at: nowIso(), calls: out.calls ?? [], text: text.slice(0, 700) }
  if (who === 'KP') state.kp.turns = (state.kp.turns ?? 0) + 1
  else state.player.turns = (state.player.turns ?? 0) + 1
  writeState(state)
}

async function runOne(run, who, label, agent, input, state, round) {
  let last = null
  for (let attempt = 1; attempt <= 2; attempt++) {
    if (run.stop || run.finalized) break
    const startedAt = Date.now()
    let out
    try {
      out = await runTurn(run, agent, input)
    } catch (err) {
      out = { items: [], text: '', calls: [], usage: {}, failure: err?.message ?? String(err), endReason: null, eventCount: 0 }
    }
    last = out
    const ms = Date.now() - startedAt
    if (!run.finalized && !out.stopped) logTurn(state, round, label, input, out, ms, attempt)
    if (out.timedOut) return out
    if (!out.failure && out.text.trim()) return out
    if (attempt === 1 && !run.stop) {
      input = input + '\n\n（系统提示：上一轮没有产生可用正文或请求失败，请继续，直接给出你的回复正文。）'
      continue
    }
    if (!out.failure && !out.text.trim() && !run.stop) out.failure = '空回复'
    return out
  }
  return last ?? emptyTurn(0)
}

/** 幂等收尾：落盘 state、dispose 两个会话句柄、释放 currentRun 锁。 */
function finalizeRun(run) {
  if (!run.finalizePromise) {
    run.finalizePromise = (async () => {
      if (run.finalized) return
      run.finalized = true
      const { state } = run
      try {
        state.finishedAt = state.finishedAt || nowIso()
        state.updatedAt = nowIso()
        writeState(state)
      } catch { /* ignore */ }
      // 先释放运行锁，再等待 dispose，保证停止/超时后立刻可重新启动
      if (currentRun === run) currentRun = null
      try { await run.kpHandle?.dispose?.() } catch { /* ignore */ }
      try { await run.playerHandle?.dispose?.() } catch { /* ignore */ }
      run.settled = true
      try { run._stopResolve() } catch { /* ignore */ }
      try { run._doneResolve() } catch { /* ignore */ }
    })()
  }
  return run.finalizePromise
}

async function orchestrate(run, mod, sheet, opts = {}) {
  const { state, kpAgent, playerAgent } = run
  try {
    if (run.finalized) return
    state.status = 'running'
    state.error = ''
    state.summary = ''
    state.stopReason = ''
    state.updatedAt = nowIso()
    if (opts.resumeInput) state._dir = runDir(state.testId)
    writeState(state)
    if (!opts.resumeInput) {
      appendTranscript(state._dir, [
        `# AI 自动对跑记录 · ${mod.title}`,
        '',
        `- 测试 ID：${state.testId}`,
        `- 模组 id：${mod.id}`,
        `- 工作区：${state.cwd}`,
        `- 模型：${JSON.stringify(state.route)}`,
        `- 开始：${state.startedAt}`,
        '- 说明：每轮包含输入（首轮）、思考过程、正文、工具调用参数与结果、Token 用量。',
        '',
      ].join('\n'))
    }
    let kpMessage = opts.resumeInput ? `【玩家的行动】\n${opts.resumeInput}` : kpKickoff(mod, sheet)
    let round = Number(opts.startRound) || 0
    let stalled = 0

    while (!run.stop && !run.finalized) {
      round++
      const kp = await runOne(run, 'kp', 'KP', kpAgent, kpMessage, state, round)
      if (run.stop || run.finalized) break
      if (kp.failure) {
        state.status = 'error'
        state.error = `KP 回合失败：${kp.failure}`
        break
      }
      const kpText = kp.text
      const kpEndMarker = /【本局结束】/.test(kpText)
      const playerInput = kpEndMarker
        ? `${kpText}\n\n（KP 的叙述已出现结束标记【本局结束】。请给调查员一个简短尾声，然后在回复末尾单独一行写「【确认结束】」。）`
        : kpText
      const pl = await runOne(run, 'player', '玩家', playerAgent, playerInput, state, round)
      if (run.stop || run.finalized) break
      if (pl.failure) {
        state.status = 'error'
        state.error = `玩家回合失败：${pl.failure}`
        break
      }
      state.exchanges = round
      state.updatedAt = nowIso()
      writeState(state)
      if (kpEndMarker || /【确认结束】/.test(pl.text)) {
        state.status = 'ended'
        state.summary = '模组结束标记已出现，对跑完成。'
        break
      }
      const key = `${kpText.slice(0, 80)}::${pl.text.slice(0, 80)}`
      if (key === state._lastKey) stalled++
      else stalled = 0
      state._lastKey = key
      if (stalled >= 3) {
        state.status = 'error'
        state.error = '连续三轮回复几乎相同，疑似卡死，已停止。'
        break
      }
      if (round >= state.maxExchanges) {
        state.status = 'max-exchanges'
        state.summary = `达到最大交换轮数 ${state.maxExchanges}，对跑停止。`
        break
      }
      kpMessage = `【玩家的行动】\n${pl.text}`
    }
    if (run.stop && !run.finalized) {
      if (run.stopReason === 'timeout') {
        state.status = 'error'
        state.error = run.timeoutError || '等待模型响应超时，已停止自动对跑。'
        state.stopReason = 'timeout'
      } else {
        state.status = 'stopped'
        state.summary = '已被手动停止。'
        state.error = '用户已停止自动对跑测试。'
        state.stopReason = 'user'
      }
    }
  } catch (err) {
    if (!run.finalized) {
      if (run.stop && run.stopReason !== 'timeout') {
        state.status = 'stopped'
        state.summary = '已被手动停止。'
        state.error = '用户已停止自动对跑测试。'
        state.stopReason = 'user'
      } else {
        state.status = 'error'
        state.error = run.stopReason === 'timeout'
          ? (run.timeoutError || '等待模型响应超时，已停止自动对跑。')
          : (err?.message ?? String(err))
        if (run.stopReason === 'timeout') state.stopReason = 'timeout'
      }
    }
  } finally {
    await finalizeRun(run)
  }
}

function makePlayerSetup(sheet) {
  return async (agentCtx) => {
    // 玩家会话不挂预设：上下文压缩由宿主级 billion-context 插件（compress 工具）负责，
    // 这里只放行 compress 一个工具，其余工具全部隐藏。
    const tools = agentCtx?.tools
    if (typeof tools?.restrict === 'function') tools.restrict({ allow: ['compress'] })
    const prompt = agentCtx?.systemPrompt
    if (typeof prompt?.section === 'function' && sheet) {
      const order = typeof prompt.getSectionOrder === 'function' ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 10
      prompt.section({ name: 'coc7e:playtest-player', order: Number.isFinite(order) ? order : 10, text: playerPersona(sheet) })
    }
  }
}

function makeKpSetup(presets, kpPresetId) {
  return async (agentCtx) => { await presets.mount(agentCtx, kpPresetId) }
}

async function resolveKeeperPreset(presets) {
  let presetList = []
  try { presetList = (await presets.list()) ?? [] } catch { presetList = [] }
  const keeper = presetList.find((p) => p?.id === 'coc7e-keeper' && !p.broken)
  if (!keeper) {
    throw new Error('找不到可用的守秘人预设 coc7e-keeper。可用预设：' + presetList.map((p) => `${p?.id}${p?.broken ? '(broken:' + p.broken + ')' : ''}`).join('、'))
  }
  const resolvedKeeper = await presets.resolve('coc7e-keeper')
  return { presetList, kpPresetId: resolvedKeeper?.id ?? 'coc7e-keeper' }
}

export async function startPlaytest(host, body = {}) {
  if (currentRun) throw new Error(`已有自动对跑测试在运行：${currentRun.testId}`)
  const moduleId = String(body.moduleId ?? '古茂密林之中')
  const mod = C.getModule(moduleId)
  if (!mod) throw new Error(`模组不存在：${moduleId}`)
  const cwd = path.resolve(String(body.cwd ?? ''))
  if (!body.cwd || !fs.existsSync(cwd)) throw new Error(`工作区目录不存在：${cwd}`)
  const maxExchanges = Math.max(1, Math.min(300, Math.floor(Number(body.maxExchanges) || 40)))

  const agents = host?.get?.('agents')
  const presets = host?.get?.('agentPresets')
  const route = defaultRoute(host)
  if (!agents?.create) throw new Error('agents 服务不可用')
  if (!route) throw new Error('没有可用的默认模型')
  if (!presets?.resolve || !presets?.mount) throw new Error('agentPresets 服务不可用')
  const { presetList, kpPresetId } = await resolveKeeperPreset(presets)

  let sheet = null
  const sheetName = String(body.playerSheetName ?? '').trim()
  if (sheetName) {
    const f = path.join(cwd, '.coc7e', 'sheets', `${C.slug(sheetName)}.json`)
    if (!fs.existsSync(f)) throw new Error(`找不到暂存角色卡：${f}`)
    sheet = JSON.parse(fs.readFileSync(f, 'utf8'))
  }

  const testId = `pt-${nowIso().replace(/[-:TZ.]/g, '').slice(0, 14)}-${crypto.randomUUID().slice(0, 6)}`
  const dir = runDir(testId)
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'transcript.md'), '', 'utf8')
  const kpSessionId = `coc7e-play-kp-${crypto.randomUUID()}`
  const playerSessionId = `coc7e-play-pc-${crypto.randomUUID()}`
  const state = {
    testId, status: 'starting', moduleId: mod.id, moduleTitle: mod.title, cwd,
    startedAt: nowIso(), updatedAt: nowIso(), finishedAt: '', error: '', summary: '',
    exchanges: 0, maxExchanges, route,
    presets: presetList.map((p) => ({ id: p?.id, name: p?.name, broken: p?.broken })),
    kp: { sessionId: kpSessionId, preset: kpPresetId, turns: 0 },
    player: { sessionId: playerSessionId, preset: null, turns: 0, sheet: sheet?.name ?? null },
    last: null, _dir: dir,
  }
  writeState(state)
  let kpHandle
  let playerHandle
  try {
    kpHandle = await agents.create({
      sessionId: kpSessionId,
      meta: { cwd, agentPreset: kpPresetId },
      agentOptions: route,
      setup: makeKpSetup(presets, kpPresetId),
    })
    playerHandle = await agents.create({
      sessionId: playerSessionId,
      meta: { cwd },
      agentOptions: route,
      setup: makePlayerSetup(sheet),
    })
  } catch (err) {
    state.status = 'error'
    state.error = `会话创建失败：${err?.message ?? String(err)}`
    state.finishedAt = nowIso()
    writeState(state)
    try { await kpHandle?.dispose?.() } catch { /* ignore */ }
    try { await playerHandle?.dispose?.() } catch { /* ignore */ }
    throw new Error(state.error)
  }
  try { kpHandle.agent?.ctx?.get?.('sessionTitle')?.rename?.(kpHandle.agent.session, `AI对跑·KP·${mod.title}`) } catch { /* ignore */ }
  try { playerHandle.agent?.ctx?.get?.('sessionTitle')?.rename?.(playerHandle.agent.session, `AI对跑·玩家·${mod.title}`) } catch { /* ignore */ }

  const run = makeRun({ testId, state, kpHandle, playerHandle, kpAgent: kpHandle.agent, playerAgent: playerHandle.agent })
  currentRun = run
  void orchestrate(run, mod, sheet)
  return {
    testId, kpSessionId, playerSessionId, stateFile: path.join(dir, 'state.json'), transcriptFile: path.join(dir, 'transcript.md'),
    presets: state.presets, route, kpPreset: kpPresetId, sheet: sheet?.name ?? null,
  }
}

export function playtestStatus() {
  try {
    const cur = C.readJson(path.join(playDir(), 'current.json'))
    if (cur?.testId) {
      const st = C.readJson(path.join(runDir(cur.testId), 'state.json'))
      if (st) return st
    }
  } catch { /* ignore */ }
  return null
}

export async function resumePlaytest(host, body = {}) {
  if (currentRun) throw new Error(`已有自动对跑测试在运行：${currentRun.testId}`)
  const cur = C.readJson(path.join(playDir(), 'current.json'))
  const testId = String(body.testId ?? cur?.testId ?? '')
  if (!testId) throw new Error('找不到可继续的自动对跑测试。')
  const dir = runDir(testId)
  const state = JSON.parse(fs.readFileSync(path.join(dir, 'state.json'), 'utf8'))
  state._dir = dir
  if (state.status === 'running') throw new Error('该测试仍在运行中。')
  const mod = C.getModule(state.moduleId)
  if (!mod) throw new Error(`模组不存在：${state.moduleId}`)
  const agents = host?.get?.('agents')
  const presets = host?.get?.('agentPresets')
  const route = defaultRoute(host) ?? state.route
  if (!agents?.resume) throw new Error('agents 服务不可用')
  if (!presets?.resolve || !presets?.mount) throw new Error('agentPresets 服务不可用')
  if (!route) throw new Error('没有可用的默认模型')
  const { kpPresetId } = await resolveKeeperPreset(presets)

  let sheet = null
  const sheetName = state.player?.sheet
  if (sheetName) {
    const f = path.join(state.cwd, '.coc7e', 'sheets', `${C.slug(sheetName)}.json`)
    if (fs.existsSync(f)) sheet = JSON.parse(fs.readFileSync(f, 'utf8'))
  }

  const extra = Math.max(1, Math.min(200, Math.floor(Number(body.extraExchanges) || 15)))
  state.maxExchanges = Math.max(1, Math.min(400, Math.floor(Number(body.maxExchanges) || (Number(state.maxExchanges) || 40) + extra)))
  state.status = 'running'
  state.error = ''
  state.summary = ''
  state.finishedAt = ''
  state.updatedAt = nowIso()
  state.route = route

  let kpHandle
  let playerHandle
  try {
    kpHandle = await agents.resume({
      resumeSessionId: state.kp.sessionId,
      agentOptions: route,
      setup: makeKpSetup(presets, kpPresetId),
    })
    playerHandle = await agents.resume({
      resumeSessionId: state.player.sessionId,
      agentOptions: route,
      setup: makePlayerSetup(sheet),
    })
  } catch (err) {
    state.status = 'error'
    state.error = `会话恢复失败：${err?.message ?? String(err)}`
    state.finishedAt = nowIso()
    writeState(state)
    try { await kpHandle?.dispose?.() } catch { /* ignore */ }
    try { await playerHandle?.dispose?.() } catch { /* ignore */ }
    throw new Error(state.error)
  }

  // 以玩家会话事件为准获取上一轮玩家输出。
  let lastPlayerText = ''
  try {
    const pSession = playerHandle.agent.session
    const total = await sessionLength(pSession)
    const recent = await eventsSince(pSession, Math.max(0, total - 500))
    let derived = ''
    for (const ev of recent) {
      if (ev?.type !== 'assistant/message') continue
      let ts = ''
      for (const c of ev.data?.message?.content ?? []) {
        if (c?.type === 'text' && typeof c.text === 'string') ts += c.text
      }
      const t = ts.trim()
      if (t) derived = t
    }
    if (derived) lastPlayerText = derived
  } catch { /* ignore */ }
  if (!lastPlayerText) {
    try { await kpHandle?.dispose?.() } catch { /* ignore */ }
    try { await playerHandle?.dispose?.() } catch { /* ignore */ }
    state.status = 'error'
    state.error = '无法从玩家会话事件读取上一轮玩家输出。'
    state.finishedAt = nowIso()
    writeState(state)
    throw new Error(state.error)
  }

  const run = makeRun({ testId, state, kpHandle, playerHandle, kpAgent: kpHandle.agent, playerAgent: playerHandle.agent })
  currentRun = run
  const startRound = Number(state.exchanges) || 0
  writeState(state)
  void orchestrate(run, mod, sheet, { resumeInput: lastPlayerText, startRound })
  return {
    testId, resumed: true, kpSessionId: state.kp.sessionId, playerSessionId: state.player.sessionId,
    stateFile: path.join(dir, 'state.json'), transcriptFile: path.join(dir, 'transcript.md'),
    maxExchanges: state.maxExchanges, startRound, route, kpPreset: kpPresetId,
  }
}

/**
 * 停止自动对跑：立即打断正在等待的 whenIdle()，落盘 stopped 状态，dispose 两个会话句柄并释放运行锁。
 * 返回 { stopped, testId?, status?, error? }；之后可以 resumePlaytest() 或重新 startPlaytest()。
 */
export async function stopPlaytest() {
  const run = currentRun
  if (!run || run.finalized) return { stopped: false, running: false }
  const testId = run.testId
  stopRun(run, 'cancelled')
  // 正常路径下 orchestrate 会被 stopPromise 唤醒并完成收尾；等待它把 state/dispose/锁都处理完。
  const finished = await Promise.race([
    run.done.then(() => true),
    new Promise((resolve) => { const t = setTimeout(() => resolve(false), 5000); if (t.unref) t.unref() }),
  ])
  if (!finished && !run.finalized) {
    // 兜底：等待循环没能及时退出时，也强制落盘 stopped 并释放锁（finalizeRun 幂等，不会重复写盘/重复 dispose）。
    const { state } = run
    if (state.status === 'running' || state.status === 'starting') {
      state.status = 'stopped'
      state.summary = '已被手动停止。'
      state.error = '用户已停止自动对跑测试。'
      state.stopReason = 'user'
    }
    await finalizeRun(run)
  }
  const state = run.state
  return { stopped: true, testId, status: state.status, ...(state.error ? { error: state.error } : {}) }
}

/**
 * 启动迁移（DSH 重启后调用）：把没有存活实例却仍标着 running/starting 的对跑测试标为 error（中断），
 * 并清理内存里失效的 currentRun 锁。不影响当前进程内仍在运行的测试。
 * 返回 { recovered: number, testIds: string[] }。
 */
export function recoverInterruptedPlaytests() {
  const recovered = []
  try {
    const base = playDir()
    if (!fs.existsSync(base)) return { recovered: 0, testIds: [] }
    for (const ent of fs.readdirSync(base, { withFileTypes: true })) {
      if (!ent.isDirectory()) continue
      const testId = ent.name
      if (currentRun && currentRun.testId === testId && !currentRun.finalized) continue
      const file = path.join(base, testId, 'state.json')
      const state = C.readJson(file)
      if (!state || (state.status !== 'running' && state.status !== 'starting')) continue
      state.status = 'error'
      state.error = 'DSH 重启导致自动对跑测试中断；可重试 resumePlaytest 继续，或重新开始新的对跑测试。'
      state.stopReason = 'restart'
      state.finishedAt = state.finishedAt || nowIso()
      state.updatedAt = nowIso()
      const { _dir, ...clean } = state
      try {
        fs.writeFileSync(file, JSON.stringify(clean, null, 2), 'utf8')
        recovered.push(testId)
      } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
  if (currentRun && currentRun.finalized) currentRun = null
  return { recovered: recovered.length, testIds: recovered }
}
