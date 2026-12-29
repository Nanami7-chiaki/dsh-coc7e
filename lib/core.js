// core.js — CoC 7e 数据层：骰子、判定、角色卡、模组、规则书、战役记录
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { fileURLToPath } from 'node:url'
import { AsyncLocalStorage } from 'node:async_hooks'

export const PKG_ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const HOME = process.env.DSH_HOME || path.join(os.homedir(), '.dsh')
export const DATA = path.join(HOME, 'profile-data', 'coc7e')
export const DIRS = {
  sheets: path.join(DATA, 'sheets'),
  characters: path.join(DATA, 'characters'),
  modules: path.join(DATA, 'modules'),
  library: path.join(DATA, 'library'),
  campaigns: path.join(DATA, 'campaigns'),
}
export const VERSION = '0.18.6'

/*
 * 运行期暂存：守秘人工具在会话工作区（AsyncLocalStorage 标记）内执行时，
 * 游戏中的角色卡/战役/战斗/追逐先写入 <工作区>/.coc7e，一局结束后由
 * coc_save_sheet 把角色卡归档到 characters、战役记录归档到 campaigns。
 * 没有会话工作区时（侧边栏 API、离线测试）仍直接读写 profile-data/coc7e。
 */
const runWorkspace = new AsyncLocalStorage()
export function withWorkspace(cwd, fn, sessionId = null) {
  return runWorkspace.run({ cwd, sessionId: sessionId == null ? null : String(sessionId) }, fn)
}
function storeOf() {
  const s = runWorkspace.getStore()
  return s && typeof s === 'object' ? s : { cwd: s ?? null, sessionId: null }
}
export function runBase() {
  const cwd = storeOf().cwd
  return cwd ? path.join(cwd, '.coc7e') : null
}
export function sessionRoot() {
  const base = runBase()
  const sid = runSessionId()
  if (!base || !sid) return null
  return path.join(base, 'sessions', slug(sid))
}
export function runRoot() {
  return sessionRoot() ?? runBase()
}
export function runSessionId() { return storeOf().sessionId ?? null }
export function runDir(kind) {
  const root = runRoot()
  return root ? path.join(root, kind) : null
}
export function runtimeDir(kind) { return runDir(kind) ?? path.join(DATA, kind) }

/** 当前生效的战役名：优先使用本会话绑定的战役，否则 default。 */
export function currentCampaignName() {
  const s = storeOf()
  if (s.sessionId && s.cwd) {
    const bound = campaignForSession(s.cwd, s.sessionId)
    if (bound) return bound
  }
  return 'default'
}

/* ---------------- 基础 IO ---------------- */
export function ensureDirs() {
  for (const d of Object.values(DIRS)) fs.mkdirSync(d, { recursive: true })
  fs.mkdirSync(path.join(DIRS.library, 'rules'), { recursive: true })
}
export const slug = (s) => {
  const base = String(s ?? '').trim().toLowerCase().replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^[.-]+|[.-]+$/g, '').slice(0, 64).replace(/[.-]+$/g, '')
  return base || 'untitled'
}
export function readJson(file, fallback = null) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')) } catch { return fallback }
}
export function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2), 'utf8')
  fs.renameSync(tmp, file)
}
export function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, text, 'utf8')
  fs.renameSync(tmp, file)
}
export function readText(file) {
  try { return fs.readFileSync(file, 'utf8') } catch { return null }
}
export function listDir(dir) {
  try { return fs.readdirSync(dir, { withFileTypes: true }) } catch { return [] }
}

/* ---------------- 骰子 ---------------- */
export const die = (n) => 1 + Math.floor(Math.random() * n)

export function d100Detail({ bonus = 0, penalty = 0 } = {}) {
  bonus = Math.max(0, Math.min(3, Number(bonus) || 0))
  penalty = Math.max(0, Math.min(3, Number(penalty) || 0))
  // 奖励骰与惩罚骰逐颗抵消，只按净值加掷（最多 ±2 颗，符合规则书上限）。
  const net = Math.max(-2, Math.min(2, bonus - penalty))
  const units = die(10) % 10
  const tens = [die(10) % 10]
  for (let i = 0; i < Math.abs(net); i++) tens.push(die(10) % 10)
  const values = tens.map((t) => (t === 0 && units === 0 ? 100 : t * 10 + units))
  const roll = net >= 0 ? Math.min(...values) : Math.max(...values)
  return { roll, units, tens, values, bonus, penalty, net }
}

