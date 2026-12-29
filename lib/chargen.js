// chargen.js — CoC 7e 第三章「创建调查员」：属性生成、年龄调整、教育增强、衍生值、职业点数、资产表与建卡
// 规则依据：keeper rulebook 第三章（PDF 24–40）。数据：data/tables/skills.json、data/tables/occupations.json。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import * as TB from './tables.js'
import * as CB from './combat.js'
import { ATTRIBUTE_LABELS, ATTRIBUTE_ORDER, attributeValue, normalizeAttributeName } from './attributes.js'

export { ATTRIBUTE_LABELS, ATTRIBUTE_ORDER } from './attributes.js'
const LANGUAGE_NAMES = new Set(['英语', '法语', '德语', '拉丁文', '拉丁语', '希腊语', '阿拉伯语', '日语', '俄语', '西班牙语', '意大利语', '中文', '粤语', '纳瓦霍语', '希伯来语', '梵语', '古英语'])
const SKILL_ALIASES = { 拳击: '斗殴', '格斗（拳击）': '格斗（斗殴）', '格斗(拳击)': '格斗(斗殴)', 其他语言: '语言（其他）', 易容: '乔装', 会计学: '会计' }

const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }
const int = (v, d = 0) => Math.floor(num(v, d))
// 属性输入兼容规范键、大小写变体与中文别名；规范键与中文键并存时以规范键为准。
function readAttribute(rawAttrs, key) {
  if (!rawAttrs || typeof rawAttrs !== 'object') return undefined
  const direct = rawAttrs[key]
  if (direct !== undefined && direct !== null) return direct
  for (const [k, v] of Object.entries(rawAttrs)) {
    if (v === undefined || v === null) continue
    if (normalizeAttributeName(k) === key) return v
  }
  return undefined
}
const fmtInt = (n) => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')
const money = (n) => {
  const v = Number(n)
  if (!Number.isFinite(v)) return '—'
  return Number.isInteger(v) ? `$${fmtInt(v)}` : `$${v}`
}

/* ---------------- 年龄与属性 ---------------- */

/** 年龄档位与调整（第三章：15–90 岁，不同年龄段不叠加；90 岁按 80–89 档处理）。 */
export function ageBand(age) {
  const a = Number(age)
  if (!Number.isFinite(a) || !Number.isInteger(a)) throw new Error('年龄必须是 15–90 之间的整数。')
  if (a < 15 || a > 90) throw new Error('调查员年龄必须在 15–90 之间（规则书第三章）。')
  let b
  if (a <= 19) b = { label: '15–19 岁', eduChecks: 0, eduMinus: 5, physicalPool: 5, physicalAttrs: ['STR', 'SIZ'], appMinus: 0, movPenalty: 0, luckBestOfTwo: true }
  else if (a <= 29) b = { label: '20–29 岁', eduChecks: 1, eduMinus: 0, physicalPool: 0, physicalAttrs: [], appMinus: 0, movPenalty: 0, luckBestOfTwo: false }
  else if (a <= 39) b = { label: '30–39 岁', eduChecks: 1, eduMinus: 0, physicalPool: 0, physicalAttrs: [], appMinus: 0, movPenalty: 0, luckBestOfTwo: false }
  else if (a <= 49) b = { label: '40–49 岁', eduChecks: 2, eduMinus: 0, physicalPool: 5, physicalAttrs: ['STR', 'CON', 'DEX'], appMinus: 5, movPenalty: 1, luckBestOfTwo: false }
  else if (a <= 59) b = { label: '50–59 岁', eduChecks: 3, eduMinus: 0, physicalPool: 10, physicalAttrs: ['STR', 'CON', 'DEX'], appMinus: 10, movPenalty: 2, luckBestOfTwo: false }
  else if (a <= 69) b = { label: '60–69 岁', eduChecks: 4, eduMinus: 0, physicalPool: 20, physicalAttrs: ['STR', 'CON', 'DEX'], appMinus: 15, movPenalty: 3, luckBestOfTwo: false }
  else if (a <= 79) b = { label: '70–79 岁', eduChecks: 4, eduMinus: 0, physicalPool: 40, physicalAttrs: ['STR', 'CON', 'DEX'], appMinus: 20, movPenalty: 4, luckBestOfTwo: false }
  else b = { label: a >= 90 ? '80–90 岁（90 岁按 80+ 档）' : '80–89 岁', eduChecks: 4, eduMinus: 0, physicalPool: 80, physicalAttrs: ['STR', 'CON', 'DEX'], appMinus: 25, movPenalty: 5, luckBestOfTwo: false }
  return { ...b, age: a }
}

/** 按 DEX/STR 与 SIZ 关系（以及年龄）计算步行 MOV。 */
export function movementFor(attributes, age = 30) {
  const str = num(attributeValue(attributes, 'STR') ?? 50, 50)
  const dex = num(attributeValue(attributes, 'DEX') ?? 50, 50)
  const siz = num(attributeValue(attributes, 'SIZ') ?? 50, 50)
  let mov
  if (dex < siz && str < siz) mov = 7
  else if (dex > siz && str > siz) mov = 9
  else mov = 8
  let band
  try { band = ageBand(age) } catch { band = { movPenalty: 0 } }
  return Math.max(0, mov - (band.movPenalty || 0))
}

