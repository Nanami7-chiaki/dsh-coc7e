// chase-test.mjs — 第七章追逐（coc_chase）离线测试。
// 用法：node scripts/chase-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-chase-${Date.now()}`)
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
const pushDice = (n, ...vals) => { for (const v of vals) pushDie(n, v) }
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

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
check(names.length === 35 && names.includes('coc_chase'), '35 tools registered，含 coc_chase')
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, {})
}

C.ensureDirs()
const npc = (name, o = {}) => ({ name, mov: 8, dex: 60, con: 60, speedResult: '成功', ...o })

/* ---------- 表Ⅴ / 表Ⅵ ---------- */
console.log('\n[1] 表Ⅴ载具与表Ⅵ事故')
check(CH.listVehicles().length === 27, '表Ⅴ共 27 辆载具')
const v1 = CH.findVehicle('标准轿车').entry
check(v1 && v1.mov === 14 && v1.build === 5 && v1.armor === 2 && v1.skill === '汽车驾驶', '标准轿车 MOV 14 / 体格 5 / 护甲 2 / 技能 汽车驾驶')
const v2 = CH.findVehicle('轿车')
check(Array.isArray(v2.candidates) && v2.candidates.length === 3, '「轿车」模糊匹配 3 辆候选')
check(CH.findVehicle('自行车').entry?.category === 'other', '自行车归入其他移动方式')
check(String(CH.findVehicle('不存在的车').error).includes('载具表中找不到'), '未知载具给出可用列表')
check(CH.findAccident('轻微')?.damage === '1D3-1' && CH.findAccident('中度')?.damage === '1D6' && CH.findAccident('道路惨案')?.key === 'catastrophe', '表Ⅵ事故等级与伤害表达式')
const vTool = await call('coc_chase', { action: 'vehicles' })
check(vTool.data.count === 27 && vTool.text.includes('表Ⅵ 事故') && vTool.text.includes('标准轿车：MOV 14'), 'coc_chase action=vehicles 输出表Ⅴ/表Ⅵ')

/* ---------- 速度检定与开始追逐 ---------- */
console.log('\n[2] 速度检定与开始追逐')
pushD100(50); pushD100(60) // buildOrder（DEX 不同，仅消耗随机数）
const sp = CH.startChase({
  campaign: 'speed', startGap: 2,
  fleeing: [npc('逃', { mov: 8, dex: 70, con: 60, speedResult: '', speedRoll: 10 })],
  pursuers: [npc('追', { mov: 10, dex: 60, con: 50, speedResult: '', speedRoll: 95 })],
})
const spFlee = sp.chase.participants.find((p) => p.name === '逃')
const spPursue = sp.chase.participants.find((p) => p.name === '追')
check(sp.started === true && sp.chase.status === 'active', 'startChase 开始追逐')
check(spFlee.speedAdjust === 1 && spFlee.mov === 9 && spPursue.speedAdjust === -1 && spPursue.mov === 9, '极难成功 +1 / 失败 −1 → MOV 9 / 9')
check(sp.chase.order.join(',') === '逃,追' && sp.data.current === '逃', '行动顺序：逃（DEX 70）先于追（DEX 60）')
check(sp.chase.minMov === 9 && spFlee.ap === 1 && spPursue.ap === 1, '全场最低 MOV 9 → AP 均为 1')
check(sp.chase.locations.length === 3 && sp.chase.locations.map((l) => l.name).join(',') === '地点1,地点2,地点3', '未传地点时自动补「地点N」至 startGap+1')
check(spFlee.position === 2 && spPursue.position === 0, '逃离者在地点3、追逐者在地点1')
check(sp.text.includes('速度 +1 → MOV 9') && sp.text.includes('速度 -1 → MOV 9'), '速度检定文本含调整值')
noRandomLeft('速度检定')
check(CH.loadChase('speed')?.status === 'active', '追逐已写入 DATA/chases')
CH.endChase({ campaign: 'speed' })