export function rollExpr(expr) {
  const src = String(expr ?? '').trim().toLowerCase()
  if (!src) throw new Error('骰子表达式为空')
  if (!/^[\d\sd+\-*()]+$/.test(src)) throw new Error(`无法识别的骰子表达式：${expr}`)
  const terms = []
  let total = 0
  for (const raw of src.split(/\s*\+\s*/)) {
    if (!raw) continue
    const m = raw.match(/^(\d*)d(\d+)$/)
    if (m) {
      const n = Math.min(200, Number(m[1]) || 1)
      const faces = Number(m[2])
      if (!(faces >= 2 && faces <= 1000)) throw new Error(`骰面无效：${raw}`)
      const rolls = Array.from({ length: n }, () => die(faces))
      const sum = rolls.reduce((a, b) => a + b, 0)
      terms.push({ term: raw, rolls, sum })
      total += sum
      continue
    }
    // 纯数字或乘法项，如 2*10
    if (!/^[\d*]+$/.test(raw)) throw new Error(`无法识别：${raw}`)
    const val = raw.split('*').map(Number).reduce((a, b) => a * b, 1)
    terms.push({ term: raw, value: val })
    total += val
  }
  const display = terms.map((t) => (t.rolls ? `${t.term}[${t.rolls.join(',')}]=${t.sum}` : String(t.value))).join(' + ')
  return { total, display, terms }
}

/* ---------------- 判定 ---------------- */
export const DIFFICULTY = { regular: '普通', hard: '困难', extreme: '极难' }
export const RESULT_RANK = { 大失败: -1, 失败: 0, 成功: 1, 困难成功: 2, 极难成功: 3, 大成功: 5 }
/** 永远不会获得技能成长标记的技能（5.11 幕间成长） */
export const NO_GROWTH_SKILLS = ['克苏鲁神话', '信用评级']

export function judge(roll, target, difficulty = 'regular') {
  const t = Math.max(0, Math.min(999, Number(target) || 0))
  const need = { regular: t, hard: Math.floor(t / 2), extreme: Math.floor(t / 5) }[difficulty] ?? t
  let result, ok
  // 大失败阈值由「本次检定需要掷出的上限」(need) 决定（5.5）：need >= 50 时仅 100 大失败；need < 50 时 96–100 都是大失败。
  if (roll <= 1) { result = '大成功'; ok = true }
  else if (need >= 50 && roll === 100) { result = '大失败'; ok = false }
  else if (need < 50 && roll >= 96) { result = '大失败'; ok = false }
  else if (roll > need) { result = '失败'; ok = false }
  else if (roll <= Math.floor(t / 5)) { result = '极难成功'; ok = true }
  else if (roll <= Math.floor(t / 2)) { result = '困难成功'; ok = true }
  else { result = '成功'; ok = true }
  return { roll, target: t, need, result, ok, rank: RESULT_RANK[result] }
}

/** 对抗检定（5.7）：双方各作一次无难度等级的技能/属性检定。返回 winner: 'A' | 'B' | null（僵局）。 */
export function opposedRoll(rollA, targetA, rollB, targetB) {
  const a = judge(rollA, targetA, 'regular')
  const b = judge(rollB, targetB, 'regular')
  let winner = null
  if (a.rank !== b.rank) winner = a.rank > b.rank ? 'A' : 'B'
  else if (a.target !== b.target) winner = a.target > b.target ? 'A' : 'B'
  return { a, b, winner, ranksEqual: a.rank === b.rank, tieBreak: a.rank === b.rank && a.target !== b.target ? 'higher-skill' : null }
}

export function parseSanLoss(spec) {
  const text = String(spec ?? '').trim()
  const parts = text.split('/')
  const one = (s) => {
    const m = String(s).trim().match(/^(\d*)[dD](\d+)(?:\+(\d+))?$/)
    if (!m) { const v = Number(s); return Number.isFinite(v) ? v : 0 }
    const n = Number(m[1] || 1)
    let sum = 0
    for (let i = 0; i < n; i++) sum += die(Number(m[2]))
    return sum + Number(m[3] || 0)
  }
  return { success: one(parts[0] ?? '0'), failure: one(parts[1] ?? parts[0] ?? '0') }
}

export function derivedNum(d, key) {
  const v = d?.[key]
  if (typeof v === 'number') return v
  if (v && typeof v === 'object') {
    const n = Number(v.current ?? v.max)
    return Number.isFinite(n) ? n : NaN
  }
  return NaN
}

export function setDerived(sheet, key, value) {
  sheet.derived = sheet.derived ?? {}
  const cur = sheet.derived[key]
  sheet.derived[key] = cur && typeof cur === 'object' ? { ...cur, current: value } : value
  return sheet
}

