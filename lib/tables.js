// tables.js — CoC 7e 规则数据表：技能基础值（第四章）、职业（第三章）、武器列表（表XVII）与装备物价（附录Ⅲ）
// 数据来自 data/tables/*.json（由规则书 PDF 抽取生成），首次访问时加载并缓存。
import fs from 'node:fs'
import path from 'node:path'
import { PKG_ROOT } from './core.js'

export const TABLES_DIR = path.join(PKG_ROOT, 'data', 'tables')

let cache = null

function norm(s) {
  return String(s ?? '').toLowerCase().replace(/[\s，,。；;：:（）()《》「」『』·・\-—–_/\\]/g, '')
}

function readTable(name, fallback) {
  try {
    return JSON.parse(fs.readFileSync(path.join(TABLES_DIR, name + '.json'), 'utf8'))
  } catch {
    return fallback
  }
}

function load() {
  if (cache) return cache
  const skills = readTable('skills', { entries: [], groups: {}, count: 0 })
  const occupations = readTable('occupations', { entries: [], count: 0 })
  const weapons = readTable('weapons', { sections: [], count: 0 })
  const equipment = readTable('equipment', { entries: [], eras: {}, blackMarket: { entries: [] }, count: 0 })
  for (const e of skills.entries ?? []) { e._normName = norm(e.name); e._normRef = norm(e.listRef ?? '') }
  for (const e of occupations.entries ?? []) { e._normName = norm(e.name); e._normSkills = norm(e.skills); e._normPoint = norm(e.skillPoints) }
  for (const sec of weapons.sections ?? []) {
    for (const w of sec.weapons ?? []) {
      w._normName = norm(w.name)
      w._normAll = norm([w.name, w.skill, w.damage, w.penetration, w.range, w.attacks, w.ammo, w.price, w.malfunction, w.era, sec.title].join(' '))
    }
  }
  for (const e of equipment.entries ?? []) {
    e._normName = norm(e.name)
    e._normAll = norm([e.name, e.category, e.subcategory, e.text, e.price].join(' '))
  }
  cache = { skills: skills.entries ?? [], skillGroups: skills.groups ?? {}, occupationEntries: occupations.entries ?? [], weaponSections: weapons.sections ?? [], equipmentEntries: equipment.entries ?? [], equipmentEras: equipment.eras ?? {}, blackMarket: equipment.blackMarket ?? { entries: [] } }
  return cache
}

export function tablesStats() {
  const t = load()
  const weapons = t.weaponSections.reduce((n, s) => n + (s.weapons?.length ?? 0), 0)
  return [
    { id: 'skills', label: '技能基础值表（第四章）', count: t.skills.length },
    { id: 'occupations', label: '职业表（第三章）', count: t.occupationEntries.length },
    { id: 'weapons', label: '武器列表（表XVII）', count: weapons },
    { id: 'equipment', label: '装备与物价表（附录Ⅲ）', count: t.equipmentEntries.length },
  ]
}

/* ---------------- 技能 ---------------- */

export function skillBaseText(e, sheet) {
  const attrs = sheet?.attributes ?? {}
  if (typeof e.baseValue === 'number') return `${e.base}`
  if (e.special === 'half-dex') {
    const dex = attrs.DEX
    return `一半DEX` + (typeof dex === 'number' ? `（当前角色 DEX ${dex} → ${Math.floor(dex / 2)}%）` : '')
  }
  if (e.special === 'edu') {
    const edu = attrs.EDU
    return `EDU` + (typeof edu === 'number' ? `（当前角色 EDU ${edu}）` : '')
  }
  if (e.special === 'specialty') return '各种各样（按专攻，见该专攻组）'
  return e.base
}