/* ---------- 逃脱、同值 DEX、回合结算 ---------- */
console.log('\n[3] 逃脱判定、同值 DEX 对抗与回合结算')
const esc = CH.startChase({
  campaign: 'esc', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('快', { mov: 10, dex: 70 })],
  pursuers: [npc('慢', { mov: 8, dex: 60 })],
})
check(esc.started === false && esc.escaped === true && esc.text.includes('成功逃脱'), '逃离者 MOV 更高 → 直接逃脱（不消耗随机数）')
check(CH.loadChase('esc') === null, '逃脱时不写入追逐文件')
noRandomLeft('逃脱判定')
pushD100(10); pushD100(20)
const escForce = CH.startChase({
  campaign: 'esc', startGap: 1, locations: ['A', 'B'], force: true,
  fleeing: [npc('快', { mov: 10, dex: 70 })],
  pursuers: [npc('慢', { mov: 8, dex: 60 })],
})
check(escForce.started === true && escForce.text.includes('force:true'), 'force:true 时即使 MOV 更高仍进入追逐')
noRandomLeft('force 逃脱')
CH.endChase({ campaign: 'esc' })

pushD100(30); pushD100(80) // 甲成功、乙失败 → 甲同值先手
const tie = CH.startChase({
  campaign: 'tie', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('甲', { mov: 9, dex: 60 })],
  pursuers: [npc('乙', { mov: 9, dex: 60 })],
})
check(tie.started && tie.data.order.join(',') === '甲,乙', 'DEX 同值时 d100=30 的甲排在 d100=80 的乙之前')
check(tie.text.includes('先后对抗'), '给出同值 DEX 对抗记录')
check(tie.chase.participants.every((p) => p.ap === 1), '全场最低 MOV 9 → 双方 AP 1')
noRandomLeft('同值 DEX')
const n1 = CH.nextTurn('tie')
check(n1.endedRound === false && n1.chase.order[n1.chase.turnIndex] === '乙', 'next 结束甲回合 → 轮到乙')
const n2 = CH.nextTurn('tie')
check(n2.endedRound === true && n2.chase.round === 2 && n2.chase.order[n2.chase.turnIndex] === '甲', '一轮结束 → 第 2 轮、甲先手')
check(n2.chase.participants.every((p) => p.ap === 1), '新一轮重新计算 AP')
CH.endChase({ campaign: 'tie' })

/* ---------- 移动、险境与 AP ---------- */
console.log('\n[4] 移动、险境与 AP 损失')
pushD100(10); pushD100(20)
const hz = CH.startChase({
  campaign: 'hz', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [npc('追', { mov: 9, dex: 70, hp: 10, attributes: { STR: 50, CON: 60, DEX: 60 }, skills: { 运动: 50 } })],
  hazards: [{ gap: 2, name: '横穿马路', skills: ['运动'], difficulty: 'regular', apLoss: 2, damage: '1D6' }],
})
check(hz.started && hz.chase.order[0] === '追' && hz.chase.participants.find((p) => p.name === '追').ap === 2, '追 DEX 更高先手，AP=1+(9−8)=2')
noRandomLeft('险境布置')
const hazMove = CH.moveParticipant({ campaign: 'hz', name: '追', roll: 20, cautious: 1 })
const hzP = hazMove.chase.participants.find((p) => p.name === '追')
check(hazMove.entry.check.ok && hazMove.entry.check.bonus === 1 && hazMove.entry.cost === 2, '谨慎 1 点：消耗 2 AP 换 1 奖励骰')
check(hzP.position === 1 && hzP.ap === 0, '成功越过险境并抵达 B，AP 用尽')
check(hazMove.lines.some((l) => l.includes('奖励骰 1')) && hazMove.lines.some((l) => l.includes('同地点')), '输出含奖励骰与同地点提示')
noRandomLeft('险境成功')
const hzNext = CH.nextTurn('hz')
check(hzNext.chase.order[hzNext.chase.turnIndex] === '逃', '轮到逃行动')
const hzMove2 = CH.moveParticipant({ campaign: 'hz', name: '逃' })
check(hzMove2.chase.participants.find((p) => p.name === '逃').position === 2 && hzMove2.lines.some((l) => l.includes('没有险境')), '无险境移动消耗 1 AP、顺利抵达 C')
CH.endChase({ campaign: 'hz' })

