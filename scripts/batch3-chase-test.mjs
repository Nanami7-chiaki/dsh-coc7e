// batch3-chase-test.mjs — 审计第三批追逐修复回归测试（离线，不启动 DSH）。
// 覆盖：#15f 追逐事故对乘客先扣护甲并返回 raw/armor/dealt；#15g 障碍 difficulty 口径统一；
// #11（追逐部分）角色卡参战者成功技能检定写成长标记并持久化（含工作区暂存/工具上下文）。
// 用法：node scripts/batch3-chase-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-batch3-chase-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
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
function pushD100(roll) {
  const r = Math.max(1, Math.min(100, roll))
  const units = r % 10
  const tens = Math.floor(r / 10) % 10
  pushDie(10, units === 0 ? 10 : units)
  pushDie(10, tens === 0 ? 10 : tens)
}
function noRandomLeft(label) {
  check(queue.length === 0, `${label}（随机数用完）`)
  queue = []
}

/* ---------- 工具装载与工作区暂存上下文 ---------- */
C.ensureDirs()
const WS = path.join(tmpHome, 'ws')
fs.mkdirSync(WS, { recursive: true })
const tools = new Map()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: () => WS },
}
const names = I.registerTools(ctx)
check(names.includes('coc_chase'), 'coc_chase 工具已注册')
const SESSION = { id: 'b3chase', header: { cwd: WS } }
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, { agent: { session: SESSION } })
}
const stage = (fn) => C.withWorkspace(WS, fn, SESSION.id)
const stagedSheet = (name) => {
  const f = stage(() => C.findSheetFile(name))
  return f ? C.readJson(f, null) : null
}
const freshSheet = (name, over = {}) => ({
  name,
  occupation: '记者',
  age: 30,
  era: '1920s',
  attributes: { STR: 60, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70 },
  derived: { hp: { current: 12, max: 12 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 },
  skills: { 运动: 50, 汽车驾驶: 60, 侦查: 55, 跳跃: 50, 力量: 60 },
  weapons: [],
  items: [],
  background: {},
  ...over,
})
const persist = (name, over = {}) => stage(() => { C.persistSheet(freshSheet(name, over)); return C.findSheetFile(name) })
const setActiveOther = () => stage(() => { C.persistSheet(freshSheet('成长旁观', { skills: { 侦查: 60 } })); return C.getActive()?.name })
const npc = (name, o = {}) => ({ name, mov: 8, dex: 60, speedResult: '成功', ...o })

/* ---------- #15g：障碍 difficulty 口径统一 ---------- */
console.log('\n[1] #15g 障碍 difficulty：passObstacle / breakObstacle 角色分支同一 fallback')
persist('难度测试员', { skills: { 运动: 50, 跳跃: 50, 力量: 60 } })
setActiveOther()
pushD100(10); pushD100(20)
const diffStart = stage(() => CH.startChase({
  campaign: 'b3-diff', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '难度测试员', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '高墙', durability: 30, skills: ['运动'], difficulty: 'hard' }],
}))
check(diffStart.started && diffStart.chase.obstacles[0].difficulty === 'hard', '困难障碍登记为 hard')
check(diffStart.text.includes('困难'), '状态/布置文本标注困难难度')
noRandomLeft('难度开场')
const passFail = stage(() => CH.passObstacle({ campaign: 'b3-diff', name: '难度测试员', roll: 40 }))
check(passFail.entry.check.difficulty === 'hard' && passFail.entry.check.difficultyLabel === '困难', 'passObstacle 沿用障碍困难难度')
check(passFail.entry.check.ok === false && passFail.chase.participants.find((p) => p.name === '难度测试员').position === 0, '困难障碍：常规成功的 40 视为失败、原地不动')
check(passFail.entry.growth?.added === false && passFail.entry.growth?.blocked === 'not-success', '失败检定不写成长标记')
const passOk = stage(() => CH.passObstacle({ campaign: 'b3-diff', name: '难度测试员', roll: 20 }))
check(passOk.entry.check.ok === true && passOk.entry.check.difficulty === 'hard', '困难障碍：20 ≤ 50/2 成功')
check(passOk.chase.participants.find((p) => p.name === '难度测试员').position === 1, '成功越障后抵达下一地点')
check(passOk.entry.growth?.added === true && passOk.entry.growth?.marked === '运动', 'passObstacle 成功写入运动成长标记')
check(passOk.lines.at(-1) === '成长标记：运动', '文本末尾提示成长标记')
check(stagedSheet('难度测试员').growthMarks?.includes('运动') === true, '成长标记已持久化到暂存角色卡')
noRandomLeft('passObstacle 困难')