function roll3d6x5() { return (C.die(6) + C.die(6) + C.die(6)) * 5 }
function roll2d6p6x5() { return (C.die(6) + C.die(6) + 6) * 5 }

/** 根据最终属性计算衍生值（HP/MP/SAN/MOV/DB/体格）与半值/五分之一值。 */
export function deriveCharacter(attributes, age = 30, luck = 0) {
  const a = {}
  for (const k of ATTRIBUTE_ORDER) a[k] = int(attributeValue(attributes, k) ?? 0, 0)
  const hpMax = Math.max(0, Math.floor((a.CON + a.SIZ) / 10))
  const mpMax = Math.max(0, Math.floor(a.POW / 5))
  const dbBuild = CB.dbBuildFromTotal(a.STR + a.SIZ)
  const mov = movementFor(a, age)
  const derived = {
    hp: { current: hpMax, max: hpMax },
    mp: { current: mpMax, max: mpMax },
    san: { current: Math.min(99, a.POW), max: 99 },
    luck: int(luck, 0),
    mov,
    db: String(dbBuild.db ?? '0').toLowerCase(),
    build: Number(dbBuild.build) || 0,
  }
  const halves = {}, fifths = {}
  for (const k of ATTRIBUTE_ORDER) { halves[k] = Math.floor(a[k] / 2); fifths[k] = Math.floor(a[k] / 5) }
  return { derived, halves, fifths }
}

/* ---------------- 生成属性 ---------------- */

/**
 * 生成调查员属性（含幸运）并应用年龄调整与教育增强检定。
 * opts: { age=25, method='standard'|'pointbuy', attributes?, luck?, ageAlloc?, allowLow? }
 * - standard：STR/CON/DEX/APP/POW 3D6×5；SIZ/INT/EDU (2D6+6)×5；幸运 3D6×5。
 * - pointbuy：必须在 attributes 传入 8 项（合计 460，每项 15–90，INT/SIZ ≥ 40 除非 allowLow:true）；可选规则。
 * - 传入 attributes 而未指定 pointbuy 时视为手动属性（仍按年龄调整与教育增强检定）。
 * - ageAlloc：可选，如 { STR: 3, SIZ: 2 } 指定年龄带来的体格/力量/敏捷合计扣减；省略时自动按顺序扣减。
 */