pushD100(10); pushD100(20)
CH.startChase({
  campaign: 'nohaz', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [npc('追', { mov: 9, dex: 70 })],
})
await expectThrow(() => CH.moveParticipant({ campaign: 'nohaz', name: '追', cautious: 1 }), '没有险境', '无险境时 cautious 报错')
noRandomLeft('cautious 报错')
CH.endChase({ campaign: 'nohaz' })

pushD100(10); pushD100(20)
CH.startChase({
  campaign: 'fail', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 50 })],
  pursuers: [npc('追', { mov: 9, dex: 70, hp: 10, attributes: { STR: 50, CON: 60, DEX: 60 }, skills: { 运动: 50 } })],
  hazards: [{ gap: 2, name: '湿滑路面', skills: ['运动'], difficulty: 'regular', apLoss: 2, damage: '1D6' }],
})
noRandomLeft('失败测试开场')
pushDie(6, 4)
const badMove = CH.moveParticipant({ campaign: 'fail', name: '追', roll: 95 })
const pBad = badMove.chase.participants.find((p) => p.name === '追')
check(badMove.entry.check.ok === false && badMove.entry.apLoss === 2, '检定失败失去 2 AP')
check(pBad.position === 1 && pBad.ap === 0 && pBad.apDebt === 1, '失败仍前进到 B，AP 记欠账 1')
check(badMove.entry.damage?.amount === 4 && pBad.hp === 6, '险境伤害 1D6=4 → HP 10→6')
noRandomLeft('失败伤害')
CH.nextTurn('fail')
const round2 = CH.nextTurn('fail')
const pBad2 = round2.chase.participants.find((p) => p.name === '追')
check(round2.endedRound && round2.chase.round === 2 && pBad2.ap === 1 && pBad2.apDebt === 0, '下轮 AP 1+(9−8)=2 先抵欠账 → 实际 AP 1')

/* ---------- 障碍 ---------- */
console.log('\n[5] 障碍：越过、破坏与移动限制')
pushD100(10); pushD100(20)
const ob = CH.startChase({
  campaign: 'ob', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 8, dex: 60 })],
  pursuers: [npc('追', { mov: 12, dex: 70, hp: 10, attributes: { STR: 50, CON: 60, DEX: 60 }, skills: { 锁匠: 50, 运动: 50 } })],
  obstacles: [{ gap: 2, name: '上锁的门', durability: 10, skills: ['锁匠'] }],
})
check(ob.started && ob.chase.participants.find((p) => p.name === '追').ap === 5, '开追逐 AP=1+(12−8)=5')
noRandomLeft('障碍开场')
await expectThrow(() => CH.moveParticipant({ campaign: 'ob', name: '追' }), '有障碍', '障碍阻挡直接移动')
await expectThrow(() => CH.addObstacle({ campaign: 'ob', gap: 3, name: '另一扇门' }), '需要 durability', '障碍缺 durability 报错')
check(ob.chase.participants.find((p) => p.name === '追').ap === 5 && queue.length === 0, '报错不扣 AP、不消耗随机数')
const pass1 = CH.passObstacle({ campaign: 'ob', name: '追', roll: 30 })
const pPass = pass1.chase.participants.find((p) => p.name === '追')
check(pass1.entry.check.ok && pPass.position === 1 && pPass.ap === 4, 'passObstacle 成功：抵达 B，扣 1 AP')
const added = CH.addObstacle({ campaign: 'ob', gap: 3, name: '木门', durability: 10, skills: ['力量'] })
check(added.obstacle.durability === 10 && added.obstacle.skills.join('/') === '力量', 'addObstacle 在 gap 3 布置木门')
pushDie(6, 6)
const br1 = CH.breakObstacle({ campaign: 'ob', name: '追', roll: 20, damage: '1D6' })
check(br1.entry.check.ok && br1.entry.damage === 6 && br1.chase.obstacles.find((o) => o.name === '木门').durability === 4, '角色破坏障碍：力量成功，6 点 → 耐久 10→4')
noRandomLeft('破坏伤害 1')
pushDie(6, 4)
const br2 = CH.breakObstacle({ campaign: 'ob', name: '追', roll: 20, damage: '1D6' })
check(br2.chase.obstacles.find((o) => o.name === '木门').destroyed === true && br2.chase.participants.find((p) => p.name === '追').ap === 2, '第二击摧毁木门，累计消耗 2 AP')
noRandomLeft('破坏伤害 2')
const freeMove = CH.moveParticipant({ campaign: 'ob', name: '追' })
check(freeMove.chase.participants.find((p) => p.name === '追').position === 2, '障碍被摧毁后可直接 move 到 C')
CH.endChase({ campaign: 'ob' })

