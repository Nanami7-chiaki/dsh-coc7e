// ai-lifecycle-test.mjs — AI 流程生命周期回归测试（离线、临时 DSH_HOME、假 agents）：
// 四个 AI 流程的等待超时、自动对跑停止/续跑、启动迁移、取消钩子与「删除模组后收尾不复活」。
// 用法：node scripts/ai-lifecycle-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'

const tmpHome = path.join(os.tmpdir(), `coc7e-ai-lifecycle-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`)
fs.mkdirSync(tmpHome, { recursive: true })
process.env.DSH_HOME = tmpHome
process.env.DSH_COC7E_AI_TIMEOUT_MS = '5000'

const C = await import('../lib/core.js')
const R = await import('../lib/reader.js')
const RV = await import('../lib/reviewer.js')
const MR = await import('../lib/mapper.js')
const MP = await import('../lib/maps.js')
const PT = await import('../lib/playtest.js')

C.ensureDirs()

let pass = 0
let fail = 0
function ok(cond, msg) {
  if (cond) { pass++; console.log(`  ✓ ${msg}`) } else { fail++; console.log(`  ✗ ${msg}`) }
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
async function waitFor(fn, timeoutMs = 5000, stepMs = 20) {
  const until = Date.now() + timeoutMs
  while (Date.now() < until) {
    try { if (await fn()) return true } catch { /* ignore */ }
    await sleep(stepMs)
  }
  return false
}
function setAiTimeout(ms) { process.env.DSH_COC7E_AI_TIMEOUT_MS = String(ms) }

const modDir = (id) => path.join(C.DIRS.modules, C.slug(id))
const metaOf = (id) => C.readJson(path.join(modDir(id), 'module.json'), {})
const MODULE_TEXT = '# 第一幕：雨夜入镇\n\n调查员在雨夜抵达小镇。\n\n# 第二幕：灯塔\n\n灯塔下藏着秘密。\n'

/* ---------------- 假 agents 宿主 ---------------- */
function makeHost(opts = {}) {
  const state = { created: [], disposed: 0 }
  const presets = {
    list: async () => [{ id: 'coc7e-keeper', name: '守秘人' }],
    resolve: async () => ({ id: 'coc7e-keeper' }),
    mount: async () => {},
  }
  const agents = {
    async create({ sessionId, setup }) {
      const tools = new Map()
      const events = []
      if (opts.seedPlayerText && String(sessionId).includes('-pc-')) {
        events.push({ type: 'assistant/message', seq: 0, data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: '上一轮玩家的输出。' }] } } })
      }
      await setup({
        tools: {
          restrict: () => {},
          register: (t) => { tools.set(t.name, t) },
        },
        systemPrompt: { section: () => {}, getSectionOrder: () => 10 },
      })
      let idleResolve
      const idle = new Promise((r) => { idleResolve = r })
      const session = {
        get seq() { return events.length },
        readEvents: async (a, b) => events.slice(a, b),
      }
      const rec = { sessionId, disposed: false }
      const agent = {
        session,
        ctx: { get: (name) => (name === 'sessionTitle' ? { rename: () => {} } : undefined) },
        whenIdle: () => (opts.hang ? new Promise(() => {}) : idle),
        followup(msg) {
          const finish = () => {
            events.push({ type: 'turn/end', seq: events.length, data: { reason: { kind: 'completed' } } })
            idleResolve()
          }
          if (!opts.onFollowup) { finish(); return }
          const tool = async (name, args = {}) => {
            const def = tools.get(name)
            if (!def) throw new Error(`工具未注册：${name}`)
            return def.execute(args, {})
          }
          Promise.resolve()
            .then(() => opts.onFollowup({ tool, msg, events, sessionId }))
            .then(finish)
            .catch((err) => {
              events.push({ type: 'turn/end', seq: events.length, data: { reason: { kind: 'error', error: { message: String(err?.message ?? err) } } } })
              idleResolve()
            })
        },
      }
      state.created.push(rec)
      return {
        agent,
        dispose: async () => {
          if (rec.disposed) return
          rec.disposed = true
          state.disposed++
        },
      }
    },
    async resume(opts) {
      return agents.create({ sessionId: opts.resumeSessionId, setup: opts.setup })
    },
  }
  const modelSel = () => ({ provider: 'mock-provider', model: 'mock-flash' })
  const host = {
    get(name) {
      if (name === 'agents') return agents
      if (name === 'agentDefaultModel') return { currentSelection: modelSel }
      if (name === 'agentPresets') return presets
      if (name === 'attachments') return { saveImages: async (imgs) => imgs.map((im, i) => ({ id: `att-${i}`, mediaType: im.mediaType, name: im.name })) }
      if (name === 'llm') return { resolveModelInfo: async () => ({ inputModalities: ['text', 'image'] }) }
      return undefined
    },
  }
  return { host, state }
}