/* ---------------- 角色卡 ---------------- */
export const BUILTIN_SHEETS = path.join(PKG_ROOT, 'sheets')

function sheetSources() {
  const out = []
  const staged = runDir('sheets')
  if (staged) out.push({ dir: staged, source: '进行中' })
  const legacy = sessionRoot() ? path.join(runBase(), 'sheets') : null
  if (legacy && path.resolve(legacy) !== path.resolve(staged)) out.push({ dir: legacy, source: '工作区旧暂存' })
  out.push({ dir: DIRS.characters, source: '存档' })
  out.push({ dir: DIRS.sheets, source: staged ? '旧进行中' : '进行中' })
  out.push({ dir: BUILTIN_SHEETS, source: '自带' })
  return out
}

export function sheetPaths() { return sheetSources().map((s) => s.dir) }

export function findSheetFile(name) {
  const s = slug(name)
  for (const dir of sheetPaths()) {
    const f = path.join(dir, `${s}.json`)
    if (fs.existsSync(f)) return f
    // 兼容按 name 字段查找
    for (const ent of listDir(dir)) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue
      const j = readJson(path.join(dir, ent.name))
      if (j && String(j.name ?? '').trim() === String(name).trim()) return path.join(dir, ent.name)
    }
  }
  return null
}

export function listSheets() {
  const seen = new Map()
  for (const { dir, source } of sheetSources()) {
    for (const ent of listDir(dir)) {
      if (!ent.isFile() || !ent.name.endsWith('.json')) continue
      const j = readJson(path.join(dir, ent.name))
      if (!j || !j.name) continue
      if (!seen.has(j.name)) seen.set(j.name, {
        name: j.name, occupation: j.occupation ?? '', age: j.age ?? '',
        savedAt: j.savedAt ?? '', campaign: j.campaign ?? '',
        hp: j.derived?.hp?.max ?? j.derived?.hp ?? '', san: derivedNum(j.derived, 'san'), luck: derivedNum(j.derived, 'luck'),
        source,
      })
    }
  }
  return [...seen.values()].sort((a, b) => (a.source > b.source ? 1 : -1))
}

const activeFile = () => path.join(runRoot() ?? DATA, 'active.json')
export function getActive() { return readJson(activeFile(), null) }

export function setActive(name, file) {
  writeJson(activeFile(), { name, file, at: new Date().toISOString() })
}

export function loadSheet(name) {
  const staged = runDir('sheets')
  const adopt = (sheet, file, fallbackName) => {
    if (staged && path.resolve(path.dirname(file)) !== path.resolve(staged)) {
      // 首次在会话里载入长期存档/自带卡/旧暂存：复制一份进当前会话暂存，游戏中的修改只落在本会话目录
      const target = path.join(staged, `${slug(sheet?.name ?? fallbackName)}.json`)
      if (!fs.existsSync(target)) writeJson(target, sheet)
      file = target
      sheet = readJson(file)
    }
    setActive(sheet?.name ?? fallbackName, file)
    return { sheet, file }
  }
  if (name) {
    const f = findSheetFile(name)
    if (!f) return null
    return adopt(readJson(f), f, name)
  }
  const active = getActive() ?? (sessionRoot() ? readJson(path.join(runBase(), 'active.json'), null) : null)
  if (active?.file && fs.existsSync(active.file)) return adopt(readJson(active.file), active.file, active.name)
  if (active?.name) {
    const f = findSheetFile(active.name)
    if (f) return adopt(readJson(f), f, active.name)
  }
  return null
}

function isPlainObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }

function deepMergeSheet(base, patch) {
  const out = { ...(isPlainObject(base) ? base : {}) }
  for (const [k, v] of Object.entries(patch)) {
    if (Array.isArray(v)) out[k] = v.map((x) => (isPlainObject(x) ? deepMergeSheet({}, x) : x))
    else if (isPlainObject(v)) out[k] = deepMergeSheet(out[k], v)
    else out[k] = v
  }
  return out
}