/* ---------- 载具冲撞与事故 ---------- */
console.log('\n[6] 载具冲撞、事故与乘客伤害')
C.persistSheet({
  name: '追逐测试员', occupation: '记者', age: 30, era: '1920s',
  attributes: { STR: 60, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 60, EDU: 70 },
  derived: { hp: { current: 12, max: 12 }, mp: { current: 12, max: 12 }, san: { current: 60, max: 99 }, luck: 50, mov: 8, db: '0', build: 0 },
  skills: { 汽车驾驶: 60, 运动: 50 },
})
pushD100(10); pushD100(20)
const veh = CH.startChase({
  campaign: 'veh', startGap: 1, locations: ['A', 'B', 'C', 'D'],
  fleeing: [npc('逃', { mov: 8, dex: 60 })],
  pursuers: [{ name: '车', vehicle: '标准轿车', driver: '追逐测试员', speedResult: '成功' }],
  obstacles: [{ gap: 2, name: '砖墙', durability: 12 }],
})
const pv = veh.chase.participants.find((p) => p.name === '车')
check(veh.started && pv.kind === 'vehicle' && pv.baseBuild === 5 && pv.baseMov === 14 && pv.ap === 7, '载具：体格 5 / MOV 14 / AP 7')
check(pv.passengers.length === 1 && pv.passengers[0].name === '追逐测试员' && pv.passengers[0].hp === 12 && pv.skillValue === 60, '驾驶员成为乘客并读取 汽车驾驶 60')
noRandomLeft('载具开场')
pushDice(10, 6, 6, 6, 6, 6)
const ram1 = CH.breakObstacle({ campaign: 'veh', name: '车' })
const pv2 = ram1.chase.participants.find((p) => p.name === '车')
const wall = ram1.chase.obstacles.find((o) => o.name === '砖墙')
check(wall.destroyed === true && wall.durability === 0, '冲撞 5D10=30 摧毁耐久 12 的砖墙')
check(ram1.entry.battering.points === 6 && pv2.build === 5 && pv2.damageTaken === 6, '反冲 floor(12/2)=6 点；不足 10 点不降体格')
noRandomLeft('冲撞 1')
const mv = CH.moveParticipant({ campaign: 'veh', name: '车' })
check(mv.chase.participants.find((p) => p.name === '车').position === 1 && mv.chase.participants.find((p) => p.name === '车').ap === 5, '摧毁后可移动，AP 7→6→5')
CH.addObstacle({ campaign: 'veh', gap: 3, name: '石墙', durability: 100 })
pushDice(10, 1, 1, 1, 1, 1); pushDie(6, 1); pushDie(3, 2)
const ram2 = CH.breakObstacle({ campaign: 'veh', name: '车' })
const pv3 = ram2.chase.participants.find((p) => p.name === '车')
check(ram2.entry.crashed === true && pv3.crashed === true && pv3.build === 4, '未摧毁障碍 → 载具失事；中度事故 1 → 体格 5→4')
check(pv3.passengers[0].hp === 12 && C.readJson(C.findSheetFile('追逐测试员')).derived.hp.current === 12, '乘客护甲 2 抵消 1 点伤害（HP 保持 12）')
check(ram2.entry.accident?.apLoss === 2 && pv3.ap === 2, '事故失 1D3=2 AP：AP 4→2')
noRandomLeft('冲撞 2')
pushDie(6, 3); pushDie(3, 1)
const acc2 = CH.applyAccidentByName({ campaign: 'veh', name: '车', accident: '中度' })
const pv4 = acc2.chase.participants.find((p) => p.name === '车')
check(acc2.result.buildLoss === 3 && pv4.build === 1 && pv4.damaged === true && pv4.wrecked === false, '再次中度事故 → 体格 4→1，进入损坏（驾驶检定 1 惩罚骰）')
check(pv4.passengers[0].hp === 11, '乘客再受 3 点伤害，护甲 2 后实伤 1 → HP 11')
check(acc2.lines.join('\n').includes('损坏') && CH.chaseStatusText(acc2.chase).includes('（失事）'), '状态文本标注损坏/失事')
noRandomLeft('事故 3')
await expectThrow(() => CH.moveParticipant({ campaign: 'veh', name: '车' }), '已失事', '失事载具无法移动')
await expectThrow(() => CH.passObstacle({ campaign: 'veh', name: '车' }), '载具不能以技能检定越过障碍', '载具不能 passObstacle')

