// batch3-combat-test.mjs — 审计第三批战斗修复离线测试（#9 全自动 / #15a 先攻检定一次性效果 / #15b NPC 死亡移出先攻 / #15c 状态校验 / #15d 急救 1 小时时限 / #11 战斗成长标记）。
// 用法：node scripts/batch3-combat-test.mjs（不启动 DSH；假 ctx + 可控随机数；可用 DSH_HOME 指定临时数据目录）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = process.env.DSH_HOME || path.join(os.tmpdir(), `coc7e-b3-combat-${Date.now()}`)
fs.mkdirSync(tmpHome, { recursive: true })
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const CB = await import('../lib/combat.js')

let failures = 0
let passes = 0
function check(cond, msg) {
  if (cond) { passes++; console.log('  ok -', msg) }
  else { failures++; console.error('  FAIL -', msg) }
}

let queue = []
Math.random = () => {
  if (!queue.length) throw new Error('随机数队列为空：测试缺少预设骰值')
  return queue.shift()
}
const rndDie = (n, v) => (v - 1 + 0.5) / n
const pushDie = (n, v) => queue.push(rndDie(n, v))
function pushD100(roll) {
  const units = roll % 10
  const tens = Math.floor(roll / 10) % 10
  pushDie(10, units === 0 ? 10 : units)
  pushDie(10, tens === 0 ? 10 : tens)
}
// 有符号净修正：net>0 奖励骰（取低值）、net<0 惩罚骰（取高值），Math.random 消耗顺序=个位、基础十位、|net| 个额外十位。
function pushD100Net(roll, net = 0) {
  const units = roll % 10
  const tens = Math.floor(roll / 10) % 10
  pushDie(10, units === 0 ? 10 : units)
  pushDie(10, tens === 0 ? 10 : tens)
  for (let i = 0; i < Math.abs(net); i++) pushDie(10, tens === 0 ? 10 : tens)
}
function drain() {
  const n = queue.length
  queue = []
  return n
}

const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, {})
}
async function expectThrow(fn, needle, msg) {
  try {
    await fn()
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const m = String(e?.message ?? e)
    check(!needle || m.includes(needle), `${msg} → 「${m}」`)
  }
}

// 唯一命名，避免同一 DSH_HOME 复用旧数据。
const tag = Date.now().toString(36)
let uid = 0
const uniq = (p) => `${p}-${tag}-${++uid}`

const BASE_SKILLS = { '射击(步枪)': 80, '格斗(斗殴)': 60, '闪避': 40, '急救': 50, '医学': 40, '侦查': 55, '克苏鲁神话': 5, '信用评级': 40 }
const BASE_DERIVED = { hp: { current: 12, max: 12 }, san: { current: 60, max: 99 }, luck: { current: 50, max: 50 }, build: 0, db: '0', mov: 8 }
const BASE_WEAPONS = [{ name: '测试步枪', skill: '射击(步枪)', damage: '1D10', range: '100码', malfunction: '98', penetration: '贯穿' }]

function makePc(over = {}) {
  const name = uniq('PC')
  const sheet = {
    name, occupation: '记者', age: 30, gender: '男',
    attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 60, EDU: 70, LUCK: 50 },
    derived: { ...BASE_DERIVED, hp: { ...BASE_DERIVED.hp } },
    skills: { ...BASE_SKILLS },
    weapons: BASE_WEAPONS.map((w) => ({ ...w })),
    items: [], background: {},
    ...over,
  }
  C.persistSheet(sheet)
  return { name, sheet }
}
const readSheet = (name) => C.loadSheet(name).sheet

function npcDesc(name, over = {}) {
  return { name, npc: true, hp: 200, dex: 40, con: 50, str: 20, siz: 20, skills: { '闪避': 10, '格斗(斗殴)': 20 }, armor: 2, ...over }
}

async function startCombat(campaign, combatants, extra = {}) {
  return call('coc_combat', { action: 'start', campaign, combatants, ...extra })
}
async function startCheck(campaign, combatants, rolls) {
  for (const roll of rolls) pushD100(roll)
  return startCombat(campaign, combatants, { initiative: 'check' })
}
function pkey(b, name) {
  return Object.keys(b.participants).find((k) => b.participants[k].name === name)
}

C.ensureDirs()
check(names.includes('coc_combat') && names.includes('coc_attack') && names.includes('coc_maneuver') && names.includes('coc_heal'), '战斗工具已注册')
console.log(`临时数据目录：${tmpHome}`)