// args.difficulty 优先于障碍自带难度（显式传 regular 时 40 为常规成功）
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-diff-override', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '难度测试员', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '高墙', durability: 30, skills: ['运动'], difficulty: 'hard' }],
}))
noRandomLeft('难度覆盖开场')
const passOverride = stage(() => CH.passObstacle({ campaign: 'b3-diff-override', name: '难度测试员', difficulty: 'regular', roll: 40 }))
check(passOverride.entry.check.difficulty === 'regular' && passOverride.entry.check.ok === true, 'passObstacle：args.difficulty 覆盖障碍 difficulty')
check(passOverride.entry.growth?.added === false && passOverride.entry.growth?.blocked === 'already', '同一技能已在 growthMarks 不重复写入')
check(stagedSheet('难度测试员').growthMarks.filter((m) => m === '运动').length === 1, '成长标记未重复')
noRandomLeft('passObstacle 覆盖')

// breakObstacle 角色分支：困难障碍 + 困难成功才生效
persist('破障测试员', { skills: { 运动: 50, 力量: 60 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-diff-br', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '破障测试员', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '硬木门', durability: 20, skills: ['运动'], difficulty: 'hard' }],
}))
noRandomLeft('破障开场')
const brFail = stage(() => CH.breakObstacle({ campaign: 'b3-diff-br', name: '破障测试员', skill: '运动', roll: 40, damage: '5' }))
check(brFail.entry.check.difficulty === 'hard' && brFail.entry.check.ok === false, 'breakObstacle 角色分支沿用障碍困难难度')
check(brFail.chase.obstacles[0].durability === 20, '困难失败：障碍耐久不变')
check(brFail.entry.growth?.added === false && brFail.entry.growth?.blocked === 'not-success', '破障失败不写成长标记')
const brOk = stage(() => CH.breakObstacle({ campaign: 'b3-diff-br', name: '破障测试员', skill: '运动', roll: 20, damage: '5' }))
check(brOk.entry.check.ok === true && brOk.chase.obstacles[0].durability === 15, 'breakObstacle：困难成功，5 点伤害 20→15')
check(brOk.entry.growth?.added === true && brOk.entry.growth?.marked === '运动', 'breakObstacle 成功写入运动成长标记')
check(brOk.lines.at(-1) === '成长标记：运动', '破障文本末尾提示成长标记')
check(stagedSheet('破障测试员').growthMarks?.includes('运动') === true, '破障成长标记已持久化')
noRandomLeft('breakObstacle 困难')

// 载具冲撞分支保持规则差异：不受障碍难度影响，文本说明
pushD100(10); pushD100(20)
const carDiff = stage(() => CH.startChase({
  campaign: 'b3-diff-car', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ name: '撞墙车', vehicle: '标准轿车', speedResult: '成功', dex: 70 }],
  obstacles: [{ gap: 2, name: '铁墙', durability: 50, difficulty: 'extreme' }],
}))
check(carDiff.started && carDiff.chase.obstacles[0].difficulty === 'extreme', '极难障碍登记为 extreme')
noRandomLeft('载具难度开场')
const carRam = stage(() => CH.breakObstacle({ campaign: 'b3-diff-car', name: '撞墙车', damage: '200' }))
check(carRam.entry.check === undefined && carRam.entry.growth === null && carRam.growth === null, '载具冲撞不进行技能检定、不写成长标记')
check(carRam.chase.obstacles[0].destroyed === true, '载具冲撞不受极难障碍难度影响，按伤害摧毁')
check(carRam.lines.some((l) => l.includes('不受障碍难度影响')) && carRam.lines.some((l) => l.includes('极难')), '载具冲撞文案说明难度差异')
noRandomLeft('载具冲撞难度')