pushD100(10); pushD100(20)
const wreck = CH.startChase({
  campaign: 'wreck', startGap: 1, locations: ['A', 'B', 'C'],
  fleeing: [npc('逃', { mov: 8, dex: 60 })],
  pursuers: [{ name: '车毁', vehicle: '标准轿车', speedResult: '成功', dex: 70 }],
  obstacles: [{ gap: 2, name: '混凝土墩', durability: 100 }],
})
check(wreck.chase.order[0] === '车毁' && wreck.chase.participants.find((p) => p.name === '车毁').ap === 7, '车毁先手 AP 7')
noRandomLeft('撞毁开场')
const ram3 = CH.breakObstacle({ campaign: 'wreck', name: '车毁', damage: '200' })
const pw = ram3.chase.participants.find((p) => p.name === '车毁')
check(pw.wrecked === true && pw.build === 0, '摧毁 100 耐久障碍 → 反冲 50 点 → 体格 5→0 报废')
check(ram3.chase.status === 'ended' && ram3.chase.result.includes('追逐方全部失去行动能力'), '追逐方全部报废 → 自动结束（逃离方成功逃脱）')
check(ram3.lines.some((l) => l.includes('【追逐结束】')), '输出含结束提示')
noRandomLeft('撞毁')

/* ---------- 布置与管理 ---------- */
console.log('\n[7] 险境/障碍布置、中途加入与离场结束')
pushD100(10); pushD100(20)
const mg = CH.startChase({
  campaign: 'mgmt', startGap: 1, locations: ['A', 'B'], force: true,
  fleeing: [npc('逃', { mov: 9, dex: 60 })],
  pursuers: [npc('追', { mov: 8, dex: 70 })],
})
noRandomLeft('管理开场')
check(mg.chase.participants.find((p) => p.name === '追').ap === 1 && mg.chase.participants.find((p) => p.name === '逃').ap === 2, 'AP：追 1 / 逃 2')
await expectThrow(() => CH.addHazard({ campaign: 'mgmt', gap: 1, name: '火场' }), '必须在 2–2 之间', '险境 gap 越界报错')
const h1 = CH.addHazard({ campaign: 'mgmt', gap: 2, name: '火场', skills: ['运动', '敏捷'], difficulty: 'hard' })
check(h1.hazard.difficulty === 'hard' && h1.hazard.skills.length === 2, 'addHazard：困难难度、两个技能')
await expectThrow(() => CH.addHazard({ campaign: 'mgmt', gap: 2, name: '另一个火场' }), '已有险境', 'gap 已有险境需 replace:true')
const h2 = CH.addHazard({ campaign: 'mgmt', gap: 2, name: '浓烟', skills: '运动/体质', replace: true })
check(h2.chase.hazards.length === 1 && h2.chase.hazards[0].name === '浓烟' && h2.hazard.skills.join('/') === '运动/体质', 'replace 替换险境；字符串技能拆分')
const o1 = CH.addObstacle({ campaign: 'mgmt', gap: 2, name: '倒下的树', durability: 25, skills: '运动' })
check(o1.obstacle.durability === 25 && o1.obstacle.skills.join('/') === '运动', 'addObstacle：耐久 25')
await expectThrow(() => CH.addObstacle({ campaign: 'mgmt', gap: 2, name: '另一棵树', durability: 5 }), '已有障碍', 'gap 已有障碍需 replace:true')
const o2 = CH.addObstacle({ campaign: 'mgmt', gap: 2, name: '倒下的树', durability: 30, replace: true })
check(o2.chase.obstacles.length === 1 && o2.chase.obstacles[0].durability === 30, 'replace 替换障碍')
const loc = CH.addLocation({ campaign: 'mgmt', name: '码头' })
check(loc.chase.locations.length === 3 && loc.lines[0] === '已追加地点3「码头」。', 'addLocation 追加地点3「码头」')
await expectThrow(() => CH.addHazard({ campaign: 'mgmt', gap: 4, name: '河' }), '必须在 2–3 之间', '追加地点后 gap 上限随之增加')
await expectThrow(() => CH.addParticipant({ campaign: 'mgmt', side: 'x', participant: { name: '援兵', mov: 10, dex: 80, con: 60, speedResult: '成功' } }), '中途加入须指定 side', 'side 非法报错')
const ap = CH.addParticipant({ campaign: 'mgmt', side: 'pursue', participant: { name: '援兵', mov: 10, dex: 80, con: 60, speedResult: '成功' } })
check(ap.chase.order.join(',') === '援兵,追,逃' && ap.chase.turnIndex === 1 && ap.chase.order[1] === '追', '高 DEX 援兵插入首位且不抢走当前回合（turnIndex 1）')
check(ap.participant.ap === 3, '援兵 AP=1+(10−8)=3')
await expectThrow(() => CH.addParticipant({ campaign: 'mgmt', side: 'pursue', participant: { name: '援兵', mov: 10, dex: 80, con: 60, speedResult: '成功' } }), '已在追逐中', '重复加入报错')
await expectThrow(() => CH.addParticipant({ campaign: 'mgmt', side: 'pursue', name: '查无此人' }), '找不到角色卡', '无数据 NPC 需要 mov/dex')
noRandomLeft('管理操作')
const rm1 = CH.removeParticipant({ campaign: 'mgmt', name: '援兵' })
check(rm1.chase.order.join(',') === '追,逃' && rm1.chase.status === 'active', 'remove 移出援兵')
const rmNext = CH.nextTurn('mgmt')
check(rmNext.chase.order[rmNext.chase.turnIndex] === '逃', 'nextTurn 轮到逃（turnIndex 1）')
const rm2 = CH.removeParticipant({ campaign: 'mgmt', name: '逃' })
check(rm2.chase.round === 2 && rm2.lines.some((l) => l.includes('进入第 2 轮')), '移除当前行动者 → 进入下一轮')
check(rm2.chase.status === 'ended' && rm2.chase.result.includes('逃离方全部失去行动能力'), '逃离方被清空 → 自动结束')
await expectThrow(() => CH.requireChase('mgmt'), '已结束', 'requireChase 对已结束追逐报错')

