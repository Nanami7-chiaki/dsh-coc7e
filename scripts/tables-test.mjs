// tables-test.mjs — 第 2 步规则数据表离线测试（不启动 DSH；用假 ctx）。
// 用法：node scripts/tables-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-tables-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const I = await import('../lib/index.js')
const TB = await import('../lib/tables.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}

const tools = new Map()
const ctx = { tools: { register: (def) => tools.set(def.name, def) }, webServer: { register: () => {} }, effect: () => {} }
const names = I.registerTools(ctx)
console.log('registered tools:', names.length, names.join(', '))
check(names.length === 35, '35 tools registered')
for (const n of ['coc_skill_list', 'coc_occupation', 'coc_weapon', 'coc_equipment', 'coc_combat', 'coc_attack', 'coc_maneuver', 'coc_heal', 'coc_magic']) check(names.includes(n), `tool ${n} registered`)
const call = async (name, args = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error('missing tool ' + name)
  const v = await def.execute(args, {})
  return String(v?.text ?? v)
}

const stats = TB.tablesStats()
console.log('tablesStats:', JSON.stringify(stats))
check(stats.find((s) => s.id === 'skills').count === 87, 'skills count 87')
check(stats.find((s) => s.id === 'occupations').count === 28, 'occupations count 28')
check(stats.find((s) => s.id === 'weapons').count === 104, 'weapons count 104')
check(stats.find((s) => s.id === 'equipment').count === 563, 'equipment count 563')

/* 文件级校验 */
const dir = TB.TABLES_DIR
const skills = JSON.parse(fs.readFileSync(path.join(dir, 'skills.json'), 'utf8'))
const occs = JSON.parse(fs.readFileSync(path.join(dir, 'occupations.json'), 'utf8'))
const weapons = JSON.parse(fs.readFileSync(path.join(dir, 'weapons.json'), 'utf8'))
const equip = JSON.parse(fs.readFileSync(path.join(dir, 'equipment.json'), 'utf8'))
check(new Set(skills.entries.map((e) => e.name)).size === 87, 'skill names unique')
check(skills.entries.every((e) => e.base || e.special), 'all skills have base/special')
check(skills.groups['格斗'].includes('斗殴') && skills.groups['射击'].includes('步枪'), 'skill groups present')
check(occs.entries.every((e) => e.creditRating.min !== null && e.skillPoints), 'all occupations have credit/skillPoints')
check(occs.entries.find((e) => e.name === '艺人/演艺人员').creditRating.text === '9-70', 'cross-page occupation 艺人 parsed')
check(occs.entries.find((e) => e.name === '私家侦探').skillPoints === '教育x2+敏捷x2或力量x2', 'cross-page occupation 私家侦探 parsed')
check(occs.entries.find((e) => e.name === '艺术家').skillPoints === '教育x2+意志x2或敏捷x2', 'occupation skillPoints normalized')
check(weapons.sections.length === 8 && weapons.sections.reduce((n, s) => n + s.weapons.length, 0) === 104, 'weapons 8 sections / 104 rows')
for (const sec of weapons.sections) {
  check(sec.weapons.every((w) => w.name && w.skill && w.damage && w.range), `weapon section ${sec.key} rows complete (${sec.weapons.length})`)
}
const exp = weapons.sections.find((s) => s.key === 'explosive')
check(exp.weapons.some((w) => w.name.includes('120mm')), 'explosive carries 120mm tank gun from PDF 376')
check(exp.weapons.some((w) => w.name.includes('5英寸(127mm)舰载炮')), 'explosive carries 5-inch naval gun name')
const smg = weapons.sections.find((s) => s.key === 'smg')
const uzi = smg.weapons.find((w) => w.name.includes('乌兹'))
check(uzi && uzi.attacks === '1(2)或全自动' && uzi.range === '20码', 'smg uzi row parsed cleanly')
const shot = weapons.sections.find((s) => s.key === 'shotgun')
check(shot.weapons.every((w) => !w.damage.startsWith(')')), 'shotgun damage not split at paren')
check(equip.entries.every((e) => e.era && e.category && e.name && e.price), 'equipment rows complete')
check(equip.entries.filter((e) => e.era === '1920s').length === 413 && equip.entries.filter((e) => e.era === 'modern').length === 150, 'equipment era counts 413/150')
check(equip.entries.some((e) => e.name === '鸡蛋' && e.price === '13 美分/12 个'), 'egg price unit parsed')
check(equip.entries.some((e) => e.name === '西红柿' && e.price === '10 美分/ 罐'), 'tomato parsed separately')
check(equip.entries.some((e) => e.name.includes('雪佛兰科尔维特折篷跑车') && e.price.replace(/\s/g, '') === '$5.4万'), 'wrapped 万 price parsed')
check(equip.entries.find((e) => e.name === '普通旅馆').price.includes('每周（包括服务）$10.00'.replace('）', ')')) && !equip.entries.some((e) => e.name.startsWith('每周')), 'weekly continuation merged into hotel entry')
check(equip.entries.find((e) => e.name === '一般旅馆' && e.era === 'modern').price.includes('每周（带服务）$500'.replace('）', ')')), 'modern weekly continuation merged')
check(equip.blackMarket.entries.length === 9, 'black market 9 entries')

/* 工具级冒烟 */
let t = await call('coc_skill_list', { action: 'list' })
check(t.includes('共 87 项技能') && t.includes('闪避：一半DEX'), 'coc_skill_list list')
t = await call('coc_skill_list', { action: 'get', skill: '格斗(斗殴)' })
check(t.includes('斗殴') && t.includes('专攻组「格斗」') && t.includes('鞭：05%'), 'coc_skill_list get group member')
t = await call('coc_skill_list', { action: 'get', skill: '科学' })
check(t.includes('科学') && t.includes('天文学') && t.includes('数学：10%'), 'coc_skill_list get group')
t = await call('coc_skill_list', { action: 'search', query: '语言' })
check(t.includes('语言（母语）') && t.includes('语言（其他）'), 'coc_skill_list search')
t = await call('coc_skill_list', { action: 'list', group: '格斗' })
check(t.includes('共 9 项技能'), 'coc_skill_list group filter')

t = await call('coc_occupation', { action: 'list' })
check(t.includes('共 28 个职业'), 'coc_occupation list')
t = await call('coc_occupation', { action: 'list', era: '1920s' })
check(t.includes('共 27 个职业') && !t.includes('黑客'), 'coc_occupation 1920s excludes 现代')
t = await call('coc_occupation', { action: 'get', name: '私家侦探' })
check(t.includes('信用评级：9-30') && t.includes('本职技能点：教育x2+敏捷x2或力量x2'), 'coc_occupation get')
t = await call('coc_occupation', { action: 'search', query: '医学' })
check(t.includes('医生'), 'coc_occupation search')

t = await call('coc_weapon', { action: 'sections' })
check(t.includes('melee：常规武器 — 28 件') && t.includes('explosive') && t.includes('16 件'), 'coc_weapon sections')
t = await call('coc_weapon', { action: 'list', section: 'pistol', era: '1920s' })
check(t.includes('共 10 件') && t.includes('.45左轮手枪') && !t.includes('马格南'), 'coc_weapon list pistol 1920s')
t = await call('coc_weapon', { action: 'get', name: '.45左轮' })
check(t.includes('【武器】.45左轮手枪') && t.includes('技能：射击(手枪)') && t.includes('伤害：1D10+2'), 'coc_weapon get .45左轮')
t = await call('coc_weapon', { action: 'get', name: '汤普森冲锋枪' })
check(t.includes('冲锋枪（贯穿）') && t.includes('装弹量：20/30/50') && t.includes('伤害：1D10+2'), 'coc_weapon get Thompson')
t = await call('coc_weapon', { action: 'search', query: '塑胶炸弹' })
check(t.includes('塑胶炸弹(C-4)，4盎司') && t.includes('爆破'), 'coc_weapon search 塑胶炸弹')
t = await call('coc_weapon', { action: 'search', query: '120mm' })
check(t.includes('120mm坦克炮'), 'coc_weapon search 120mm')
t = await call('coc_weapon', { action: 'search', query: '左轮' })
check(t.includes('共 6 件') && t.includes('.45左轮手枪') && t.includes('马格南'), 'coc_weapon search 左轮')

t = await call('coc_equipment', { action: 'categories' })
check(t.includes('### 1920 年代') && t.includes('### 现代') && t.includes('男装：33 条'), 'coc_equipment categories')
t = await call('coc_equipment', { action: 'search', query: '电话' })
check(t.includes('电话录音机') && t.includes('$39.95') && t.includes('电话变声器') && t.includes('无绳电话'), 'coc_equipment search 电话')
t = await call('coc_equipment', { action: 'list', era: 'modern', category: '机动车' })
check(t.includes('宝马摩托车') && t.includes('$2.3 万') && t.includes('$5.4万'), 'coc_equipment modern vehicles')
t = await call('coc_equipment', { action: 'search', query: '毛料礼服' })
check(t.includes('精纺毛料礼服') && t.includes('1920s'), 'coc_equipment search 毛料礼服')
t = await call('coc_equipment', { action: 'list', era: '1920s', category: '女装', subcategory: '户外服饰' })
check(t.includes('卡其牛仔布') && t.includes('$1.79'), 'coc_equipment subcategory filter')
t = await call('coc_equipment', { action: 'blackmarket' })
check(t.includes('汤普森冲锋枪') && t.includes('每支1D6×$50') && t.includes('75mm 穿甲弹'), 'coc_equipment blackmarket')

fs.rmSync(tmpHome, { recursive: true, force: true })
if (failures) { console.error(`\n${failures} FAILURE(S)`); process.exit(1) }
console.log('\nALL TABLES TESTS PASSED')
