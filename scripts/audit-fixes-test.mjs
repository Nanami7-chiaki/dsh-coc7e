// audit-fixes-test.mjs — 审计报告第一批修复的回归测试（离线，不启动 DSH）。
// 覆盖：slug/deleteModule/mergeSheet、d100Detail 净奖惩抵消、伤害状态词、战斗轮结束推送时钟、
// 追逐伤害写回角色卡状态、魔法消耗实际支付/反噬强制扣 SAN、AI 审查重试保留已有审查记录。
// 用法：node scripts/audit-fixes-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-auditfix-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const CB = await import('../lib/combat.js')
const CH = await import('../lib/chase.js')
const R = await import('../lib/reviewer.js')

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
const realRandom = Math.random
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
function drain() { const n = queue.length; queue = []; return n }
function noRandomLeft(label) {
  check(queue.length === 0, `${label}（随机数用完）`)
  queue = []
}

/* ---------- 工具装载（带工作区上下文） ---------- */
const WS = path.join(tmpHome, 'ws-auditfix')
fs.mkdirSync(WS, { recursive: true })
const tools = new Map()
C.ensureDirs()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: () => WS },
}
const names = I.registerTools(ctx)
check(names.length === 35 && names.includes('coc_brief'), '35 tools registered')
const SESSION = { id: 'auditfix-session', header: { cwd: WS } }
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, { agent: { session: SESSION } })
}
const stage = (fn) => C.withWorkspace(WS, fn, SESSION.id)
const loadStaged = (name) => stage(() => C.loadSheet(name))
const stagedSheet = (name) => JSON.parse(fs.readFileSync(path.join(WS, '.coc7e', 'sessions', SESSION.id, 'sheets', `${C.slug(name)}.json`), 'utf8'))

function pcSheet(name, over = {}) {
  return {
    name, occupation: '记者', age: 30, era: '1920s', gender: '女',
    attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70 },
    derived: { hp: { current: 12, max: 12 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 },
    skills: { '格斗(斗殴)': 60, '射击(手枪)': 50, '闪避': 40, '急救': 50, '医学': 40, '侦查': 55, '运动': 50, '汽车驾驶': 60, '克苏鲁神话': 0 },
    weapons: [], items: [], background: {},
    ...over,
  }
}

console.log('\n== 1. slug / deleteModule / mergeSheet ==')
{
  check(C.slug('..') === 'untitled' && C.slug('.') === 'untitled' && C.slug(' . . ') === 'untitled', 'slug：纯点号/空白名称回退 untitled')
  check(C.slug('./foo') === 'foo' && C.slug('../bar') === 'bar', 'slug：带路径前缀的点号被清理')
  check(C.slug('死者的顿足舞') === '死者的顿足舞', 'slug：正常中文名保留')
  await expectThrow(() => C.deleteModule('..'), '非法模组名', 'deleteModule 拒绝 ..')
  await expectThrow(() => C.deleteModule('.'), '非法模组名', 'deleteModule 拒绝 .')
  await expectThrow(() => C.deleteModule(''), '非法模组名', 'deleteModule 拒绝空名')
  await expectThrow(() => C.deleteModule('../escape'), '模组不存在', 'deleteModule 的路径穿越被 slug+边界校验挡住')
  check(fs.existsSync(C.DIRS.modules), 'modules 目录未被删除')
  const dir = path.join(C.DIRS.modules, 'afix-drop')
  fs.mkdirSync(dir, { recursive: true })
  C.deleteModule('afix-drop')
  check(!fs.existsSync(dir), 'deleteModule 正常删除指定模组')

  const base = pcSheet('合并测试')
  const merged = C.mergeSheet(base, { derived: { hp: { current: 7 } }, skills: { 聆听: 40 }, items: [{ name: '手电' }], attributes: { DEX: 80 } })
  check(merged.derived.hp.current === 7 && merged.derived.hp.max === 12, 'mergeSheet：derived.hp 深合并保留 max')
  check(merged.derived.san.current === 65 && merged.derived.mp.current === 13, 'mergeSheet：未改动的 derived 保留')
  check(merged.skills['侦查'] === 55 && merged.skills['聆听'] === 40, 'mergeSheet：skills 合并新增')
  check(merged.attributes.DEX === 80 && merged.attributes.STR === 50, 'mergeSheet：attributes 合并保留其它')
  check(merged.items.length === 1 && merged.items[0].name === '手电', 'mergeSheet：items 数组整体替换')
  check(base.derived.hp.current === 12 && base.skills['聆听'] === undefined && base.items.length === 0, 'mergeSheet：不修改原对象')
  await expectThrow(() => C.mergeSheet(base, { skills: { 侦查: '70' } }), '0–999', 'mergeSheet 拒绝字符串技能值')
  await expectThrow(() => C.mergeSheet(base, { attributes: { STR: -1 } }), '0–999', 'mergeSheet 拒绝负数属性')
  await expectThrow(() => C.mergeSheet(base, { derived: { hp: { current: -1 } } }), '非负', 'mergeSheet 拒绝负数 HP')
  await expectThrow(() => C.mergeSheet(base, { items: '手电' }), '数组', 'mergeSheet 拒绝非数组 items')
  await expectThrow(() => C.mergeSheet(base, null), 'JSON 对象', 'mergeSheet 拒绝 null patch')
  await expectThrow(() => C.mergeSheet(base, []), 'JSON 对象', 'mergeSheet 拒绝数组 patch')
}

