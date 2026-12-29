// chargen-test.mjs — 第三章角色创建（coc_chargen）离线测试。
// 用法：node scripts/chargen-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-chargen-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const CG = await import('../lib/chargen.js')
const CH = await import('../lib/chase.js')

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
    const text = String(e?.message ?? e)
    check(!needle || text.includes(needle), `${msg} → 「${text.slice(0, 120)}」`)
  }
}

/* ---------- 可控随机数 ---------- */
let queue = []
Math.random = () => {
  if (!queue.length) throw new Error('随机数队列为空：测试缺少预设骰值')
  return queue.shift()
}
const rndDie = (n, v) => (v - 1 + 0.5) / n
const pushDie = (n, v) => queue.push(rndDie(n, v))
const pushDice = (n, ...vals) => { for (const v of vals) pushDie(n, v) }
function pushD100(roll) {
  const r = Math.max(1, Math.min(100, roll))
  const units = r % 10
  const tens = Math.floor(r / 10) % 10
  pushDie(10, units === 0 ? 10 : units)
  pushDie(10, tens === 0 ? 10 : tens)
}

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
check(names.includes('coc_chargen') && names.includes('coc_chase'), 'coc_chargen / coc_chase 已注册')
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, {})
}

C.ensureDirs()

/* ---------- 纯函数：年龄 / MOV / 衍生值 ---------- */
console.log('\n[1] 年龄档、MOV 与衍生值')
check(CG.ageBand(16).label === '15–19 岁', 'ageBand(16) → 15–19 岁')
check(CG.ageBand(25).label === '20–29 岁' && CG.ageBand(45).label === '40–49 岁', 'ageBand 25/45 档位正确')
check(CG.ageBand(90).label.includes('80–90'), 'ageBand(90) 按 80+ 档')
await expectThrow(() => CG.ageBand(14), '15–90', '年龄 14 非法')
await expectThrow(() => CG.ageBand(91), '15–90', '年龄 91 非法')
check(CG.movementFor({ STR: 50, DEX: 70, SIZ: 60 }, 30) === 8, 'DEX≥SIZ 且 STR<SIZ → MOV 8')
check(CG.movementFor({ STR: 40, DEX: 50, SIZ: 60 }, 30) === 7, 'STR、DEX 均<SIZ → MOV 7')
check(CG.movementFor({ STR: 70, DEX: 80, SIZ: 60 }, 30) === 9, 'STR、DEX 均>SIZ → MOV 9')
check(CG.movementFor({ STR: 70, DEX: 80, SIZ: 60 }, 45) === 8, '40–49 岁 MOV −1')

const ATTR_BASE = { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70 }
const d1 = CG.deriveCharacter(ATTR_BASE, 30, 55)
check(d1.derived.hp.max === 12 && d1.derived.hp.current === 12, 'HP=floor((CON+SIZ)/10)=12')
check(d1.derived.mp.max === 13 && d1.derived.mp.current === 13, 'MP=floor(POW/5)=13')
check(d1.derived.san.current === 65 && d1.derived.san.max === 99, 'SAN=POW / 上限 99')
check(d1.derived.luck === 55, '幸运写入 derived.luck')
check(d1.derived.mov === 8 && d1.derived.db === '0' && d1.derived.build === 0, 'MOV 8 / DB 0 / 体格 0')
check(d1.halves.STR === 25 && d1.halves.POW === 32 && d1.fifths.POW === 13, '半值 / 五分之一正确')
check(CG.deriveCharacter({ ...ATTR_BASE, STR: 80, SIZ: 60 }, 30, 0).derived.db === '+1d4', 'STR+SIZ=140 → DB +1D4（小写）')
check(CG.deriveCharacter({ ...ATTR_BASE, STR: 70, SIZ: 60 }, 30, 0).derived.build === 1, 'STR+SIZ=130 → 体格 1')

