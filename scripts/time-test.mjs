// time-test.mjs — 战役游戏时钟（coc_time）与各工具自动时间推进的离线测试。
// 用法：node scripts/time-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-time-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const M = await import('../lib/madness.js')
const MG = await import('../lib/magic.js')
const TM = await import('../lib/time.js')
const CB = await import('../lib/combat.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}

/* ---------- 可控随机数 ---------- */
const realRandom = Math.random
let queue = []
Math.random = () => {
  if (!queue.length) throw new Error('随机数队列为空：测试缺少预设骰值')
  return queue.shift()
}
const rndDie = (n, v) => (v - 1 + 0.5) / n
const pushDie = (n, v) => queue.push(rndDie(n, v))
function drain() {
  const n = queue.length
  queue = []
  return n
}

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
check(names.includes('coc_time'), 'coc_time 已注册')
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, {})
}
async function expectThrow(fn, needle, msg) {
  try {
    await (typeof fn === 'function' ? fn() : fn)
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    check(!needle || String(e?.message ?? e).includes(needle), `${msg} → 「${String(e?.message ?? e)}」`)
  }
}

C.ensureDirs()

/* ---------- 测试用角色卡 ---------- */
const SHEET = '时钟测试员'
function baseSheet() {
  return {
    name: SHEET, occupation: '记者', gender: '男', age: 30,
    attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70, LUCK: 55 },
    derived: {
      hp: { current: 10, max: 10 }, san: { current: 65, max: 99 }, luck: { current: 55, max: 55 },
      mp: { current: 13, max: 13 }, build: 0, db: '0', mov: 8,
    },
    skills: { '格斗(斗殴)': 60, '射击(手枪)': 50, '闪避': 40, '急救': 50, '医学': 40, '侦查': 55, '英语': 45, '克苏鲁神话': 10, '神秘学': 40 },
    weapons: [], items: [], background: '',
  }
}
function putSheet({ hpCurrent = 10, hpMax = 10, mpCurrent = 13, sanCurrent = 65, conditions, magic, madness } = {}) {
  const s = C.loadSheet(SHEET)?.sheet ?? baseSheet()
  s.derived = { ...(s.derived ?? {}), hp: { current: hpCurrent, max: hpMax }, mp: { current: mpCurrent, max: 13 }, san: { current: sanCurrent, max: 99 }, luck: { current: 55, max: 55 } }
  s.attributes = { ...(s.attributes ?? baseSheet().attributes) }
  s.skills = { ...baseSheet().skills, ...(s.skills ?? {}) }
  if (conditions === undefined) delete s.conditions
  else s.conditions = conditions
  if (magic === undefined) delete s.magic
  else s.magic = magic
  if (madness === undefined) M.clearMadness(s)
  else s.madness = madness
  C.persistSheet(s)
  return s
}
const clock = (camp) => TM.displayOf(TM.gameNow(camp), true)

console.log('\n== 1. 纯函数：解析 / 增量 / 格式 ==')
{
  const t0 = TM.parseGameTime('1925-09-12 19:30')
  check(t0 && TM.displayOf(t0) === '1925-09-12 19:30', '解析并显示 "1925-09-12 19:30"')
  check(TM.weekdayOf(t0) === '星期六', '1925-09-12 是星期六')
  check(TM.displayOf(TM.applyDelta(t0, { months: 1 })) === '1925-10-12 19:30', '自然月增量：+1 个月 → 1925-10-12 19:30')
  check(TM.displayOf(TM.applyDelta(TM.parseGameTime('1925-01-31'), { months: 1 })) === '1925-02-28 00:00', '月末钳制：1 月 31 日 + 1 个月 → 2 月 28 日')
  check(TM.displayOf(TM.applyDelta(t0, { days: 1, hours: 2, minutes: 30 })) === '1925-09-13 22:00', '天/时/分增量：→ 1925-09-13 22:00')
  check(TM.parseGameTime('1925-02-30') === null, '非法日期 1925-02-30 解析为 null')
  check(TM.parseGameTime('1925/9/12 19：30') instanceof Date, '支持斜杠与全角冒号')
  check(TM.deltaText({ days: 1, hours: 2 }) === '1 天 2 小时', 'deltaText({"days":1,"hours":2}) = "1 天 2 小时"')
  check(TM.formatDuration(3661) === '1 小时 1 分钟 1 秒', 'formatDuration(3661) = "1 小时 1 分钟 1 秒"')
  check(TM.isEmptyDelta({}) && TM.isEmptyDelta({ days: 0, seconds: 0 }), '空增量判定')
}

