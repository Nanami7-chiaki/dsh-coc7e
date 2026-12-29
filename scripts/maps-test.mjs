// maps-test.mjs — 地图扫描与拓扑离线测试：候选图过滤、地图标准化、双向/单向通路与寻路、coc_map 工具、
// startMapScan 守卫，以及（存在真实测试 PDF 时）走一遍假 agents/attachments 的完整识图流程。
// 用法：node scripts/maps-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-maps-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const MP = await import('../lib/maps.js')
const MR = await import('../lib/mapper.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
async function expectThrow(fn, needle, msg) {
  try {
    await (typeof fn === 'function' ? fn() : fn)
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const m = String(e?.message ?? e)
    check(!needle || m.includes(needle), `${msg} → 「${m}」`)
  }
}
async function waitFor(fn, timeoutMs = 30000, stepMs = 150) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    if (await fn()) return true
    await new Promise((r) => setTimeout(r, stepMs))
  }
  return false
}

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: (session) => session?.header?.cwd ?? null },
}
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
check(names.includes('coc_map'), 'coc_map 已注册')
const call = async (name, args = {}, exec = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, exec)
}
C.ensureDirs()

/* ---------- [1] isMapCandidate 过滤 ---------- */
console.log('[1] isMapCandidate 过滤')
const PW = 612, PH = 792
check(MP.isMapCandidate({ width: 1443, height: 1115, bounds: { width: 300, height: 400 } }, PW, PH) === true, '300×400 的内嵌图是候选')
check(MP.isMapCandidate({ width: 40, height: 30, bounds: { width: 40, height: 30 } }, PW, PH) === false, '40×30 小装饰图被过滤')
check(MP.isMapCandidate({ width: 850, height: 1100, bounds: { width: 612, height: 792 } }, PW, PH) === false, '整页底图被过滤')
check(MP.isMapCandidate({ width: 60, height: 800, bounds: { width: 50, height: 600 } }, PW, PH) === false, '窄长条被过滤')
check(MP.isMapCandidate({ width: 300, height: 200, bounds: { width: 300, height: 200 } }, undefined, undefined) === true, '无页面尺寸时按默认页面尺寸计算占比')

/* ---------- [2] 方向/类型归一 ---------- */
console.log('[2] normalizeDirection / normalizeKind')
check(MP.normalizeDirection('') === 'both', '默认 both')
check(MP.normalizeDirection('双向') === 'both', '双向 → both')
check(MP.normalizeDirection('单向') === 'forward', '单向 → forward')
check(MP.normalizeDirection('one-way') === 'forward', 'one-way → forward')
check(MP.normalizeDirection('只能返回') === 'reverse', '只能返回 → reverse')
check(MP.normalizeDirection('REVERSE') === 'reverse', 'REVERSE → reverse')
check(MP.normalizeKind('区域地图') === 'region' && MP.normalizeKind('floorplan') === 'floorplan' && MP.normalizeKind('site') === 'site', 'kind 归一')

/* ---------- [3] normalizeMap + 邻居 + 寻路（含单向） ---------- */
console.log('[3] normalizeMap / neighbors / route')
const rawMap = {
  title: '测试庄园', kind: 'floorplan', legend: '1 门厅；2 书房；3 地窖',
  nodes: [
    { name: '门厅', number: '1' },
    { name: '书房', number: '2' },
    { name: '地窖', number: '3', description: '潮湿阴冷' },
  ],
  edges: [
    { from: '1', to: '2', label: '走廊' },
    { from: '书房', to: '地窖', direction: '单向', notes: '暗门只能下行' },
    { from: '门厅', to: '地窖', direction: 'reverse' },
    { from: '1', to: '1' },
  ],
}
const m1 = MP.normalizeMap(rawMap, { id: 'map-p27-1', page: 27, image: 'maps/images/p27-abc.png', imageNo: 1 })
check(m1.id === 'map-p27-1' && m1.page === 27 && m1.kind === 'floorplan', '元数据写入')
check(m1.nodes.length === 3 && m1.nodes[2].description === '潮湿阴冷', '节点保留编号与描述')
check(m1.edges.length === 3, '自环边被忽略、有效边 3 条')
check(m1.directed === true, '含单向边 → directed=true')
const e2 = m1.edges.find((e) => e.from === 'n2' && e.to === 'n3')
check(e2 && e2.direction === 'forward', '「单向」解析为 forward（书房 → 地窖）')
const e3 = m1.edges.find((e) => e.direction === 'reverse')
check(e3 && e3.from === 'n1' && e3.to === 'n3', 'reverse 边 from=门厅 to=地窖（只允许 to→from，即地窖→门厅）')
const nb = MP.neighborsText(m1, '书房')
check(nb.includes('↔ [1] 门厅') && nb.includes('→ 单向可前往 [3] 地窖'), 'neighbors 书房：双向门厅 + 单向可达地窖')
check(nb.includes('注意：标「→ 单向」'), '含单向时给出提醒')
const nbCellar = MP.neighborsText(m1, '3')
check(nbCellar.includes('→ 单向可前往 [1] 门厅') && !nbCellar.includes('[2] 书房'), '地窖只能单向回到门厅，不能直接去书房')
const r1 = MP.routeText(m1, '1', '3')
check(r1.includes('[1] 门厅') && r1.includes('[2] 书房') && r1.includes('[3] 地窖') && r1.includes('1 段为单向'), '门厅→地窖 路径：门厅—书房—地窖（含 1 段单向）')
const r2 = MP.routeText(m1, '地窖', '书房')
check(r2.includes('[3] 地窖') && r2.includes('[1] 门厅') && r2.includes('[2] 书房'), '地窖→书房 路径：地窖—门厅—书房')

