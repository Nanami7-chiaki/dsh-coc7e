// magic.js — CoC 7e 第九章「魔法」：神话典籍泛读/精读/查阅、法术学习与施放、孤注一掷反噬、
// 成为相信者、魔法值自然回复、POW 成长检定、9.4 克苏鲁神话技能的自发用法。
// 知识数据来自 data/lore/{books,spells}.json（规则书第 11–12 章抽取），状态保存在角色卡 `magic` 字段中。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import * as M from './madness.js'
import { LORE_DIR } from './lore.js'

export const READ_MODES = { skim: '泛读', full: '精读', research: '查阅' }
export const LEARN_SOURCE_LABELS = { book: '魔法书', teacher: '一对一教学', entity: '神话存在' }
/** 同一本神话典籍最多精读的次数（规则书上限）。 */
export const MAX_FULL_READS = 12
/** 单次精读周数的保护上限：高于 12 次硬上限下全库最大可达的 68 × 2^11 = 139264 周，只防异常状态/未来数据使周数失控。 */
export const MAX_FULL_READ_WEEKS = 200000
/** 法术分类/总述条目（不是具体法术，不能学习或施放）。 */
const CATEGORY_SPELL_NAMES = new Set(['请神术与送神术', '通神术', '联络术', '召唤法术', '独立束缚术', '附魔法术', '时空门法术'])

/* ---------------- 数据与名称解析 ---------------- */
let loreCache = null

function loadLoreData() {
  if (loreCache) return loreCache
  const loadCat = (file) => {
    try { return JSON.parse(fs.readFileSync(path.join(LORE_DIR, file), 'utf8')).entries ?? [] } catch { return [] }
  }
  const spells = loadCat('spells.json')
  const books = loadCat('books.json')
  loreCache = {
    spells, books,
    spellById: new Map(spells.map((e) => [e.id, e])),
    spellByName: new Map(spells.map((e) => [e.name, e])),
    bookById: new Map(books.map((e) => [e.id, e])),
  }
  return loreCache
}

/** 名称归一化：去书名号/引号/空白/连字符/间隔号/括号，统一小写。 */
function normKey(s) {
  return String(s ?? '').toLowerCase().replace(/[《》「」『』〈〉\[\]（）()"'\s·・\-—–_]/g, '')
}

export function resolveSpell(ref) {
  const raw = String(ref ?? '').trim()
  if (!raw) throw new Error('请指定法术（spell：法术编号如 spell-023，或法术名称）。')
  const { spells, spellById } = loadLoreData()
  if (spellById.has(raw)) return spellById.get(raw)
  const q = normKey(raw)
  if (!q) throw new Error('请指定法术名称或编号。')
  const exact = spells.filter((e) => normKey(e.name) === q || e.id === raw)
  if (exact.length) return exact[0]
  const hits = spells.filter((e) => normKey(e.name).includes(q) || q.includes(normKey(e.name)))
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) {
    const list = hits.slice(0, 8).map((e) => `${e.id} ${e.name}`).join('；')
    throw new Error(`「${raw}」匹配到多个法术：${list}。请提供法术编号或更完整的名称。`)
  }
  throw new Error(`找不到法术「${raw}」。可先用 coc_lore { action:"search", category:"spells", query:"关键词" } 查找。`)
}

export function resolveBook(ref) {
  const raw = String(ref ?? '').trim()
  if (!raw) throw new Error('请指定典籍（book：编号如 book-003，或书名；同名多版本时用编号或完整提示词）。')
  const { books, bookById } = loadLoreData()
  if (bookById.has(raw)) return bookById.get(raw)
  const q = normKey(raw)
  if (!q) throw new Error('请指定典籍名称或编号。')
  const exact = books.filter((e) => normKey(e.name) === q)
  if (exact.length === 1) return exact[0]
  if (exact.length > 1) {
    const list = exact.map((e) => `${e.id} ${e.name}（${e.meta || '无版本信息'}）`).join('；')
    throw new Error(`「${raw}」有多个版本：${list}。请用编号或写明版本（如「${exact[0].id}」）。`)
  }
  const contains = books.filter((e) => normKey(e.name).includes(q) || (q.length >= 3 && normKey(e.name + ' ' + (e.meta ?? '')).includes(q)))
  if (contains.length === 1) return contains[0]
  if (contains.length > 1) {
    const list = contains.slice(0, 8).map((e) => `${e.id} ${e.name}（${e.meta || '无版本信息'}）`).join('；')
    throw new Error(`「${raw}」匹配到多本典籍：${list}。请提供编号。`)
  }
  throw new Error(`找不到典籍「${raw}」。可先用 coc_lore { action:"search", category:"books", query:"关键词" } 查找。`)
}

/** 典籍的语言标签（元信息的第一段，如 "英文"、"拉丁文"、"多种语言"）。 */
export function bookLangLabel(entry) {
  const meta = String(entry?.meta ?? '').trim()
  if (!meta) return ''
  return meta.split(/[，,]/)[0].trim()
}

export function bookGains(entry) {
  const f = entry?.fields ?? {}
  const mythos = entry?.group !== '神秘学书籍'
  const sanExpr = String(f['理智损失'] ?? '').trim()
  if (mythos) {
    const cm = String(f['克苏鲁神话'] ?? '').match(/(\d+)\s*%?\s*\/\s*\+?\s*(\d+)/)
    const level = Number(String(f['神话等级'] ?? '').match(/\d+/)?.[0])
    const weeks = Number(String(f['学时'] ?? '').match(/\d+/)?.[0])
    return {
      mythos: true,
      cmi: cm ? Number(cm[1]) : 0,
      cmf: cm ? Number(cm[2]) : 0,
      level: Number.isFinite(level) ? level : 0,
      weeks: Number.isFinite(weeks) ? weeks : null,
      sanExpr,
      occultGain: 0,
      spells: String(f['建议法术'] ?? '').trim(),
    }
  }
  const occ = String(f['神秘学'] ?? '').match(/(\d+)/)
  return {
    mythos: false, cmi: 0, cmf: 0, level: 0, weeks: null,
    sanExpr, occultGain: occ ? Number(occ[1]) : 0,
    spells: String(f['建议法术'] ?? '').trim(),
  }
}

export function bookReadable(entry) {
  const g = bookGains(entry)
  if (g.mythos) return Boolean(entry?.fields?.['克苏鲁神话'] || entry?.fields?.['学时'] || entry?.fields?.['神话等级'])
  return Boolean(entry?.fields?.['神秘学'])
}

/* ---------------- 角色卡上的魔法状态 ---------------- */
export function ensureMagic(sheet) {
  if (!sheet) return null
  const m = sheet.magic && typeof sheet.magic === 'object' ? sheet.magic : {}
  const state = {
    believer: m.believer === false ? false : true,
    spells: m.spells && typeof m.spells === 'object' ? m.spells : {},
    books: m.books && typeof m.books === 'object' ? m.books : {},
    powChances: Number(m.powChances) || 0,
    history: Array.isArray(m.history) ? m.history : [],
  }
  sheet.magic = state
  return state
}

function isBeliever(sheet) {
  return !(sheet?.magic?.believer === false)
}

function logMagic(st, kind, text, at = new Date()) {
  st.history.push({ at: (at instanceof Date ? at : new Date()).toISOString(), kind, text })
  if (st.history.length > 100) st.history.splice(0, st.history.length - 100)
}

function nowIso(now) {
  return (now instanceof Date ? now : new Date()).toISOString()
}

export function maxMp(sheet) {
  return Math.floor((Number(sheet?.attributes?.POW) || 0) / 5)
}

export function getMp(sheet) {
  const v = C.derivedNum(sheet?.derived, 'mp')
  return Number.isFinite(v) ? v : maxMp(sheet)
}

export function setMp(sheet, value) {
  const max = maxMp(sheet)
  const cur = Math.max(0, Math.min(max, Math.round(Number(value) || 0)))
  sheet.derived = sheet.derived ?? {}
  const old = sheet.derived.mp
  sheet.derived.mp = old && typeof old === 'object' ? { ...old, current: cur, max } : { current: cur, max }
  return cur
}

/** 设置 POW 并同步魔法值上限（POW 变化时当前魔法值超过新上限会被夹住）。 */
export function setPow(sheet, value) {
  sheet.attributes = sheet.attributes ?? {}
  sheet.attributes.POW = Math.max(0, Math.round(Number(value) || 0))
  const max = maxMp(sheet)
  const cur = C.derivedNum(sheet.derived, 'mp')
  const next = Number.isFinite(cur) ? Math.min(cur, max) : max
  sheet.derived = sheet.derived ?? {}
  const old = sheet.derived.mp
  sheet.derived.mp = old && typeof old === 'object' ? { ...old, current: next, max } : { current: next, max }
  return sheet.attributes.POW
}

function spellState(st, entry) {
  if (!st.spells[entry.id]) st.spells[entry.id] = { name: entry.name, learned: false, mastered: false, castCount: 0, failedAttempts: 0, pushes: 0, source: 'book', fromBook: '' }
  const s = st.spells[entry.id]
  s.learned = !!s.learned
  s.mastered = !!s.mastered
  s.castCount = Number(s.castCount) || 0
  s.failedAttempts = Number(s.failedAttempts) || 0
  s.pushes = Number(s.pushes) || 0
  return s
}

function bookState(st, entry) {
  if (!st.books[entry.id]) st.books[entry.id] = { skimmed: false, fullReads: 0, researchCount: 0 }
  const b = st.books[entry.id]
  b.skimmed = !!b.skimmed
  b.fullReads = Number(b.fullReads) || 0
  b.researchCount = Number(b.researchCount) || 0
  return b
}

/* ---------------- 消耗文本解析 ---------------- */
function normKindText(s) {
  return String(s ?? '').replace(/\u3000/g, ' ').trim()
}

function kindsOf(text) {
  const s = String(text ?? '')
  const out = new Set()
  if (/魔法值/.test(s)) out.add('mp')
  if (/理智值|SAN值|理智|SAN\b/i.test(s)) out.add('san')
  if (/POW|意志值/i.test(s)) out.add('pow')
  if (/耐久值/.test(s)) out.add('hp')
  return out
}

/** 把全角/半角括号中的注释替换成占位符，返回纯净文本与注释池。 */
function protectNotes(raw) {
  const notes = []
  let s = normKindText(raw)
  const take = (inner) => { notes.push(String(inner).trim()); return `\u0001${notes.length - 1}\u0001` }
  for (let i = 0; i < 2; i++) {
    s = s.replace(/（([^（）]*)）/g, (_, inner) => take(inner))
    s = s.replace(/\(([^()]*)\)/g, (_, inner) => take(inner))
  }
  return { s, notes }
}

function parsePer(clause) {
  let m
  if ((m = clause.match(/^每\s*(?:名)?\s*施法者\s*[：:]?\s*/))) return { per: 'person', perCount: 1, label: '每名施法者', recurring: false, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*人\s*[：:]?\s*/))) return { per: 'person', perCount: 1, label: '每人', recurring: false, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*(\d*)\s*剂\s*/))) return { per: 'dose', perCount: Math.max(1, Number(m[1]) || 1), label: '每剂', recurring: false, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*块\s*石头\s*/))) return { per: 'stone', perCount: 1, label: '每块石头', recurring: false, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*轮\s*/))) return { per: 'round', perCount: 1, label: '每轮', recurring: true, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*(\d+)\s*小时\s*/))) return { per: 'hours', perCount: Math.max(1, Number(m[1]) || 1), label: `每 ${m[1]} 小时`, recurring: false, rest: clause.slice(m[0].length) }
  if ((m = clause.match(/^每\s*(\d+)\s*SIZ\s*(死肉|活肉)\s*/i))) return { per: 'siz', perCount: Math.max(1, Number(m[1]) || 1), label: `每 ${m[1]} SIZ ${m[2]}`, recurring: false, rest: clause.slice(m[0].length) }
  return null
}