/* ---------- #15f：事故乘客先扣护甲 ---------- */
console.log('\n[2] #15f 事故对乘客先做护甲减免，并返回 raw/armor/dealt 明细')
persist('事故司机', { derived: { hp: { current: 10, max: 10 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 }, skills: { 汽车驾驶: 60 } })
persist('事故乘客甲', { derived: { hp: { current: 12, max: 12 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 } })
setActiveOther()
pushD100(10); pushD100(20)
const accStart = stage(() => CH.startChase({
  campaign: 'b3-acc', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{
    name: '事故车', vehicle: '标准轿车', driver: '事故司机', speedResult: '成功',
    passengers: ['事故乘客甲', { name: '乘客丙', hp: 10, maxHp: 10 }, { name: '乘客丁', hp: 5, maxHp: 5, armor: 4 }, { name: '无卡乘客' }],
  }],
}))
const accVeh = accStart.chase.participants.find((p) => p.name === '事故车')
check(accStart.started && accVeh.armor === 2 && accVeh.passengers.length === 5, '标准轿车乘客护甲 2，共 5 名乘员')
check(accVeh.passengers.find((x) => x.name === '乘客丁')?.armor === 4, '乘客对象自带 armor 被保留')
noRandomLeft('事故开场')
pushDie(6, 5)
const acc = stage(() => CH.applyAccidentByName({ campaign: 'b3-acc', name: '事故车', accident: '中度' }))
const ap = (name) => acc.result.passengers.find((x) => x.name === name)
check(acc.result.buildLoss === 5 && acc.result.wrecked === true, '中度事故 5 点：载具体格 5→0 报废')
check(ap('事故司机')?.raw === 5 && ap('事故司机')?.armor === 2 && ap('事故司机')?.dealt === 3, '司机乘客：raw 5 / armor 2 / dealt 3')
check(ap('事故司机')?.hpBefore === 10 && ap('事故司机')?.hp === 7 && ap('事故司机')?.saved === true, '司机乘客 HP 10→7 并写回角色卡')
check(ap('事故乘客甲')?.raw === 5 && ap('事故乘客甲')?.armor === 2 && ap('事故乘客甲')?.dealt === 3 && ap('事故乘客甲')?.hpBefore === 12 && ap('事故乘客甲')?.hp === 9, '角色卡乘客：raw 5 / armor 2 / dealt 3，HP 12→9')
check(ap('乘客丙')?.raw === 5 && ap('乘客丙')?.armor === 2 && ap('乘客丙')?.dealt === 3 && ap('乘客丙')?.hpBefore === 10 && ap('乘客丙')?.hp === 7 && ap('乘客丙')?.saved === false, '无角色卡乘客：HP 10→7（写回内存条目）')
check(ap('乘客丁')?.raw === 5 && ap('乘客丁')?.armor === 4 && ap('乘客丁')?.dealt === 1 && ap('乘客丁')?.hpBefore === 5 && ap('乘客丁')?.hp === 4, '自带护甲 4 的乘客覆盖载具护甲：5−4=1，HP 5→4')
check(ap('无卡乘客')?.hp === null && ap('无卡乘客')?.raw === 5 && ap('无卡乘客')?.armor === 2 && ap('无卡乘客')?.dealt === 3, 'HP 未登记乘客同样给出 raw/armor/dealt 明细')
check(acc.lines.join('\n').includes('原始 5 / 护甲 2 / 实伤 3') && acc.lines.join('\n').includes('原始 5 / 护甲 4 / 实伤 1'), '事故文本含每名乘客 raw/armor/dealt 明细')
check(stagedSheet('事故司机').derived.hp.current === 7 && stagedSheet('事故乘客甲').derived.hp.current === 9, '事故伤害写回暂存角色卡一致（司机 7 / 乘客 9）')
check(stage(() => C.getActive()?.name) === '成长旁观', '事故写回后恢复原激活角色卡')
check(acc.chase.status === 'ended' && acc.chase.result.includes('逃离方成功逃脱'), '载具报废后自动结束追逐')
noRandomLeft('乘客护甲事故')

// 护甲完全吸收：实伤 0，角色卡 HP 不变
persist('零伤乘客', { derived: { hp: { current: 10, max: 10 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 }, luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-acc-zero', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ name: '轻碰车', vehicle: '标准轿车', dex: 70, speedResult: '成功', passengers: ['零伤乘客'] }],
}))
noRandomLeft('零伤开场')
pushDie(3, 2); pushDie(3, 1) // 1D3-1=1；未报废再失 1D3=1 AP
const accZero = stage(() => CH.applyAccidentByName({ campaign: 'b3-acc-zero', name: '轻碰车', accident: '轻微' }))
const zp = accZero.result.passengers[0]
check(zp.name === '零伤乘客' && zp.raw === 1 && zp.armor === 2 && zp.dealt === 0 && zp.hpBefore === 10 && zp.hp === 10, '护甲完全吸收：raw 1 / armor 2 / dealt 0，HP 不变')
check(accZero.lines.join('\n').includes('实伤 0'), '文本标注实伤 0')
check(stagedSheet('零伤乘客').derived.hp.current === 10, '零伤不扣角色卡 HP')
noRandomLeft('护甲吸收')

/* ---------- #11（追逐部分）：成功技能检定写成长标记 ---------- */
console.log('\n[3] #11 追逐成功技能检定写成长标记（角色卡参战者）')
persist('成长运动', { skills: { 运动: 50, 汽车驾驶: 60, 克苏鲁神话: 5, 信用评级: 40 } })
setActiveOther()
pushD100(10); pushD100(20)
const gmStart = stage(() => CH.startChase({
  campaign: 'b3-growth-move', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长运动', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '湿滑地面', skills: ['运动'], difficulty: 'regular' }],
}))
check(gmStart.started && gmStart.data.order[0] === '成长运动', '成长测试开场：角色卡参战者先手')
check(Array.isArray(gmStart.data.growth) && gmStart.data.growth.length === 0, '手动指定速度结果不产生成长标记（无实际检定）')
noRandomLeft('成长开场')
const mv = stage(() => CH.moveParticipant({ campaign: 'b3-growth-move', name: '成长运动', roll: 30 }))
check(mv.entry.check.ok === true && mv.entry.growth?.eligible === true, '险境技能成功：growth eligible')
check(mv.entry.growth?.marked === '运动' && mv.entry.growth?.added === true && mv.entry.growth?.blocked === '', 'entry.growth 记录新增技能名与 added=true')
check(mv.growth === mv.entry.growth && mv.entry.check.growth === mv.entry.growth, '返回对象与 entry/check 中 growth 信息一致')
check(mv.lines.at(-1) === '成长标记：运动' && mv.entry.text.endsWith('成长标记：运动'), 'move 文本末尾提示成长标记')
check(stagedSheet('成长运动').growthMarks?.includes('运动') === true, '成长标记写入工作区暂存角色卡')
check(!fs.existsSync(path.join(C.DIRS.sheets, `${C.slug('成长运动')}.json`)), '暂存模式下不写 profile-data 的 sheets')
check(stage(() => C.getActive()?.name) === '成长旁观', '写成长标记后恢复原激活角色卡')
noRandomLeft('险境成长')

// 同一技能已在 growthMarks：不重复
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-dup', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长运动', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '湿滑地面', skills: ['运动'] }],
}))
noRandomLeft('重复开场')
const mvDup = stage(() => CH.moveParticipant({ campaign: 'b3-growth-dup', name: '成长运动', roll: 30 }))
check(mvDup.entry.check.ok === true && mvDup.entry.growth?.eligible === true && mvDup.entry.growth?.added === false && mvDup.entry.growth?.blocked === 'already', '已标记技能：added=false、blocked=already')
check(!mvDup.lines.some((l) => l.startsWith('成长标记：')), '已标记技能不再提示成长标记')
check(stagedSheet('成长运动').growthMarks?.filter((m) => m === '运动').length === 1, 'growthMarks 中同一技能只保留一条')
noRandomLeft('重复成长')