/* ========================================================================== */
console.log('\n== A1. 全自动：有符号账本（build>=4/突袭/瞄准 与 掩体、齐射惩罚逐颗抵消）==')
{
  const pc = makePc()
  const c = uniq('af-ledger')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 300, build: 4, armor: 2, dex: 40 })])
  drain()
  // 骰子顺序：第 i 次齐射的 d100，紧接该次齐射各发伤害骰。
  for (const net of [2, 1, 0, -1, -2]) {
    pushD100Net(24, net)
    for (let k = 0; k < 4; k++) pushDie(10, 5)
  }
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 4, volleys: 5, aim: true, cover: true, surprise: true })
  check(r.data.hits === 20, `5 次齐射均困难成功 → 命中 20 发（实际 ${r.data.hits}）`)
  check(r.data.signedMod === 2, `有符号修正账本 signedMod=+2（实际 ${r.data.signedMod}）`)
  check(r.data.penetratingHits === 0 && r.data.penHits === 0, '困难成功不产生穿透命中')
  check(drain() === 0, '骰子队列恰好用完（drain 0）')
  check(r.text.includes('基础修正（奖励−惩罚）+2'), '账本汇总：基础修正（奖励−惩罚）+2')
  check(r.text.includes('目标体格 4 ≥ 4：奖励骰 +1') && r.text.includes('突袭：奖励骰 +1') && r.text.includes('瞄准：奖励骰 +1') && r.text.includes('目标有掩体：惩罚骰 +1'), '账本逐条列出奖励/惩罚（build4、突袭、瞄准、掩体）')
  check(r.text.includes('奖励骰 +2') && r.text.includes('奖励骰 +1') && r.text.includes('无修正') && r.text.includes('惩罚骰 1') && r.text.includes('惩罚骰 2'), '5 次齐射净修正依次为 +2/+1/0/-1/-2')
  check(!r.text.includes('转为难度'), '已有奖励骰与齐射惩罚逐颗抵消，不提前升级难度')
  check(r.text.includes('HP 252 → 240') && r.text.includes('【当前状态】靶子：HP 240/300'), '每发 5 点扣护甲 2 实伤 3，20 发共 60 → HP 300→240')
}

console.log('\n== A2. 全自动：被压制 +1 惩罚骰真正生效 ==')
{
  const pc = makePc()
  const c = uniq('af-supp')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 300, armor: 2, dex: 40, str: 50, siz: 50, build: 0 })])
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, set: { suppressed: true } })
  drain()
  pushD100Net(47, -1)
  pushDie(10, 6)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 3, volleys: 1 })
  check(r.data.signedMod === -1, `被压制使 signedMod=-1（实际 ${r.data.signedMod}）`)
  check(r.text.includes('攻击者被压制：惩罚骰 +1'), '账本列出「攻击者被压制：惩罚骰 +1」')
  check(r.text.includes('第 1 次齐射：d100=47（惩罚骰 1，常规）→ 成功'), '第 1 次齐射实际掷出惩罚骰 1 并成功')
  check(r.data.hits === 1, '常规成功（技能 80，roll 47）命中 3 发的一半 = 1 发')
  check(r.text.includes('HP 300 → 296'), '单发 1D10=6 扣护甲 2 实伤 4 → HP 300→296')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== A3. 全自动：第 3 个惩罚骰起转难度递增 + 常规半数/困难全中/极难全中且难度已达极难不贯穿 ==')
{
  const pc = makePc()
  const c = uniq('af-levels')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 200, armor: 2, dex: 40, str: 50, siz: 50, build: 0 })])
  drain()
  // 骰子顺序：第 i 次齐射的 d100，紧接该次齐射各发伤害骰。
  // i0-i2 常规成功：各 2 发；i3 困难成功：4 发；i4 极难成功：4 发；共 14 发
  const plan = [[50, 0, 2], [50, -1, 2], [50, -2, 2], [30, -2, 4], [12, -2, 4]]
  for (const [roll, net, dice] of plan) {
    pushD100Net(roll, net)
    for (let k = 0; k < dice; k++) pushDie(10, 5)
  }
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 4, volleys: 5 })
  check(r.data.hits === 14, `常规×3 各 2 发 + 困难 4 发 + 极难 4 发 = 14 发（实际 ${r.data.hits}）`)
  check(r.data.penetratingHits === 0, '第 5 次齐射有效难度为极难（level 2）→ 不造成贯穿')
  check(r.text.includes('第 1 次齐射：d100=50（无修正，常规）→ 成功'), '第 1 次齐射无惩罚、常规成功')
  check(r.text.includes('第 2 次齐射：d100=50（惩罚骰 1，常规）→ 成功') && r.text.includes('第 3 次齐射：d100=50（惩罚骰 2，常规）→ 成功'), '第 2/3 次齐射各加 1 惩罚骰（1、2 个）')
  check(r.text.includes('第 4 次齐射：d100=30（惩罚骰 2，困难）→ 困难成功；齐射超出 2 个惩罚骰的部分转为难度 +1 级'), '第 4 次齐射：超出 2 个惩罚骰的部分转难度 +1（常规→困难）')
  check(r.text.includes('第 5 次齐射：d100=12（惩罚骰 2，极难）→ 极难成功；齐射超出 2 个惩罚骰的部分转为难度 +2 级'), '第 5 次齐射：超出部分累计难度 +2（极难）')
  check(r.text.includes('命中 2 发（常规成功：命中半数 2 发）'), '常规成功命中半数 2 发')
  check(r.text.includes('命中 4 发（困难成功：命中全部 4 发）'), '困难成功命中全部 4 发')
  check(r.text.includes('命中 4 发（极难成功：命中全部 4 发；本次难度已达极难或更高，不造成贯穿）'), '极难成功命中全部 4 发，但难度已达极难不穿透')
  check(r.text.includes('【当前状态】靶子：HP 158/200'), '14 发每发 5 扣护甲 2 实伤 3 共 42 → HP 200→158')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== A4. 全自动：极难成功（level 0）→ 全部命中、前半穿透并逐发无视护甲 ==')
{
  const pc = makePc()
  const c = uniq('af-pen')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 200, armor: 3, dex: 40, str: 50, siz: 50, build: 0 })])
  drain()
  pushD100Net(12, 0)
  for (const v of [4, 7, 5, 6]) pushDie(10, v)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 4, volleys: 1 })
  check(r.data.hits === 4, `极难成功命中全部 4 发（实际 ${r.data.hits}）`)
  check(r.data.penetratingHits === 2 && r.data.penHits === 2, '前半 floor(4/2)=2 发为穿透命中')
  check(r.text.includes('极难成功：命中全部 4 发，其中前 2 发穿透（伤害取满并无视护甲）'), '文本标明 2 发穿透')
  check(r.text.includes('单发伤害 [14, 17, 5, 6] 合计 42，护甲 3 吸收后实伤 36'), '穿透发 10+额外 4/7=14/17 不扣甲；普通发 5/6 各扣甲 3 → 实伤 36')
  check(r.text.includes('HP 200 → 164'), '目标 HP 200→164')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== A4b. 全自动：大成功（level 0）同样触发穿透 ==')
{
  const pc = makePc()
  const c = uniq('af-crit')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 200, armor: 3, dex: 40, str: 50, siz: 50, build: 0 })])
  drain()
  pushD100Net(1, 0)
  for (const v of [2, 5, 6]) pushDie(10, v)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 3, volleys: 1 })
  check(r.data.hits === 3 && r.data.penetratingHits === 1, '大成功命中全部 3 发，其中前 1 发穿透')
  check(r.text.includes('d100=1（无修正，常规）→ 大成功'), '检定结果为大成功')
  check(r.text.includes('极难成功：命中全部 3 发，其中前 1 发穿透（伤害取满并无视护甲）'), '文本标明穿透命中')
  check(r.text.includes('单发伤害 [12, 5, 6] 合计 23，护甲 3 吸收后实伤 17'), '穿透 12 不扣甲 + 普通 (5-3)+(6-3)=5 → 实伤 17')
  check(r.text.includes('HP 200 → 183'), '目标 HP 200→183')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== A5. 全自动：困难成功命中全部子弹（旧实现只算半数）==')
{
  const pc = makePc()
  const c = uniq('af-hard')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 200, armor: 2, dex: 40, str: 50, siz: 50, build: 0 })])
  drain()
  pushD100Net(30, 0)
  for (let k = 0; k < 5; k++) pushDie(10, 4)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 5, volleys: 1 })
  check(r.data.hits === 5, `困难成功应命中全部 5 发（实际 ${r.data.hits}）`)
  check(r.text.includes('→ 困难成功；命中 5 发（困难成功：命中全部 5 发）'), '文本：困难成功命中全部 5 发')
  check(r.text.includes('HP 200 → 190'), '5 发 × (4-2)=10 实伤 → HP 200→190')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== A6. 全自动：检定难度本身为极难时大成功也不穿透 ==')
{
  const pc = makePc()
  const c = uniq('af-extreme')
  const target = '靶子'
  await startCombat(c, [pc.name, npcDesc(target, { hp: 200, armor: 2, dex: 40, str: 50, siz: 50, build: 0 })])
  drain()
  pushD100Net(1, 0)
  for (let k = 0; k < 4; k++) pushDie(10, 5)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target, weapon: '测试步枪', distance: 10, auto: true, volley: 4, volleys: 1, difficulty: 'extreme' })
  check(r.data.penetratingHits === 0, '难度为极难（level 2）时即使大成功也不穿透')
  check(r.data.hits === 4, '难度为极难时大成功仍命中全部 4 发')
  check(r.text.includes('→ 大成功；命中 4 发（极难成功：命中全部 4 发；本次难度已达极难或更高，不造成贯穿）'), '文本注明本次难度已达极难不造成贯穿')
  check(r.text.includes('HP 200 → 188'), '4 发 × (5-2)=12 实伤 → HP 200→188')
  check(drain() === 0, '骰子队列恰好用完')
}