export function searchSkills({ query = '', group = '', limit = 200, offset = 0 } = {}) {
  const t = load()
  let base = t.skills
  if (group) {
    const g = norm(group)
    base = base.filter((e) => norm(e.group ?? '') === g || norm(e.name) === g)
  }
  const tokens = String(query ?? '').trim().split(/[\s，,、;；]+/).map(norm).filter(Boolean)
  if (tokens.length) base = base.filter((e) => tokens.every((tk) => e._normName.includes(tk) || e._normRef.includes(tk) || norm(e.base).includes(tk) || (e.group && norm(e.group).includes(tk))))
  const lim = Math.max(1, Math.min(500, Number(limit) || 200))
  const off = Math.max(0, Number(offset) || 0)
  return { total: base.length, offset: off, items: base.slice(off, off + lim), groups: t.skillGroups }
}

export function getSkill(name) {
  const t = load()
  const q = norm(name)
  if (!q) return { error: '请提供 skill 技能名。' }
  const exact = t.skills.find((e) => e._normName === q)
  if (exact) return { entry: exact, groups: t.skillGroups }
  for (const [g, members] of Object.entries(t.skillGroups)) {
    const ng = norm(g)
    if (q.startsWith(ng) && q.length > ng.length) {
      const rest = q.slice(ng.length)
      const m = t.skills.find((e) => e._normName === rest && members.some((x) => norm(x) === rest))
      if (m) return { entry: m, groups: t.skillGroups }
    }
  }
  const cands = t.skills.filter((e) => e._normName.includes(q) || q.includes(e._normName))
  if (cands.length === 1) return { entry: cands[0], groups: t.skillGroups }
  if (!cands.length) return { error: `未找到技能「${name}」。` }
  return { candidates: cands, groups: t.skillGroups }
}

export function formatSkillList(res) {
  const lines = []
  if (!res.total) return '没有匹配的技能。'
  lines.push(`共 ${res.total} 项技能（显示 ${res.items.length} 项）：`)
  for (const e of res.items) {
    const flags = []
    if (e.group && !e.isGroup) flags.push(`专攻：${e.group}`)
    if (e.unusual) flags.push('非常规')
    if (e.modern) flags.push('现代Ω')
    lines.push(`- ${e.name}：${e.base}` + (flags.length ? `（${flags.join('；')}）` : ''))
  }
  lines.push('专攻组：艺术与手艺、科学、格斗、射击——加点须选具体专攻，不能直接加在类属技能上。')
  return lines.join('\n')
}

export function formatSkillDetail(e, sheet) {
  const lines = [`【技能】${e.name}`, `基础值：${skillBaseText(e, sheet)}`]
  if (e.group) lines.push(`所属专攻组：${e.group}`)
  if (e.isGroup) lines.push('说明：该技能为技能专攻组，必须选择具体专攻。')
  if (e.listRef) lines.push(`技能总表备注：${e.listRef}`)
  if (e.unusual) lines.push('非常规技能：只在特定时代/剧本中使用，需 KP 允许。')
  if (e.modern) lines.push('现代技能（Ω）：只能用于现代游戏。')
  return lines.join('\n')
}

/* ---------------- 职业 ---------------- */

export function searchOccupations({ query = '', era = '', limit = 100, offset = 0 } = {}) {
  const t = load()
  let base = t.occupationEntries
  if (era === '1920s') base = base.filter((e) => e.tag !== '现代')
  const tokens = String(query ?? '').trim().split(/[\s，,、;；]+/).map(norm).filter(Boolean)
  if (tokens.length) base = base.filter((e) => tokens.every((tk) => e._normName.includes(tk) || e._normSkills.includes(tk) || e._normPoint.includes(tk)))
  const lim = Math.max(1, Math.min(200, Number(limit) || 100))
  const off = Math.max(0, Number(offset) || 0)
  return { total: base.length, offset: off, items: base.slice(off, off + lim) }
}

export function getOccupation(name) {
  const t = load()
  const q = norm(name)
  if (!q) return { error: '请提供 name 职业名。' }
  const exact = t.occupationEntries.find((e) => e._normName === q)
  if (exact) return { entry: exact }
  const cands = t.occupationEntries.filter((e) => e._normName.includes(q) || q.includes(e._normName))
  if (cands.length === 1) return { entry: cands[0] }
  if (!cands.length) return { error: `未找到职业「${name}」。` }
  return { candidates: cands }
}

