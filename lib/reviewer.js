// reviewer.js — 模组「AI 审查」：AI 精读分卷完成后，由插件再开启一个独立的轻量 Agent 会话，
// 给它 reviewer_* 工具与规则书知识库工具，让它逐卷对照原模组原文审查 AI 整理稿：
// 找出遗漏、设定/数据/规则错误与前后矛盾，修订 parts/part-NN.md 与 index.md，
// 并把问题清单、原文依据与处理结果写进 review/（review/report.md 为汇总报告）。
// 这个阶段是导入流程的「审查子阶段」（spec），失败不影响精读结果。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as C from './core.js'
import * as L from './lore.js'

const SECTION_NAME = 'coc7e:reviewer'
const READ_LIMIT = 14000
const PART_READ_LIMIT = 18000

/** 同时运行的 AI 审查：moduleId -> run（运行锁 + 停止信号） */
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
function reviewDir(id) { return path.join(moduleDir(id), 'review') }
function reportFile(id) { return path.join(reviewDir(id), 'report.md') }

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
  if (kind === 'deleted') return '模组已删除，AI 审查已取消。'
  if (kind === 'timeout') return 'AI 审查超时，已中止会话。'
  return 'AI 审查已取消/停止。'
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

function formatRange(segs, from, to) {
  if (from === to) return segs[from - 1]?.label ?? `片段 ${from}`
  return `${segs[from - 1]?.label ?? `片段 ${from}`} – ${segs[to - 1]?.label ?? `片段 ${to}`}`
}

function normalizePartId(value) {
  const v = String(value ?? '').trim()
  if (!v) return ''
  if (/^index(\.md)?$/i.test(v)) return 'index'
  let m = v.match(/^part[-\s_]?0*(\d+)$/i)
  if (m) return `part-${String(Number(m[1])).padStart(2, '0')}`
  m = v.match(/^0*(\d+)$/)
  if (m) return `part-${String(Number(m[1])).padStart(2, '0')}`
  return v.replace(/\.md$/i, '').toLowerCase()
}

function partEntries(meta) {
  const list = meta?.aiSplit?.parts
  return Array.isArray(list) ? list.filter((p) => p && p.id) : []
}

function findEntry(meta, partId) {
  const id = normalizePartId(partId)
  return partEntries(meta).find((p) => p.id === id) || null
}

function reviewedParts(meta) {
  const r = meta?.review
  return Array.isArray(r?.reviewedParts) ? r.reviewedParts : []
}

function uncoveredRanges(parts, total) {
  const n = Number(total) || 0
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
  const gaps = []
  let cur = 1
  for (const [a, b] of merged) {
    if (a > cur) gaps.push([cur, a - 1])
    cur = Math.max(cur, b + 1)
  }
  if (cur <= n) gaps.push([cur, n])
  return gaps.map(([a, b]) => (a === b ? `${a}` : `${a}–${b}`)).join('、')
}

function changeList(meta) {
  const list = meta?.review?.changes
  return Array.isArray(list) ? list : []
}

function recordChange(meta, change) {
  const list = changeList(meta).slice(-199)
  return { ...meta, review: { ...(meta.review ?? {}), changes: [...list, { ...change, at: new Date().toISOString() }] } }
}

function escapeCell(text) {
  return String(text ?? '').replace(/\|/g, '｜').replace(/\s+/g, ' ').trim()
}

/** 重新汇总 review/report.md（每卷审查意见 + 改动摘要 + 总摘要）。 */
export function rebuildReviewReport(id) {
  const mid = C.slug(id)
  const meta = metaOf(mid)
  const m = C.getModule(mid)
  if (!m) return ''
  const rv = meta.review ?? {}
  const parts = partEntries(meta)
  const done = reviewedParts(meta)
  const changes = changeList(meta)
  const lines = [
    `# 《${m.title}》 · AI 审查报告`,
    '',
    `- 审查状态：${rv.status === 'done' ? '已完成' : rv.status === 'running' ? '进行中' : rv.status === 'error' ? '失败/中断' : '未开始'}`,
    `- 审查会话：${rv.sessionId ? `\`${rv.sessionId}\`` : '—'}`,
    `- 模型：${rv.model?.provider ? `${rv.model.provider} / ${rv.model.model}` : '—'}`,
    `- 开始：${rv.startedAt || '—'}${rv.finishedAt ? ` · 完成：${rv.finishedAt}` : ''}`,
    `- 逐卷审查：${done.filter((p) => p !== 'index').length} / ${parts.length} 卷${done.includes('index') ? '（index.md 已审查）' : ''}`,
    '',
  ]
  if (rv.error) lines.push(`- 错误：${rv.error}`, '')
  if (rv.summary) lines.push('## 审查摘要', '', String(rv.summary), '')
  if (changes.length) {
    lines.push('## 已做改动', '')
    for (const c of changes) {
      const what = c.action === 'add' ? '新增分卷' : c.action === 'index' ? '更新目录索引' : '修订分卷'
      lines.push(`- ${c.part ?? 'index.md'} · ${what}${c.title ? `《${c.title}》` : ''}${c.chars ? ` · ${c.chars} 字` : ''} · ${c.at ?? ''}`)
    }
    lines.push('')
  }
  const allIds = [...parts.map((p) => p.id), ...(done.includes('index') ? ['index'] : [])]
  for (const pid of allIds) {
    const entry = parts.find((p) => p.id === pid)
    const label = pid === 'index' ? 'index.md（目录索引）' : `${pid}${entry?.title ? ` · ${entry.title}` : ''}`
    const rep = C.readText(path.join(reviewDir(mid), `${pid}.md`))
    lines.push(`## ${label}`, '', rep && rep.trim() ? rep.trim() : '（尚未审查）', '')
  }
  const text = lines.join('\n').trimEnd() + '\n'
  C.writeText(reportFile(mid), text)
  return text
}