// 单向阻断：只有 1→2 的 forward 边时，2 不能回到 1
const mOne = MP.normalizeMap({
  title: '单行道', nodes: [{ name: '入口', number: '1' }, { name: '深处', number: '2' }],
  edges: [{ from: '1', to: '2', direction: 'forward', label: '单向闸门' }],
}, { id: 'm-one' })
check(MP.routeText(mOne, '1', '2').includes('最短通路'), '单向可达：入口→深处 有路')
const blocked = MP.routeText(mOne, '2', '1')
check(blocked.includes('找不到') && blocked.includes('不要把不存在的路当作可通行'), '单向阻断：深处→入口 无路并提醒不可编造')
const nbDeep = MP.neighborsText(mOne, '深处')
check(!nbDeep.includes('入口'), '单向边的终点不能沿原路返回')

// 全双向 → 无向图
const mFloor = MP.normalizeMap({
  title: '斯默的天堂', kind: 'floorplan',
  nodes: [{ name: '入口', number: '15' }, { name: '舞池', number: '6' }, { name: '吧台', number: '1' }],
  edges: [{ from: '15', to: '6' }, { from: '6', to: '1' }],
}, { id: 'm-floor' })
check(mFloor.directed === false, '全双向 → 无向图')
check(MP.routeText(mFloor, '吧台', '入口').includes('[15] 入口'), '无向图可反向通行')

// 缺少节点引用报错
await expectThrow(() => MP.normalizeMap({ title: '坏图', nodes: [{ name: 'A' }], edges: [{ from: 'A', to: '不存在' }] }), '不存在的地点', 'edges 引用未知地点报错')
await expectThrow(() => MP.normalizeMap({ title: '空图', nodes: [] }), 'nodes 不能为空', '无节点报错')

/* ---------- [4] 格式化文本 ---------- */
console.log('[4] formatMapDetail / formatMapList')
const det = MP.formatMapDetail(m1)
check(det.includes('【地图 map-p27-1】测试庄园') && det.includes('含单向通路（有向图）') && det.includes('图例/说明：1 门厅') && det.includes('→'), 'formatMapDetail 含标题/类型/图例/单向箭头')
const listTxt = MP.formatMapList({ maps: [m1, mFloor] }, '测试')
check(listTxt.includes('已识别地图（2 张）') && listTxt.includes('含单向') && listTxt.includes('无向'), 'formatMapList 列表摘要')