/* ---------- 随机属性（standard） ---------- */
console.log('\n[2] rollAttributes standard（年龄 25，含教育增强）')
// 顺序：STR CON SIZ DEX APP INT POW EDU → 幸运 → 教育增强 d100/d10
pushDice(6, 3, 3, 3) // STR 45
pushDice(6, 4, 5, 6) // CON 75
pushDice(6, 2, 3) // SIZ 55
pushDice(6, 6, 6, 6) // DEX 90
pushDice(6, 2, 2, 2) // APP 30
pushDice(6, 1, 4) // INT 55
pushDice(6, 5, 5, 5) // POW 75
pushDice(6, 4, 5) // EDU 75
pushDice(6, 3, 3, 3) // 幸运 45
pushDie(100, 80) // 80 > 75 → +1D10（rollAttributes 用 C.die(100) 单骰）
pushDie(10, 5) // EDU 80
const r25 = CG.rollAttributes({ age: 25 })
check(r25.attributes.STR === 45 && r25.attributes.CON === 75 && r25.attributes.SIZ === 55 && r25.attributes.DEX === 90, '随机属性 STR/CON/SIZ/DEX 正确')
check(r25.attributes.APP === 30 && r25.attributes.INT === 55 && r25.attributes.POW === 75, '随机属性 APP/INT/POW 正确')
check(r25.attributes.EDU === 80 && r25.eduChecks.length === 1 && r25.eduChecks[0].gain === 5, '教育增强 80>75 → +5 → EDU 80')
check(r25.luck === 45 && r25.luckRolls.length === 1, '幸运 45（单次）')
check(r25.derived.hp.max === 13 && r25.derived.mp.max === 15 && r25.derived.san.current === 75, 'HP 13 / MP 15 / SAN 75')
check(r25.method === 'standard' && r25.ageAlloc && Object.keys(r25.ageAlloc).length === 0, '25 岁无年龄扣减')
check(queue.length === 0, '随机数恰好用完')

/* ---------- 手动属性 + 年龄调整（40–49） ---------- */
console.log('\n[3] 手动属性 + 40–49 岁年龄调整')
pushDie(100, 70); pushDie(10, 6) // 第一次教育检定成功 60→66
pushDie(100, 50) // 第二次 50 ≤ 66 → 无成长
const r45 = CG.rollAttributes({
  age: 45, method: 'manual', luck: 50,
  attributes: { STR: 60, CON: 60, SIZ: 60, DEX: 60, APP: 60, INT: 60, POW: 60, EDU: 60 },
  ageAlloc: { STR: 3, CON: 2 },
})
check(r45.attributes.STR === 57 && r45.attributes.CON === 58 && r45.attributes.DEX === 60, '年龄扣减按分配：STR−3 CON−2')
check(r45.attributes.APP === 55, '40–49 岁 APP −5')
check(r45.attributes.EDU === 66 && r45.eduChecks.length === 2 && r45.eduChecks[1].gain === 0, '两次教育检定：+6 / +0')
check(r45.derived.hp.max === 11 && r45.derived.mp.max === 12 && r45.derived.mov === 7, 'HP 11 / MP 12 / MOV 7（年龄 −1）')
check(r45.ageAlloc.STR === 3 && r45.ageAlloc.CON === 2, 'ageAlloc 记录正确')
check(queue.length === 0, '随机数用完')
queue = []
await expectThrow(() => CG.rollAttributes({
  age: 45, method: 'manual', luck: 50,
  attributes: { STR: 60, CON: 60, SIZ: 60, DEX: 60, APP: 60, INT: 60, POW: 60, EDU: 60 },
  ageAlloc: { STR: 3, CON: 1 },
}), '合计扣减 5', 'ageAlloc 合计不足 5 报错')

