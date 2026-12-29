// reader.js — 模组「AI 精读」：导入时由插件开启一个独立的轻量 Agent 会话，
// 只给它 reader_* 工具，让模型通读原文、按内容逻辑分卷并写详细整理（parts/part-NN.md + index.md）。
// 这样切分不再依赖固定页数/字数，而是由 AI 按内容结构决定。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as C from './core.js'
import { startReview, clearReview } from './reviewer.js'

const SECTION_NAME = 'coc7e:reader'
const READ_LIMIT = 14000

/** 同时运行的 AI 精读：moduleId -> run（运行锁 + 停止信号） */
const activeRuns = new Map()
const AI_TIMEOUT_ENV = 'DSH_COC7E_AI_TIMEOUT_MS'
const DEFAULT_AI_TIMEOUT_MS = 15 * 60 * 1000

/* ---------------- 小工具 ---------------- */
function moduleDir(id) { return path.join(C.DIRS.modules, C.slug(id)) }
function metaFile(id) { return path.join(moduleDir(id), 'module.json') }
function metaOf(id) { return C.readJson(metaFile(id)) ?? {} }
function moduleAlive(id) {
  try { return fs.existsSync(metaFile(id)) && !!C.getModule(id) } catch { return false }
}
function saveMeta(id, meta) {
  // 模组已被删除时绝不重建目录/写盘（避免晚到的收尾让已删除模组复活）
  if (!fs.existsSync(metaFile(id))) throw new Error(`模组不存在：${id}`)
  C.writeJson(metaFile(id), meta)
}

/* ---------------- 超时 / 停止控制 ---------------- */
/** 等待 whenIdle() 的超时（毫秒）：DSH_COC7E_AI_TIMEOUT_MS，非法值回退 15 分钟。 */
function aiTimeoutMs() {
  const raw = process.env[AI_TIMEOUT_ENV]
  if (raw === undefined || raw === null || String(raw).trim() === '') return DEFAULT_AI_TIMEOUT_MS
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.max(1, Math.floor(n)) : DEFAULT_AI_TIMEOUT_MS
}

function makeRun(id, sessionId) {
  let resolveStop
  let resolveDone
  const stopPromise = new Promise((r) => { resolveStop = r })
  const done = new Promise((r) => { resolveDone = r })
  return {
    id, sessionId, handle: null, agent: null, status: '',
    stop: false, stopReason: '', settled: false, disposePromise: null,
    stopPromise, done, _stopResolve: resolveStop, _doneResolve: resolveDone,
  }
}

function stopRun(run, reason) {
  if (!run || run.stop) return false
  run.stop = true
  run.stopReason = reason
  try { run._stopResolve() } catch { /* ignore */ }
  return true
}

function attachHandle(run, handle) {
  run.handle = handle
  run.agent = handle?.agent ?? null
  return run.agent
}

function disposeRun(run) {
  if (run.disposePromise) return run.disposePromise
  if (!run.handle) return Promise.resolve()
  run.disposePromise = Promise.resolve().then(() => run.handle?.dispose?.()).catch(() => {})
  return run.disposePromise
}

function stopFailureText(kind) {
  if (kind === 'deleted') return '模组已删除，AI 精读已取消。'
  if (kind === 'timeout') return 'AI 精读超时，已中止会话。'
  return 'AI 精读已取消/停止。'
}

/** 等待 whenIdle()：与超时、取消信号竞争，超时/取消都会立即返回。 */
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

function guardTool(def, run) {
  return {
    ...def,
    async execute(args, exec) {
      if (run.stop) throw new Error(stopFailureText(run.stopReason))
      return def.execute(args, exec)
    },
  }
}

function segmentsOf(m) {
  const blocks = C.moduleBlocks(m?.text ?? '')
  return blocks.map((b, i) => ({ n: i + 1, label: b.label, page: b.page || 0, text: b.text || '' }))
}

function mergeRanges(parts) {
  const ranges = (Array.isArray(parts) ? parts : [])
    .filter((p) => Number.isFinite(p?.from) && Number.isFinite(p?.to))
    .map((p) => [Math.min(p.from, p.to), Math.max(p.from, p.to)])
    .sort((a, b) => a[0] - b[0])
  const merged = []
  for (const r of ranges) {
    const last = merged[merged.length - 1]
    if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1])
    else merged.push([...r])
  }
  return merged
}