/* ========================================================================== */
console.log('\n== B1. 先攻检定大成功：首次攻击 +1 奖励骰一次性生效 ==')
{
  const pc = makePc()
  const c = uniq('init-bonus')
  const foe = '陪练'
  await startCheck(c, [pc.name, npcDesc(foe, { hp: 50, dex: 50, armor: 0, con: 50, str: 50, siz: 50, build: 0 })], [1, 50])
  check(drain() === 0, '先攻检定骰恰好用完')
  const b0 = CB.loadBattle(c)
  const pk = pkey(b0, pc.name)
  check(b0.initiativeMode === 'check' && b0.order.length === 2 && b0.order[0] === pk, 'initiativeMode=check，PC 大成功排在首位')
  check(b0.participants[pk].initiative.effect === 'bonus-first-attack', 'PC 挂起 bonus-first-attack')
  const st0 = await call('coc_combat', { action: 'status', campaign: c })
  check(st0.text.includes('（首攻一次性效果待生效）'), 'status 标注效果待生效')
  pushDie(10, 4)
  const a1 = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(a1.data.hit === true, '首次攻击命中')
  check(a1.text.includes('先攻检定大成功：首次攻击 +1 奖励骰（一次性效果已消耗）'), '文本说明先攻大成功一次性生效')
  check(a1.text.includes('攻击检定：d100 = 30，奖励骰 +1 vs '), '首次攻击获得奖励骰 +1')
  check(a1.text.includes('→ 困难成功'), '技能 80 roll 30 → 困难成功')
  check(a1.text.includes('HP 50 → 46'), '伤害 1D10=4 → HP 50→46')
  check(a1.data.growth.length === 0 && a1.data.growthInfo.blocked === 'used-bonus-die', '使用净奖励骰的成功不记成长标记')
  check(!(readSheet(pc.name).growthMarks ?? []).includes('射击(步枪)'), '角色卡未写入成长标记')
  const b1 = CB.loadBattle(c)
  check(b1.participants[pk].initiative.effect === '' && b1.participants[pk].initiative.effectApplied === 'bonus-first-attack', '效果已消耗并记录 effectApplied')
  const st1 = await call('coc_combat', { action: 'status', campaign: c })
  check(st1.text.includes('（先攻一次性效果已结算）'), 'status 标注效果已结算')
  check(drain() === 0, '首次攻击后骰子队列恰好用完')
  pushDie(10, 4)
  const a2 = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(a2.data.hit === true && a2.text.includes('HP 46 → 42'), '第二次攻击正常命中 → HP 46→42')
  check(a2.text.includes('攻击检定：d100 = 30 vs ') && !a2.text.includes('奖励骰 +1 vs '), '第二次攻击不再有奖励骰')
  check(!a2.text.includes('先攻检定大成功'), '一次性效果不重复触发')
  check(drain() === 0, '第二次攻击后骰子队列恰好用完')
}