console.log('\n== 2. coc_time：status / set / advance / note ==')
{
  let v = await call('coc_time', { action: 'status', campaign: 'time-test' })
  check(v.text.includes('尚未设置游戏时间'), '未设时钟时 status 给出提示')
  check(v.data.time === null, 'data.time 为 null')
  await expectThrow(call('coc_time', { action: 'advance', campaign: 'time-test', hours: 1 }), '尚未设置游戏时间', '未设时钟时 advance 报错')

  v = await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-09-12 19:30' })
  check(v.data.at === '1925-09-12T19:30:00' && v.data.weekday === '星期六', 'set 成功，保存无时区挂钟 1925-09-12T19:30:00')
  check(v.text.includes('星期六') && v.text.includes('计时起点：1925-09-12 19:30'), 'set 文本含星期与计时起点')

  v = await call('coc_time', { action: 'status', campaign: 'time-test' })
  check(v.text.includes('1925-09-12 19:30:00') && v.text.includes('已流逝：0 分钟'), 'status 显示完整时间与已流逝 0 分钟')

  v = await call('coc_time', { action: 'note', campaign: 'time-test', text: '在阿卡姆图书馆查阅旧报纸' })
  check(v.text.includes('1925-09-12 19:30') && v.text.includes('旧报纸'), 'note 记在当前游戏时间下')

  v = await call('coc_time', { action: 'advance', campaign: 'time-test', hours: 2, minutes: 30, reason: '调查图书馆' })
  check(v.data.before === '1925-09-12T19:30:00' && v.data.after === '1925-09-12T22:00:00', 'advance 2 小时 30 分钟 → 22:00:00')
  check(v.text.includes('调查图书馆') && v.text.includes('2 小时 30 分钟'), 'advance 文本含原因与增量')
  check(Object.keys(v.data.delta).sort().join(',') === 'hours,minutes' && Object.values(v.data.delta).every((n) => n !== undefined), 'advance 返回的 delta 只含有效字段（可无损 JSON 序列化）')
  check(clock('time-test') === '1925-09-12 22:00:00', '时钟持久化到 campaign.time')

  await expectThrow(call('coc_time', { action: 'advance', campaign: 'time-test', hours: -1 }), '只能向前推进', '负增量被拒绝')
  await expectThrow(call('coc_time', { action: 'advance', campaign: 'time-test' }), '请指定要推进的时间', '空增量被拒绝')
  await expectThrow(call('coc_time', { action: 'set', campaign: 'time-test', at: '不是时间' }), '无法识别游戏时间', '非法时间字符串被拒绝')

  v = await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-09-12 19:30:00' })
  check(v.data.startedAt === '1925-09-12T19:30:00', '再次 set（未传 start）不重置计时起点')
  v = await call('coc_time', { action: 'set', campaign: 'time-test', date: '1925-09-14', time: '08:00', start: true })
  check(v.data.at === '1925-09-14T08:00:00' && v.data.startedAt === '1925-09-14T08:00:00', 'date+time 形式；start:true 重置起点')
}

console.log('\n== 3. 战斗 next 自动推进 10 秒 ==')
{
  putSheet()
  let v = await call('coc_combat', {
    action: 'start', campaign: 'time-test', initiative: 'dex',
    combatants: [SHEET, { name: '邪教徒', hp: 11, dex: 50, con: 50, str: 60, siz: 60, armor: 0, skills: { '格斗(斗殴)': 50, '闪避': 60 }, weapons: [{ name: '匕首', skill: '格斗(斗殴)', damage: '1D4+1+DB', range: '接触', penetration: '' }] }],
  })
  check(Array.isArray(v.data.order) && v.data.order.length === 2, '战斗开始（2 名参战者）')
  const before = clock('time-test')
  v = await call('coc_combat', { action: 'next', campaign: 'time-test' })
  check(v.data.endedRound === false && clock('time-test') === '1925-09-14 08:00:00', '轮内 next 不推进时钟（endedRound=false）')
  v = await call('coc_combat', { action: 'next', campaign: 'time-test' })
  check(v.data.endedRound === true && before === '1925-09-14 08:00:00' && clock('time-test') === '1925-09-14 08:00:10', `一轮结束 next 后时钟 +10 秒（${before} → ${clock('time-test')}）`)
  check(v.text.includes('游戏时间自动推进 10 秒'), '轮末 next 文本包含自动推进提示')
  await call('coc_combat', { action: 'end', campaign: 'time-test' })
}