export function rollAttributes(opts = {}) {
  const method = String(opts.method ?? 'standard').toLowerCase()
  if (!['standard', 'pointbuy', 'manual'].includes(method)) throw new Error('method 只能是 standard / pointbuy / manual。')
  const age = opts.age == null ? 25 : Number(opts.age)
  const band = ageBand(age)
  const warnings = []

  let initial = null
  if (opts.attributes != null && typeof opts.attributes === 'object') {
    initial = {}
    for (const k of ATTRIBUTE_ORDER) {
      const raw = readAttribute(opts.attributes, k)
      if (raw === undefined) throw new Error(`attributes 缺少 ${k}（${ATTRIBUTE_LABELS[k]}）。`)
      const v = Number(raw)
      if (!Number.isFinite(v) || v < 0) throw new Error(`属性 ${k}（${ATTRIBUTE_LABELS[k]}）无效。`)
      initial[k] = Math.floor(v)
    }
  }
  if (method === 'pointbuy') {
    if (!initial) throw new Error('购点制需要在 attributes 传入 8 项属性（合计 460）。')
    const total = ATTRIBUTE_ORDER.reduce((s, k) => s + initial[k], 0)
    if (total !== 460) throw new Error(`购点制要求 8 项属性合计 460 点，当前合计 ${total}。`)
    for (const k of ATTRIBUTE_ORDER) if (initial[k] < 15 || initial[k] > 90) throw new Error(`购点制每项属性须在 15–90 之间：${k} = ${initial[k]}。`)
    if ((initial.INT < 40 || initial.SIZ < 40) && opts.allowLow !== true) throw new Error('购点制默认 INT 与 SIZ 不能低于 40（如 KP 允许请传 allowLow:true）。')
  }
  if (!initial) {
    initial = {}
    for (const k of ATTRIBUTE_ORDER) initial[k] = ['SIZ', 'INT', 'EDU'].includes(k) ? roll2d6p6x5() : roll3d6x5()
  }

  let luck
  const luckRolls = []
  if (opts.luck != null && opts.luck !== '') {
    luck = Math.floor(Number(opts.luck))
    if (!Number.isFinite(luck)) throw new Error('luck 必须是数字。')
    luckRolls.push(luck)
  } else {
    const r1 = roll3d6x5(); luckRolls.push(r1)
    if (band.luckBestOfTwo) { const r2 = roll3d6x5(); luckRolls.push(r2); luck = Math.max(r1, r2) } else luck = r1
  }

  const attributes = { ...initial }
  const adjustments = []
  const ageAlloc = {}

  if (band.physicalPool > 0) {
    let alloc = null
    if (opts.ageAlloc != null && typeof opts.ageAlloc === 'object') {
      alloc = {}
      for (const [rawK, rawV] of Object.entries(opts.ageAlloc)) {
        const k = normalizeAttributeName(rawK) ?? String(rawK).trim().toUpperCase()
        const v = Number(rawV)
        if (!band.physicalAttrs.includes(k)) throw new Error(`年龄扣减只能分配给 ${band.physicalAttrs.map((x) => ATTRIBUTE_LABELS[x]).join('、')}；收到 ${rawK}。`)
        if (!Number.isFinite(v) || v < 0 || !Number.isInteger(v)) throw new Error('ageAlloc 的扣减值必须是非负整数。')
        alloc[k] = (alloc[k] || 0) + v
      }
      const sum = Object.values(alloc).reduce((s, v) => s + v, 0)
      if (sum !== band.physicalPool) throw new Error(`年龄 ${band.label} 须从 ${band.physicalAttrs.map((x) => ATTRIBUTE_LABELS[x]).join('/')} 合计扣减 ${band.physicalPool} 点，当前分配了 ${sum} 点。`)
      for (const [k, v] of Object.entries(alloc)) {
        if (v > attributes[k]) throw new Error(`${ATTRIBUTE_LABELS[k]} 只有 ${attributes[k]}，不能扣减 ${v}。`)
        attributes[k] -= v
        ageAlloc[k] = v
      }
    } else {
      let remaining = band.physicalPool
      for (const k of band.physicalAttrs) {
        const take = Math.min(attributes[k], remaining)
        if (take > 0) { attributes[k] -= take; ageAlloc[k] = take; remaining -= take }
      }
      if (remaining > 0) warnings.push(`年龄扣减顺位扣完后仍余 ${remaining} 点，请依 KP 裁定从其它属性扣除。`)
    }
    adjustments.push(`年龄 ${band.label}：${band.physicalAttrs.map((x) => ATTRIBUTE_LABELS[x]).join('/')} 合计 −${band.physicalPool}（${Object.entries(ageAlloc).map(([k, v]) => `${ATTRIBUTE_LABELS[k]}−${v}`).join('，') || '由 KP 裁定'}）`)
  }
  if (band.eduMinus > 0) {
    attributes.EDU = Math.max(0, attributes.EDU - band.eduMinus)
    adjustments.push(`年龄 ${band.label}：教育 −${band.eduMinus}`)
  }
  if (band.appMinus > 0) {
    attributes.APP = Math.max(0, attributes.APP - band.appMinus)
    adjustments.push(`年龄 ${band.label}：外貌 −${band.appMinus}`)
  }

  const eduChecks = []
  for (let i = 0; i < band.eduChecks; i++) {
    const before = attributes.EDU
    const roll = C.die(100)
    let gain = 0
    if (roll > attributes.EDU) {
      gain = C.die(10)
      attributes.EDU = Math.min(99, attributes.EDU + gain)
    }
    eduChecks.push({ check: i + 1, roll, before, gain, after: attributes.EDU })
    adjustments.push(`教育增强检定 #${i + 1}：d100=${roll} vs EDU ${before} → ${gain ? `+${gain}` : '无成长'}（EDU ${attributes.EDU}）`)
  }

  if (band.luckBestOfTwo) adjustments.push(`年龄 ${band.label}：幸运掷两次取高（${luckRolls.join('、')}）→ ${luck}`)

  const { derived, halves, fifths } = deriveCharacter(attributes, age, luck)
  if (derived.db !== '0' || derived.build !== 0) adjustments.push(`力量+体型 = ${attributes.STR + attributes.SIZ} → DB ${derived.db} / 体格 ${derived.build}`)
  return {
    age, band: band.label, method, initialAttributes: initial, attributes, luck, luckRolls,
    ageAlloc, adjustments, eduChecks, derived, halves, fifths, warnings,
  }
}

/* ---------------- 职业与技能点 ---------------- */

/** 解析职业「本职技能点」公式，如「教育x2+意志x2或敏捷x2」→ 多个可选方案。 */
export function parsePointFormula(formula, attributes = {}) {
  const raw = String(formula ?? '').trim()
  if (!raw) throw new Error('职业缺少本职技能点公式。')
  const normalized = raw.replace(/[×xX]/g, 'x').replace(/＋/g, '+').replace(/，/g, '+').replace(/\s+/g, '')
  const chunks = normalized.split(/或|或者/).map((s) => s.trim()).filter(Boolean)
  const splitTerms = (s) => s.split('+').map((t) => t.trim()).filter(Boolean)
  const evalTerm = (t) => {
    const m = t.match(/^(力量|体质|体型|敏捷|外貌|智力|意志|教育)x(\d+)$/)
    if (!m) throw new Error(`无法解析职业点数公式项「${t}」（公式：${formula}）。`)
    const attr = normalizeAttributeName(m[1])
    const mult = Number(m[2])
    return { text: `${m[1]}x${m[2]}`, label: `${ATTRIBUTE_LABELS[attr]}×${mult}`, attr, mult, value: num(attributeValue(attributes, attr) ?? 0, 0) * mult }
  }
  const firstTerms = splitTerms(chunks[0])
  if (!firstTerms.length) throw new Error(`无法解析职业点数公式「${formula}」。`)
  const makeOption = (terms) => {
    const items = terms.map(evalTerm)
    return { expression: terms.join('+'), terms: items, total: items.reduce((s, x) => s + x.value, 0) }
  }
  const options = [makeOption(firstTerms)]
  for (const ch of chunks.slice(1)) {
    const altTerms = splitTerms(ch)
    const terms = firstTerms.length > 1 ? [...firstTerms.slice(0, -1), ...altTerms] : altTerms
    options.push(makeOption(terms))
  }
  const seen = new Set()
  const uniq = options.filter((o) => { if (seen.has(o.expression)) return false; seen.add(o.expression); return true })
  return { formula: raw, options: uniq.map((o, i) => ({ index: i + 1, ...o })) }
}