/* ---------------- 给审查 Agent 的工具 ---------------- */
const T = {
  output: {
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }],
  },
}

function reviewerTools(moduleId) {
  const ctxOf = () => {
    const m = C.getModule(moduleId)
    if (!m) throw new Error(`模组不存在：${moduleId}`)
    const meta = metaOf(moduleId)
    const segs = segmentsOf(m)
    return { m, meta, segs }
  }
  const requireAiModule = () => {
    const { m, meta, segs } = ctxOf()
    if (!partEntries(meta).length) throw new Error('这个模组还没有 AI 精读分卷（parts/part-NN.md）；AI 审查只适用于 AI 精读生成的整理稿')
    return { m, meta, segs, parts: partEntries(meta) }
  }

  return [
    {
      name: 'reviewer_outline',
      description: '列出待审查模组的概况：每一卷（part-NN）的标题、覆盖的原文片段范围、字数、是否已审查；以及目录索引是否存在。先调用它，再逐卷审查。',
      parameters: { type: 'object', properties: {}, required: [] },
      ...T,
      async execute() {
        const { m, meta, segs, parts } = requireAiModule()
        const done = reviewedParts(meta)
        const lines = [
          `《${m.title}》 id: ${m.id}，原文共 ${segs.length} 段、${String(m.text ?? '').length} 字；共 ${parts.length} 卷。`,
          fs.existsSync(path.join(moduleDir(moduleId), 'index.md')) ? 'index.md：存在（请先调用 reviewer_read_index 通读）。' : 'index.md：不存在。',
          `未覆盖的原文片段：${uncoveredRanges(parts, segs.length) || '无'}。`,
          '',
          ...parts.map((p) => {
            const range = p.from && p.to ? `片段 ${p.from}–${p.to}${p.range ? `（${p.range}）` : ''}` : (p.range || '范围未知')
            return `[${p.id}] 《${p.title ?? p.id}》 ${range} · 约 ${p.chars ?? '?'} 字 · ${done.includes(p.id) ? '已审查' : '未审查'}`
          }),
        ]
        return { text: lines.join('\n') }
      },
    },
    {
      name: 'reviewer_read_source',
      description: '按片段编号读取模组原文（1 起始，含端点）。审查某一卷时，用它读取该卷覆盖的原文片段；内容过长会提示下一片段编号，按提示续读。',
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
        const { segs } = ctxOf()
        if (!segs.length) return { text: '模组没有正文。' }
        const from = Math.max(1, Math.min(segs.length, Number(args.from) || 1))
        const to = Math.max(from, Math.min(segs.length, Number(args.to ?? args.from) || from))
        const out = []
        let chars = 0
        let last = from - 1
        for (let n = from; n <= to; n++) {
          const s = segs[n - 1]
          const piece = `【${s.n} · ${s.label}】\n${s.text}`
          if (out.length && chars + piece.length > READ_LIMIT) break
          out.push(piece)
          chars += piece.length
          last = n
        }
        const tail = last < to ? `\n\n---（本次已到片段 ${last}；用 reviewer_read_source from=${last + 1} 继续）---` : ''
        return { text: out.join('\n\n') + tail }
      },
    },
    {
      name: 'reviewer_find_source',
      description: '在模组原文中检索关键词（多个词用空格分隔，需全部命中），返回命中片段编号与上下文。核对某个 NPC、法术、怪物、线索是否遗漏时用它全原文搜索。',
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
        if (!r.hits.length) return { text: `原文里没有找到「${args.query}」。` }
        return { text: r.hits.map((h) => `[片段 ${h.index + 1} · ${h.label}]（命中 ${h.score}）\n…${h.snippet}…`).join('\n\n') }
      },
    },
    {
      name: 'reviewer_read_index',
      description: '读取当前目录索引 index.md 全文，核对分卷列表、剧情概要、NPC/地点/线索索引表是否与各卷内容一致。',
      parameters: { type: 'object', properties: {}, required: [] },
      ...T,
      async execute() {
        requireAiModule()
        const p = path.join(moduleDir(moduleId), 'index.md')
        return { text: fs.existsSync(p) ? (C.readText(p) ?? '') : '（还没有 index.md）' }
      },
    },
    {
      name: 'reviewer_read_part',
      description: '读取某一卷整理稿（parts/part-NN.md）的文本。长卷可分页读取：给出 offset（从 0 开始）与 max（默认 18000 字符）；返回末尾会提示后续 offset。',
      parameters: {
        type: 'object',
        properties: {
          part: { type: 'string', description: '卷名，如 part-01' },
          offset: { type: 'integer', description: '开始字符位置，默认 0' },
          max: { type: 'integer', description: '本次最多读取字符数，默认 18000，上限 30000' },
        },
        required: ['part'],
      },
      ...T,
      async execute(args) {
        requireAiModule()
        const text = C.readPart(moduleId, normalizePartId(args.part))
        const from = Math.max(0, Number(args.offset ?? 0) | 0)
        const max = Math.min(30000, Math.max(500, Number(args.max ?? PART_READ_LIMIT) | 0))
        const slice = text.slice(from, from + max)
        const next = from + slice.length
        return { text: slice + (next < text.length ? `\n\n---（本卷共 ${text.length} 字，还有 ${text.length - next} 字；继续读用 offset=${next}）---` : `\n\n---（本卷已读完，共 ${text.length} 字）---`) }
      },
    },
    {
      name: 'reviewer_rewrite_part',
      description: '写回修订后的整卷整理稿（完整 markdown，不要只写修改片段）。会自动把原文中的旧版本备份到 review/before/，保留本卷的原文片段范围与标题（title 可选覆盖），并记录改动。只有在确实发现错误/遗漏/矛盾时才改写；没有问题的卷不要重写。',
      parameters: {
        type: 'object',
        properties: {
          part: { type: 'string', description: '卷名，如 part-01' },
          markdown: { type: 'string', description: '修订后的完整 markdown 正文（不含一级标题与原文范围引用块）' },
          title: { type: 'string', description: '可选：修订后的卷标题' },
        },
        required: ['part', 'markdown'],
      },
      ...T,
      async execute(args) {
        const { meta, segs, parts } = requireAiModule()
        const pid = normalizePartId(args.part)
        const entry = parts.find((p) => p.id === pid)
        if (!entry) throw new Error(`没有这一卷：${args.part}（可用卷：${parts.map((p) => p.id).join(', ')}）`)
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        const title = String(args.title ?? '').trim() || entry.title || pid
        const from = Number(entry.from) || 0
        const to = Number(entry.to) || 0
        const range = from && to && segs.length ? formatRange(segs, Math.min(from, segs.length), Math.min(Math.max(from, to), segs.length)) : (entry.range || '')
        const dir = reviewDir(moduleId)
        const beforeDir = path.join(dir, 'before')
        fs.mkdirSync(beforeDir, { recursive: true })
        const partPath = path.join(moduleDir(moduleId), 'parts', `${pid}.md`)
        const beforeFile = path.join(beforeDir, `${pid}.md`)
        if (fs.existsSync(partPath) && !fs.existsSync(beforeFile)) {
          fs.copyFileSync(partPath, beforeFile)
        }
        const rangeLine = from && to
          ? `> 原文范围：${range}（片段 ${from}–${to}）· 约 ${md.length} 字 · AI 审查修订`
          : `> ${entry.range ? `原文范围：${entry.range} · ` : ''}约 ${md.length} 字 · AI 审查修订`
        C.writeText(partPath, `# ${title}\n\n${rangeLine}\n\n${md}\n`)
        const nextParts = parts.map((p) => (p.id === pid ? { ...p, title, chars: md.length, range: range || p.range } : p))
        let next = { ...meta, aiSplit: { ...(meta.aiSplit ?? {}), parts: nextParts } }
        next = recordChange(next, { part: pid, action: 'rewrite', title, chars: md.length })
        saveMeta(moduleId, next)
        rebuildReviewReport(moduleId)
        return { text: `已写回修订稿 ${pid}《${title}》（约 ${md.length} 字）；旧版本已备份到 review/before/${pid}.md。请继续审查完这一卷后调用 reviewer_report 记录问题与修改。` }
      },
    },
    {
      name: 'reviewer_add_part',
      description: '当发现原文中有整段内容被完全遗漏、需要单独成卷时使用：新增一卷 parts/part-NN.md（编号自动接在最后），并记录到目录。内容必须来自原文片段 from–to，补写完整整理（同精读要求）。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '新分卷标题' },
          from: { type: 'integer', description: '起始片段编号（从 1 开始）' },
          to: { type: 'integer', description: '结束片段编号（含）' },
          markdown: { type: 'string', description: '这卷的完整整理（markdown 正文，不含一级标题）' },
        },
        required: ['title', 'from', 'to', 'markdown'],
      },
      ...T,
      async execute(args) {
        const { meta, segs, parts } = requireAiModule()
        if (!segs.length) throw new Error('模组没有正文')
        const from = Math.max(1, Math.min(segs.length, Number(args.from) || 1))
        const to = Math.max(from, Math.min(segs.length, Number(args.to) || from))
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        const title = String(args.title ?? '').trim() || `补充卷 ${parts.length + 1}`
        let n = parts.length + 1
        const used = new Set(parts.map((p) => p.id))
        while (used.has(`part-${String(n).padStart(2, '0')}`)) n++
        const name = `part-${String(n).padStart(2, '0')}.md`
        const pid = name.replace(/\.md$/, '')
        const rangeLabel = formatRange(segs, from, to)
        fs.mkdirSync(path.join(moduleDir(moduleId), 'parts'), { recursive: true })
        C.writeText(path.join(moduleDir(moduleId), 'parts', name), `# ${title}\n\n> 原文范围：${rangeLabel}（片段 ${from}–${to}）· 约 ${md.length} 字 · AI 审查补充\n\n${md}\n`)
        const entry = { id: pid, file: `parts/${name}`, title, from, to, chars: md.length, range: rangeLabel }
        let next = {
          ...meta,
          aiSplit: { ...(meta.aiSplit ?? {}), parts: [...parts, entry] },
          parts: { ...(meta.parts ?? {}), count: parts.length + 1, mode: 'ai', index: 'index.md' },
        }
        next = recordChange(next, { part: pid, action: 'add', title, chars: md.length })
        saveMeta(moduleId, next)
        rebuildReviewReport(moduleId)
        const gaps = uncoveredRanges([...parts, entry], segs.length)
        return { text: `已新增分卷 ${name}《${title}》（片段 ${from}–${to}，约 ${md.length} 字）。当前共 ${parts.length + 1} 卷。${gaps ? `仍未覆盖片段：${gaps}（如需补写继续 reviewer_add_part）。` : '原文片段已全部覆盖。'} 请继续审查这一卷后调用 reviewer_report 记录。` }
      },
    },
    {
      name: 'reviewer_rewrite_index',
      description: '写回修订后的目录索引 index.md（完整 markdown）。仅在发现分卷列表、剧情概要、NPC/地点/线索索引与各卷内容不一致，或新增了分卷时使用。',
      parameters: {
        type: 'object',
        properties: { markdown: { type: 'string', description: 'index.md 的完整 markdown 正文' } },
        required: ['markdown'],
      },
      ...T,
      async execute(args) {
        const { meta } = requireAiModule()
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        C.writeText(path.join(moduleDir(moduleId), 'index.md'), md + '\n')
        let next = { ...meta, aiSplit: { ...(meta.aiSplit ?? {}), indexWritten: true, indexChars: md.length, indexWrittenAt: new Date().toISOString() } }
        next = recordChange(next, { part: 'index.md', action: 'index', chars: md.length })
        saveMeta(moduleId, next)
        rebuildReviewReport(moduleId)
        return { text: `index.md 已更新（${md.length} 字），请在审查报告中记录改动。` }
      },
    },
    {
      name: 'reviewer_report',
      description: '记录某一卷（或 index）的审查结论：问题清单、原文依据（片段号）、建议与已做处理。每一卷审查完后都必须调用（没有问题时也写「未发现错误」）。写入 review/<part>.md 并刷新 review/report.md；所有卷都有报告后才能 reviewer_finish。',
      parameters: {
        type: 'object',
        properties: {
          part: { type: 'string', description: '卷名（如 part-01）或 index' },
          markdown: { type: 'string', description: '审查记录 markdown：结论；问题逐条写 类型/位置/原文依据/问题描述/修改建议与处理（已修订或待 KP 确认）' },
        },
        required: ['part', 'markdown'],
      },
      ...T,
      async execute(args) {
        const { meta, parts } = requireAiModule()
        const pid = normalizePartId(args.part)
        if (pid !== 'index' && !parts.some((p) => p.id === pid)) throw new Error(`没有这一卷：${args.part}`)
        const md = String(args.markdown ?? '').trim()
        if (!md) throw new Error('markdown 不能为空')
        fs.mkdirSync(reviewDir(moduleId), { recursive: true })
        C.writeText(path.join(reviewDir(moduleId), `${pid}.md`), md + '\n')
        const done = new Set(reviewedParts(meta))
        done.add(pid)
        let next = { ...meta, review: { ...(meta.review ?? {}), reviewedParts: [...done] } }
        saveMeta(moduleId, next)
        rebuildReviewReport(moduleId)
        const need = parts.map((p) => p.id).filter((p) => !done.has(p))
        return { text: `已记录 ${pid} 的审查记录。已审查 ${parts.filter((p) => done.has(p.id)).length}/${parts.length} 卷${pid === 'index' ? '（index 已审查）' : ''}。${need.length ? `尚未审查：${need.join(', ')}。` : '全部分卷已审查，若索引也检查完即可调用 reviewer_finish。'}` }
      },
    },
    {
      name: 'reviewer_finish',
      description: '完成审查：要求每一卷（part-NN）都已调用过 reviewer_report（index 可选）。调用后审查会话结束，写入完成摘要并刷新 review/report.md。',
      parameters: {
        type: 'object',
        properties: {
          summary: { type: 'string', description: '总摘要（不超过 1000 字）：共检查多少卷、发现并修订了多少问题、还有哪些需要 KP 人工确认' },
        },
        required: ['summary'],
      },
      ...T,
      async execute(args) {
        const { meta, parts } = requireAiModule()
        const done = new Set(reviewedParts(meta))
        const missing = parts.map((p) => p.id).filter((p) => !done.has(p))
        if (missing.length) throw new Error(`还有分卷没有审查记录：${missing.join(', ')}。请先逐卷审查并调用 reviewer_report。`)
        const summary = String(args.summary ?? '').trim().slice(0, 1000)
        let next = {
          ...meta,
          review: {
            ...(meta.review ?? {}),
            status: 'done',
            finishedAt: new Date().toISOString(),
            summary,
            reviewedParts: [...done],
            totalParts: parts.length,
          },
        }
        saveMeta(moduleId, next)
        rebuildReviewReport(moduleId)
        return { text: `审查完成：共 ${parts.length} 卷，已全部记录审查结论${summary ? '，并写入摘要' : ''}。本次会话的任务到此结束，不要再调用任何工具，只需简短回复“已完成”。` }
      },
    },
    {
      name: 'reviewer_lore_search',
      description: '检索内置 CoC 7e 规则书知识库（第 11–14 章：书、法术、神话造物、怪物与野兽、诸神）。用于核对模组中的法术消耗/效果、怪物与神祇属性、理智损失、神话典籍等规则数据是否写错。',
      parameters: {
        type: 'object',
        properties: {
          query: { type: 'string', description: '关键词（空格/逗号分隔，需全部命中）' },
          category: { type: 'string', description: '分类：books / spells / artifacts / creatures / gods（可省略）' },
          limit: { type: 'number', description: '返回条数 1–30，默认 8' },
        },
        required: ['query'],
      },
      ...T,
      async execute(args) {
        const res = L.searchLore({ query: String(args.query ?? '').trim(), category: String(args.category ?? ''), limit: Math.max(1, Math.min(30, Number(args.limit) || 8)), offset: 0 })
        return { text: L.formatLoreList(res) + '\n\n需要条目全文时用 reviewer_lore_get { id 或 name }。' }
      },
    },
    {
      name: 'reviewer_lore_get',
      description: '读取 CoC 7e 规则书知识库中一条条目的完整正文与数据（法术的消耗/施法用时/别名、典籍的理智损失/克苏鲁神话/学时、造物的使用者、怪物与诸神的属性/能力/理智损失）。可用 id 或名称（支持别名、包含匹配）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目编号，如 spell-005、best-001、book-012' },
          name: { type: 'string', description: '条目名称，如「克苏鲁」「死灵之书」「血肉熔解术」' },
          category: { type: 'string', description: '限定分类（可选）：books / spells / artifacts / creatures / gods' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const r = L.getLore({ id: args.id ?? '', name: args.name ?? '', category: args.category ?? '' })
        if (r.entry) return { text: L.formatLoreEntry(r.entry) }
        if (r.error) {
          const lines = [r.error]
          if (r.suggestions?.length) {
            lines.push('可能的条目：')
            for (const s of r.suggestions) lines.push(`- [${s.id}] ${s.name}（${s.label}）`)
          }
          return { text: lines.join('\n') }
        }
        const lines = [r.message ?? '匹配到多个条目']
        for (const c of r.candidates ?? []) lines.push(`- [${c.id}] ${c.name}（${c.label}）`)
        lines.push('请用 id 指定，或换取更精确的名称。')
        return { text: lines.join('\n') }
      },
    },
  ]
}