console.log('\n== 4. 治疗自动推进：medicine / firstAid / daily / recovery / dyingCheck ==')
{
  await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-09-14 09:00', start: true })
  // medicine：+1 小时
  putSheet({ hpCurrent: 5, hpMax: 10, conditions: {} })
  pushDie(3, 2)
  let v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'medicine', roll: 30 })
  check(v.data.hpAfter === 7 && drain() === 0, '医学成功 +1D3(2)：5 → 7')
  check(v.text.includes('游戏时间自动推进') || v.text.includes('游戏时间推进'), '医学治疗后附加自动推进提示')
  check(clock('time-test') === '1925-09-14 10:00:00', '医学至少 1 小时 → 10:00:00')

  // firstAid：不自动推进
  putSheet({ hpCurrent: 5, hpMax: 10, conditions: {} })
  v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'firstAid', roll: 30 })
  check(v.data.hpAfter === 6, '急救成功 +1 HP：5 → 6')
  check(clock('time-test') === '1925-09-14 10:00:00', '急救不自动推进时钟')

  // daily：+1 天
  putSheet({ hpCurrent: 5, hpMax: 10, conditions: {} })
  v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'daily' })
  check(v.data.hpAfter === 6, '每日恢复 +1 HP：5 → 6')
  check(clock('time-test') === '1925-09-15 10:00:00', '每日恢复 +1 天 → 09-15 10:00')

  // recovery：+7 天（CON 60，d100=25 → 困难成功 → 1D3）
  putSheet({ hpCurrent: 5, hpMax: 10, conditions: { majorWound: true } })
  pushDie(3, 2)
  v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'recovery', roll: 25 })
  check(v.data.hpAfter === 7 && drain() === 0, '每周恢复 1D3(2)：5 → 7')
  check(v.data.conditions && v.data.conditions.majorWound !== true, 'HP 恢复到一半以上 → 重伤标记擦除')
  check(clock('time-test') === '1925-09-22 10:00:00', '每周恢复检定 +7 天 → 09-22 10:00')

  // dyingCheck：已稳定每小时
  putSheet({ hpCurrent: 1, hpMax: 10, conditions: { dying: true, stabilized: true } })
  v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'dyingCheck', roll: 20 })
  check(v.data.conditions && v.data.conditions.stabilized === true, '已稳定濒死：CON 成功保持稳定')
  check(clock('time-test') === '1925-09-22 11:00:00', '已稳定濒死检定 +1 小时 → 09-22 11:00')

  // dyingCheck：未稳定每轮（10 秒）
  putSheet({ hpCurrent: 0, hpMax: 10, conditions: { dying: true, stabilized: false } })
  v = await call('coc_heal', { campaign: 'time-test', name: SHEET, action: 'dyingCheck', roll: 90 })
  check(v.data.conditions && v.data.conditions.dead === true, '未稳定濒死：CON 失败 → 死亡')
  check(clock('time-test') === '1925-09-22 11:00:10', '未稳定濒死检定 +10 秒 → 09-22 11:00:10')

  // 未设时钟的战役：不自动推进也不报错
  putSheet({ hpCurrent: 5, hpMax: 10, conditions: {} })
  v = await call('coc_heal', { campaign: 'no-clock', name: SHEET, action: 'daily' })
  check(v.data.hpAfter === 6 && !v.text.includes('游戏时间'), '未设时钟的战役：治疗正常结算，不附加时间提示')
  check(TM.gameNow('no-clock') === null, 'no-clock 战役没有时钟')
}

