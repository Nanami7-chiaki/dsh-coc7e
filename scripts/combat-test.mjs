// combat-test.mjs — 第六章战斗系统离线测试（不启动 DSH；假 ctx + 可控随机数）。
// 用法：node scripts/combat-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-combat-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const CB = await import('../lib/combat.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}

const realRandom = Math.random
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
    check(!needle || String(e?.message ?? e).includes(needle), `${msg} → 「${String(e?.message ?? e)}」`)
  }
}

console.log('\n== 1. 纯函数：DB/体格、伤害表达式、射程难度 ==')
check(CB.dbBuildFromTotal(60).db === '-2' && CB.dbBuildFromTotal(60).build === -2, 'STR+SIZ 60 → DB -2 / 体格 -2')
check(CB.dbBuildFromTotal(130).db === '+1D4' && CB.dbBuildFromTotal(130).build === 1, '130 → +1D4 / 体格 1')
check(CB.dbBuildFromTotal(250).db === '+2D6' && CB.dbBuildFromTotal(250).build === 3, '250 → +2D6 / 体格 3')
check(CB.dbBuildFromTotal(600).db === '+6D6' && CB.dbBuildFromTotal(600).build === 7, '600 → +6D6 / 体格 7')
check(CB.splitDamageBands('2D6+2/1D6+1/1D4').bands.length === 3, '霰弹枪三段伤害可拆分')
check(CB.splitDamageBands('6D10/3码').bands.length === 1 && CB.splitDamageBands('6D10/3码').bands[0] === '6D10', '「6D10/3码」的 3码 被识别为射程而非伤害')
{
  pushDie(6, 4)
  const r = CB.rollDamage('1D6+2', { db: '0' })
  check(r.total === 6 && drain() === 0, '1D6+2：4+2 = 6')
}
{
  pushDie(6, 5); pushDie(4, 3)
  const r = CB.rollDamage('1D6+DB', { db: '+1D4' })
  check(r.total === 8 && drain() === 0, '1D6+DB（DB +1D4）：5+3 = 8')
}
{
  pushDie(4, 3); pushDie(3, 2)
  const r = CB.rollDamage('1D4+半DB', { db: '+1D6' })
  check(r.total === 5 && drain() === 0, '半DB：1D4+1D3（1D6 的一半）= 3+2 = 5')
}
{
  const r = CB.rollDamage('1D6+2', { db: '0', extreme: true, penetrating: false })
  check(r.total === 8 && drain() === 0, '极难成功（非贯穿）：取最大伤害 8，不耗骰')
}
{
  pushDie(6, 3)
  const r = CB.rollDamage('1D6+2', { db: '0', extreme: true, penetrating: true })
  check(r.total === 13 && drain() === 0, '极难成功（贯穿）：满值 8 + 额外 1D6+2 = 8+5 = 13')
}
{
  pushDie(6, 4); pushDie(6, 5)
  const r1 = CB.rollDamage('2D6/1D6/1D3', { db: '0', distance: 9, baseRange: 10 })
  const b1 = r1.band
  const t1 = r1.total
  check(b1 === '2D6' && t1 > 0 && drain() === 0, '霰弹枪距离 9 ≤ 基础 10：使用 2D6')
  pushDie(6, 4)
  const r2 = CB.rollDamage('2D6/1D6/1D3', { db: '0', distance: 15, baseRange: 10 })
  check(r2.band === '1D6' && drain() === 0, '霰弹枪距离 15（≤2 倍）：使用 1D6')
  pushDie(3, 2)
  const r3 = CB.rollDamage('2D6/1D6/1D3', { db: '0', distance: 25, baseRange: 10 })
  check(r3.band === '1D3' && r3.total === 2 && drain() === 0, '霰弹枪距离 25（≤4 倍）：使用 1D3')
}
check(CB.rangeDifficulty(15, 15).base === 0 && CB.rangeDifficulty(30, 15).base === 1 && CB.rangeDifficulty(60, 15).base === 2, '射程难度：基础/困难/极难档')
check(CB.rangeDifficulty(120, 15).base === 2 && CB.rangeDifficulty(120, 15).extra === 1, '8 倍射程：极难 + 额外 1 级（仅 01 命中）')
check(CB.rangeDifficulty(240, 15).extra === 2, '16 倍射程：额外 2 级（不可能命中）')

