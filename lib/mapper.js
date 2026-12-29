// mapper.js — 地图扫描：导入 PDF 模组后在后台开启独立 AI 会话，逐张查看从 PDF 提取的
// 候选图片（内嵌大图），让视觉模型判断是否为地图并提取「地点—通路」拓扑（无向图/有向图），
// 结果写入 <模组>/maps/maps.json 与 maps/images/。
//
// 说明：会话由宿主代码直接驱动（不经过对话预设），只给 map_save / map_skip 两个工具，
// 图片经 DSH attachments.saveImages 存入附件库后以 ImageBlock 放进 user 消息。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as C from './core.js'
import * as MP from './maps.js'

const SECTION_NAME = 'coc7e:mapper'

/** 同时运行的地图扫描：moduleId -> run（运行锁 + 停止信号） */
const activeRuns = new Map()
const AI_TIMEOUT_ENV = 'DSH_COC7E_AI_TIMEOUT_MS'
const DEFAULT_AI_TIMEOUT_MS = 15 * 60 * 1000

function moduleDir(id) { return path.join(C.DIRS.modules, C.slug(id)) }
function metaFile(id) { return path.join(moduleDir(id), 'module.json') }
function metaOf(id) { return C.readJson(metaFile(id), {}) ?? {} }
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
  if (kind === 'deleted') return '模组已删除，AI 地图扫描已取消。'
  if (kind === 'timeout') return 'AI 地图扫描超时，已中止地图扫描会话。'
  return 'AI 地图扫描已取消/停止。'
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

const T = {
  output: {
    schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }],
  },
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
  if (reason?.kind === 'aborted') return '地图扫描会话被中止'
  if (reason?.kind === 'max-tokens') return '地图扫描输出超出长度上限'
  if (reason?.kind === 'refusal' || reason?.kind === 'blocked') return '模型拒绝继续'
  if (!reason && idleError) return idleError instanceof Error ? idleError.message : String(idleError)
  return ''
}

async function sessionLen(session) {
  if (typeof session?.seq === 'number') return session.seq
  let low = 0
  let high = 1
  const has = async (seq) => {
    try { return ((await session?.readEvents?.(seq, seq + 1)) ?? []).length > 0 } catch { return false }
  }
  while (await has(high - 1)) { low = high; high *= 2 }
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (await has(mid)) low = mid + 1
    else high = mid
  }
  return low
}

/** 读取本回合最后一条 turn/end 事件的 reason。 */
async function lastTurnEnd(session) {
  try {
    const end = await sessionLen(session)
    let step = 32
    for (let e = end; e > 0;) {
      const start = Math.max(0, e - step)
      let page = []
      try { page = (await session.readEvents(start, e)) ?? [] } catch { page = [] }
      for (let i = page.length - 1; i >= 0; i--) {
        if (page[i]?.type === 'turn/end') return page[i]?.data?.reason
      }
      e = start
      if (step < 256) step = Math.min(256, step * 4)
    }
  } catch { /* ignore */ }
  return undefined
}

/* ---------------- 给地图分析 Agent 的提示词与工具 ---------------- */