/* ---------- 重复开始、AP 裁定、事故与结束 ---------- */
console.log('\n[8] 重复开始、AP 裁定、事故与结束')
pushD100(10); pushD100(20)
CH.startChase({
  campaign: 'pen', startGap: 1, locations: ['A', 'B'], force: true,
  fleeing: [npc('逃', { mov: 9, dex: 60 })],
  pursuers: [npc('追', { mov: 8, dex: 70 })],
})
noRandomLeft('penalty 开场')
await expectThrow(() => CH.startChase({
  campaign: 'pen', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃2', { mov: 9, dex: 60 })],
  pursuers: [npc('追2', { mov: 8, dex: 70 })],
}), '已有进行中的追逐', '重复 start 需 force:true 或 end')
const pn = CH.penalizeParticipant({ campaign: 'pen', name: '追', apLoss: 2, reason: '被绊倒' })
const pPen = pn.chase.participants.find((p) => p.name === '追')
check(pPen.ap === 0 && pPen.apDebt === 1 && pn.lines[0].includes('被绊倒'), 'penalize：AP 1 扣完并欠 1 AP')
CH.nextTurn('pen')
const penR2 = CH.nextTurn('pen')
const pPen2 = penR2.chase.participants.find((p) => p.name === '追')
check(penR2.endedRound && pPen2.ap === 0 && pPen2.apDebt === 0 && penR2.lines.some((l) => l.includes('偿还上轮欠 AP')), '下轮基础 AP 1 先还欠账 → 实际 0')
const endP = CH.endChase({ campaign: 'pen', result: '测试结束' })
check(endP.chase.status === 'ended' && endP.chase.result === '测试结束', 'endChase 写入结果')
const stP = CH.chaseStatus('pen')
check(stP.data.status === 'ended' && stP.text.includes('已结束'), 'chaseStatus 可查看已结束追逐')

