// rules-test.mjs — 第五章检定引擎离线测试（不启动 DSH；用假 ctx + 可控随机数）。
// 用法：node scripts/rules-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-rules-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}

/* ---------- 可控随机数：把 Math.random 换成按队列出值 ---------- */
const realRandom = Math.random
let queue = []
Math.random = () => {
  if (!queue.length) throw new Error('随机数队列为空：测试缺少预设骰值')
  return queue.shift()
}
const rndDie = (n, v) => (v - 1 + 0.5) / n
const pushDie = (n, v) => queue.push(rndDie(n, v))
/** 设定一次 d100 的个位与十位（无奖励/惩罚骰）。roll 取值 1–100。 */
function pushD100(roll) {
  const units = roll % 10
  const tens = Math.floor(roll / 10) % 10
  pushDie(10, units === 0 ? 10 : units)
  pushDie(10, tens === 0 ? 10 : tens)
}
function pushD100Multi(unitsDigit, tensDigits) {
  pushDie(10, unitsDigit === 0 ? 10 : unitsDigit)
  for (const t of tensDigits) pushDie(10, t === 0 ? 10 : t)
}

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
console.log('registered tools:', names.length, names.join(', '))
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
function drain() {
  const n = queue.length
  queue = []
  return n
}
const loadSheet = (name) => C.loadSheet(name).sheet
const sheetNow = () => C.loadSheet().sheet
function resetMarks(name) {
  const s = C.loadSheet(name).sheet
  s.growthMarks = []
  C.persistSheet(s)
}

console.log('\n== 1. 核心判定纯函数 ==')
check(names.includes('coc_push') && names.includes('coc_opposed') && names.includes('coc_combined') && names.includes('coc_spend_luck') && names.includes('coc_improve'), '五个新工具都已注册')
check(C.judge(1, 60).result === '大成功' && C.judge(1, 60).rank === 5, '01 必为大成功')
check(C.judge(1, 5, 'extreme').result === '大成功', '极难难度下 01 仍是大成功（need 1）')
check(C.judge(100, 60).result === '大失败', 'need 60（≥50）：100 才大失败')
check(C.judge(96, 60).result === '失败', 'need 60：96 只是失败')
check(C.judge(96, 45).result === '大失败' && C.judge(100, 45).result === '大失败', 'need 45（<50）：96–100 大失败')
check(C.judge(100, 50).result === '大失败' && C.judge(96, 50).result === '失败', 'need 50 边界：仅 100 大失败')
check(C.judge(100, 60, 'hard').result === '大失败', '困难难度 need 30：100 大失败')
check(C.judge(96, 60, 'hard').result === '大失败', '难度降低后 need<50：96 也算大失败')
check(C.judge(12, 60).result === '极难成功' && C.judge(30, 60).result === '困难成功' && C.judge(60, 60).result === '成功' && C.judge(61, 60).result === '失败', '成功等级：≤1/5 极难、≤1/2 困难、≤目标 成功、否则失败')
check(C.opposedRoll(50, 60, 55, 70).winner === 'B', '对抗：双方同级（成功）→ 目标值高者 B 胜')
check(C.opposedRoll(1, 40, 5, 80).winner === 'A', '对抗：大成功 > 极难成功')
check(C.opposedRoll(50, 60, 50, 60).winner === null, '对抗：同级同值 → 僵局')
check(C.opposedRoll(90, 40, 95, 80).winner === 'B', '对抗：双方失败 → 目标值高者 B 胜')
check(C.opposedRoll(100, 60, 100, 40).winner === 'A', '对抗：双方大失败 → 目标值高者 A 胜')

console.log('\n== 2. coc_check：成长标记与孤注资格 ==')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100(30) // 侦查 55 → 成功
  const v = await call('coc_check', { skill: '侦查' })
  check(v.data.ok && v.data.result === '成功', '侦查 30 ≤ 55 → 成功')
  check(v.data.growthMarked === '侦查' && v.data.growthAdded === true, '普通成功 → 自动标记技能成长')
  check(drain() === 0, '随机数队列耗尽（无多余掷骰）')
  const sh = sheetNow()
  check(Array.isArray(sh.growthMarks) && sh.growthMarks.includes('侦查'), '成长标记已持久化到角色卡')
}

