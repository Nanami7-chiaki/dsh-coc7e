// staging-test.mjs — 游戏期工作区暂存（<工作区>/.coc7e）与一局结束归档（profile-data/coc7e）测试。
// 用法：node scripts/staging-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-stage-home-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}

/* ---------- 可控随机数（本测试只需要稳定的骰值） ---------- */
Math.random = () => 0.5

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: (session) => session.header.cwd },
}
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
const call = async (name, args = {}, exec = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, exec)
}
const sessionExec = (cwd) => ({ agent: { session: { header: { cwd } } } })

C.ensureDirs()
const ws1 = path.join(os.tmpdir(), `coc7e-ws1-${Date.now()}`)
const ws2 = path.join(os.tmpdir(), `coc7e-ws2-${Date.now()}`)
const ws3 = path.join(os.tmpdir(), `coc7e-ws3-${Date.now()}`)
for (const w of [ws1, ws2, ws3]) fs.mkdirSync(w, { recursive: true })

const sheet = {
  name: '暂存测试员', occupation: '记者', gender: '男', age: 30,
  attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70, LUCK: 55 },
  derived: {
    hp: { current: 12, max: 12 }, san: { current: 65, max: 99 }, luck: { current: 55, max: 55 },
    mp: { current: 13, max: 13 }, build: 0, db: '0', mov: 8,
  },
  skills: { 侦查: 60, 图书馆使用: 50, 聆听: 45 },
  weapons: [], items: ['笔记本'], background: '',
}
const charFile = path.join(C.DIRS.characters, '暂存测试员.json')
C.writeJson(charFile, { ...sheet, savedAt: '2026-01-01T00:00:00.000Z', campaign: '旧局' })

/* ---------- [1] 无会话上下文：行为与旧版一致 ---------- */
console.log('\n[1] 没有会话上下文时仍读写 profile-data')
check(C.runRoot() === null, '默认没有运行工作区')
{
  const r = await call('coc_sheet', { action: 'use', name: '暂存测试员' })
  check(r.text.includes('暂存测试员'), '无会话 use 正常载入')
  check(fs.existsSync(path.join(C.DATA, 'active.json')), '无会话仍写入 DATA/active.json')
  await call('coc_sheet', { action: 'patch', patch: { skills: { 侦查: 75 } } })
  check(fs.existsSync(path.join(C.DIRS.sheets, '暂存测试员.json')), '无会话 patch 仍写入 DIRS.sheets')
  check(JSON.parse(fs.readFileSync(path.join(C.DIRS.sheets, '暂存测试员.json'), 'utf8')).skills['侦查'] === 75, '无会话 patch 更新旧 sheets 文件（侦查 75）')
  check(!fs.existsSync(path.join(ws1, '.coc7e')), '无会话不创建 .coc7e')
}

/* ---------- [2] 会话内：载入存档复制到工作区暂存 ---------- */
console.log('\n[2] 会话内载入存档 → 复制到 .coc7e/sheets')
const ex1 = sessionExec(ws1)
{
  const r = await call('coc_load_sheet', { name: '暂存测试员' }, ex1)
  check(r.text.includes('已载入「暂存测试员」'), 'coc_load_sheet 载入成功')
  check(fs.existsSync(path.join(ws1, '.coc7e', 'sheets', '暂存测试员.json')), '角色卡已复制到工作区 .coc7e/sheets')
  const act = JSON.parse(fs.readFileSync(path.join(ws1, '.coc7e', 'active.json'), 'utf8'))
  check(act.name === '暂存测试员' && act.file.includes(path.join('.coc7e', 'sheets')), '工作区 active.json 指向工作区暂存卡')
  const oldAct = JSON.parse(fs.readFileSync(path.join(C.DATA, 'active.json'), 'utf8'))
  check(!oldAct.file.includes('.coc7e'), 'DATA/active.json 未被会话内载入改动')
  check(C.runRoot() === null, '工具返回后运行工作区上下文已退出')
}