/** 根据职业名与属性计算本职技能点选项、兴趣技能点、信用评级范围。 */
export function occupationBudget(occupation, attributes = {}) {
  const r = TB.getOccupation(occupation)
  if (r.error) throw new Error(r.error)
  if (!r.entry) {
    const names = (r.candidates ?? []).map((e) => e.name)
    throw new Error(`职业「${occupation}」匹配到多个：${names.join('、')}。请写完整职业名。`)
  }
  const entry = r.entry
  const parsed = parsePointFormula(entry.skillPoints, attributes)
  return {
    entry,
    formula: entry.skillPoints,
    options: parsed.options,
    interestPoints: num(attributeValue(attributes, 'INT') ?? 0, 0) * 2,
    creditRange: entry.creditRating,
    skillsText: entry.skills,
  }
}

/* ---------------- 技能基础值 ---------------- */

// 职业表里出现、技能表未单列的常见专攻：基础值与所属组一致（艺术与手艺 5%，科学 1%）。
const GROUP_SHORTHANDS = { 艺术: '艺术与手艺' }
const SPECIALTY_ALIASES = { 科学: { 物理学: '物理' } }
const EXTRA_SPECIALTIES = { 艺术与手艺: { 设计图纸: 5, 农事: 5, 乐器: 5, 文学: 5 } }
const PLACEHOLDER_RE = /任一|任意|自选|任选|下列|以下选|社交技能|有关学术|个人专业|个人特质|任[一二三四五六七八九十两\d]|或/

function parseParenForm(raw) {
  const m = String(raw ?? '').trim().match(/^(.+?)[（(]([^（）()]*)[）)]$/)
  if (!m) return null
  return { head: m[1].replace(/\s+/g, ''), tail: m[2].replace(/\s+/g, '') }
}

function isPlaceholder(text) {
  return !text || PLACEHOLDER_RE.test(text)
}

function groupMembers(e, groups) {
  return groups?.[e.name] ?? []
}

function groupChoices(e, groups) {
  const extras = [...Object.keys(EXTRA_SPECIALTIES[e.name] ?? {}), ...Object.keys(SPECIALTY_ALIASES[e.name] ?? {})]
  return [...new Set([...groupMembers(e, groups), ...extras])]
}

function formatGroupChoices(e, groups) {
  return groupChoices(e, groups).map((m) => `${e.name}（${m}）`).join('、')
}

function groupError(raw, e, groups, { placeholder = false } = {}) {
  const opts = formatGroupChoices(e, groups)
  if (placeholder) return new Error(`「${raw}」是占位写法，必须指定具体专攻；可选：${opts}。`)
  if (raw === e.name || GROUP_SHORTHANDS[raw] === e.name) return new Error(`「${raw}」是技能专攻组，必须指定具体专攻${opts ? `（例如 ${opts}）` : ''}。`)
  return new Error(`「${raw}」不是「${e.name}」已登记的具体专攻，必须指定具体专攻${opts ? `（可选：${opts}）` : ''}。`)
}

function placeholderMessage(raw) {
  let cands = []
  const m = String(raw).match(/^(.+?)[（(]([^（）()]+)[）)]$/)
  if (m) {
    let inner = m[2].trim()
    if (!inner.startsWith('或')) {
      const fromExample = inner.startsWith('例如')
      if (fromExample) inner = inner.replace(/^例如/, '')
      if (/[、，,]/.test(inner)) {
        const parts = inner.split(/[、，,]|或/).map((s) => s.trim()).filter(Boolean)
        if (!fromExample || parts.length > 1) cands = parts
      } else if (fromExample && inner.includes('选择')) {
        cands = [inner.split('选择').pop().trim()].filter(Boolean)
      }
    }
  }
  if (!cands.length) {
    const colon = String(raw).match(/[：:](.+)$/)
    if (colon) cands = colon[1].split(/[、，,]|或/).map((s) => s.trim()).filter(Boolean)
  }
  const softPlaceholder = /任一|任意|自选|任选|下列|以下选|社交技能|有关学术|个人专业|个人特质|任[一二三四五六七八九十两\d]/.test(String(raw))
  if (!cands.length && !softPlaceholder && /^[^（）()]+(?:或[^（）()]+)+$/.test(String(raw))) {
    cands = String(raw).split('或').map((s) => s.trim()).filter(Boolean)
  }
  let msg = `「${raw}」是职业表中的占位/选择说明，不是具体技能名。`
  msg += cands.length
    ? `请从中选定一项并填写标准技能名：${cands.join('、')}（专攻须写具体专攻）。`
    : '请从技能表中选定具体技能后填写标准名（可用 coc_skill_list 查询；专攻须写具体专攻，如「艺术与手艺（摄影）」「格斗（斗殴）」）。'
  return msg
}

