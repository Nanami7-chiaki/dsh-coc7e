// magic-test.mjs — 第九章「魔法」离线测试（不启动 DSH；假 ctx + 可控随机数）。
// 用法：node scripts/magic-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-magic-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const M = await import('../lib/madness.js')
const MG = await import('../lib/magic.js')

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

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
check(names.includes('coc_magic'), 'coc_magic 已注册')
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

const load = () => C.loadSheet('沈砚秋').sheet
function reset({ san = 65, int = 80, pow = 65, mythos = 0 } = {}) {
  const s = load()
  s.attributes = { ...(s.attributes ?? {}), INT: int, POW: pow }
  s.derived = { ...(s.derived ?? {}), hp: { current: 10, max: 10 }, mp: { current: Math.floor(pow / 5), max: Math.floor(pow / 5) }, san: { current: san, max: 99 - mythos }, luck: 55 }
  s.skills = { ...(s.skills ?? {}), 英语: 45, '母语（中文）': 85, 神秘学: 40 }
  if (mythos) s.skills['克苏鲁神话'] = mythos
  else delete s.skills['克苏鲁神话']
  s.background = '民俗学讲师，专栏作家。'
  s.growthMarks = []
  delete s.conditions
  delete s.magic
  M.clearMadness(s)
  C.persistSheet(s)
  return s
}

await call('coc_sheet', { action: 'use', name: '沈砚秋' })

console.log('\n== 1. 消耗文本解析（纯函数） ==')
{
  const a = MG.parseCostText('8点魔法值；1D6点理智值')
  check(a.components.length === 2 && a.components[0].kind === 'mp' && a.components[0].expr === '8' && a.components[1].expr === '1d6', '固定 MP + 骰子 SAN')
  const b = MG.parseCostText('可变的魔法值；3D4点理智值')
  check(b.components[0].kind === 'mp' && b.components[0].variable === true && b.components[1].expr === '3d4', '可变 MP + 3D4 SAN')
  const c = MG.parseCostText('每人1+魔法值；（仅施法者）1D10点理智值')
  check(c.components.some((x) => x.kind === 'mp' && x.per === 'person' && x.flex === true && x.min === 1), '每人1+魔法值：flex min 1 / per person')
  check(c.components.some((x) => x.kind === 'san' && x.per === null && x.expr === '1d10') && c.notes.includes('仅施法者'), '（仅施法者）不继承每人，写入 notes')
  const d = MG.parseCostText('3点魔法值；1D8点理智值；每轮1点耐久值')
  check(d.components.map((x) => x.kind).join(',') === 'mp,san,hp', '含每轮耐久值组件')
  const e = MG.parseCostText('每名施法者：1D4+3点魔法值；1D4点理智值')
  check(e.components[0].expr === '1d4+3' && e.components[0].flex === false && e.components[0].per === 'person', '1D4+3 不误判为 flex')
  const f = MG.parseCostText('每6小时10点魔法值；5点POW；1D20点理智值')
  check(f.components[0].per === 'hours' && f.components[0].perCount === 6 && f.components[1].kind === 'pow' && f.components[2].expr === '1d20', '每6小时 / POW / 理智')
  const g = MG.parseCostText('10点魔法值，5点POW（每个脏器），2D10点理智值（译注：每个脏器）')
  check(g.components.length === 3 && g.notes.includes('每个脏器'), '括号注释写入 notes（每个脏器）')
}

console.log('\n== 2. 消耗解析：继承与份数 ==')
{
  const { spellById } = MG.__test || {}
  const byId = MG.resolveSpell('spell-005')
  pushDie(4, 2); pushDie(4, 3)
  const r = MG.resolveCastCost(byId, { units: 4 })
  check(r.mp === 20 && r.san === 12 && r.parts.mp.times === 4, '耶德·艾塔德放逐术 4 人：MP (1D4+3)×4=20，SAN 1D4×4=12')
  const qsj = MG.resolveSpell('spell-012')
  pushDie(10, 7)
  const r2 = MG.resolveCastCost(qsj, { units: 3 })
  check(r2.mp === 3 && r2.san === 7, '请神术 3 人：MP 3，SAN 1D10=7（仅施法者）')
  const sub = MG.resolveSpell('spell-013')
  pushDie(10, 5)
  const r3 = MG.resolveCastCost(sub, { units: 2 })
  check(r3.inheritedFrom === '请神术' && r3.mp === 2 && r3.san === 5, '阿撒托斯请神术 继承请神术消耗（2 人 MP 2，SAN 5）')
  const zs = MG.resolveSpell('spell-004')
  pushDie(10, 2); pushDie(10, 2)
  const r4 = MG.resolveCastCost(zs, { units: 3 })
  check(r4.mp === 30 && r4.san === 12 && r4.pow === 15, '灵魂分配术 3 个脏器：MP 30、POW 15、SAN 2D10(4)×3=12（notes 每个脏器）')
  await expectThrow(() => MG.resolveCastCost(MG.resolveSpell('spell-050'), {}), '需要 KP 决定', '可变消耗未给 mpCost 报错')
  check(drain() === 0, '无多余随机数')
}