console.log('\n== 2. 战斗初始化与先攻 ==')
fs.mkdirSync(path.dirname(path.join(C.DATA, 'x')), { recursive: true })
C.ensureDirs()
const pc = {
  name: '测试员甲', occupation: '记者', age: 30, gender: '男',
  attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 60, EDU: 70, LUCK: 50 },
  derived: { hp: { current: 12, max: 12 }, san: { current: 60, max: 99 }, luck: { current: 50, max: 50 }, build: 0, db: '0', mov: 8 },
  skills: { '格斗(斗殴)': 60, '射击(手枪)': 50, '闪避': 40, '急救': 50, '医学': 40, '侦查': 55 },
  weapons: [{ name: '.45左轮', skill: '射击(手枪)', damage: '1D10+2', range: '15码', malfunction: '97', penetration: '' }],
  items: [], background: {},
}
C.persistSheet(pc)
check(names.includes('coc_combat') && names.includes('coc_attack') && names.includes('coc_maneuver') && names.includes('coc_heal'), '四个战斗工具已注册')
{
  const r = await call('coc_combat', { action: 'status', campaign: 'test' })
  check(r.text.includes('没有进行中的战斗'), '无战斗时 status 给出提示')
}
{
  const r = await call('coc_combat', {
    action: 'start', campaign: 'test', initiative: 'dex',
    combatants: [
      '测试员甲',
      { name: '邪教徒', hp: 11, dex: 50, con: 50, str: 60, siz: 60, armor: 0, skills: { '格斗(斗殴)': 50, '闪避': 60 }, weapons: [{ name: '匕首', skill: '格斗(斗殴)', damage: '1D4+1+DB', range: '接触', penetration: '' }] },
      { name: '巨型怪物', hp: 30, dex: 40, str: 60, siz: 100, build: 3, db: '+2D6', armor: 2, skills: { '格斗(斗殴)': 70 } },
    ],
  })
  check(JSON.stringify(r.data.order) === JSON.stringify(['测试员甲', '邪教徒', '巨型怪物']), '按 DEX 排序：测试员甲(70) > 邪教徒(50) > 巨型怪物(40)')
  check(r.text.includes('第 1 轮') && r.text.includes('当前行动：测试员甲'), '战斗状态显示轮次与当前行动者')
}
await expectThrow(() => call('coc_combat', { action: 'start', campaign: 'test', combatants: ['测试员甲'] }), '已有进行中的战斗', '重复 start 被拒绝（需 force=true）')
{
  let r = await call('coc_combat', { action: 'next', campaign: 'test' })
  check(r.data.turn === 1 && r.data.round === 1, 'next → 邪教徒行动')
  r = await call('coc_combat', { action: 'next', campaign: 'test' })
  check(r.data.turn === 2 && r.data.round === 1, 'next → 巨型怪物行动')
  r = await call('coc_combat', { action: 'next', campaign: 'test' })
  check(r.data.round === 2 && r.data.turn === 0 && r.text.includes('第 1 轮结束，进入第 2 轮'), '再次 next → 进入第 2 轮，回到测试员甲')
  check(drain() === 0, '无随机数消耗（无濒死者）')
}
await expectThrow(() => call('coc_combat', { action: 'add', campaign: 'test', combatant: { name: '无HP者' } }), '需要 hp', 'NPC 缺少 hp 被拒绝')
{
  const r = await call('coc_combat', { action: 'add', campaign: 'test', combatant: { name: '守卫', hp: 12, dex: 45, con: 50, build: 0, skills: { '格斗(斗殴)': 40, '闪避': 40, '急救': 40, '医学': 30 } } })
  check(r.data.name === '守卫', 'add 加入守卫')
  const st = await call('coc_combat', { action: 'status', campaign: 'test' })
  check(st.text.indexOf('测试员甲') < st.text.indexOf('邪教徒') && st.text.indexOf('邪教徒') < st.text.indexOf('守卫'), '加入后先攻顺序保持正确')
}