/* ---------- 15–19 岁：幸运两次取高 ---------- */
console.log('\n[4] 15–19 岁：EDU−5、STR/SIZ 合减 5、幸运两次取高')
pushDice(6, 4, 4, 4) // 幸运 60
pushDice(6, 6, 6, 6) // 幸运 90 → 取高 90
const r16 = CG.rollAttributes({
  age: 16, method: 'manual',
  attributes: { STR: 60, CON: 60, SIZ: 60, DEX: 60, APP: 60, INT: 60, POW: 60, EDU: 60 },
})
check(r16.attributes.EDU === 55, '15–19 岁 EDU −5')
check(r16.ageAlloc && Object.values(r16.ageAlloc).reduce((a, b) => a + b, 0) === 5, 'STR/SIZ 合计扣减 5')
check((r16.attributes.STR + r16.attributes.SIZ) === 115, 'STR+SIZ 合计 115')
check(r16.luck === 90 && r16.luckRolls.length === 2, '幸运两次取高 90')
check(queue.length === 0, '随机数用完')

/* ---------- 购点制 ---------- */
console.log('\n[5] 购点制（合计 460，每项 15–90，INT/SIZ≥40）')
const PB = { STR: 80, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 40, EDU: 30 }
pushDie(100, 50); pushDie(10, 7) // EDU 30 → 37
const rpb = CG.rollAttributes({ age: 25, method: 'pointbuy', attributes: PB, luck: 55 })
check(rpb.attributes.EDU === 37 && rpb.method === 'pointbuy', '购点 EDU 30→37（教育增强 +7）')
check(rpb.luck === 55 && rpb.derived.hp.max === 12, '购点幸运/HP 正确')
queue = []
await expectThrow(() => CG.rollAttributes({ method: 'pointbuy', attributes: { ...PB, STR: 81 } }), '合计 460', '购点合计 ≠ 460 报错')
await expectThrow(() => CG.rollAttributes({ method: 'pointbuy', attributes: { STR: 80, CON: 60, SIZ: 50, DEX: 70, APP: 60, INT: 39, POW: 41, EDU: 60 } }), 'INT 与 SIZ 不能低于 40', '购点 INT<40 报错')
pushDie(100, 10)
const rlow = CG.rollAttributes({ method: 'pointbuy', allowLow: true, luck: 55, attributes: { STR: 80, CON: 60, SIZ: 50, DEX: 70, APP: 60, INT: 39, POW: 41, EDU: 60 } })
check(rlow.attributes.INT === 39, 'allowLow:true 放行 INT 39')
queue = []

/* ---------- 职业点数公式与预算 ---------- */
console.log('\n[6] 职业点数公式、技能基础值、资产表')
const parsed = CG.parsePointFormula('教育x2+意志x2或敏捷x2', { EDU: 70, POW: 65, DEX: 50 })
check(parsed.options.length === 2 && parsed.options[0].total === 270 && parsed.options[1].total === 240, '点公式解析：教育×2+意志×2=270；教育×2+敏捷×2=240')
const fin = { STR: 45, CON: 75, SIZ: 55, DEX: 90, APP: 30, INT: 55, POW: 75, EDU: 80 }
const bj = CG.occupationBudget('记者', fin)
check(bj.formula === '教育x4' && bj.options[0].total === 320, '记者：教育x4 = 320')
check(bj.interestPoints === 110 && bj.creditRange.min === 9 && bj.creditRange.max === 30, '兴趣点 110 / 信用评级 9–30')
check(bj.skillsText.includes('图书馆使用'), '本职技能文本含 图书馆使用')
check(CG.baseSkillOf('闪避', fin).base === 45, '闪避 = DEX/2 = 45')
check(CG.baseSkillOf('母语', fin).base === 80, '母语 = EDU = 80')
check(CG.baseSkillOf('格斗(斗殴)', fin).base === 25, '格斗(斗殴) 基础 25')
await expectThrow(() => CG.baseSkillOf('格斗', fin), '专攻组', '单独“格斗”提示专攻组')
const unk = CG.baseSkillOf('并不存在的技能', fin)
check(unk.base === 0 && String(unk.warning).includes('未在技能表中找到'), '未知技能按 0 并给 warning')
const a20 = CG.lookupAssets(20, '1920s')
check(a20.level === '标准' && a20.cash === 40 && a20.assets === 1000 && a20.spending === 10, '1920s 标准 CR20：$40 / $1000 / $10')
const a20m = CG.lookupAssets(20, 'modern')
check(a20m.level === '标准' && a20m.cash === 800 && a20m.assets === 20000 && a20m.spending === 200, '现代 标准 CR20：$800 / $20000 / $200')
check(CG.lookupAssets(0, '1920s').level === '身无分文' && CG.lookupAssets(0, '1920s').cash === 0.5, 'CR0 身无分文 $0.5')
check(CG.lookupAssets(99, 'modern').level === '富豪' && CG.lookupAssets(99, 'modern').cashText === '$1M', '现代 CR99 富豪 $1M')