function validateSheetPatch(patch) {
  if (!isPlainObject(patch)) throw new Error('角色卡 patch 必须是一个 JSON 对象。')
  for (const key of ['skills', 'attributes']) {
    if (patch[key] === undefined) continue
    if (!isPlainObject(patch[key])) throw new Error(`角色卡 patch.${key} 必须是对象，例如 {"skills":{"侦查":70}}。`)
    for (const [k, v] of Object.entries(patch[key])) {
      if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 999) throw new Error(`角色卡 patch.${key}.${k} 必须是 0–999 的数值。`)
    }
  }
  if (patch.derived !== undefined) {
    if (!isPlainObject(patch.derived)) throw new Error('角色卡 patch.derived 必须是对象，例如 {"hp":{"current":8}}。')
    for (const [k, v] of Object.entries(patch.derived)) {
      if (typeof v === 'number') { if (!Number.isFinite(v) || v < 0) throw new Error(`角色卡 patch.derived.${k} 必须是非负数值。`); continue }
      if (typeof v === 'string') continue
      if (!isPlainObject(v)) throw new Error(`角色卡 patch.derived.${k} 必须是数值或 {current,max} 对象。`)
      for (const [k2, v2] of Object.entries(v)) {
        if (typeof v2 === 'number') { if (!Number.isFinite(v2) || v2 < 0) throw new Error(`角色卡 patch.derived.${k}.${k2} 必须是非负数值。`) }
        else if (typeof v2 !== 'string') throw new Error(`角色卡 patch.derived.${k}.${k2} 必须是数值或字符串。`)
      }
    }
  }
  for (const key of ['items', 'weapons', 'growthMarks']) {
    if (patch[key] !== undefined && !Array.isArray(patch[key])) throw new Error(`角色卡 patch.${key} 必须是数组。`)
  }
  if (patch.conditions !== undefined && !isPlainObject(patch.conditions)) throw new Error('角色卡 patch.conditions 必须是对象。')
}

export function mergeSheet(sheet, patch) {
  validateSheetPatch(patch)
  return deepMergeSheet(sheet, patch)
}

export function persistSheet(sheet) {
  const f = path.join(runDir('sheets') ?? DIRS.sheets, `${slug(sheet.name)}.json`)
  writeJson(f, sheet)
  setActive(sheet.name, f)
  return f
}

export function saveSnapshot(sheet, { campaign = '', note = '' } = {}) {
  const snap = {
    ...sheet,
    savedAt: new Date().toISOString(),
    campaign,
    note,
  }
  const f = path.join(DIRS.characters, `${slug(sheet.name)}.json`)
  writeJson(f, snap)
  return f
}

export function sheetBrief(sheet) {
  return {
    name: sheet.name, occupation: sheet.occupation, age: sheet.age,
    hp: sheet.derived?.hp, san: derivedNum(sheet.derived, 'san'),
    luck: derivedNum(sheet.derived, 'luck'), skills: Object.keys(sheet.skills ?? {}).length,
    growthMarks: Array.isArray(sheet.growthMarks) ? sheet.growthMarks : [],
  }
}

/* ---------------- 模组 ---------------- */
export function listModules() {
  const out = []
  for (const ent of listDir(DIRS.modules)) {
    if (!ent.isDirectory()) continue
    const meta = readJson(path.join(DIRS.modules, ent.name, 'module.json'))
    if (!meta) continue
    const md = path.join(DIRS.modules, ent.name, 'module.md')
    const ai = meta.aiSplit && typeof meta.aiSplit === 'object' ? meta.aiSplit : null
    const rv = meta.review && typeof meta.review === 'object' ? meta.review : null
    const ms = meta.mapScan && typeof meta.mapScan === 'object' ? meta.mapScan : null
    const reviewedList = Array.isArray(rv?.reviewedParts) ? rv.reviewedParts : []
    const totalParts = Array.isArray(ai?.parts) ? ai.parts.length : (meta.parts?.count ?? 0)
    out.push({
      id: meta.id ?? ent.name, title: meta.title ?? ent.name, system: meta.system ?? 'coc7e',
      acts: meta.acts ?? [], importedAt: meta.importedAt ?? '',
      bytes: fs.existsSync(md) ? fs.statSync(md).size : 0,
      pages: meta.source?.pages ?? 0,
      sourceKind: meta.source?.kind ?? 'text',
      parts: meta.parts?.count ?? 0,
      splitMode: meta.parts?.mode ?? (meta.parts?.count ? 'fixed' : 'none'),
      hasIndex: fs.existsSync(path.join(DIRS.modules, ent.name, 'index.md')),
      hasKp: fs.existsSync(path.join(DIRS.modules, ent.name, 'kp.md')),
      aiSplit: ai ? {
        status: ai.status ?? '',
        error: ai.error ?? '',
        sessionId: ai.sessionId ?? '',
        startedAt: ai.startedAt ?? '',
        finishedAt: ai.finishedAt ?? '',
        parts: Array.isArray(ai.parts) ? ai.parts.length : 0,
        indexWritten: !!ai.indexWritten,
      } : null,
      review: rv ? {
        status: rv.status ?? '',
        error: rv.error ?? '',
        sessionId: rv.sessionId ?? '',
        startedAt: rv.startedAt ?? '',
        finishedAt: rv.finishedAt ?? '',
        reviewed: reviewedList.filter((x) => x !== 'index').length,
        total: totalParts,
        indexReviewed: reviewedList.includes('index'),
        changes: Array.isArray(rv.changes) ? rv.changes.length : 0,
        summary: rv.summary ?? '',
        hasReport: fs.existsSync(path.join(DIRS.modules, ent.name, 'review', 'report.md')),
      } : null,
      mapScan: ms ? {
        status: ms.status ?? '', error: ms.error ?? '', note: ms.note ?? '', sessionId: ms.sessionId ?? '',
        startedAt: ms.startedAt ?? '', finishedAt: ms.finishedAt ?? '',
        candidates: ms.candidates ?? 0, totalFound: ms.totalFound ?? 0, maps: ms.maps ?? 0, skipped: ms.skipped ?? 0, omitted: ms.omitted ?? 0,
        pageFrom: ms.pageFrom ?? 0, pageTo: ms.pageTo ?? 0, totalPages: ms.totalPages ?? 0, truncated: !!ms.truncated,
      } : null,
    })
  }
  return out.sort((a, b) => (a.importedAt < b.importedAt ? 1 : -1))
}