/* ---------------- 成功的 AI 工具调用脚本 ---------------- */
async function readerFollowup({ sessionId, tool }) {
  if (String(sessionId).startsWith('coc7e-review')) {
    await tool('reviewer_outline', {})
    await tool('reviewer_read_index', {})
    await tool('reviewer_report', { part: 'part-01', markdown: '## 审查意见\n\n无问题。' })
    await tool('reviewer_finish', { summary: '审查完成' })
    return
  }
  await tool('reader_outline', {})
  await tool('reader_read', { from: 1, to: 2 })
  await tool('reader_write_part', { title: '第一幕：雨夜入镇', from: 1, to: 2, markdown: '## 场景\n\n- 雨夜入镇。' })
  await tool('reader_write_index', { markdown: '# 目录索引\n\n- part-01 第一幕' })
  await tool('reader_finish', { note: '生命周期测试完成' })
}

async function reviewerFollowup({ tool }) {
  await tool('reviewer_outline', {})
  await tool('reviewer_read_index', {})
  await tool('reviewer_report', { part: 'part-01', markdown: '## 审查意见\n\n无问题。' })
  await tool('reviewer_finish', { summary: '审查完成' })
}

async function mapperFollowup({ tool, msg }) {
  const hasImage = (msg?.content ?? []).some((b) => b.type === 'image')
  if (!hasImage) return
  await tool('map_save', {
    imageNo: 1, title: '测试地图', kind: 'floorplan',
    nodes: [{ name: '入口', number: '1' }, { name: '大厅', number: '2' }],
    edges: [{ from: '1', to: '2', label: '门' }],
  })
}