/**
 * 解析规则书的「消耗」文本为结构化组件。
 * 组件：{ kind:'mp'|'san'|'pow'|'hp', variable, flex, expr, min, per, perCount, perLabel, recurring }
 */
export function parseCostText(raw) {
  const source = normKindText(raw)
  const components = []
  const notes = []
  if (!source) return { components, notes, raw: source }
  if (/^视各法术而定/.test(source)) {
    components.push({ kind: 'mp', variable: true, flex: false, expr: null, min: null, per: 'spell', perCount: 1, perLabel: '视各法术而定', recurring: false })
    return { components, notes, raw: source }
  }
  const { s, notes: notePool } = protectNotes(source)
  const rawClauses = s.replace(/[，,]/g, '；').replace(/[、]/g, '；').split(/[；;]/).map((x) => x.trim()).filter(Boolean)
  let personPer = null
  for (const rawClause of rawClauses) {
    const startsWithNote = /^\u0001\d+\u0001/.test(rawClause)
    const clause = rawClause.replace(/\u0001(\d+)\u0001/g, (_, idx) => {
      const n = notePool[Number(idx)]
      if (n) notes.push(n)
      return ''
    }).trim()
    if (!clause) continue
    // 在同一句里用「和」连接的两个消耗项（如 "可变的魔法值和理智值"）拆开
    const conjRe = /^(.*?)和(\s*(?:\d+\s*点?|可变的|可变)?\s*(?:理智值|SAN值|理智|POW|意志值|魔法值)[^和]*)$/
    const cm = clause.match(conjRe)
    const parts = cm ? [cm[1].trim(), cm[2].trim()] : [clause]
    const firstVariable = /可变|额外|视各法术/.test(parts[0])
    for (let pi = 0; pi < parts.length; pi++) {
      let part = parts[pi]
      if (pi > 0 && firstVariable && !/\d/.test(part) && !/可变/.test(part)) {
        part = part.replace(/(理智值|SAN值|理智|POW|意志值|魔法值)/, '可变的$1')
      }
      const kinds = kindsOf(part)
      if (!kinds.size) {
        if (part.length >= 2) notes.push(part)
        continue
      }
      let per = parsePer(part)
      if (per) {
        if (per.per === 'person') personPer = per
      } else if (personPer && !startsWithNote && !/仅/.test(part)) {
        per = { ...personPer, rest: part }
      }
      const rest = per ? per.rest : part
      const variable = /可变|视各法术|额外/.test(rest) && !/^每/.test(rest)
      const flex = /以上/.test(rest) || /\d+\s*\+\s*(?:点|以上|魔法值|理智值|POW|意志值|SAN值)/i.test(rest)
      const q = rest
        .replace(/理智值|SAN值|理智|POW|意志值|魔法值|耐久值/gi, ' ')
        .replace(/以上|点|消耗|加上|额外的|额外|的|和|、|每/g, ' ')
        .replace(/\s+/g, '')
      let expr = null
      let min = null
      if (!variable) {
        const em = q.match(/(\d*[dD]\d+(?:\+\d+)?|\d+\+\d*[dD]\d+|\d+)/)
        if (em) expr = em[1].toLowerCase()
      }
      if (flex) {
        let n = null
        const fm = rest.match(/(\d+)\s*(?:\+|点?\s*以上)/)
        if (fm) n = Number(fm[1])
        else if (expr && /^\d+$/.test(expr)) n = Number(expr)
        min = n ?? 1
      }
      for (const kind of ['mp', 'san', 'pow', 'hp']) {
        if (!kinds.has(kind)) continue
        components.push({
          kind, variable, flex,
          expr: variable ? null : expr,
          min,
          per: per?.per ?? null,
          perCount: per?.perCount ?? 1,
          perLabel: per?.label ?? '',
          recurring: per?.recurring === true,
        })
      }
      if (/参考|等于|两倍|偿还/.test(clause) && pi === 0) notes.push(clause)
    }
  }
  return { components, notes, raw: source }
}

/** 规则书中以 "A/B" 书写、但语义为自动损失的条目（如光明篇 1/1D3+1）由调用方决定处理方式。 */
export function autoLossTotal(expr) {
  const s = String(expr ?? '').trim()
  if (!s || /^(无|无损失|0|—|-|none)$/i.test(s)) return 0
  if (/^\d+$/.test(s)) return Number(s)
  return C.rollExpr(s.toLowerCase().replace(/点/g, '')).total
}

const COST_VARIANT_KEY_RE = /^消耗\s*[（(]([^（）()]+)[）)]$/

/** 一条法术自身的消耗写法：无条件的「消耗」优先，其余为「消耗（条件）」变体（fields 键及原文中「消耗（…）：…」行）。 */
function costVariants(entry) {
  const f = entry?.fields && typeof entry.fields === 'object' ? entry.fields : {}
  const out = []
  const add = (key, condition, raw) => {
    const text = String(raw ?? '').replace(/\r/g, '').trim()
    if (!text || out.some((v) => v.condition === condition)) return
    out.push({ key, condition, raw: text })
  }
  add('消耗', '', f['消耗'])
  for (const key of Object.keys(f)) {
    const m = String(key).match(COST_VARIANT_KEY_RE)
    if (m) add(key, m[1].trim(), f[key])
  }
  // 数据抽取可能只把第一个条件写进 fields，其余变体只留在原文的「消耗（…）：…」行里（如 spell-077 的活的血肉）。
  const text = String(entry?.text ?? '').replace(/\r/g, '')
  const re = /^消耗\s*[（(]([^（）()\n]+)[）)]\s*[：:]\s*(.+)$/gm
  let m
  while ((m = re.exec(text))) add(`消耗（${m[1].trim()}）`, m[1].trim(), m[2])
  return out
}

/** 找出一个法术条目的消耗来源（自身字段/条件变体，或按规则从分类法术、父法术继承）。 */
export function costSource(entry, opts = {}) {
  const name = String(entry?.name ?? '').trim()
  const variants = costVariants(entry)
  if (variants.length) {
    const wanted = String((typeof opts === 'string' ? opts : (opts?.variant ?? opts?.condition ?? opts?.costVariant)) ?? '').trim()
    let chosen = variants[0]
    if (wanted) {
      // 允许直接传字段键「消耗（活的血肉）」或其中的条件词「活的血肉」。
      const variantKey = wanted.match(COST_VARIANT_KEY_RE)
      const w = spellNameKey(variantKey ? variantKey[1] : wanted)
      const hit = variants.find((v) => {
        if (!v.condition) return false
        const c = spellNameKey(v.condition)
        return c === w || c.includes(w) || w.includes(c)
      })
      if (!hit) {
        const list = variants.map((v) => v.condition ? `「${v.condition}」` : '「（无条件）」').join('、')
        throw new Error(`「${name}」没有「${wanted}」这一消耗变体。可用变体：${list}。`)
      }
      chosen = hit
    }
    return { raw: chosen.raw, inheritedFrom: '', condition: chosen.condition, variants: variants.map((v) => ({ condition: v.condition, raw: v.raw })) }
  }
  if (entry?.isGroup || CATEGORY_SPELL_NAMES.has(name)) return { raw: '', inheritedFrom: '', condition: '', variants: [] }
  const { spellByName } = loadLoreData()
  const parentCost = (parentName) => {
    const p = spellByName.get(parentName)
    const v = p ? costVariants(p)[0] : null
    return v ? { raw: v.raw, inheritedFrom: parentName, condition: v.condition, variants: [] } : { raw: '', inheritedFrom: '', condition: '', variants: [] }
  }
  if (/请神术$/.test(name) && name !== '请神术') return parentCost('请神术')
  if (/送神术$/.test(name) && name !== '送神术') return parentCost('送神术')
  if (/通神术$/.test(name) && name !== '通神术') return parentCost('通神术')
  if (/联络术$/.test(name) && name !== '联络术') return parentCost('联络术')
  if (/召唤术$/.test(name) && name !== '召唤法术') {
    if (/外神仆役/.test(name)) return { raw: '可变的魔法值；3D4点理智值', inheritedFrom: '召唤法术（外神仆役召唤术特例）', condition: '', variants: [] }
    return parentCost('召唤法术')
  }
  if (/束缚术$/.test(name) && name !== '独立束缚术' && name !== '束缚术') {
    return { raw: '可变的魔法值；1点理智值', inheritedFrom: '独立束缚术', condition: '', variants: [] }
  }
  return { raw: '', inheritedFrom: '', condition: '', variants: [] }
}

function numOrNull(v) {
  if (v == null || v === '') return null
  const n = Number(v)
  return Number.isFinite(n) ? n : null
}