console.log('\n== 3. 典籍：泛读 / 精读 / 查阅 / 神秘学书 / 不信者 ==')
{
  check(MG.resolveBook('book-001').name === '《阿撒托斯及其他》', 'resolveBook 编号')
  try { MG.resolveBook('伊波恩之书'); check(false, '同名多版本应报错') } catch (e) { check(/多个版本/.test(e.message), '同名多版本提示选择：' + e.message.slice(0, 40) + '…') }

  reset()
  await expectThrow(call('coc_magic', { action: 'read', book: 'book-001', mode: 'full' }), '尚未完成泛读', '未泛读不能精读')
  check(drain() === 0, '无随机数消耗')

  // 泛读《阿撒托斯及其他》：英语 45 成功 → 1D4 SAN
  pushD100(20); pushDie(4, 3)
  let v = await call('coc_magic', { action: 'read', book: 'book-001' })
  check(v.data.success === true && v.data.mode === 'skim' && v.data.gains.cmi === 1, '泛读成功：CMI +1')
  let s = load()
  check(s.skills['克苏鲁神话'] === 1 && C.derivedNum(s.derived, 'san') === 62 && M.maxSanity(s) === 98, 'SAN 65→62，克苏鲁神话 1，最大理智 98')
  check(drain() === 0, '泛读随机数耗尽')

  // 重复泛读
  v = await call('coc_magic', { action: 'read', book: 'book-001' })
  check(v.data.alreadyRead === true && drain() === 0, '重复泛读不再结算')

  // 精读第 1 次：SAN 1D4=1，克苏鲁神话 1 < 12 → CMF +3
  pushDie(4, 1)
  v = await call('coc_magic', { action: 'read', book: 'book-001', mode: 'full' })
  s = load()
  check(v.data.success === true && v.data.weeks === 1 && v.data.gained.kind === 'CMF' && v.data.gained.amount === 3, '精读成功：CMF +3，1 周')
  check(s.skills['克苏鲁神话'] === 4 && C.derivedNum(s.derived, 'san') === 61, '克苏鲁神话 1→4，SAN 62→61')
  check(Array.isArray(s.growthMarks) && s.growthMarks.includes('英语'), '英语获得成长标记')
  check(drain() === 0, '精读随机数耗尽')

  // 精读第 2 次：时间翻倍，SAN 1D4=2，克苏鲁神话 4 < 12 → 仍 CMF +3
  pushDie(4, 2)
  v = await call('coc_magic', { action: 'read', book: 'book-001', mode: 'full' })
  s = load()
  check(v.data.weeks === 2 && v.data.gained.kind === 'CMF' && s.skills['克苏鲁神话'] === 7 && C.derivedNum(s.derived, 'san') === 59, '第二次精读：2 周、CMF +3 → 7、SAN 61→59')
  check(s.growthMarks.filter((x) => x === '英语').length === 1, '成长标记不重复')
  check(drain() === 0, '随机数耗尽')

  // 查阅：1D4 小时 + 1D100 ≤ 神话等级 12
  pushDie(4, 2); pushDie(100, 7)
  v = await call('coc_magic', { action: 'read', book: 'book-001', mode: 'research', query: '阿撒托斯的几何' })
  check(v.data.research.success === true && v.data.research.hours === 2 && v.data.research.roll === 7, '查阅成功：2 小时，7 ≤ 12')
  check(drain() === 0, '随机数耗尽')

  // 不信者：读书不损失 SAN，但仍涨克苏鲁神话/最大理智降低；成为相信者时补扣 SAN
  reset()
  await call('coc_magic', { action: 'believe', believer: false })
  check(load().magic.believer === false, '标记不信者')
  pushD100(20)
  v = await call('coc_magic', { action: 'read', book: 'book-001' })
  s = load()
  check(v.data.success === true && s.skills['克苏鲁神话'] === 1 && C.derivedNum(s.derived, 'san') === 65 && s.magic.books['book-001'].skimmed === true, '不信者泛读：+1 克苏鲁神话、SAN 不变')
  check(drain() === 0, '不信者泛读无 SAN 骰')
  v = await call('coc_magic', { action: 'believe', believer: true })
  s = load()
  check(v.data.believer === true && C.derivedNum(s.derived, 'san') === 64 && s.magic.believer === true, '成为相信者自动损失 1 SAN（65→64）')
  check(drain() === 0, '随机数耗尽')

  // 精读不增 SAN 上限；《光明篇》神秘学书（SAN 检定式 1/1D3+1）
  reset()
  pushD100(20); pushD100(30)
  v = await call('coc_magic', { action: 'read', book: 'book-045', languageSkill: '英语' })
  s = load()
  check(v.data.success === true && s.skills['神秘学'] === 47 && C.derivedNum(s.derived, 'san') === 64, '《光明篇》：SAN 检定成功扣 1（65→64），神秘学 40→47')
  check(drain() === 0, '随机数耗尽')
  await expectThrow(call('coc_magic', { action: 'read', book: 'book-045', mode: 'full', languageSkill: '英语' }), '没有精读规则', '神秘学书不可精读')
  check(drain() === 0, '无随机数')

  // 语言缺失 → 报错；指定语言技能可读；auto 跳过检定
  reset()
  await expectThrow(call('coc_magic', { action: 'read', book: 'book-021' }), '无法自动确定', '没有阿拉伯语技能时明确报错')
  check(drain() === 0, '无随机数')
  pushD100(20); pushDie(6, 1)
  v = await call('coc_magic', { action: 'read', book: 'book-016', languageSkill: '英语' })
  s = load()
  check(v.data.success === true && s.skills['克苏鲁神话'] === 1 && C.derivedNum(s.derived, 'san') === 64, '《致夏盖的安魂弥撒》用英语检定：CMI +1、SAN −1D6=1')
  check(drain() === 0, '随机数耗尽')
  reset()
  pushDie(10, 1)
  v = await call('coc_magic', { action: 'read', book: 'book-014', auto: true })
  check(v.data.success === true && load().skills['克苏鲁神话'] === 3, 'auto:true 跳过语言检定：格哈恩残篇 CMI +3')
  check(drain() === 0, '随机数耗尽')
  await expectThrow(call('coc_magic', { action: 'read', book: 'book-026' }), '没有可用于阅读', '《死灵之书》史话不可阅读')
}