export function formatOccupationList(res) {
  const lines = []
  if (!res.total) return '没有匹配的职业。'
  lines.push(`共 ${res.total} 个职业：`)
  for (const e of res.items) {
    lines.push(`- ${e.name}${e.tag ? `【${e.tag}】` : ''}：信用评级 ${e.creditRating.text}，本职技能点 ${e.skillPoints}`)
  }
  return lines.join('\n')
}

export function formatOccupationDetail(e) {
  const lines = [
    `【职业】${e.name}${e.tag ? `【${e.tag}】` : ''}`,
    `信用评级：${e.creditRating.text}`,
    `本职技能点：${e.skillPoints}`,
    `本职技能：${e.skills}`,
  ]
  if (e.tag === '原作向') lines.push('标签：【原作向】职业亦可在现代游戏中使用。')
  else if (e.tag === '现代') lines.push('标签：【现代】职业只能用于现代游戏。')
  lines.push('提示：信用评级初始值可自由分配在范围内（1:1 点数）；本职技能点公式中的 x 为乘号。')
  return lines.join('\n')
}

/* ---------------- 武器 ---------------- */

export function weaponSections() {
  const t = load()
  return t.weaponSections.map((s) => ({ key: s.key, title: s.title, count: s.weapons?.length ?? 0, columns: s.columns ?? [] }))
}

function matchSection(sec, section) {
  const q = norm(section)
  if (!q) return true
  return norm(sec.key) === q || norm(sec.title).includes(q) || q.includes(norm(sec.title)) || norm(sec.title).includes(q)
}

export function searchWeapons({ query = '', section = '', era = 'any', limit = 40, offset = 0 } = {}) {
  const t = load()
  const tokens = String(query ?? '').trim().split(/[\s，,、;；]+/).map(norm).filter(Boolean)
  let rows = []
  for (const sec of t.weaponSections) {
    if (!matchSection(sec, section)) continue
    for (const w of sec.weapons ?? []) {
      if (era === '1920s' && !String(w.era).includes('1920s')) continue
      if (era === 'modern' && !String(w.era).includes('现代')) continue
      if (tokens.length && !tokens.every((tk) => w._normAll.includes(tk))) continue
      rows.push({ ...w, sectionKey: sec.key, sectionTitle: sec.title, columns: sec.columns })
    }
  }
  const lim = Math.max(1, Math.min(200, Number(limit) || 40))
  const off = Math.max(0, Number(offset) || 0)
  return { total: rows.length, offset: off, items: rows.slice(off, off + lim) }
}

export function getWeapon({ name = '', section = '' } = {}) {
  const t = load()
  const q = norm(name)
  if (!q) return { error: '请提供 name 武器名。' }
  const matches = []
  for (const sec of t.weaponSections) {
    if (!matchSection(sec, section)) continue
    for (const w of sec.weapons ?? []) {
      if (w._normName === q) matches.push({ ...w, sectionKey: sec.key, sectionTitle: sec.title, note: sec.note })
    }
  }
  if (matches.length === 1) return { entry: matches[0] }
  if (!matches.length) {
    const partial = []
    for (const sec of t.weaponSections) {
      if (!matchSection(sec, section)) continue
      for (const w of sec.weapons ?? []) if (w._normName.includes(q) || q.includes(w._normName)) partial.push({ ...w, sectionKey: sec.key, sectionTitle: sec.title, note: sec.note })
    }
    if (partial.length === 1) return { entry: partial[0] }
    if (!partial.length) return { error: `未找到武器「${name}」。` }
    return { candidates: partial }
  }
  return { candidates: matches }
}

function weaponFields(w) {
  const parts = []
  if (w.skill) parts.push(`技能：${w.skill}`)
  if (w.damage) parts.push(`伤害：${w.damage}`)
  if (w.penetration) parts.push(`贯穿：${w.penetration}`)
  if (w.range) parts.push(`基础射程：${w.range}`)
  if (w.attacks) parts.push(`每轮：${w.attacks}`)
  if (w.ammo) parts.push(`装弹量：${w.ammo}`)
  if (w.price) parts.push(`价格：${w.price}`)
  if (w.malfunction) parts.push(`故障值：${w.malfunction}`)
  if (w.era) parts.push(`时代：${w.era}`)
  return parts.join('｜')
}