function mapperPrompt(title, total) {
  return `你是《克苏鲁的呼唤》第七版模组的「地图分析员」。你会逐一收到从模组 PDF《${title}》中提取的候选图片（共 ${total} 张；可能是地图或平面图，也可能是插画、人物肖像、信件、装饰图或文档）。你的任务：判断每张图片是不是可用于导航的地图/平面图，并对地图提取「地点—通路」拓扑结构。

## 判断标准
- 是地图：区域/城镇/道路图（地点与道路、图例、比例尺）；建筑平面图（房间、门窗、走廊、楼梯）；地牢/洞穴/场地平面图；带编号地点的示意地图。
- 不是地图（用 map_skip）：插画、氛围画、人物肖像、物品/画作照片、信件文档、封面、装饰图、漫画分镜。仅画了建筑外观但没有可导航布局的也算插画。

## 对每张候选图的动作（必须调用工具）
- 你只有 map_save 和 map_skip 两个工具可用。严禁调用任何其他工具，尤其不要调用 cua_run_code、代码执行、文件读写或命令工具；不要写脚本分析像素，直接凭视觉观察图片作答。一次只处理当前消息里的那一张图。
- 不是地图：调用 map_skip { imageNo, reason }。
- 是地图：调用 map_save。同一张图片若含两幅互不相干的地图，可多次 map_save（用不同 title 区分）。同一批地点请放在同一次 map_save 里，保证边能正确连到节点。

## 提取规则（准确优先，宁缺毋滥）
1. 只使用图中明确可见的信息；不要用现实地理、模组剧情或常识去补图中没有画出的道路、门或房间。不确定的内容写进 notes，不要编造为节点或边。
2. nodes（地点）：只列出图中可作为目的地的地点/区域——带圈编号（如 1–16）、房间名（如 厨房/书房/门厅）、街道/路口、建筑、大型载具（如货车）等。图例中的人物（如人名）、门窗标记字母、开关/家具等非地点要素不要单独建节点，把它们的说明写进所在房间的 description 或地图 notes。name 用图中文字；若有编号或字母，number 单独填（如 number:"1", name:"贝宁顿"）；description 写图中关于该地点的图例说明或标注，没有就留空。图例上的地点不要遗漏。
3. edges（通路）：只连接图中可见的直接相通关系——
   - 区域/道路图：底图上画出的公路、道路、小径、航线、虚线路线就是路线网络。带编号的地点标记即使彼此之间没有直接画线，也要落到它们所在或紧邻的可见道路上，沿底图道路把编号点按路线顺序依次连成完整的路线图（通常 1→2→3→…，若编号顺序与道路走向不同则以道路位置为准）：同一道路沿线的相邻编号点必须建边，label 写图上可读的路名/编号或「沿底图公路」，并在地图 notes 或边的 notes 写明「按底图道路走向推断」。如果两个编号点之间隔着底图上的城镇或路口，可直接建边并在 label/notes 注明途经地，或把该城镇/路口作为途经节点加入 nodes。9–11 这类偏离主路的编号点，只要有可见的小路/支线/虚线可达就沿该路线连上；确实没有任何道路或路径相连的才不连，并在 notes 说明。比例尺、州界等行政边界线、经纬线、图例框不是道路，不要当作通路。
   - 平面图：直接相通的房间/区域之间（门、开口、走廊、楼梯）建边，label 写「门」「走廊」「楼梯」「开口」等；楼梯连接不同楼层的对应位置；窗户一般不算通路，除非图中明确表示可通行。同一开放大厅内的多个编号点若没有隔断，可视为相通。
   - 图上只是散布地点、没有任何连接线或房间隔断：照常列 nodes，edges 留空，并在 notes 写明「图中未标示地点间连接关系」。
4. direction（方向）：默认 "both"（双向）。只有图中明确出现单向/不可返回的标示（箭头、文字「单向」「只能进不能出」「下去就上不来」等）时才用单向：from→to 只能正向用 "forward"，to→from 只能反向用 "reverse"。有任一条单向边就会自动标记为有向图。
5. 每个候选图片处理完（调用过 map_save 或 map_skip）后，等待下一张即可；不要替其他图片提前调用。用中文填写 title、legend、description、notes。
6. legend 填图例/位置对照表的原文；notes 填地图级的出入限制、时间/条件、容易误读之处。title 用图中标题（如「旧车库」「三一教堂公墓」）；没有标题就写「第 N 页地图」。
`
}