// 净奖励骰 > 0：不写；净奖励骰 = 0（奖惩抵消）：写
persist('成长加成', { skills: { 侦查: 55, 运动: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-bonus', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长加成', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '暗哨', skills: ['侦查'] }],
}))
noRandomLeft('奖励骰开场')
const mvBonus = stage(() => CH.moveParticipant({ campaign: 'b3-growth-bonus', name: '成长加成', cautious: 1, roll: 30 }))
check(mvBonus.entry.check.ok === true && mvBonus.entry.check.bonus >= 1, '谨慎 1 点：检定成功且使用奖励骰')
check(mvBonus.entry.growth?.eligible === false && mvBonus.entry.growth?.added === false && mvBonus.entry.growth?.blocked === 'used-bonus-die', '使用净奖励骰成功不写成长标记（used-bonus-die）')
check(!mvBonus.lines.some((l) => l.startsWith('成长标记：')) && !(stagedSheet('成长加成').growthMarks ?? []).includes('侦查'), '净奖励骰成功：无提示且角色卡无标记')
noRandomLeft('奖励骰成长')

pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-net0', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长加成', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '矮栏', durability: 10, skills: ['侦查'] }],
}))
noRandomLeft('净零开场')
const passNet0 = stage(() => CH.passObstacle({ campaign: 'b3-growth-net0', name: '成长加成', skill: '侦查', bonus: 1, penalty: 1, roll: 30 }))
check(passNet0.entry.check.ok === true && passNet0.entry.check.bonus === 1 && passNet0.entry.check.penalty === 1, '奖励骰 1 / 惩罚骰 1 抵消')
check(passNet0.entry.growth?.added === true && passNet0.entry.growth?.marked === '侦查', '奖惩抵消（净奖励 0）成功仍写成长标记')
check(passNet0.lines.at(-1) === '成长标记：侦查' && stagedSheet('成长加成').growthMarks?.includes('侦查') === true, '净零成长提示与持久化')
noRandomLeft('净零成长')