pushD100(10); pushD100(20)
CH.startChase({
  campaign: 'acc', startGap: 1, locations: ['A', 'B'],
  fleeing: [npc('逃', { mov: 8, dex: 60 })],
  pursuers: [{ name: '事发车', vehicle: '标准轿车', speedResult: '成功', dex: 70 }],
})
noRandomLeft('事故开场')
await expectThrow(() => CH.applyAccidentByName({ campaign: 'acc', name: '逃', accident: '轻度' }), '只适用于载具', '角色不能套用表Ⅵ事故')
pushDie(6, 5)
const ac = CH.applyAccidentByName({ campaign: 'acc', name: '事发车', accident: '中度' })
check(ac.result.buildLoss === 5 && ac.result.wrecked === true && ac.chase.status === 'ended', '中度事故 5 点 → 体格 5→0 报废，追逐方全灭自动结束')
check(ac.chase.result.includes('追逐方全部失去行动能力'), '自动结束原因：追逐方全部失去行动能力')
noRandomLeft('事故结算')

/* ---------- 速度异常 / skipSpeed / 角色卡参战 ---------- */
console.log('\n[9] 速度异常、skipSpeed 与角色卡参战')
await expectThrow(() => CH.startChase({
  campaign: 'nocon', startGap: 1, locations: ['A', 'B'],
  fleeing: [{ name: '无速', mov: 9, dex: 60 }],
  pursuers: [npc('追', { mov: 8, dex: 50 })],
}), '缺少 CON', '缺 CON 且未手动指定速度 → 报错')
pushD100(10); pushD100(20)
const skip = CH.startChase({
  campaign: 'skip', startGap: 1, locations: ['A', 'B'], skipSpeed: true, force: true,
  fleeing: [{ name: '无速', mov: 9, dex: 60 }],
  pursuers: [npc('追', { mov: 8, dex: 50 })],
})
check(skip.started && skip.chase.participants.find((p) => p.name === '无速').mov === 9 && skip.chase.participants.find((p) => p.name === '无速').speed === null, 'skipSpeed:true 跳过速度检定用基础 MOV')
check(skip.text.includes('未做速度检定'), '文本标注未做速度检定')
noRandomLeft('skipSpeed')
CH.endChase({ campaign: 'skip' })
pushD100(10); pushD100(20)
const sh = CH.startChase({
  campaign: 'sheet', startGap: 1, locations: ['A', 'B'],
  fleeing: [{ sheet: '追逐测试员', speedResult: '成功' }],
  pursuers: [npc('追', { mov: 8, dex: 60 })],
})
const ps = sh.chase.participants.find((p) => p.name === '追逐测试员')
const sheetNow = C.readJson(C.findSheetFile('追逐测试员'))
check(sh.started && ps && ps.kind === 'character' && ps.dex === 70 && ps.skills['汽车驾驶'] === 60 && ps.hp === sheetNow.derived.hp.current && ps.hp === 11 && ps.ap === 1, '角色卡参战：属性/技能与事故后 HP 11 读取正确，MOV 8 → AP 1')
noRandomLeft('角色卡参战')
CH.endChase({ campaign: 'sheet' })