function mapTools(state) {
  const findCand = (imageNo) => {
    const no = Number(imageNo)
    const c = state.candidates.find((x) => x.no === no)
    if (!c) throw new Error(`imageNo 无效：应为 1–${state.candidates.length} 的整数`)
    return c
  }
  return [
    {
      name: 'map_save',
      description: '提交一张确认为地图的候选图片的地点—通路拓扑。只对地图调用；非地图请用 map_skip。同一张图含多张地图时可多次调用（不同 title）。',
      parameters: {
        type: 'object',
        properties: {
          imageNo: { type: 'integer', description: '候选图编号（1 起始，见消息文案）' },
          title: { type: 'string', description: '地图标题（用图中标题；没有就写「第 N 页地图」）' },
          kind: { type: 'string', enum: ['region', 'floorplan', 'site', 'other'], description: 'region=区域/城镇/道路图；floorplan=建筑/房间平面图；site=单一场地/立体示意图；other=其他' },
          legend: { type: 'string', description: '图例/位置对照表原文（可省略）' },
          notes: { type: 'string', description: '地图级备注：出入限制、时间/条件、无法确定之处（可省略）' },
          nodes: {
            type: 'array',
            description: '地点列表',
            items: {
              type: 'object',
              properties: {
                id: { type: 'string', description: '可选：自定义 id（省略自动编号 n1,n2…）' },
                name: { type: 'string', description: '地点名称（图中文字）' },
                number: { type: 'string', description: '图中编号或字母（如 "1"、"A"、"15"）' },
                description: { type: 'string', description: '图例/说明中关于该地点的内容' },
                notes: { type: 'string', description: '补充备注' },
              },
              required: ['name'],
            },
          },
          edges: {
            type: 'array',
            description: '通路列表（只连图中可见的直接相通关系）',
            items: {
              type: 'object',
              properties: {
                from: { type: 'string', description: '起点：节点的 name / number / id' },
                to: { type: 'string', description: '终点：节点的 name / number / id' },
                direction: { type: 'string', enum: ['both', 'forward', 'reverse'], description: 'both=双向（默认）；forward=只能 from→to；reverse=只能 to→from' },
                label: { type: 'string', description: '道路名/门/走廊/楼梯等' },
                notes: { type: 'string', description: '距离、条件、危险、一次性等' },
              },
              required: ['from', 'to'],
            },
          },
        },
        required: ['imageNo', 'title', 'kind', 'nodes'],
      },
      ...T,
      async execute(args) {
        const cand = findCand(args.imageNo)
        const samePage = state.saved.filter((x) => x.page === cand.page).length
        const id = `map-p${cand.page}-${samePage + 1}`
        const map = MP.normalizeMap(args, { imageNo: cand.no, page: cand.page, image: cand.file, id })
        state.saved.push(map)
        const prev = state.processed.get(cand.no) ?? { maps: [] }
        prev.maps.push(map.id)
        delete prev.skipped
        state.processed.set(cand.no, prev)
        return { text: `已保存地图 [${map.id}]《${map.title}》：${map.nodes.length} 个地点，${map.edges.length} 条通路，${map.directed ? '含单向通路（有向）' : '全部双向（无向）'}。` }
      },
    },
    {
      name: 'map_skip',
      description: '标记一张不是地图的候选图片（插画、肖像、文档、装饰图等）。每张非地图候选图都必须调用一次。',
      parameters: {
        type: 'object',
        properties: {
          imageNo: { type: 'integer', description: '候选图编号（1 起始）' },
          reason: { type: 'string', description: '为什么不是地图（如：插画、人物肖像、信件、封面）' },
        },
        required: ['imageNo'],
      },
      ...T,
      async execute(args) {
        const cand = findCand(args.imageNo)
        const reason = String(args.reason ?? '').trim() || '非地图'
        state.skipped.push({ candidateId: cand.candidateId, page: cand.page, candidateNo: cand.no, reason })
        state.processed.set(cand.no, { maps: [], skipped: reason })
        return { text: `已跳过第 ${cand.no} 张候选图（第 ${cand.page} 页）：${reason}` }
      },
    },
  ]
}

/* ---------------- 结果写盘 ---------------- */