/* ---------------- 审查 Agent 的系统提示词 ---------------- */
function reviewerPrompt(m, segCount) {
  return [
    `你是《克苏鲁的呼唤》第 7 版（CoC 7e）模组整理稿的「剧情审查编辑」（spec）。上一个「精读」会话把模组原文整理成了若干卷（parts/part-NN.md）和目录索引（index.md），但模型整理时可能因为上下文有限、长文截断或误读而出现差错：NPC 的设定或完整数据被删减、线索与检定难度写错、法术/怪物/神祇的战斗与规则数据有误、场景遗漏、前后矛盾、编造原文没有的内容等。你的任务是**逐卷对照原模组原文审查，给出修改建议并直接修订完善**。`,
    '',
    `模组：《${m.title}》（id: ${m.id}），原文共 ${segCount} 个片段、${String(m.text ?? '').length} 字。片段是 PDF 的每一页或约 1500 字的段落。`,
    '',
    '## 工作流程（必须按顺序执行）',
    '1. 先调用 reviewer_outline 查看全部分卷、每卷覆盖的原文片段范围与审查状态。',
    '2. 调用 reviewer_read_index 通读目录索引，核对分卷列表、剧情概要与索引表。',
    '3. 逐卷审查（按 part-01、part-02 … 的顺序，每卷都要审到）：',
    '   a. 用 reviewer_read_part 完整读取该卷整理稿（长卷用 offset 续读，直到读完）。',
    '   b. 用 reviewer_read_source 读取该卷覆盖的原文片段（from–to；长则按提示续读），**逐段与整理稿对照**。',
    '   c. 对该卷里出现的每个 NPC、地点、线索、法术、怪物/神祇/造物/魔法物品，用 reviewer_find_source 在全原文搜索它的名字，确认没有漏掉写在别处的设定、数据或前文伏笔。',
    '   d. 用 reviewer_lore_search / reviewer_lore_get 查内置 CoC 7e 规则书知识库（法术消耗与效果、怪物/诸神属性与理智损失、典籍数据等），核对规则数据是否与规则书一致。',
    '   e. 核对完成后，若发现错误/遗漏/矛盾，调用 reviewer_rewrite_part 写回**修订后的完整整卷**（保留原文所有正确内容，只修正错误与补充遗漏；不要压缩篇幅）；如果整段内容被完全遗漏、适合单独成卷，用 reviewer_add_part 新增（需要说明原文片段范围 from/to）；如果索引表与实际内容不一致或新增了卷，用 reviewer_rewrite_index 更新 index.md。没有任何问题的卷不要改写。',
    '   f. 每一卷审查并处理完后，必须调用 reviewer_report 记录：该卷结论（发现 N 个问题 / 未发现错误）、逐条问题（类型、位置、原文依据片段编号、原文引用、修改建议与处理结果）、或说明未改写。**即使没有发现问题也要调用 reviewer_report**（写「未发现错误」并简述核对范围）。',
    '4. 全部卷审查完毕（且 index.md 检查完）后，调用 reviewer_finish 给出总摘要。在调用 reviewer_finish 之前不要停止工作。',
    '',
    '## 审查重点（逐项过一遍）',
    '- **NPC 设定与数据**：姓名、年龄/职业、外貌、性格、动机、秘密、关系、掌握的线索、态度与可能行动；原文给出的完整属性（STR/CON/SIZ/DEX/APP/INT/POW/EDU）、HP/MP/SAN、技能百分比、武器与伤害——整理稿是否删减、写错或漏掉。',
    '- **线索与检定**：每条线索是否保留、通过什么方式获得（对话/侦查/图书馆使用/心理学/聆听/克苏鲁神话等）、所需技能与难度（常规/困难/极难）、成功/失败/大失败的结果；是否有整条线索或场景被漏掉。',
    '- **场景与流程**：场景顺序、触发条件、时间压力、分支与推进点是否完整、准确；是否把玩家可见信息与 KP 秘密混淆。',
    '- **时间线与幕后真相**：事件发生的时间、地点、人物、因果链是否有误；是否与原文相矛盾。',
    '- **handout / 玩家资料**：信件、日记、报纸、引文等是否完整保留并标注来源片段（可引用原文，不要改写意思）。',
    '- **战斗与规则数据**：怪物/神祇/野兽的 STR/CON/SIZ/DEX/INT/POW、HP、平均伤害加值、体格、移动、护甲、攻击方式与伤害、技能、理智损失；法术的消耗（魔法值/理智值）、施法用时、别名、效果、深层版限制；造物的使用者与效果；神话典籍的语言/作者/年代/理智损失/克苏鲁神话/学时/建议法术——逐项与原文及规则书知识库核对。',
    '- **CoC 7e 规则**：技能检定难度（常规 ≤ 技能值，困难 ≤ 1/2，极难 ≤ 1/5）、大成功 01、大失败阈值按难度后的目标值（≥50 时 100，<50 时 96–100）、奖励/惩罚骰、孤注一掷与幸运规则、理智损失规则等；整理稿中若写出规则说明，必须正确。',
    '- **前后矛盾/重复/遗漏**：数值前后不一致、同一 NPC 在不同卷中设定冲突、遗漏关键情节、编造原文没有的设定或数值。',
    '',
    '## 修改原则',
    '- 只修正确实有原文依据的错误/遗漏/矛盾；正确的、原文没有问题的内容保持原样，不要重写文风，不要删减细节。',
    '- 补写遗漏时必须回到原文核对，整理成与原文同等详细度的内容（NPC 数据、检定、线索、handout 等都要写全），不要只写一句「见原文第 X 页」。',
    '- 原文本身模糊或未给出数据时，写「原文未给出」或「待 KP 确认」，不要编造。',
    '- 修改后要在 reviewer_report 中逐条记录（问题 → 原文依据 → 处理），方便 KP 复核。',
    '- 全部输出用中文。',
    '',
    '## 限制',
    '- 你只有 reviewer_outline、reviewer_read_index、reviewer_read_part、reviewer_read_source、reviewer_find_source、reviewer_rewrite_part、reviewer_add_part、reviewer_rewrite_index、reviewer_report、reviewer_finish、reviewer_lore_search、reviewer_lore_get 这些工具；不能访问文件系统、终端或互联网。不要尝试调用其它工具。',
    '- 不要向用户提问，不要等待确认，不要输出「需要我继续吗」之类的话；持续工作直到调用 reviewer_finish。',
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
  if (reason?.kind === 'aborted') return '审查会话被中止'
  if (reason?.kind === 'max-tokens') return '审查输出超出长度上限'
  if (reason?.kind === 'refusal' || reason?.kind === 'blocked') return '模型拒绝继续'
  if (!reason && idleError) return idleError instanceof Error ? idleError.message : String(idleError)
  return ''
}

/* ---------------- 清理 & 主流程 ---------------- */
/** 清掉模组已有的审查结果（重新精读/固定切分/删除时调用）。 */
export function clearReview(id) {
  const mid = C.slug(id)
  cancelReview(mid)
  try { fs.rmSync(reviewDir(mid), { recursive: true, force: true }) } catch { /* ignore */ }
  try {
    const meta = metaOf(mid)
    if (meta?.review) {
      delete meta.review
      saveMeta(mid, meta)
    }
  } catch { /* ignore */ }
}

/**
 * 为模组启动 AI 审查（开启独立会话在后台运行）。
 * 只支持经过 AI 精读（有 meta.aiSplit.parts）且有 index.md 的模组。
 * 返回：{ started:true, sessionId } 或 { started:true, already:true, sessionId } 或 { started:false, error }。
 */
export async function startReview(host, moduleId) {
  const id = C.slug(moduleId)
  const m = C.getModule(id)
  if (!m) throw new Error(`模组不存在：${moduleId}`)
  const running = activeRuns.get(id)
  if (running) return { started: true, already: true, sessionId: running.sessionId }

  const meta0 = metaOf(id)
  const parts0 = partEntries(meta0)
  if (!parts0.length) return { started: false, error: '这个模组还没有 AI 精读分卷，无法审查；请先点「AI 精读」重新分卷。' }
  if (!fs.existsSync(path.join(moduleDir(id), 'index.md'))) return { started: false, error: '这个模组还没有目录索引 index.md，无法审查；请先 AI 精读或固定切分。' }

  const agents = host?.get?.('agents')
  if (!agents || typeof agents.create !== 'function') {
    const meta = metaOf(id)
    meta.review = { ...(meta.review ?? {}), status: 'error', error: 'AI 审查不可用：DSH 没有可用的 agents 服务。', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }
    saveMeta(id, meta)
    return { started: false, error: meta.review.error }
  }
  const route = defaultRoute(host)
  if (!route) {
    const meta = metaOf(id)
    meta.review = { ...(meta.review ?? {}), status: 'error', error: 'AI 审查不可用：还没有可用的默认模型（agent-default-model）。', startedAt: new Date().toISOString(), finishedAt: new Date().toISOString() }
    saveMeta(id, meta)
    return { started: false, error: meta.review.error }
  }
  const segs = segmentsOf(m)
  if (!segs.length) return { started: false, error: '模组没有正文，不能审查' }

  const sessionId = `coc7e-review-v1-${crypto.randomUUID()}`
  // 重试不删除 review/：保留已完成的分卷审查记录、report.md 与 before/ 原始备份，只重置运行态字段。
  fs.mkdirSync(reviewDir(id), { recursive: true })
  const meta = metaOf(id)
  const prevReview = meta.review ?? {}
  const possibleIds = [...parts0.map((p) => p.id), 'index']
  const doneFromFiles = possibleIds.filter((pid) => fs.existsSync(path.join(reviewDir(id), `${pid}.md`)))
  const keptDone = [...new Set([...(Array.isArray(prevReview.reviewedParts) ? prevReview.reviewedParts : []), ...doneFromFiles])]
    .filter((pid) => pid === 'index' || parts0.some((p) => p.id === pid))
  const keptChanges = Array.isArray(prevReview.changes) ? prevReview.changes : []
  const keptSummary = typeof prevReview.summary === 'string' ? prevReview.summary : ''
  const resumed = keptDone.length > 0 || keptChanges.length > 0 || fs.existsSync(path.join(reviewDir(id), 'report.md')) || fs.existsSync(path.join(reviewDir(id), 'before'))
  meta.review = {
    status: 'running',
    sessionId,
    startedAt: new Date().toISOString(),
    finishedAt: '',
    error: '',
    model: { provider: route.provider, model: route.model },
    reviewedParts: keptDone,
    totalParts: parts0.length,
    summary: keptSummary,
    reportFile: 'review/report.md',
    changes: keptChanges,
    segments: segs.length,
    resumed,
  }
  saveMeta(id, meta)
  rebuildReviewReport(id)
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
        if (typeof tools?.register !== 'function') throw new Error('审查会话没有可用的工具注册表')
        if (typeof tools.restrict === 'function') tools.restrict({ allow: [] })
        for (const def of reviewerTools(id)) tools.register(guardTool(def, run))
        if (typeof prompt?.section === 'function') {
          const order = typeof prompt.getSectionOrder === 'function' ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 10
          prompt.section({ name: SECTION_NAME, order: Number.isFinite(order) ? order : 10, text: reviewerPrompt(m, segs.length) })
        } else {
          throw new Error('审查会话没有可用的系统提示服务')
        }
      },
    })
  } catch (err) {
    run.settled = true
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    if (!moduleAlive(id)) return { started: false, error: '模组已删除，AI 审查已取消。', deleted: true }
    const cur = metaOf(id)
    cur.review = { ...(cur.review ?? {}), status: 'error', error: `AI 审查会话创建失败：${err?.message ?? String(err)}`, finishedAt: new Date().toISOString() }
    saveMeta(id, cur)
    rebuildReviewReport(id)
    return { started: false, error: cur.review.error }
  }

  const agent = attachHandle(run, handle)
  if (run.stop) {
    // 在会话创建期间被取消：不 followup；仅在模组仍存在且本次运行仍持有 meta 时落盘取消状态
    if (moduleAlive(id)) {
      try {
        const cur = metaOf(id)
        if (cur.review?.sessionId === sessionId) {
          cur.review = { ...cur.review, status: 'error', error: stopFailureText(run.stopReason), finishedAt: new Date().toISOString() }
          saveMeta(id, cur)
          rebuildReviewReport(id)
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
    titleService?.rename?.(agent.session, `模组审查 · ${m.title}`)
  } catch { /* ignore */ }

  const keptDone0 = keptDone
  const missingIds0 = parts0.map((p) => p.id).filter((pid) => !keptDone0.includes(pid))
  const resumeNote = keptDone0.length > 0
    ? `\n注意：这是重试/续审。review/ 目录里保留了此前的审查记录与 backups（已完成：${keptDone0.join('、') || '无'}；尚未完成：${missingIds0.join('、') || '无（若 index 未审可补审 index）'}）。请先调用 reviewer_outline 核对，已完成的卷无需重复改写（可保留其审查记录），重点补审未完成的卷并写 reviewer_report，全部卷都有记录后调用 reviewer_finish。`
    : ''
  try {
    agent.followup({
      role: 'user',
      content: [{ type: 'text', text: `请开始审查模组《${m.title}》的 AI 精读整理稿。先调用 reviewer_outline 与 reviewer_read_index，然后逐卷（${parts0.map((p) => p.id).join(', ')}）对照原文审查、修订并写 reviewer_report，最后 reviewer_finish。${resumeNote}` }],
      source: { kind: 'user' },
    })
  } catch (err) {
    run.settled = true
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    await disposeRun(run)
    if (!moduleAlive(id)) return { started: false, error: '模组已删除，AI 审查已取消。', deleted: true }
    const cur = metaOf(id)
    cur.review = { ...(cur.review ?? {}), status: 'error', error: `AI 审查会话启动失败：${err?.message ?? String(err)}`, finishedAt: new Date().toISOString() }
    saveMeta(id, cur)
    rebuildReviewReport(id)
    return { started: false, error: cur.review.error }
  }

  // 后台等待会话完成并收尾（不阻塞 HTTP/工具调用）
  run.done = (async () => {
    let failure = ''
    let failureKind = ''
    try {
      const idle = await waitForIdle(run, agent)
      if (idle.kind === 'timeout') {
        failureKind = 'timeout'
        failure = `AI 审查超时：等待会话响应超过 ${idle.timeoutMs} 毫秒，已中止审查会话。`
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
    } catch (err) {
      failure = err?.message ?? String(err)
    }
    try {
      if (run.settled) return
      if (failureKind === 'deleted' || !moduleAlive(id)) {
        run.status = 'deleted'
        return
      }
      const cur = metaOf(id)
      const rv = cur.review ?? {}
      // run token：meta 已被新的审查运行接管（或已被清理）时，本次迟到收尾不得写盘
      if (rv.sessionId !== sessionId) {
        run.status = 'superseded'
        return
      }
      const parts = partEntries(cur)
      const done = reviewedParts(cur)
      const missing = parts.map((p) => p.id).filter((p) => !done.includes(p))
      if (failureKind === 'cancelled' || failureKind === 'timeout') {
        // 超时/取消：只记录错误状态与原因（已完成的审查记录保留），不做任何继续写卷的动作
        if (rv.status !== 'done') {
          cur.review = { ...rv, status: 'error', error: failure, finishedAt: new Date().toISOString(), reviewedParts: done, totalParts: parts.length }
          saveMeta(id, cur)
        }
        run.status = failureKind === 'timeout' ? 'timeout' : 'aborted'
      } else if (!failure && rv.status === 'done') {
        // reviewer_finish 已经写好 meta
      } else if (!failure && parts.length > 0 && missing.length === 0) {
        // 模型没调用 reviewer_finish，但每卷都有审查记录：视为完成
        cur.review = { ...rv, status: 'done', finishedAt: rv.finishedAt || new Date().toISOString(), reviewedParts: done, totalParts: parts.length }
        saveMeta(id, cur)
      } else {
        const msg = failure || `审查会话结束时还有分卷没有审查记录（未审查：${missing.join(', ') || '未知'}）`
        cur.review = { ...rv, status: 'error', error: msg, finishedAt: new Date().toISOString(), reviewedParts: done, totalParts: parts.length }
        saveMeta(id, cur)
      }
      rebuildReviewReport(id)
    } catch (err) {
      try {
        const mm = metaOf(id)
        mm.review = { ...(mm.review ?? {}), status: 'error', error: `收尾失败：${err?.message ?? String(err)}`, finishedAt: new Date().toISOString() }
        saveMeta(id, mm)
      } catch { /* ignore */ }
    } finally {
      run.settled = true
      // 先释放运行锁（同步、不等待 dispose），让同一模组可立即重新启动；dispose 失败/变慢不影响锁释放
      if (activeRuns.get(id) === run) activeRuns.delete(id)
      await disposeRun(run)
      try { run._resolveDone() } catch { /* ignore */ }
    }
  })()

  return { started: true, sessionId }
}

/**
 * 取消正在运行的 AI 审查（供 modules.delete 调用）：打断 whenIdle 等待、dispose 会话并立即释放运行锁。
 * 返回 boolean：true 表示确实取消了一个运行中的审查。之后的收尾会自检模组是否仍存在，不会让已删除模组复活。
 */
export function cancelReview(id) {
  const mid = C.slug(id)
  const run = activeRuns.get(mid)
  if (!run) return false
  stopRun(run, 'cancelled')
  if (activeRuns.get(mid) === run) activeRuns.delete(mid)
  void disposeRun(run)
  return true
}

export { SECTION_NAME }