console.log('\n== 4. 学习 / 重新学习 ==')
{
  reset()
  // 泛读《伊波恩之书》英文版：英语成功 + 2D4 SAN=2
  pushD100(20); pushDie(4, 1); pushDie(4, 1)
  let v = await call('coc_magic', { action: 'read', book: 'book-003' })
  let s = load()
  check(v.data.success === true && s.skills['克苏鲁神话'] === 3 && C.derivedNum(s.derived, 'san') === 63, '泛读《伊波恩之书》：CMI +3，SAN 65→63')

  await expectThrow(call('coc_magic', { action: 'learn', spell: '记忆模糊术', source: 'book', book: 'book-003' }), '似乎没有', '书里没有记载的法术不能从该书学习')
  check(drain() === 0, '无随机数')
  // 用困难 INT 检定从书里学会《拉莱耶造雾术》
  pushD100(30)
  v = await call('coc_magic', { action: 'learn', spell: '拉莱耶造雾术', source: 'book', book: 'book-003' })
  s = load()
  check(v.data.success === true && s.magic.spells['spell-051'].learned === true && s.magic.spells['spell-051'].fromBook === '《伊波恩之书》', '从《伊波恩之书》学会拉莱耶造雾术')
  check(drain() === 0, '随机数耗尽')
  v = await call('coc_magic', { action: 'learn', spell: '拉莱耶造雾术', source: 'book', book: 'book-003' })
  check(v.data.alreadyLearned === true, '已学法术不重复学')

  // 一对一教学
  pushD100(30)
  v = await call('coc_magic', { action: 'learn', spell: '记忆模糊术', source: 'teacher' })
  check(v.data.success === true && load().magic.spells['spell-023'].learned === true, '教师教学成功（困难 INT 30 ≤ 40）')
  // 学习失败 + 孤注一掷失败（KP 裁定 3 点 SAN）
  pushD100(60)
  v = await call('coc_magic', { action: 'learn', spell: '深渊之息', source: 'teacher' })
  check(v.data.success === false && load().magic.spells['spell-009']?.learned !== true, '学习失败（60 > 40）')
  pushD100(60)
  v = await call('coc_magic', { action: 'learn', spell: '深渊之息', source: 'teacher', push: true, pushSanLoss: 3 })
  check(v.data.success === false && C.derivedNum(load().derived, 'san') === 60, '孤注一掷学习失败：额外 SAN −3（63→60）')
  check(drain() === 0, '随机数耗尽')
  await expectThrow(call('coc_magic', { action: 'learn', spell: '请神术与送神术' }), '分类/总述', '分类条目不可学')
}