console.log('\n== 3. 近战攻击（闪避/反击/极难伤害） ==')
{
  pushD100(50)
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '邪教徒', weapon: '', defense: 'dodge', attackRoll: 45 })
  check(r.data.hit === false && r.text.includes('未命中') && drain() === 0, '闪避平手：攻击成功与闪避同为常规成功 → 守方胜，未命中')
  check(r.data.defense.type === 'dodge' && r.data.defense.roll === 50, '闪避检定记录正确')
}
{
  pushDie(3, 2)
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '邪教徒', weapon: '', defenseSkillValue: 60, attackRoll: 20, defenseRoll: 55 })
  check(r.data.hit === true && r.data.damage?.total === 2, '困难成功 > 闪避成功 → 命中，徒手 1D3 造成 2 点伤害')
  check(r.text.includes('HP 11 → 9') && drain() === 0, '邪教徒 HP 11 → 9')
}
{
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '邪教徒', weapon: '', defense: 'dodge', attackRoll: 1, defenseRoll: 99 })
  check(r.data.hit === true && r.data.result === '大成功' && r.data.damage?.total === 3, '大成功（极难伤害）徒手非贯穿武器：取最大伤害 3')
  check(r.text.includes('取最大伤害') && r.text.includes('HP 9 → 6') && drain() === 0, '极难伤害取满值，邪教徒 HP 9 → 6')
}
{
  pushD100(20); pushDie(3, 2)
  const r = await call('coc_attack', { campaign: 'test', attacker: '邪教徒', target: '测试员甲', weapon: '匕首', attackRoll: 45 })
  check(r.text.includes('反击命中') && drain() === 0, '反击：守方（测试员甲）困难成功 > 攻方成功 → 反击命中')
  check(r.data.damage?.counter === true && r.data.damage.total === 2, '反击伤害使用守方武器/徒手且只算普通伤害（2 点）')
  const st = await call('coc_combat', { action: 'status', campaign: 'test' })
  check(st.text.includes('测试员甲（PC）｜HP 12/12') && st.text.includes('HP 4/11'), '测试员甲未受伤；邪教徒 HP 4/11')
}
{
  pushDie(10, 6); pushD100(80)
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '邪教徒', weapon: '.45左轮', distance: 15, attackRoll: 30 })
  check(r.data.hit === true && r.data.damage?.total === 8 && drain() === 0, '射击 .45左轮（1D10+2）命中造成 8 点伤害，并消耗重伤体质检定骰')
  check(r.text.includes('重伤') && r.text.includes('濒死') && r.text.includes('HP 4 → 0'), '单次 8 ≥ 11/2 重伤；体质检定失败昏迷；HP 归零且带重伤 → 濒死')
  check(r.data.damage?.result?.dying === true && r.data.damage?.result?.dead !== true, '结果标记为濒死（未死亡）')
}
{
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '邪教徒', weapon: '.45左轮', distance: 15, attackRoll: 98 })
  check(r.data.jam === true && r.data.hit === false && r.text.includes('枪械故障'), '掷出 98 ≥ 故障值 97 → 枪械故障，未开火')
  check(drain() === 0, '枪械故障不消耗伤害骰')
}
{
  pushD100(30); pushDie(10, 5)
  const r = await call('coc_attack', { campaign: 'test', attacker: '测试员甲', target: '巨型怪物', weapon: '.45左轮', distance: 10, auto: true, volley: 3, volleys: 1 })
  check(r.text.includes('全自动/连射') && r.text.includes('命中 1 发'), '全自动 1 次齐射 × 3 发：成功命中 1 发（半数，最少 1 发）')
  check(r.text.includes('HP 30 → 25') && drain() === 0, '单发 7 点被护甲 2 吸收 → 实伤 5，巨型怪物 HP 30 → 25')
}
{
  const r = await call('coc_maneuver', { campaign: 'test', attacker: '测试员甲', target: '巨型怪物', maneuver: '推倒' })
  check(r.data.impossible === true && r.text.includes('不可能成功') && drain() === 0, '战技：体格差 3 级 → 必定不可能成功')
}