/* ---------- [3] 会话内修改只落工作区 ---------- */
console.log('\n[3] 游戏内修改只写入工作区暂存')
{
  await call('coc_sheet', { action: 'patch', name: '暂存测试员', patch: { items: ['笔记本', '手电筒'], skills: { 侦查: 70, 图书馆使用: 50, 聆听: 45 } } }, ex1)
  const staged = JSON.parse(fs.readFileSync(path.join(ws1, '.coc7e', 'sheets', '暂存测试员.json'), 'utf8'))
  const archived = JSON.parse(fs.readFileSync(charFile, 'utf8'))
  check(staged.items.includes('手电筒') && staged.skills['侦查'] === 70, '工作区角色卡已更新')
  check(!archived.items.includes('手电筒') && archived.skills['侦查'] === 60, '本地存档在游戏期间保持不变')
  check(fs.existsSync(path.join(C.DIRS.sheets, '暂存测试员.json')) && JSON.parse(fs.readFileSync(path.join(C.DIRS.sheets, '暂存测试员.json'), 'utf8')).skills['侦查'] === 75, '旧 sheets 文件未被本局修改（仍为旧版读档值）')
  const listText = (await call('coc_sheet', { action: 'list' }, ex1)).text
  check(listText.includes('暂存测试员') && listText.includes('进行中'), '会话内 list 显示工作区进行中角色')
  const noSessionList = (await call('coc_sheet', { action: 'list' })).text
  check(noSessionList.includes('存档'), '无会话 list 显示本地存档')
}

/* ---------- [4] 战役、战斗、追逐、建卡都暂存在工作区 ---------- */
console.log('\n[4] 战役 / 战斗 / 追逐 / 建卡暂存')
{
  await call('coc_log', { action: 'init', campaign: '暂存战役', title: '暂存测试模组' }, ex1)
  await call('coc_log', { action: 'event', campaign: '暂存战役', text: '第一局事件' }, ex1)
  check(fs.existsSync(path.join(ws1, '.coc7e', 'campaigns', '暂存战役.json')), '战役写入 .coc7e/campaigns')
  check(!fs.existsSync(path.join(C.DIRS.campaigns, '暂存战役.json')), '游戏期间不写 DATA/campaigns')

  await call('coc_combat', {
    action: 'start', campaign: '暂存战役',
    combatants: [
      { name: '甲', hp: 12, dex: 70, con: 50, build: 0, skills: { 闪避: 40 } },
      { name: '乙', hp: 10, dex: 50, con: 50, build: 0, skills: { 闪避: 40 } },
    ],
  }, ex1)
  check(fs.existsSync(path.join(ws1, '.coc7e', 'combats', '暂存战役.json')), '战斗写入 .coc7e/combats')
  check(!fs.existsSync(path.join(C.DATA, 'combats', '暂存战役.json')), '游戏期间不写 DATA/combats')

  await call('coc_chase', {
    action: 'start', campaign: '暂存战役',
    locations: ['A', 'B', 'C'],
    fleeing: [{ name: '逃', mov: 9, dex: 70, speedResult: '成功' }],
    pursuers: [{ name: '追', mov: 9, dex: 50, speedResult: '成功' }],
  }, ex1)
  check(fs.existsSync(path.join(ws1, '.coc7e', 'chases', '暂存战役.json')), '追逐写入 .coc7e/chases')
  check(!fs.existsSync(path.join(C.DATA, 'chases', '暂存战役.json')), '游戏期间不写 DATA/chases')

  const fin = { STR: 45, CON: 75, SIZ: 55, DEX: 90, APP: 30, INT: 55, POW: 75, EDU: 80 }
  await call('coc_chargen', {
    action: 'build', name: '建卡暂存员', occupation: '记者', age: 30, era: '1920s',
    attributes: fin, luck: 45, creditRating: 20,
    occupational: { 图书馆使用: 70, 心理学: 80, 侦查: 50, 历史: 60, '艺术与手艺（摄影）': 20, 话术: 20 },
    interest: { 闪避: 30, 聆听: 60, 急救: 20 }, background: {}, gender: '男',
  }, ex1)
  check(fs.existsSync(path.join(ws1, '.coc7e', 'sheets', '建卡暂存员.json')), '建卡写入 .coc7e/sheets')
  check(!fs.existsSync(path.join(C.DIRS.sheets, '建卡暂存员.json')), '建卡不写 profile DATA/sheets')
}