function writeMapsResult(id, { m, sessionId, route, extracted, state, warnings }) {
  // 模组已删除时不落盘（MP.saveMaps 会 call mkdir -p maps/，让已删除模组复活）
  if (!moduleAlive(id)) return null
  const old = MP.loadMaps(id)
  const range = [extracted.pageFrom, extracted.pageTo]
  const keepOld = !!old && !extracted.scannedAll
  const inRange = (p) => Number(p) >= range[0] && Number(p) <= range[1]
  const keptMaps = keepOld ? (old.maps ?? []).filter((mp) => !inRange(mp.page)) : []
  const keptCands = keepOld ? (old.candidates ?? []).filter((c) => !inRange(c.page)) : []
  const keptSkips = keepOld ? (old.skipped ?? []).filter((c) => !inRange(c.page)) : []
  const usedIds = new Set(keptMaps.map((mp) => mp.id))
  const newMaps = (state?.saved ?? []).map((mp) => {
    let mid = mp.id
    let n = 2
    while (usedIds.has(mid)) mid = `${mp.id}-${n++}`
    usedIds.add(mid)
    return { ...mp, id: mid }
  })
  const cands = [...keptCands]
  for (const c of (extracted.candidates ?? [])) {
    if (!cands.some((x) => x.candidateId === c.candidateId)) {
      cands.push({ candidateId: c.candidateId, page: c.page, width: c.width, height: c.height, bytes: c.bytes, sha1: c.sha1, file: c.file })
    }
  }
  const maps = [...keptMaps, ...newMaps].sort((a, b) => (Number(a.page) - Number(b.page)) || String(a.id).localeCompare(String(b.id)))
  const data = {
    moduleId: id,
    moduleTitle: m.title,
    updatedAt: new Date().toISOString(),
    model: { provider: route.provider, model: route.model },
    lastScan: {
      at: new Date().toISOString(), pageFrom: extracted.pageFrom, pageTo: extracted.pageTo, totalPages: extracted.totalPages,
      truncated: extracted.truncated, sessionId, candidates: extracted.candidates.length, omitted: extracted.omitted, skipped: state?.skipped?.length ?? 0,
    },
    candidates: cands,
    maps,
    skipped: [...keptSkips, ...(state?.skipped ?? [])],
    warnings: warnings.slice(0, 12),
  }
  MP.saveMaps(id, data)
  return data
}

/* ---------------- 扫描主流程 ---------------- */

/**
 * 启动地图扫描（异步后台运行，不阻塞 HTTP/工具调用）。
 * 返回 { started:true, sessionId, status:'running' }，
 * 或 { started:false, status:'unsupported'|'error', error }（启动前即可判定的失败）。
 */
export async function startMapScan(host, moduleId, opts = {}) {
  const id = C.slug(moduleId)
  const m = C.getModule(id)
  if (!m) throw new Error(`模组不存在：${moduleId}`)
  const running = activeRuns.get(id)
  if (running) return { started: true, already: true, sessionId: running.sessionId, status: 'running' }
  const dir = moduleDir(id)
  const file = opts.file
    ? (path.isAbsolute(String(opts.file)) ? String(opts.file) : path.join(C.DATA, String(opts.file)))
    : path.join(dir, 'source.pdf')
  if (!fs.existsSync(file)) return { started: false, status: 'error', error: '该模组没有原始 PDF 文件（source.pdf），无法扫描地图；文本模组不参与地图扫描。' }
  const agents = host?.get?.('agents')
  if (!agents || typeof agents.create !== 'function') return { started: false, status: 'error', error: 'AI 地图扫描不可用：DSH 没有可用的 agents 服务。' }
  const route = defaultRoute(host)
  if (!route) return { started: false, status: 'error', error: 'AI 地图扫描不可用：还没有可用的默认模型（agent-default-model）。' }
  try {
    const llm = host?.get?.('llm')
    if (llm && typeof llm.resolveModelInfo === 'function') {
      const info = await llm.resolveModelInfo(route.provider, route.model)
      const mods = info?.inputModalities
      if (Array.isArray(mods) && !mods.includes('image')) {
        return { started: false, status: 'unsupported', error: `当前默认模型 ${route.provider}/${route.model} 不支持图片输入，无法识图扫描地图；请切换到支持识图的模型（如 DeepSeek V4.1 Flash）后重试。` }
      }
    }
  } catch { /* 无法查询能力时交给会话尝试 */ }
  const attachments = host?.get?.('attachments')
  if (!attachments || typeof attachments.saveImages !== 'function') return { started: false, status: 'error', error: 'AI 地图扫描不可用：DSH 没有可用的附件服务（attachments）。' }

  const sessionId = `coc7e-map-v1-${crypto.randomUUID()}`
  const startedAt = new Date().toISOString()
  const meta = metaOf(id)
  meta.mapScan = {
    status: 'running', sessionId, startedAt, finishedAt: '', error: '', note: '',
    model: { provider: route.provider, model: route.model },
    pageFrom: Number(opts.pageFrom) || 1, pageTo: Number(opts.pageTo) || null,
    candidates: 0, totalFound: 0, maps: 0, omitted: 0, truncated: false, warnings: [],
  }
  saveMeta(id, meta)
  const run = makeRun(id, sessionId)
  activeRuns.set(id, run)
  void runMapScan({ host, id, m, sessionId, startedAt, route, file, opts, run }).catch(() => {})
  return { started: true, sessionId, status: 'running' }
}

