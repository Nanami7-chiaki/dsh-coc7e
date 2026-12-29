// session-isolation-test.mjs — 第二批回归：会话级暂存（#17）、会话绑定战役（#18）、检定记录按会话隔离（#16）、存档改名（#19）。
// 用法：node scripts/session-isolation-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-sess-home-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
async function expectThrow(fn, needle, msg) {
  try { await fn(); failures++; console.error('  FAIL -', msg, '(没有抛错)') }
  catch (e) {
    if (String(e?.message ?? '').includes(needle)) console.log('  ok -', msg)
    else { failures++; console.error('  FAIL -', msg, '→ 实际错误：', e?.message) }
  }
}

Math.random = () => 0.5 // die(100) = 51

const tools = new Map()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: (session) => session.header.cwd },
}
const names = I.registerTools(ctx)
check(names.length === 35, '35 tools registered')
const call = async (name, args = {}, exec = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, exec)
}
const sessionExec = (cwd, sid) => ({ agent: { session: { id: sid, header: { cwd } } } })

C.ensureDirs()
const ws = path.join(os.tmpdir(), `coc7e-sess-ws-${Date.now()}`)
fs.mkdirSync(ws, { recursive: true })
const base = path.join(ws, '.coc7e')
const sidA = 'sess-alpha-1111'
const sidB = 'sess-beta-2222'
const sidC = 'sess-gamma-3333'
const rootA = path.join(base, 'sessions', C.slug(sidA))
const rootB = path.join(base, 'sessions', C.slug(sidB))
const rootC = path.join(base, 'sessions', C.slug(sidC))
const execA = sessionExec(ws, sidA)
const execB = sessionExec(ws, sidB)
const execC = sessionExec(ws, sidC)

const sheet = {
  name: '会话测试员', occupation: '记者', gender: '女', age: 28,
  attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 55, INT: 75, POW: 60, EDU: 70, LUCK: 50 },
  derived: {
    hp: { current: 12, max: 12 }, san: { current: 60, max: 99 }, luck: { current: 50, max: 50 },
    mp: { current: 12, max: 12 }, build: 0, db: '0', mov: 8,
  },
  skills: { 侦查: 40, 聆听: 50, 图书馆使用: 50, '格斗（斗殴）': 40 },
  weapons: [], items: ['笔记本'], background: '',
}
const archiveFile = path.join(C.DIRS.characters, '会话测试员.json')
C.writeJson(archiveFile, { ...sheet, savedAt: '2026-01-01T00:00:00.000Z', campaign: '旧局' })

/* ---------- [1] 会话级暂存：两个会话互不串卡 ---------- */
console.log('\n[1] 会话级暂存互不串卡')
{
  const r1 = await call('coc_load_sheet', { name: '会话测试员' }, execA)
  check(r1.text.includes('已载入'), '会话 A 载入存档卡成功')
  check(fs.existsSync(path.join(rootA, 'sheets', '会话测试员.json')), '载入后复制到会话 A 的 sheets 暂存')
  check(!fs.existsSync(path.join(base, 'sheets', '会话测试员.json')), '不再写到工作区根 .coc7e/sheets')
  check(fs.existsSync(path.join(rootA, 'active.json')), '会话 A 有独立的 active.json')
  check(!fs.existsSync(path.join(base, 'active.json')), '工作区根不产生 active.json')
  const ra = await call('coc_sheet', { action: 'patch', patch: { skills: { 侦查: 55 } } }, execA)
  check(ra.text.includes('已更新 会话测试员'), '会话 A patch 成功')
  check(C.withWorkspace(ws, () => C.loadSheet('会话测试员').sheet.skills['侦查'], sidA) === 55, '会话 A 暂存侦查=55')
  check(C.readJson(archiveFile).skills['侦查'] === 40, '长期存档未被游戏期修改污染（侦查仍 40）')

  const r2 = await call('coc_sheet', { action: 'use', name: '会话测试员' }, execB)
  check(r2.text.includes('会话测试员'), '会话 B 载入同一张存档卡')
  check(fs.existsSync(path.join(rootB, 'sheets', '会话测试员.json')), '会话 B 也有自己的暂存副本')
  await call('coc_sheet', { action: 'patch', patch: { skills: { 侦查: 70 } } }, execB)
  check(C.withWorkspace(ws, () => C.loadSheet('会话测试员').sheet.skills['侦查'], sidB) === 70, '会话 B 改为 70 不影响 A')
  check(C.withWorkspace(ws, () => C.loadSheet('会话测试员').sheet.skills['侦查'], sidA) === 55, '会话 A 仍为 55')
  check(C.withWorkspace(ws, () => C.runDir('sheets'), sidA) === path.join(rootA, 'sheets'), 'C.runDir 返回会话目录')
  check(C.withWorkspace(ws, () => C.runRoot(), sidA) === rootA, 'C.runRoot 返回会话根')
}