/* ---------------- 合成含一张候选图的 PDF ---------------- */
function writeTestPdf(file) {
  const width = 300
  const height = 300
  const rgb = Buffer.alloc(width * height * 3)
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 3
      rgb[i] = Math.floor((x * 255) / width)
      rgb[i + 1] = Math.floor((y * 255) / height)
      rgb[i + 2] = 120
    }
  }
  const img = zlib.deflateSync(rgb)
  const content = Buffer.from('q 300 0 0 300 100 100 cm /Im1 Do Q\n', 'ascii')
  const bodies = [
    Buffer.from('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n', 'ascii'),
    Buffer.from('2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n', 'ascii'),
    Buffer.from('3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /XObject << /Im1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n', 'ascii'),
    Buffer.concat([
      Buffer.from(`4 0 obj\n<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /FlateDecode /Length ${img.length} >>\nstream\n`, 'ascii'),
      img,
      Buffer.from('\nendstream\nendobj\n', 'ascii'),
    ]),
    Buffer.concat([
      Buffer.from(`5 0 obj\n<< /Length ${content.length} >>\nstream\n`, 'ascii'),
      content,
      Buffer.from('endstream\nendobj\n', 'ascii'),
    ]),
  ]
  let out = Buffer.from('%PDF-1.4\n', 'ascii')
  const offsets = [0]
  for (const b of bodies) { offsets.push(out.length); out = Buffer.concat([out, b]) }
  const xrefPos = out.length
  let xref = 'xref\n0 6\n0000000000 65535 f \n'
  for (let i = 1; i <= 5; i++) xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`
  const trailer = `trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xrefPos}\n%%EOF\n`
  fs.writeFileSync(file, Buffer.concat([out, Buffer.from(xref + trailer, 'ascii')]))
}

function makeReviewModule(title) {
  const mod = C.importModule({ title, text: MODULE_TEXT, autoSplit: false })
  const dir = modDir(mod.id)
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'parts', 'part-01.md'), '# part-01\n\n调查员在雨夜抵达小镇。\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'index.md'), '# 目录索引\n\n- part-01 第一幕\n', 'utf8')
  const mf = path.join(dir, 'module.json')
  const meta = C.readJson(mf, {})
  meta.aiSplit = { ...(meta.aiSplit ?? {}), status: 'done', parts: [{ id: 'part-01', title: '第一幕：雨夜入镇', from: 1, to: 2, chars: 16 }] }
  meta.parts = { count: 1, mode: 'ai', index: 'index.md' }
  C.writeJson(mf, meta)
  return { mod, dir, mf }
}

function makePdfModule(title) {
  const mod = C.importModule({ title, text: '# 第一幕：测试\n\n地图扫描生命周期测试。\n', autoSplit: false })
  const dir = modDir(mod.id)
  writeTestPdf(path.join(dir, 'source.pdf'))
  return { mod, dir }
}

try {
  /* ================= [1] reader 超时 → error / dispose / 锁释放 / 可重启 ================= */
  console.log('[1] reader 超时与重启')
  setAiTimeout(200)
  const rMod = C.importModule({ title: '生命周期·精读', text: MODULE_TEXT, autoSplit: false })
  const rH1 = makeHost({ hang: true })
  let r1 = await R.startAiSplit(rH1.host, rMod.id)
  ok(r1.started === true && r1.already !== true, 'reader 首次启动成功')
  let rDone = await waitFor(() => metaOf(rMod.id).aiSplit?.status === 'error' && rH1.state.disposed >= 1, 4000)
  let rMeta = metaOf(rMod.id)
  ok(rDone && rMeta.aiSplit?.error?.includes('超时'), `reader 超时后落盘 error 且说明超时（status=${rMeta.aiSplit?.status}，error=${rMeta.aiSplit?.error}）`)
  ok(rH1.state.disposed === 1, 'reader 超时后 dispose 挂起的会话句柄')
  await sleep(20)
  const rH2 = makeHost({ onFollowup: readerFollowup })
  r1 = await R.startAiSplit(rH2.host, rMod.id)
  ok(r1.started === true && r1.already !== true, 'reader 超时清理后可用新会话重新启动（未返回 already）')
  rDone = await waitFor(() => metaOf(rMod.id).aiSplit?.status === 'done' && metaOf(rMod.id).review?.status === 'done', 5000)
  ok(rDone, `reader 重启后正常完成（aiSplit=${metaOf(rMod.id).aiSplit?.status}，review=${metaOf(rMod.id).review?.status}）`)
  ok(rH2.state.disposed >= 2, 'reader 重启完成后正常 dispose（含自动审查）')

  /* ================= [2] reader 取消（运行中）→ 打断 / 落盘 / 锁释放 ================= */
  console.log('[2] reader 取消与锁释放')
  setAiTimeout(5000)
  const rcMod = C.importModule({ title: '生命周期·精读取消', text: MODULE_TEXT, autoSplit: false })
  const rcH1 = makeHost({ hang: true })
  await R.startAiSplit(rcH1.host, rcMod.id)
  ok(rcH1.state.created.length === 1, 'reader 挂起会话已创建')
  const tRc = Date.now()
  ok(R.cancelAiSplit(rcMod.id) === true, 'cancelAiSplit 返回 true')
  let rcDone = await waitFor(() => metaOf(rcMod.id).aiSplit?.status === 'error' && rcH1.state.disposed >= 1, 1500)
  ok(rcDone && Date.now() - tRc < 1000, 'cancelAiSplit 立即打断 whenIdle（无需等待超时）')
  ok(metaOf(rcMod.id).aiSplit?.error?.includes('取消'), `取消后落盘 error 且说明取消（error=${metaOf(rcMod.id).aiSplit?.error}）`)
  ok(rcH1.state.disposed === 1, '取消后 dispose 会话句柄')
  ok(R.cancelAiSplit(rcMod.id) === false, '重复 cancelAiSplit 返回 false')
  ok(R.cancelAiSplit('不存在的模组') === false, '未知模组 cancelAiSplit 返回 false')
  await sleep(20)
  const rcH2 = makeHost({ onFollowup: readerFollowup })
  const rc2 = await R.startAiSplit(rcH2.host, rcMod.id)
  ok(rc2.started === true && rc2.already !== true, '取消释放锁后可重新启动 reader')
  ok(await waitFor(() => metaOf(rcMod.id).aiSplit?.status === 'done', 5000), '取消后重启的 reader 正常完成')

  /* ================= [3] reader 删除中取消 → 不复活、锁清理 ================= */
  console.log('[3] reader 删除后不复活')
  const rdMod = C.importModule({ title: '生命周期·精读删除', text: MODULE_TEXT, autoSplit: false })
  const rdH = makeHost({ hang: true })
  await R.startAiSplit(rdH.host, rdMod.id)
  fs.rmSync(modDir(rdMod.id), { recursive: true, force: true })
  ok(R.cancelAiSplit(rdMod.id) === true, '删除后 cancelAiSplit 返回 true')
  await waitFor(() => rdH.state.disposed >= 1, 1500)
  await sleep(60)
  ok(rdH.state.disposed === 1, '删除后取消仍 dispose 会话句柄')
  ok(!fs.existsSync(modDir(rdMod.id)), '删除后 reader 迟到收尾没有重建模组目录/module.json')
  ok(R.cancelAiSplit(rdMod.id) === false, '删除后运行锁已释放（再次 cancel 为 false）')
  let threw = false
  try { await R.startAiSplit(rdH.host, rdMod.id) } catch (e) { threw = String(e?.message ?? e).includes('模组不存在') }
  ok(threw, '删除后运行锁已清理（重新启动报模组不存在，而非 already）')

  /* ================= [4] reviewer 超时 → error / dispose / 可重启 ================= */
  console.log('[4] reviewer 超时与重启')
  setAiTimeout(200)
  const v = makeReviewModule('生命周期·审查')
  const vH1 = makeHost({ hang: true })
  let v1 = await RV.startReview(vH1.host, v.mod.id)
  ok(v1.started === true && v1.already !== true, 'reviewer 首次启动成功')
  let vDone = await waitFor(() => metaOf(v.mod.id).review?.status === 'error' && vH1.state.disposed >= 1, 4000)
  let vMeta = metaOf(v.mod.id)
  ok(vDone && vMeta.review?.error?.includes('超时'), `reviewer 超时后落盘 error 且说明超时（status=${vMeta.review?.status}，error=${vMeta.review?.error}）`)
  ok(vH1.state.disposed === 1, 'reviewer 超时后 dispose 挂起的会话句柄')
  await sleep(20)
  const vH2 = makeHost({ onFollowup: reviewerFollowup })
  v1 = await RV.startReview(vH2.host, v.mod.id)
  ok(v1.started === true && v1.already !== true, 'reviewer 超时清理后可重新启动')
  vDone = await waitFor(() => metaOf(v.mod.id).review?.status === 'done' && vH2.state.disposed >= 1, 5000)
  ok(vDone, `reviewer 重启后正常完成（status=${metaOf(v.mod.id).review?.status}）`)
  ok(fs.existsSync(path.join(v.dir, 'review', 'report.md')), 'reviewer 重启后生成审查报告')

  /* ================= [5] reviewer 取消（运行中）与删除后不复活 ================= */
  console.log('[5] reviewer 取消与删除后不复活')
  setAiTimeout(5000)
  const vc = makeReviewModule('生命周期·审查取消')
  const vcH = makeHost({ hang: true })
  await RV.startReview(vcH.host, vc.mod.id)
  const tVc = Date.now()
  ok(RV.cancelReview(vc.mod.id) === true, 'cancelReview 返回 true')
  let vcDone = await waitFor(() => metaOf(vc.mod.id).review?.status === 'error' && vcH.state.disposed >= 1, 1500)
  ok(vcDone && Date.now() - tVc < 1000, 'cancelReview 立即打断 whenIdle')
  ok(metaOf(vc.mod.id).review?.error?.includes('取消'), `取消后落盘 error 且说明取消（error=${metaOf(vc.mod.id).review?.error}）`)
  ok(vcH.state.disposed === 1, '审查取消后 dispose 会话句柄')
  ok(RV.cancelReview(vc.mod.id) === false && RV.cancelReview('不存在的模组') === false, '重复/未知 cancelReview 返回 false')
  await sleep(20)
  const vcH2 = makeHost({ onFollowup: reviewerFollowup })
  const vc2 = await RV.startReview(vcH2.host, vc.mod.id)
  ok(vc2.started === true && vc2.already !== true, '审查取消释放锁后可重新启动')
  ok(await waitFor(() => metaOf(vc.mod.id).review?.status === 'done', 5000), '审查取消后重启正常完成')

  const vd = makeReviewModule('生命周期·审查删除')
  const vdH = makeHost({ hang: true })
  await RV.startReview(vdH.host, vd.mod.id)
  fs.rmSync(vd.dir, { recursive: true, force: true })
  ok(RV.cancelReview(vd.mod.id) === true, '删除后 cancelReview 返回 true')
  await waitFor(() => vdH.state.disposed >= 1, 1500)
  await sleep(60)
  ok(vdH.state.disposed === 1, '删除后取消仍 dispose 会话句柄')
  ok(!fs.existsSync(vd.dir), '删除后 reviewer 迟到收尾没有重建模组目录/report.md/module.json')
  ok(RV.cancelReview(vd.mod.id) === false, '删除后审查运行锁已释放')
  threw = false
  try { await RV.startReview(vdH.host, vd.mod.id) } catch (e) { threw = String(e?.message ?? e).includes('模组不存在') }
  ok(threw, '删除后审查重新启动报模组不存在（锁已清理）')

  /* ================= [6] mapper 超时 → error / dispose / 可重启 ================= */
  console.log('[6] mapper 超时与重启')
  setAiTimeout(200)
  const m1 = makePdfModule('生命周期·地图')
  const mH1 = makeHost({ hang: true })
  let mr1 = await MR.startMapScan(mH1.host, m1.mod.id, { pageFrom: 1, pageTo: 1 })
  ok(mr1.started === true && mr1.already !== true, 'mapper 首次启动成功')
  let mrDone = await waitFor(() => mH1.state.created.length === 1, 8000)
  ok(mrDone, 'mapper 已创建挂起的扫描会话')
  mrDone = await waitFor(() => metaOf(m1.mod.id).mapScan?.status === 'error' && mH1.state.disposed >= 1, 5000)
  let mrMeta = metaOf(m1.mod.id)
  ok(mrDone && mrMeta.mapScan?.error?.includes('超时'), `mapper 超时后落盘 error 且说明超时（status=${mrMeta.mapScan?.status}，error=${mrMeta.mapScan?.error}）`)
  ok(mH1.state.disposed === 1, 'mapper 超时后 dispose 会话句柄')
  await sleep(20)
  const mH2 = makeHost({ onFollowup: mapperFollowup })
  mr1 = await MR.startMapScan(mH2.host, m1.mod.id, { pageFrom: 1, pageTo: 1 })
  ok(mr1.started === true && mr1.already !== true, 'mapper 超时清理后可重新启动')
  mrDone = await waitFor(() => metaOf(m1.mod.id).mapScan?.status === 'done' && mH2.state.disposed >= 1, 8000)
  ok(mrDone && MP.loadMaps(m1.mod.id)?.maps?.length === 1, `mapper 重启后正常完成（status=${metaOf(m1.mod.id).mapScan?.status}，maps=${MP.loadMaps(m1.mod.id)?.maps?.length}）`)
  ok(mH2.state.disposed === 1, 'mapper 重启完成后正常 dispose')

  /* ================= [7] mapper 取消（运行中）→ 打断 / 落盘 / 锁释放 ================= */
  console.log('[7] mapper 取消与锁释放')
  setAiTimeout(5000)
  const mc = makePdfModule('生命周期·地图取消')
  const mcH = makeHost({ hang: true })
  await MR.startMapScan(mcH.host, mc.mod.id, { pageFrom: 1, pageTo: 1 })
  ok(await waitFor(() => mcH.state.created.length === 1, 8000), 'mapper 挂起会话已创建')
  const tMc = Date.now()
  ok(MR.cancelMapScan(mc.mod.id) === true, 'cancelMapScan 返回 true')
  let mcDone = await waitFor(() => metaOf(mc.mod.id).mapScan?.status === 'error' && mcH.state.disposed >= 1, 1500)
  ok(mcDone && Date.now() - tMc < 1000, 'cancelMapScan 立即打断 whenIdle')
  ok(metaOf(mc.mod.id).mapScan?.error?.includes('取消'), `取消后落盘 error 且说明取消（error=${metaOf(mc.mod.id).mapScan?.error}）`)
  ok(mcH.state.disposed === 1, '地图取消后 dispose 会话句柄')
  ok(MR.cancelMapScan(mc.mod.id) === false && MR.cancelMapScan('不存在的模组') === false, '重复/未知 cancelMapScan 返回 false')
  await sleep(20)
  const mcH2 = makeHost({ onFollowup: mapperFollowup })
  const mc2 = await MR.startMapScan(mcH2.host, mc.mod.id, { pageFrom: 1, pageTo: 1 })
  ok(mc2.started === true && mc2.already !== true, '地图取消释放锁后可重新启动')
  ok(await waitFor(() => metaOf(mc.mod.id).mapScan?.status === 'done', 8000), '地图取消后重启正常完成')

  /* ================= [8] mapper 删除中取消 → 不复活、锁清理 ================= */
  console.log('[8] mapper 删除后不复活')
  const md = makePdfModule('生命周期·地图删除')
  const mdH = makeHost({ hang: true })
  await MR.startMapScan(mdH.host, md.mod.id, { pageFrom: 1, pageTo: 1 })
  ok(await waitFor(() => mdH.state.created.length === 1, 8000), 'mapper 删除前挂起会话已创建')
  fs.rmSync(md.dir, { recursive: true, force: true })
  ok(MR.cancelMapScan(md.mod.id) === true, '删除后 cancelMapScan 返回 true')
  await waitFor(() => mdH.state.disposed >= 1, 1500)
  await sleep(80)
  ok(mdH.state.disposed === 1, '删除后取消仍 dispose 会话句柄')
  ok(!fs.existsSync(md.dir), '删除后 mapper 迟到收尾没有重建 maps/module.json/模组目录')
  ok(MR.cancelMapScan(md.mod.id) === false, '删除后地图运行锁已释放')
  threw = false
  try { await MR.startMapScan(mdH.host, md.mod.id, { pageFrom: 1, pageTo: 1 }) } catch (e) { threw = String(e?.message ?? e).includes('模组不存在') }
  ok(threw, '删除后地图重新启动报模组不存在（锁已清理）')

  /* ================= [9] playtest stop → 不再挂起 / 状态 / dispose / 可重启/续跑 ================= */
  console.log('[9] playtest stop 与重启/续跑')
  setAiTimeout(5000)
  const ws = path.join(tmpHome, 'ws')
  fs.mkdirSync(ws, { recursive: true })
  const ptMod = C.importModule({ title: '生命周期·对跑', text: '## 第一幕\n\n一间上锁的屋子，窗外是雨夜。\n', autoSplit: false })
  const ptH1 = makeHost({ hang: true })
  const st1 = await PT.startPlaytest(ptH1.host, { moduleId: ptMod.id, cwd: ws, maxExchanges: 2 })
  await waitFor(() => C.readJson(st1.stateFile)?.status === 'running' && ptH1.state.created.length === 2, 2000)
  const tStop = Date.now()
  const stop1 = await PT.stopPlaytest()
  const s1 = C.readJson(st1.stateFile)
  ok(stop1.stopped === true && stop1.status === 'stopped' && Date.now() - tStop < 1500, 'stopPlaytest 立即返回 stopped 状态')
  ok(s1?.status === 'stopped' && s1?.stopReason === 'user' && s1?.error?.includes('停止'), `stop 后 state 落盘 stopped 与原因（status=${s1?.status}，stopReason=${s1?.stopReason}）`)
  ok(ptH1.state.disposed === 2, 'stop 后两个会话句柄均 dispose')
  ok(await waitFor(() => PT.playtestStatus()?.status === 'stopped', 500), 'stop 后 playtestStatus 为 stopped')
  const ptH2 = makeHost({ hang: true, seedPlayerText: true })
  let st2
  try { st2 = await PT.startPlaytest(ptH2.host, { moduleId: ptMod.id, cwd: ws, maxExchanges: 2 }); ok(true, 'stop 后可重新 startPlaytest') } catch (e) { ok(false, `stop 后可重新 startPlaytest（失败：${e?.message ?? e}）`) }
  if (st2) {
    await waitFor(() => C.readJson(st2.stateFile)?.status === 'running' && ptH2.state.created.length === 2, 2000)
    await PT.stopPlaytest()
    ok(C.readJson(st2.stateFile)?.status === 'stopped' && ptH2.state.disposed === 2, '第二次 start/stop 同样生效')
    const ptH3 = makeHost({ hang: true, seedPlayerText: true })
    let res
    try { res = await PT.resumePlaytest(ptH3.host, { testId: st2.testId, extraExchanges: 1 }); ok(res.resumed === true, 'stop 后可 resumePlaytest') } catch (e) { ok(false, `stop 后可 resumePlaytest（失败：${e?.message ?? e}）`) }
    if (res) {
      await waitFor(() => C.readJson(st2.stateFile)?.status === 'running', 2000)
      await sleep(60)
      const stopR = await PT.stopPlaytest()
      ok(stopR.stopped === true && C.readJson(st2.stateFile)?.status === 'stopped' && ptH3.state.disposed === 2, 'resume 后的对跑可再次 stop 并 dispose 两个句柄')
    }
  }

  /* ================= [10] playtest 超时 → error / dispose / 可重启 ================= */
  console.log('[10] playtest 超时与重启')
  setAiTimeout(200)
  await sleep(30)
  const ptH4 = makeHost({ hang: true })
  const st4 = await PT.startPlaytest(ptH4.host, { moduleId: ptMod.id, cwd: ws, maxExchanges: 2 })
  let ptDone = await waitFor(() => C.readJson(st4.stateFile)?.status === 'error' && ptH4.state.disposed === 2, 4000)
  const s4 = C.readJson(st4.stateFile)
  ok(ptDone && s4?.error?.includes('超时') && s4?.stopReason === 'timeout', `对跑超时后落盘 error 且说明超时（status=${s4?.status}，error=${s4?.error}）`)
  ok(ptH4.state.disposed === 2, '对跑超时后两个会话句柄均 dispose')
  await sleep(40)
  setAiTimeout(5000)
  const ptH5 = makeHost({ hang: true })
  let st5
  try { st5 = await PT.startPlaytest(ptH5.host, { moduleId: ptMod.id, cwd: ws, maxExchanges: 2 }); ok(true, '对跑超时清理后可重新 startPlaytest') } catch (e) { ok(false, `对跑超时清理后可重新 startPlaytest（失败：${e?.message ?? e}）`) }
  if (st5) {
    await waitFor(() => C.readJson(st5.stateFile)?.status === 'running' && ptH5.state.created.length === 2, 2000)
    await PT.stopPlaytest()
    ok(C.readJson(st5.stateFile)?.status === 'stopped', '超时后重启的对跑可正常停止')
  }

  /* ================= [11] playtest 启动迁移：僵尸 running → 中断 error ================= */
  console.log('[11] recoverInterruptedPlaytests 启动迁移')
  const playBase = path.join(C.DATA, 'playtest')
  const zombies = ['pt-zombie-running', 'pt-zombie-starting']
  for (const [id, status] of [[zombies[0], 'running'], [zombies[1], 'starting']]) {
    fs.mkdirSync(path.join(playBase, id), { recursive: true })
    fs.writeFileSync(path.join(playBase, id, 'state.json'), JSON.stringify({ testId: id, status, error: '', updatedAt: new Date().toISOString() }, null, 2), 'utf8')
  }
  // 有一个存活实例时不应误伤它
  const ptH6 = makeHost({ hang: true })
  const st6 = await PT.startPlaytest(ptH6.host, { moduleId: ptMod.id, cwd: ws, maxExchanges: 2 })
  await waitFor(() => C.readJson(st6.stateFile)?.status === 'running', 2000)
  const rec = PT.recoverInterruptedPlaytests()
  ok(rec.recovered === 2 && zombies.every((id) => rec.testIds.includes(id)), `迁移只恢复僵尸状态（recovered=${rec.recovered}，ids=${rec.testIds.join(',')}）`)
  ok(zombies.every((id) => {
    const s = C.readJson(path.join(playBase, id, 'state.json'))
    return s?.status === 'error' && s?.stopReason === 'restart' && s?.error?.includes('中断') && !!s?.finishedAt
  }), '僵尸 running/starting 被标为 error 且记录重启中断原因')
  ok(C.readJson(st6.stateFile)?.status === 'running', '迁移不误伤当前进程内仍存活的 running 测试')
  await PT.stopPlaytest()
  ok(C.readJson(st6.stateFile)?.status === 'stopped', '迁移检查后存活测试仍可 stop')

  console.log(`\n结果：${pass} 通过，${fail} 失败`)
  if (fail) process.exitCode = 1
} catch (err) {
  console.error('AI_LIFECYCLE_TEST_CRASHED:', err)
  process.exitCode = 1
} finally {
  setAiTimeout(200)
  try { await new Promise((r) => setTimeout(r, 80)) } catch { /* ignore */ }
  if ((process.exitCode ?? 0) === 0) console.log('AI_LIFECYCLE_TEST_OK')
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch { /* ignore */ }
}
