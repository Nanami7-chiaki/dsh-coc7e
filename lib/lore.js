// lore.js — CoC 7e 规则书知识库（第 11–14 章）：书、法术、神话造物、怪物与野兽、诸神
// 数据来自 data/lore/*.json（由规则书 PDF 抽取生成），启动后首次访问时加载并缓存。
import fs from 'node:fs'
import path from 'node:path'
import { PKG_ROOT } from './core.js'

export const LORE_DIR = path.join(PKG_ROOT, 'data', 'lore')

export const LORE_CATS = {
  books: { label: '书（神话典籍与神秘学书籍）', aliases: ['书', '书籍', '典籍', '神话典籍', '神秘学书籍'] },
  spells: { label: '法术', aliases: ['法术', '咒文', '魔法'] },
  artifacts: { label: '神话造物（外星科技与造物）', aliases: ['造物', '神话造物', '神器', '外星科技', '外星造物', '物品'] },
  creatures: { label: '怪物与野兽（神话生物、经典妖魔、野兽）', aliases: ['怪物', '野兽', '生物', '怪物与野兽', '神话生物'] },
  gods: { label: '神话诸神（旧日支配者、外神、旧神）', aliases: ['神', '诸神', '神明', '神祇', '神话诸神', '旧日支配者'] },
}

let cache = null

function norm(s) {
  return String(s ?? '').toLowerCase().replace(/[《》「」『』〈〉\s·・\-—]/g, '')
}

function load() {
  if (cache) return cache
  const all = []
  const byId = new Map()
  const counts = {}
  for (const cat of Object.keys(LORE_CATS)) {
    let doc
    try { doc = JSON.parse(fs.readFileSync(path.join(LORE_DIR, cat + '.json'), 'utf8')) } catch { doc = { entries: [] } }
    counts[cat] = doc.entries?.length ?? 0
    for (const e of doc.entries ?? []) {
      const item = { ...e, category: cat }
      item._normName = norm(e.name)
      item._normAlias = (e.alias ?? []).map(norm)
      item._normText = norm(e.text)
      all.push(item)
      byId.set(e.id, item)
    }
  }
  cache = { all, byId, counts }
  return cache
}

export function resolveCategory(category) {
  const k = String(category ?? '').trim()
  if (!k) return null
  if (LORE_CATS[k]) return k
  for (const [id, info] of Object.entries(LORE_CATS)) {
    if (info.aliases.includes(k)) return id
  }
  return undefined
}

export function loreStats() {
  const { counts } = load()
  return Object.entries(LORE_CATS).map(([id, info]) => ({ id, label: info.label, count: counts[id] ?? 0 }))
}

function brief(e, extra) {
  return {
    id: e.id, name: e.name, category: e.category,
    label: LORE_CATS[e.category]?.label ?? e.category,
    page: e.page ?? null,
    summary: String(e.summary ?? e.text ?? '').replace(/\s+/g, ' ').slice(0, 90) + (extra ? `（匹配分 ${extra}）` : ''),
  }
}

function countOccurrences(hay, needle) {
  if (!needle) return 0
  let n = 0, i = 0
  for (;;) {
    const k = hay.indexOf(needle, i)
    if (k < 0) break
    n++; i = k + needle.length
  }
  return n
}

/** 关键词搜索：多个词以空格/逗号分隔，要求每个词都出现在 名称/别名/正文 中。 */
export function searchLore({ query = '', category = '', limit = 12, offset = 0 } = {}) {
  const cat = resolveCategory(category)
  if (cat === undefined) return { error: `未知分类：${category}。可用分类：${Object.entries(LORE_CATS).map(([k, v]) => `${k}（${v.label}）`).join('、')}` }
  const { all } = load()
  const base = cat ? all.filter((e) => e.category === cat) : all
  const raw = String(query ?? '').trim()
  const tokens = raw.split(/[\s，,、;；]+/).map(norm).filter(Boolean)
  const lim = Math.max(1, Math.min(50, Number(limit) || 12))
  const off = Math.max(0, Number(offset) || 0)
  if (!tokens.length) {
    const items = base.slice(off, off + lim).map((e) => brief(e))
    return { total: base.length, offset: off, items, category: cat }
  }
  const scored = []
  for (const e of base) {
    let score = 0
    let ok = true
    for (const t of tokens) {
      let s = 0
      if (e._normName === t) s = 300
      else if (e._normName.startsWith(t)) s = 120
      else if (e._normName.includes(t)) s = 80
      else if (e._normAlias.some((a) => a === t)) s = 100
      else if (e._normAlias.some((a) => a.includes(t))) s = 60
      if (!s) {
        const c = countOccurrences(e._normText, t)
        if (c > 0) {
          s = 20 + Math.min(15, c)
          if (norm(e.summary).includes(t)) s += 10
          if (e._normAlias.some((a) => a.includes(t))) s += 20
          else if (e._normAlias.length) {
            const al = (e.alias ?? []).join(' ')
            if (al.includes(raw)) s += 10
          }
        }
      }
      if (!s) { ok = false; break }
      score += s
    }
    if (ok) scored.push([score, e])
  }
  scored.sort((a, b) => b[0] - a[0] || a[1].id.localeCompare(b[1].id))
  return {
    total: scored.length, offset: off, category: cat,
    items: scored.slice(off, off + lim).map(([s, e]) => brief(e, s)),
  }
}