/** 解析并掷骰本次施放的消耗。args 可含 units（份数/参与者数）与 mpCost/sanCost/powCost（KP 指定可变消耗）。 */
export function resolveCastCost(entry, args = {}) {
  const src = costSource(entry, { variant: args.costVariant ?? args.variant ?? args.condition ?? args.costCondition })
  const raw = src.raw
  if (!raw) throw new Error(`「${entry.name}」没有可用的施法消耗数据。`)
  const parsed = parseCostText(raw)
  const units = (() => { const n = numOrNull(args.units); return n != null && n >= 1 ? Math.max(1, Math.floor(n)) : null })()
  const overrides = { mp: numOrNull(args.mpCost), san: numOrNull(args.sanCost), pow: numOrNull(args.powCost) }
  const notePerUnit = units != null && parsed.notes.some((n) => /^每[个名种份]/.test(n))
  const names = { mp: '魔法值', san: '理智值', pow: 'POW' }
  const detail = []
  const parts = {}
  const totals = { mp: 0, san: 0, pow: 0 }
  for (const kind of ['mp', 'san', 'pow']) {
    const comps = parsed.components.filter((c) => c.kind === kind)
    const ov = overrides[kind]
    if (ov != null && ov >= 0) {
      totals[kind] = Math.round(ov)
      parts[kind] = { override: true, amount: totals[kind], times: 1, multi: 1, flex: false, dice: false, expr: null }
      detail.push(`${names[kind]}：${totals[kind]} 点（由 KP 指定）`)
      continue
    }
    if (!comps.length) continue
    let amount = 0
    const metas = []
    for (const comp of comps) {
      if (comp.variable) {
        throw new Error(`「${entry.name}」的${names[kind]}消耗是可变的或视情况而定（原文：「${raw}」），需要 KP 决定具体数值：请传 ${kind === 'mp' ? 'mpCost' : kind === 'san' ? 'sanCost' : 'powCost'}。`)
      }
      const times = notePerUnit && !comp.per
        ? units
        : (comp.per && comp.per !== 'spell' ? Math.max(1, Math.ceil((units ?? comp.perCount) / comp.perCount)) : 1)
      let base = 0
      let dice = false
      if (comp.flex) base = comp.min ?? 1
      else if (comp.expr && /d/i.test(comp.expr)) { dice = true; base = C.rollExpr(comp.expr).total }
      else base = Number(comp.expr) || 0
      const sub = base * times
      amount += sub
      metas.push({ expr: comp.expr, flex: comp.flex, dice, per: comp.per, perCount: comp.perCount, perLabel: comp.perLabel, recurring: comp.recurring, times, base, sub })
      const perTxt = notePerUnit && !comp.per
        ? `（${parsed.notes.filter((n) => /^每[个名种份]/.test(n))[0]} ×${units}）`
        : (comp.perLabel
          ? `（${comp.perLabel}${comp.perCount > 1 ? ` ×${comp.perCount}` : ''}${times > 1 ? `，共 ${units ?? comp.perCount} 份 → ${times} 次` : ''}）`
          : (times > 1 ? `（×${times}）` : ''))
      const why = comp.flex ? `最低值 ${base}` : (dice ? `掷骰 ${comp.expr} = ${base}` : '')
      detail.push(`${names[kind]}：${sub} 点${perTxt}${comp.recurring ? '（每轮）' : ''}${why ? `［${why}］` : ''}`)
    }
    totals[kind] = amount
    const m0 = metas[0]
    parts[kind] = {
      override: false, amount, times: m0.times, per: m0.per, perCount: m0.perCount, perLabel: m0.perLabel,
      flex: metas.some((m) => m.flex), expr: m0.expr, dice: metas.some((m) => m.dice), multi: metas.length,
      recurring: metas.some((m) => m.recurring),
    }
  }
  const hpComps = parsed.components.filter((c) => c.kind === 'hp')
  for (const h of hpComps) detail.push(`附带耐久值消耗：每轮 ${h.expr ?? '?'} 点（见法术说明，由 KP 结算）`)
  const summary = ['mp', 'san', 'pow'].filter((k) => parts[k]).map((k) => `${names[k]} ${totals[k]}`).join('，') || '无消耗'
  return { raw, inheritedFrom: src.inheritedFrom ?? '', condition: src.condition ?? '', units: units ?? 1, ...totals, parts, detail, notes: parsed.notes, summary }
}

/** 孤注一掷失败的额外消耗：本次消耗的 1D6 倍（多组件固定值直接乘；骰子消耗按颗数×倍率重掷）。 */
function extraCostFrom(entry, cost, mult) {
  const out = { mp: 0, san: 0, pow: 0, sanExpr: '' }
  for (const kind of ['mp', 'san', 'pow']) {
    const p = cost.parts[kind]
    if (!p) continue
    if (p.override || p.flex || p.multi > 1 || !p.expr || !/d/i.test(p.expr)) {
      out[kind] = p.amount * mult
      continue
    }
    let m = p.expr.match(/^(\d*)d(\d+)(?:\+(\d+))?$/i)
    if (m) {
      const n = (Number(m[1]) || 1) * mult * p.times
      const mod = (Number(m[3]) || 0) * mult * p.times
      const expr = `${n}d${m[2]}${mod ? `+${mod}` : ''}`
      if (kind === 'san') out.sanExpr = `${expr}（原 ${p.expr}×${mult}）`
      out[kind] = C.rollExpr(expr).total
      continue
    }
    m = p.expr.match(/^(\d+)\+(\d*)d(\d+)$/i)
    if (m) {
      const flat = Number(m[1]) * mult * p.times
      const n = (Number(m[2]) || 1) * mult * p.times
      const expr = `${flat}+${n}d${m[3]}`
      if (kind === 'san') out.sanExpr = `${expr}（原 ${p.expr}×${mult}）`
      out[kind] = C.rollExpr(expr).total
      continue
    }
    out[kind] = p.amount * mult
  }
  return out
}

/** 支付施法消耗：魔法值不足 1:1 从耐久值扣除；POW 直接扣；理智值自动损失并推进疯狂状态机。 */
function payCost(sheet, label, payment, opts = {}) {
  const lines = opts.lines ?? []
  const data = opts.data ?? {}
  const paid = { mp: Math.max(0, Math.round(Number(payment.mp) || 0)), san: Math.max(0, Math.round(Number(payment.san) || 0)), pow: Math.max(0, Math.round(Number(payment.pow) || 0)) }
  if (payment.sanExpr) data.sanExpr = payment.sanExpr
  const paidOut = { ...paid }
  paidOut.sanPlanned = paid.san
  if (paid.mp > 0) {
    const before = getMp(sheet)
    let left = paid.mp
    const fromMp = Math.min(before, left)
    setMp(sheet, before - fromMp)
    left -= fromMp
    let line = `魔法值：消耗 ${paid.mp} 点（${before} → ${Math.max(0, before - fromMp)}`
    if (left > 0) {
      const hpCur = C.derivedNum(sheet.derived, 'hp')
      const hpBefore = Number.isFinite(hpCur) ? hpCur : 0
      const hpAfter = Math.max(0, hpBefore - left)
      C.setDerived(sheet, 'hp', hpAfter)
      line += `；魔法值不足，溢出 ${left} 点按 1:1 从耐久值扣除（${hpBefore} → ${hpAfter}）`
      if (hpAfter <= 0) line += '，⚠ 耐久值归零！'
      paidOut.hpOverflow = left
    }
    line += '）'
    lines.push(line)
  }
  if (paid.pow > 0) {
    const before = Number(sheet.attributes?.POW) || 0
    setPow(sheet, Math.max(0, before - paid.pow))
    lines.push(`POW：消耗 ${paid.pow} 点（${before} → ${sheet.attributes.POW}）；最大魔法值变为 ${maxMp(sheet)} 点`)
  }
  if (paid.san > 0) {
    const r = M.runSanLoss({ sheet, amount: paid.san, label, now: opts.now, boutKind: opts.boutKind, force: opts.forceSan === true })
    lines.push(r.text + (payment.sanExpr ? `［${payment.sanExpr}］` : ''))
    data.sanResult = r.data
    if (r.data?.skipped) {
      paidOut.san = 0
      paidOut.sanSkipped = r.data.reason ?? 'skipped'
      lines.push('（理智损失因处于疯狂发作期而被跳过：本次实际未扣 SAN。）')
    } else {
      const actual = Number(r.data?.delta)
      paidOut.san = Number.isFinite(actual) ? actual : paid.san
    }
  }
  data.mp = getMp(sheet)
  data.san = C.derivedNum(sheet.derived, 'san')
  data.pow = Number(sheet.attributes?.POW) || 0
  data.paid = paidOut
  if (opts.tag) {
    const rec = { tag: opts.tag, label, ...paidOut }
    data.payments = [...(data.payments ?? []), rec]
    if (opts.tag === 'base') data.paidBase = paidOut
    else if (opts.tag === 'extra') data.paidExtra = paidOut
  }
  return paidOut
}

/* ---------------- 典籍：泛读 / 精读 / 查阅 ---------------- */

function langCandidates(entry) {
  const label = bookLangLabel(entry)
  if (!label) return null
  const table = [
    { test: /古汉语|文言/, names: ['母语（中文）', '中文', '古汉语'] },
    { test: /多种语言|多语|双语/, names: null },
    { test: /中古英文/, names: ['中古英文', '英语', '英文'] },
    { test: /英文/, names: ['英语', '英文'] },
    { test: /中文/, names: ['母语（中文）', '中文'] },
    { test: /拉丁文|拉丁语/, names: ['拉丁文', '拉丁语'] },
    { test: /法文|法语/, names: ['法语', '法文'] },
    { test: /德文|德语/, names: ['德语', '德文'] },
    { test: /意大利文|意大利语/, names: ['意大利语', '意大利文'] },
    { test: /希腊文|希腊语/, names: ['希腊文', '希腊语'] },
    { test: /阿拉伯文|阿拉伯语/, names: ['阿拉伯文', '阿拉伯语'] },
    { test: /西班牙文|西班牙语/, names: ['西班牙语', '西班牙文'] },
    { test: /希伯来文|希伯来语/, names: ['希伯来语', '希伯来文'] },
    { test: /阿拉米文|阿拉米语/, names: ['阿拉米语', '阿拉米文'] },
    { test: /梵文|梵语/, names: ['梵文', '梵语'] },
  ]
  const row = table.find((r) => r.test.test(label))
  return row ? { label, names: row.names } : { label, names: null }
}

function resolveLanguage(sheet, entry, explicit) {
  const skills = sheet?.skills ?? {}
  const keyOf = (names) => {
    if (!names) return null
    for (const n of names) if (typeof skills[n] === 'number') return n
    return Object.keys(skills).find((k) => names.some((n) => k.includes(n) || n.includes(k))) ?? null
  }
  if (explicit != null && String(explicit).trim()) {
    const want = String(explicit).trim()
    const key = typeof skills[want] === 'number' ? want : Object.keys(skills).find((k) => k.includes(want) || want.includes(k))
    if (!key) throw new Error(`角色卡上没有找到语言技能「${want}」（用于《${entry.name}》）。`)
    return { skillName: key, value: Number(skills[key]) || 0 }
  }
  const c = langCandidates(entry)
  if (!c) return { skillName: null, value: null, langLabel: '', missing: true, reason: '该书没有标注语言' }
  if (!c.names) return { skillName: null, value: null, langLabel: c.label, missing: true, reason: `该书使用「${c.label}」，没有对应的单一语言技能` }
  const key = keyOf(c.names)
  if (!key) return { skillName: null, value: null, langLabel: c.label, missing: true, reason: `角色卡上没有《${entry.name}》所用语言（${c.label}）的技能` }
  return { skillName: key, value: Number(skills[key]) || 0, langLabel: c.label }
}