function skillEntryResult(e, attributes) {
  if (e.special === 'half-dex') return { base: Math.floor(num(attributeValue(attributes, 'DEX') ?? 0, 0) / 2), matched: e.name, warning: null }
  if (e.special === 'edu') return { base: int(attributeValue(attributes, 'EDU') ?? 0, 0), matched: e.name, warning: null }
  if (typeof e.baseValue === 'number') return { base: e.baseValue, matched: e.name, warning: null }
  return { base: 0, matched: e.name, warning: null }
}

/** 计算某技能在给定属性下的基础成功率（处理闪避、母语、语言（其他）、专攻组与职业表占位写法）。 */
export function baseSkillOf(name, attributes = {}) {
  const raw = String(name ?? '').trim()
  if (!raw) throw new Error('技能名不能为空。')
  const norm = raw.replace(/\s+/g, '')
  if (/^母语/.test(norm) || /^语言[（(]母语[）)]/.test(norm)) {
    return { base: int(attributeValue(attributes, 'EDU') ?? 0, 0), matched: '语言（母语）', warning: null }
  }
  const alias = SKILL_ALIASES[raw] ?? SKILL_ALIASES[norm]
  const query = alias ?? raw
  const paren = parseParenForm(query)
  // 语言（其他）按具体语言分别记录，但基础值统一为 1%；占位写法需明确报错。
  if (paren && (paren.head === '语言' || paren.head === '其他语言')) {
    if (isPlaceholder(paren.tail)) throw new Error(`「${raw}」是占位写法，必须指定具体语言（例如 语言（英语）、语言（拉丁文）、语言（日语）等，基础值均为 1%）。`)
    return { base: 1, matched: '语言（其他）', warning: null }
  }
  // 专攻组（含「艺术」简写、未登记专攻与占位写法）。
  if (paren) {
    const groupName = GROUP_SHORTHANDS[paren.head] ?? paren.head
    const gp = TB.getSkill(groupName)
    if (gp.entry?.isGroup) {
      const e = gp.entry
      const groups = gp.groups
      if (isPlaceholder(paren.tail)) throw groupError(raw, e, groups, { placeholder: true })
      const members = groupMembers(e, groups)
      const memberProbe = TB.getSkill(`${e.name}（${paren.tail}）`)
      if (memberProbe.entry && !memberProbe.entry.isGroup && members.some((m) => String(m).replace(/\s+/g, '') === memberProbe.entry.name.replace(/\s+/g, ''))) {
        return skillEntryResult(memberProbe.entry, attributes)
      }
      const mapped = SPECIALTY_ALIASES[e.name]?.[paren.tail]
      if (mapped) {
        const mr = TB.getSkill(mapped)
        if (mr.entry && !mr.entry.isGroup) return skillEntryResult(mr.entry, attributes)
      }
      const extra = EXTRA_SPECIALTIES[e.name]?.[paren.tail]
      if (typeof extra === 'number') return { base: extra, matched: `${e.name}（${paren.tail}）`, warning: null }
      if (typeof e.baseValue === 'number') {
        return {
          base: e.baseValue,
          matched: `${e.name}（${paren.tail}）`,
          warning: `专攻「${e.name}（${paren.tail}）」未在技能表中单独登记，已按「${e.name}」组基础值 ${e.baseValue}% 计（标准专攻：${formatGroupChoices(e, groups)}）。`,
        }
      }
      throw groupError(raw, e, groups)
    }
  }
  // 职业表里的占位/选择说明（如「自选一技能」「一种社交技能（…）」「生存（任一）」）。
  if (PLACEHOLDER_RE.test(raw)) {
    const ph = parseParenForm(raw)
    if (ph) {
      const h = TB.getSkill(ph.head)
      if (h.entry && !h.entry.isGroup) {
        const res = skillEntryResult(h.entry, attributes)
        return { ...res, warning: `「${raw}」是职业表中的占位写法；技能表未单列「${ph.head}」的具体专攻，已按「${res.matched}」基础值 ${res.base}% 计，具体专攻请按规则书/KP 确认。` }
      }
    }
    throw new Error(placeholderMessage(raw))
  }
  const r = TB.getSkill(query)
  if (r.entry) {
    const e = r.entry
    if (e.isGroup) throw groupError(raw, e, r.groups)
    return skillEntryResult(e, attributes)
  }
  if (Array.isArray(r.candidates) && r.candidates.length) {
    const names = r.candidates.map((e) => e.name)
    throw new Error(`技能「${raw}」匹配到多个技能：${names.join('、')}。请写得更具体（或使用技能表中的标准名称）。`)
  }
  if (/^语言/.test(norm) || LANGUAGE_NAMES.has(norm)) return { base: 1, matched: '语言（其他）', warning: null }
  return { base: 0, matched: null, warning: `技能「${raw}」未在技能表中找到，基础值按 0 计（请确认技能名；可用 coc_skill_list 查询标准名）。` }
}