console.log('\n== B2. 先攻检定大失败：失去首次攻击机会（一次性消耗）==')
{
  const pc = makePc()
  const c = uniq('init-lose')
  const foe = '陪练'
  await startCheck(c, [pc.name, npcDesc(foe, { hp: 50, dex: 50, armor: 0, con: 50, str: 50, siz: 50, build: 0 })], [100, 50])
  drain()
  const b0 = CB.loadBattle(c)
  const pk = pkey(b0, pc.name)
  const fk = pkey(b0, foe)
  check(b0.order[0] === fk && b0.order[1] === pk, 'PC 大失败排在后位')
  check(b0.participants[pk].initiative.effect === 'lose-first-attack', 'PC 挂起 lose-first-attack')
  const r1 = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(r1.data.lostFirstAttack === true && r1.data.hit === false && r1.data.damage === null, '首次攻击被作废（lostFirstAttack=true, hit=false, damage=null）')
  check(r1.text.includes('在先攻检定中掷出大失败：失去第一次攻击机会') && r1.text.includes('本次攻击作废（未掷骰、未造成伤害）'), '返回文本明确说明失去首次攻击、未掷骰未造成伤害')
  check(drain() === 0, '作废时未掷骰（骰子队列为空）')
  const b1 = CB.loadBattle(c)
  check(b1.participants[fk].hp.current === 50, '目标 HP 未变（50）')
  check(b1.participants[pk].initiative.effect === '' && b1.participants[pk].initiative.effectApplied === 'lose-first-attack', '一次性效果已消耗并记录 effectApplied')
  const st = await call('coc_combat', { action: 'status', campaign: c })
  check(st.text.includes('（先攻一次性效果已结算）'), 'status 标注已结算')
  pushDie(10, 4)
  const r2 = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(r2.data.hit === true && r2.text.includes('HP 50 → 46'), '第二次攻击正常命中 → HP 50→46')
  check(drain() === 0, '骰子队列恰好用完')
}

console.log('\n== B3. 先攻一次性效果：首轮结束未使用则清除 ==')
{
  const pc = makePc()
  const c = uniq('init-expire')
  const foe = '陪练'
  await startCheck(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })], [1, 50])
  drain()
  let b = CB.loadBattle(c)
  const pk = pkey(b, pc.name)
  check(b.turn === 0 && b.order[0] === pk, 'PC 先攻大成功先行动')
  let r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === false && r.data.turn === 1, '第一次 next：轮到陪练，未结束轮')
  r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 2 && r.data.turn === 0, '第二次 next：结束首轮 → 第 2 轮 turn 0')
  check(r.text.includes('先攻检定效果到期：') && r.text.includes(pc.name) && r.text.includes('首次攻击 +1 奖励骰') && r.text.includes('未使用，已清除'), '轮末文本说明先攻效果到期清除')
  b = CB.loadBattle(c)
  check(b.participants[pk].initiative.effect === '' && b.participants[pk].initiative.effectExpired === true, '未使用的效果已清除并标记 effectExpired')
  const st = await call('coc_combat', { action: 'status', campaign: c })
  check(st.text.includes('（先攻一次性效果首轮未用，已过期）'), 'status 标注已过期')
  check(drain() === 0, '轮转不消耗随机骰')
  pushDie(10, 4)
  const a = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(a.text.includes('攻击检定：d100 = 30 vs ') && !a.text.includes('奖励骰 +1 vs '), '第 2 轮首次攻击不再获得先攻奖励骰')
  check(drain() === 0, '骰子队列恰好用完')
}

/* ========================================================================== */
console.log('\n== C1. 15b：死亡 NPC 移出先攻（当前之前的参战者），turn 指针不跳人 ==')
{
  const pc = makePc()
  const c = uniq('dead-before')
  await startCombat(c, [pc.name,
    npcDesc('甲', { hp: 10, dex: 60, con: 50, str: 50, siz: 50, build: 0, armor: 0 }),
    npcDesc('乙', { hp: 10, dex: 50, con: 50, str: 50, siz: 50, build: 0, armor: 0 }),
    npcDesc('丙', { hp: 10, dex: 40, con: 50, str: 50, siz: 50, build: 0, armor: 0 })])
  CB.setTurn(c, '乙')
  let b = CB.loadBattle(c)
  check(b.participants[b.order[b.turn]].name === '乙', '当前行动者是乙（index 2）')
  const keyA = pkey(b, '甲')
  CB.applyDamageToParticipant(b, keyA, { amount: 100 })
  b = CB.loadBattle(c)
  const names = b.order.map((k) => b.participants[k].name)
  check(names.length === 3 && !names.includes('甲') && names.join(',') === `${pc.name},乙,丙`, '甲死亡后已移出 order，存活者顺序保持')
  check(b.turn === 1 && b.participants[b.order[b.turn]].name === '乙', 'turn 由 2 回退到 1，当前行动者仍为乙')
  check(b.participants[keyA] && b.participants[keyA].conditions.dead === true, 'participants 保留死亡记录（dead=true）')
  let r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.turn === 2 && r.data.order.length === 3 && b.participants[r.data.order[2]].name === '丙' && r.data.endedRound === false, 'next → 丙（未跳过）')
  r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 2 && r.data.turn === 0 && r.data.order.length === 3, '再 next → 结束本轮进入第 2 轮，order 长度 3')
}