/* ---------- [2] 旧版 .coc7e 根暂存兼容回退 ---------- */
console.log('\n[2] 旧版 .coc7e 根暂存兼容回退')
{
  fs.mkdirSync(path.join(base, 'sheets'), { recursive: true })
  fs.writeFileSync(path.join(base, 'sheets', '旧暂存员.json'), JSON.stringify({ ...sheet, name: '旧暂存员', skills: { 侦查: 33 } }))
  const r = await call('coc_load_sheet', { name: '旧暂存员' }, execC)
  check(r.text.includes('已载入'), '旧根暂存卡仍可被新会话载入')
  check(fs.existsSync(path.join(rootC, 'sheets', '旧暂存员.json')), '载入时复制到会话 C 的新暂存')
  check(C.readJson(path.join(base, 'sheets', '旧暂存员.json')).skills['侦查'] === 33, '旧根暂存文件未被修改')
  check(C.withWorkspace(ws, () => C.listSheets().find((x) => x.name === '旧暂存员')?.source, sidC) === '进行中', 'listSheets 把会话暂存标为「进行中」')
}

/* ---------- [3] 检定记录按会话隔离（#16） ---------- */
console.log('\n[3] 检定记录按会话隔离（#16）')
{
  const cA = await call('coc_check', { skill: '侦查' }, execA) // 51 > 40 普通失败
  check(cA.text.includes('失败'), '会话 A 侦查检定失败，记录保存')
  await expectThrow(() => call('coc_push', { skill: '侦查' }), '没有可孤注的检定记录', '会话 B 不能孤注会话 A 的失败记录')
  const cB = await call('coc_check', { skill: '聆听' }, execB) // 51 > 50 失败
  check(cB.text.includes('失败'), '会话 B 聆听检定失败')
  const pB = await call('coc_push', { skill: '聆听' }, execB)
  check(pB.text.includes('孤注一掷'), '会话 B 可以孤注自己的失败记录')
  const pA = await call('coc_push', { skill: '侦查' }, execA)
  check(pA.text.includes('孤注一掷'), '会话 A 的记录仍在，可以孤注')
  await expectThrow(() => call('coc_push', { skill: '侦查' }, execA), '已经孤注一掷过了', '同一记录不能孤注两次')
  await expectThrow(() => call('coc_push', { skill: '心理学' }, execB), '没有可孤注的检定记录', '无记录时给出明确错误')
}

/* ---------- [4] 会话绑定战役（#17/#18） ---------- */
console.log('\n[4] 会话级战役与绑定')
{
  const ia = await call('coc_log', { action: 'init', campaign: 'A局', title: '测试战役A' }, execA)
  check(ia.text.includes('A局'), '会话 A 初始化战役 A局')
  check(fs.existsSync(path.join(rootA, 'campaigns', 'A局.json')), '战役记录写进会话 A 的 campaigns')
  check(!fs.existsSync(path.join(base, 'campaigns', 'A局.json')), '不写工作区根 campaigns')
  const map1 = C.readJson(path.join(base, 'session-campaigns.json'), {})
  check(map1[sidA] === 'A局', 'session-campaigns.json 记录 sidA→A局')
  check(C.withWorkspace(ws, () => C.currentCampaignName(), sidA) === 'A局', '会话 A 当前战役为 A局')
  check(C.withWorkspace(ws, () => C.currentCampaignName(), sidB) === 'default', '会话 B 当前战役仍为 default')
  const ib = await call('coc_log', { action: 'init', campaign: 'B局', title: '测试战役B' }, execB)
  check(ib.text.includes('B局') && fs.existsSync(path.join(rootB, 'campaigns', 'B局.json')), '会话 B 初始化战役 B局')
  const map2 = C.readJson(path.join(base, 'session-campaigns.json'), {})
  check(map2[sidA] === 'A局' && map2[sidB] === 'B局', '绑定表各自独立')
  await call('coc_log', { action: 'event', text: 'A 的事件' }, execA)
  await call('coc_log', { action: 'event', text: 'B 的事件' }, execB)
  const ca = C.withWorkspace(ws, () => C.getCampaign('A局'), sidA)
  const cb = C.withWorkspace(ws, () => C.getCampaign('B局'), sidB)
  check(ca.events.some((e) => e.text === 'A 的事件') && !ca.events.some((e) => e.text === 'B 的事件'), '会话 A 只看到自己的事件')
  check(cb.events.some((e) => e.text === 'B 的事件') && !cb.events.some((e) => e.text === 'A 的事件'), '会话 B 只看到自己的事件')
  const ga = await call('coc_log', { action: 'get' }, execA)
  check(ga.text.includes('A局') && ga.text.includes('A 的事件') && !ga.text.includes('B 的事件'), '会话 A 的 coc_log get 只读本会话战役')
  const gb = await call('coc_log', { action: 'get' }, execB)
  check(gb.text.includes('B局') && gb.text.includes('B 的事件') && !gb.text.includes('A 的事件'), '会话 B 的 coc_log get 只读本会话战役')
  // 未在会话里新建战役时，同名存档战役可作起点读取
  C.writeJson(path.join(C.DIRS.campaigns, '旧战役.json'), { campaign: '旧战役', acts: [], scene: '', events: [{ at: 'x', text: '旧事件' }], flags: {}, clues: [] })
  const old = C.withWorkspace(ws, () => C.getCampaign('旧战役'), sidC)
  check(old.events?.[0]?.text === '旧事件', '新会话读取同名存档战役作为继续起点')
  const legacyCamp = path.join(base, 'campaigns', '旧战役.json')
  fs.mkdirSync(path.dirname(legacyCamp), { recursive: true })
  fs.writeFileSync(legacyCamp, JSON.stringify({ campaign: '旧战役', acts: [], scene: '', events: [{ at: 'y', text: '旧根暂存事件' }], flags: {}, clues: [] }))
  const old2 = C.withWorkspace(ws, () => C.getCampaign('旧战役'), sidC)
  check(old2.events?.[0]?.text === '旧根暂存事件', '旧版 .coc7e/campaigns 优先于长期存档')
}