function uncoveredRanges(parts, total) {
  const n = Number(total) || 0
  const merged = mergeRanges(parts)
  const gaps = []
  let cur = 1
  for (const [a, b] of merged) {
    if (a > cur) gaps.push([cur, a - 1])
    cur = Math.max(cur, b + 1)
  }
  if (cur <= n) gaps.push([cur, n])
  return gaps.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join('、')
}

function formatRange(segs, from, to) {
  if (from === to) return segs[from - 1]?.label ?? `片段 ${from}`
  return `${segs[from - 1]?.label ?? `片段 ${from}`} – ${segs[to - 1]?.label ?? `片段 ${to}`}`
}

/* ---------------- 给精读 Agent 的工具 ---------------- */
const T = {
  output: {
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }],
  },
}

function readerTools(moduleId) {
  const outlines = () => {
    const m = C.getModule(moduleId)
    if (!m) throw new Error(`模组不存在：${moduleId}`)
    const segs = segmentsOf(m)
    return { m, segs }
  }

  return [
    {
      name: 'reader_outline',
      description: '列出待精读模组原文的全部片段（PDF 按页、文本按约 1500 字段）。返回每段编号、页码范围与字数。先调用它，再规划如何分卷阅读。',
      parameters: { type: 'object', properties: {}, required: [] },
      ...T,
      async execute() {
        const { m, segs } = outlines()
        const lines = segs.map((s) => {
          const preview = s.text.replace(/\s+/g, ' ').slice(0, 42)
          return `[${s.n}] ${s.label} · ${s.text.length} 字${preview ? ` · ${preview}` : ''}`
        })
        return { text: `《${m.title}》原文共 ${segs.length} 段、${String(m.text ?? '').length} 字。\n${lines.join('\n')}` }
      },
    },
    {
      name: 'reader_read',
      description: '按片段编号读取原文（1 起始，含端点）。一次读一段或连续若干段；返回内容过长时会截断并提示下一段编号，按提示续读即可。',
      parameters: {
        type: 'object',
        properties: {
          from: { type: 'integer', description: '起始片段编号（从 1 开始）' },
          to: { type: 'integer', description: '结束片段编号（含）；省略则只读 from 这一段' },
        },
        required: ['from'],
      },
      ...T,
      async execute(args) {
        const { segs } = outlines()
        if (!segs.length) return { text: '模组没有正文。' }
        const from = Math.max(1, Math.min(segs.length, Number(args.from) || 1))
        const to = Math.max(from, Math.min(segs.length, Number(args.to ?? args.from) || from))
        const parts = []
        let chars = 0
        let last = from - 1
        for (let n = from; n <= to; n++) {
          const s = segs[n - 1]
          const piece = `【${s.n} · ${s.label}】\n${s.text}`
          if (parts.length && chars + piece.length > READ_LIMIT) break
          parts.push(piece)
          chars += piece.length
          last = n
        }
        const tail = last < to ? `\n\n---（本次已到片段 ${last}；用 reader_read from=${last + 1} 继续）---` : ''
        return { text: parts.join('\n\n') + tail }
      },
    },
    {
      name: 'reader_find',
      description: '在原文中检索关键词（多个词用空格分隔），返回命中的片段编号与上下文，用于定位要精读或摘录的段落。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词，多个词用空格分隔' },
          limit: { type: 'integer', description: '最多返回条数，默认 10，上限 30' },
        },
        required: ['query'],
      },
      ...T,
      async execute(args) {
        const r = C.moduleSearch(moduleId, args.query, { maxHits: Math.max(1, Math.min(30, Number(args.limit) || 10)), width: 160 })
        if (!r.hits.length) return { text: `没有找到「${args.query}」。` }
        return { text: r.hits.map((h) => `[${h.index + 1}] ${h.label}（命中 ${h.score}）\n…${h.snippet}…`).join('\n\n') }
      },
    },
    {
      name: 'reader_write_part',
      description: '写一卷精读整理（详细 markdown）。from/to 是这卷覆盖的原文片段编号（含端点）。保存为 parts/part-NN.md，并记录覆盖范围。请按内容逻辑分卷，不要机械按固定页数分。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '这一卷的标题，如「第一幕：雨夜入镇」' },
          from: { type: 'integer', description: '起始片段编号（1 起始）' },
          to: { type: 'integer', description: '结束片段编号（含）' },
          markdown: { type: 'string', description: '这卷的详细整理（markdown 正文，不要包含一级标题）' },
        },
        required: ['title', 'from', 'to', 'markdown'],
      },
      ...T,
      async execute(args) {
        const { segs } = outlines()
        if (!segs.length) throw new Error('模组没有正文')
        const from = Math.max(1, Math.min(segs.length, Number(args.from) || 1))
        const to = Math.max(from, Math.min(segs.length, Number(args.to) || from))
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        const meta = metaOf(moduleId)
        const ai = meta.aiSplit ?? {}
        const list = Array.isArray(ai.parts) ? ai.parts : []
        const num = list.length + 1
        const name = `part-${String(num).padStart(2, '0')}.md`
        const title = String(args.title ?? '').trim() || `第 ${num} 卷`
        const rangeLabel = formatRange(segs, from, to)
        const partsDir = path.join(moduleDir(moduleId), 'parts')
        fs.mkdirSync(partsDir, { recursive: true })
        const head = `# ${title}\n\n> 原文范围：${rangeLabel}（片段 ${from}–${to}）· 约 ${md.length} 字\n\n`
        C.writeText(path.join(partsDir, name), head + md + '\n')
        const entry = { id: name.replace(/\.md$/, ''), file: `parts/${name}`, title, from, to, chars: md.length, range: rangeLabel }
        const next = {
          ...meta,
          aiSplit: { ...ai, parts: [...list, entry], lastWriteAt: new Date().toISOString() },
          parts: { count: num, mode: 'ai', index: 'index.md', createdAt: ai.startedAt ?? new Date().toISOString() },
        }
        saveMeta(moduleId, next)
        const gaps = uncoveredRanges(next.aiSplit.parts, segs.length)
        return {
          text: `已写入 ${name}（片段 ${from}–${to}，约 ${md.length} 字，标题「${title}」）。当前共 ${num} 卷。${gaps ? `尚未覆盖片段：${gaps}。` : '原文片段已全部覆盖。'}`,
        }
      },
    },
    {
      name: 'reader_write_index',
      description: '写模组的目录索引 index.md。请包含：分卷目录（文件名 + 标题 + 覆盖片段 + 主题）、每卷剧情概要、关键 NPC/地点/线索/法术/怪物/道具索引表（注明所在卷）、给 KP 的使用提示。',
      parameters: {
        type: 'object',
        properties: { markdown: { type: 'string', description: 'index.md 的完整 markdown 正文' } },
        required: ['markdown'],
      },
      ...T,
      async execute(args) {
        outlines()
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        const meta = metaOf(moduleId)
        const ai = meta.aiSplit ?? {}
        C.writeText(path.join(moduleDir(moduleId), 'index.md'), md + '\n')
        saveMeta(moduleId, {
          ...meta,
          aiSplit: { ...ai, indexWritten: true, indexChars: md.length, indexWrittenAt: new Date().toISOString() },
        })
        return { text: `index.md 已写入（${md.length} 字）。` }
      },
    },
    {
      name: 'reader_finish',
      description: '完成精读：确认已写至少一卷并已写目录索引后调用。调用后本次精读结束。',
      parameters: {
        type: 'object',
        properties: {
          note: { type: 'string', description: '可选的完成说明（分卷思路、未覆盖部分等），不超过 500 字' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        outlines()
        const meta = metaOf(moduleId)
        const ai = meta.aiSplit ?? {}
        const parts = Array.isArray(ai.parts) ? ai.parts : []
        if (!parts.length) throw new Error('还没有写任何分卷：先用 reader_write_part 写入至少一卷')
        if (!fs.existsSync(path.join(moduleDir(moduleId), 'index.md'))) throw new Error('还没有写目录索引：先用 reader_write_index 写 index.md')
        const note = String(args.note ?? '').trim().slice(0, 500)
        const total = Number(ai.segments) || 0
        const gaps = uncoveredRanges(parts, total)
        saveMeta(moduleId, {
          ...meta,
          aiSplit: { ...ai, status: 'done', finishedAt: new Date().toISOString(), note, uncovered: gaps, fallback: false },
        })
        return {
          text: `精读完成：共 ${parts.length} 卷${gaps ? `，未覆盖片段 ${gaps}` : '，原文全部覆盖'}。本次会话的任务到此结束，不要再调用任何工具，只需简短回复“已完成”。`,
        }
      },
    },
  ]
}