console.log('\n== 4. 战技：推倒与状态 ==')
{
  const r = await call('coc_maneuver', { campaign: 'test', attacker: '测试员甲', target: '守卫', maneuver: '推倒', defense: 'dodge', attackRoll: 10, defenseRoll: 50 })
  check(r.data.success === true && r.text.includes('倒地'), '战技「推倒」：极难成功 > 闪避失败 → 成功，目标倒地')
  const st = await call('coc_combat', { action: 'status', campaign: 'test' })
  check(st.text.includes('守卫（NPC）｜HP 12/12｜状态：倒地'), '状态写回：守卫 倒地')
  check(drain() === 0, '未多耗骰')
}
{
  const r = await call('coc_combat', { action: 'condition', campaign: 'test', name: '守卫', clear: ['prone'] })
  check(r.text.includes('状态：无'), 'condition clear 可清除倒地状态')
}

console.log('\n== 5. 伤害、濒死与治疗 ==')
{
  pushD100(99)
  const r = await call('coc_combat', { action: 'damage', campaign: 'test', name: '守卫', damage: '12' })
  check(r.text.includes('受到 12 点伤害') && r.text.includes('重伤') && r.text.includes('濒死') && drain() === 0, '直接伤害 12：重伤 + 体质失败昏迷 + HP 0 → 濒死')
}
await expectThrow(() => call('coc_heal', { campaign: 'test', name: '守卫', action: 'medicine', healer: '测试员甲', roll: 20 }), '必须先用急救', '濒死未稳定时禁止直接医学治疗')
{
  const r = await call('coc_heal', { campaign: 'test', name: '守卫', action: 'firstAid', healer: '测试员甲', roll: 30 })
  check(r.data.hpAfter === 1 && r.data.conditions.stabilized === true && r.data.conditions.dying === true, '急救成功：HP 1、濒死已稳定')
  check(r.text.includes('1 点临时生命值稳定下来'), '急救成功提示“1 点临时生命值稳定下来”')
}
await expectThrow(() => call('coc_heal', { campaign: 'test', name: '守卫', action: 'firstAid', healer: '测试员甲', roll: 10 }), '已接受过急救', '急救只能尝试一次')
{
  pushDie(3, 2)
  const r = await call('coc_heal', { campaign: 'test', name: '守卫', action: 'medicine', healer: '测试员甲', roll: 30 })
  check(r.data.hpAfter === 3 && !r.data.conditions.dying && !r.data.conditions.stabilized, '医学成功：移除濒死/稳定标记，1D3=2 → HP 3')
  check(r.data.conditions.majorWound === true && drain() === 0, '医学不擦除重伤标记')
}
{
  pushDie(3, 3); pushDie(3, 2)
  const r = await call('coc_heal', { campaign: 'test', name: '守卫', action: 'recovery', roll: 10 })
  check(r.data.hpAfter === 8 && !r.data.conditions.majorWound && drain() === 0, '每周恢复：CON 极难成功 → 2D3=5，HP 3→8（≥ 一半 6）→ 擦除重伤标记')
  check(r.text.includes('擦除重伤标记'), '提示擦除重伤标记')
}
{
  const r = await call('coc_heal', { campaign: 'test', name: '守卫', action: 'daily' })
  check(r.data.hpAfter === 9, '每日恢复：无重伤 +1 HP（8→9）')
}
{
  pushD100(90)
  let r
  for (let i = 0; i < 4; i++) r = await call('coc_combat', { action: 'next', campaign: 'test' })
  check(r.text.includes('轮末濒死检定：邪教徒') && r.text.includes('死亡') && drain() === 0, '轮末自动濒死检定：邪教徒 CON 失败 → 死亡')
}
{
  const r = await call('coc_combat', { action: 'end', campaign: 'test' })
  check(r.text.includes('战斗结束'), 'end 结束战斗')
  const r2 = await call('coc_combat', { action: 'status', campaign: 'test' })
  check(r2.text.includes('没有进行中的战斗'), '结束后无战斗状态')
  const sheet = C.loadSheet('测试员甲').sheet
  check(C.derivedNum(sheet.derived, 'hp') === 12, '战斗结束后测试员甲角色卡 HP 仍为 12')
}

Math.random = realRandom
console.log(`\n===== 结果：${failures ? `${failures} 项失败` : '全部通过'} =====`)
process.exit(failures ? 1 : 0)