console.log('\n== 5. 疯狂 advance 自动推进与游戏时间倒计时 ==')
{
  // 仅设时钟，不调用 start：重置到 1925-09-15 10:00
  await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-09-15 10:00', start: true })
  const base = TM.parseGameTime('1925-09-15 10:00')
  putSheet({ madness: { type: 'temporary', phase: 'latent', tempUntil: new Date(base.getTime() + 5 * 3600 * 1000).toISOString(), history: [] } })
  let s = C.loadSheet(SHEET).sheet
  M.ensureMadness(s)
  C.persistSheet(s)

  let v = await call('coc_madness', { action: 'status', name: SHEET, campaign: 'time-test' })
  check(v.text.includes('剩余约 5 小时 0 分钟'), 'status 按游戏时间显示临时性疯狂剩余 5 小时')

  v = await call('coc_madness', { action: 'advance', name: SHEET, campaign: 'time-test', hours: 1 })
  check(v.text.includes('临时性疯狂剩余约 4 小时'), 'advance 1 小时 → 剩余 4 小时')
  check(clock('time-test') === '1925-09-15 11:00:00', 'advance 自动推进游戏时钟 1 小时 → 11:00')
  check(v.text.includes('游戏时间推进'), 'advance 文本包含自动推进提示')

  v = await call('coc_madness', { action: 'advance', name: SHEET, campaign: 'time-test', hours: 5 })
  check(v.text.includes('恢复正常') || v.text.includes('持续时间结束'), '再推进 5 小时 → 临时性疯狂到期恢复')
  check(clock('time-test') === '1925-09-15 16:00:00', '时钟累计推进到 16:00')

  // 即时发作：rounds → 每轮 10 分钟
  putSheet({ madness: { type: 'temporary', phase: 'bout', tempUntil: '', bout: { kind: 'immediate', rounds: 3, remainingRounds: 3, symptoms: [], summary: '' }, history: [] } })
  s = C.loadSheet(SHEET).sheet
  M.ensureMadness(s)
  C.persistSheet(s)
  v = await call('coc_madness', { action: 'advance', name: SHEET, campaign: 'time-test', rounds: 2 })
  check(v.text.includes('推进 2 轮') && v.text.includes('剩余 1 轮'), '即时发作推进 2 轮 → 剩余 1 轮')
  check(clock('time-test') === '1925-09-15 16:20:00', '即时发作每轮 10 分钟 → +20 分钟')
}