/* ---------------- 精读 Agent 的系统提示词 ---------------- */
function readerPrompt(m, segCount) {
  return [
    `你是《克苏鲁的呼唤》第 7 版（CoC 7e）模组的「精读编辑」。你的任务是把下面的模组原文逐段读完，按内容逻辑整理成若干卷（parts/part-NN.md）和一份目录索引（index.md），供之后的守秘人（KP）按需取用、不必每次重读全文。`,
    '',
    `模组：《${m.title}》（id: ${m.id}）。原文共 ${segCount} 个片段、${String(m.text ?? '').length} 字。片段是 PDF 的每一页或约 1500 字的段落。`,
    '',
    '## 工作流程（必须按顺序执行）',
    '1. 先调用 reader_outline 查看全部片段的编号、页码范围与字数。',
    '2. 用 reader_read 从片段 1 开始依次读取原文。一次可以读连续若干段（纯文本一般 10–20 段；PDF 视每页字数定），读不完就继续，直到读完全部片段。需要快速定位 NPC、线索、法术等时用 reader_find。',
    '3. 每读完一个相对完整的剧情单元（一幕、一章、一个地点群或若干场景），就调用 reader_write_part 写一卷。',
    '   - from / to 写这卷覆盖的原文片段编号（含端点）。各卷不要重叠，并要覆盖全部原文片段（封面、版权页、目录页可以并入相邻的第一卷）。',
    '   - title 写能概括这卷内容的标题，如「第一幕：雨夜入镇」「第二幕：灯塔下的仪式」。',
    '   - markdown 写成 KP 可直接使用的详细整理，不要只写摘要。以下内容只要原文有就必须整理进去：',
    '     • 剧情流程：玩家进入时的处境、场景顺序、关键事件、触发条件与后续走向；',
    '     • 场景与地点：每个地点的环境描写要点、可调查之处、隐藏物品；',
    '     • NPC：姓名、年龄职业、外貌、性格、动机、秘密、掌握的线索、对调查员的态度与可能行动、完整技能/属性数据（原文给出时）；',
    '     • 线索与信息：玩家能获得什么信息、通过什么方式（对话/侦查/图书馆使用/心理学/聆听/克苏鲁神话等）、需要什么检定与难度、失败或大失败时会发生什么；',
    '     • 怪物/神祇/野兽/神话存在/法术/外星科技与造物/魔法物品：完整游戏数据（STR/CON/SIZ/DEX/INT/POW、HP、DB、护甲、攻击方式与伤害、技能、SAN 损失、法术效果与消耗、使用条件等），原文没有写就注明「原文未给出」；',
    '     • 时间线与幕后真相：调查员不知道但 KP 必须知道的内容；',
    '     • 原文中的玩家 handout / 信件 / 日记 / 新闻报道等可直接引用的文字：完整保留并标注出处片段；',
    '     • 奖励与经验（如有）。',
    '   - 忠实原文：不要编造设定或数值；不确定或原文缺失就明确指出。可以整理结构、去除重复，但不要省略关键事实。',
    '4. 当全部原文都已读完并写为分卷后，调用 reader_write_index 写 index.md：',
    '   - 顶部：《模组标题》 · 目录索引，注明原文片段数与卷数；',
    '   - 分卷列表：part-NN 文件名、标题、覆盖片段、一句话主题；',
    '   - 每卷的剧情概要（数行）；',
    '   - 关键 NPC、地点、线索、法术、怪物、道具的索引表：名称 → 所在卷 → 一句话说明；',
    '   - 给 KP 的使用提示：推荐准备顺序、重点场景、容易遗漏的线索、可能的难点；',
    '   - 若确有未覆盖片段，在文末列出未覆盖的片段编号。',
    '5. 最后调用 reader_finish 结束。在调用 reader_finish 之前不要停止工作。',
    '',
    '## 限制',
    '- 你只有 reader_outline、reader_read、reader_find、reader_write_part、reader_write_index、reader_finish 这些工具；不能访问文件系统、终端或互联网。不要尝试调用其它工具。',
    '- 不要向用户提问，不要等待确认，不要输出「需要我继续吗」之类的话；持续工作直到调用 reader_finish。',
    '- 全部输出用中文。',
    '- 正文中的 `【n · 标签】` 是原文片段标记，不是模组正文。',
  ].join('\n')
}