/* ---------- [5] coc_map 工具 + 模组 maps.json + outline ---------- */
console.log('[5] coc_map 工具与 metadata')
const mod = C.importModule({ title: '地图测试模组', text: '# 第一幕：村庄\n\n测试正文。\n', autoSplit: false })
MP.saveMaps(mod.id, { moduleId: mod.id, moduleTitle: mod.title, updatedAt: new Date().toISOString(), maps: [mFloor, { ...m1, moduleId: mod.id }, mOne], candidates: [], skipped: [] })
const metaFile = path.join(MP.moduleDir(mod.id), 'module.json')
const meta = C.readJson(metaFile)
meta.mapScan = { status: 'done', maps: 3, candidates: 5, skipped: 3, startedAt: '2026-12-29T00:00:00.000Z', finishedAt: '2026-12-29T00:01:00.000Z', pageFrom: 1, pageTo: 34, totalPages: 34 }
C.writeJson(metaFile, meta)
let t = await call('coc_map', { action: 'list', module: '地图测试模组' })
check(t.text.includes('已识别地图（3 张）') && t.text.includes('斯默的天堂'), 'coc_map list 按 module 列出地图')
t = await call('coc_map', { action: 'get', module: '地图测试模组', map: '测试庄园' })
check(t.text.includes('测试庄园') && t.text.includes('地窖') && t.text.includes('暗门只能下行'), 'coc_map get 查看完整拓扑')
t = await call('coc_map', { action: 'neighbors', module: '地图测试模组', map: 'map-p27-1', node: '书房' })
check(t.text.includes('单向可前往'), 'coc_map neighbors 查询相邻地点')
t = await call('coc_map', { action: 'route', module: '地图测试模组', map: 'm-one', from: '1', to: '2' })
check(t.text.includes('最短通路'), 'coc_map route（单向可达）')
t = await call('coc_module', { action: 'maps', id: mod.id })
check(t.text.includes('地图测试模组') && t.text.includes('测试庄园'), 'coc_module maps 返回地图列表')
t = await call('coc_module', { action: 'outline', id: mod.id })
check(t.text.includes('地图扫描完成：识别出 3 张地图'), 'outline 显示地图扫描完成状态')
const list = C.listModules().find((m) => m.id === mod.id)
check(list && list.mapScan && list.mapScan.status === 'done' && list.mapScan.maps === 3, 'listModules 带 mapScan 摘要')
check(tools.get('coc_module').parameters.properties.action.enum.includes('scanMaps') && tools.get('coc_module').parameters.properties.action.enum.includes('maps'), 'coc_module 枚举含 scanMaps / maps')

/* ---------- [6] startMapScan 守卫 ---------- */
console.log('[6] startMapScan 守卫')
await expectThrow(() => MR.startMapScan({}, '不存在的模组'), '模组不存在', '未知模组报错')
let g = await MR.startMapScan({}, mod.id)
check(g.started === false && g.status === 'error' && g.error.includes('source.pdf'), '无 source.pdf 的文本模组被拒绝')
fs.writeFileSync(path.join(MP.moduleDir(mod.id), 'source.pdf'), Buffer.from('%PDF-1.4\n'))
const hostNoAgents = { get: () => undefined }
g = await MR.startMapScan(hostNoAgents, mod.id)
check(g.started === false && g.error.includes('agents 服务'), '缺 agents 服务被拒绝')
const modelSel = () => ({ provider: 'deepseek-account', model: 'deepseek-flash' })
const hostTextOnly = {
  get: (name) => name === 'agents' ? { create: async () => { throw new Error('不应被调用') } }
    : name === 'agentDefaultModel' ? { currentSelection: modelSel }
      : name === 'llm' ? { resolveModelInfo: async () => ({ inputModalities: ['text'] }) }
        : undefined,
}
g = await MR.startMapScan(hostTextOnly, mod.id)
check(g.started === false && g.status === 'unsupported' && g.error.includes('不支持图片输入'), '纯文本模型返回 unsupported 并提示切换识图模型')
const hostNoAttachments = {
  get: (name) => name === 'agents' ? { create: async () => { throw new Error('不应被调用') } }
    : name === 'agentDefaultModel' ? { currentSelection: modelSel }
      : name === 'llm' ? { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }
        : undefined,
}
g = await MR.startMapScan(hostNoAttachments, mod.id)
check(g.started === false && g.error.includes('附件服务'), '缺 attachments 服务被拒绝')

