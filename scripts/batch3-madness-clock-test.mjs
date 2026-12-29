// batch3-madness-clock-test.mjs — 审计 #13：游戏时钟联动疯狂状态机（离线测试）
// 用法：node scripts/batch3-madness-clock-test.mjs（自动使用临时目录）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const TEST_ROOT = path.join(os.tmpdir(), 'coc7e-b3-madness')
const tmpHome = process.env.DSH_HOME && process.env.DSH_HOME.trim()
  ? process.env.DSH_HOME.trim()
  : path.join(os.tmpdir(), `coc7e-b3-madness-${Date.now()}`)
process.env.DSH_HOME = tmpHome
fs.mkdirSync(TEST_ROOT, { recursive: true })

const C = await import('../lib/core.js')
const M = await import('../lib/madness.js')
const TM = await import('../lib/time.js')
C.ensureDirs()

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
const HOUR = 3600 * 1000
const MIN = 60 * 1000
const display = (camp) => TM.displayOf(TM.gameNow(camp), true)

function makeSheet(name) {
  const sheet = {
    name, occupation: '测试员', gender: '男', age: 30,
    attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 60, APP: 50, INT: 70, POW: 65, EDU: 70, LUCK: 55 },
    derived: { hp: { current: 10, max: 10 }, san: { current: 65, max: 99 }, luck: { current: 55, max: 55 } },
    skills: { '克苏鲁神话': 0, '侦查': 60 },
    background: '',
  }
  M.clearMadness(sheet)
  return sheet
}
function diskSheet(sheet) {
  const file = path.join(C.runDir('sheets'), `${C.slug(sheet.name)}.json`)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
function inWorkspace(label, fn) {
  const cwd = fs.mkdtempSync(path.join(TEST_ROOT, `b3-madness-ws-${label}-`))
  return C.withWorkspace(cwd, fn)
}

console.log('DSH_HOME =', tmpHome)

/* ---------------- A. 游戏时钟推进：发作到期 → 潜伏期 → 临时疯狂恢复，并写回 ---------------- */
console.log('\n== A. advanceGameTime 结算暂存 + active 角色卡 ==')
inWorkspace('a', () => {
  const camp = 'b3-clock-a'
  const set = TM.setGameTime(camp, { at: '1925-09-15 10:00', start: true, reason: '测试开局' })
  check(set.data.at === '1925-09-15T10:00:00', '游戏时钟设为 1925-09-15 10:00')

  const s1 = makeSheet('时钟结算-调查员')
  const st1 = M.ensureMadness(s1)
  M.triggerInsanity(s1, st1, { type: 'temporary', tempHours: 5, boutKind: 'summary', hours: 2, symptomRoll: 4, now: TM.gameNow(camp), anchorClock: true })
  check(st1.tempUntilAt === '1925-09-15T15:00:00', '临时疯狂锚定绝对游戏 deadline：15:00')
  check(st1.bout.untilAt === '1925-09-15T12:00:00', '总结性发作锚定绝对游戏 deadline：12:00')
  C.persistSheet(s1)

  // 另一张暂存卡：临时疯狂 1 小时后到期（此时不在 active，验证扫描全部暂存卡）。
  const s2 = makeSheet('时钟结算-同伴')
  const st2 = M.ensureMadness(s2)
  M.triggerInsanity(s2, st2, { type: 'temporary', tempHours: 1, boutKind: 'immediate', rounds: 1, symptomRoll: 5, now: TM.gameNow(camp), anchorClock: true })
  C.persistSheet(s2)
  C.persistSheet(s1) // 恢复 active 为 s1

  const adv1 = TM.advanceGameTime(camp, { hours: 2 }, { reason: '测试推进 2 小时' })
  check(adv1.data.after === '1925-09-15T12:00:00', 'advanceGameTime 到达 12:00')
  check(adv1.text.includes('疯狂状态结算') && adv1.text.includes('潜伏期'), '返回 text 含 KP 可见的疯狂结算提示（进入潜伏期）')
  const r1 = adv1.data.madness?.sheets?.find((x) => x.name === s1.name)
  const r2 = adv1.data.madness?.sheets?.find((x) => x.name === s2.name)
  check(!!r1 && r1.phase === 'latent' && r1.type === 'temporary' && r1.endedBout === true, 'active 卡：跨过发作 deadline → phase=latent、仍为临时性疯狂')
  check(!!r2 && r2.type === null && r2.phase === null && r2.expiredTemporary === true, '非 active 的暂存卡也已结算：临时疯狂到期恢复正常')
  check(adv1.data.madness?.changed === 2, 'data.madness 记录 2 张卡写回')
  check(adv1.text.includes(s1.name) && adv1.text.includes(s2.name), 'text 同时列出两张结算角色卡')

  const d1 = diskSheet(s1)
  const d2 = diskSheet(s2)
  check(d1.madness.phase === 'latent' && d1.madness.type === 'temporary' && d1.madness.bout === null, '角色卡文件已写回 latent 状态')
  check(d1.madness.tempUntilAt === '1925-09-15T15:00:00', '潜伏期仍保留临时疯狂总 deadline')
  check(d2.madness.type === null && d2.madness.phase === null && d2.madness.tempUntilAt === '', '同伴卡文件已写回恢复状态并清空锚点')

  const adv2 = TM.advanceGameTime(camp, { hours: 3 })
  const d1b = diskSheet(s1)
  check(adv2.data.after === '1925-09-15T15:00:00' && adv2.data.madness?.changed === 1, '推进到 15:00 只结算临时疯狂到期的 active 卡')
  check(d1b.madness.type === null && d1b.madness.phase === null && d1b.madness.tempUntilAt === '', '跨过临时疯狂总 deadline → 恢复正常并写回')
  check(adv2.text.includes('持续时间结束') && adv2.text.includes('恢复正常'), '到期恢复提示出现在 coc_time 返回 text 中')
})

/* ---------------- B. 无游戏时钟：回退行为不变 ---------------- */
console.log('\n== B. 无游戏时钟的回退行为 ==')
inWorkspace('b', () => {
  const camp = 'b3-no-clock'
  check(TM.gameNow(camp) === null, '未设置游戏时钟时 gameNow 为 null')
  let threw = false
  try { TM.advanceGameTime(camp, { hours: 1 }) } catch (e) { threw = String(e?.message ?? e).includes('尚未设置游戏时间') }
  check(threw, '无时钟调用 advanceGameTime 仍报错')

  const sh = makeSheet('无时钟-调查员')
  const st = M.ensureMadness(sh)
  const res = M.triggerInsanity(sh, st, { type: 'temporary', tempHours: 5, boutKind: 'immediate', rounds: 3, symptomRoll: 4 })
  check(st.tempUntilAt === '' && st.bout.untilAt === '', '无时钟触发疯狂不写游戏锚点')
  const wallLeft = Date.parse(st.tempUntil) - Date.now()
  check(wallLeft > 4.9 * HOUR && wallLeft <= 5 * HOUR, '无时钟仍用真实时间 ISO 作为 tempUntil 回退')
  check(res.lines.some((l) => l.includes('UTC')), '无时钟触发文本保持旧格式（UTC）')

  const a1 = M.advanceTime(sh, { rounds: 1 })
  check(a1.text.includes('推进 1 轮（10 分钟）') && a1.text.includes('剩余 2 轮'), '无时钟按轮推进仍逐轮扣减（3→2）')
  check(a1.data.elapsedMinutes === 10 && sh.madness.bout.remainingRounds === 2, '无时钟 elapsedMinutes/remainingRounds 保持旧语义')
  const a2 = M.advanceTime(sh, { hours: 1 })
  check(sh.madness.phase === 'latent' && sh.madness.type === 'temporary' && a2.text.includes('发作结束'), '无时钟用小时推进即时发作也能正确到期（轮数被 1 小时耗尽）')
  const a3 = M.advanceTime(sh, { hours: 10 })
  check(sh.madness.type === null && sh.madness.phase === null && a3.text.includes('恢复正常'), '无时钟临时疯狂到总时长后仍恢复正常（修复前无时钟回退不变）')
})

/* ---------------- C. 发作期单位换：minutes/hours 正确减少轮数/小时 ---------------- */
console.log('\n== C. 发作期按总经过时长换算（每轮 10 分钟 / 总结按小时） ==')
const t0 = new Date(1925, 8, 15, 16, 0, 0)
{
  const sh = makeSheet('发作-即时')
  const st = M.ensureMadness(sh)
  M.triggerInsanity(sh, st, { type: 'temporary', tempHours: 10, boutKind: 'immediate', rounds: 12, symptomRoll: 4, now: t0, anchorClock: true })
  check(st.bout.untilAt === '1925-09-15T18:00:00', '即时发作 12 轮 → deadline 18:00（每轮 10 分钟）')
  const c1 = M.advanceTime(sh, { hours: 1, now: t0 })
  check(sh.madness.bout.remainingRounds === 6 && c1.text.includes('推进 1 小时') && c1.text.includes('剩余 6 轮'), '即时发作推进 1 小时 → 剩余 6 轮（不再忽略 hours）')
  check(c1.data.elapsedMinutes === 60 && sh.madness.bout.untilAt === '1925-09-15T18:00:00', '推进 1 小时 elapsedMinutes=60，绝对 deadline 不被平移')
  const c2 = M.advanceTime(sh, { minutes: 30, now: new Date(1925, 8, 15, 17, 0, 0) })
  check(sh.madness.bout.remainingRounds === 3 && c2.text.includes('推进 30 分钟') && c2.text.includes('剩余 3 轮'), '即时发作推进 30 分钟 → 剩余 3 轮')
  const c3 = M.advanceTime(sh, { minutes: 30, now: new Date(1925, 8, 15, 17, 30, 0) })
  check(sh.madness.phase === 'latent' && sh.madness.type === 'temporary' && sh.madness.bout === null, '即时发作累计到 deadline → 发作结束进入潜伏期')
  check(c3.text.includes('剩余 0 轮') && c3.text.includes('发作结束') && c3.data.elapsedMinutes === 30, '到期文本/耗时正确')
}
{
  const sh = makeSheet('发作-总结')
  const st = M.ensureMadness(sh)
  M.triggerInsanity(sh, st, { type: 'temporary', tempHours: 10, boutKind: 'summary', hours: 6, symptomRoll: 4, now: t0, anchorClock: true })
  check(st.bout.untilAt === '1925-09-15T22:00:00', '总结性发作 6 小时 → deadline 22:00')
  const s1 = M.advanceTime(sh, { minutes: 90, now: t0 })
  check(sh.madness.bout.remainingHours === 4.5 && s1.text.includes('推进 90 分钟') && s1.text.includes('剩余 4.5 小时'), '总结性发作推进 90 分钟 → 剩余 4.5 小时（不再忽略 minutes）')
  const s2 = M.advanceTime(sh, { hours: 2, now: new Date(1925, 8, 15, 17, 30, 0) })
  check(sh.madness.bout.remainingHours === 2.5 && s2.text.includes('推进 2 小时') && s2.text.includes('剩余 2.5 小时'), '总结性发作推进 2 小时 → 剩余 2.5 小时')
  const s3 = M.advanceTime(sh, { hours: 3, now: new Date(1925, 8, 15, 19, 30, 0) })
  check(sh.madness.phase === 'latent' && sh.madness.bout === null && s3.text.includes('剩余 0 小时') && s3.text.includes('发作结束'), '总结性发作到 deadline → 剩余 0 小时并进入潜伏期')
}

/* ---------------- D. 旧时间戳迁移：先疯狂后 setGameTime 不再“约 100 年后到期” ---------------- */
console.log('\n== D. 先触发（无时钟墙钟）后 setGameTime 的游戏时钟重锚 ==')
inWorkspace('d', () => {
  const camp = 'b3-set-clock'
  const s1 = makeSheet('旧版迁移-调查员')
  const st1 = M.ensureMadness(s1)
  M.triggerInsanity(s1, st1, { type: 'temporary', tempHours: 5, boutKind: 'immediate', rounds: 2, symptomRoll: 4 })
  check(st1.tempUntilAt === '' && st1.tempUntil, '无时钟先触发：只有墙钟 tempUntil，没有游戏锚点')
  const wallDeadline = Date.parse(st1.tempUntil)
  C.persistSheet(s1)

  const set1 = TM.setGameTime(camp, { at: '1925-09-15 10:00', start: true, reason: '先疯狂后补设时钟' })
  const d1 = diskSheet(s1)
  check(set1.data.madness?.changed === 1 && d1.madness.tempUntilAt === '1925-09-15T14:59:59', '首次 setGameTime 按新旧时钟偏移重锚旧数据（1925-09-15 约 15:00）')
  check(d1.madness.tempUntil !== st1.tempUntil && Date.parse(d1.madness.tempUntil) < wallDeadline - 50 * 365 * 24 * HOUR && Math.abs(TM.parseGameTime(d1.madness.tempUntilAt).getTime() - Date.parse(d1.madness.tempUntil)) < 1000, 'tempUntil 已从墙钟改写为游戏时间 deadline（仍保留剩余约 5 小时）')
  const remain1 = TM.parseGameTime(d1.madness.tempUntilAt).getTime() - TM.gameNow(camp).getTime()
  check(remain1 > 4.99 * HOUR && remain1 <= 5 * HOUR, '重锚后剩余约 5 小时，不再是约 100 年')
  check(!/100\s*年|约\s*100/.test(set1.text), 'setGameTime 文本不含“100 年”荒谬时长')
  check(d1.madness.bout.untilAt === '1925-09-15T10:20:00', '旧发作期也补上游戏锚点（10:00 + 2 轮 = 10:20）')
  const stxt = M.statusText(d1, TM.gameNow(camp))
  check(!/100\s*年/.test(stxt) && /剩余约 (4 小时 59 分钟|5 小时 0 分钟)/.test(stxt), 'status 不再显示“约 100 年后到期”，按游戏时钟显示剩余约 5 小时')

  // 旧时钟已存在，但卡上 tempUntil 仍是真实时间墙钟（升级前遗留）：走安全上限 10 小时。
  const s2 = makeSheet('旧版墙钟-调查员')
  const st2 = M.ensureMadness(s2)
  st2.type = 'temporary'
  st2.phase = 'latent'
  st2.bout = null
  st2.tempUntil = new Date(Date.now() + 5 * HOUR).toISOString()
  st2.tempUntilAt = ''
  C.persistSheet(s2)
  const set2 = TM.setGameTime(camp, { at: '1925-09-15 10:05', reason: '旧版真实时间戳迁移' })
  const d2 = diskSheet(s2)
  const migrated = set2.data.madness?.sheets?.find((x) => x.name === s2.name)
  check(!!migrated && migrated.migrated === true && migrated.tempUntilAt === '1925-09-15T20:05:00', '已有旧时钟 + 墙钟 tempUntil：钳到规则上限 10 小时后重锚（20:05）')
  check(d2.madness.tempUntilAt === '1925-09-15T20:05:00', '安全迁移结果已写回角色卡')
  check(set2.text.includes('1D10 小时上限重锚') && !/100\s*年/.test(set2.text), '迁移文本明确说明按 1D10 小时上限重锚')
  const stxt2 = M.statusText(d2, TM.gameNow(camp))
  check(stxt2.includes('剩余约 10 小时 0 分钟') && !/100\s*年/.test(stxt2), '迁移后 status 显示剩余约 10 小时（非 100 年）')
})

/* ---------------- E. 重复结算幂等 & coc_madness advance 双通道不双重扣除 ---------------- */
console.log('\n== E. 重复结算幂等与双通道一致 ==')
inWorkspace('e1', () => {
  const camp = 'b3-idem'
  TM.setGameTime(camp, { at: '1925-09-15 10:00', start: true })
  const sh = makeSheet('幂等-调查员')
  const st = M.ensureMadness(sh)
  M.triggerInsanity(sh, st, { type: 'temporary', tempHours: 5, boutKind: 'summary', hours: 1, symptomRoll: 4, now: TM.gameNow(camp), anchorClock: true })
  C.persistSheet(sh)
  const a1 = TM.advanceGameTime(camp, { hours: 1 })
  let d = diskSheet(sh)
  check(a1.data.after === '1925-09-15T11:00:00' && d.madness.phase === 'latent' && d.madness.type === 'temporary', '推进 1 小时：发作到期 → latent')
  const a2 = TM.advanceGameTime(camp, { hours: 4 })
  d = diskSheet(sh)
  check(a2.data.after === '1925-09-15T15:00:00' && d.madness.type === null && d.madness.phase === null, '再推进 4 小时：临时疯狂到期恢复正常')
  const historyLen = d.madness.history.length
  const repeat = M.settleMadnessClock(d, {
    mode: 'advance', before: TM.parseGameTime('1925-09-15 10:00'), after: TM.parseGameTime('1925-09-15 16:00'),
  })
  check(repeat.changed === false && repeat.messages.length === 0 && repeat.endedBout === false && repeat.expiredTemporary === false, '同一已结算状态重复 settleMadnessClock → changed=false、无重复消息')
  check(d.madness.history.length === historyLen && d.madness.type === null, '重复结算不再追加恢复记录（幂等）')
  const same = TM.setGameTime(camp, { at: '1925-09-15 15:00', reason: '同一时刻重复结算' })
  d = diskSheet(sh)
  check(same.data.madness?.changed === 0 && same.data.madness?.sheets?.length === 0, '同一游戏时刻重复 setGameTime → data.madness.changed=0')
  check(d.madness.history.length === historyLen && !same.text.includes('疯狂状态结算'), '重复 setGameTime 不追加历史、不重复输出结算提示')
  const s1 = TM.advanceGameTime(camp, { seconds: 1 })
  const s2 = TM.advanceGameTime(camp, { seconds: 1 })
  d = diskSheet(sh)
  check(s1.data.madness?.changed === 0 && s2.data.madness?.changed === 0 && d.madness.history.length === historyLen, '恢复后连续推进时钟也不重复结算/记历史')
})

inWorkspace('e2', () => {
  const camp = 'b3-combo'
  TM.setGameTime(camp, { at: '1925-09-15 10:00', start: true })
  const sh = makeSheet('双通道-调查员')
  const st = M.ensureMadness(sh)
  M.triggerInsanity(sh, st, { type: 'temporary', tempHours: 10, boutKind: 'immediate', rounds: 4, symptomRoll: 4, now: TM.gameNow(camp), anchorClock: true })
  C.persistSheet(sh)

  // 模拟 index.js 的 coc_madness advance：先 M.advanceTime 改内存，再 TM.autoAdvance 同一 delta（自动结算磁盘旧值），最后 persistSheet 内存。
  const live = C.loadSheet(sh.name)?.sheet
  const out1 = M.advanceTime(live, { rounds: 2, now: TM.gameNow(camp) })
  check(live.madness.bout.remainingRounds === 2 && out1.data.elapsedMinutes === 20, 'M.advanceTime rounds:2：4→2 轮，elapsedMinutes=20')
  const adv1 = TM.advanceGameTime(camp, { minutes: out1.data.elapsedMinutes }, { reason: '疯狂状态推进（测试模拟）' })
  check(display(camp) === '1925-09-15 10:20:00', 'autoAdvance 同一 delta → 游戏时钟 10:20')
  const disk1 = diskSheet(sh)
  check(disk1.madness.bout.remainingRounds === 2 && disk1.madness.bout.untilAt === '1925-09-15T10:40:00', '独立结算磁盘旧值同样得到 2 轮（绝对值扣减，不再扣成 0）')
  check(adv1.data.madness?.changed === 1, 'autoAdvance 的 data.madness 报告磁盘结算变化')
  C.persistSheet(live) // index.js 最后写回内存卡
  const after1 = diskSheet(sh)
  check(after1.madness.bout.remainingRounds === 2, 'index 式写回后最终剩 2 轮（无双重扣除）')

  const out2 = M.advanceTime(live, { minutes: 10, now: TM.gameNow(camp) })
  check(live.madness.bout.remainingRounds === 1 && out2.data.elapsedMinutes === 10, '再推进 10 分钟：2→1 轮')
  TM.advanceGameTime(camp, { minutes: out2.data.elapsedMinutes })
  C.persistSheet(live)
  const after2 = diskSheet(sh)
  check(after2.madness.bout.remainingRounds === 1 && display(camp) === '1925-09-15 10:30:00', '写回后仍剩 1 轮，时钟 10:30')

  const out3 = M.advanceTime(live, { minutes: 10, now: TM.gameNow(camp) })
  check(live.madness.phase === 'latent' && live.madness.bout === null && out3.text.includes('发作结束'), '最后 10 分钟推进到 10:40：内存状态进入 latent')
  TM.advanceGameTime(camp, { minutes: out3.data.elapsedMinutes })
  C.persistSheet(live)
  const after3 = diskSheet(sh)
  check(after3.madness.phase === 'latent' && after3.madness.type === 'temporary' && after3.madness.bout === null, '最终落盘为 latent、仍为临时性疯狂')
  check(after3.madness.tempUntilAt === '1925-09-15T20:00:00' && display(camp) === '1925-09-15 10:40:00', '临时疯狂绝对 deadline 保持 20:00 不被平移，时钟 10:40')
})

console.log(failures ? `\n有 ${failures} 项失败 ✗` : '\n全部通过 ✓')
process.exitCode = failures ? 1 : 0