console.log('\n== C2. 15b：当前 NPC 死亡（非末位），下一位接手 ==')
{
  const pc = makePc()
  const c = uniq('dead-current')
  await startCombat(c, [pc.name,
    npcDesc('甲', { hp: 10, dex: 60, con: 50, str: 50, siz: 50, build: 0, armor: 0 }),
    npcDesc('乙', { hp: 10, dex: 50, con: 50, str: 50, siz: 50, build: 0, armor: 0 })])
  CB.setTurn(c, '甲')
  let b = CB.loadBattle(c)
  const keyA = pkey(b, '甲')
  CB.applyDamageToParticipant(b, keyA, { amount: 100 })
  b = CB.loadBattle(c)
  const names = b.order.map((k) => b.participants[k].name)
  check(names.length === 2 && names[0] === pc.name && names[1] === '乙', '甲被移出 order')
  check(b.turn === 1 && b.participants[b.order[b.turn]].name === '乙', 'turn 停在 1，由乙接手')
  const r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 2 && r.data.turn === 0, 'next → 轮末进入第 2 轮 turn 0')
}

console.log('\n== C3. 15b：末位当前 NPC 死亡 → 哨兵位，next 正确结束本轮 ==')
{
  const pc = makePc()
  const c = uniq('dead-last')
  await startCombat(c, [pc.name,
    npcDesc('甲', { hp: 10, dex: 60, con: 50, str: 50, siz: 50, build: 0, armor: 0 }),
    npcDesc('乙', { hp: 10, dex: 50, con: 50, str: 50, siz: 50, build: 0, armor: 0 })])
  CB.setTurn(c, '乙')
  let b = CB.loadBattle(c)
  const keyB = pkey(b, '乙')
  CB.applyDamageToParticipant(b, keyB, { amount: 100 })
  b = CB.loadBattle(c)
  const names = b.order.map((k) => b.participants[k].name)
  check(names.length === 2 && !names.includes('乙'), '乙被移出 order')
  check(b.turn === b.order.length, 'turn 置于 order.length 哨兵位')
  const st = await call('coc_combat', { action: 'status', campaign: c })
  check(st.text.includes('当前行动：—（本轮行动已到末位，请调用 coc_combat action=next 进入下一轮）'), 'status 提示本轮已到末位')
  const r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 2 && r.data.turn === 0 && r.data.order.length === 2, 'next → 结束本轮进入第 2 轮 turn 0')
}

console.log('\n== C4. 15b：死亡 NPC 在当前行动者之后 → turn 不变；condition 设 dead 同步移出（PC 保留）==')
{
  const pc = makePc()
  const c = uniq('dead-after')
  await startCombat(c, [pc.name,
    npcDesc('甲', { hp: 10, dex: 60, con: 50, str: 50, siz: 50, build: 0, armor: 0 }),
    npcDesc('乙', { hp: 10, dex: 50, con: 50, str: 50, siz: 50, build: 0, armor: 0 })])
  let b = CB.loadBattle(c)
  check(b.turn === 0 && b.participants[b.order[0]].name === pc.name, 'PC 首位')
  const keyB = pkey(b, '乙')
  CB.applyDamageToParticipant(b, keyB, { amount: 100 })
  b = CB.loadBattle(c)
  check(b.order.length === 2 && b.turn === 0, '乙移出且 turn 保持 0')
  await call('coc_combat', { action: 'condition', campaign: c, name: '甲', set: { dead: true } })
  b = CB.loadBattle(c)
  check(b.order.length === 1 && b.participants[b.order[0]].name === pc.name, 'condition 设 dead：NPC 甲也被移出 order，仅剩 PC')
  check(b.turn === 0 && b.round === 1, 'turn/round 保持正确')
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, set: { dead: true } })
  b = CB.loadBattle(c)
  check(b.order.length === 1 && b.participants[b.order[0]].name === pc.name, 'PC 即使 dead 也保留在先攻 order')
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, clear: ['dead'] })
}

console.log('\n== C5. 15b：轮末濒死检定死亡 → 自动移出 NPC 并继续轮转 ==')
{
  const pc = makePc()
  const c = uniq('dead-dying')
  await startCombat(c, [pc.name, npcDesc('丁', { hp: 10, dex: 40, con: 30, str: 50, siz: 50, build: 0, armor: 0 })])
  let b = CB.loadBattle(c)
  const dk = pkey(b, '丁')
  pushD100(95) // 丁 CON 30 → 失败
  CB.applyDamageToParticipant(b, dk, { amount: 10 })
  check(drain() === 0, '重伤+HP0 濒死 CON 检定消耗恰好骰子')
  b = CB.loadBattle(c)
  check(b.order.length === 2 && b.participants[dk].conditions.dying === true && b.participants[dk].conditions.unconscious === true, '丁进入濒死（未稳定、昏迷）')
  let r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.turn === 1 && r.data.endedRound === false, 'next → 轮到丁')
  pushD100(95) // 轮末濒死检定失败
  r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 2 && r.data.turn === 0, '轮末后进入第 2 轮 turn 0')
  b = CB.loadBattle(c)
  check(b.order.length === 1 && b.participants[b.order[0]].name === pc.name, '丁死亡后移出 order，仅剩 PC')
  check(r.text.includes('轮末濒死检定：丁') && r.text.includes('死亡。'), '文本记录丁轮末死亡')
  check(b.participants[dk] && b.participants[dk].conditions.dead === true, '丁记录保留 dead=true')
  check(drain() === 0, '骰子恰好用完')
  r = await call('coc_combat', { action: 'next', campaign: c })
  check(r.data.endedRound === true && r.data.round === 3 && r.data.turn === 0, '仅剩 PC 时 next 仍能正常结束本轮')
}

