// batch3-magic-test.mjs — 审计第 12 项「魔法学习/施放链路修复」回归测试（离线，不启动 DSH）。
// 覆盖：通神术子法术继承与分类条目拒绝、请神术/束缚术候选词归一化、交叉引用典籍与防环、
// 「消耗（…）」条件变体（血肉熔解术）、精读 12 次硬上限与周数保护、fromBook/force。
// 用法：node scripts/batch3-magic-test.mjs（可用 DSH_HOME 指定临时目录）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const BASE = path.join(os.tmpdir(), 'coc7e-b3-magic')
const envHome = process.env.DSH_HOME
const envBase = envHome ? path.basename(envHome.replace(/[\\/]+$/, '')) : ''
const tmpHome = envHome && envBase.startsWith('b3-magic-') && path.resolve(envHome).replace(/\\/g, '/').startsWith(path.resolve(BASE).replace(/\\/g, '/'))
  ? envHome : path.join(BASE, `b3-magic-${Date.now()}`)
process.env.DSH_HOME = tmpHome
fs.mkdirSync(tmpHome, { recursive: true })

const MG = await import('../lib/magic.js')
const ctl = MG.createMagicController()

let passed = 0
let failed = 0
const realRandom = Math.random
Math.random = () => 0.5 // 固定骰值：1D4=3、1D6=4、1D10=6（避免测试依赖随机数）

function check(cond, msg) {
  if (cond) { passed++; console.log('  ok -', msg) }
  else { failed++; console.error('  FAIL -', msg) }
}
function section(title) { console.log(`\n== ${title} ==`) }
function expectThrow(fn, needles, msg) {
  try {
    fn()
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const text = String(e?.message ?? e)
    const ns = Array.isArray(needles) ? needles : [needles]
    check(ns.every((n) => text.includes(n)), `${msg} → 「${text.slice(0, 150)}」`)
  }
}
function makeSheet(over = {}) {
  return {
    name: '批三魔法测试员', occupation: '记者', age: 30, era: '1920s', gender: '女',
    attributes: { STR: 50, CON: 60, SIZ: 60, DEX: 70, APP: 50, INT: 70, POW: 65, EDU: 70 },
    derived: {
      hp: { current: 12, max: 12 }, mp: { current: 13, max: 13 }, san: { current: 65, max: 99 },
      luck: { current: 50, max: 50 }, mov: 8, db: '0', build: 0,
    },
    skills: { 英语: 60, 拉丁文: 50, 阿拉伯文: 50, 希腊文: 50, 德语: 50, 法语: 50, 克苏鲁神话: 0 },
    conditions: {}, items: [], magic: { believer: true },
    ...over,
  }
}
function tryCall(fn) {
  try { return fn() } catch (e) { return { text: `THROW: ${e?.message ?? e}`, data: {}, error: e } }
}