// 属性检定不写成长标记（breakObstacle 默认力量）
persist('成长属性', { skills: { 运动: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-attr', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长属性', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '木箱', durability: 10 }],
}))
noRandomLeft('属性开场')
const brAttr = stage(() => CH.breakObstacle({ campaign: 'b3-growth-attr', name: '成长属性', roll: 20, damage: '3' }))
check(brAttr.entry.check.ok === true && brAttr.entry.check.isAttr === true && brAttr.entry.check.label === 'STR', '默认力量检定识别为属性 STR')
check(brAttr.entry.growth?.eligible === false && brAttr.entry.growth?.added === false && brAttr.entry.growth?.blocked === 'attribute', '属性检定不写成长标记（attribute）')
check(!(stagedSheet('成长属性').growthMarks ?? []).length && !brAttr.lines.some((l) => l.startsWith('成长标记：')), '属性检定：角色卡无标记且无提示')
noRandomLeft('属性成长')

// C.NO_GROWTH_SKILLS：克苏鲁神话 / 信用评级
persist('成长禁技', { skills: { 克苏鲁神话: 5, 信用评级: 40 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-forbid', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长禁技', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '神话低语', skills: ['克苏鲁神话'] }, { gap: 3, name: '讨价还价', skills: ['信用评级'] }],
}))
noRandomLeft('禁技开场')
const mvForbid1 = stage(() => CH.moveParticipant({ campaign: 'b3-growth-forbid', name: '成长禁技', roll: 1 }))
const mvForbid2 = stage(() => CH.moveParticipant({ campaign: 'b3-growth-forbid', name: '成长禁技', roll: 10 }))
check(mvForbid1.entry.check.ok === true && mvForbid1.entry.growth?.blocked === 'no-growth-skill' && mvForbid1.entry.growth?.marked === '克苏鲁神话' && mvForbid1.entry.growth?.added === false, '克苏鲁神话成功不写成长标记（no-growth-skill）')
check(mvForbid2.entry.check.ok === true && mvForbid2.entry.growth?.blocked === 'no-growth-skill' && mvForbid2.entry.growth?.marked === '信用评级' && mvForbid2.entry.growth?.added === false, '信用评级成功不写成长标记（no-growth-skill）')
check(!(stagedSheet('成长禁技').growthMarks ?? []).length && !mvForbid1.lines.some((l) => l.startsWith('成长标记：')) && !mvForbid2.lines.some((l) => l.startsWith('成长标记：')), '不可成长技能：角色卡无标记且无提示')
noRandomLeft('禁技成长')