/* ========================================================================== */
console.log('\n== D. 15c：dead/unconscious/stunned 不能发动攻击/全自动/战技 ==')
{
  const pc = makePc()
  const c = uniq('status')
  const foe = '木桩'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  const tryAll = async (label) => {
    await expectThrow(() => call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 }), label.attack, `${label.name}：普通攻击被拒绝`)
    await expectThrow(() => call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, auto: true, volley: 3, volleys: 1 }), label.auto, `${label.name}：全自动被拒绝`)
    await expectThrow(() => call('coc_maneuver', { campaign: c, attacker: pc.name, target: foe, maneuver: '推倒', attackRoll: 30 }), label.maneuver, `${label.name}：战技被拒绝`)
  }
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, set: { dead: true } })
  await tryAll({ name: 'dead', attack: '已死亡', auto: '已死亡', maneuver: '已死亡' })
  check(drain() === 0, 'dead：三次拒绝均未掷骰')
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, clear: ['dead'] })

  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, set: { unconscious: true } })
  await tryAll({ name: 'unconscious', attack: '处于昏迷', auto: '处于昏迷', maneuver: '处于昏迷' })
  check(drain() === 0, 'unconscious：三次拒绝均未掷骰')
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, clear: ['unconscious'] })

  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, set: { stunned: true } })
  await tryAll({ name: 'stunned', attack: '处于眩晕', auto: '处于眩晕', maneuver: '处于眩晕' })
  check(drain() === 0, 'stunned：三次拒绝均未掷骰')
  try { await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 }) } catch (e) { check(String(e.message).includes('可选规则'), '眩晕错误文案说明属可选规则口径') }
  await call('coc_combat', { action: 'condition', campaign: c, name: pc.name, clear: ['stunned'] })

  pushDie(10, 5)
  let r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(r.data.hit === true && r.text.includes('HP 20 → 15'), '解除眩晕后可正常攻击（1D10=5，HP 20→15）')
  check(drain() === 0, '骰子恰好用完')

  await call('coc_combat', { action: 'condition', campaign: c, name: foe, set: { stunned: true } })
  pushDie(3, 2)
  r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '', mode: 'melee', attackRoll: 30 })
  check(r.data.hit === true && r.text.includes('目标无法应对'), '目标眩晕时无法应对，PC 可正常攻击')
  check(r.text.includes('HP 15 → 13'), '徒手 1D3=2 伤害 → HP 15→13')
  check(drain() === 0, '骰子恰好用完')
  await call('coc_combat', { action: 'condition', campaign: c, name: foe, clear: ['stunned'] })
}

/* ========================================================================== */
console.log('\n== E1. 15d：受伤记录 injuredAt；60 分钟内急救允许；新伤重置 firstAidUsed ==')
{
  const pc = makePc()
  const c = uniq('aid-time')
  await call('coc_time', { action: 'set', campaign: c, at: '2026-01-01 10:00:00' })
  await startCombat(c, [pc.name, npcDesc('陪练', { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  let r = await call('coc_combat', { action: 'damage', campaign: c, name: pc.name, damage: '4' })
  check(r.data.result.after === 8, 'PC HP 12→8')
  let sh = readSheet(pc.name)
  check(sh.injuredAt === '2026-01-01T10:00:00', `HP 下降时写入角色卡 injuredAt（实际 ${sh.injuredAt}）`)
  r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 9 && r.text.includes('急救成功'), '受伤后立即急救成功：HP 8→9')
  check(r.data.injuryElapsedMinutes === 0 && r.text.includes('在急救 1 小时时限内'), '返回 elapsed=0 且文本说明在 1 小时时限内')
  await expectThrow(() => call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 }), '已接受过急救', '同一伤情再次急救被拒绝（firstAidUsed）')

  r = await call('coc_combat', { action: 'damage', campaign: c, name: pc.name, damage: '2' })
  check(r.data.result.before === 9 && r.data.result.after === 7, '再次受伤 HP 9→7')
  sh = readSheet(pc.name)
  check(!sh.conditions?.firstAidUsed, '新伤重置 firstAidUsed（已清除）')
  check(sh.injuredAt === '2026-01-01T10:00:00', 'injuredAt 随新伤记录为本次游戏时间')
  r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 8 && r.text.includes('急救成功'), '新伤后可以再次急救：HP 7→8')
  check(drain() === 0, '全程使用 roll 覆盖 / 覆盖检定，未消耗随机骰')
}