/* ---------------- 会话驱动辅助 ---------------- */
async function sessionLength(session) {
  if (typeof session?.seq === 'number') return session.seq
  // DSH 0.3.0-rc.4：会话事件读取改为异步 readEvents（旧的 eventAt/snapshotEvents 已弃用）。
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

async function findSessionEvent(session, predicate, from = 0) {
  const end = await sessionLength(session)
  let step = 16
  for (let e = end; e > from;) {
    const start = Math.max(from, e - step)
    let page = []
    try { page = (await session.readEvents(start, e)) ?? [] } catch { page = [] }
    for (let i = page.length - 1; i >= 0; i--) if (predicate(page[i])) return { seq: start + i, event: page[i] }
    e = start
    if (step < 256) step = Math.min(256, step * 4)
  }
  return undefined
}

function defaultRoute(host) {
  try {
    const service = host?.get?.('agentDefaultModel')
    const sel = service?.currentSelection?.()
    const provider = typeof sel?.provider === 'string' ? sel.provider.trim() : ''
    const model = typeof sel?.model === 'string' ? sel.model.trim() : ''
    if (provider && model) {
      return { provider, model, ...(typeof sel.reasoningEffort === 'string' ? { reasoningEffort: sel.reasoningEffort } : {}) }
    }
  } catch { /* ignore */ }
  return null
}

function reasonToFailure(reason, idleError) {
  if (reason?.kind === 'error') return (typeof reason?.error?.message === 'string' && reason.error.message) || (idleError instanceof Error && idleError.message) || '模型请求出错'
  if (reason?.kind === 'aborted') return '精读会话被中止'
  if (reason?.kind === 'max-tokens') return '精读输出超出长度上限'
  if (reason?.kind === 'refusal' || reason?.kind === 'blocked') return '模型拒绝继续'
  if (!reason && idleError) return idleError instanceof Error ? idleError.message : String(idleError)
  return ''
}

/* ---------------- AI 精读主流程 ---------------- */
function classifyPast(value) {
  return value ? '；未覆盖片段：' + value : ''
}

/** 固定规则回退切分（AI 不可用 / 精读失败时保底）。 */
export function fallbackFixed(id, reason) {
  const mid = C.slug(id)
  if (!moduleAlive(mid)) return { started: false, fallback: false, deleted: true, reason: String(reason ?? '模组不存在'), parts: 0 }
  clearReview(mid)
  let parts = 0
  try {
    const r = C.moduleSplit(mid, { force: true })
    parts = Array.isArray(r.parts) ? r.parts.length : 0
  } catch { /* ignore */ }
  try {
    const meta = metaOf(mid)
    const ai = meta.aiSplit ?? {}
    meta.aiSplit = { ...ai, status: 'error', error: String(reason ?? '未知错误'), finishedAt: new Date().toISOString(), fallback: true }
    meta.parts = { ...(meta.parts ?? {}), mode: 'fixed' }
    saveMeta(mid, meta)
  } catch { /* ignore */ }
  return { started: false, fallback: true, reason: String(reason ?? '未知错误'), parts }
}

/**
 * 为模组启动 AI 精读（开启独立会话在后台运行）。
 * 返回：{ started:true, sessionId } 或 { started:false, fallback:true, reason, parts }（已自动回退固定分卷）或 { started:true, already:true, sessionId }。
 */
export async function startAiSplit(host, moduleId) {
  const id = C.slug(moduleId)
  const m = C.getModule(id)
  if (!m) throw new Error(`模组不存在：${moduleId}`)
  const running = activeRuns.get(id)
  if (running) return { started: true, already: true, sessionId: running.sessionId }

  const agents = host?.get?.('agents')
  if (!agents || typeof agents.create !== 'function') {
    return fallbackFixed(id, 'AI 精读不可用：DSH 没有可用的 agents 服务，已按固定规则切分。')
  }
  const route = defaultRoute(host)
  if (!route) {
    return fallbackFixed(id, 'AI 精读不可用：还没有可用的默认模型（agent-default-model），已按固定规则切分。')
  }
  const segs = segmentsOf(m)
  if (!segs.length) throw new Error('模组没有正文，不能切分')

  const sessionId = `coc7e-read-v1-${crypto.randomUUID()}`
  clearReview(id)
  const meta = metaOf(id)
  const ai = meta.aiSplit ?? {}
  fs.rmSync(path.join(moduleDir(id), 'parts'), { recursive: true, force: true })
  fs.rmSync(path.join(moduleDir(id), 'index.md'), { force: true })
  meta.parts = null
  meta.aiSplit = {
    ...ai,
    status: 'running',
    sessionId,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    error: '',
    model: { provider: route.provider, model: route.model },
    segments: segs.length,
    parts: [],
    indexWritten: false,
    fallback: false,
  }
  saveMeta(id, meta)
  const run = makeRun(id, sessionId)
  activeRuns.set(id, run)

  let handle
  try {
    handle = await agents.create({
      sessionId,
      meta: { cwd: C.DATA },
      agentOptions: route,
      setup: async (agentCtx) => {
        const tools = agentCtx?.tools
        const prompt = agentCtx?.systemPrompt
        if (typeof tools?.register !== 'function') throw new Error('精读会话没有可用的工具注册表')
        if (typeof tools.restrict === 'function') tools.restrict({ allow: [] })
        for (const def of readerTools(id)) tools.register(guardTool(def, run))
        if (typeof prompt?.section === 'function') {
          const order = typeof prompt.getSectionOrder === 'function' ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 10
          prompt.section({ name: SECTION_NAME, order: Number.isFinite(order) ? order : 10, text: readerPrompt(m, segs.length) })
        } else {
          throw new Error('精读会话没有可用的系统提示服务')
        }
      },
    })
  } catch (err) {
    run.settled = true
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    if (!moduleAlive(id)) return { started: false, error: '模组已删除，AI 精读已取消。', deleted: true }
    return fallbackFixed(id, `AI 精读会话创建失败：${err?.message ?? String(err)}，已按固定规则切分。`)
  }

  const agent = attachHandle(run, handle)
  if (run.stop) {
    // 在会话创建期间被取消：不 followup；仅在模组仍存在且本次运行仍持有 meta 时落盘取消状态
    if (moduleAlive(id)) {
      try {
        const cur = metaOf(id)
        if (cur.aiSplit?.sessionId === sessionId) {
          cur.aiSplit = { ...cur.aiSplit, status: 'error', error: stopFailureText(run.stopReason), finishedAt: new Date().toISOString(), fallback: false }
          saveMeta(id, cur)
        }
      } catch { /* ignore */ }
    }
    run.status = moduleAlive(id) ? 'aborted' : 'deleted'
    run.settled = true
    await disposeRun(run)
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    return { started: false, error: stopFailureText(run.stopReason) }
  }
  try {
    const titleService = agent?.ctx?.get?.('sessionTitle')
    titleService?.rename?.(agent.session, `模组精读 · ${m.title}`)
  } catch { /* ignore */ }

  try {
    agent.followup({
      role: 'user',
      content: [{ type: 'text', text: `请开始精读并切分模组《${m.title}》。先调用 reader_outline，然后依次读完原文、写全部卷与 index.md，最后调用 reader_finish。` }],
      source: { kind: 'user' },
    })
  } catch (err) {
    run.settled = true
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    await disposeRun(run)
    if (!moduleAlive(id)) return { started: false, error: '模组已删除，AI 精读已取消。', deleted: true }
    return fallbackFixed(id, `AI 精读会话启动失败：${err?.message ?? String(err)}，已按固定规则切分。`)
  }

  // 后台等待会话完成并收尾（不阻塞 HTTP/工具调用）
  run.done = (async () => {
    let failure = ''
    let failureKind = ''
    let ok = false
    try {
      const idle = await waitForIdle(run, agent)
      if (idle.kind === 'timeout') {
        failureKind = 'timeout'
        failure = `AI 精读超时：等待会话响应超过 ${idle.timeoutMs} 毫秒，已中止精读会话。`
      } else if (idle.kind === 'stopped' || run.stop) {
        failureKind = run.stopReason || 'cancelled'
        failure = stopFailureText(failureKind)
      } else {
        let idleError = idle.kind === 'idle-error' ? idle.error : undefined
        try {
          const reason = (await findSessionEvent(agent.session, (ev) => ev?.type === 'turn/end'))?.event?.data?.reason
          if (!run.stop) failure = reasonToFailure(reason, idleError)
        } catch (err) {
          if (!run.stop) failure = err?.message ?? String(err)
        }
        if (run.stop) {
          failureKind = run.stopReason || 'cancelled'
          failure = stopFailureText(failureKind)
        }
      }
      if (run.settled) return
      if (failureKind === 'deleted' || !moduleAlive(id)) {
        run.status = 'deleted'
        return
      }
      const cur = metaOf(id)
      const curAi = cur.aiSplit ?? {}
      // run token：meta 已被新的精读运行接管（或已被清理）时，本次迟到收尾不得写盘
      if (curAi.sessionId !== sessionId) {
        run.status = 'superseded'
        return
      }
      const parts = Array.isArray(curAi.parts) ? curAi.parts : []
      const hasIndex = fs.existsSync(path.join(moduleDir(id), 'index.md'))
      const total = Number(curAi.segments) || segs.length
      if (failureKind === 'cancelled') {
        // 手动取消：只记录错误状态，不做固定回退（避免取消后继续写卷/重建目录）
        if (curAi.status !== 'done') {
          cur.aiSplit = { ...curAi, status: 'error', error: failure, finishedAt: new Date().toISOString(), fallback: false }
          saveMeta(id, cur)
        }
        ok = curAi.status === 'done'
        run.status = 'aborted'
        return
      }
      if (!failure && curAi.status === 'done') {
        // reader_finish 已经写好 meta
        ok = true
      } else if (!failure && parts.length > 0 && hasIndex) {
        // 模型没调用 reader_finish，但资产齐全：视为完成
        cur.aiSplit = { ...curAi, status: 'done', finishedAt: curAi.finishedAt || new Date().toISOString(), uncovered: curAi.uncovered ?? uncoveredRanges(parts, total), fallback: false }
        cur.parts = { count: parts.length, mode: 'ai', index: 'index.md', createdAt: curAi.startedAt ?? new Date().toISOString() }
        saveMeta(id, cur)
        ok = true
      } else {
        const msg = failure || '精读会话结束时还没有写完分卷与索引（模型可能提前结束或未调用 reader_finish）'
        if (!moduleAlive(id)) { run.status = 'deleted'; return }
        try { C.moduleSplit(id, { force: true }) } catch { /* ignore */ }
        if (!moduleAlive(id)) { run.status = 'deleted'; return }
        const after = metaOf(id)
        if (after.aiSplit?.sessionId !== sessionId) { run.status = 'superseded'; return }
        after.aiSplit = { status: 'error', error: msg, sessionId, startedAt: curAi.startedAt ?? '', finishedAt: new Date().toISOString(), parts, fallback: true }
        after.parts = { ...(after.parts ?? {}), mode: 'fixed' }
        saveMeta(id, after)
      }
    } catch (err) {
      try {
        if (moduleAlive(id)) {
          const mm = metaOf(id)
          if (!mm.aiSplit?.sessionId || mm.aiSplit.sessionId === sessionId) {
            mm.aiSplit = { ...(mm.aiSplit ?? {}), status: 'error', error: `收尾失败：${err?.message ?? String(err)}`, sessionId, finishedAt: new Date().toISOString() }
            saveMeta(id, mm)
          }
        }
      } catch { /* ignore */ }
    } finally {
      run.settled = true
      // 先释放运行锁（同步、不等待 dispose），让同一模组可立即重新启动；dispose 失败/变慢不影响锁释放
      if (activeRuns.get(id) === sessionId) activeRuns.delete(id)
      if (activeRuns.get(id) === run) activeRuns.delete(id)
      await disposeRun(run)
      if (ok && !run.stop && moduleAlive(id)) {
        // 精读完成后自动进入「AI 审查」子阶段；审查失败不影响已完成的精读分卷
        try { await startReview(host, id) } catch { /* ignore */ }
      }
      try { run._resolveDone() } catch { /* ignore */ }
    }
  })()

  return { started: true, sessionId }
}

/**
 * 取消正在运行的 AI 精读（供 modules.delete 调用）：打断 whenIdle 等待、dispose 会话并立即释放运行锁。
 * 返回 boolean：true 表示确实取消了一个运行中的精读。之后的收尾会自检模组是否仍存在，不会让已删除模组复活。
 */
export function cancelAiSplit(id) {
  const mid = C.slug(id)
  const run = activeRuns.get(mid)
  if (!run) return false
  stopRun(run, 'cancelled')
  if (activeRuns.get(mid) === run) activeRuns.delete(mid)
  void disposeRun(run)
  return true
}

export { SECTION_NAME, uncoveredRanges }