console.log(`DSH_HOME=${process.env.DSH_HOME}`)
try {
  /* ---------------------------------------------------------------- */
  section('1. 通神术子法术继承父消耗 / 总条目仍拒绝学习与施放')
  const parent = MG.resolveSpell('通神术')
  const parentCost = MG.costSource(parent)
  check(parent.id === 'spell-042' && parentCost.raw === '5点POW；1D6点理智值' && parentCost.inheritedFrom === '',
    '父条目 spell-042 通神术的成本原文为「5点POW；1D6点理智值」')
  const childIds = ['spell-043', 'spell-044', 'spell-045', 'spell-046', 'spell-047', 'spell-048', 'spell-049']
  for (const id of childIds) {
    const e = MG.resolveSpell(id)
    const cs = MG.costSource(e)
    const cc = MG.resolveCastCost(e, {})
    check(cs.raw === parentCost.raw && cs.inheritedFrom === '通神术', `${id} ${e.name} 继承「通神术」消耗`)
    check(cc.pow === 5 && cc.mp === 0 && cc.san === 4 && cc.condition === '' && cc.inheritedFrom === '通神术',
      `${id} 施放成本解析：POW 5、SAN 1D6=4、无 MP`)
  }
  {
    const s = makeSheet()
    expectThrow(() => ctl.learnSpell(s, { spell: '通神术', source: 'book', fromBook: 'book-021', force: true, auto: true }),
      ['分类/总述'], '「通神术」总条目即使 fromBook+force 也拒绝学习')
    expectThrow(() => ctl.learnSpell(s, { spell: 'spell-042', source: 'teacher', auto: true }),
      ['分类/总述'], 'spell-042 总条目即使教师来源也拒绝学习')
    expectThrow(() => ctl.castSpell(s, { spell: 'spell-042', auto: true }),
      ['分类/总述'], 'spell-042 总条目拒绝施放')
    expectThrow(() => ctl.learnSpell(s, { spell: '请神术与送神术', source: 'teacher', auto: true }),
      ['分类/总述'], '「请神术与送神术」分类条目仍拒绝学习')
  }
  for (const id of childIds) {
    const s = makeSheet()
    const lr = ctl.learnSpell(s, { spell: id, source: 'teacher', auto: true })
    check(lr.data.success === true && s.magic.spells[id]?.learned === true && s.magic.spells[id]?.source === 'teacher',
      `${id} 可通过教学学习（不再被通神术后缀误判为分类）`)
    const cr = tryCall(() => ctl.castSpell(s, { spell: id, auto: true }))
    check(cr.data?.success === true && cr.data?.cost?.pow === 5 && cr.data?.cost?.san === 4 && cr.data?.cost?.inheritedFrom === '通神术'
      && typeof cr.text === 'string' && cr.text.includes('继承自「通神术」'),
      `${id} 可施放：记录继承自「通神术」、消耗 POW 5 与 SAN 1D6=4`)
    check(s.attributes.POW === 60 && s.derived.san.current === 61 && s.derived.mp.current === 12 && s.derived.mp.max === 12,
      `${id} 实际支付：POW 65→60、SAN 65→61、MP 上限 13→12 且当前 12`)
  }

  /* ---------------------------------------------------------------- */
  section('2. 请神术 / 束缚术候选词归一化')
  {
    const s = makeSheet()
    ctl.readBook(s, { book: 'book-003', mode: 'skim', auto: true })
    const lr = tryCall(() => ctl.learnSpell(s, { spell: '阿撒托斯请神术', source: 'book', book: 'book-003', auto: true }))
    check(lr.data?.success === true && lr.data?.book === 'book-003' && s.magic.spells['spell-013']?.learned === true,
      'book-003 学「阿撒托斯请神术」成功（匹配「阿撒托斯请/送神术」）')
  }
  {
    const s = makeSheet()
    ctl.readBook(s, { book: 'book-002', mode: 'skim', auto: true })
    const lr = tryCall(() => ctl.learnSpell(s, { spell: '拜亚基束缚术', source: 'book', book: 'book-002', auto: true }))
    check(lr.data?.success === true && lr.data?.book === 'book-002' && s.magic.spells['spell-099']?.learned === true,
      'book-002 学「拜亚基束缚术」成功（匹配「拜亚基召唤/束缚术」）')
    const mpBefore = s.derived.mp.current
    const sanBefore = s.derived.san.current
    const cr = tryCall(() => ctl.castSpell(s, { spell: '拜亚基束缚术', auto: true, mpCost: 3 }))
    check(cr.data?.success === true && cr.data?.cost?.mp === 3 && cr.data?.cost?.san === 1
      && cr.data?.cost?.inheritedFrom === '独立束缚术' && cr.data?.cost?.raw === '可变的魔法值；1点理智值',
      '拜亚基束缚术施放：KP 指定 MP 3 + 继承独立束缚术的 SAN 1')
    check(mpBefore === 13 && sanBefore === 61 && s.derived.mp.current === 10 && s.derived.san.current === 60,
      '实际支付：泛读后 MP 13→10、SAN 61→60（泛读神话典籍的理智上限损失如实计入）')
  }
  {
    const base1 = MG.costSource(MG.resolveSpell('请神术'))
    const base2 = MG.costSource(MG.resolveSpell('送神术'))
    check(base1.raw.length > 0 && base1.inheritedFrom === '' && base2.raw.length > 0 && base2.inheritedFrom === '',
      '基础法术「请神术」「送神术」仍读取自身消耗，未被分类集合误伤')
    const cases = [
      ['book-002', '黑山羊幼崽束缚术'],
      ['book-002', '空鬼束缚术'],
      ['book-006', '克图格亚请神术'],
      ['book-021', '哈斯塔请神术'],
      ['book-016', '阿撒托斯请神术'],
    ]
    for (const [book, spell] of cases) {
      const s = makeSheet()
      tryCall(() => ctl.readBook(s, { book, mode: 'skim', auto: true }))
      const lr = tryCall(() => ctl.learnSpell(s, { spell, source: 'book', book, auto: true }))
      check(lr.data?.success === true && lr.data?.book === book, `${book} 学「${spell}」成功`)
    }
  }

  /* ---------------------------------------------------------------- */
  section('3. 交叉引用典籍（递归解析 + 同名版本筛选 + 防环）')
  const xrefs = [
    ['book-022', 'spell-015', 'book-021', 'book-022（希腊文《死灵之书》）→《阿齐夫》：学哈斯塔请神术成功'],
    ['book-023', 'spell-015', 'book-021', 'book-023（拉丁文《死灵之书》）→《阿齐夫》：学哈斯塔请神术成功'],
    ['book-005', 'spell-050', 'book-004', 'book-005（法文《伊波恩之书》）→「拉丁文版」book-004：学纳克-提特障壁创建术成功'],
    ['book-019', 'spell-035', 'book-018', 'book-019（英文《不可名状的教团》）→「德文版」book-018：学米-戈联络术成功'],
    ['book-025', 'spell-015', 'book-021', 'book-025《萨塞克斯手稿》→《阿齐夫》：学哈斯塔请神术成功'],
  ]
  for (const [book, spell, , label] of xrefs) {
    const s = makeSheet()
    tryCall(() => ctl.readBook(s, { book, mode: 'skim', auto: true }))
    const lr = tryCall(() => ctl.learnSpell(s, { spell, source: 'book', book, auto: true }))
    check(lr.data?.success === true && lr.data?.book === book, label)
  }
  {
    const s = makeSheet()
    tryCall(() => ctl.readBook(s, { book: 'book-022', mode: 'skim', auto: true }))
    const lr = tryCall(() => ctl.learnSpell(s, { spell: 'spell-015', source: 'book', auto: true }))
    check(lr.data?.success === true && lr.data?.book === 'book-022', '只泛读 book-022、不传 book：自动发现来源经交叉引用命中成功')
  }
  {
    const s = makeSheet()
    tryCall(() => ctl.readBook(s, { book: 'book-003', mode: 'skim', auto: true }))
    expectThrow(() => ctl.learnSpell(s, { spell: 'spell-050', source: 'book', book: 'book-003', auto: true }),
      ['似乎没有', '纳克-提特障壁创建术'], '英文版 book-003 未列 spell-050 → 不误用拉丁文版 book-004 的列表')
    check(!s.magic.spells['spell-050']?.learned, '误配校验失败后未记为已学会')
    const s2 = makeSheet()
    tryCall(() => ctl.readBook(s2, { book: 'book-020', mode: 'skim', auto: true }))
    expectThrow(() => ctl.learnSpell(s2, { spell: 'spell-015', source: 'book', book: 'book-020', auto: true }),
      ['似乎没有', '哈斯塔请神术'], 'book-020「建议法术：无」不会命中交叉引用法术')
  }
  {
    // 只在测试进程内临时把 book-021 的建议法术改成自引用，用来验证 visited 防环；finally 还原，不写数据文件。
    const b21 = MG.resolveBook('book-021')
    const origin = b21.fields['建议法术']
    try {
      b21.fields['建议法术'] = '与《阿齐夫》相同。'
      const s = makeSheet()
      tryCall(() => ctl.readBook(s, { book: 'book-022', mode: 'skim', auto: true }))
      let err = null
      try { ctl.learnSpell(s, { spell: 'spell-050', source: 'book', book: 'book-022', auto: true }) } catch (e) { err = e }
      check(err && err instanceof Error && err.message.includes('似乎没有') && !(err instanceof RangeError),
        '自引用典籍 book-021→自身：visited 防环返回不匹配，无栈溢出')
      check(s.magic.spells['spell-050']?.learned !== true, '防环路径未误授予法术')
    } finally {
      b21.fields['建议法术'] = origin
    }
    const s = makeSheet()
    tryCall(() => ctl.readBook(s, { book: 'book-022', mode: 'skim', auto: true }))
    const lr = tryCall(() => ctl.learnSpell(s, { spell: 'spell-015', source: 'book', book: 'book-022', auto: true }))
    check(lr.data?.success === true, '临时改写还原后，book-022 交叉引用仍正常命中')
  }

  /* ---------------------------------------------------------------- */
  section('4. 血肉熔解术 spell-077 与「消耗（…）」条件变体')
  const spell77 = MG.resolveSpell('spell-077')
  const cs77 = MG.costSource(spell77)
  check(spell77.name === '血肉熔解术' && cs77.raw === '每15SIZ死肉1点魔法值；1D4点理智值' && cs77.condition === '无生命的血肉' && cs77.inheritedFrom === '',
    'spell-077 默认读取 fields 键「消耗（无生命的血肉）」')
  check(Array.isArray(cs77.variants) && cs77.variants.some((v) => v.condition === '活的血肉' && v.raw === '每15SIZ活肉5点魔法值；1D6点理智值'),
    '从 fields 变体键 + 原文「消耗（…）：…」行补全「活的血肉」变体')
  const ccDead = MG.resolveCastCost(spell77, { units: 30 })
  check(ccDead.condition === '无生命的血肉' && ccDead.mp === 2 && ccDead.san === 3 && ccDead.pow === 0,
    '死肉 30 SIZ：MP 每15SIZ 1点 ×2 = 2；SAN 1D4=3（单次掷骰）')
  check(ccDead.parts?.mp?.times === 2 && ccDead.parts?.san?.times === 1,
    '死肉变体：MP 按 30/15 计 2 次，SAN 仍只掷一次')
  const ccLive = MG.resolveCastCost(spell77, { units: 30, costVariant: '活的血肉' })
  check(ccLive.condition === '活的血肉' && ccLive.mp === 10 && ccLive.san === 4 && ccLive.pow === 0,
    '活肉 30 SIZ（costVariant）：MP 每15SIZ 5点 ×2 = 10；SAN 1D6=4')
  const ccLivePartial = MG.resolveCastCost(spell77, { units: 15, condition: '活' })
  check(ccLivePartial.condition === '活的血肉' && ccLivePartial.mp === 5 && ccLivePartial.san === 4,
    '变体可用 condition 部分词选择：units=15、condition="活" → MP 5、SAN 4')
  const ccLiveKey = MG.resolveCastCost(spell77, { units: 15, costVariant: '消耗（活的血肉）' })
  check(ccLiveKey.condition === '活的血肉' && ccLiveKey.mp === 5 && ccLiveKey.san === 4,
    '变体可传完整字段键「消耗（活的血肉）」：units=15 → MP 5、SAN 4')
  expectThrow(() => MG.resolveCastCost(spell77, { costVariant: '半生不熟' }),
    ['没有「半生不熟」这一消耗变体', '无生命的血肉', '活的血肉'], '不存在的消耗变体给出清晰中文报错并列出可用变体')
  {
    const fakeLive = { name: '测试·活肉熔解', fields: { '消耗（活的血肉）': '每15SIZ活肉5点魔法值；1D6点理智值' } }
    const cf = MG.costSource(fakeLive)
    const cfc = MG.resolveCastCost(fakeLive, { units: 15 })
    check(cf.raw.includes('每15SIZ活肉5点魔法值') && cf.condition === '活的血肉' && cfc.mp === 5 && cfc.san === 4,
      '仅含 fields 键「消耗（活的血肉）」的条目也能识别与结算（活肉按 SIZ 计价）')
    const fakeOther = { name: '测试·月夜仪式', fields: { '消耗（满月之夜）': '3点魔法值；1点理智值' } }
    const co = MG.costSource(fakeOther)
    const coc = MG.resolveCastCost(fakeOther, {})
    check(co.raw === '3点魔法值；1点理智值' && co.condition === '满月之夜' && coc.mp === 3 && coc.san === 1,
      '其它带括号的「消耗（…）」键（如「消耗（满月之夜）」）一并兼容')
    const fakeHalf = { name: '测试·半角括号', fields: { '消耗(夜间)': '2点魔法值' } }
    check(MG.costSource(fakeHalf).raw === '2点魔法值' && MG.costSource(fakeHalf).condition === '夜间',
      '半角括号「消耗(夜间)」写法兼容')
  }
  {
    const s = makeSheet()
    const lr = ctl.learnSpell(s, { spell: 'spell-077', source: 'teacher', auto: true })
    check(lr.data.success === true && s.magic.spells['spell-077']?.learned === true, 'spell-077 可正常学习（教学来源）')
    const cr = tryCall(() => ctl.castSpell(s, { spell: 'spell-077', auto: true, units: 30 }))
    check(cr.data?.success === true && cr.data?.cost?.condition === '无生命的血肉' && cr.data?.cost?.mp === 2 && cr.data?.cost?.san === 3,
      'spell-077 默认死肉变体可正常施放：MP 2、SAN 1D4=3')
    check(s.derived.mp.current === 11 && s.derived.san.current === 62 && s.attributes.POW === 65,
      '死肉变体实际支付：MP 13→11、SAN 65→62、POW 不变')
    check(typeof cr.text === 'string' && cr.text.includes('消耗原文（无生命的血肉）'), '施放文本标明所选消耗条件')
  }
  {
    const s = makeSheet()
    ctl.learnSpell(s, { spell: 'spell-077', source: 'teacher', auto: true })
    const cr = tryCall(() => ctl.castSpell(s, { spell: 'spell-077', auto: true, units: 30, costVariant: '活的血肉' }))
    check(cr.data?.success === true && cr.data?.cost?.condition === '活的血肉' && cr.data?.cost?.mp === 10 && cr.data?.cost?.san === 4,
      'spell-077 活肉变体可正常施放（costVariant）：MP 10、SAN 1D6=4')
    check(s.derived.mp.current === 3 && s.derived.san.current === 61 && s.attributes.POW === 65,
      '活肉变体实际支付：MP 13→3、SAN 65→61、POW 不变')
    check(typeof cr.text === 'string' && cr.text.includes('消耗原文（活的血肉）'), '施放文本标明活的血肉条件')
  }

  /* ---------------------------------------------------------------- */
  section('5. 精读 12 次硬上限、周数保护、fromBook/force')
  {
    const s = makeSheet({ magic: { believer: false } })
    ctl.readBook(s, { book: 'book-001', mode: 'skim', auto: true })
    let ok = true
    for (let i = 1; i <= 12; i++) {
      try {
        const r = ctl.readBook(s, { book: 'book-001', mode: 'full' })
        if (!(r.data.success === true && r.data.fullReads === i && r.data.weeks === Math.pow(2, i - 1) && Number.isFinite(r.data.weeks))) {
          ok = false
          console.error('    第', i, '次异常:', JSON.stringify(r.data))
        }
      } catch (e) { ok = false; console.error('    第', i, '次抛错:', e.message) }
    }
    check(ok, 'book-001（1周/次）连续精读 12 次全部成功，周数 1→2048 逐次翻倍')
    check(s.magic.books['book-001'].fullReads === 12, 'book-001 精读计数达到 12')
    const before = JSON.stringify({ book: s.magic.books['book-001'], cm: s.skills['克苏鲁神话'], hist: s.magic.history.length })
    expectThrow(() => ctl.readBook(s, { book: 'book-001', mode: 'full' }),
      ['已精读 12 次', '规则上限', '最多精读 12 次', '不能再次精读'], '第 13 次精读被硬上限拒绝（清晰中文错误）')
    const after = JSON.stringify({ book: s.magic.books['book-001'], cm: s.skills['克苏鲁神话'], hist: s.magic.history.length })
    check(before === after, '被拒的第 13 次未改变精读次数/技能/历史记录')
  }
  {
    const s = makeSheet({ magic: { believer: false } })
    ctl.readBook(s, { book: 'book-003', mode: 'skim', auto: true })
    let last = null
    let ok = true
    for (let i = 1; i <= 12; i++) {
      try { last = ctl.readBook(s, { book: 'book-003', mode: 'full' }) } catch (e) { ok = false; console.error('    book-003 第', i, '次抛错:', e.message) }
    }
    check(ok && last?.data?.weeks === 65536 && Number.isFinite(last?.data?.weeks) && s.magic.books['book-003'].fullReads === 12,
      'book-003（32周/次）连续精读 12 次可达：第 12 次 32×2^11=65536 周且有限（周数保护不拦截规则内精读）')
    expectThrow(() => ctl.readBook(s, { book: 'book-003', mode: 'full' }),
      ['最多精读 12 次', '不能再次精读'], 'book-003 第 13 次（原本 32×2^12=131072 周）被 12 次硬上限拦截')
  }
  {
    // 只在测试进程内临时把 book-001 的「学时」改写为 100000，用来触发周数保护上限分支；finally 还原，不写数据文件。
    const s = makeSheet({ magic: { believer: false } })
    ctl.readBook(s, { book: 'book-001', mode: 'skim', auto: true })
    const entry = MG.resolveBook('book-001')
    const origin = entry.fields['学时']
    try {
      entry.fields['学时'] = '100000周'
      const r1 = ctl.readBook(s, { book: 'book-001', mode: 'full' })
      const r2 = ctl.readBook(s, { book: 'book-001', mode: 'full' })
      check(r1.data.weeks === 100000 && r2.data.weeks === 200000 && Number.isFinite(r2.data.weeks),
        '周数保护上限边界：100000、200000 周（=上限）允许并如实返回')
      const before = JSON.stringify({ book: s.magic.books['book-001'], cm: s.skills['克苏鲁神话'], hist: s.magic.history.length })
      expectThrow(() => ctl.readBook(s, { book: 'book-001', mode: 'full' }),
        ['超过精读周数保护上限 200000 周', '已拒绝本次精读'], '预计 400000 周 > 200000 周保护上限时拒绝，不产生失控周数')
      const after = JSON.stringify({ book: s.magic.books['book-001'], cm: s.skills['克苏鲁神话'], hist: s.magic.history.length })
      check(before === after, '周数保护拒绝后精读次数/技能/历史记录保持不变')
      check(MG.MAX_FULL_READS === 12 && MG.MAX_FULL_READ_WEEKS === 200000, '导出保护常量：MAX_FULL_READS=12、MAX_FULL_READ_WEEKS=200000')
    } finally {
      entry.fields['学时'] = origin
    }
  }
  {
    const s = makeSheet()
    ctl.readBook(s, { book: 'book-003', mode: 'skim', auto: true })
    expectThrow(() => ctl.learnSpell(s, { spell: 'spell-050', source: 'book', book: 'book-003', auto: true }),
      ['似乎没有', '纳克-提特障壁创建术'], '严格 book 模式：book-003 未列 spell-050 → 拒绝')
    check(s.magic.spells['spell-050']?.learned !== true, '严格模式失败后未记为已学会')
    const r = tryCall(() => ctl.learnSpell(s, { spell: 'spell-050', source: 'book', fromBook: 'book-003', auto: true }))
    check(r.data?.success === true && r.data?.book === 'book-003' && r.data?.fromBook === 'book-003' && r.data?.forced === false
      && typeof r.text === 'string' && r.text.includes('fromBook'),
      'fromBook 强制从已泛读的 book-003 学「纳克-提特障壁创建术」（列表未列）成功')
    check(s.magic.spells['spell-050']?.learned === true && s.magic.spells['spell-050']?.source === 'book'
      && s.magic.spells['spell-050']?.fromBook === '《伊波恩之书》', '学会状态记录 source=book、fromBook=典籍名')
  }
  {
    const s = makeSheet()
    expectThrow(() => ctl.learnSpell(s, { spell: 'spell-050', source: 'book', fromBook: 'book-018', auto: true }),
      ['尚未泛读', 'force:true'], 'fromBook 指向未泛读书籍且无 force → 报尚未泛读并提示 force:true')
    const r = tryCall(() => ctl.learnSpell(s, { spell: 'spell-050', source: 'book', fromBook: 'book-018', force: true, auto: true }))
    check(r.data?.success === true && r.data?.book === 'book-018' && r.data?.forced === true
      && typeof r.text === 'string' && r.text.includes('未泛读，KP force 放行') && r.text.includes('force=true'),
      'fromBook + force 可从未泛读的 book-018 学习成功，文本标明 force 放行')
    const s2 = makeSheet()
    expectThrow(() => ctl.learnSpell(s2, { spell: 'spell-050', source: 'book', book: 'book-018', auto: true }),
      ['尚未泛读'], 'book 指向未泛读书籍同样受已泛读前置限制')
    const r2 = tryCall(() => ctl.learnSpell(s2, { spell: 'spell-050', source: 'book', book: 'book-018', force: true, auto: true }))
    check(r2.data?.success === true && r2.data?.book === 'book-018' && r2.data?.forced === true,
      'book + force 可跳过已泛读与建议法术检查')
    const s3 = makeSheet()
    expectThrow(() => ctl.learnSpell(s3, { spell: 'spell-050', source: 'book', force: true, auto: true }),
      ['未指定来源', 'fromBook'], 'force 单独使用且无已泛读书籍/来源 → 报错要求同时传 fromBook 或 book')
    expectThrow(() => ctl.learnSpell(s3, { spell: '通神术', source: 'book', fromBook: 'book-003', force: true, auto: true }),
      ['分类/总述'], 'force/fromBook 不能绕过「通神术」分类总条目拒绝')
  }
} catch (e) {
  failed++
  console.error('\nUNEXPECTED ERROR:', e?.stack ?? e)
} finally {
  Math.random = realRandom
  try {
    const resolved = path.resolve(tmpHome).replace(/\\/g, '/')
    if (resolved.startsWith(path.resolve(BASE).replace(/\\/g, '/'))) fs.rmSync(tmpHome, { recursive: true, force: true })
  } catch { /* 清理失败不影响测试结论 */ }
}

if (failed > 0) {
  console.error(`\n✗ ${failed} 项失败（通过 ${passed} 项）`)
  process.exit(1)
} else {
  console.log(`\nALL PASS（${passed} 项断言）`)
}