console.log('\n== 6. 魔法自动推进：recover / cast / read ==')
{
  await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-09-16 10:00', start: true })

  // recover：+2 小时
  putSheet({ hpCurrent: 10, hpMax: 10, mpCurrent: 5, magic: { believer: true, spells: {}, books: {}, powChances: 0, history: [] } })
  let v = await call('coc_magic', { action: 'recover', name: SHEET, campaign: 'time-test', hours: 2 })
  check(v.data.before === 5 && v.data.after === 7, 'MP 自然回复 2 小时：5 → 7（POW 65）')
  let s = C.loadSheet(SHEET).sheet
  check(C.derivedNum(s.derived, 'mp') === 7 && drain() === 0, 'MP 写回角色卡')
  check(clock('time-test') === '1925-09-16 12:00:00', 'recover 2 小时 → 12:00')

  // cast：1 轮法术（维瑞之印）→ +10 秒
  putSheet({
    hpCurrent: 10, hpMax: 10, sanCurrent: 65, mpCurrent: 13,
    magic: {
      believer: true, books: {}, powChances: 0, history: [],
      spells: { 'spell-107': { name: '维瑞之印', learned: true, mastered: true, castCount: 0, failedAttempts: 0, pushes: 0, source: 'book', fromBook: '' } },
    },
  })
  v = await call('coc_magic', { action: 'cast', name: SHEET, campaign: 'time-test', spell: '维瑞之印' })
  check(v.data.cost && v.data.cost.mp === 1 && v.data.cost.san === 1, '施放「维瑞之印」消耗 1 MP + 1 SAN')
  check(clock('time-test') === '1925-09-16 12:00:10', '1 轮施法用时 → 游戏时间 +10 秒')
  check(v.text.includes('游戏时间推进'), '施法结果附加自动推进提示')
  check(drain() === 0, '施法无多余随机数')

  // cast：即时法术（拉莱耶造雾术）→ 不推进
  putSheet({
    hpCurrent: 10, hpMax: 10, sanCurrent: 65, mpCurrent: 13,
    magic: {
      believer: true, books: {}, powChances: 0, history: [],
      spells: { 'spell-051': { name: '拉莱耶造雾术', learned: true, mastered: true, castCount: 0, failedAttempts: 0, pushes: 0, source: 'book', fromBook: '' } },
    },
  })
  v = await call('coc_magic', { action: 'cast', name: SHEET, campaign: 'time-test', spell: '拉莱耶造雾术' })
  check(clock('time-test') === '1925-09-16 12:00:10', '即时施法不推进时钟')
  check(!v.text.includes('游戏时间推进'), '即时施法不附加推进提示')

  // read research：1D4 小时（查《阿撒托斯及其他》，神话等级 12）→ +2 小时
  putSheet({
    hpCurrent: 10, hpMax: 10, sanCurrent: 65, mpCurrent: 13,
    magic: {
      believer: true, powChances: 0, history: [],
      spells: {},
      books: { 'book-001': { skimmed: true, fullReads: 1, researchCount: 0 } },
    },
  })
  pushDie(4, 2); pushDie(100, 7)
  v = await call('coc_magic', { action: 'read', name: SHEET, campaign: 'time-test', book: 'book-001', mode: 'research', query: '阿撒托斯的几何' })
  check(v.data.research && v.data.research.success === true && v.data.research.hours === 2, '查阅成功：2 小时、7 ≤ 12')
  check(drain() === 0, '查阅随机数耗尽')
  check(clock('time-test') === '1925-09-16 14:00:10', '查阅 2 小时 → 14:00:10')
  check(v.text.includes('游戏时间推进'), '查阅结果附加自动推进提示')

  // read full：精读第 2 次（1 周 × 2^1 = 2 周）→ +14 天（免检定）
  putSheet({
    hpCurrent: 10, hpMax: 10, sanCurrent: 65, mpCurrent: 13, magic: { believer: true, powChances: 0, history: [], spells: {}, books: { 'book-001': { skimmed: true, fullReads: 1, researchCount: 0 } } },
  })
  // 精读：先 SAN 1D4=1（书-001 理智损失 1D4）
  pushDie(4, 1)
  v = await call('coc_magic', { action: 'read', name: SHEET, campaign: 'time-test', book: 'book-001', mode: 'full' })
  check(v.data.weeks === 2, '第二次精读：2 周（1×2^1）')
  check(clock('time-test') === '1925-09-30 14:00:10', '精读 2 周 → +14 天')
  check(drain() === 0, '精读随机数耗尽')

  // 施法用时为骰子/可变时：不自动推进，只给提示（「支配术」为即时；这里直接验证 spellCastTime）
  const ct = MG.spellCastTime('spell-009', {})
  check(ct.seconds === 10 && ct.text === '1轮', 'spellCastTime(1 轮) → 10 秒')
  const ctDice = MG.spellCastTime('spell-010', {})
  check(ctDice.seconds === null, `可变/骰子施法用时返回 null（${ctDice.text}）`)
  const ctOverride = MG.spellCastTime('spell-010', { timeMinutes: 30 })
  check(ctOverride.seconds === 1800, 'timeMinutes 可覆盖可变施法用时 → 1800 秒')
}

console.log('\n== 7. 日志时间戳使用游戏时间 ==')
{
  await call('coc_time', { action: 'set', campaign: 'time-test', at: '1925-10-01 21:15', start: true })
  await call('coc_log', { action: 'clue', campaign: 'time-test', clueId: 'clue-test', clueText: '阁楼里的旧照片' })
  const camp = C.getCampaign('time-test')
  const c = camp.clues.find((x) => x.id === 'clue-test')
  check(c && c.at === '1925-10-01T21:15:00', `线索时间戳使用游戏时间（${c?.at}）`)
}

console.log('\n== 8. 时区/真实时间无关性 ==')
{
  // 游戏时间使用无时区挂钟：重新读取仍是同一字符串
  const before = clock('time-test')
  const camp = C.getCampaign('time-test')
  check(typeof camp.time.at === 'string' && camp.time.at === '1925-10-01T21:15:00' && before === '1925-10-01 21:15:00', 'campaign.time.at 以无时区挂钟持久化')
  check(Array.isArray(camp.time.history) && camp.time.history.length > 0, 'campaign.time.history 记录历史')
  check(typeof camp.time.updatedAt === 'string' && camp.time.updatedAt.includes('T'), 'campaign.time.updatedAt 仍是真实时间 ISO（仅元数据）')
}

console.log('\n== 9. 清理 ==')
{
  try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch {}
  Math.random = realRandom
}
if (failures) { console.error(`\n${failures} 项失败`); process.exit(1) }
console.log('\n全部通过 ✅')