await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100Multi(0, [5, 8]) // 个位 0，十位 [5,8] → 值 50/80，奖励骰取低 50
  const v = await call('coc_check', { skill: '历史', bonus: 1 })
  check(v.data.ok && v.data.result === '成功', '历史 50 ≤ 65（奖励骰取低 50）→ 成功')
  check(v.data.growthMarked === null && v.data.growthAdded === false, '使用奖励骰成功 → 不获得成长标记')
  check(drain() === 0, '队列耗尽')
  check(!(sheetNow().growthMarks ?? []).includes('历史'), '角色卡没有「历史」成长标记')
}
{
  pushD100(80) // 聆听 50 → 失败
  const v = await call('coc_check', { skill: '聆听' })
  check(!v.data.ok && v.data.result === '失败' && v.data.canPush === true, '失败且非大失败 → 可孤注')
  pushD100(30) // 孤注成功（困难成功线 25 之上 → 成功）
  const p = await call('coc_push', { approach: '贴着门缝仔细听' })
  check(p.data.ok && p.data.result === '成功' && p.data.pushed === true, '孤注一掷 30 ≤ 50 → 成功')
  check(p.data.growthMarked === '聆听', '孤注成功（未用奖励骰）→ 标记成长')
  check(drain() === 0, '队列耗尽')
  await expectThrow(() => call('coc_push', {}), '已经孤注一掷过了', '同一检定不能孤注两次')
}
{
  pushD100(80)
  await call('coc_check', { skill: '聆听', luckCheck: true })
  await expectThrow(() => call('coc_push', {}), '幸运检定不能孤注一掷', '幸运检定失败不可孤注')
  drain()
  pushD100(80)
  await call('coc_check', { skill: '聆听', combat: true })
  await expectThrow(() => call('coc_push', {}), '战斗检定不能孤注一掷', '战斗检定失败不可孤注')
  drain()
  pushD100(80)
  await call('coc_check', { skill: '聆听', sanCheck: true })
  await expectThrow(() => call('coc_push', {}), '理智检定不能孤注一掷', '理智检定失败不可孤注')
  drain()
  pushD100(100) // 聆听 50 → 100 大失败
  const v = await call('coc_check', { skill: '聆听' })
  check(v.data.result === '大失败' && v.data.canPush === false, '大失败 → 不可孤注')
  await expectThrow(() => call('coc_push', {}), '大失败', '大失败不能孤注挽回')
  drain()
}

console.log('\n== 3. coc_spend_luck 幸运（5.16） ==')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100(80) // 侦查 55 → 失败
  const c = await call('coc_check', { skill: '侦查' })
  check(!c.data.ok, '侦查 80 失败')
  const s = await call('coc_spend_luck', {})
  check(s.data.ok && s.data.result === '成功' && s.data.roll === 55, '不传参数：最低花费 25 幸运把 80 改到 55 → 成功')
  check(s.data.luckSpent === 25, '记录花费 25 幸运')
  check(C.derivedNum(sheetNow().derived, 'luck') === 30, '角色卡幸运 55 → 30')
  check(s.data.canPush === false && s.data.luckUsed === true, '花费幸运后不可再孤注')
  await expectThrow(() => call('coc_spend_luck', { points: 1 }), '已经用幸运改变过了', '同一次检定只能用一次幸运')
}
await call('coc_sheet', { action: 'use', name: '白芷' })
{
  pushD100(20) // 医学 75 → 20 困难成功（≤37）
  const c = await call('coc_check', { skill: '医学' })
  check(c.data.ok && c.data.growthMarked === '医学', '医学 20 成功并标记成长')
  const s = await call('coc_spend_luck', { toRoll: 4 }) // 20 → 4，花 16；极难成功
  check(s.data.result === '极难成功' && s.data.luckSpent === 16, '成功检定花 16 幸运把 20 提到 4 → 极难成功')
  check(s.data.growthMarked === null && s.data.growthAdded === false, '花费幸运后撤销本次技能成长标记')
  check(!(sheetNow().growthMarks ?? []).includes('医学'), '角色卡上「医学」成长标记已撤销')
  check(C.derivedNum(sheetNow().derived, 'luck') === 44, '白芷幸运 60 → 44')
  drain()
  pushD100(10)
  await call('coc_check', { skill: '医学' })
  await expectThrow(() => call('coc_spend_luck', { toRoll: 1 }), '不能把结果改到 01', '不能花幸运改出 01 大成功')
  drain()
  pushD100(1)
  const crit = await call('coc_check', { skill: '医学' })
  check(crit.data.result === '大成功', '01 大成功')
  await expectThrow(() => call('coc_spend_luck', { toRoll: 2 }), '大成功', '大成功不可用幸运改变')
  drain()
}
console.log('\n== 4. coc_opposed / coc_combined ==')
resetMarks('沈砚秋')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100(20) // A 侦查 55 → 困难成功（≤27）
  pushD100(50) // B 格斗 70 → 成功（≤70）
  const v = await call('coc_opposed', { skillA: '侦查', skillB: '格斗', targetB: 70 })
  check(v.data.winner === 'A' && v.data.result === '困难成功' && v.data.opponent.result === '成功', '对抗：A 困难成功胜 B 成功')
  check(v.data.ok && v.data.opponent.ok, 'data 含双方结果')
  check(v.data.growthMarked === '侦查', '对抗胜者 A 获得技能成长标记')
  check(drain() === 0, '队列耗尽')
}
resetMarks('沈砚秋')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100(12) // A 闪避 30 → 困难成功（≤15）
  pushD100(12) // B 目标 30 → 困难成功
  const v = await call('coc_opposed', { skillA: '闪避', skillB: '闪避', targetB: 30 })
  check(v.data.winner === null, '对抗：同级同值 → 僵局')
  check(v.data.growthMarked === null, '僵局不发成长标记')
  drain()
  pushD100(12)
  pushD100(12) // B 目标 40：12 ≤ 20 → 困难成功
  const v2 = await call('coc_opposed', { skillA: '闪避', skillB: '格斗', targetB: 40 })
  check(v2.data.winner === 'B', '对抗：同级 → 目标值高者 B 胜')
  drain()
}
resetMarks('沈砚秋')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  pushD100(40) // 侦查 55 → 成功；聆听 50 → 成功
  const v = await call('coc_combined', { skills: [{ skill: '侦查' }, { skill: '聆听' }], mode: 'all' })
  check(v.data.ok === true && v.data.rows.length === 2 && v.data.rows.every((r) => r.ok), '组合 all：两项都成功 → 总体成功')
  check(v.data.rows.some((r) => r.marked === '侦查') && v.data.rows.some((r) => r.marked === '聆听'), '组合中每个成功的技能都标记成长')
  drain()
  resetMarks('沈砚秋')
  pushD100(52) // 侦查 55 成功；聆听 50 失败
  const v2 = await call('coc_combined', { skills: [{ skill: '侦查' }, { skill: '聆听' }], mode: 'any' })
  check(v2.data.ok === true && v2.data.rows[0].ok && !v2.data.rows[1].ok, '组合 any：任一成功即可 → 总体成功')
  check(v2.data.rows[0].marked === '侦查' && v2.data.rows[1].marked === null, '仅成功的技能获得标记')
  drain()
  pushD100(60)
  const v3 = await call('coc_combined', { skills: [{ skill: '侦查' }, { skill: '聆听' }], mode: 'all' })
  check(v3.data.ok === false, '组合 all：有一项失败 → 总体失败')
  drain()
}