/* ---------------- 表Ⅱ：现金与其他资产 ---------------- */

const ASSET_TABLES = {
  '1920s': {
    label: '1920 年代',
    rows: [
      { min: 0, max: 0, level: '身无分文', cash: () => 0.5, assets: () => null, spending: () => 0.5, rules: { cash: '$0.5', assets: '无', spending: '$0.5' } },
      { min: 1, max: 9, level: '贫穷', cash: (cr) => cr * 1, assets: (cr) => cr * 10, spending: () => 2, rules: { cash: 'CR×1', assets: 'CR×10', spending: '$2' } },
      { min: 10, max: 49, level: '标准', cash: (cr) => cr * 2, assets: (cr) => cr * 50, spending: () => 10, rules: { cash: 'CR×2', assets: 'CR×50', spending: '$10' } },
      { min: 50, max: 89, level: '小康', cash: (cr) => cr * 5, assets: (cr) => cr * 500, spending: () => 50, rules: { cash: 'CR×5', assets: 'CR×500', spending: '$50' } },
      { min: 90, max: 98, level: '富裕', cash: (cr) => cr * 20, assets: (cr) => cr * 2000, spending: () => 250, rules: { cash: 'CR×20', assets: 'CR×2000', spending: '$250' } },
      { min: 99, max: 99, level: '富豪', cash: () => null, cashText: '$50,000', assets: () => null, assetsText: '$5M+', spending: () => 5000, rules: { cash: '$50,000', assets: '$5M+', spending: '$5,000' } },
    ],
  },
  modern: {
    label: '现代',
    rows: [
      { min: 0, max: 0, level: '身无分文', cash: () => 10, assets: () => null, spending: () => 10, rules: { cash: '$10', assets: '无', spending: '$10' } },
      { min: 1, max: 9, level: '贫穷', cash: (cr) => cr * 20, assets: (cr) => cr * 200, spending: () => 40, rules: { cash: 'CR×20', assets: 'CR×200', spending: '$40' } },
      { min: 10, max: 49, level: '标准', cash: (cr) => cr * 40, assets: (cr) => cr * 1000, spending: () => 200, rules: { cash: 'CR×40', assets: 'CR×1000', spending: '$200' } },
      { min: 50, max: 89, level: '小康', cash: (cr) => cr * 100, assets: (cr) => cr * 10000, spending: () => 1000, rules: { cash: 'CR×100', assets: 'CR×10000', spending: '$1000' } },
      { min: 90, max: 98, level: '富裕', cash: (cr) => cr * 400, assets: (cr) => cr * 40000, spending: () => 5000, rules: { cash: 'CR×400', assets: 'CR×40000', spending: '$5000' } },
      { min: 99, max: 99, level: '富豪', cash: () => null, cashText: '$1M', assets: () => null, assetsText: '$100M+', spending: () => 100000, rules: { cash: '$1M', assets: '$100M+', spending: '$100,000' } },
    ],
  },
}

export function normalizeEra(era) {
  const s = String(era ?? '').trim().toLowerCase()
  if (s === 'modern' || s === '现代' || s === '当代' || s === 'now') return 'modern'
  return '1920s'
}

/** 表Ⅱ：按信用评级与时代查现金、其他资产、消费水平。 */
export function lookupAssets(creditRating, era = '1920s') {
  const eraKey = normalizeEra(era)
  const raw = Number(creditRating)
  if (!Number.isFinite(raw)) throw new Error('需要信用评级（creditRating，0–99）。')
  if (raw > 99) throw new Error('信用评级不能超过 99。')
  const cr = raw < 0 ? 0 : Math.floor(raw)
  const table = ASSET_TABLES[eraKey]
  const row = table.rows.find((r) => cr >= r.min && cr <= r.max)
  const cashVal = row.cash(cr)
  const assetsVal = row.assets(cr)
  const spendingVal = row.spending(cr)
  return {
    era: eraKey, eraLabel: table.label, creditRating: cr, level: row.level,
    cash: cashVal, cashText: row.cashText ?? (cashVal != null ? money(cashVal) : '—'),
    assets: assetsVal, assetsText: row.assetsText ?? (assetsVal != null ? money(assetsVal) : '无'),
    spending: spendingVal, spendingText: money(spendingVal),
    rules: row.rules,
  }
}

/* ---------------- 建卡 ---------------- */

/** 按字段生成可读背景字符串；返回背景文本与关键连接。 */
export function formatBackground(bg) {
  if (bg == null) return { text: '', keyConnection: '' }
  if (typeof bg === 'string') return { text: bg.trim(), keyConnection: '' }
  if (typeof bg !== 'object') return { text: String(bg), keyConnection: '' }
  const order = ['形象描述', '思想/信念', '重要之人', '意义非凡之地', '宝贵之物', '特质']
  const lines = []
  for (const k of order) {
    const v = bg[k]
    if (v != null && String(v).trim()) lines.push(`${k}：${String(v).trim()}`)
  }
  for (const [k, v] of Object.entries(bg)) {
    if (order.includes(k) || k === '关键连接' || k === 'keyConnection') continue
    if (v != null && String(v).trim()) lines.push(`${k}：${String(v).trim()}`)
  }
  const keyConnection = String(bg['关键连接'] ?? bg.keyConnection ?? '').trim()
  if (keyConnection) lines.push(`关键连接：${keyConnection}`)
  return { text: lines.join('\n'), keyConnection }
}