export function guessActs(text, title = '') {
  const acts = []
  const skip = new Set([String(title).trim()])
  for (const line of String(text).split(/\r?\n/)) {
    const m = line.match(/^\s{0,3}#{1,2}\s+(.{2,60})$/)
    if (!m) continue
    const t = m[1].trim()
    if (!t || skip.has(t)) continue
    if (/^第\s*\d+\s*页$/.test(t)) continue // PDF 页码标记不算分幕
    acts.push({ id: `act${acts.length + 1}`, title: t })
  }
  return acts.slice(0, 16)
}

export function importModule({ title, text, system = 'coc7e', id, source, autoSplit = true, pagesPerPart, charsPerPart }) {
  if (!title || !String(title).trim()) throw new Error('缺少模组标题')
  if (!text || !String(text).trim()) throw new Error('缺少模组正文')
  const base = slug(id || title)
  let mid = base
  let n = 2
  while (fs.existsSync(path.join(DIRS.modules, mid))) mid = `${base}-${n++}`
  const dir = path.join(DIRS.modules, mid)
  const acts = guessActs(text, title)
  writeText(path.join(dir, 'module.md'), String(text))
  writeJson(path.join(dir, 'module.json'), {
    id: mid, title: String(title).trim(), system, acts,
    importedAt: new Date().toISOString(),
    source: { bytes: Buffer.byteLength(String(text)), ...(source || {}) },
  })
  let parts = 0
  let splitError = ''
  if (autoSplit) {
    try {
      const r = moduleSplit(mid, { pagesPerPart, charsPerPart, force: true })
      parts = r.parts.length
    } catch (err) {
      splitError = err?.message ?? String(err) // 切分失败不影响导入
    }
  }
  return { id: mid, title, acts, parts, index: parts ? 'index.md' : '', splitError }
}

export function getModule(id) {
  const dir = path.join(DIRS.modules, slug(id))
  const meta = readJson(path.join(dir, 'module.json'))
  if (!meta) return null
  return {
    ...meta,
    text: readText(path.join(dir, 'module.md')) ?? '',
    kp: readText(path.join(dir, 'kp.md')) ?? '',
    player: readText(path.join(dir, 'player.md')) ?? '',
  }
}

export function deleteModule(id) {
  const raw = String(id ?? '').trim()
  if (!raw || raw === '.' || raw === '..') throw new Error(`非法模组名：${id}`)
  const base = path.resolve(DIRS.modules)
  const dir = path.resolve(base, slug(id))
  if (!dir.startsWith(base + path.sep)) throw new Error(`非法模组名：${id}`)
  if (!fs.existsSync(dir)) throw new Error(`模组不存在：${id}`)
  fs.rmSync(dir, { recursive: true, force: true })
}

/* ------- 长模组：分块 / 检索 / 分卷保存（给 coc_module 用） ------- */

/** 把模组正文切成带标签的块：有「## 第 n 页」就按页，否则按 ~1500 字段落。 */
export function moduleBlocks(text) {
  const body = String(text ?? '')
  const marks = [...body.matchAll(/^##\s*第\s*(\d+)\s*页\s*$/gm)]
  if (marks.length) {
    return marks.map((m, i) => {
      const start = m.index + m[0].length
      const end = i + 1 < marks.length ? marks[i + 1].index : body.length
      return { label: `第 ${m[1]} 页`, page: Number(m[1]), text: body.slice(start, end).trim() }
    })
  }
  const blocks = []
  let buf = ''
  for (const line of body.split(/\r?\n/)) {
    buf += line + '\n'
    if (buf.length > 1500) { blocks.push(buf.trim()); buf = '' }
  }
  if (buf.trim()) blocks.push(buf.trim())
  return blocks.map((t, i) => ({ label: `第 ${i + 1} 段`, page: 0, text: t }))
}

/** 关键词检索：按块计分（命中词种数 + 次数），返回上下文片段。 */
export function moduleSearch(id, query, { maxHits = 8, width = 300 } = {}) {
  const m = getModule(id)
  if (!m) throw new Error(`模组不存在：${id}`)
  const terms = String(query ?? '').toLowerCase().split(/\s+/).map((s) => s.trim()).filter(Boolean)
  const blocks = moduleBlocks(m.text)
  if (!terms.length) return { total: blocks.length, hits: [] }
  const hits = []
  blocks.forEach((b, idx) => {
    const low = b.text.toLowerCase()
    let score = 0
    for (const t of terms) {
      const n = low.split(t).length - 1
      if (n > 0) score += 1 + Math.min(n, 5)
    }
    if (!score) return
    const pos = low.indexOf(terms[0])
    const from = Math.max(0, pos - width)
    const snippet = b.text.slice(from, from + width * 2).replace(/\s+/g, ' ')
    hits.push({ index: idx, label: b.label, page: b.page, score, snippet })
  })
  hits.sort((a, b) => b.score - a.score)
  return { total: blocks.length, hits: hits.slice(0, maxHits) }
}

/** 把模组切成可单独喂给 KP 的分卷文件（parts/part-01.md …），并写一份索引。 */
export function moduleSplit(id, { pagesPerPart = 25, charsPerPart = 12000, force = false } = {}) {
  const m = getModule(id)
  if (!m) throw new Error(`模组不存在：${id}`)
  const dir = path.join(DIRS.modules, slug(id))
  const outDir = path.join(dir, 'parts')
  const perPages = Math.max(1, Math.min(100, Number(pagesPerPart) || 25))
  const perChars = Math.max(2000, Math.min(40000, Number(charsPerPart) || 12000))
  const meta = readJson(path.join(dir, 'module.json')) ?? {}
  if (!force && meta.parts?.count) {
    return { existed: true, parts: listParts(id).map((p) => p.id), index: 'index.md', dir: outDir }
  }
  const blocks = moduleBlocks(m.text)
  const byPage = blocks.some((b) => b.page)
  const groups = []
  if (byPage) {
    let cur = null
    for (const b of blocks) {
      if (!b.page) continue
      if (!cur || b.page - cur.startPage >= perPages) {
        cur = { startPage: b.page, endPage: b.page, blocks: [] }
        groups.push(cur)
      }
      cur.endPage = Math.max(cur.endPage, b.page)
      cur.blocks.push(b)
    }
  } else {
    let cur = { chars: 0, blocks: [] }
    for (const b of blocks) {
      cur.blocks.push(b)
      cur.chars += b.text.length
      if (cur.chars >= perChars) { groups.push(cur); cur = { chars: 0, blocks: [] } }
    }
    if (cur.blocks.length) groups.push(cur)
  }
  fs.rmSync(outDir, { recursive: true, force: true })
  fs.mkdirSync(outDir, { recursive: true })
  const parts = []
  groups.forEach((g, i) => {
    const name = `part-${String(i + 1).padStart(2, '0')}.md`
    const range = g.startPage ? `第 ${g.startPage}–${g.endPage} 页` : `第 ${i + 1} 卷`
    const text = [`# ${m.title} · ${range}`, '', ...g.blocks.map((b) => `## ${b.label}\n\n${b.text}`)].join('\n\n')
    writeText(path.join(outDir, name), text)
    const firstLine = (g.blocks[0]?.text ?? '').replace(/\s+/g, ' ').slice(0, 40)
    parts.push({ id: name.replace(/\.md$/, ''), file: `parts/${name}`, range, chars: text.length, pages: g.endPage ? [g.startPage, g.endPage] : null, firstLine })
  })
  const src = meta.source ?? {}
  const index = [
    `# ${m.title} · 目录索引`,
    '',
    `- 模组 id：\`${m.id}\``,
    `- 来源：${src.kind === 'pdf' ? `PDF ${src.pages ?? '?'} 页` : '文本'}，原文 ${m.text.length} 字`,
    `- 切分：${byPage ? `每 ${perPages} 页一卷` : `每卷约 ${perChars} 字`}，共 ${parts.length} 卷`,
    `- 导入时间：${meta.importedAt ?? ''}`,
    '',
    '## 分卷',
    '',
    '| 卷 | 起止 | 字数 | 开头 |',
    '|---|---|---|---|',
    ...parts.map((p) => `| [${p.id}](parts/${p.id}.md) | ${p.range} | ${p.chars} | ${p.firstLine.replace(/\|/g, '｜')} |`),
    '',
    ...(m.acts?.length ? ['## 分幕', '', ...m.acts.map((a) => `- ${a.title}`), ''] : []),
    '## 怎么用（KP）',
    '',
    '1. 先读这份索引，确认这团要用的部分在哪一卷；',
    '2. `coc_module { action: "readPart", id: "' + m.id + '", part: "part-01", from: 0, max: 12000 }` 按卷读，超长会提示续读位置；',
    '3. 找具体人名/地点/物品用 `coc_module { action: "search", id: "' + m.id + '", query: "关键词" }`；',
    '4. 跑完一幕，用 `coc_module { action: "write", id: "' + m.id + '", name: "act-01.card", text: "..." }` 存精读卡片，续团只读卡片。',
    '',
    '原文全文仍在 `module.md`，需要逐字核对时再读。',
  ].join('\n')
  writeText(path.join(dir, 'index.md'), index)
  const nextMeta = {
    ...meta,
    parts: { count: parts.length, mode: 'fixed', byPage, pagesPerPart: perPages, charsPerPart: perChars, createdAt: new Date().toISOString(), index: 'index.md' },
  }
  writeJson(path.join(dir, 'module.json'), nextMeta)
  return { existed: false, parts: parts.map((p) => p.id), index: 'index.md', dir: outDir }
}

export function listParts(id) {
  const dir = path.join(DIRS.modules, slug(id), 'parts')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const st = fs.statSync(path.join(dir, f))
    return { id: f.replace(/\.md$/, ''), bytes: st.size }
  })
}

export function readPart(id, part) {
  const name = String(part ?? '').replace(/[^a-z0-9-]/gi, '')
  if (!name) throw new Error('缺少卷名')
  const p = path.join(DIRS.modules, slug(id), 'parts', `${name}.md`)
  if (!fs.existsSync(p)) throw new Error(`没有这一卷：${name}`)
  return readText(p) ?? ''
}

/** 写/读模组笔记（KP 精读后的结构化整理，如 act-01.card.md）。 */
export function writeModuleNote(id, name, text) {
  const dir = path.join(DIRS.modules, slug(id))
  if (!readJson(path.join(dir, 'module.json'))) throw new Error(`模组不存在：${id}`)
  const safe = String(name ?? '').trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 60)
  if (!safe) throw new Error('缺少笔记名')
  const rel = `notes/${safe}.md`
  writeText(path.join(dir, rel), String(text ?? ''))
  return { file: rel, bytes: Buffer.byteLength(String(text ?? '')) }
}