/* ---------- [7] 完整流程（真实测试 PDF + 假 agents/attachments） ---------- */
console.log('[7] 完整扫描流程（真实 PDF 存在时）')
const realPdf = process.argv[2] || process.env.COC7E_TEST_PDF || '' // 真实 PDF 由使用者传入，不写死本机路径
if (fs.existsSync(realPdf)) {
  const mod2 = C.importModule({ title: '真实PDF地图测试', text: '# 第一幕：夜总会\n\n地图扫描流程测试。\n', autoSplit: false })
  fs.copyFileSync(realPdf, path.join(MP.moduleDir(mod2.id), 'source.pdf'))
  const created = { saves: 0, images: [] }
  const agents = {
    async create({ sessionId, meta, agentOptions, setup }) {
      created.sessionId = sessionId; created.meta = meta; created.agentOptions = agentOptions
      const registered = new Map(); const sections = []
      await setup({
        tools: { register: (d) => registered.set(d.name, d), restrict: () => {} },
        systemPrompt: { section: (s) => sections.push(s), getSectionOrder: () => 10 },
      })
      created.tools = [...registered.keys()]; created.sections = sections
      const events = []
      let idleResolve = null
      const idle = new Promise((r) => { idleResolve = r })
      const session = { get seq() { return events.length }, readEvents: async (a, b) => events.slice(a, b) }
      const agent = {
        session,
        ctx: { get: (n) => n === 'sessionTitle' ? { rename: () => {} } : undefined },
        whenIdle: () => idle,
        followup(msg) {
          const hasImage = (msg.content || []).some((b) => b.type === 'image')
          void (async () => {
            try {
              if (hasImage) {
                const saved = await registered.get('map_save').execute({
                  imageNo: 1, title: '测试用舞厅地图', kind: 'floorplan',
                  nodes: [{ name: '入口', number: '15' }, { name: '舞池', number: '6' }, { name: '吧台', number: '1' }],
                  edges: [{ from: '15', to: '6', label: '通道' }, { from: '6', to: '1', direction: 'forward', label: '只进不出的单向门' }],
                })
                created.saves++; created.lastSaved = saved.text
              }
            } catch (e) { created.saveError = String(e?.message ?? e) }
            events.push({ type: 'turn/end', seq: events.length, data: { reason: { kind: 'completed' } } })
            idleResolve()
          })()
        },
      }
      return { agent, dispose: async () => { created.disposed = true } }
    },
  }
  const host = {
    get: (name) => name === 'agents' ? agents
      : name === 'agentDefaultModel' ? { currentSelection: modelSel }
        : name === 'llm' ? { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }
          : name === 'attachments' ? { saveImages: async (imgs) => imgs.map((im, i) => ({ id: `att-${i}`, mediaType: im.mediaType, name: im.name })) }
            : undefined,
  }
  const r = await MR.startMapScan(host, mod2.id, { pageFrom: 11, pageTo: 11 })
  check(r.started === true && r.status === 'running', 'startMapScan 启动成功（第 11 页）')
  if (r.started) {
    const ok = await waitFor(async () => {
      const m = C.readJson(metaFileFor(mod2.id), {})
      return m?.mapScan && m.mapScan.status !== 'running'
    }, 45000)
    const ms = C.readJson(metaFileFor(mod2.id), {}).mapScan || {}
    check(ok && ms.status === 'done', `扫描完成（status=${ms.status}${ms.error ? '，' + ms.error : ''}）`)
    check(ms.maps === 1 && ms.candidates === 1, '识别出 1 张地图（1 张候选图）')
    const data = MP.loadMaps(mod2.id)
    const mm = data?.maps?.[0]
    check(!!mm && mm.title === '测试用舞厅地图' && mm.page === 11 && mm.directed === true && mm.nodes.length === 3 && mm.edges.length === 2, 'maps.json 写入地图与拓扑')
    check(created.tools?.includes('map_save') && created.tools?.includes('map_skip') && created.tools?.length === 2, '扫描会话只注册 map_save / map_skip')
    check(created.meta?.cwd === C.DATA, '扫描会话 cwd 为插件数据目录')
    check(Array.isArray(created.sections) && created.sections.length === 1 && created.sections[0].text.includes('地图分析员'), '注入地图分析员提示词')
    check(created.disposed === true, '扫描结束释放会话句柄')
    check(mm && MP.neighborsText(mm, '舞池').includes('↔ [15] 入口') && MP.routeText(mm, '吧台', '舞池').includes('找不到'), '识别结果拓扑可查询（含单向阻断）')
    const list2 = await call('coc_map', { action: 'list', module: mod2.id })
    check(list2.text.includes('测试用舞厅地图'), 'coc_map list 能看到扫描出的地图')
  }
} else {
  console.log('  skip - 未找到真实测试 PDF（传参数或设置 COC7E_TEST_PDF），跳过完整识图流程')
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* ignore */ }
  console.log('MAPS_TEST_SKIP')
  process.exit(42)
}

function metaFileFor(id) { return path.join(MP.moduleDir(id), 'module.json') }

if (failures) { console.error(`\nMAPS_TEST_FAILED (${failures} 项失败)`); process.exit(1) }
console.log('\nMAPS_TEST_OK')
try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* ignore */ }
