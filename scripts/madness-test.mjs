// madness-test.mjs — 第八章「理智」疯狂状态机离线测试（不启动 DSH；假 ctx + 可控随机数）。
// 用法：node scripts/madness-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-madness-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const M = await import('../lib/madness.js')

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
function pushD100Multi(unitsDigit, tensDigits) {
  pushDie(10, unitsDigit === 0 ? 10 : unitsDigit)
  for (const t of tensDigits) pushDie(10, t === 0 ? 10 : t)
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
check(names.includes('coc_madness'), 'coc_madness 已注册')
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

const load = () => C.loadSheet('沈砚秋').sheet
function reset({ san = 65, int = 80, mythos = 0, background = '民俗学讲师，专栏作家。' } = {}) {
  const s = load()
  s.attributes = { ...(s.attributes ?? {}), INT: int }
  s.derived = { ...(s.derived ?? {}), hp: { current: 10, max: 10 }, san: { current: san, max: 99 - mythos } }
  s.skills = { ...(s.skills ?? {}) }
  if (mythos) s.skills['克苏鲁神话'] = mythos
  else delete s.skills['克苏鲁神话']
  s.background = background
  s.growthMarks = []
  M.clearMadness(s)
  C.persistSheet(s)
  return s
}
function setIndefinite(san = 30) {
  reset({ san })
  const s = load()
  const st = M.ensureMadness(s)
  st.type = 'indefinite'
  st.phase = 'latent'
  st.since = new Date().toISOString()
  C.persistSheet(s)
  return s
}

console.log('\n== 1. 表数据与纯函数 ==')
{
  const T = M.loadTables()
  check(T.boutImmediate.length === 10 && T.boutSummary.length === 10, '表Ⅶ/表Ⅷ 各 10 条')
  check(T.phobias.length === 100 && T.manias.length === 100, '表Ⅸ/表Ⅹ 各 100 条')
  check(M.tableResult('phobia', 42).data.name === '恐血症', '表Ⅸ 42 = 恐血症')
  check(M.tableResult('immediate', 9).data.name === '恐惧', '表Ⅶ 9 = 恐惧')
  check(M.tableResult('summary', 3).data.name === '遍体鳞伤', '表Ⅷ 3 = 遍体鳞伤')
  check(M.parseLoss('1/1d10').max === 10 && M.parseLoss('0/1d6').max === 6, '损失表达式最大值解析')
  check(M.maxSanity({ skills: { '克苏鲁神话': 6 } }) === 93, '最大理智 = 99 − 克苏鲁神话')
}

console.log('\n== 2. 普通 SAN 检定、临时性疯狂与发作/潜伏 ==')
await call('coc_sheet', { action: 'use', name: '沈砚秋' })
{
  reset({ san: 65 })
  pushD100(30)
  let v = await call('coc_san', { loss: '1/1d6', label: '普通成功' })
  check(v.data.ok === true && v.data.delta === 1 && v.data.after === 64 && drain() === 0, '成功：损失 1，SAN 65 → 64')
  check(C.derivedNum(load().derived, 'san') === 64 && load().madness.dailyLoss.lost === 1, 'SAN 与每日累计已写入角色卡')

  reset({ san: 65 })
  pushD100(70); pushDie(6, 4)
  v = await call('coc_san', { loss: '1/1d6', label: '失败' })
  check(v.data.ok === false && v.data.delta === 4 && v.data.after === 61, '失败：损失 4，SAN 65 → 61')
  check(v.data.triggered.temporary === false && v.data.triggered.indefinite === false, '单次损失 4 不触发疯狂')
  check(load().madness.dailyLoss.lost === 4, '每日累计 4')
  check(drain() === 0, '队列耗尽')

  reset({ san: 65 })
  pushD100(70); pushDie(6, 5) // 失败，损失 5
  pushD100(20) // INT 80 成功
  pushDie(10, 5) // 临时性疯狂 5 小时
  pushDie(10, 2); pushDie(10, 4) // 表Ⅶ 2 假性残疾，持续 4 轮
  v = await call('coc_san', { loss: '0/1d6', label: '低语' })
  check(v.data.delta === 5 && v.data.after === 60, '单次损失 ≥5，SAN 65 → 60')
  check(v.data.triggered.int?.roll === 20 && v.data.triggered.int?.ok === true, 'INT 检定 20 ≤ 80 成功')
  check(v.data.triggered.temporary === true && v.data.triggered.bout === true, '进入临时性疯狂并开始发作')
  let s = load()
  let st = s.madness
  check(st.type === 'temporary' && st.phase === 'bout' && st.bout.roll === 2 && st.bout.rounds === 4 && st.bout.remainingRounds === 4, '发作：表Ⅶ 2 假性残疾 4 轮')
  check(typeof st.tempUntil === 'string' && st.tempUntil.length > 0 && drain() === 0, '临时性疯狂 1D10 小时期限已记录，队列耗尽')
  check(M.statusText(s).includes('发作中'), 'statusText 显示发作中')

  v = await call('coc_san', { loss: '0/1d6' })
  check(v.data.skipped === true && v.data.reason === 'in-bout-immunity' && drain() === 0 && C.derivedNum(load().derived, 'san') === 60, '发作期间免疫，不掷骰不扣 SAN')

  v = await call('coc_madness', { action: 'advance', rounds: 4 })
  check(v.data.phase === 'latent' && v.data.type === 'temporary' && drain() === 0, '推进 4 轮：发作结束，进入潜伏期')

  pushD100(70); pushDie(6, 1) // 潜伏期再损失 1
  pushDie(10, 3); pushDie(10, 5) // 表Ⅶ 3 暴力倾向，5 轮
  v = await call('coc_san', { loss: '0/1d6' })
  s = load(); st = s.madness
  check(v.data.delta === 1 && v.data.after === 59 && v.data.triggered.bout === true, '潜伏期任何理智损失 → 立刻再次发作')
  check(st.phase === 'bout' && st.bout.roll === 3 && st.bout.rounds === 5 && st.type === 'temporary', '再发作：表Ⅶ 3 暴力倾向 5 轮')
  check(drain() === 0, '队列耗尽')

  v = await call('coc_madness', { action: 'advance', rounds: 5 })
  check(v.data.phase === 'latent' && v.data.type === 'temporary', '再推进 5 轮：再次进入潜伏期')
  v = await call('coc_madness', { action: 'endTemporary' })
  check(v.data.type === null && v.data.phase === null && load().madness.type === null, '临时性疯狂结束：恢复正常')
}

console.log('\n== 3. 大失败 ==')
{
  reset({ san: 65 })
  pushD100(100) // 大失败
  pushD100(50) // INT 80 成功
  pushDie(10, 8) // 临时性疯狂 8 小时
  pushDie(10, 1); pushDie(10, 6) // 表Ⅶ 1 失忆 6 轮
  const v = await call('coc_san', { loss: '0/1d10' })
  const s = load()
  check(v.data.fumble === true && v.data.result === '大失败' && v.data.delta === 10 && v.data.after === 55, '大失败：损失本次最大 10 点，SAN 65 → 55')
  check(v.data.triggered.temporary === true && s.madness.type === 'temporary', '损失 10 ≥5，INT 成功 → 临时性疯狂')
  check(s.madness.bout.roll === 1 && s.madness.bout.rounds === 6 && drain() === 0, '发作：表Ⅶ 1 失忆 6 轮，队列耗尽')
}

console.log('\n== 4. 不定性疯狂（每日阈值） ==')
{
  reset({ san: 30 })
  pushD100(40); pushDie(8, 6) // 失败，损失 6
  pushDie(10, 5); pushDie(10, 4) // 表Ⅶ 5 人际依赖 4 轮
  let v = await call('coc_san', { loss: '0/1d8' })
  let s = load()
  check(v.data.delta === 6 && v.data.after === 24 && v.data.triggered.indefinite === true, '当日累计 6 ≥ ceil(30/5)=6 → 不定性疯狂')
  check(s.madness.type === 'indefinite' && s.madness.phase === 'bout' && s.madness.bout.roll === 5 && s.madness.bout.rounds === 4 && s.madness.tempUntil === '', '不定性疯狂：表Ⅶ 5 人际依赖 4 轮，无临时期限')
  check(drain() === 0, '队列耗尽')

  v = await call('coc_madness', { action: 'advance', rounds: 4 })
  check(v.data.phase === 'latent' && v.data.type === 'indefinite', '发作结束后仍为不定性疯狂·潜伏期')
  await expectThrow(() => call('coc_madness', { action: 'endTemporary' }), '不定性疯狂', '不定性疯狂不能自动结束')
}

console.log('\n== 5. 每月治疗（私人护理 / 收容所） ==')
{
  setIndefinite(30)
  pushD100(20); pushDie(3, 2); pushD100(30) // 治疗成功，+2 SAN，理智检定成功
  let v = await call('coc_madness', { action: 'treat' })
  let s = load()
  check(v.data.success === true && v.data.gain === 2 && v.data.after === 32 && v.data.recovered === true, '私人护理成功：+1D3=2 → SAN 32，随后理智检定成功 → 康复')
  check(s.madness.type === null && s.madness.phase === null && drain() === 0, '不定性疯狂已清除，队列耗尽')

  setIndefinite(30)
  pushD100(97); pushDie(6, 4) // 96–100 拒绝治疗，−1D6
  v = await call('coc_madness', { action: 'treat' })
  s = load()
  check(v.data.success === false && v.data.lost === 4 && v.data.after === 26, '96–100 拒绝治疗：失去 1D6=4，SAN 30 → 26')
  check(s.madness.type === 'indefinite' && drain() === 0, '仍为不定性疯狂，队列耗尽')

  setIndefinite(30)
  pushD100(60)
  v = await call('coc_madness', { action: 'treat', mode: 'asylum', threshold: 50 })
  s = load()
  check(v.data.success === false && v.data.threshold === 50 && v.data.after === undefined, '收容所 01–50：60 无效')
  check(C.derivedNum(s.derived, 'san') === 30 && s.madness.type === 'indefinite' && drain() === 0, 'SAN 不变，仍为不定性疯狂，队列耗尽')

  setIndefinite(30)
  pushD100(10); pushDie(3, 1); pushD100(50) // 治疗成功 +1，理智检定失败
  v = await call('coc_madness', { action: 'treat' })
  s = load()
  check(v.data.success === true && v.data.gain === 1 && v.data.after === 31 && !v.data.recovered, '治疗成功 +1 SAN → 31，但随后理智检定失败')
  check(s.madness.type === 'indefinite' && drain() === 0, '未康复，仍为不定性疯狂，队列耗尽')
}

console.log('\n== 6. 心理治疗 ==')
{
  reset({ san: 20 })
  pushD100(10); pushDie(3, 3)
  let v = await call('coc_madness', { action: 'psychotherapy', target: 50 })
  check(v.data.ok === true && v.data.gain === 3 && v.data.after === 23 && drain() === 0, '成功：理智 +1D3=3 → 23')

  reset({ san: 20 })
  pushD100(100); pushDie(6, 5)
  v = await call('coc_madness', { action: 'psychotherapy', target: 50 })
  check(v.data.ok === false && v.data.result === '大失败' && v.data.lost === 5 && v.data.after === 15, '大失败：失去 1D6=5，SAN 20 → 15')

  reset({ san: 30 })
  v = await call('coc_madness', { action: 'addSymptom', cureKind: 'phobia', symptomRoll: 42 })
  check(v.data.entry.name === '恐血症' && v.data.added === true && load().background.includes('恐血症'), 'addSymptom：记录恐血症并写入背景')
  pushD100(10); pushD100(30) // 心理治疗成功 + 治愈症状的理智检定成功
  v = await call('coc_madness', { action: 'psychotherapy', target: 50, cureKind: 'phobia', cureIndex: 1 })
  let s = load()
  check(v.data.cured === '恐血症' && v.data.ok === true && v.data.sanCheck?.ok === true, '双检定成功：治愈恐血症')
  check(s.madness.phobias.length === 0 && !s.background.includes('恐血症') && C.derivedNum(s.derived, 'san') === 30, '恐惧症与背景条目已移除，不获得理智值，队列耗尽')
  check(drain() === 0, '队列耗尽')

  reset({ san: 30 })
  await call('coc_madness', { action: 'addSymptom', cureKind: 'phobia', symptomRoll: 42 })
  pushD100(10); pushD100(80) // 心理治疗成功，但理智检定失败
  v = await call('coc_madness', { action: 'psychotherapy', target: 50, cureKind: 'phobia', cureName: '恐血' })
  s = load()
  check(!v.data.cured && s.madness.phobias.length === 1 && s.background.includes('恐血症') && C.derivedNum(s.derived, 'san') === 30, '理智检定失败：症状保留，理智不变')
  check(drain() === 0, '队列耗尽')
}

console.log('\n== 7. 自救 ==')
{
  reset({ san: 30 })
  pushD100(20); pushDie(6, 5)
  let v = await call('coc_madness', { action: 'selfHelp', anchor: '民俗学讲师' })
  check(v.data.ok === true && v.data.gain === 5 && v.data.after === 35 && drain() === 0, '成功：理智 +1D6=5 → 35')

  reset({ san: 30 })
  pushD100(90)
  v = await call('coc_madness', { action: 'selfHelp', anchor: '民俗学讲师' })
  check(v.data.ok === false && v.data.after === 29 && v.data.backgroundRemoved === false, '失败：理智 −1 → 29，背景条目保留（不自动删除）')
  check(load().background.includes('民俗学讲师') && drain() === 0, '背景未变，队列耗尽')

  reset({ san: 30 })
  {
    const s0 = load()
    const st0 = M.ensureMadness(s0)
    st0.type = 'indefinite'; st0.phase = 'latent'
    C.persistSheet(s0)
  }
  v = await call('coc_madness', { action: 'setKey', text: '母亲' })
  check(v.data.keyConnection === '母亲' && load().background.includes('母亲'), 'setKey：设定关键连接并写入背景')
  pushD100Multi(2, [2, 1]); pushDie(6, 4) // 奖励骰取低 12 ≤ 30
  v = await call('coc_madness', { action: 'selfHelp', anchor: '母亲', keyConnection: true })
  let s = load()
  check(v.data.keyConnection === true && v.data.roll === 12 && v.data.ok === true && v.data.gain === 4 && v.data.after === 34, '使用关键连接（奖励骰取低 12）：成功，+4 → 34')
  check(v.data.recovered === true && s.madness.type === null && drain() === 0, '关键连接生效：从不定性疯狂恢复，队列耗尽')

  reset({ san: 30 })
  {
    const s0 = load()
    const st0 = M.ensureMadness(s0)
    st0.type = 'indefinite'; st0.phase = 'latent'
    C.persistSheet(s0)
  }
  await call('coc_madness', { action: 'setKey', text: '母亲' })
  pushD100Multi(8, [4, 9]) // 奖励骰取低 48 > 30
  v = await call('coc_madness', { action: 'selfHelp', anchor: '母亲', keyConnection: true })
  s = load()
  check(v.data.roll === 48 && v.data.ok === false && v.data.after === 29, '关键连接自救失败：理智 −1 → 29')
  check(s.madness.keyConnectionLost === true && s.madness.keyConnection === '' && s.madness.type === 'indefinite', '失去关键连接，仍为不定性疯狂')
  check(drain() === 0, '队列耗尽')

  reset({ san: 30 })
  {
    const s0 = load()
    const st0 = M.ensureMadness(s0)
    st0.type = 'temporary'; st0.phase = 'bout'; st0.bout = { kind: 'immediate', roll: 1, name: '失忆', rounds: 3, remainingRounds: 3 }
    C.persistSheet(s0)
  }
  await expectThrow(() => call('coc_madness', { action: 'selfHelp', anchor: '民俗学讲师' }), '发作', '疯狂发作期间无法自救')
}

console.log('\n== 8. 现实认知检定 ==')
{
  reset({ san: 50 })
  pushD100(30)
  let v = await call('coc_madness', { action: 'realityCheck' })
  check(v.data.ok === true && load().madness.realityResist === true && C.derivedNum(load().derived, 'san') === 50, '成功：看穿幻觉，获得抗性，不扣 SAN')

  reset({ san: 50 })
  pushD100(70)
  v = await call('coc_madness', { action: 'realityCheck' })
  check(v.data.ok === false && v.data.after === 49 && load().madness.realityResist === false, '失败：理智 −1 → 49')

  reset({ san: 50 })
  {
    const s0 = load()
    const st0 = M.ensureMadness(s0)
    st0.type = 'temporary'; st0.phase = 'latent'
    st0.tempUntil = new Date(Date.now() + 3600 * 1000).toISOString()
    C.persistSheet(s0)
  }
  pushD100(70); pushDie(10, 4); pushDie(10, 3)
  v = await call('coc_madness', { action: 'realityCheck' })
  let s = load()
  check(v.data.ok === false && v.data.after === 49 && v.data.bout === true, '潜伏期失败：理智 −1 并立刻发作')
  check(s.madness.phase === 'bout' && s.madness.bout.roll === 4 && s.madness.bout.rounds === 3 && drain() === 0, '发作：表Ⅶ 4 偏执 3 轮，队列耗尽')
}

console.log('\n== 9. 时间推进与临时性疯狂到期 ==')
{
  reset({ san: 50 })
  {
    const s0 = load()
    const st0 = M.ensureMadness(s0)
    st0.type = 'temporary'; st0.phase = 'latent'
    st0.tempUntil = new Date(Date.now() - 60000).toISOString()
    C.persistSheet(s0)
  }
  const v = await call('coc_madness', { action: 'advance', minutes: 1 })
  check(v.data.type === null && v.data.phase === null && load().madness.type === null, '临时性疯狂 1D10 小时到期：恢复正常')
}

console.log('\n== 10. 习惯恐惧 ==')
{
  reset({ san: 50, background: '民俗学讲师。' })
  pushD100(60); pushDie(6, 6); pushD100(90) // 失败损失 6；INT 80 失败
  let v = await call('coc_san', { loss: '0/1d6', source: '深潜者' })
  let s = load()
  check(v.data.delta === 6 && v.data.after === 44 && v.data.habituation?.lost === 6 && v.data.habituation?.cap === 6, '首次遭遇深潜者：损失 6（上限 6），SAN 44')
  check(v.data.triggered.temporary === false && s.madness.type === null && drain() === 0, 'INT 检定 90 失败：不进入疯狂，队列耗尽')

  v = await call('coc_san', { loss: '0/1d6', source: '深潜者' })
  check(v.data.skipped === true && v.data.reason === 'habituated' && drain() === 0 && C.derivedNum(load().derived, 'san') === 44, '已习惯：同一来源不再检定、不再损失理智')

  v = await call('coc_madness', { action: 'tick' })
  check(v.data.changes.length === 1 && load().madness.encounters['深潜者'].lost === 5, '幕间：习惯恐惧累计 6 → 5')

  pushD100(60); pushDie(6, 4) // 失败，掷 4，但剩余容量只有 1
  v = await call('coc_san', { loss: '0/1d6', source: '深潜者' })
  s = load()
  check(v.data.delta === 1 && v.data.after === 43 && s.madness.encounters['深潜者'].lost === 6, '再次遭遇：损失封顶为 1，SAN 43，累计回到 6/6')
  check(v.text.includes('习惯恐惧') && drain() === 0, '文本提示封顶，队列耗尽')
}

console.log('\n== 11. 神话引发的疯狂（克苏鲁神话副作用） ==')
{
  reset({ san: 20, int: 80, background: '民俗学讲师。' })
  pushD100(50); pushDie(10, 6) // 失败损失 6
  pushDie(10, 9); pushDie(10, 3); pushDie(100, 42) // 表Ⅶ 9 恐惧 → 表Ⅸ 42 恐血症，3 轮
  const v = await call('coc_san', { loss: '0/1d10', mythos: true })
  const s = load()
  const st = s.madness
  check(v.data.delta === 6 && v.data.triggered.indefinite === true && st.type === 'indefinite', '当日累计 6 ≥ ceil(20/5)=4 → 不定性疯狂')
  check(st.bout.roll === 9 && st.bout.fear?.roll === 42 && st.bout.fear?.name === '恐血症' && st.bout.rounds === 3, '发作：表Ⅶ 9 恐惧 → 表Ⅸ 42 恐血症，持续 3 轮')
  check(st.mythosInsanities === 1 && s.skills['克苏鲁神话'] === 5 && s.derived.san.max === 94 && C.derivedNum(s.derived, 'san') === 14, '首次神话疯狂：克苏鲁神话 +5，最大理智 94，当前 14')
  check(drain() === 0, '队列耗尽')

  const t = await call('coc_table', { table: 'phobia', roll: 42 })
  check(t.data.name === '恐血症' && t.text.includes('表Ⅸ'), 'coc_table 掷表：表Ⅸ 42 恐血症')
}

Math.random = realRandom
fs.rmSync(tmpHome, { recursive: true, force: true })
console.log(failures ? `\n${failures} 个断言失败 ✗` : '\n全部通过 ✓')
process.exit(failures ? 1 : 0)
