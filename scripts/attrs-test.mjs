// attrs-test.mjs — 属性中文别名、共享属性读取与 buildCharacter(overwrite) 归档同步的离线测试。
// 用法：node scripts/attrs-test.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-attrs-${process.pid}-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const CG = await import('../lib/chargen.js')
const A = await import('../lib/attributes.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
function deepEqual(actual, expected, msg) {
  let ok = true
  try { assert.deepStrictEqual(actual, expected) } catch { ok = false }
  check(ok, msg)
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

// rollAttributes 在年龄 25 时会做 1 次教育增强检定（C.die(100)）；固定随机数保证可重复。
Math.random = () => 0

const CN_ATTRS = { 力量: 50, 体质: 60, 体型: 55, 敏捷: 45, 外貌: 50, 智力: 70, 意志: 60, 教育: 65 }
const EN_ATTRS = { STR: 50, CON: 60, SIZ: 55, DEX: 45, APP: 50, INT: 70, POW: 60, EDU: 65 }

try {
  C.ensureDirs()

  console.log('\n[1] attributes.js：别名表与 normalizeAttributeName')
  check(A.ATTR_CN === A.ATTRIBUTE_ALIASES && A.ATTR_CN === A.ATTR_ALIAS, 'ATTR_CN / ATTRIBUTE_ALIASES / ATTR_ALIAS 共用同一别名表')
  for (const [cn, key] of [['力量', 'STR'], ['体质', 'CON'], ['体型', 'SIZ'], ['敏捷', 'DEX'], ['外貌', 'APP'], ['智力', 'INT'], ['意志', 'POW'], ['教育', 'EDU'], ['幸运', 'LUCK']]) {
    check(A.ATTR_ALIAS[cn] === key && A.normalizeAttributeName(cn) === key, `normalizeAttributeName('${cn}') === '${key}'`)
  }
  check(A.normalizeAttributeName('STR') === 'STR' && A.normalizeAttributeName('str') === 'STR', "normalizeAttributeName('STR'/'str') === 'STR'")
  check(A.normalizeAttributeName('INT') === 'INT' && A.normalizeAttributeName('智力') === 'INT' && A.normalizeAttributeName('int') === 'INT', "normalizeAttributeName('INT'/'智力'/'int') === 'INT'")
  check(A.normalizeAttributeName(' Int ') === 'INT' && A.normalizeAttributeName('ｉｎｔ') === 'INT', '空白与全角英文可归一化')
  check(A.normalizeAttributeName('幸运') === 'LUCK' && A.normalizeAttributeName('luck') === 'LUCK', "normalizeAttributeName('幸运'/'luck') === 'LUCK'")
  check(A.normalizeAttributeName('SAN') === null && A.normalizeAttributeName('理智') === null, 'SAN/理智 不是 attributes，返回 null')
  check(A.normalizeAttributeName('不存在') === null && A.normalizeAttributeName('') === null && A.normalizeAttributeName(null) === null && A.normalizeAttributeName(undefined) === null, '未知/空名称返回 null')
  check(A.ATTRIBUTE_LABELS.INT === '智力' && A.ATTRIBUTE_LABELS.LUCK === '幸运', 'ATTRIBUTE_LABELS 提供中英对照（含幸运）')
  check(A.ATTRIBUTE_ORDER.length === 8 && !A.ATTRIBUTE_ORDER.includes('LUCK'), 'ATTRIBUTE_ORDER 仍为 8 项核心属性（不含 LUCK）')
  const labelList = A.attributeLabelList()
  check(typeof labelList === 'string' && ['力量(STR)', '智力(INT)', '教育(EDU)', '幸运(LUCK)'].every((s) => labelList.includes(s)), 'attributeLabelList() 列出中英对照及幸运')

  console.log('\n[2] attributes.js：attributeValue')
  check(A.attributeValue({ INT: 70 }, '智力') === 70, "attributeValue({INT:70},'智力') === 70")
  check(A.attributeValue({ 智力: 70 }, 'INT') === 70, "attributeValue({智力:70},'INT') === 70")
  check(A.attributeValue({ int: '65' }, '智力') === 65, 'attributeValue 支持小写键与数字字符串')
  check(A.attributeValue({ LUCK: 0 }, '幸运') === 0, 'attributeValue 保留 0')
  check(A.attributeValue({ luck: 42 }, '幸运') === 42, 'attributeValue 读取 luck 字段')
  check(A.attributeValue({ derived: { luck: 37 } }, '幸运') === 37, 'attributeValue 回退 derived.luck')
  check(A.attributeValue(null, '智力') === null && A.attributeValue({}, '智力') === null && A.attributeValue({ INT: 70 }, '不存在') === null && A.attributeValue({ INT: 'abc' }, 'INT') === null, '缺失/非数字/未知名称返回 null')

  console.log('\n[3] chargen：共享导出与中文/英文属性输入一致')
  deepEqual([...CG.ATTRIBUTE_ORDER], [...A.ATTRIBUTE_ORDER], 'CG.ATTRIBUTE_ORDER 与共享表一致')
  check(CG.ATTRIBUTE_LABELS.STR === '力量' && CG.ATTRIBUTE_LABELS.INT === '智力', 'CG.ATTRIBUTE_LABELS 仍可读取')
  const rCn = CG.rollAttributes({ age: 25, method: 'manual', attributes: CN_ATTRS, luck: 50 })
  const rEn = CG.rollAttributes({ age: 25, method: 'manual', attributes: EN_ATTRS, luck: 50 })
  check(rCn.attributes.STR === 50 && rCn.attributes.INT === 70 && rCn.attributes.EDU === 65 && rCn.luck === 50, '中文键手动属性解析为规范键且幸运固定为 50')
  deepEqual(rCn, rEn, '中文键与英文键输入结果完全一致')
  check(rCn.eduChecks.length === 1 && rCn.eduChecks[0].gain === 0, '年龄 25 教育增强检定按固定随机数执行且无成长')
  await expectThrow(() => CG.rollAttributes({ age: 25, method: 'manual', attributes: { ...CN_ATTRS, 力量: undefined } }), '缺少 STR（力量）', '缺少中文属性时按规范键报错')
  await expectThrow(() => CG.rollAttributes({ age: 25, method: 'manual', attributes: { ...CN_ATTRS, 力量: -1 } }), '属性 STR（力量）无效', '非法中文属性值报错')
  deepEqual(CG.deriveCharacter(CN_ATTRS, 30, 50), CG.deriveCharacter(EN_ATTRS, 30, 50), 'deriveCharacter 接受中文键属性并得到相同衍生值')
  check(CG.movementFor({ 力量: 40, 敏捷: 50, 体型: 60 }, 30) === 7, 'movementFor 接受中文键属性')
  const budgetCn = CG.occupationBudget('记者', { 智力: 55, 教育: 80 })
  check(budgetCn.options[0].total === 320 && budgetCn.interestPoints === 110, 'occupationBudget / parsePointFormula 接受中文键属性')

  console.log('\n[4] buildCharacter(overwrite)：仅旧归档存在时必须 overwrite，并同步覆盖归档')
  const archName = '归档重建测试员'
  const slug = C.slug(archName)
  const archivePath = path.join(C.DIRS.characters, `${slug}.json`)
  const stagedPath = path.join(C.DIRS.sheets, `${slug}.json`)
  const oldAttrs = { STR: 40, CON: 50, SIZ: 50, DEX: 50, APP: 50, INT: 50, POW: 50, EDU: 60 }
  fs.rmSync(archivePath, { force: true })
  fs.rmSync(stagedPath, { force: true })
  const oldSheet = {
    name: archName, occupation: '旧职业', age: 30, era: 'modern',
    attributes: oldAttrs, derived: CG.deriveCharacter(oldAttrs, 30, 40).derived,
    skills: {}, weapons: [], items: [], background: '旧档', createdAt: new Date().toISOString(),
  }
  check(C.saveSnapshot(oldSheet, { campaign: '旧战役', note: '旧存档' }) === archivePath, '已构造旧归档')
  check(fs.existsSync(archivePath) && !fs.existsSync(stagedPath), '旧归档存在且当前没有暂存卡')
  const buildBase = { name: archName, age: 30, luck: 66, customOccupation: true, occupationalPoints: 0 }
  await expectThrow(() => CG.buildCharacter({ ...buildBase, attributes: CN_ATTRS }), '已存在同名角色', '只有旧归档、没有暂存卡时也要 overwrite:true')
  check(fs.existsSync(archivePath) && !fs.existsSync(stagedPath), '未传 overwrite 时不会改动旧归档或创建暂存卡')
  const rebuilt = CG.buildCharacter({ ...buildBase, attributes: CN_ATTRS, overwrite: true })
  const archived = JSON.parse(fs.readFileSync(archivePath, 'utf8'))
  const staged = JSON.parse(fs.readFileSync(stagedPath, 'utf8'))
  check(fs.existsSync(rebuilt.file) && rebuilt.file === stagedPath, '重建卡写入暂存卡')
  check(rebuilt.archiveFile === archivePath, '返回值 archiveFile 指向被同步覆盖的旧归档')
  check(staged.attributes.INT === 70 && staged.derived.luck === 66 && staged.note === undefined, '暂存卡为本次重建的新属性与幸运')
  check(archived.attributes.INT === 70 && archived.attributes.STR === 50 && archived.derived.luck === 66, '旧归档已更新为本次重建的新属性与幸运')
  check(archived.note === '重建角色卡' && archived.campaign === '' && typeof archived.savedAt === 'string', '归档覆盖写入备注「重建角色卡」、campaign 空串与 savedAt')
  check(rebuilt.warnings.some((w) => w.includes('同名旧归档') && w.includes('重建角色卡')), 'warnings 明确提示已覆盖同名旧归档')

  console.log('\n[5] buildCharacter(overwrite)：没有旧归档时不新建归档')
  const freshName = '无归档重建测试员'
  const freshArchive = path.join(C.DIRS.characters, `${C.slug(freshName)}.json`)
  fs.rmSync(freshArchive, { force: true })
  const fresh = CG.buildCharacter({ ...buildBase, name: freshName, attributes: EN_ATTRS, luck: 50, overwrite: true })
  check(fresh.archiveFile === null && !fs.existsSync(freshArchive), 'overwrite:true 但没有旧归档时不会创建 characters/ 归档')
  check(!fresh.warnings.some((w) => w.includes('同名旧归档')), '没有旧归档时不产生归档覆盖 warning')
} finally {
  fs.rmSync(tmpHome, { recursive: true, force: true })
}

if (failures) {
  console.error(`\nattrs-test: ${failures} failure(s)`)
  process.exitCode = 1
} else {
  console.log('\nattrs-test: all checks passed')
}