console.log('\n== 2. d100Detail 净奖惩抵消与成长标记 ==')
{
  pushD100(37)
  const a = C.d100Detail({ bonus: 1, penalty: 1 })
  check(a.roll === 37 && a.net === 0 && a.values.length === 1 && drain() === 0, 'bonus1+penalty1：抵消为普通 d100（只耗 1 组骰）')
  pushDie(10, 10); pushDie(10, 2); pushDie(10, 3)
  const b = C.d100Detail({ bonus: 2, penalty: 1 })
  check(b.roll === 20 && b.net === 1 && b.values.length === 2 && b.values.includes(30) && drain() === 0, 'bonus2+penalty1：净 1 奖励骰取小（共享个位骰）')
  pushDie(10, 10); pushDie(10, 2); pushDie(10, 3)
  const c = C.d100Detail({ bonus: 1, penalty: 2 })
  check(c.roll === 30 && c.net === -1 && c.values.length === 2 && drain() === 0, 'bonus1+penalty2：净 1 惩罚骰取大（共享个位骰）')
  pushDie(10, 10); pushDie(10, 2); pushDie(10, 3); pushDie(10, 1)
  const d = C.d100Detail({ bonus: 1, penalty: 5 })
  check(d.net === -2 && d.values.length === 3 && d.roll === 30 && drain() === 0, 'bonus1+penalty5：惩罚骰封顶 3，净 2 取大')
  pushD100(37)
  const e = C.d100Detail({ bonus: 3, penalty: 3 })
  check(e.roll === 37 && e.net === 0 && e.values.length === 1 && drain() === 0, 'bonus3+penalty3：完全抵消')

  stage(() => C.persistSheet(pcSheet('成长测试员')))
  pushD100(30)
  const r1 = await call('coc_check', { skill: '侦查', bonus: 1, penalty: 1 })
  check(r1.data.result === '困难成功' || r1.data.ok === true, '侦查 55 掷 30：成功')
  check(r1.data.growthMarked === '侦查' && r1.data.growthAdded === true, '奖励骰与惩罚骰抵消（净 0）：成功仍标记成长')
  check(drain() === 0, '随机数用完')
  pushD100(30); pushDie(10, 5)
  const r2 = await call('coc_check', { skill: '侦查', bonus: 1 })
  check(r2.data.growthAdded === false && r2.data.growthBlocked === undefined, '净奖励骰：不获得成长标记（growthAdded=false）')
  check(drain() === 0, '随机数用完')
}