/* ---------- [5] 读完工作区状态再回到当前卡 ---------- */
await call('coc_sheet', { action: 'use', name: '暂存测试员' }, ex1)

/* ---------- [6] 一局结束：coc_save_sheet 归档角色卡与战役 ---------- */
console.log('\n[6] coc_save_sheet 归档到 profile-data')
{
  const out = await call('coc_save_sheet', { campaign: '暂存战役', note: '第一局结束' }, ex1)
  check(out.text.includes('已归档战役记录：1 个'), '保存输出包含归档战役提示')
  const archived = JSON.parse(fs.readFileSync(charFile, 'utf8'))
  check(archived.items.includes('手电筒') && archived.note === '第一局结束' && archived.campaign === '暂存战役', '角色卡已归档到 characters（含本局进度）')
  const campFile = path.join(C.DIRS.campaigns, '暂存战役.json')
  check(fs.existsSync(campFile), '战役已归档到 DATA/campaigns')
  const camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
  check(camp.title === '暂存测试模组' && camp.events.some((e) => e.text === '第一局事件'), '归档战役含标题与事件')
  check(C.archiveCampaigns().length === 0, '无会话时 archiveCampaigns 不做事')
}

/* ---------- [7] 新会话继续：先读本地归档，再写新工作区，结束再归档 ---------- */
console.log('\n[7] 新工作区继续旧战役')
const ex2 = sessionExec(ws2)
{
  const inWs2 = C.withWorkspace(ws2, () => C.getCampaign('暂存战役'))
  check(inWs2.title === '暂存测试模组' && inWs2.events.some((e) => e.text === '第一局事件'), '新工作区 getCampaign 回退读取本地归档战役')
  await call('coc_log', { action: 'event', campaign: '暂存战役', text: '第二局事件' }, ex2)
  const staged2 = JSON.parse(fs.readFileSync(path.join(ws2, '.coc7e', 'campaigns', '暂存战役.json'), 'utf8'))
  const archNow = JSON.parse(fs.readFileSync(path.join(C.DIRS.campaigns, '暂存战役.json'), 'utf8'))
  check(staged2.events.some((e) => e.text === '第二局事件'), '新工作区写入第二局事件')
  check(!archNow.events.some((e) => e.text === '第二局事件'), '归档战役在第二局结束前保持旧版')
  await call('coc_load_sheet', { name: '暂存测试员' }, ex2)
  check(fs.existsSync(path.join(ws2, '.coc7e', 'sheets', '暂存测试员.json')), '新工作区载入角色卡副本')
  await call('coc_save_sheet', { campaign: '暂存战役', note: '第二局结束' }, ex2)
  const arch2 = JSON.parse(fs.readFileSync(path.join(C.DIRS.campaigns, '暂存战役.json'), 'utf8'))
  check(arch2.events.some((e) => e.text === '第二局事件'), '第二局结束归档后战役包含新事件')
}

/* ---------- [8] 无 workingDirectory 服务时回退 session.header.cwd ---------- */
console.log('\n[8] 回退读取 session.header.cwd')
{
  const tools2 = new Map()
  I.registerTools({ tools: { register: (def) => tools2.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} })
  await tools2.get('coc_load_sheet').execute({ name: '暂存测试员' }, sessionExec(ws3))
  check(fs.existsSync(path.join(ws3, '.coc7e', 'sheets', '暂存测试员.json')), '无 workingDirectory 服务时仍按 header.cwd 暂存')
}

/* ---------- 收尾 ---------- */
for (const p of [tmpHome, ws1, ws2, ws3]) { try { fs.rmSync(p, { recursive: true, force: true }) } catch {} }
console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