/* ---------- 工具：roll / budget / assets / build ---------- */
console.log('\n[7] coc_chargen 工具 roll / budget / assets')
pushDice(6, 3, 3, 3) // STR 45
pushDice(6, 4, 5, 6) // CON 75
pushDice(6, 2, 3) // SIZ 55
pushDice(6, 6, 6, 6) // DEX 90
pushDice(6, 2, 2, 2) // APP 30
pushDice(6, 1, 4) // INT 55
pushDice(6, 5, 5, 5) // POW 75
pushDice(6, 4, 5) // EDU 75
pushDice(6, 3, 3, 3) // 幸运 45
pushDie(100, 80); pushDie(10, 5) // EDU 80
const rollOut = await call('coc_chargen', { action: 'roll', age: 25 })
check(rollOut.text.includes('【调查员属性】') && rollOut.data.attributes.EDU === 80, '工具 roll 输出属性与 education 增强')
check(rollOut.data.derived.hp.max === 13 && rollOut.data.luck === 45, '工具 roll data 正确')
const budgetOut = await call('coc_chargen', { action: 'budget', occupation: '记者', attributes: fin })
check(budgetOut.data.formula === '教育x4' && budgetOut.data.options[0].total === 320 && budgetOut.data.interestPoints === 110, '工具 budget data 正确')
const assetsOut = await call('coc_chargen', { action: 'assets', creditRating: 20, era: 'modern' })
check(assetsOut.data.level === '标准' && assetsOut.data.cash === 800, '工具 assets data 正确')