// passObstacle 成功写成长标记
persist('成长越障', { skills: { 跳跃: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-pass', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '成长越障', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '短墙', durability: 10, skills: ['跳跃'] }],
}))
noRandomLeft('越障成长开场')
const passGrowth = stage(() => CH.passObstacle({ campaign: 'b3-growth-pass', name: '成长越障', roll: 30 }))
check(passGrowth.entry.growth?.added === true && passGrowth.entry.growth?.marked === '跳跃' && passGrowth.lines.at(-1) === '成长标记：跳跃', 'passObstacle 成功：跳跃成长标记与末尾提示')
check(stagedSheet('成长越障').growthMarks?.includes('跳跃') === true, '越障成长标记已持久化')
noRandomLeft('越障成长')

// 载具驾驶技能：速度检定成功写驾驶员角色卡成长标记
persist('成长驾驶', { skills: { 汽车驾驶: 60 } })
setActiveOther()
pushD100(10); pushD100(20)
const speedGrowthStart = stage(() => CH.startChase({
  campaign: 'b3-growth-speed', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ name: '车', vehicle: '标准轿车', driver: '成长驾驶', speedRoll: 10 }],
}))
const sgEntry = (speedGrowthStart.data.growth ?? []).find((g) => g.actor === '车')
check(speedGrowthStart.started && sgEntry?.added === true && sgEntry?.marked === '汽车驾驶' && sgEntry?.sheet === '成长驾驶', '载具驾驶速度检定成功：驾驶员角色卡新增 汽车驾驶 标记')
check(speedGrowthStart.text.trimEnd().endsWith('成长标记：汽车驾驶'), 'start 文本末尾提示成长标记')
check(stagedSheet('成长驾驶').growthMarks?.includes('汽车驾驶') === true, '驾驶员速度检定成长标记已持久化')
check(stage(() => C.getActive()?.name) === '成长旁观', '速度检定写成长后恢复原激活角色卡')
noRandomLeft('驾驶速度成长')

// 载具险境检定成功也写驾驶员角色卡成长标记
persist('成长驾驶2', { skills: { 汽车驾驶: 60 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-drivehaz', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ name: '车2', vehicle: '标准轿车', driver: '成长驾驶2', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '弯道', skills: ['驾驶'] }],
}))
noRandomLeft('驾驶险境开场')
const mvDrive = stage(() => CH.moveParticipant({ campaign: 'b3-growth-drivehaz', name: '车2', roll: 30 }))
check(mvDrive.entry.check.ok === true && mvDrive.entry.growth?.added === true && mvDrive.entry.growth?.marked === '汽车驾驶', '载具险境驾驶检定成功：驾驶员新增 汽车驾驶 标记')
check(mvDrive.lines.at(-1) === '成长标记：汽车驾驶' && stagedSheet('成长驾驶2').growthMarks?.includes('汽车驾驶') === true, '驾驶险境成长提示与持久化')
noRandomLeft('驾驶险境成长')

// 角色 CON 速度检定是属性，不写成长标记
persist('成长体质', { skills: { 运动: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
const conStart = stage(() => CH.startChase({
  campaign: 'b3-growth-con', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ sheet: '成长体质', speedRoll: 10 }],
}))
const conGrowth = (conStart.data.growth ?? []).find((g) => g.actor === '成长体质')
check(conGrowth?.blocked === 'attribute' && conGrowth?.added === false, '角色 CON 速度检定识别为属性，不写成长标记')
check(!(stagedSheet('成长体质').growthMarks ?? []).length && !conStart.text.includes('成长标记：'), 'CON 速度检定后角色卡无标记、文本无提示')
noRandomLeft('CON 速度成长')

// 无角色卡驾驶员的载具（skillValue）与纯 NPC：不写
pushD100(10); pushD100(20)
const noDriver = stage(() => CH.startChase({
  campaign: 'b3-growth-nodriver', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 40 })],
  pursuers: [{ name: '无主车', vehicle: '标准轿车', skillValue: 60, dex: 60, speedRoll: 10 }],
}))
check(noDriver.started && (noDriver.data.growth ?? []).length === 0 && !noDriver.text.includes('成长标记：'), '无角色卡驾驶员的载具检定成功不写成长标记')
noRandomLeft('无主车成长')