console.log('\n== 5. coc_improve 幕间成长（5.11） ==')
{
  const testSheet = {
    name: '测试员', occupation: '测试', age: 30,
    attributes: { STR: 50, CON: 50, SIZ: 50, DEX: 50, APP: 50, INT: 50, POW: 50, EDU: 50 },
    derived: { hp: { current: 10, max: 10 }, mp: { current: 10, max: 10 }, san: { current: 50, max: 99 }, luck: 50 },
    skills: { 侦查: 85, 医学: 30, 克苏鲁神话: 5 },
    growthMarks: ['侦查', '医学', '克苏鲁神话'],
  }
  C.persistSheet(testSheet)
  pushDie(100, 99) // 侦查 85：99 > 95 → 提升
  pushDie(10, 8)   // +8 → 93 → 跨过 90 → SAN +2d6
  pushDie(6, 3); pushDie(6, 4) // 2d6 = 7
  pushDie(100, 20) // 医学 30：20 ≤ 30 → 不提升
  const v = await call('coc_improve', {})
  check(v.data.gains.length === 1 && v.data.gains[0].skill === '侦查' && v.data.gains[0].from === 85 && v.data.gains[0].to === 93, '侦查 85 → 93（99 > 95 触发提升 +8）')
  check(v.data.sanGain === 7, '跨到 90% → SAN +2d6 = 7')
  check(drain() === 0, '队列耗尽（克苏鲁神话未掷骰）')
  const after = loadSheet('测试员')
  check(after.skills['侦查'] === 93 && after.skills['医学'] === 30, '技能值已持久化')
  check(C.derivedNum(after.derived, 'san') === 57, 'SAN 50 → 57')
  check(Array.isArray(after.growthMarks) && after.growthMarks.length === 0, '成长标记全部清除')
  const v2 = await call('coc_improve', {})
  check(v2.data.gains.length === 0 && v2.data.sanGain === 0, '没有标记时 coc_improve 不掷骰')
}

Math.random = realRandom
fs.rmSync(tmpHome, { recursive: true, force: true })
console.log(failures ? `\n${failures} 个断言失败 ✗` : '\n全部通过 ✓')
process.exit(failures ? 1 : 0)