console.log('\n== 3. 伤害状态词（燃烧/眩晕/晕眩）与全武器解析 ==')
{
  check(CB.damageStatuses('1D6+燃烧').join(',') === '燃烧', 'damageStatuses：1D6+燃烧 识别燃烧')
  check(CB.damageStatuses('1D3+晕眩').join(',') === '晕眩', 'damageStatuses：1D3+晕眩 识别晕眩')
  check(CB.damageStatuses('2D8+眩晕').join(',') === '眩晕', 'damageStatuses：2D8+眩晕 识别眩晕')
  check(CB.damageStatuses('1D10+1D3燃烧').includes('燃烧'), 'damageStatuses：1D10+1D3燃烧')
  for (const expr of ['1D6+燃烧', '2D8+眩晕', '1D3+晕眩', '2D6+燃烧', '1D10+1D3燃烧']) {
    let ok = false
    try { const t = CB.parseDamageTokens(expr); ok = t.length > 0 } catch {}
    check(ok, `parseDamageTokens：${expr} 可解析`)
  }
  pushDie(6, 4)
  const r1 = CB.rollDamage('1D6+燃烧')
  check(r1.total === 4 && r1.statuses.includes('燃烧') && drain() === 0, 'rollDamage：1D6+燃烧 4 点 + 燃烧状态')
  pushDie(10, 5); pushDie(3, 2)
  const r2 = CB.rollDamage('1D10+1D3燃烧')
  check(r2.total === 7 && r2.statuses.includes('燃烧') && drain() === 0, 'rollDamage：1D10+1D3燃烧 合计 7 + 燃烧状态')
  const r3 = CB.rollDamage('晕眩')
  check(r3.total === 0 && r3.statuses.includes('晕眩') && drain() === 0, 'rollDamage：纯晕眩 0 伤害 + 状态')
  const w = JSON.parse(fs.readFileSync(new URL('../data/tables/weapons.json', import.meta.url), 'utf8'))
  let total = 0; const bad = []
  for (const sec of w.sections ?? []) for (const row of sec.rows ?? sec.weapons ?? []) {
    total++
    try {
      const d = row.damage ?? ''
      const sp = CB.splitDamageBands(d)
      if (sp.bands.length) for (const b of sp.bands) CB.parseDamageTokens(b)
    } catch (e) { bad.push(`${row.name}(${row.damage}): ${e.message}`) }
  }
  check(total === 104 && bad.length === 0, `全部 ${total} 件武器伤害表达式均可解析${bad.length ? '：' + bad.join('; ') : ''}`)
}

console.log('\n== 4. coc_combat next 结束轮返回 endedRound 并只在轮末推进时钟 ==')
{
  await call('coc_time', { action: 'set', campaign: 'afixcb', at: '1926-05-01 20:00:00' })
  stage(() => C.persistSheet(pcSheet('战斗测试员')))
  const npcA = { name: '甲', hp: 10, dex: 60, con: 50, str: 50, siz: 50, skills: { '格斗(斗殴)': 40 } }
  const npcB = { name: '乙', hp: 10, dex: 50, con: 50, str: 50, siz: 50, skills: { '格斗(斗殴)': 40 } }
  const st = await call('coc_combat', { action: 'start', campaign: 'afixcb', combatants: ['战斗测试员', npcA, npcB] })
  check(st.data.round === 1 && st.data.initiativeMode === 'dex' && st.text.includes('战斗测试员'), '战斗开始：第 1 轮，按 DEX 先攻')
  let n = await call('coc_combat', { action: 'next', campaign: 'afixcb' })
  check(n.data.endedRound === false && n.data.turn === 1, 'next 1：轮中途 endedRound=false')
  let t = await call('coc_time', { action: 'status', campaign: 'afixcb' })
  check(t.data.at === '1926-05-01T20:00:00', '轮中途不推进战斗时钟')
  n = await call('coc_combat', { action: 'next', campaign: 'afixcb' })
  check(n.data.endedRound === false && n.data.turn === 2, 'next 2：轮中途 endedRound=false')
  n = await call('coc_combat', { action: 'next', campaign: 'afixcb' })
  check(n.data.endedRound === true && n.data.round === 2 && n.data.turn === 0, 'next 3：一轮结束 endedRound=true 回到第 2 轮')
  check(n.text.includes('战斗轮结束，游戏时间自动推进 10 秒'), '文本提示自动推进 10 秒')
  t = await call('coc_time', { action: 'status', campaign: 'afixcb' })
  check(t.data.at === '1926-05-01T20:00:10', '一轮结束推进时钟 10 秒（20:00:00 → 20:00:10）')
  await call('coc_combat', { action: 'end', campaign: 'afixcb' })

  // 无时钟的战役：轮末不报错、不推进
  const st2 = await call('coc_combat', { action: 'start', campaign: 'afixcb-noclock', combatants: [{ name: '丙', hp: 8, dex: 70, skills: { '格斗(斗殴)': 30 } }, { name: '丁', hp: 8, dex: 60, skills: { '格斗(斗殴)': 30 } }] })
  check(st2.data.round === 1, '无时钟战役开始')
  await call('coc_combat', { action: 'next', campaign: 'afixcb-noclock' })
  const n2 = await call('coc_combat', { action: 'next', campaign: 'afixcb-noclock' })
  check(n2.data.endedRound === true && !n2.text.includes('游戏时间自动推进'), '无时钟战役：轮末 endedRound=true 但不推进、不报错')
}