console.log('\n== 5. 施放法术：首次失败 → 孤注一掷 → 掌握 / 反噬 ==')
{
  reset()
  await expectThrow(call('coc_magic', { action: 'cast', spell: '记忆模糊术' }), '尚未学会', '未学不能施放')
  pushD100(30)
  await call('coc_magic', { action: 'learn', spell: '记忆模糊术', source: 'teacher' })
  check(load().magic.spells['spell-023'].learned === true, '已学会记忆模糊术')

  // 首次施放失败（困难 POW 65 → 32；roll 50 失败）；消耗 1D6 MP=4、1D2 SAN=1
  pushDie(6, 4); pushDie(2, 1); pushD100(50)
  let v = await call('coc_magic', { action: 'cast', spell: '记忆模糊术' })
  let s = load()
  check(v.data.success === false && s.magic.spells['spell-023'].failedAttempts === 1, '首次施放失败：failedAttempts=1')
  check(C.derivedNum(s.derived, 'mp') === 9 && C.derivedNum(s.derived, 'san') === 64, '失败仍支付消耗：MP 13→9，SAN 65→64')
  check(drain() === 0, '随机数耗尽')
  await expectThrow(call('coc_magic', { action: 'cast', spell: '记忆模糊术' }), '必须孤注一掷', '失败后下次必须孤注一掷')
  check(drain() === 0, '无随机数')


  // 孤注一掷：失败（50 > 32），支付基础消耗 MP 1D6=2（9→7）、SAN 1D2=2（64→62），
  // 额外 ×3：MP 3D6=3（7→4）、SAN 3D2=3（62→59），副作用 1D8=8
  pushDie(6, 2); pushDie(2, 2); pushD100(50)
  pushDie(6, 1); pushDie(6, 1); pushDie(6, 1)
  pushDie(2, 1); pushDie(2, 1); pushDie(2, 1)
  v = await call('coc_magic', { action: 'cast', spell: '记忆模糊术', push: true, multiplier: 3, sideEffectRoll: 8 })
  s = load()
  check(v.data.pushFailed === true && v.data.success === true && v.data.mastered === true, '孤注一掷失败：法术仍生效并视为掌握')
  check(v.data.extraMultiplier === 3 && v.data.sideEffect.roll === 8 && v.text.includes('意外召唤出了神话怪物'), '反噬 ×3，副作用 1D8=8')
  check(C.derivedNum(s.derived, 'mp') === 4 && C.derivedNum(s.derived, 'san') === 59, '消耗后 MP 4、SAN 59')
  check(s.magic.spells['spell-023'].mastered === true && s.magic.spells['spell-023'].failedAttempts === 0, '已掌握，failedAttempts 清零')
  check(drain() === 0, '随机数耗尽')

  // 已掌握施放：免检定；把 MP 压到 1，MP 消耗 1D6=5 → 溢出 4 点扣 HP（10→6），SAN 1D2=1（59→58）
  s = load(); s.derived.mp.current = 1; C.persistSheet(s)
  pushDie(6, 5); pushDie(2, 1)
  v = await call('coc_magic', { action: 'cast', spell: '记忆模糊术' })
  s = load()
  check(v.data.mastered === true && v.data.paid.mp === 5 && v.data.paid.hpOverflow === 4, '已掌握免检定；MP 不足 4 点从 HP 溢出扣除')
  check(C.derivedNum(s.derived, 'mp') === 0 && C.derivedNum(s.derived, 'hp') === 6 && C.derivedNum(s.derived, 'san') === 58, 'MP 0，HP 10→6，SAN 59→58')
  check(drain() === 0, '随机数耗尽')

  // 重新学习：重置首次施放失败状态
  s = load(); s.magic.spells['spell-023'].mastered = false; s.magic.spells['spell-023'].failedAttempts = 1; C.persistSheet(s)
  pushD100(30)
  v = await call('coc_magic', { action: 'relearn', spell: '记忆模糊术' })
  s = load()
  check(v.data.success === true && s.magic.spells['spell-023'].failedAttempts === 0, '重新学习成功：failedAttempts 0')
  check(drain() === 0, '随机数耗尽')

  // 不死者/不信者不能施放
  s = load(); s.conditions = { dead: true }; C.persistSheet(s)
  await expectThrow(call('coc_magic', { action: 'cast', spell: '记忆模糊术' }), '已经死亡', '死亡角色不能施放')
  s = load(); delete s.conditions; s.magic.believer = false; C.persistSheet(s)
  await expectThrow(call('coc_magic', { action: 'cast', spell: '记忆模糊术' }), '不信者', '不信者不能施放')
  check(drain() === 0, '无随机数')
}