/**
 * 建卡并写入 sheets 目录（成为当前角色卡）。
 * 传入的 attributes 视为「最终属性」（已含年龄调整与教育增强）； occupations/interest 是分配到各技能的原始点数。
 */
export function buildCharacter(args = {}) {
  const name = String(args.name ?? '').trim()
  if (!name) throw new Error('缺少角色名 name。')
  const age = args.age == null ? 30 : Number(args.age)
  ageBand(age) // 校验年龄
  const eraKey = normalizeEra(args.era)
  const rawAttrs = args.attributes
  if (!rawAttrs || typeof rawAttrs !== 'object') throw new Error('缺少 attributes（8 项最终属性；可先调用 coc_chargen action=roll 生成）。')
  const attributes = {}
  for (const key of ATTRIBUTE_ORDER) {
    const raw = readAttribute(rawAttrs, key)
    const v = Number(raw)
    if (raw === undefined || !Number.isFinite(v)) throw new Error(`属性 ${key}（${ATTRIBUTE_LABELS[key]}）缺失或不是数字。`)
    attributes[key] = Math.floor(v)
  }
  if (C.findSheetFile(name) && args.overwrite !== true) throw new Error(`已存在同名角色「${name}」。如确认覆盖请传 overwrite:true（注意：characters/ 里的存档优先于 sheets/）。`)
  const archiveFile = path.join(C.DIRS.characters, `${C.slug(name)}.json`)
  const hadArchive = fs.existsSync(archiveFile)

  let luck
  if (args.luck != null && args.luck !== '') {
    luck = Math.floor(Number(args.luck))
    if (!Number.isFinite(luck) || luck < 0) throw new Error('luck 必须是非负数字。')
  } else {
    luck = roll3d6x5()
  }

  const warnings = []
  let budget
  if (args.customOccupation === true) {
    const pts = Number(args.occupationalPoints)
    if (!Number.isFinite(pts) || pts < 0) throw new Error('自定义职业需要 occupationalPoints（本职技能点，数字）。')
    budget = {
      custom: true, entry: null,
      options: [{ index: 1, expression: '自定义职业点数', terms: [], total: Math.floor(pts) }],
      interestPoints: attributes.INT * 2,
      creditRange: { min: args.creditMin != null ? Number(args.creditMin) : 0, max: args.creditMax != null ? Number(args.creditMax) : 99, text: `${args.creditMin ?? 0}-${args.creditMax ?? 99}` },
      skillsText: String(args.occupationSkills ?? ''),
    }
  } else {
    if (!args.occupation || !String(args.occupation).trim()) throw new Error('缺少 occupation（职业名）。可用 coc_occupation action=list 查看范例职业，或传 customOccupation:true 自建职业。')
    budget = occupationBudget(String(args.occupation), attributes)
  }

  const options = budget.options
  let chosen
  if (args.pointOption != null && args.pointOption !== '') {
    if (typeof args.pointOption === 'string' && !/^\d+$/.test(args.pointOption.trim())) {
      const norm = args.pointOption.replace(/\s+/g, '')
      chosen = options.find((o) => o.expression.replace(/\s+/g, '') === norm)
    } else {
      const idx = Math.floor(Number(args.pointOption))
      chosen = options.find((o) => o.index === idx)
    }
    if (!chosen) throw new Error(`无效的 pointOption「${args.pointOption}」。可选：${options.map((o) => `${o.index}. ${o.expression}（${o.total} 点）`).join('；')}`)
  } else {
    chosen = [...options].sort((a, b) => b.total - a.total)[0]
  }

  const occRaw = args.occupational && typeof args.occupational === 'object' ? args.occupational : {}
  const intRaw = args.interest && typeof args.interest === 'object' ? args.interest : {}
  const occAlloc = {}, intAlloc = {}
  let occCreditPoints = null
  for (const [k, v] of Object.entries(occRaw)) {
    const key = String(k).trim()
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error(`occupational 中「${key}」的点数必须是非负整数。`)
    if (key === '信用评级') { occCreditPoints = n; continue }
    occAlloc[key] = (occAlloc[key] || 0) + n
  }
  for (const [k, v] of Object.entries(intRaw)) {
    const key = String(k).trim()
    const n = Number(v)
    if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) throw new Error(`interest 中「${key}」的点数必须是非负整数。`)
    if (key === '信用评级') throw new Error('信用评级只能用本职技能点分配（interest 不允许信用评级）。')
    intAlloc[key] = (intAlloc[key] || 0) + n
  }

  let creditRating = null
  if (args.creditRating != null && args.creditRating !== '') {
    creditRating = Math.floor(Number(args.creditRating))
    if (!Number.isFinite(creditRating)) throw new Error('creditRating 必须是数字。')
  }
  if (occCreditPoints != null) {
    if (creditRating != null && creditRating !== occCreditPoints) throw new Error('creditRating 与 occupational 里的「信用评级」点数不一致，请只保留一个。')
    creditRating = occCreditPoints
  }
  if (creditRating != null) {
    const cr = budget.creditRange
    if (creditRating < 0) throw new Error('信用评级不能为负。')
    if (creditRating > 99) throw new Error('信用评级不能超过 99。')
    if (creditRating > cr.max) throw new Error(`信用评级 ${creditRating} 超过职业「${budget.entry?.name ?? args.occupation}」的上限 ${cr.max}。`)
    if (creditRating < cr.min) {
      const msg = `信用评级 ${creditRating} 低于职业下限 ${cr.min}（职业范围 ${cr.min}–${cr.max}）。`
      if (args.relaxCreditRange === true) warnings.push(msg + '已按 relaxCreditRange 放行。')
      else throw new Error(msg + '如 KP 允许可传 relaxCreditRange:true。')
    }
  } else {
    warnings.push(`未分配信用评级（职业范围 ${budget.creditRange.min}–${budget.creditRange.max}）；建议在范围内投入本职技能点。`)
  }

  const occSpent = Object.values(occAlloc).reduce((a, b) => a + b, 0) + (creditRating != null ? creditRating : 0)
  const intSpent = Object.values(intAlloc).reduce((a, b) => a + b, 0)
  if (occSpent > chosen.total) throw new Error(`本职技能点超支：已分配 ${occSpent}，可用 ${chosen.total}（${chosen.expression}）。`)
  if (intSpent > budget.interestPoints) throw new Error(`兴趣技能点超支：已分配 ${intSpent}，可用 ${budget.interestPoints}（INT×2）。`)
  if (occSpent < chosen.total) warnings.push(`本职技能点未用完：已分配 ${occSpent}/${chosen.total}，余下 ${chosen.total - occSpent} 点按规则作废。`)
  if (intSpent < budget.interestPoints) warnings.push(`兴趣技能点未用完：已分配 ${intSpent}/${budget.interestPoints}，余下 ${budget.interestPoints - intSpent} 点按规则作废。`)

  const skills = {}
  const baseInfo = {}
  const names = new Set([...Object.keys(occAlloc), ...Object.keys(intAlloc)])
  for (const raw of names) {
    const key = String(raw).trim()
    if (!key) continue
    if (key === '克苏鲁神话') throw new Error('克苏鲁神话不能分配技能点（兴趣点也不允许）。')
    const occ = occAlloc[key] || 0
    const intr = intAlloc[key] || 0
    if (!occ && !intr) continue
    const b = baseSkillOf(key, attributes)
    if (b.warning) warnings.push(b.warning)
    const total = b.base + occ + intr
    if (total > 99) warnings.push(`技能「${key}」最终值 ${total}% 超过 99%（如 KP 允许可保留）。`)
    skills[key] = total
    baseInfo[key] = { base: b.base, matched: b.matched, occupational: occ, interest: intr }
  }
  if (creditRating != null) skills['信用评级'] = creditRating

  const bg = formatBackground(args.background)
  let backgroundText = bg.text
  if (args.backgroundText != null && String(args.backgroundText).trim()) backgroundText = [backgroundText, String(args.backgroundText).trim()].filter(Boolean).join('\n')

  const items = Array.isArray(args.items) ? [...args.items] : []
  const weapons = Array.isArray(args.weapons) ? [...args.weapons] : []
  const char = deriveCharacter(attributes, age, luck)
  let assets = null
  if (creditRating != null) {
    try { assets = lookupAssets(creditRating, eraKey) } catch (e) { warnings.push('资产表查询失败：' + e.message) }
  }

  const sheet = {
    name,
    occupation: budget.entry ? budget.entry.name : String(args.occupation ?? '自定义职业').trim(),
    gender: String(args.gender ?? '').trim(),
    age, era: eraKey,
    attributes: { ...attributes },
    derived: char.derived,
    skills,
    weapons, items, background: backgroundText,
    createdAt: new Date().toISOString(),
  }
  if (args.notes != null && String(args.notes).trim()) sheet.notes = String(args.notes).trim()
  if (assets) sheet.assets = assets
  if (bg.keyConnection) sheet.madness = { keyConnection: bg.keyConnection }
  const file = C.persistSheet(sheet)
  C.ensureDirs()
  let overwrittenArchive = null
  if (args.overwrite === true && hadArchive) {
    overwrittenArchive = C.saveSnapshot(sheet, { campaign: '', note: '重建角色卡' })
    warnings.push(`已同时覆盖 characters/ 同名旧归档：${overwrittenArchive}（备注为「重建角色卡」），避免换工作区或清理暂存后旧归档复活。`)
  }
  return {
    sheet, file, archiveFile: overwrittenArchive,
    budget: {
      occupation: sheet.occupation, formula: budget.formula ?? chosen.expression, options,
      chosenOption: chosen, occupationalSpent: occSpent, interestPoints: budget.interestPoints, interestSpent: intSpent,
      creditRange: budget.creditRange,
    },
    baseInfo, assets, warnings,
  }
}