/* ---------- 工具与时钟联动 ---------- */
console.log('\n[10] coc_chase 工具与游戏时钟联动')
const tset = await call('coc_time', { action: 'set', campaign: 'tool', at: '1926-05-01 20:00:00' })
check(tset.data.at === '1926-05-01T20:00:00', 'coc_time set 建立战役时钟')
pushD100(10); pushD100(20)
const tstart = await call('coc_chase', {
  action: 'start', campaign: 'tool', title: '雨夜追踪', force: true,
  fleeing: [npc('逃', { mov: 9, dex: 60 })],
  pursuers: [npc('追', { mov: 8, dex: 70 })],
  startGap: 1, locations: ['A', 'B'],
  hazards: [{ gap: 2, name: '湿滑路面', skills: ['敏捷'] }],
})
check(tstart.data.started === true && tstart.data.order.join(',') === '追,逃' && tstart.data.current === '追', '工具 start：顺序与当前行动者')
noRandomLeft('工具 start')
check(tstart.text.includes('雨夜追踪') && tstart.text.includes('湿滑路面'), 'start 文本含标题与险境')
const tnext1 = await call('coc_chase', { action: 'next', campaign: 'tool' })
check(tnext1.data.endedRound === false && tnext1.data.current === '逃', '工具 next 推进到逃')
const tnext2 = await call('coc_chase', { action: 'next', campaign: 'tool' })
check(tnext2.data.endedRound === true && tnext2.data.round === 2 && tnext2.text.includes('自动推进 10 秒'), '一轮结束：自动推进 10 秒并在文本提示')
const tstat = await call('coc_time', { action: 'status', campaign: 'tool' })
check(tstat.data.at === '1926-05-01T20:00:10', '游戏时钟 20:00:00 → 20:00:10')
CH.endChase({ campaign: 'tool' })

pushD100(10); pushD100(20)
const t2 = await call('coc_chase', {
  action: 'start', campaign: 'tool2',
  fleeing: [npc('逃', { mov: 9, dex: 60 })],
  pursuers: [npc('追', { mov: 9, dex: 70, attributes: { STR: 50, CON: 60, DEX: 60 }, skills: { 运动: 50 } })],
  startGap: 1, locations: ['A', 'B'],
})
check(t2.data.order.join(',') === '追,逃', 'tool2 开场 追先手')
noRandomLeft('tool2 开场')
const tmove = await call('coc_chase', { action: 'move', campaign: 'tool2', name: '追' })
check(tmove.data.position === 1 && tmove.text.includes('顺利抵达'), '工具 move：成功移动到 B 并返回 position')
const tstatus = await call('coc_chase', { action: 'status', campaign: 'tool2' })
check(tstatus.data.current === '追' && tstatus.data.status === 'active', 'status 返回当前行动者')
await expectThrow(() => call('coc_chase', { action: 'fly', campaign: 'tool2' }), '未知 action', '未知 action 报错')
const tend = await call('coc_chase', { action: 'end', campaign: 'tool2', result: '演练结束' })
check(tend.data.result === '演练结束', '工具 end 写入结果')

/* ---------- 收尾 ---------- */
try { fs.rmSync(tmpHome, { recursive: true, force: true }) } catch {}
console.log(failures ? `\n${failures} 项失败` : '\n全部通过')
process.exit(failures ? 1 : 0)