export function formatWeaponList(res) {
  if (!res.total) return '没有匹配的武器。'
  const lines = [`共 ${res.total} 件（显示 ${res.items.length} 件）：`]
  for (const w of res.items) lines.push(`- [${w.sectionTitle}] ${w.name}｜${weaponFields(w)}`)
  return lines.join('\n')
}

export function formatWeaponDetail(w) {
  const lines = [`【武器】${w.name}`, `分类：${w.sectionTitle}`]
  for (const f of weaponFields(w).split('｜')) lines.push(f)
  if (w.note) lines.push(`备注：${w.note}`)
  return lines.join('\n')
}

/* ---------------- 装备与物价 ---------------- */

export function equipmentStats() {
  const t = load()
  const map = {}
  for (const e of t.equipmentEntries) {
    const k = e.era + '|' + e.category
    map[k] = (map[k] ?? 0) + 1
  }
  const out = []
  for (const era of Object.keys(t.equipmentEras)) {
    const cats = t.equipmentEras[era].categories ?? []
    out.push({ era, label: t.equipmentEras[era].label ?? era, categories: cats.map((c) => ({ name: c, count: map[era + '|' + c] ?? 0 })) })
  }
  return out
}

export function searchEquipment({ query = '', era = '', category = '', subcategory = '', limit = 40, offset = 0 } = {}) {
  const t = load()
  let base = t.equipmentEntries
  if (era) base = base.filter((e) => e.era === era)
  if (category) {
    const c = norm(category)
    base = base.filter((e) => norm(e.category) === c || norm(e.category).includes(c) || c.includes(norm(e.category ?? '')))
  }
  if (subcategory) {
    const s = norm(subcategory)
    base = base.filter((e) => e.subcategory && (norm(e.subcategory) === s || norm(e.subcategory).includes(s)))
  }
  const tokens = String(query ?? '').trim().split(/[\s，,、;；]+/).map(norm).filter(Boolean)
  if (tokens.length) base = base.filter((e) => tokens.every((tk) => e._normAll.includes(tk)))
  const lim = Math.max(1, Math.min(200, Number(limit) || 40))
  const off = Math.max(0, Number(offset) || 0)
  return { total: base.length, offset: off, items: base.slice(off, off + lim) }
}

export function getEquipment({ name = '', era = '' } = {}) {
  const t = load()
  const q = norm(name)
  if (!q) return { error: '请提供 name 物品名。' }
  let base = t.equipmentEntries
  if (era) base = base.filter((e) => e.era === era)
  const exact = base.filter((e) => e._normName === q)
  if (exact.length === 1) return { entry: exact[0] }
  if (exact.length > 1) return { candidates: exact }
  const partial = base.filter((e) => e._normName.includes(q) || q.includes(e._normName))
  if (partial.length === 1) return { entry: partial[0] }
  if (!partial.length) return { error: `未找到物品「${name}」。` }
  return { candidates: partial }
}

export function formatEquipmentList(res) {
  if (!res.total) return '没有匹配的物品。'
  const lines = [`共 ${res.total} 件（显示 ${res.items.length} 件）：`]
  for (const e of res.items) {
    const tag = [e.era === '1920s' ? '1920s' : '现代', e.category, e.subcategory].filter(Boolean).join('｜')
    lines.push(`- [${tag}] ${e.name} — ${e.price}`)
  }
  return lines.join('\n')
}

export function formatEquipmentDetail(e) {
  const lines = [`【物品】${e.name}`, `时代：${e.era === '1920s' ? '1920 年代' : '现代'}`, `分类：${e.category}${e.subcategory ? ' / ' + e.subcategory : ''}`, `价格：${e.price}`, `原文：${e.text}`]
  return lines.join('\n')
}

export function blackMarket() {
  const t = load()
  return t.blackMarket ?? { entries: [] }
}