/* ---------- [5] 存档改名/覆盖（#19） ---------- */
console.log('\n[5] 存档改名同步暂存与归档')
{
  const r = await call('coc_save_sheet', { name: '改名调查员', campaign: 'A局', note: '改名测试' }, execA)
  check(r.text.includes('已保存存档：改名调查员'), 'coc_save_sheet 改名保存成功')
  check(r.text.includes('已改名'), '返回文案提示已改名')
  check(r.text.includes('已归档战役记录'), '同时归档会话暂存战役')
  check(!fs.existsSync(path.join(rootA, 'sheets', '会话测试员.json')), '会话 A 暂存旧名文件已删除')
  check(fs.existsSync(path.join(rootA, 'sheets', '改名调查员.json')), '会话 A 暂存新名文件存在')
  check(!fs.existsSync(archiveFile), '长期存档旧名文件已删除')
  const newArchive = path.join(C.DIRS.characters, '改名调查员.json')
  check(fs.existsSync(newArchive), '长期存档新名文件存在')
  const snap = C.readJson(newArchive)
  check(snap.name === '改名调查员' && snap.campaign === 'A局' && snap.note === '改名测试' && snap.skills['侦查'] === 55, '归档内容为新名+会话 A 当前状态')
  check(fs.existsSync(path.join(rootB, 'sheets', '会话测试员.json')), '会话 B 的暂存卡不受影响')
  check(fs.existsSync(path.join(C.DIRS.campaigns, 'A局.json')), '会话 A 的战役记录已归档到长期目录')
  const activeA = C.readJson(path.join(rootA, 'active.json'))
  check(activeA?.name === '改名调查员', '会话 A 激活指针更新为新名')
  check(C.readJson(path.join(rootB, 'active.json'))?.name === '会话测试员', '会话 B 激活指针不变')
}

/* ---------- [6] 无会话上下文：行为与旧版一致 ---------- */
console.log('\n[6] 无会话上下文仍读写 profile-data')
{
  const dataBefore = path.join(C.DATA, 'campaigns', 'r-test.json')
  const r = await call('coc_log', { action: 'init', campaign: 'r-test', title: '无会话' })
  check(r.text.includes('r-test'), '无会话 coc_log init 正常')
  check(fs.existsSync(dataBefore), '无会话战役写入 DATA/campaigns')
  check(C.runRoot() === null && C.withWorkspace(ws, () => C.runRoot() === path.join(base, 'sessions', C.slug(sidA)), sidA), 'ALS 在 withWorkspace 外为 null、会话内为会话根')
}

console.log(`\n${failures === 0 ? 'SESSION_ISOLATION_TEST_OK' : `SESSION_ISOLATION_TEST_FAILED (${failures})`}`)
try { fs.rmSync(tmpHome, { recursive: true, force: true }); fs.rmSync(ws, { recursive: true, force: true }) } catch {}
if (failures > 0) process.exitCode = 1