console.log('\n== 5. 追逐伤害写回角色卡（条件/HP）与载具乘客同步 ==')
{
  const npc = (name, over = {}) => ({ name, mov: 8, dex: 60, con: 60, str: 50, siz: 50, skills: { 运动: 50, 闪避: 40 }, ...over })
  stage(() => C.persistSheet(pcSheet('追逐测试员')))
  pushD100(10); pushD100(20)
  const ch = stage(() => CH.startChase({
    campaign: 'afixch', startGap: 1, locations: ['A', 'B', 'C'],
    fleeing: [{ sheet: '追逐测试员', speedResult: '成功' }],
    pursuers: [npc('追', { mov: 8, dex: 60, speedResult: '成功' })],
    hazards: [{ gap: 3, name: '湿滑地面', skills: ['运动'], difficulty: 'regular', damage: '1D6' }],
  }))
  check(ch.started && ch.chase.order[0] === '追逐测试员' && ch.chase.order.length === 2, '追逐开场：角色卡参战，DEX 70 先手')
  noRandomLeft('追逐开场')
  // 运动 50，掷 96 失败（无奖励骰）→ 失 1 AP；伤害 1D6=6 → HP 12→6，触发重伤（≥max/2）并倒地；体质 d100=01 成功不昏迷
  pushDie(6, 6); pushDie(10, 1); pushDie(10, 10)
  const mv = stage(() => CH.moveParticipant({ campaign: 'afixch', name: '追逐测试员', skill: '运动', roll: 96, apLoss: 1, damage: '1D6' }))
  check(mv.entry.check.ok === false && mv.entry.apLoss === 1, '险境失败：失 1 AP')
  check(mv.entry.damage && mv.entry.damage.amount === 6 && mv.entry.damage.hpBefore === 12 && mv.entry.damage.hpAfter === 6, '险境伤害 6：HP 12→6')
  check(mv.entry.damage.conditions?.majorWound === true && mv.entry.damage.conditions?.prone === true, 'HP 减半触发重伤+倒地条件')
  check(mv.lines.join('\n').includes('单次伤害 ≥ 最大耐久值一半 → 重伤'), '结算文本含重伤说明')
  noRandomLeft('险境伤害与体质检定')
  const s1 = stagedSheet('追逐测试员')
  check(s1.derived.hp.current === 6 && s1.derived.hp.max === 12, '工作区暂存角色卡 HP 已写回 6/12')
  check(s1.conditions?.majorWound === true && s1.conditions?.prone === true && !s1.conditions?.unconscious, '工作区暂存角色卡 conditions 已同步（重伤/倒地/未昏迷）')
  check(!fs.existsSync(path.join(C.DIRS.sheets, '追逐测试员.json')), '暂存模式下不写 profile-data 的 sheets')
  stage(() => CH.endChase({ campaign: 'afixch' }))

  // 载具事故：中度 1D6=5 → 体格 5→0 报废（无 AP 损失骰）；乘客受到 5 点伤害且写回角色卡
  stage(() => C.persistSheet(pcSheet('乘客测试员', { derived: { hp: { current: 12, max: 12 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 }, skills: { 汽车驾驶: 60, 运动: 50, '格斗(斗殴)': 50 } })))
  pushD100(10); pushD100(20)
  const veh = stage(() => CH.startChase({
    campaign: 'afixacc', startGap: 1, locations: ['A', 'B', 'C'],
    fleeing: [npc('逃', { mov: 8, dex: 60, speedResult: '成功' })],
    pursuers: [{ name: '车', vehicle: '标准轿车', driver: '乘客测试员', speedResult: '成功' }],
  }))
  check(veh.started && veh.chase.participants.find((p) => p.name === '车')?.passengers?.[0]?.name === '乘客测试员', '载具开场：驾驶员成为乘客')
  noRandomLeft('载具开场')
  pushDie(6, 5)
  const acc = stage(() => CH.applyAccidentByName({ campaign: 'afixacc', name: '车', accident: '中度' }))
  check(acc.result.buildLoss === 5 && acc.result.wrecked === true, '中度事故 5 点：载具体格 5→0 报废')
  check(acc.result.passengers?.[0]?.hpBefore === 12 && acc.result.passengers?.[0]?.hp === 9, '乘客受到 5 点伤害，护甲 2 后实伤 3：HP 12→9')
  check(acc.chase.status === 'ended' && acc.chase.result.includes('追逐方全部失去行动能力'), '追逐方全灭自动结束')
  noRandomLeft('事故结算')
  const s2 = stagedSheet('乘客测试员')
  check(s2.derived.hp.current === 9 && s2.derived.hp.max === 12, '乘客工作区暂存角色卡 HP 已同步 9/12')
  check(s2.conditions?.majorWound !== true, '5 点伤害未达重伤阈值，无重伤条件')
}

console.log('\n== 6. 魔法消耗：实际支付记录、发作期 base 跳过与孤注反噬强制扣 SAN ==')
{
  const sheet = pcSheet('魔法测试员', { attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70 }, skills: { 英语: 45, '母语（中文）': 85, 神秘学: 40, 克苏鲁神话: 0 } })
  stage(() => C.persistSheet(sheet))
  pushD100(30)
  const lr = await call('coc_magic', { action: 'learn', spell: '记忆模糊术', source: 'teacher' })
  check(lr.data.success === true, '学会记忆模糊术')
  check(drain() === 0, '学习随机数用完')
  // 置为疯狂发作期（bout）
  stage(() => {
    const s = C.loadSheet('魔法测试员').sheet
    s.madness = s.madness ?? {}
    s.madness.phase = 'bout'
    s.madness.type = 'temporary'
    s.madness.bout = s.madness.bout ?? { roll: 7, name: '逃跑', rounds: 1 }
    C.persistSheet(s)
  })
  // 首次施放：困难 POW(32)，掷 50 失败；消耗 1D6 MP=4、1D2 SAN=1（发作期 base 理智损失被跳过）
  pushDie(6, 4); pushDie(2, 1); pushD100(50)
  const c1 = await call('coc_magic', { action: 'cast', spell: '记忆模糊术' })
  check(c1.data.success === false, '首次施放失败')
  check(c1.data.paidBase && c1.data.paidBase.sanPlanned === 1 && c1.data.paidBase.san === 0 && c1.data.paidBase.sanSkipped === 'in-bout-immunity', '发作期 base 支付：SAN 计划 1 实际 0（记录跳过原因）')
  check(c1.data.payments?.length === 1 && c1.data.payments[0].tag === 'base' && c1.data.payments[0].san === 0, 'payments 记录 base 实际支付')
  check(c1.data.mp === 9, 'MP 13→9（只扣实际 MP 消耗）')
  check(drain() === 0, '首次施放随机数用完')
  let s = stagedSheet('魔法测试员')
  check(s.derived.san.current === 65, '发作期 base 未扣 SAN（仍 65）')

  // 孤注一掷：基础 1D6 MP=2、1D2 SAN=2（仍发作期 → 跳过）；额外 ×3：MP 3D6=3、SAN 3D2=3（反噬强制扣）；施法检定 50 失败
  pushDie(6, 2); pushDie(2, 2); pushD100(50)
  pushDice(6, 1, 1, 1); pushDice(2, 1, 1, 1)
  const c2 = await call('coc_magic', { action: 'cast', spell: '记忆模糊术', push: true, multiplier: 3, sideEffectRoll: 8 })
  check(c2.data.pushFailed === true && c2.data.extraMultiplier === 3, '孤注一掷失败 ×3 反噬')
  check(c2.data.paidBase && c2.data.paidBase.san === 0, '孤注基础 SAN 仍因发作期跳过')
  check(c2.data.paidExtra && c2.data.paidExtra.san === 3 && c2.data.paidExtra.sanPlanned === 3, '反噬 SAN 强制实际扣除 3（paidExtra.san=3）')
  check(c2.data.payments?.length === 2 && c2.data.payments[0].tag === 'base' && c2.data.payments[1].tag === 'extra', 'payments 分别记录 base 与 extra')
  s = stagedSheet('魔法测试员')
  check(s.derived.san.current === 62, 'SAN 65→62（仅反噬 3 点实际扣除）')
  check(C.derivedNum(s.derived, 'mp') === 4 && s.derived.hp.current === 12, 'MP 9→4（基础 2 + 反噬 3），HP 未溢出')
  check(drain() === 0, '孤注随机数用完')
}