function bookSanLoss(sheet, entry, g, lines, data, args = {}) {
  if (!isBeliever(sheet)) {
    lines.push('不信者：阅读神话典籍不损失理智值（但克苏鲁神话/神秘学仍照常增长）；成为相信者时会立刻扣除等同于当前克苏鲁神话的理智值。')
    data.san = { skipped: true, reason: 'non-believer' }
    return
  }
  const spec = String(g.sanExpr ?? '').trim()
  if (!spec || /^(无|无损失|0|—|-|none)$/i.test(spec)) {
    lines.push('理智损失：无。')
    data.san = { skipped: true, reason: 'none' }
    return
  }
  const label = `阅读《${entry.name}》`
  if (spec.includes('/')) {
    // 以 "成功/失败" 书写的典籍（如《光明篇》1/1D3+1）：进行一次 SAN 检定
    const r = M.runSanCheck({ sheet, loss: spec, label, now: args.now, boutKind: args.boutKind, force: args.forceSan === true })
    lines.push(r.text)
    data.san = r.data
    return
  }
  const total = autoLossTotal(spec)
  const r = M.runSanLoss({ sheet, amount: total, label: `阅读《${entry.name}》（${spec}）`, now: args.now, boutKind: args.boutKind, force: args.forceSan === true })
  lines.push(r.text)
  data.san = r.data
}

function checkReading(sheet, entry, lang, args, kind) {
  if (args.auto === true) return { roll: null, target: lang?.value ?? null, result: '自动成功（KP 判定）', ok: true, bonus: 0, penalty: 0, auto: true }
  if (!lang || lang.missing) {
    const langLine = lang?.langLabel || bookLangLabel(entry) || '未注明'
    throw new Error(`无法自动确定《${entry.name}》的语言技能（语言：${langLine}）。请传 languageSkill:"角色卡上的语言技能名" 指定用于${kind}检定的技能，或传 auto:true 由 KP 判定成功。`)
  }
  const bonus = Number(args.bonus) || 0
  const penalty = Number(args.penalty) || 0
  const d = C.d100Detail({ bonus, penalty })
  const j = C.judge(d.roll, lang.value, 'regular')
  return { roll: d.roll, target: lang.value, skillName: lang.skillName, result: j.result, ok: j.ok, need: j.need, bonus, penalty, auto: false }
}

function bookSummaryLine(entry, g) {
  if (g.mythos) {
    const parts = [`CMI +${g.cmi}%`, `CMF +${g.cmf}%`, `神话等级 ${g.level}%`, `精读 ${g.weeks != null ? g.weeks + ' 周（首次）' : '?'}`, `理智损失 ${g.sanExpr || '无'}`]
    return parts.join('｜')
  }
  return [`神秘学 +${g.occultGain}%`, `理智损失 ${g.sanExpr || '无'}`].join('｜')
}