/** 按 id 或名称取条目；名称支持精确、别名、包含，多命中时返回候选。 */
export function getLore({ id = '', name = '', category = '' } = {}) {
  const { all, byId } = load()
  const idq = String(id ?? '').trim()
  if (idq) {
    const e = byId.get(idq) ?? [...byId.values()].find((x) => x.id.toLowerCase() === idq.toLowerCase())
    if (!e) return { error: `找不到条目编号「${idq}」` }
    return { entry: e }
  }
  const raw = String(name ?? '').trim()
  if (!raw) return { error: '需要提供 id 或 name' }
  const cat = resolveCategory(category)
  if (cat === undefined) return { error: `未知分类：${category}` }
  const candidates = cat ? all.filter((e) => e.category === cat) : all
  const n = norm(raw)
  const n2 = n.replace(/^(法术|书籍|怪物|诸神|神话|造物|书)/, '')
  const exact = candidates.filter((e) => e._normName === n || norm(e.name_raw) === n || (e.name_raw && norm(e.name_raw) === n) || e._normAlias.some((a) => a === n) || (n2 && (e._normName === n2 || e._normAlias.some((a) => a === n2))))
  let matches = exact
  if (!matches.length) matches = candidates.filter((e) => e._normName.includes(n) || e._normAlias.some((a) => a.includes(n)) || (n2.length >= 2 && (e._normName.includes(n2) || e._normAlias.some((a) => a.includes(n2)))))
  if (!matches.length) {
    const sug = searchLore({ query: raw, category: cat || '', limit: 5 })
    return { error: `未找到条目「${raw}」`, suggestions: sug.items ?? [] }
  }
  if (matches.length === 1) return { entry: matches[0] }
  const starts = matches.filter((e) => e._normName.startsWith(n) || e._normAlias.some((a) => a.startsWith(n)))
  const list = starts.length ? [...starts, ...matches.filter((e) => !starts.includes(e))] : matches
  if (list.length === 1) return { entry: list[0] }
  return {
    ambiguous: true,
    message: `「${raw}」匹配到 ${list.length} 个条目，请用更精确的名称或 id`,
    candidates: list.slice(0, 15).map((e) => ({ id: e.id, name: e.name, category: e.category, label: LORE_CATS[e.category]?.label ?? e.category })),
  }
}

/** 把条目格式化为 KP 可读文本。 */
export function formatLoreEntry(e) {
  const label = LORE_CATS[e.category]?.label ?? e.category
  const out = []
  out.push(`【${e.name}】`)
  out.push(`编号：${e.id} ｜ 分类：${label} ｜ 规则书页码：${e.page ?? '—'}`)
  if (e.statTitle && e.statTitle !== e.name) out.push(`属性表名称：${e.statTitle}`)
  if (e.group) out.push(`类别：${e.group}`)
  if (e.meta) out.push(`基本信息：${e.meta}`)
  if (e.usage) out.push(`使用者：${e.usage}`)
  if (e.sectionName) out.push(`小节：${e.sectionName}`)
  if (Array.isArray(e.alias) && e.alias.length) out.push(`别名：${e.alias.join('、')}`)
  const fields = e.fields ?? {}
  const keys = Object.keys(fields)
  if (keys.length) {
    out.push('—— 数据 ——')
    for (const k of keys) out.push(`${k}：${fields[k]}`)
  }
  if (e.isGroup) out.push('（这是大类条目，具体子法术/子条目可用 coc_lore 按名称搜索。）')
  out.push('—— 正文 ——')
  out.push(String(e.text ?? '').trim())
  return out.join('\n')
}

export function formatLoreList(res, title = '') {
  if (res.error) return res.error
  const lines = []
  const head = title || (res.category ? LORE_CATS[res.category]?.label : '全部知识库')
  lines.push(`## ${head}（共 ${res.total} 条，显示 ${res.items.length} 条${res.offset ? `，偏移 ${res.offset}` : ''}）`)
  if (!res.items.length) {
    lines.push('没有匹配的条目。可换关键词，或省略 query 浏览该分类。')
  } else {
    for (const it of res.items) {
      lines.push(`- [${it.id}] ${it.name}（${LORE_CATS[it.category]?.label ?? it.category}，p.${it.page ?? '—'}）`)
      if (it.summary) lines.push(`  ${it.summary}`)
    }
  }
  lines.push('提示：用 coc_lore_get（id 或 name）读取完整正文与数据。')
  return lines.join('\n')
}