console.log('\n== 6. 魔法值回复 / POW 成长 / 9.4 自发用法 ==')
{
  reset()
  let s = load(); s.derived.mp.current = 1; C.persistSheet(s)
  let v = await call('coc_magic', { action: 'recover', hours: 5 })
  s = load()
  check(v.data.perHour === 1 && v.data.after === 6 && C.derivedNum(s.derived, 'mp') === 6, '5 小时回复 5 点：MP 1→6（每小时 1 点）')
  check(drain() === 0, '无随机数')

  reset()
  await expectThrow(call('coc_magic', { action: 'powGrowth' }), '没有可用的 POW 成长检定机会', '无机会时 POW 成长报错')
  pushD100(99); pushDie(10, 7)
  v = await call('coc_magic', { action: 'powGrowth', lucky: true })
  s = load()
  check(v.data.success === true && v.data.gain === 7 && s.attributes.POW === 72 && MG.maxMp(s) === 14 && C.derivedNum(s.derived, 'san') === 65, 'POW 成长：99≥96 → +1D10=7 → POW 72，最大 MP 14，SAN 不变')
  check(drain() === 0, '随机数耗尽')

  // 施法 POW 对抗胜出记录（powWon）
  reset({ mythos: 10 })
  pushD100(30)
  await call('coc_magic', { action: 'learn', spell: '记忆模糊术', source: 'teacher' })
  pushDie(6, 3); pushDie(2, 1)
  v = await call('coc_magic', { action: 'cast', spell: '记忆模糊术', auto: true, powWon: true })
  s = load()
  check(v.data.success === true && s.magic.powChances === 1, 'powWon:true → 记录 1 次 POW 成长机会')
  check(drain() === 0, '随机数耗尽')

  // 9.4 自发用法
  reset({ mythos: 20 })
  await expectThrow(call('coc_magic', { action: 'spontaneous', intent: '令烛火熄灭' }), 'KP 必须决定', '缺少 mpCost/sanCost 报错')
  pushD100(10)
  v = await call('coc_magic', { action: 'spontaneous', intent: '令烛火熄灭', mpCost: 3, sanCost: 1 })
  s = load()
  check(v.data.success === true && C.derivedNum(s.derived, 'mp') === 10 && C.derivedNum(s.derived, 'san') === 64, '自发用法普通检定成功：MP 13→10、SAN 65→64')
  check(drain() === 0, '随机数耗尽')

  pushD100(15); pushD100(80)
  v = await call('coc_magic', { action: 'spontaneous', intent: '影响目标', mpCost: 1, sanCost: 1, targetPOW: 50 })
  s = load()
  check(v.data.check.kind === 'opposed' && v.data.success === true && C.derivedNum(s.derived, 'mp') === 9 && C.derivedNum(s.derived, 'san') === 63, '对抗目标 POW：15≤20 胜、目标 80>50 败 → 成功并支付 MP 1、SAN 1')
  check(drain() === 0, '随机数耗尽')

  // 自发用法孤注一掷失败：基础消耗 MP 2、SAN 1；×2 额外 MP 4、SAN 2，副作用 1D8=1
  reset({ mythos: 20 })
  pushD100(90)
  v = await call('coc_magic', { action: 'spontaneous', intent: '危险尝试', mpCost: 2, sanCost: 1, push: true, multiplier: 2, sideEffectRoll: 1 })
  s = load()
  check(v.data.success === false && v.data.sideEffect.roll === 1 && v.text.includes('视野模糊'), '孤注一掷失败：1D8=1 视野模糊')
  check(C.derivedNum(s.derived, 'mp') === 7 && C.derivedNum(s.derived, 'san') === 62, 'MP 13−2−4=7，SAN 65−1−2=62')
  check(drain() === 0, '随机数耗尽')

  // 状态文本
  v = await call('coc_magic', { action: 'status' })
  check(v.text.includes('POW 70') === false && v.text.includes('调查员：沈砚秋') && v.text.includes('不信者') === false, 'status 文本包含角色信息')
}
Math.random = realRandom
console.log('\n' + (failures ? `FAILED: ${failures} 项失败` : 'ALL PASS'))
try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch {}
process.exit(failures ? 1 : 0)