function readBook(sheet, args = {}) {
  const entry = resolveBook(args.book)
  if (!bookReadable(entry)) throw new Error(`《${entry.name}》没有可用于阅读/精读的数据（可能是史料说明条目，而非典籍正文）。`)
  const g = bookGains(entry)
  const st = ensureMagic(sheet)
  const bs = bookState(st, entry)
  const mode = String(args.mode ?? 'skim').toLowerCase()
  const lines = [`《${entry.name}》${entry.meta ? `（${entry.meta}）` : ''}`, `数据：${bookSummaryLine(entry, g)}`]
  const data = { book: entry.id, name: entry.name, mode, group: entry.group }
  const lang = resolveLanguage(sheet, entry, args.languageSkill)

  if (mode === 'skim') {
    if (bs.skimmed) {
      lines.push('已对本书完成过泛读：按照规则，重复泛读不会再次获得 CMI/神秘学，也不会再次自动损失理智值。')
      lines.push(g.mythos ? `若已满足精读条件，可用 { action:"read", mode:"full", book:"${entry.id}" } 精读；或 { action:"read", mode:"research", book:"${entry.id}" } 查阅。` : '神秘学书籍没有后续精读规则。')
      data.alreadyRead = true
      return { text: lines.join('\n'), data }
    }
    const check = checkReading(sheet, entry, lang, args, '泛读')
    if (check.auto) lines.push(`泛读检定：${check.result}（KP 判定，无需掷骰）`)
    else {
      lines.push(`泛读检定（${check.skillName} ${check.target}%）：1d100 = ${check.roll}${check.bonus || check.penalty ? `［奖励骰 ${check.bonus}／惩罚骰 ${check.penalty}］` : ''} → ${check.result}`)
      data.check = { skill: check.skillName, roll: check.roll, target: check.target, result: check.result, ok: check.ok }
    }
    if (!check.ok) {
      lines.push('泛读失败：对书中内容只能略知端倪，无法理解——不损失理智值，也不增长技能。')
      lines.push('可以继续再次尝试（KP 决定所需时间），或孤注一掷（须给出合理解释，如通宵苦读、借助参考书；失败后果由 KP 裁定，可包含理智值损失）。')
      logMagic(st, 'book', `泛读《${entry.name}》失败`)
      return { text: lines.join('\n'), data: { ...data, success: false } }
    }
    lines.push('泛读成功：理解了全书内容与结构。')
    lines.push('全书概要：' + String(entry.summary ?? '').replace(/\s+/g, ' ').slice(0, 240))
    if (g.mythos) {
      sheet.skills = sheet.skills && typeof sheet.skills === 'object' ? sheet.skills : {}
      const before = Number(sheet.skills['克苏鲁神话']) || 0
      sheet.skills['克苏鲁神话'] = before + g.cmi
      const maxSan = M.setSan(sheet, C.derivedNum(sheet.derived, 'san'))
      lines.push(`克苏鲁神话 +${g.cmi}%（CMI，泛读值）：${before}% → ${sheet.skills['克苏鲁神话']}%；最大理智值降为 99 − ${sheet.skills['克苏鲁神话']} = ${M.maxSanity(sheet)}（当前理智被夹到 ${maxSan}）。`)
      if (g.spells) lines.push(`书中记载/建议的法术：${g.spells}`)
      lines.push(`预计精读时间：首次 ${g.weeks != null ? g.weeks + ' 周' : '由 KP 裁定'}（每次精读为前一次的两倍）；精读无需阅读检定。`)
      bookSanLoss(sheet, entry, g, lines, data, args)
    } else {
      sheet.skills = sheet.skills && typeof sheet.skills === 'object' ? sheet.skills : {}
      const before = Number(sheet.skills['神秘学']) || 0
      sheet.skills['神秘学'] = before + g.occultGain
      lines.push(`神秘学 +${g.occultGain}%：${before}% → ${sheet.skills['神秘学']}%（神秘学书籍不增长克苏鲁神话，也没有精读/查阅规则）。`)
      if (g.spells) lines.push(`书中可能包含的非神话魔法/法术指导：${g.spells}`)
      if (/\(|（/.test('' + (entry.text ?? ''))) lines.push('KP 可裁定书中的非神话魔法与「神秘学」技能相关（RB151）。')
      bookSanLoss(sheet, entry, g, lines, data, args)
    }
    bs.skimmed = true
    bs.skimAt = nowIso(args.now)
    logMagic(st, 'book', `泛读《${entry.name}》成功`)
    data.success = true
    data.gains = g.mythos ? { cmi: g.cmi, maxSan: M.maxSanity(sheet) } : { occult: g.occultGain }
    return { text: lines.join('\n'), data }
  }

  if (mode === 'full') {
    if (!g.mythos) throw new Error(`《${entry.name}》是神秘学书籍，没有精读规则（精读只适用于神话典籍）。`)
    if (!bs.skimmed) throw new Error(`《${entry.name}》尚未完成泛读。按规则必须先泛读成功，之后才能精读：{ action:"read", mode:"skim", book:"${entry.id}" }。`)
    const reads = bs.fullReads
    if (reads >= MAX_FULL_READS) {
      throw new Error(`《${entry.name}》已精读 ${reads} 次，达到规则上限（同一本神话典籍最多精读 ${MAX_FULL_READS} 次），不能再次精读；本次未损失理智值，也未获得成长。`)
    }
    let weeks = null
    if (g.weeks != null) {
      const projected = g.weeks * Math.pow(2, reads)
      if (!Number.isFinite(projected) || projected > MAX_FULL_READ_WEEKS) {
        throw new Error(`《${entry.name}》第 ${reads + 1} 次精读需时 ${Number.isFinite(projected) ? `${projected} 周` : '已超出可计算范围'}，超过精读周数保护上限 ${MAX_FULL_READ_WEEKS} 周，已拒绝本次精读（本次未损失理智值，也未获得成长）。按规则每次精读周数为前一次的两倍；请 KP 核对典籍学时/精读次数，或改用查阅、换书等方式处理。`)
      }
      weeks = projected
    }
    lines.push(`精读（第 ${reads + 1} 次）需时：${weeks != null ? weeks + ' 周' : '由 KP 裁定'}（首次 ${g.weeks ?? '?'} 周、每次为前一次的两倍，不可缩短；同一时段只能学习一本书）。KP 可裁定精读完成。`)
    data.weeks = weeks
    data.fullReads = reads + 1
    // 先处理理智损失
    bookSanLoss(sheet, entry, g, lines, data, args)
    // 再根据克苏鲁神话 vs 神话等级给 CMF 或 CMI
    sheet.skills = sheet.skills && typeof sheet.skills === 'object' ? sheet.skills : {}
    const before = Number(sheet.skills['克苏鲁神话']) || 0
    const useCmf = before < g.level
    const gain = useCmf ? g.cmf : g.cmi
    sheet.skills['克苏鲁神话'] = before + gain
    const curSan = M.setSan(sheet, C.derivedNum(sheet.derived, 'san'))
    lines.push(`精读完成：克苏鲁神话 ${before}% ${useCmf ? '<' : '≥'} 神话等级 ${g.level}% → 获得 ${useCmf ? 'CMF' : 'CMI'} +${gain}%（${before}% → ${sheet.skills['克苏鲁神话']}%）；最大理智值降为 ${M.maxSanity(sheet)}（当前理智 ${curSan}）。`)
    // 语言成长标记
    if (lang?.skillName) {
      if (!Array.isArray(sheet.growthMarks)) sheet.growthMarks = []
      if (!sheet.growthMarks.includes(lang.skillName) && !C.NO_GROWTH_SKILLS.includes(lang.skillName)) {
        sheet.growthMarks.push(lang.skillName)
        lines.push(`获得成长标记：${lang.skillName}（每次精读结束时，该书所用语言自动获得技能提升标记，幕间成长时结算）。`)
      } else {
        lines.push(`语言技能「${lang.skillName}」已有成长标记（或不可标记），本次不再重复添加。`)
      }
    } else {
      lines.push(`（未在角色卡上找到《${entry.name}》对应的语言技能，未自动添加成长标记；可传 languageSkill 指定，或由 KP 手动记录。）`)
    }
    bs.skimmed = true
    bs.fullReads = reads + 1
    bs.lastFullAt = nowIso(args.now)
    logMagic(st, 'book', `精读《${entry.name}》第 ${reads + 1} 次完成`)
    data.success = true
    data.gained = { kind: useCmf ? 'CMF' : 'CMI', amount: gain, skill: '克苏鲁神话', before, after: sheet.skills['克苏鲁神话'] }
    return { text: lines.join('\n'), data }
  }

  if (mode === 'research') {
    if (!g.mythos) throw new Error('只有神话典籍可以按「神话等级」查阅（需要先完成至少一次精读）。')
    if (bs.fullReads < 1) throw new Error(`《${entry.name}》尚未完成过一次精读，还不能把它当作神话参考文献查阅（RB147）。`)
    const hours = C.die(4)
    const roll = C.die(100)
    const ok = roll <= g.level
    const query = String(args.query ?? '').trim() || '（未指定具体知识）'
    lines.push(`查阅《${entry.name}》——查「${query}」：1D4 = ${hours} 小时 + 1d100 = ${roll} ≤ 神话等级 ${g.level}%？→ ${ok ? '成功：书中确实记载了此知识（KP 可给出清晰或含混的暗示，是否找到法术亦由 KP 判断）' : '失败：书中没有记载，或未能找到相关信息'}（耗时 ${hours} 小时，不额外损失理智值）`)
    data.research = { query, hours, roll, level: g.level, success: ok }
    bs.researchCount = (bs.researchCount || 0) + 1
    logMagic(st, 'book', `查阅《${entry.name}》${ok ? '成功' : '失败'}`)
    return { text: lines.join('\n'), data }
  }

  throw new Error(`未知的阅读方式：${mode}。可用：skim（泛读）、full（精读）、research（查阅）。`)
}

/* ---------------- 学习法术 ---------------- */

/** 典籍「建议法术」比对键：在 normKey 基础上去掉斜杠，使「请/送神术」「召唤/束缚术」与具体写法互通。 */
function spellNameKey(s) {
  return normKey(s).replace(/[\/\\／]/g, '')
}

/** 法术名在「建议法术」中的可能写法：独立构造的别名集合，避免对已替换的名称反复替换。 */
function spellNameAliases(name) {
  const raw = String(name ?? '').trim()
  const out = new Set([raw])
  if (/请神术$/.test(raw) && raw !== '请神术与送神术') out.add(raw.replace(/请神术$/, '请/送神术'))
  if (/送神术$/.test(raw) && raw !== '请神术与送神术') out.add(raw.replace(/送神术$/, '请/送神术'))
  if (/召唤术$/.test(raw)) out.add(raw.replace(/召唤术$/, '召唤'))
  if (/束缚术$/.test(raw)) out.add(raw.replace(/束缚术$/, '召唤/束缚术'))
  if (/酿造术$/.test(raw)) out.add(raw.replace(/酿造术$/, '酿造法'))
  return [...out].map(spellNameKey).filter((k) => k.length >= 2)
}

/** 解析「建议法术」字段里的交叉引用（如“与《阿齐夫》相同”“如同《不可名状的教团》（德文版）”）。 */
function bookCrossReference(field) {
  const s = String(field ?? '').trim()
  const m = s.match(/^(与|同|如同|和|跟)\s*([^《》，。；]{0,16}?)《([^《》]+)》\s*(?:[（(]([^（）()]{1,24})[）)])?/)
  if (!m) return null
  const rest = s.slice(m[0].length)
  if (!/相同|一样|一致|同于/.test(rest) && m[1] !== '如同') return null
  return { title: m[3].trim(), hint: (m[4] || m[2] || '').trim() }
}

/** 把交叉引用解析成目标典籍：同名多版本时按语言/版本提示（拉丁文版、德文版…）筛选。 */
function resolveBookReference(ref) {
  const { books } = loadLoreData()
  const title = normKey(ref?.title)
  if (!title) return []
  const candidates = books.filter((b) => normKey(b.name) === title)
  if (candidates.length <= 1) return candidates
  const hint = normKey(String(ref?.hint ?? '').replace(/^的/, '').replace(/版$/, ''))
  if (!hint) return []
  return candidates.filter((b) => {
    const lang = normKey(bookLangLabel(b))
    const meta = normKey(b.meta)
    return (lang && (lang === hint || lang.includes(hint) || hint.includes(lang))) || (meta && meta.includes(hint))
  })
}

function bookMentionsSpell(entry, book, visited = new Set()) {
  const id = String(book?.id ?? '')
  if (!book || (id && visited.has(id))) return false
  if (id) visited.add(id)
  const field = String(book?.fields?.['建议法术'] ?? '').trim()
  if (!field || /^(无|无。|—|-)$/.test(field)) return false
  const hay = spellNameKey(field)
  for (const alias of spellNameAliases(entry?.name)) {
    if (hay.includes(alias)) return true
  }
  const ref = bookCrossReference(field)
  if (!ref) return false
  for (const target of resolveBookReference(ref)) {
    if (target.id !== book.id && bookMentionsSpell(entry, target, visited)) return true
  }
  return false
}

function resolveLearningBook(st, entry, args = {}) {
  const { bookById } = loadLoreData()
  const force = args.force === true
  const fromBookRef = args.fromBook != null && String(args.fromBook).trim() !== '' ? args.fromBook : null
  const bookRef = fromBookRef ?? (args.book != null && String(args.book).trim() !== '' ? args.book : null)
  if (bookRef != null) {
    const b = resolveBook(bookRef)
    const bs = bookState(st, b)
    if (!bs.skimmed && !force) {
      throw new Error(`角色尚未泛读《${b.name}》（${b.id}），按规则不能从书中学习法术。请先 { action:"read", mode:"skim", book:"${b.id}" }。或由 KP 传 force:true 跳过「已泛读」前置检查。`)
    }
    // fromBook 表示 KP 强制指定来源，不再要求该书的「建议法术」列表列出此法；force 可进一步跳过「已泛读」前置。
    if (fromBookRef == null && !force && !bookMentionsSpell(entry, b)) {
      throw new Error(`《${b.name}》的建议法术/记载中似乎没有「${entry.name}」。若 KP 认定书中确有该法术，可传 fromBook:"书名/编号" 强制指定来源，或传 force:true（可同时跳过已泛读检查）；也可换一本书记载。`)
    }
    return b
  }
  const hits = []
  for (const [id, bs] of Object.entries(st.books ?? {})) {
    if (!bs?.skimmed) continue
    const b = bookById.get(id)
    if (b && bookGrantsLearning(b, entry)) hits.push(b)
  }
  if (hits.length) return hits[0]
  if (force) throw new Error(`已传 force:true，但仍未找到可用的已泛读书籍，也未指定来源。请同时传 fromBook:"书名/编号"（或 book），force 可跳过已泛读/建议法术检查。`)
  throw new Error(`没有指定 book，且已泛读的典籍里找不到「${entry.name}」的记载。请先泛读相应魔法书（action:"read", mode:"skim"），或传 book:"书名/编号"；KP 认定可由指定典籍传授时可传 fromBook:"书名/编号"，必要时加 force:true。`)
}

function bookGrantsLearning(book, entry) {
  return bookMentionsSpell(entry, book)
}

function intCheck(sheet, args, label) {
  const intv = Number(sheet.attributes?.INT) || 0
  const bonus = Number(args.bonus) || 0
  const penalty = Number(args.penalty) || 0
  if (args.auto === true) return { roll: null, target: intv, result: '自动成功（KP 判定）', ok: true, need: Math.floor(intv / 2), auto: true }
  const d = C.d100Detail({ bonus, penalty })
  const j = C.judge(d.roll, intv, 'hard')
  return { roll: d.roll, target: intv, result: j.result, ok: j.ok, need: j.need, bonus, penalty, auto: false, label }
}

function learnSpell(sheet, args = {}) {
  const entry = resolveSpell(args.spell)
  if (entry.isGroup || CATEGORY_SPELL_NAMES.has(String(entry.name ?? '').trim())) {
    throw new Error(`「${entry.name}」是分类/总述条目，不是具体法术。请指定具体法术名称（可用 coc_lore 搜索）。`)
  }
  const st = ensureMagic(sheet)
  const sp = spellState(st, entry)
  const lines = [`学习法术「${entry.name}」（${entry.id}）`]
  const data = { spell: entry.id, name: entry.name }
  if (sp.learned) {
    lines.push(sp.mastered ? '角色已经学会并掌握此法术，无需再学。' : '角色已经学会此法术。若首次施放失败过，可用 action:"relearn" 重新学习，或用 action:"cast" 并传 push:true 孤注一掷。')
    data.alreadyLearned = true
    return { text: lines.join('\n'), data }
  }
  const source = ['book', 'teacher', 'entity'].includes(String(args.source ?? '').toLowerCase()) ? String(args.source).toLowerCase() : 'book'
  data.source = source
  let book = null
  let timeText = ''
  if (source === 'book') {
    book = resolveLearningBook(st, entry, args)
    const skimmed = bookState(st, book).skimmed
    const forcedFromBook = args.fromBook != null && String(args.fromBook).trim() !== ''
    timeText = '通常 2D6 周（由 KP 裁定）'
    lines.push(`学习来源：魔法书《${book.name}》${skimmed ? '（已泛读）' : '（未泛读，KP force 放行）'}。学习时间：${timeText}，结束时进行困难 INT 检定。`)
    if (forcedFromBook) lines.push('来源裁定：KP 通过 fromBook 指定从该书学习，不要求其「建议法术」列表列出此法。')
    if (args.force === true) lines.push('来源裁定：KP 传 force=true，已放宽典籍来源检查（未泛读或列表未列出的情况仍按本书学习；困难 INT 检定照常）。')
    data.book = book.id
    data.fromBook = book.id
    data.forced = args.force === true
  } else if (source === 'teacher') {
    timeText = '通常 1D8 天'
    lines.push(`学习来源：一对一教学。学习时间：${timeText}，结束时进行困难 INT 检定（不消耗理智值）。`)
  } else {
    timeText = '由 KP 裁定'
    lines.push('学习来源：神话存在/异界实体直接传授。困难 INT 检定成功则保留法术知识；KP 应决定此经历的理智值损失（建议至少 1D6），以及是否发生其他后果。')
  }

  const check = intCheck(sheet, args, '学习法术的困难 INT 检定')
  if (check.auto) lines.push(`学习检定：${check.result}（KP 判定，无需掷骰）`)
  else lines.push(`困难 INT 检定：1d100 = ${check.roll} ≤ INT ${check.target} 的困难值 ${check.need}？→ ${check.result}`)
  data.check = check

  if (check.ok) {
    sp.learned = true
    sp.mastered = false
    sp.failedAttempts = 0
    sp.source = source
    sp.fromBook = book?.name ?? ''
    sp.learnedAt = nowIso(args.now)
    lines.push('学习成功：法术已记入角色卡。首次施放需要困难 POW 检定（失败后下一次施放须孤注一掷，或重新学习）。')
    if (!isBeliever(sheet)) lines.push('注意：角色目前是「不信者」——可以学习法术，但不能施放（可用 action:"believe" 成为相信者）。')
    logMagic(st, 'learn', `学会「${entry.name}」（来源：${LEARN_SOURCE_LABELS[source]}）`)
  } else if (args.push === true) {
    lines.push('孤注一掷：结果仍然失败！')
    if (args.pushSanLoss != null) {
      const amount = Math.max(0, Math.round(Number(args.pushSanLoss) || 0))
      if (amount > 0) {
        const r = M.runSanLoss({ sheet, amount, label: `学习「${entry.name}」孤注一掷失败`, now: args.now, boutKind: args.boutKind })
        lines.push(r.text)
        data.sanResult = r.data
      }
    }
    lines.push('孤注一掷失败的后果由 KP 裁定：常见如理智值损失（1D6 等）、怪异的魔法效果、学习中断，或本次学习直接失败。')
    logMagic(st, 'learn', `孤注一掷学习「${entry.name}」失败`)
  } else {
    lines.push('学习失败：没有学会这个法术。可重新学习（时间由 KP 决定），或孤注一掷（传 push:true，须给出合理解释；失败后果由 KP 裁定，可包含理智值损失）。')
    logMagic(st, 'learn', `学习「${entry.name}」失败`)
  }
  data.success = check.ok
  return { text: lines.join('\n'), data }
}

function relearnSpell(sheet, args = {}) {
  const entry = resolveSpell(args.spell)
  const st = ensureMagic(sheet)
  const sp = spellState(st, entry)
  if (!sp.learned) throw new Error(`角色尚未学会「${entry.name}」，无需重新学习；请先用 action:"learn" 学习。`)
  if (sp.mastered) return { text: `角色已经掌握「${entry.name}」，无需重新学习。`, data: { spell: entry.id, mastered: true } }
  const lines = [`重新学习「${entry.name}」：回到来源从头学习，通常需要 2D6 周 + 一次困难 INT 检定（RB149）。`]
  const check = intCheck(sheet, args, '重新学习的困难 INT 检定')
  if (check.auto) lines.push(`重新学习检定：${check.result}（KP 判定，无需掷骰）`)
  else lines.push(`困难 INT 检定：1d100 = ${check.roll} ≤ INT ${check.target} 的困难值 ${check.need}？→ ${check.result}`)
  if (check.ok) {
    sp.failedAttempts = 0
    sp.relearnedAt = nowIso(args.now)
    lines.push('重新学习成功：下次施放按「首次施放」处理（困难 POW 检定）；失败后仍可孤注一掷或再次重新学习。')
    logMagic(st, 'learn', `重新学习「${entry.name}」成功`)
  } else {
    lines.push('重新学习失败：未能重新掌握法术。可以之后再试（KP 裁定时间），或直接施放并孤注一掷。')
    logMagic(st, 'learn', `重新学习「${entry.name}」失败`)
  }
  return { text: lines.join('\n'), data: { spell: entry.id, success: check.ok, check } }
}

/* ---------------- 施放法术 ---------------- */
const WEAK_SIDE_EFFECTS = [
  '视野模糊或暂时目盲',
  '凭空出现的尖叫、声响或其他噪音',
  '狂风等大气效应',
  '流血——从施法者、在场的其他人、或者环境中（比如墙）',
  '奇怪的幻象和幻觉',
  '周围的小动物爆炸',
  '硫磺的臭气',
  '意外召唤出了神话怪物',
]
const STRONG_SIDE_EFFECTS = [
  '大地震动，墙体撕裂破碎',
  '惊人的雷鸣和闪电',
  '鲜血从天而降',
  '施法者的手凋零烧毁',
  '施法者不自然地变老（+2D10 岁，应用属性修正，见年龄 RB32）',
  '强大或众多的神话生物出现，攻击所有在场的人，施法者首当其冲！',
  '施法者和附近所有人都被吸到了遥远的时空中',
  '意外请出了神话神祇',
]

function effectSummary(entry) {
  return String(entry.summary ?? entry.text ?? '').replace(/\s+/g, ' ').slice(0, 200)
}

function isStrongSpell(entry, cost) {
  return /请神术$|送神术$/.test(entry.name) || cost.pow > 0 || /神话神祇|召唤神|外神/.test(entry.name)
}

function castSpell(sheet, args = {}) {
  if (!sheet) throw new Error('施放法术需要先载入角色卡。')
  const entry = resolveSpell(args.spell)
  if (entry.isGroup || CATEGORY_SPELL_NAMES.has(String(entry.name ?? '').trim())) throw new Error(`「${entry.name}」是法术分类/总述条目，不是可直接施放的法术。请指定具体法术（可用 coc_lore 搜索）。`)
  const rawSource = costSource(entry)
  if (!rawSource.raw) {
    throw new Error(`「${entry.name}」没有可用的施法消耗数据。${entry.fields?.['参考'] ? `（${entry.fields['参考']}）` : ''}它可能不是可直接施放的法术，请用 coc_lore { action:"get", id:"${entry.id}" } 查看说明。`)
  }
  const st = ensureMagic(sheet)
  if (sheet.conditions?.dead) throw new Error('角色已经死亡，不能施放法术。')
  if (!isBeliever(sheet)) {
    throw new Error(`角色目前是「不信者」，不能施放法术（RB150）。可以用 coc_magic { action:"believe", believer:true } 成为相信者——会立刻损失等同于当前克苏鲁神话 ${Number(sheet.skills?.['克苏鲁神话']) || 0} 点的理智值。`)
  }
  const sp = spellState(st, entry)
  if (!sp.learned) throw new Error(`角色尚未学会「${entry.name}」。先用 action:"learn" 学习（可从已泛读的魔法书、一对一教学或神话存在处学习；不信者也可以学习）。`)

  const pushing = args.push === true
  const auto = args.auto === true
  const bonus = Number(args.bonus) || 0
  const penalty = Number(args.penalty) || 0
  if (pushing && sp.mastered) throw new Error(`角色已经掌握「${entry.name}」，正常施放无需检定，不需要孤注一掷。`)
  if (pushing && !auto && !(sp.failedAttempts > 0)) throw new Error(`孤注一掷是首次施放失败后的再次尝试。本次仍是「${entry.name}」的首次施放：请先正常施放（不传 push）；若上一次首次施放已失败，则必须传 push:true。`)
  if (!pushing && !sp.mastered && !auto && sp.failedAttempts > 0 && args.interrupted !== true) {
    throw new Error(`上一次首次施放「${entry.name}」失败过。按规则，下一次施放必须孤注一掷（再传 push:true）；若这次施法被外部事件打断，请传 interrupted:true；也可以先 action:"relearn" 重新学习以获得一次新的首次施法检定。`)
  }

  const lines = [`✦ 施放法术「${entry.name}」（${entry.id}）`]
  if (args.intent) lines.push(`目标/意图：${args.intent}`)
  if (sheet.conditions?.unconscious || sheet.conditions?.stunned || sheet.conditions?.grappled) lines.push('⚠ 角色带有昏迷/眩晕/被压制等状态：施法通常需要完全的行动自由（RB148），请 KP 确认本次施法是否成立。')
  let cost
  try { cost = resolveCastCost(entry, args) } catch (e) { throw e }
  if (cost.inheritedFrom) lines.push(`消耗来源：继承自「${cost.inheritedFrom}」的规则（原文：「${cost.raw}」）`)
  else lines.push(`消耗原文${cost.condition ? `（${cost.condition}）` : ''}：「${cost.raw}」`)
  lines.push(`本次消耗：${cost.summary}${cost.units > 1 ? `（按 ${cost.units} 份/人计算）` : ''}`)
  for (const l of cost.detail) lines.push(`  · ${l}`)
  for (const n of cost.notes) lines.push(`  注：${n}`)

  const data = {
    spell: entry.id, name: entry.name, push: pushing, auto,
    cost: { mp: cost.mp, san: cost.san, pow: cost.pow, raw: cost.raw, inheritedFrom: cost.inheritedFrom, condition: cost.condition, units: cost.units, notes: cost.notes, parts: cost.parts },
  }
  const payBase = (label) => {
    payCost(sheet, label, { mp: cost.mp, san: cost.san, pow: cost.pow }, { lines, data, now: args.now, boutKind: args.boutKind, tag: 'base' })
  }
  const addPowChance = () => {
    st.powChances = (Number(st.powChances) || 0) + 1
    lines.push('✦ 施法者在本次法术的 POW 对抗中胜出：获得一次 POW 成长检定机会（之后可用 action:"powGrowth" 结算；幸运检定掷出 01 时也同样获得机会）。')
  }

  // 已掌握 / 自动成功
  if (sp.mastered || auto) {
    lines.push(sp.mastered ? '施放：已掌握此法术——无需施法检定，自动成功。' : '施放：KP 判定本次自动成功（未进行施法检定）。')
    payBase(`施放「${entry.name}」`)
    sp.castCount += 1
    if (sp.mastered && sp.failedAttempts > 0) sp.failedAttempts = 0
    lines.push('法术效果：' + effectSummary(entry))
    lines.push('（具体效果、持续时间与目标对抗由 KP 依照法术描述裁定；需要掷骰的数值请按说明进行。）')
    if (args.powWon === true) addPowChance()
    logMagic(st, 'cast', `${entry.name}（${sp.mastered ? '已掌握' : '自动成功'}）`)
    data.success = true
    data.mastered = sp.mastered
    return { text: lines.join('\n'), data }
  }

  const pow = Number(sheet.attributes?.POW) || 0
  const doCheck = () => {
    const d = C.d100Detail({ bonus, penalty })
    const j = C.judge(d.roll, pow, 'hard')
    return { roll: d.roll, result: j.result, ok: j.ok, need: j.need, bonus, penalty }
  }

  if (!pushing) {
    const chk = doCheck()
    lines.push(`首次施放检定（困难 POW ${pow}，需 ≤ ${chk.need}）：1d100 = ${chk.roll} → ${chk.result}`)
    data.powRoll = chk
    lines.push('先支付本次消耗：')
    payBase(`施放「${entry.name}」`)
    if (chk.ok) {
      sp.mastered = true
      sp.failedAttempts = 0
      sp.castCount += 1
      lines.push('施放成功：法术生效；角色掌握了此法术，以后施放无需再检定。')
      lines.push('法术效果：' + effectSummary(entry))
      lines.push('（具体效果、持续时间与目标对抗由 KP 依照法术描述裁定。）')
      logMagic(st, 'cast', `${entry.name}（首次施放成功，已掌握）`)
      data.success = true
      data.mastered = true
      if (args.powWon === true) addPowChance()
    } else {
      sp.failedAttempts += 1
      lines.push('施放失败：什么也没有发生（法术没有生效）。')
      lines.push('下一次尝试此法术必须孤注一掷（action:"cast" + push:true），或者 action:"relearn" 回到来源从头重新学习。')
      logMagic(st, 'cast', `${entry.name}（首次施放失败）`)
      data.success = false
      data.mastered = false
    }
    return { text: lines.join('\n'), data }
  }

  // 孤注一掷
  const chk = doCheck()
  lines.push(`孤注一掷施法检定（困难 POW ${pow}，需 ≤ ${chk.need}）：1d100 = ${chk.roll} → ${chk.result}`)
  data.powRoll = chk
  lines.push('先支付本次施法的消耗：')
  payBase(`孤注一掷施放「${entry.name}」`)
  sp.pushes += 1
  if (chk.ok) {
    sp.mastered = true
    sp.failedAttempts = 0
    sp.castCount += 1
    lines.push('孤注一掷成功：法术正常生效，不会产生负面效果；角色掌握了此法术，以后施放无需再检定。')
    lines.push('法术效果：' + effectSummary(entry))
    lines.push('（具体效果、持续时间与目标对抗由 KP 依照法术描述裁定。）')
    logMagic(st, 'cast', `${entry.name}（孤注一掷成功，已掌握）`)
    data.success = true
    data.mastered = true
    if (args.powWon === true) addPowChance()
    return { text: lines.join('\n'), data }
  }

  // 孤注一掷失败：法术仍生效 + 额外消耗 1D6 倍 + 副作用 1D8
  sp.mastered = true
  sp.failedAttempts = 0
  sp.castCount += 1
  lines.push('✦ 孤注一掷失败，但法术仍然正常生效（施法检定只决定施法者承受的反噬）！角色也掌握了此法术？——不，孤注一掷成功才掌握；规则明确「成功施放（甚至孤注一掷）」后无需再检定，因此此后施放此法术也无需施法检定。')
  lines.push('法术效果：' + effectSummary(entry))
  const strong = isStrongSpell(entry, cost)
  const mult = Number(args.multiplier) >= 1 ? Math.floor(Number(args.multiplier)) : C.die(6)
  lines.push(`额外替价：本次消耗的 1D6 = ${mult} 倍。`)
  const extra = extraCostFrom(entry, cost, mult)
  lines.push(`额外支付：魔法值 ${extra.mp}、理智值 ${extra.san}${extra.sanExpr ? `（${extra.sanExpr}）` : ''}、POW ${extra.pow}`)
  data.extraMultiplier = mult
  data.extraCost = extra
  payCost(sheet, `施放「${entry.name}」孤注一掷反噬（×${mult}）`, { mp: extra.mp, san: extra.san, pow: extra.pow, sanExpr: extra.sanExpr }, { lines, data, now: args.now, boutKind: args.boutKind, tag: 'extra', forceSan: true })
  const table = strong ? STRONG_SIDE_EFFECTS : WEAK_SIDE_EFFECTS
  const sideRoll = Number(args.sideEffectRoll) >= 1 ? Math.max(1, Math.min(8, Math.floor(Number(args.sideEffectRoll)))) : C.die(8)
  const side = table[sideRoll - 1]
  lines.push(`⚠ 反噬副作用（${strong ? '强力法术' : '较弱法术'}，1D8 = ${sideRoll}）：${side}。由 KP 解释并落地（施法者和周围的人可能都受影响）。`)
  data.sideEffect = { table: strong ? 'strong' : 'weak', roll: sideRoll, text: side }
  lines.push('（所有溢出的魔法值损失已按 1:1 从耐久值中扣除；具体物理后果与新增疯狂请继续用 coc_attack / coc_madness 等工具处理。）')
  logMagic(st, 'cast', `${entry.name}（孤注一掷失败：法术生效并承受反噬）`)
  data.success = true
  data.mastered = true
  data.pushFailed = true
  if (args.powWon === true) addPowChance()
  return { text: lines.join('\n'), data }
}

/* ---------------- 成为相信者 / 魔法值回复 / POW 成长 ---------------- */

function setBeliever(sheet, want, args = {}) {
  const st = ensureMagic(sheet)
  const target = want !== false
  if (target) {
    if (st.believer !== false) {
      st.believer = true
      return { text: `「${sheet.name ?? '角色'}」已经是相信者，无需再次支付成为相信者的代价。`, data: { believer: true, already: true } }
    }
    st.believer = true
    const mythos = Number(sheet.skills?.['克苏鲁神话']) || 0
    const lines = ['✦ 角色成为克苏鲁神话的「相信者」：立刻损失等同于当前「克苏鲁神话」技能值的理智值（RB150）。']
    let sanData = null
    if (mythos > 0) {
      const r = M.runSanLoss({ sheet, amount: mythos, label: `成为相信者（克苏鲁神话 ${mythos}%）`, now: args.now, boutKind: args.boutKind, force: args.forceSan === true })
      lines.push(r.text)
      sanData = r.data
    } else {
      lines.push('当前克苏鲁神话技能值为 0，无需额外损失理智值。')
    }
    lines.push('成为相信者后角色可以施放已学会的法术；以后遭遇神话存在时按规则进行理智检定。')
    logMagic(st, 'believe', '成为相信者')
    return { text: lines.join('\n'), data: { believer: true, mythos, san: sanData } }
  }
  st.believer = false
  logMagic(st, 'believe', '标记为不信者')
  return {
    text: `已将「${sheet.name ?? '角色'}」标记为「不信者」：可以阅读神话典籍（仍加克苏鲁神话与最大理智值降低，但不损失理智）和学法术，但不能施放法术。\n按规则，首次遭遇神话的直接证据并损失理智后会被迫成为相信者（KP 裁定）；玩家随时可以自愿改为相信者（action:"believe", believer:true）。`,
    data: { believer: false },
  }
}

function recoverMp(sheet, args = {}) {
  const st = ensureMagic(sheet)
  const hoursRaw = numOrNull(args.hours)
  if (hoursRaw == null || hoursRaw <= 0) throw new Error('请提供 hours（自然回复的小时数，必须 > 0；恢复期间一般不建议在跑团场景中消耗时间，可由 KP 在幕间处理）。')
  const hours = Math.floor(hoursRaw)
  const pow = Number(sheet.attributes?.POW) || 0
  const perHour = 1 + Math.floor(pow / 100)
  const cap = maxMp(sheet)
  const before = getMp(sheet)
  const after = Math.min(cap, before + perHour * hours)
  setMp(sheet, after)
  const lines = [`魔法值自然回复 ${hours} 小时：POW ${pow} → 每小时 ${perHour} 点（基础 1 点；每满 100 POW 再 +1），${before} → ${after}（上限 = POW/5 = ${cap}）。`]
  lines.push('自然回复不会超过上限；若回复后会超过上限，超出的部分可用于施法、但不可储存。回复期间的放松/睡眠由 KP 结合剧情裁定。')
  logMagic(st, 'recover', `魔法值恢复 ${hours} 小时：${before} → ${after}`)
  return { text: lines.join('\n'), data: { hours, perHour, before, after, max: cap } }
}

function powGrowth(sheet, args = {}) {
  const st = ensureMagic(sheet)
  const lucky = args.lucky === true
  if (lucky) {
    ensureMagic(sheet)
  } else {
    if (!(st.powChances > 0)) {
      throw new Error('没有可用的 POW 成长检定机会：只有在要求 POW 对抗的法术中胜出（施法时传 powWon:true 记录）后、或任何幸运检定掷出 01 时（传 lucky:true），才能尝试 POW 成长检定。')
    }
    st.powChances -= 1
  }
  const pow = Number(sheet.attributes?.POW) || 0
  const d = C.d100Detail({})
  const ok = d.roll > pow || d.roll >= 96
  const lines = [`POW 成长检定（${lucky ? '幸运检定 01 的奖励' : '施法中 POW 对抗胜出'}）：1d100 = ${d.roll}，当前 POW = ${pow} → ${ok ? '通过（大于 POW 或 ≥96）' : '未通过'}`]
  const data = { roll: d.roll, powBefore: pow, success: ok }
  if (ok) {
    const gain = C.die(10)
    setPow(sheet, pow + gain)
    lines.push(`POW 永久提升 1D10 = ${gain} 点：${pow} → ${sheet.attributes.POW}；最大魔法值变为 ${maxMp(sheet)} 点（最大理智值不受 POW 影响；当前理智值不会增加）。`)
    data.gain = gain
    data.powAfter = sheet.attributes.POW
    logMagic(st, 'pow', `POW 成长：+${gain}（${pow} → ${sheet.attributes.POW}）`)
  } else {
    lines.push('POW 没有变化。')
  }
  return { text: lines.join('\n'), data }
}

/* ---------------- 9.4 可选规则：克苏鲁神话技能的自发用法 ---------------- */
function spontaneousUse(sheet, args = {}) {
  const st = ensureMagic(sheet)
  const skill = Number(sheet.skills?.['克苏鲁神话']) || 0
  if (skill <= 0) throw new Error('角色还没有「克苏鲁神话」技能，无法自发使用其力量。')
  const lines = ['克苏鲁神话技能的自发用法（9.4 可选规则）']
  if (args.intent) lines.push(`目的：${args.intent}`)
  const mpCost = numOrNull(args.mpCost)
  const sanCost = numOrNull(args.sanCost)
  if (mpCost == null || sanCost == null) throw new Error('KP 必须决定本次自发用法的魔法值与理智值消耗（参考相似法术）；请传 mpCost 与 sanCost。')
  const pushing = args.push === true
  const bonus = Number(args.bonus) || 0
  const penalty = Number(args.penalty) || 0
  const pow = Number(sheet.attributes?.POW) || 0
  const targetPOW = numOrNull(args.targetPOW)
  const linesCost = []
  const safePay = (label, mp, san) => {
    payCost(sheet, label, { mp, san, pow: 0 }, { lines: linesCost, data: {}, now: args.now, boutKind: args.boutKind })
    lines.push(...linesCost.splice(0))
  }
  lines.push(`需要支付：魔法值 ${Math.max(0, Math.round(mpCost))} 点、理智值 ${Math.max(0, Math.round(sanCost))} 点（由 KP 判定）`)
  if (!pushing) {
    lines.push('先支付本次消耗：')
    safePay('自发使用克苏鲁神话', Math.max(0, Math.round(mpCost)), Math.max(0, Math.round(sanCost)))
  }

  const rollCheck = () => {
    const d = C.d100Detail({ bonus, penalty })
    if (targetPOW != null && targetPOW >= 0) {
      const t = C.d100Detail({})
      const op = C.opposedRoll(d.roll, skill, t.roll, targetPOW)
      const ok = op.winner === 'A'
      return { kind: 'opposed', casterRoll: d.roll, casterTarget: skill, targetRoll: t.roll, targetPOW, winner: op.winner, ok, result: op.winner === 'A' ? '胜出' : (op.winner === 'B' ? '失败（目标胜出）' : '平手（未胜出）'), a: op.a, b: op.b }
    }
    const j = C.judge(d.roll, skill, 'regular')
    return { kind: 'regular', roll: d.roll, target: skill, result: j.result, ok: j.ok, need: j.need }
  }
  const describe = (r) => r.kind === 'opposed'
    ? `克苏鲁神话对抗目标 POW：施法者 1d100 = ${r.casterRoll}（目标值 ${skill}%，${r.a.result}） 对 目标 1d100 = ${r.targetRoll}（POW ${r.targetPOW}，${r.b.result}）→ ${r.result}`
    : `克苏鲁神话检定（普通难度）：1d100 = ${r.roll} ≤ ${skill}？→ ${r.result}`

  const data = { mpCost: Math.round(mpCost), sanCost: Math.round(sanCost), push: pushing }
  if (pushing) {
    lines.push('孤注一掷：再次使用克苏鲁神话技能（另付一次消耗）！')
    const chk = rollCheck()
    lines.push(describe(chk))
    data.check2 = chk
    lines.push('本次孤注一掷的消耗照常支付：')
    safePay('自发使用克苏鲁神话（孤注一掷）', Math.max(0, Math.round(mpCost)), Math.max(0, Math.round(sanCost)))
    if (chk.ok) {
      lines.push('孤注一掷成功：目标达成（具体效果由 KP 描述；随后仍需由 KP 衡量是否支付额外代价）。')
      data.success = true
    } else {
      lines.push('✦ 孤注一掷失败：KP 可以让目标达成，也可能不达成（与施法不同，并非必然生效）。')
      const mult = Number(args.multiplier) >= 1 ? Math.floor(Number(args.multiplier)) : C.die(6)
      const extraMp = Math.max(0, Math.round(mpCost)) * mult
      const extraSan = Math.max(0, Math.round(sanCost)) * mult
      lines.push(`反噬：消耗的 1D6 = ${mult} 倍 → 额外支付魔法值 ${extraMp}、理智值 ${extraSan}。`)
      safePay('自发使用克苏鲁神话孤注一掷反噬', extraMp, extraSan)
      const sideRoll = Number(args.sideEffectRoll) >= 1 ? Math.max(1, Math.min(8, Math.floor(Number(args.sideEffectRoll)))) : C.die(8)
      lines.push(`⚠ 反噬副作用（1D8 = ${sideRoll}）：${WEAK_SIDE_EFFECTS[sideRoll - 1]}（KP 可参照强力法术表调整）。`)
      data.sideEffect = { roll: sideRoll, text: WEAK_SIDE_EFFECTS[sideRoll - 1] }
      data.success = false
    }
    logMagic(st, 'spontaneous', `自发使用克苏鲁神话（孤注一掷${chk.ok ? '成功' : '失败'}）`)
    return { text: lines.join('\n'), data }
  }
  const chk = rollCheck()
  lines.push(describe(chk))
  data.check = chk
  if (chk.ok) {
    lines.push('成功：目标达成（具体效果、持续时间与战术后果由 KP 描述和裁定）。每次自发使用都需要重新检定，不能像已掌握的法术那样免检。')
    data.success = true
  } else {
    lines.push('失败：没有产生效果。可以再次尝试（再次支付消耗并检定），或者孤注一掷（传 push:true，另付一次消耗；失败的消耗与后果同施法孤注一掷失败）。')
    data.success = false
  }
  logMagic(st, 'spontaneous', `自发使用克苏鲁神话（${chk.ok ? '成功' : '失败'}）`)
  return { text: lines.join('\n'), data }
}

/* ---------------- 状态展示 ---------------- */
export function statusText(sheet) {
  if (!sheet) return '当前没有载入角色卡。'
  const st = ensureMagic(sheet)
  const pow = Number(sheet.attributes?.POW) || 0
  const mythos = Number(sheet.skills?.['克苏鲁神话']) || 0
  const lines = [`调查员：${sheet.name ?? '—'}｜POW ${pow}｜魔法值 ${getMp(sheet)}/${maxMp(sheet)}｜克苏鲁神话 ${mythos}%｜${st.believer === false ? '不信者（可读书、学法术，但不能施法）' : '相信者（可施放已学法术）'}`]
  const known = Object.entries(st.spells).filter(([, s]) => s.learned)
  if (!known.length) lines.push('已学法术：无')
  else lines.push('已学法术：' + known.map(([, s]) => `${s.name}${s.mastered ? '（已掌握，免检定）' : (s.failedAttempts > 0 ? '（首次施放失败：下次须孤注一掷，或先重新学习）' : '（未掌握：首次施放需困难 POW 检定）')}`).join('；'))
  const books = Object.entries(st.books).filter(([, b]) => b.skimmed || b.fullReads > 0)
  if (books.length) {
    const { bookById } = loadLoreData()
    lines.push('已涉猎典籍：' + books.map(([id, b]) => {
      const e = bookById.get(id)
      return `${e?.name ?? id}（已泛读${b.fullReads ? `，精读 ${b.fullReads} 次` : ''}）`
    }).join('；'))
  }
  lines.push(`POW 成长检定机会：${Number(st.powChances) || 0} 次（可用 action:"powGrowth" 结算；任何幸运检定 01 也可用 lucky:true 尝试一次）`)
  if (st.history.length) lines.push(`最近魔法活动：${st.history.slice(-3).map((h) => `${h.kind}: ${h.text}`).join(' ｜ ')}`)
  return lines.join('\n')
}

/** 解析法术的「施法用时」并换算为秒；无法确定（骰子/可变/由 KP 裁定）时 seconds 为 null。1 轮按 10 秒计。 */
export function spellCastTime(spellRef, opts = {}) {
  const entry = typeof spellRef === 'object' && spellRef ? spellRef : resolveSpell(spellRef)
  const raw = String(entry.fields?.['施法用时'] ?? '').trim()
  const units = Math.max(1, Math.floor(Number(opts.units) || 1))
  const mp = Number(opts.mp)
  const pow = Number(opts.pow)
  const override = opts.timeMinutes
  if (override != null && String(override).trim() !== '' && Number.isFinite(Number(override))) {
    const minutes = Math.max(0, Number(override))
    return { raw, seconds: Math.round(minutes * 60), auto: true, note: `KP 裁定用时 ${minutes} 分钟`, text: `${minutes} 分钟` }
  }
  if (!raw) return { raw: '', seconds: null, auto: false, note: '该法术未标注施法用时，由 KP 裁定；裁定后可用 coc_time advance 推进。', text: '' }
  const s = raw.replace(/\s+/g, '')
  let seconds = null
  let note = ''
  let m
  if (s === '即时') seconds = 0
  else if ((m = s.match(/^(\d+)轮(以上)?$/))) { seconds = Number(m[1]) * 10; if (m[2]) note = '至少；按最低轮数计（1 轮≈10 秒）' }
  else if ((m = s.match(/^生效前需要(\d+)轮$/))) seconds = Number(m[1]) * 10
  else if ((m = s.match(/^(\d+)星期$/))) seconds = Number(m[1]) * 7 * 86400
  else if (s === '半天') seconds = 12 * 3600
  else if (/^2天准备，1轮使用$/.test(s)) { seconds = 2 * 86400; note = '按准备 2 天计（施放本身 1 轮）' }
  else if ((m = s.match(/^(\d+)天$/))) seconds = Number(m[1]) * 86400
  else if ((m = s.match(/^(\d+)\+小时$/))) { seconds = Number(m[1]) * 3600; note = '至少；按最低时长计' }
  else if ((m = s.match(/^(\d+)小时$/))) seconds = Number(m[1]) * 3600
  else if ((m = s.match(/^(\d+)\+分钟$/))) { seconds = Number(m[1]) * 60; note = '至少；按最低时长计' }
  else if (s === '1分钟，每多有一位投入魔法值的参与者，额外增加1轮时间') {
    seconds = 60 + Math.max(0, units - 1) * 10
    note = `按 ${units} 名参与者计（1 分钟 + 每多一人 +1 轮）`
  }
  else if ((m = s.match(/^(\d+)分钟$/))) seconds = Number(m[1]) * 60
  else if (s === '每1剂1轮') { seconds = units * 10; note = `按 ${units} 剂计` }
  else if (s === '每件脏器1天') { seconds = units * 86400; note = `按 ${units} 件计` }
  else if (s === '每消耗一点魔法值用时5分钟，束缚术用时1轮') {
    if (Number.isFinite(mp) && mp > 0) { seconds = mp * 300; note = `按本次消耗 ${mp} 点魔法值计（每点 5 分钟）` }
    else note = '按本次消耗的魔法值点数计算（每点 5 分钟）；请用 coc_time advance 推进'
  } else if (s === '消耗的每点POW一小时') {
    if (Number.isFinite(pow) && pow > 0) { seconds = pow * 3600; note = `按本次消耗 ${pow} 点 POW 计（每点 1 小时）` }
    else note = '按本次消耗的 POW 点数计算（每点 1 小时）；请用 coc_time advance 推进'
  }
  if (seconds != null) return { raw, seconds, auto: true, note, text: raw }
  return { raw, seconds: null, auto: false, note: '施法用时需 KP 掷骰或裁定（如 1D6+4 分钟、可变日数）；裁定后可用 coc_time advance 推进，或在重试时传 timeMinutes。', text: raw }
}

export function createMagicController() {
  return { readBook, learnSpell, relearnSpell, castSpell, setBeliever, recoverMp, powGrowth, spontaneousUse }
}
