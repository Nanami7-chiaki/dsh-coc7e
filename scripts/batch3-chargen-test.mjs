// batch3-chargen-test.mjs — 审计#10：职业专攻/占位写法与 28 职业建卡回归。
// 用法：node scripts/batch3-chargen-test.mjs（自动使用临时目录）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const repoRoot = path.resolve(here, '..')
const tmpRoot = path.join(os.tmpdir(), 'coc7e-b3-chargen')
const tmpHome = path.join(tmpRoot, `run-${Date.now()}-${process.pid}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const CG = await import('../lib/chargen.js')
C.ensureDirs()

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
function expectThrow(fn, msg, ...needles) {
  try {
    fn()
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const text = String(e?.message ?? e)
    const miss = needles.filter((n) => !text.includes(n))
    check(miss.length === 0, miss.length
      ? `${msg}：缺「${miss.join('、')}」→「${text.slice(0, 180)}」`
      : `${msg} →「${text.slice(0, 150)}」`)
  }
}

const ATTRS = { STR: 55, CON: 60, SIZ: 65, DEX: 60, APP: 55, INT: 75, POW: 65, EDU: 75 }
const base = (name) => CG.baseSkillOf(name, ATTRS)

console.log('\n[1] baseSkillOf：专攻映射/别名与正确基础值')
const valueCases = [
  ['艺术与手艺（设计图纸）', 5, '艺术与手艺（设计图纸）'],
  ['艺术与手艺（农事）', 5, '艺术与手艺（农事）'],
  ['艺术与手艺（乐器）', 5, '艺术与手艺（乐器）'],
  ['艺术与手艺（文学）', 5, '艺术与手艺（文学）'],
  ['艺术（文学）', 5, '艺术与手艺（文学）'],
  ['艺术（摄影）', 5, '摄影'],
  ['科学（物理学）', 1, '物理'],
  ['科学（物理）', 1, '物理'],
  ['科学（数学）', 10, '数学'],
  ['其他语言（拉丁文）', 1, '语言（其他）'],
  ['语言（拉丁文）', 1, '语言（其他）'],
  ['其他语言', 1, '语言（其他）'],
  ['易容', 5, '乔装'],
  ['会计学', 5, '会计'],
  ['格斗（拳击）', 25, '斗殴'],
  ['母语', 75, '语言（母语）'],
]
for (const [name, wantBase, wantMatched] of valueCases) {
  try {
    const r = base(name)
    check(r.base === wantBase && r.warning === null && r.matched === wantMatched,
      `${name} → base ${r.base} / matched ${r.matched} / 无 warning`)
  } catch (e) {
    check(false, `${name} 不应抛错：${e.message}`)
  }
}

console.log('\n[2] baseSkillOf：占位/选择文本给出可读候选或明确解析提示')
expectThrow(() => base('艺术与手艺（任一）'), '艺术与手艺（任一）占位报错并列候选',
  '占位写法', '可选：', '艺术与手艺（摄影）', '艺术与手艺（设计图纸）', '艺术与手艺（文学）')
expectThrow(() => base('艺术（任一）'), '艺术（任一）占位报错并列候选',
  '占位写法', '艺术与手艺（表演）', '艺术与手艺（农事）')
expectThrow(() => base('科学（任一）'), '科学（任一）占位报错并列候选',
  '占位写法', '科学（物理学）', '科学（动物学）')
expectThrow(() => base('其他语言（任一）'), '其他语言（任一）占位报错并给语言示例',
  '必须指定具体语言', '语言（拉丁文）', '语言（英语）')
expectThrow(() => base('语言（任一）'), '语言（任一）占位报错并给语言示例',
  '必须指定具体语言', '语言（英语）')
expectThrow(() => base('格斗（任一）'), '格斗（任一）占位报错并给组内候选',
  '占位写法', '格斗（斗殴）', '格斗（剑）')
expectThrow(() => base('格斗（棍棒）'), '格斗（棍棒）未登记专攻报错并列合法专攻',
  '不是「格斗」已登记的具体专攻', '可选：', '格斗（斗殴）')
expectThrow(() => base('一种社交技能（取悦、话术、恐吓或说服）'), '「一种社交技能」占位报错并拆出候选',
  '占位/选择说明', '取悦', '话术', '恐吓', '说服')
expectThrow(() => base('任两种有关学术或个人专业的技能（例如精神医生选择精神分析）'), '「任两种…」占位报错并给示例',
  '占位/选择说明', '精神分析')
expectThrow(() => base('自选一技能'), '「自选一技能」占位报错并给查询提示',
  '占位/选择说明', 'coc_skill_list')
expectThrow(() => base('自选一技能（例如计算机使用、锁匠、射击）'), '「自选一技能（例如…）」占位报错并拆出候选',
  '占位/选择说明', '计算机使用', '锁匠', '射击')
{
  let msg = ''
  try { base('自选四种与学术或个人专业有关的技能') } catch (e) { msg = String(e?.message ?? e) }
  check(msg.includes('占位/选择说明') && msg.includes('coc_skill_list') && !msg.includes('自选四种与学术、'),
    '「自选四种与学术或个人专业有关的技能」占位报错但不拆出无意义片段')
}
expectThrow(() => base('汽车（或畜车）驾驶'), '「汽车（或畜车）驾驶」占位报错而不是误配驾驶',
  '占位/选择说明', 'coc_skill_list')
expectThrow(() => base('攀爬或游泳'), '「攀爬或游泳」占位报错并拆出候选',
  '占位/选择说明', '攀爬', '游泳')
expectThrow(() => base('格斗'), '未指定专攻的「格斗」仍抛专攻组错误',
  '技能专攻组', '格斗（斗殴）')
expectThrow(() => base('艺术'), '「艺术」简写仍抛专攻组错误并给完整候选',
  '技能专攻组', '艺术与手艺（摄影）', '艺术与手艺（设计图纸）')

console.log('\n[3] baseSkillOf：缺条目专攻不再静默按 0')
{
  const r = base('生存（任一）')
  check(r.base === 10 && r.matched === '生存' && typeof r.warning === 'string'
    && r.warning.includes('占位写法') && r.warning.includes('基础值 10%'),
    `生存（任一）→ base ${r.base} + 明确 warning（按生存 10%）`)
}
{
  const r = base('艺术与手艺（舞蹈）')
  check(r.base === 5 && typeof r.warning === 'string'
    && r.warning.includes('未在技能表中单独登记') && r.warning.includes('组基础值 5%'),
    `艺术与手艺（舞蹈）→ base ${r.base} + 明确 warning（按组基础值 5%）`)
}
{
  const r = base('科学（计算机科学）')
  check(r.base === 1 && typeof r.warning === 'string'
    && r.warning.includes('未在技能表中单独登记') && r.warning.includes('组基础值 1%'),
    `科学（计算机科学）→ base ${r.base} + 明确 warning（按组基础值 1%）`)
}
{
  const r = base('并不存在的技能')
  check(r.base === 0 && typeof r.warning === 'string' && r.warning.includes('未在技能表中找到'),
    '真正的未知技能仍 base 0 +「未在技能表中找到」warning')
}

/* ---------- 28 职业：按职业表选择具体技能 ---------- */
const PLANS = [
  { name: '古文物学家/古董收藏家', skills: ['估价', '艺术与手艺（摄影）', '历史', '图书馆使用', '其他语言', '取悦', '侦查', '计算机使用'] },
  { name: '艺术家', skills: ['艺术与手艺（摄影）', '博物学', '取悦', '其他语言', '心理学', '侦查', '闪避', '潜行'] },
  { name: '运动员', skills: ['攀爬', '跳跃', '格斗（拳击）', '骑术', '取悦', '游泳', '投掷', '闪避'] },
  { name: '作家', skills: ['艺术（文学）', '历史', '图书馆使用', '博物学', '其他语言', '母语', '心理学', '神秘学'] },
  { name: '神职人员', skills: ['会计学', '历史', '图书馆使用', '聆听', '其他语言', '取悦', '心理学', '话术'] },
  { name: '罪犯', skills: ['取悦', '心理学', '侦查', '潜行', '估价', '易容', '格斗（拳击）', '射击（手枪）'] },
  { name: '业余艺术爱好者', skills: ['艺术与手艺（摄影）', '射击（步枪）', '其他语言', '骑术', '说服', '闪避', '潜行', '聆听'] },
  { name: '医生', skills: ['急救', '其他语言（拉丁文）', '医学', '心理学', '科学（生物学）', '科学（药学）', '精神分析', '科学（化学）'] },
  { name: '流浪者', skills: ['攀爬', '跳跃', '聆听', '导航', '取悦', '潜行', '投掷', '骑术'] },
  { name: '工程师', skills: ['艺术与手艺（设计图纸）', '电气维修', '图书馆使用', '机械维修', '操作重型机械', '科学（工程学）', '科学（物理学）', '计算机使用'] },
  { name: '艺人/演艺人员', skills: ['艺术与手艺（表演）', '乔装', '取悦', '话术', '聆听', '心理学', '闪避', '潜行'] },
  { name: '农民', skills: ['艺术与手艺（农事）', '汽车驾驶', '取悦', '机械维修', '博物学', '操作重型机械', '追踪', '聆听'] },
  { name: '黑客', skills: ['计算机使用', '电气维修', '电子学', '图书馆使用', '侦查', '取悦', '潜行', '机械维修'] },
  { name: '记者', skills: ['艺术与手艺（摄影）', '历史', '图书馆使用', '其他语言', '取悦', '心理学', '话术', '侦查'] },
  { name: '律师', skills: ['会计学', '法律', '图书馆使用', '说服', '话术', '心理学', '侦查', '聆听'] },
  { name: '图书馆管理员', skills: ['会计学', '图书馆使用', '其他语言', '母语', '历史', '神秘学', '科学（天文学）', '计算机使用'] },
  { name: '军官', skills: ['会计学', '射击（手枪）', '导航', '恐吓', '说服', '心理学', '生存', '急救'] },
  { name: '传教士', skills: ['艺术与手艺（摄影）', '机械维修', '医学', '博物学', '取悦', '聆听', '潜行'] },
  { name: '音乐家', skills: ['艺术与手艺（乐器）', '取悦', '聆听', '心理学', '闪避', '潜行', '侦查', '投掷'] },
  { name: '超心理学家', skills: ['人类学', '艺术与手艺（摄影）', '历史', '图书馆使用', '神秘学', '其他语言', '心理学', '侦查'] },
  { name: '飞行员', skills: ['电气维修', '机械维修', '导航', '操作重型机械', '驾驶（飞行器）', '科学（天文学）', '侦查', '闪避'] },
  { name: '警探', skills: ['乔装', '射击（手枪）', '法律', '聆听', '取悦', '心理学', '侦查', '话术'] },
  { name: '警察', skills: ['格斗（拳击）', '射击（手枪）', '急救', '取悦', '法律', '心理学', '侦查', '汽车驾驶'] },
  { name: '私家侦探', skills: ['艺术与手艺（摄影）', '乔装', '法律', '图书馆使用', '取悦', '心理学', '侦查', '计算机使用'] },
  { name: '教授', skills: ['图书馆使用', '其他语言', '母语', '心理学', '历史', '神秘学', '科学（生物学）', '科学（化学）'] },
  { name: '士兵', skills: ['攀爬', '闪避', '格斗（斗殴）', '射击（步枪）', '潜行', '生存', '急救', '机械维修'] },
  { name: '部落成员', skills: ['攀爬', '投掷', '博物学', '聆听', '神秘学', '侦查', '游泳', '生存'] },
  { name: '狂热者', skills: ['历史', '说服', '恐吓', '心理学', '潜行', '闪避', '聆听', '侦查'] },
]
const EXPECT = {
  '艺术与手艺（设计图纸）': [5, '艺术与手艺（设计图纸）'],
  '艺术与手艺（农事）': [5, '艺术与手艺（农事）'],
  '艺术与手艺（乐器）': [5, '艺术与手艺（乐器）'],
  '艺术（文学）': [5, '艺术与手艺（文学）'],
  '科学（物理学）': [1, '物理'],
  '其他语言（拉丁文）': [1, '语言（其他）'],
  '其他语言': [1, '语言（其他）'],
  '会计学': [5, '会计'],
  '易容': [5, '乔装'],
  '格斗（拳击）': [25, '斗殴'],
  '母语': [75, '语言（母语）'],
  '汽车驾驶': [20, '汽车驾驶'],
}

function distributeSkills(keys, total, baseMap) {
  const alloc = Object.fromEntries(keys.map((k) => [k, 0]))
  let left = total
  let i = 0
  let guard = 0
  while (left > 0) {
    if (guard++ > 20000) throw new Error('技能点分配无法收敛')
    const k = keys[i % keys.length]
    if ((baseMap[k] ?? 0) + alloc[k] < 99) { alloc[k]++; left-- }
    i++
  }
  return alloc
}

console.log('\n[4] 28 职业：按职业表选择具体技能，建卡并分配全部本职/兴趣点')
const occEntries = JSON.parse(fs.readFileSync(path.join(repoRoot, 'data', 'tables', 'occupations.json'), 'utf8')).entries
check(occEntries.length === 28, 'occupations.json 含 28 个职业')
check(PLANS.length === 28 && new Set(PLANS.map((p) => p.name)).size === 28, '测试计划覆盖 28 个不重复职业')
const planByName = new Map(PLANS.map((p) => [p.name, p]))
const PLACEHOLDER_RE = /任一|任意|自选|任选|下列|以下选|社交技能|有关学术|个人专业|个人特质|或/

for (let idx = 0; idx < occEntries.length; idx++) {
  const occ = occEntries[idx]
  const tag = `[${String(idx + 1).padStart(2, '0')}/28] ${occ.name}`
  const plan = planByName.get(occ.name)
  const problems = []
  let summary = ''
  try {
    if (!plan) throw new Error('缺少测试计划')
    if (new Set(plan.skills).size !== plan.skills.length) problems.push('技能列表有重复项')
    if (plan.skills.some((k) => PLACEHOLDER_RE.test(k))) problems.push('计划里仍有占位技能')
    const bases = {}
    for (const k of plan.skills) {
      const b = CG.baseSkillOf(k, ATTRS)
      bases[k] = b.base
      if (b.warning) problems.push(`warning[${k}]：${b.warning}`)
      if (!(b.base > 0)) problems.push(`${k} 基础值应为正数，实际 ${b.base}`)
      if (EXPECT[k]) {
        const [wantBase, wantMatched] = EXPECT[k]
        if (b.base !== wantBase || b.matched !== wantMatched) problems.push(`${k} 期望 ${wantBase}/${wantMatched}，得到 ${b.base}/${b.matched}`)
      }
    }
    const budget = CG.occupationBudget(occ.name, ATTRS)
    if (!budget.options.length) throw new Error('没有可用技能点方案')
    const chosen = [...budget.options].sort((a, b) => b.total - a.total)[0]
    const range = budget.creditRange
    const crVal = Math.min(range.max, Math.max(range.min, Math.floor(chosen.total * 0.2)))
    if (crVal < range.min || crVal > range.max) problems.push(`信用评级 ${crVal} 越界 ${range.min}-${range.max}`)
    const occAlloc = distributeSkills(plan.skills, chosen.total - crVal, bases)
    const withOcc = Object.fromEntries(plan.skills.map((k) => [k, bases[k] + occAlloc[k]]))
    const intAlloc = distributeSkills(plan.skills, budget.interestPoints, withOcc)
    const res = CG.buildCharacter({
      name: `B3-${String(idx + 1).padStart(2, '0')}`,
      occupation: occ.name,
      attributes: ATTRS,
      age: 30,
      luck: 55,
      pointOption: chosen.index,
      occupational: { ...occAlloc, 信用评级: crVal },
      interest: intAlloc,
    })
    if (res.sheet.occupation !== occ.name) problems.push(`职业名不符：${res.sheet.occupation}`)
    if (res.sheet.skills['信用评级'] !== crVal) problems.push(`信用评级落卡 ${res.sheet.skills['信用评级']} ≠ ${crVal}`)
    if (res.budget.occupationalSpent !== chosen.total) problems.push(`本职花费 ${res.budget.occupationalSpent} ≠ ${chosen.total}`)
    if (res.budget.interestSpent !== budget.interestPoints) problems.push(`兴趣花费 ${res.budget.interestSpent} ≠ ${budget.interestPoints}`)
    if (res.warnings.length) problems.push(`warnings=${res.warnings.join(' | ')}`)
    if (!res.file || !fs.existsSync(res.file)) problems.push('角色卡文件未落盘')
    for (const k of plan.skills) {
      const bi = res.baseInfo[k]
      const val = res.sheet.skills[k]
      const want = bases[k] + occAlloc[k] + intAlloc[k]
      if (!bi) { problems.push(`缺 baseInfo[${k}]`); continue }
      if (bi.base !== bases[k]) problems.push(`${k} base ${bi.base}≠${bases[k]}`)
      if (bi.occupational !== occAlloc[k] || bi.interest !== intAlloc[k]) problems.push(`${k} 分配回读不符`)
      if (val !== want) problems.push(`${k} 最终值 ${val}≠${want}`)
      if (val > 99) problems.push(`${k} 最终值 ${val}>99`)
    }
    summary = `本职 ${chosen.total} / 兴趣 ${budget.interestPoints} 全部分配；信用评级 ${crVal}（${range.min}–${range.max}）；${plan.skills.length} 项具体技能；warnings 0`
  } catch (e) {
    problems.push(`异常：${e.message}`)
  }
  check(problems.length === 0, problems.length ? `${tag}：${problems.join('；')}` : `${tag}：${summary}`)
}

console.log(`\n临时 DSH_HOME：${tmpHome}`)
if (failures) {
  console.error(`batch3-chargen-test: ${failures} 项失败`)
  process.exit(1)
}
console.log('batch3-chargen-test: all checks passed')