export function listNotes(id) {
  const dir = path.join(DIRS.modules, slug(id), 'notes')
  if (!fs.existsSync(dir)) return []
  return fs.readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => {
    const st = fs.statSync(path.join(dir, f))
    return { name: f.replace(/\.md$/, ''), file: `notes/${f}`, bytes: st.size, updated: st.mtime.toISOString() }
  })
}

export function readNote(id, name) {
  const safe = String(name ?? '').trim().replace(/[\\/:*?"<>|]/g, '-').slice(0, 60)
  const p = path.join(DIRS.modules, slug(id), 'notes', `${safe}.md`)
  if (!fs.existsSync(p)) throw new Error(`没有这份笔记：${safe}`)
  return readText(p) ?? ''
}

/* ---------------- 规则书 / 知识库 ---------------- */
export const LIB_KINDS = {
  rules: '规则书', mythos: '神话典籍', spells: '法术', creatures: '怪物与生物',
  beasts: '野兽', gods: '神话诸神', items: '外星科技与造物', books: '书籍与文献',
}

export function listLibrary(kind) {
  const out = []
  const kinds = kind ? [kind] : Object.keys(LIB_KINDS)
  for (const k of kinds) {
    for (const ent of listDir(path.join(DIRS.library, k))) {
      if (!ent.isFile()) continue
      const ext = path.extname(ent.name).toLowerCase()
      if (!['.md', '.txt', '.json'].includes(ext)) continue
      const full = path.join(DIRS.library, k, ent.name)
      out.push({
        kind: k, id: ent.name.replace(/\.[^.]+$/, ''), ext: ext.slice(1),
        bytes: fs.statSync(full).size, title: (readJson(path.join(DIRS.library, k, ent.name.replace(/\.[^.]+$/, '') + '.json'))?.title) ?? ent.name.replace(/\.[^.]+$/, ''),
      })
    }
  }
  return out
}

export function importLibrary({ kind, title, text, ext = 'md' }) {
  const k = LIB_KINDS[kind] ? kind : 'books'
  if (!text) throw new Error('内容为空')
  const id = slug(title || `${k}-${Date.now()}`)
  const e = String(ext).toLowerCase() === 'txt' ? 'txt' : 'md'
  writeText(path.join(DIRS.library, k, `${id}.${e}`), String(text))
  writeJson(path.join(DIRS.library, k, `${id}.json`), { title: String(title ?? id), kind: k, importedAt: new Date().toISOString(), ext: e })
  return { kind: k, id, ext: e }
}

export function getLibrary(kind, id) {
  const k = LIB_KINDS[kind] ? kind : 'books'
  for (const ext of ['md', 'txt']) {
    const t = readText(path.join(DIRS.library, k, `${slug(id)}.${ext}`))
    if (t !== null) return { kind: k, id: slug(id), ext, text: t, meta: readJson(path.join(DIRS.library, k, `${slug(id)}.json`), {}) }
  }
  return null
}

/* ---------------- 战役记录 ---------------- */
export function campaignFile(name) { return path.join(runtimeDir('campaigns'), `${slug(name || 'default')}.json`) }
export function getCampaign(name = 'default') {
  const empty = { campaign: name, acts: [], scene: '', events: [], flags: {}, clues: [] }
  const base = runBase()
  if (base) {
    const own = readJson(campaignFile(name), null)
    if (own) return own
    // 本会话暂存没有该战役：先读旧的工作区暂存（旧版本/侧边栏遗留），再读本地存档作为继续游戏的起点
    if (sessionRoot()) {
      const legacy = readJson(path.join(base, 'campaigns', `${slug(name || 'default')}.json`), null)
      if (legacy) return legacy
    }
    return readJson(path.join(DIRS.campaigns, `${slug(name || 'default')}.json`), empty)
  }
  return readJson(campaignFile(name), empty)
}
export function saveCampaign(camp) {
  writeJson(campaignFile(camp.campaign), camp)
  try { bindSessionCampaign(camp.campaign) } catch {}
}

/** 记录「当前会话 → 战役名」的绑定（写在工作区 .coc7e/session-campaigns.json），供自动状态卡注入查找。 */
export function bindSessionCampaign(campaign) {
  const sid = runSessionId()
  const base = runBase()
  if (!sid || !base) return false
  const name = String(campaign ?? '').trim() || 'default'
  const file = path.join(base, 'session-campaigns.json')
  let map = {}
  try { map = JSON.parse(fs.readFileSync(file, 'utf8')) ?? {} } catch { map = {} }
  if (map[sid] === name) return true
  map[sid] = name
  fs.mkdirSync(base, { recursive: true })
  fs.writeFileSync(file, JSON.stringify(map, null, 2))
  return true
}

/** 读取工作区里「会话 → 战役名」的绑定（自动状态卡注入用）。 */
export function campaignForSession(cwd, sessionId) {
  if (!cwd || !sessionId) return null
  try {
    const map = JSON.parse(fs.readFileSync(path.join(cwd, '.coc7e', 'session-campaigns.json'), 'utf8'))
    return typeof map?.[String(sessionId)] === 'string' ? map[String(sessionId)] : null
  } catch {
    return null
  }
}

/** 把工作区暂存的本局全部战役记录归档到 profile-data/coc7e/campaigns，返回写入的文件列表。 */
export function archiveCampaigns() {
  const staged = runDir('campaigns')
  if (!staged) return []
  const out = []
  for (const ent of listDir(staged)) {
    if (!ent.isFile() || !ent.name.endsWith('.json')) continue
    const camp = readJson(path.join(staged, ent.name), null)
    if (!camp) continue
    const dst = path.join(DIRS.campaigns, ent.name)
    writeJson(dst, camp)
    out.push(dst)
  }
  return out
}