// 中途加入：载具驾驶员速度检定成功写成长标记
persist('中途驾驶', { skills: { 汽车驾驶: 60 } })
setActiveOther()
pushD100(10); pushD100(20)
stage(() => CH.startChase({
  campaign: 'b3-growth-add', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [npc('追', { mov: 9, dex: 60 })],
}))
noRandomLeft('中途加入开场')
const added = stage(() => CH.addParticipant({
  campaign: 'b3-growth-add', side: 'pursue',
  participant: { name: '中途车', vehicle: '标准轿车', driver: '中途驾驶', speedRoll: 10 },
}))
check(added.growth?.added === true && added.growth?.marked === '汽车驾驶' && added.lines.at(-1) === '成长标记：汽车驾驶', 'addParticipant 载具驾驶员速度检定成功写成长标记并在末尾提示')
check(stagedSheet('中途驾驶').growthMarks?.includes('汽车驾驶') === true, '中途加入成长标记已持久化')
noRandomLeft('中途加入成长')

/* ---------- 工具上下文（data.entry.growth / 文本末尾 / 暂存） ---------- */
console.log('\n[4] coc_chase 工具上下文：data.growth、文本末尾提示与工作区暂存')
persist('工具成长', { skills: { 运动: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
const tStart = await call('coc_chase', {
  action: 'start', campaign: 'b3-growth-tool', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '工具成长', speedResult: '成功' }],
  hazards: [{ gap: 2, name: '湿滑', skills: ['运动'] }],
})
check(tStart.data.started === true && Array.isArray(tStart.data.growth), '工具 start data 带 growth 数组')
noRandomLeft('工具开场')
const tMove = await call('coc_chase', { action: 'move', campaign: 'b3-growth-tool', name: '工具成长', roll: 30 })
check(tMove.data.entry?.growth?.added === true && tMove.data.entry?.growth?.marked === '运动', '工具 move：data.entry.growth 含新增标记')
check(tMove.text.trimEnd().endsWith('成长标记：运动'), '工具 move：文本末尾提示成长标记')
check(stagedSheet('工具成长').growthMarks?.includes('运动') === true, '工具上下文成长标记持久化到会话暂存角色卡')
check(stage(() => C.getActive()?.name) === '成长旁观', '工具上下文写成长后恢复原激活角色卡')
noRandomLeft('工具 move 成长')

persist('工具越障', { skills: { 跳跃: 50 } })
setActiveOther()
pushD100(10); pushD100(20)
await call('coc_chase', {
  action: 'start', campaign: 'b3-growth-tool2', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 6, dex: 50 })],
  pursuers: [{ sheet: '工具越障', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '短墙', durability: 10, skills: ['跳跃'] }],
})
noRandomLeft('工具越障开场')
const tPass = await call('coc_chase', { action: 'passObstacle', campaign: 'b3-growth-tool2', name: '工具越障', roll: 30 })
check(tPass.data.entry?.growth?.added === true && tPass.data.entry?.growth?.marked === '跳跃', '工具 passObstacle：data.entry.growth 含新增标记')
check(tPass.text.trimEnd().endsWith('成长标记：跳跃'), '工具 passObstacle：文本末尾提示成长标记')
noRandomLeft('工具 passObstacle 成长')

/* ---------- 非工作区直接持久化路径 ---------- */
console.log('\n[5] 非工作区上下文：成长标记写入 profile-data 角色卡')
C.persistSheet(freshSheet('全局成长', { skills: { 汽车驾驶: 60 } }))
pushD100(10); pushD100(20)
const globalStart = CH.startChase({
  campaign: 'b3-growth-global', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [{ name: '全局车', vehicle: '标准轿车', driver: '全局成长', speedRoll: 10 }],
})
check(globalStart.started && (globalStart.growth ?? []).some((g) => g.added && g.marked === '汽车驾驶'), '非工作区：速度检定成功写入成长信息')
check(C.readJson(C.findSheetFile('全局成长'))?.growthMarks?.includes('汽车驾驶') === true, '非工作区：成长标记落盘到角色卡文件')
noRandomLeft('非工作区成长')

/* ---------- 收尾 ---------- */
try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch {}
console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