console.log('\n[8] coc_chargen 工具 build（练卡、覆盖保护、各类校验）')
const buildArgs = {
  action: 'build',
  name: '建卡测试员', occupation: '记者', age: 30, era: '1920s',
  attributes: fin, luck: 45, creditRating: 20,
  occupational: { 图书馆使用: 70, 心理学: 80, 侦查: 50, 历史: 60, '艺术与手艺（摄影）': 20, 话术: 20 },
  interest: { 闪避: 30, 聆听: 60, 急救: 20 },
  background: { 形象描述: '戴着旧礼帽的记者', 思想: '真相必须被记录', 重要之人: '导师老周', 关键连接: '老周' },
  gender: '男',
}
const buildOut = await call('coc_chargen', buildArgs)
const sh = buildOut.data
check(sh.skills['图书馆使用'] === 90 && sh.skills['心理学'] === 90 && sh.skills['侦查'] === 75, '技能 = 基础 + 本职 + 兴趣（图书馆使用 90 等）')
check(sh.skills['闪避'] === 75 && sh.skills['聆听'] === 80 && sh.skills['急救'] === 50, '兴趣技能：闪避 75 / 聆听 80 / 急救 50')
check(sh.skills['信用评级'] === 20 && sh.skills['艺术与手艺（摄影）'] === 25 && sh.skills['话术'] === 25, '信用评级 20 / 摄影 25 / 话术 25')
check(sh.derived.hp.max === 13 && sh.derived.mp.max === 15 && sh.derived.san.current === 75 && sh.derived.mov === 8, '衍生值正确（HP13/MP15/SAN75/MOV8）')
check(sh.budget.occupationalSpent === 320 && sh.budget.interestSpent === 110, '点数正好用完：本职 320 / 兴趣 110')
check(sh.assets && sh.assets.cash === 40 && sh.assets.level === '标准', '资产表写入：标准 $40')
check(!sh.warnings || !sh.warnings.some((w) => w.includes('未用完')), '无未用完点数 warning')
const loaded = C.loadSheet('建卡测试员')
check(!!loaded && loaded.sheet?.name === '建卡测试员' && loaded.sheet.background.includes('关键连接：老周'), '角色卡已保存且成为当前卡（背景/关键连接写入）')
check(loaded.sheet.items?.length === 0 && Array.isArray(loaded.sheet.weapons), '默认 items/weapons 为空数组')
await expectThrow(() => call('coc_chargen', buildArgs), '已存在同名角色', '同名覆盖保护')
const buildAgain = await call('coc_chargen', { ...buildArgs, overwrite: true })
check(buildAgain.data.name === '建卡测试员', 'overwrite:true 允许覆盖')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '超支测试', creditRating: 35 }), '超过职业', '信用评级超上限报错')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '低信用测试', creditRating: 5 }), '低于职业下限', '信用评级低于下限报错')
const relaxed = await call('coc_chargen', { ...buildArgs, name: '低信用测试', creditRating: 5, relaxCreditRange: true, occupational: { 图书馆使用: 70 }, interest: {} })
check(relaxed.data.skills['信用评级'] === 5 && relaxed.data.warnings.some((w) => w.includes('relaxCreditRange')), 'relaxCreditRange 放行并给 warning')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '超支2', occupational: { 图书馆使用: 400 } }), '本职技能点超支', '本职技能点超支报错')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '超支3', interest: { 闪避: 120 } }), '兴趣技能点超支', '兴趣技能点超支报错')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '神话测试', interest: { 克苏鲁神话: 5 } }), '克苏鲁神话不能分配', '禁止分配克苏鲁神话')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '兴趣信用', interest: { 信用评级: 10 } }), '信用评级只能用本职技能点', '兴趣点不得分配信用评级')
const custom = await call('coc_chargen', {
  action: 'build', name: '自建职业测试', customOccupation: true, occupationalPoints: 200, creditMin: 0, creditMax: 50, occupationSkills: '任意两项',
  attributes: fin, luck: 45, creditRating: 10, occupational: { 侦查: 60 }, interest: { 聆听: 40 },
})
check(custom.data.skills['侦查'] === 85 && custom.data.warnings.some((w) => w.includes('未用完')), '自建职业：技能计算 + 未用完点数提示')
const customBudget = await call('coc_chargen', { action: 'build', name: '自建职业2', customOccupation: true, occupationalPoints: 100, attributes: fin, luck: 45, occupational: { 侦查: 100 }, interest: {} })
check(customBudget.data.skills['侦查'] === 125, '自建职业无信用评级提示 + 技能可超 99（warning）')
queue = []

/* ---------- 内置卡 / 技能组校验 ---------- */
console.log('\n[9] 专攻组与未解析技能')
await expectThrow(() => call('coc_chargen', { ...buildArgs, name: '专攻测试', occupational: { 格斗: 10, 图书馆使用: 70, 心理学: 80, 侦查: 50, 历史: 60, '艺术与手艺（摄影）': 20 }, interest: { 闪避: 30, 聆听: 60, 急救: 20 } }), '专攻组', '分配“格斗”报专攻组错误')
const withUnknown = await call('coc_chargen', { ...buildArgs, name: '未知技能测试', occupational: { 图书馆使用: 70, 心理学: 80, 侦查: 50, 历史: 60, '艺术与手艺（摄影）': 20, 话术: 20 }, interest: { 闪避: 30, 聆听: 50, 急救: 20, 神秘学: 10 }, overwrite: true })
check(withUnknown.data.skills['神秘学'] === 15, '神秘学：基础 5 + 兴趣 10 = 15')

/* ---------- 收尾 ---------- */
try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch {}
console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