console.log('\n== E2. 15d：恰 60 分钟允许；超时 61 分钟拒绝；KP force 覆盖 ==')
{
  let pc = makePc()
  let c = uniq('aid-60')
  await call('coc_time', { action: 'set', campaign: c, at: '2026-01-01 10:00:00' })
  await startCombat(c, [pc.name, npcDesc('陪练', { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  await call('coc_combat', { action: 'damage', campaign: c, name: pc.name, damage: '4' })
  await call('coc_time', { action: 'advance', campaign: c, minutes: 60 })
  let r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 9 && r.data.injuryElapsedMinutes === 60, '伤后恰 60 分钟：急救允许（elapsed=60）')
  check(r.text.includes('约 60 分钟') && r.text.includes('≤60 分钟'), '文本提示约 60 分钟且在时限内')

  pc = makePc()
  c = uniq('aid-61')
  await call('coc_time', { action: 'set', campaign: c, at: '2026-01-01 10:00:00' })
  await startCombat(c, [pc.name, npcDesc('陪练', { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  await call('coc_combat', { action: 'damage', campaign: c, name: pc.name, damage: '4' })
  await call('coc_time', { action: 'advance', campaign: c, minutes: 61 })
  await expectThrow(() => call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 }), '超过急救 1 小时（60 分钟）时限', '伤后 61 分钟：急救被拒绝且中文报错清晰')
  try { await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 }) } catch (e) { check(String(e.message).includes('force=true') && String(e.message).includes('61 分钟'), '超时错误提示 force=true 覆盖并含已过去分钟数') }
  check(!readSheet(pc.name).conditions?.firstAidUsed, '拒绝时未消耗急救机会（角色卡 firstAidUsed 未置位）')
  check(drain() === 0, '拒绝不消耗骰子')
  r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30, force: true })
  check(r.data.hpAfter === 9 && r.data.force === true, 'KP force=true 覆盖时限：急救成功 HP 8→9')
  check(r.text.includes('KP 明确覆盖（force=true）：跳过急救 1 小时时限校验'), '文本说明 KP 强制覆盖')
  check(r.data.injuryElapsedMinutes === null, 'force 时不做时限计算（elapsed=null）')
}

console.log('\n== E3. 15d：无 injuredAt 回退允许并提示；无游戏时钟回退允许并提示 ==')
{
  const lowHp = { hp: { current: 5, max: 10 }, san: { current: 60, max: 99 }, luck: { current: 50, max: 50 }, build: 0, db: '0', mov: 8 }
  let pc = makePc({ derived: lowHp })
  let c = uniq('aid-missing')
  await call('coc_time', { action: 'set', campaign: c, at: '2026-01-01 10:00:00' })
  let r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 6 && r.text.includes('未记录受伤时间（injuredAt）'), '有钟无 injuredAt：回退允许并提示')
  check(r.data.injuryElapsedMinutes === null, '未记录 injuredAt 时 elapsed=null')

  pc = makePc({ derived: { hp: { current: 5, max: 10 }, san: { current: 60, max: 99 }, luck: { current: 50, max: 50 }, build: 0, db: '0', mov: 8 } })
  c = uniq('aid-noclock')
  r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 6 && r.text.includes('未设置战役游戏时钟（coc_time）'), '无时钟：回退允许并提示未设置游戏时钟')
  check(r.data.injuryElapsedMinutes === null, '无时钟 elapsed=null')
  check(drain() === 0, '未消耗骰子')
}

console.log('\n== E4. 15d：保留濒死稳定（急救成功 → 1 点临时 HP 稳定）==')
{
  const pc = makePc()
  const c = uniq('aid-dying')
  await call('coc_time', { action: 'set', campaign: c, at: '2026-01-01 10:00:00' })
  await startCombat(c, [pc.name, npcDesc('陪练', { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  pushD100(99) // 重伤 CON 50 → 大失败
  const r0 = await call('coc_combat', { action: 'damage', campaign: c, name: pc.name, damage: '12' })
  check(r0.data.result.after === 0 && r0.data.result.conditions?.dying === true && r0.data.result.conditions?.unconscious === true, '12 伤害（最大 HP 12）→ HP 0、重伤、濒死、昏迷')
  check(drain() === 0, 'CON 判定骰子恰好用完')
  const r = await call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 })
  check(r.data.hpAfter === 1 && r.data.conditions?.stabilized === true && r.data.conditions?.dying === true, '急救成功：以 1 点临时 HP 稳定，仍濒死')
  check(r.text.includes('1 点临时生命值稳定下来'), '文本说明濒死稳定')
  await expectThrow(() => call('coc_heal', { campaign: c, name: pc.name, action: 'firstAid', roll: 30 }), '已接受过急救', '濒死急救后再次急救被拒绝')
}

/* ========================================================================== */
console.log('\n== F. #11：战斗技能成功 → 角色卡成长标记 ==')
{
  let pc = makePc()
  let c = uniq('growth-ok')
  let foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  pushDie(10, 4)
  let r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(Array.isArray(r.data.growth) && r.data.growth.includes('射击(步枪)'), 'data.growth 含 射击(步枪)')
  check(r.data.growthInfo?.added === true && r.data.growthInfo?.blocked === '', 'growthInfo.added=true')
  check(r.text.endsWith('成长标记：射击(步枪)'), '返回文本末尾提示「成长标记：射击(步枪)」')
  let sh = readSheet(pc.name)
  check(Array.isArray(sh.growthMarks) && sh.growthMarks.length === 1 && sh.growthMarks[0] === '射击(步枪)', '角色卡 growthMarks 持久化且仅一个标记')
  check(sh.derived.hp.current === 12, '成长标记写入不破坏角色卡 HP 数据')
  check(drain() === 0, '骰子恰好用完')
  pushDie(10, 4)
  r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 30 })
  check(r.data.growth.length === 0 && r.data.growthInfo?.blocked === 'already' && r.data.growthInfo?.added === false, '重复成功：不重复添加（blocked=already）')
  sh = readSheet(pc.name)
  check(sh.growthMarks.length === 1, 'growthMarks 仍只有一个')
  check(!r.text.includes('成长标记：射击(步枪)'), '重复时不追加成长标记提示')
  check(drain() === 0, '骰子恰好用完')
}