async function runMapScan(job) {
  const { host, id, m, sessionId, route, file, opts, run } = job
  const dir = moduleDir(id)
  const agents = host.get('agents')
  const attachments = host.get('attachments')
  const warnings = []
  const updateMeta = (patch) => {
    try {
      if (!moduleAlive(id)) return
      const cur = metaOf(id)
      if (cur.mapScan?.sessionId !== sessionId) return
      cur.mapScan = { ...(cur.mapScan ?? {}), ...patch }
      saveMeta(id, cur)
    } catch { /* ignore */ }
  }
  let handle = null
  try {
    if (run.stop) throw new Error(stopFailureText(run.stopReason))
    if (!moduleAlive(id)) { run.status = 'deleted'; return }
    const extracted = await MP.extractCandidates(id, { file, pageFrom: opts.pageFrom, pageTo: opts.pageTo, maxImages: opts.maxImages })
    warnings.push(...(extracted.warnings ?? []))
    if (run.stop) throw new Error(stopFailureText(run.stopReason))
    if (!moduleAlive(id)) { run.status = 'deleted'; return }
    updateMeta({
      candidates: extracted.candidates.length, totalFound: extracted.totalFound, omitted: extracted.omitted,
      pageFrom: extracted.pageFrom, pageTo: extracted.pageTo, totalPages: extracted.totalPages,
      truncated: extracted.truncated, warnings: warnings.slice(0, 6),
    })
    if (!extracted.candidates.length) {
      const empty = writeMapsResult(id, { m, sessionId, route, extracted, state: { saved: [], skipped: [] }, warnings })
      if (!empty) { run.status = 'deleted'; return }
      updateMeta({ status: 'done', finishedAt: new Date().toISOString(), maps: 0, note: '本段页码内没有发现候选图片（可能是纯文字 PDF 或只有整页底图）' })
      return
    }
    // 候选图存入附件库，供 user 消息以 ImageBlock 引用
    for (const c of extracted.candidates) {
      if (run.stop) throw new Error(stopFailureText(run.stopReason))
      if (!moduleAlive(id)) { run.status = 'deleted'; return }
      const data = fs.readFileSync(path.join(dir, c.file))
      const refs = await attachments.saveImages([{ data: new Uint8Array(data), mediaType: 'image/png', name: `地图候选 第${c.page}页 ${c.width}x${c.height}` }])
      if (!refs || !refs[0]) throw new Error(`候选图保存到附件库失败（第 ${c.page} 页）`)
      c.attachment = refs[0]
    }
    const state = { moduleId: id, candidates: extracted.candidates, currentNo: 0, saved: [], skipped: [], processed: new Map() }
    handle = await agents.create({
      sessionId,
      meta: { cwd: C.DATA },
      agentOptions: route,
      setup: async (agentCtx) => {
        const tools = agentCtx?.tools
        const prompt = agentCtx?.systemPrompt
        if (typeof tools?.register !== 'function') throw new Error('地图扫描会话没有可用的工具注册表')
        if (typeof tools.restrict === 'function') tools.restrict({ allow: [] })
        for (const def of mapTools(state)) tools.register(guardTool(def, run))
        if (typeof prompt?.section === 'function') {
          const order = typeof prompt.getSectionOrder === 'function' ? prompt.getSectionOrder('DEPLOYMENT_PERSONA_PREFIX') : 10
          prompt.section({ name: SECTION_NAME, order: Number.isFinite(order) ? order : 10, text: mapperPrompt(m.title, extracted.candidates.length) })
        } else {
          throw new Error('地图扫描会话没有可用的系统提示服务')
        }
      },
    })
    const agent = attachHandle(run, handle)
    if (run.stop) throw new Error(stopFailureText(run.stopReason))
    if (!moduleAlive(id)) { run.status = 'deleted'; return }
    try { agent?.ctx?.get?.('sessionTitle')?.rename?.(agent.session, `地图扫描 · ${m.title}`) } catch { /* ignore */ }
    const oneTurn = async (cand, text) => {
      if (run.stop) throw new Error(stopFailureText(run.stopReason))
      const content = [{ type: 'text', text }]
      if (cand?.attachment) content.push({ type: 'image', attachment: cand.attachment })
      state.currentNo = cand?.no ?? 0
      const before = state.processed.has(cand?.no)
      try {
        agent.followup({ role: 'user', content, source: { kind: 'user' } })
      } catch {
        return false
      }
      const idle = await waitForIdle(run, agent)
      if (idle.kind === 'timeout') throw new Error(`AI 地图扫描超时：等待会话响应超过 ${idle.timeoutMs} 毫秒，已中止地图扫描。`)
      if (idle.kind === 'stopped' || run.stop) throw new Error(stopFailureText(run.stopReason))
      const idleError = idle.kind === 'idle-error' ? idle.error : undefined
      const reason = await lastTurnEnd(agent.session)
      const failure = reasonToFailure(reason, idleError)
      if (failure) return false
      return before || state.processed.has(cand?.no)
    }
    let failures = 0
    for (const c of extracted.candidates) {
      if (run.stop) throw new Error(stopFailureText(run.stopReason))
      if (!moduleAlive(id)) { run.status = 'deleted'; return }
      const intro = `第 ${c.no}/${extracted.candidates.length} 张候选图（PDF 第 ${c.page} 页，${c.width}×${c.height}）。请判断它是不是地图，并调用 map_skip 或 map_save 提交结果。`
      let ok = await oneTurn(c, intro)
      if (!ok && !run.stop) ok = await oneTurn(null, '上一张图还没有提交结果。请只针对刚才那张图调用 map_save（是地图）或 map_skip（不是地图）。')
      if (!ok) {
        if (!state.processed.has(c.no)) {
          state.skipped.push({ candidateId: c.candidateId, page: c.page, candidateNo: c.no, reason: '模型未给出结论' })
          state.processed.set(c.no, { maps: [], skipped: '模型未给出结论' })
        }
        failures++
        if (failures >= 3) throw new Error('连续 3 张候选图处理失败，已停止地图扫描')
      } else {
        failures = 0
      }
      updateMeta({ maps: state.saved.length })
    }
    if (run.stop) throw new Error(stopFailureText(run.stopReason))
    if (!moduleAlive(id)) { run.status = 'deleted'; return }
    const data = writeMapsResult(id, { m, sessionId, route, extracted, state, warnings })
    if (!data) { run.status = 'deleted'; return }
    updateMeta({
      status: 'done', finishedAt: new Date().toISOString(), maps: data.maps.length,
      skipped: state.skipped.length, warnings: warnings.slice(0, 6),
      note: data.maps.length ? '' : '已逐一查看候选图片，但没有识别出地图',
    })
  } catch (err) {
    if (!moduleAlive(id)) {
      // 模组已删除：不写 meta、不重建目录，只清理内存运行态
      run.status = 'deleted'
    } else if (run.stop && run.stopReason === 'timeout') {
      run.status = 'timeout'
      updateMeta({ status: 'error', error: err?.message ?? 'AI 地图扫描超时，已中止地图扫描。', finishedAt: new Date().toISOString() })
    } else if (run.stop) {
      run.status = 'aborted'
      updateMeta({ status: 'error', error: stopFailureText(run.stopReason), finishedAt: new Date().toISOString() })
    } else {
      updateMeta({ status: 'error', error: err?.message ?? String(err), finishedAt: new Date().toISOString() })
    }
  } finally {
    // 先释放运行锁（同步、不等待 dispose），让同一模组可立即重新启动；dispose 失败/变慢不影响锁释放
    run.settled = true
    if (activeRuns.get(id) === run) activeRuns.delete(id)
    if (handle && !run.handle) attachHandle(run, handle)
    await disposeRun(run)
    try { run._resolveDone() } catch { /* ignore */ }
  }
}

/**
 * 取消正在运行的地图扫描（供 modules.delete 调用）：打断 whenIdle 等待、dispose 会话并立即释放运行锁。
 * 返回 boolean：true 表示确实取消了一个运行中的扫描。之后的收尾会自检模组是否仍存在，不会让已删除模组复活。
 */
export function cancelMapScan(id) {
  const mid = C.slug(id)
  const run = activeRuns.get(mid)
  if (!run) return false
  stopRun(run, 'cancelled')
  if (activeRuns.get(mid) === run) activeRuns.delete(mid)
  void disposeRun(run)
  return true
}