console.log('\n== 7. AI 审查重试保留 review/ 记录与进度 ==')
{
  const id = 'afix-review'
  const dir = path.join(C.DIRS.modules, id)
  fs.mkdirSync(path.join(dir, 'parts'), { recursive: true })
  fs.mkdirSync(path.join(dir, 'review', 'before'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'module.md'), '## 第 1 页\n测试模组正文。\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'index.md'), '# 索引\n- part-01\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'parts', 'part-01.md'), '# part-01\n测试分卷。\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'review', 'part-01.md'), '# 审查记录 part-01\n原审查内容\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'review', 'before', 'part-01.md'), '原始备份内容\n', 'utf8')
  fs.writeFileSync(path.join(dir, 'review', 'report.md'), '# 旧审查报告\n', 'utf8')
  C.writeJson(path.join(dir, 'module.json'), {
    id, title: '审查保留测试', system: 'coc7e', importedAt: new Date().toISOString(),
    acts: [{ name: '第一幕', text: '测试' }],
    aiSplit: { count: 1, mode: 'ai', index: 'index.md', parts: [{ id: 'part-01', title: '卷一', from: 1, to: 1, pages: [1] }] },
    review: { status: 'error', reviewedParts: ['part-01'], changes: [{ part: 'part-01', note: '旧修改' }], summary: '旧摘要' },
  })
  const host = {
    get(name) {
      if (name === 'agents') return { create: async () => { throw new Error('mock-create-fail') } }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'mock' }) }
      return undefined
    },
  }
  const r = await R.startReview(host, id)
  check(r.started === false && String(r.error).includes('mock-create-fail'), 'startReview：会话创建失败返回错误')
  check(fs.existsSync(path.join(dir, 'review', 'part-01.md')) && fs.readFileSync(path.join(dir, 'review', 'part-01.md'), 'utf8').includes('原审查内容'), '重试不删除 review/part-01.md')
  check(fs.existsSync(path.join(dir, 'review', 'before', 'part-01.md')), '重试不删除 review/before/ 备份')
  check(fs.existsSync(path.join(dir, 'review', 'report.md')), '重试不删除 review/report.md')
  const meta = C.readJson(path.join(dir, 'module.json'))
  check(meta.review.status === 'error' && meta.review.reviewedParts.includes('part-01'), 'meta.review.reviewedParts 保留已完成分卷')
  check(meta.review.changes?.length === 1 && meta.review.summary === '旧摘要', 'meta.review.changes/summary 保留')
  check(meta.review.resumed === true, 'meta.review.resumed=true（续审标记）')
  check(String(meta.review.error).includes('AI 审查会话创建失败'), '错误信息含失败原因')
}

Math.random = realRandom
fs.rmSync(tmpHome, { recursive: true, force: true })
console.log(failures ? `\n✗ ${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