console.log('\n== F2. #11：使用净奖励骰成功不标；奖惩抵消的净 0 成功可标 ==')
{
  const pc = makePc()
  const c = uniq('growth-bonus')
  const foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  pushD100Net(30, 1)
  pushDie(10, 4)
  let r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, aim: true })
  check(r.data.hit === true && r.data.growth.length === 0 && r.data.growthInfo?.blocked === 'used-bonus-die', '使用净奖励骰（瞄准）成功 → 不记成长（used-bonus-die）')
  let sh = readSheet(pc.name)
  check(!(sh.growthMarks ?? []).includes('射击(步枪)'), '净奖励骰成功不写角色卡 growthMarks')
  check(!r.text.includes('成长标记：'), '净奖励骰成功文本不提示成长标记')
  check(drain() === 0, '骰子恰好用完')
  pushDie(10, 4)
  r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, bonus: 1, penalty: 1, attackRoll: 30 })
  check(r.data.hit === true && r.data.growth.includes('射击(步枪)') && r.data.growthInfo?.added === true, '奖惩抵消后 net=0 成功 → 记成长标记')
  check(r.text.includes('成长标记：射击(步枪)'), '文本提示成长标记')
  check(drain() === 0, '骰子恰好用完')
}

console.log('\n== F3. #11：NO_GROWTH_SKILLS（信用评级）不标 ==')
{
  const pc = makePc()
  const c = uniq('growth-nogrowth')
  const foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  pushDie(10, 4)
  const r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, skill: '信用评级', skillValue: 90, attackRoll: 30 })
  check(r.data.hit === true, '信用评级检定成功并命中')
  check(r.data.growth.length === 0 && r.data.growthInfo?.blocked === 'no-growth-skill' && r.data.growthInfo?.marked === '信用评级', 'NO_GROWTH_SKILLS（信用评级）不记成长（no-growth-skill）')
  const sh = readSheet(pc.name)
  check(!(sh.growthMarks ?? []).includes('信用评级'), '信用评级未写入 growthMarks')
  check(!r.text.includes('成长标记：信用评级'), '文本不提示信用评级成长标记')
  check(drain() === 0, '骰子恰好用完')
}

console.log('\n== F4. #11：战技成功也记成长标记并持久化（含目标倒地状态）==')
{
  const pc = makePc()
  const c = uniq('growth-maneuver')
  const foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 20, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  const r = await call('coc_maneuver', { campaign: c, attacker: pc.name, target: foe, maneuver: '推倒', attackRoll: 30, defense: 'none' })
  check(r.data.success === true, '战技推倒成功')
  check(Array.isArray(r.data.growth) && r.data.growth.includes('格斗(斗殴)'), '战技成功 data.growth 含 格斗(斗殴)')
  check(r.text.endsWith('成长标记：格斗(斗殴)'), '战技文本末尾提示 成长标记：格斗(斗殴)')
  const sh = readSheet(pc.name)
  const b = CB.loadBattle(c)
  const fk = pkey(b, foe)
  check(sh.growthMarks?.includes('格斗(斗殴)') && b.participants[fk].conditions.prone === true, '角色卡成长标记与目标倒地状态都持久化')
  check(drain() === 0, '不消耗骰子')
}

console.log('\n== F5. #11：检定失败不标；NPC 参战者不标 ==')
{
  let pc = makePc()
  let c = uniq('growth-fail')
  let foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0 })])
  drain()
  let r = await call('coc_attack', { campaign: c, attacker: pc.name, target: foe, weapon: '测试步枪', distance: 10, attackRoll: 85 })
  check(r.data.hit === false, 'roll 85（技能 80）未命中/检定失败')
  check(r.data.growth.length === 0 && r.data.growthInfo?.blocked === 'check-failed', '技能检定失败不记成长')
  let sh = readSheet(pc.name)
  check(!(sh.growthMarks ?? []).length, '角色卡无成长标记')
  check(drain() === 0, '不消耗骰子')

  pc = makePc()
  c = uniq('growth-npc')
  foe = '靶子'
  await startCombat(c, [pc.name, npcDesc(foe, { hp: 50, dex: 40, armor: 0, con: 50, str: 50, siz: 50, build: 0, skills: { '格斗(斗殴)': 50 } })])
  drain()
  pushDie(6, 4)
  r = await call('coc_attack', { campaign: c, attacker: foe, target: pc.name, weapon: '', mode: 'melee', defense: 'none', attackRoll: 30, weaponDamage: '1D6' })
  check(r.data.hit === true, 'NPC 攻击命中')
  check(r.data.growth.length === 0 && r.data.growthInfo?.blocked === 'npc', 'NPC 参战者不记成长标记（blocked=npc）')
  check(!r.text.includes('成长标记：'), 'NPC 攻击文本不提示成长标记')
  sh = readSheet(pc.name)
  check(!(sh.growthMarks ?? []).length, 'PC 角色卡未被加成长标记')
  check(drain() === 0, '骰子恰好用完')
}

/* ========================================================================== */
console.log(`\n===== 结果：${passes} 通过，${failures} 失败 =====`)
if (failures) process.exitCode = 1
