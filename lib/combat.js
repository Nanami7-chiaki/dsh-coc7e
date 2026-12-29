// combat.js — CoC 7e 第六章战斗：战斗状态、先攻、近战/射击、战技、全自动、伤害与治疗
// 规则依据：keeper rulebook 第六章（PDF 86–110）。数据存放 DATA/combats/<campaign>.json。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import * as TB from './tables.js'
import * as TM from './time.js'


export const CONDITION_LABELS = {
  prone: '倒地', unconscious: '昏迷', dying: '濒死', stabilized: '濒死已稳定', dead: '死亡',
  majorWound: '重伤', firstAidUsed: '已急救', suppressed: '被压制', disarmed: '被缴械',
  stunned: '眩晕', grappled: '被抓住',
}
export function conditionLabel(k) { return CONDITION_LABELS[k] ?? k }
export function conditionText(conds) {
  const ks = Object.entries(conds ?? {}).filter(([, v]) => v).map(([k]) => conditionLabel(k))
  return ks.length ? ks.join('、') : '无'
}

/* ---------------- 基础工具 ---------------- */
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }
const int = (v, d = 0) => Math.floor(num(v, d))
const clamp = (v, a, b) => Math.max(a, Math.min(b, v))
const normText = (s) => String(s ?? '').toLowerCase().replace(/[\s，,。；;：:（）()《》「」『』·・\-—–_/\\]/g, '')
const joinNum = (pieces) => pieces.join('')

function cleanConditions(c) {
  const out = {}
  for (const [k, v] of Object.entries(c ?? {})) {
    if (v === false || v === null || v === undefined || v === 0 || v === '') continue
    out[k] = v
  }
  return out
}

/* ---------------- 伤害加值 / 体格表（表 I） ---------------- */
export function dbBuildFromTotal(total) {
  const t = num(total, 0)
  if (t <= 64) return { db: '-2', build: -2 }
  if (t <= 84) return { db: '-1', build: -1 }
  if (t <= 124) return { db: '0', build: 0 }
  if (t <= 164) return { db: '+1D4', build: 1 }
  if (t <= 204) return { db: '+1D6', build: 2 }
  if (t <= 284) return { db: '+2D6', build: 3 }
  if (t <= 364) return { db: '+3D6', build: 4 }
  if (t <= 444) return { db: '+4D6', build: 5 }
  if (t <= 524) return { db: '+5D6', build: 6 }
  const extra = Math.ceil((t - 524) / 80)
  return { db: `+${5 + extra}D6`, build: 6 + extra }
}

/* ---------------- 伤害表达式 ---------------- */
export function splitDamageBands(expr) {
  const raw = String(expr ?? '').trim()
  if (!raw) return { bands: [], raw }
  const parts = raw.split('/').map((s) => s.trim()).filter(Boolean)
  const bands = []
  for (const [i, part] of parts.entries()) {
    const rangeOnly = /[码米]/.test(part) && !/\d+\s*[dD]\s*\d+/.test(part)
    if (rangeOnly) { if (i > 0) break; else continue }
    if (/(?:\d+\s*[dD]\s*\d+)|DB|半|^[0-9]+$/.test(part)) bands.push(part)
    else if (i > 0) break
  }
  return { bands, raw }
}

const DAMAGE_STATUS_WORDS = /燃烧|眩晕|晕眩/g
export function damageStatuses(expr) {
  return [...new Set(String(expr ?? '').match(DAMAGE_STATUS_WORDS) ?? [])]
}

export function parseDamageTokens(part) {
  const src = String(part ?? '').toUpperCase().replace(/＋/g, '+').replace(/[－—–]/g, '-').replace(/\s+/g, '')
    .replace(/[+\-]?(?:燃烧|眩晕|晕眩)\*?/g, '')
  const tokens = []
  const re = /([+-]?)(半DB|DB|\d*D\d+|\d+)/g
  const residual = src.replace(re, (_all, sign, body) => { tokens.push(tokenFrom(sign, body)); return '' })
  if (/[A-Z0-9+\-]/.test(residual)) throw new Error(`无法解析伤害表达式：${part}`)
  return tokens
}

function tokenFrom(sign, body) {
  const s = sign === '-' ? -1 : 1
  if (body === 'DB') return { kind: 'db', half: false, sign: s }
  if (body === '半DB') return { kind: 'db', half: true, sign: s }
  if (body.includes('D')) {
    const [a, b] = body.split('D')
    return { kind: 'dice', n: Math.max(1, Number(a) || 1), sides: Math.max(2, Number(b) || 6), sign: s }
  }
  return { kind: 'flat', value: Number(body), sign: s }
}

function dbTokensToTerms(db) {
  const raw = String(db ?? '').trim()
  if (!raw || /^[+-]?0$/.test(raw)) return []
  const toks = parseDamageTokens(raw)
  return toks.filter((t) => t.kind !== 'db').map((t) => ({ ...t }))
}

function halfTerms(terms) {
  const out = []
  for (const t of terms) {
    if (t.kind === 'flat') {
      const v = Math.floor(t.value / 2)
      if (v > 0) out.push({ kind: 'flat', value: v, sign: t.sign })
    } else if (t.n % 2 === 0) {
      out.push({ kind: 'dice', n: t.n / 2, sides: t.sides, sign: t.sign })
    } else if (t.n === 1) {
      out.push({ kind: 'dice', n: 1, sides: Math.max(2, Math.floor(t.sides / 2)), sign: t.sign })
    } else {
      out.push({ kind: 'dice', n: Math.floor(t.n / 2), sides: t.sides, sign: t.sign })
      out.push({ kind: 'dice', n: 1, sides: Math.max(2, Math.floor(t.sides / 2)), sign: t.sign })
    }
  }
  return out
}

function expandDamageTokens(tokens, db) {
  const dbTerms = dbTokensToTerms(db)
  const dbHalf = halfTerms(dbTerms)
  const terms = []
  for (const t of tokens) {
    if (t.kind === 'db') {
      for (const d of (t.half ? dbHalf : dbTerms)) terms.push({ ...d, sign: d.sign * t.sign })
    } else {
      terms.push({ ...t })
    }
  }
  return terms
}

function maxOfTerms(terms) {
  return terms.reduce((acc, t) => acc + (t.kind === 'flat' ? t.sign * t.value : t.sign * (t.sign > 0 ? t.n * t.sides : t.n)), 0)
}

function rollTerms(terms) {
  let total = 0
  let max = 0
  const pieces = []
  for (const t of terms) {
    if (t.kind === 'flat') {
      total += t.sign * t.value
      if (t.sign > 0) max += t.value
      const txt = `${t.value}`
      pieces.push(t.sign < 0 ? `-${txt}` : (pieces.length ? `+${txt}` : txt))
    } else {
      const rolls = Array.from({ length: t.n }, () => C.die(t.sides))
      const sum = rolls.reduce((a, b) => a + b, 0)
      total += t.sign * sum
      if (t.sign > 0) max += t.n * t.sides
      const txt = `${t.n}D${t.sides}[${rolls.join(',')}]`
      pieces.push(t.sign < 0 ? `-${txt}` : (pieces.length ? `+${txt}` : txt))
    }
  }
  return { total, max, pieces: joinNum(pieces) }
}

/**
 * 投掷伤害表达式。
 * opts: { db, extreme, penetrating, distance, baseRange }
 * - extreme=true 非贯穿：全部伤害骰取最大值；extreme=true 且 penetrating=true：满值 + 再掷一次伤害骰。
 * - 多项伤害（如霰弹枪 2D6/1D6/1D3）按距离选档。
 */
export function rollDamage(expr, opts = {}) {
  const raw = String(expr ?? '').trim()
  if (!raw) throw new Error('伤害表达式为空')
  const { bands } = splitDamageBands(raw)
  const list = bands.length ? bands : [raw]
  const distance = opts.distance != null && Number.isFinite(Number(opts.distance)) ? Number(opts.distance) : null
  const baseRange = opts.baseRange != null && Number.isFinite(Number(opts.baseRange)) ? Number(opts.baseRange) : null
  let bandIndex = 0
  if (list.length > 1 && distance !== null && baseRange !== null && baseRange > 0) {
    if (distance <= baseRange) bandIndex = 0
    else if (distance <= baseRange * 2) bandIndex = Math.min(1, list.length - 1)
    else bandIndex = Math.min(2, list.length - 1)
  }
  const band = list[bandIndex] ?? raw
  const statuses = damageStatuses(band)
  const tokens = parseDamageTokens(band)
  const terms = expandDamageTokens(tokens, opts.db ?? '0')
  const extreme = opts.extreme === true
  const penetrating = opts.penetrating === true
  const dbNote = /DB/i.test(band) ? `（DB ${opts.db ?? '0'}）` : ''
  if (!extreme) {
    const r = rollTerms(terms)
    return {
      total: Math.max(0, r.total), band, bandIndex, bandCount: list.length, extreme: false, penetrating: false, statuses,
      detail: `伤害 ${band}${dbNote}：${r.pieces} = ${r.total}`,
    }
  }
  const max = maxOfTerms(terms)
  if (!penetrating) {
    return {
      total: Math.max(0, max), band, bandIndex, bandCount: list.length, extreme: true, penetrating: false, statuses,
      detail: `极难成功：${band}${dbNote} 取最大伤害 → ${Math.max(0, max)}`,
    }
  }
  const extra = rollTerms(terms)
  return {
    total: Math.max(0, max + extra.total), band, bandIndex, bandCount: list.length, extreme: true, penetrating: true, statuses,
    detail: `极难成功·贯穿：${band}${dbNote} 取满值 ${max} + 额外伤害 ${extra.pieces} = ${extra.total} ⇒ ${max + extra.total}`,
  }
}

export function resolveDamageInput(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return { amount: Math.max(0, Math.floor(value)), detail: `固定伤害 ${value}` }
  const s = String(value ?? '').trim()
  if (!s) throw new Error('缺少 damage 数值或表达式。')
  if (/^\d+(?:\.\d+)?$/.test(s)) return { amount: Math.max(0, Math.floor(Number(s))), detail: `固定伤害 ${s}` }
  const r = C.rollExpr(s)
  return { amount: Math.max(0, r.total), detail: `伤害掷骰 ${s} → ${r.display}` }
}

/* ---------------- 射程与难度 ---------------- */
export function parseRangeInfo(range) {
  const raw = String(range ?? '').trim()
  if (!raw) return { base: null, bands: [], text: raw, contact: false }
  if (/接触|即地|紧身/.test(raw)) return { base: 0, bands: [], text: raw, contact: true }
  if (/STR|力量/i.test(raw)) return { base: null, bands: [], text: raw, strBased: true }
  const bands = (raw.match(/\d+(?:\.\d+)?/g) ?? []).map(Number)
  return { base: bands.length ? bands[0] : null, bands, text: raw }
}

export function rangeDifficulty(distance, baseRange) {
  if (!Number.isFinite(distance) || !Number.isFinite(baseRange) || baseRange <= 0) return { base: 0, extra: 0, label: '' }
  if (distance <= baseRange) return { base: 0, extra: 0, label: '基础射程（常规）' }
  if (distance <= baseRange * 2) return { base: 1, extra: 0, label: '2 倍以内（困难）' }
  if (distance <= baseRange * 4) return { base: 2, extra: 0, label: '4 倍以内（极难）' }
  let extra = Math.max(1, Math.ceil(Math.log2(distance / (baseRange * 4))))
  return { base: 2, extra, label: `超过 4 倍射程（极难再 +${extra} 级）` }
}

export function levelLabel(level) {
  if (level <= 0) return '常规'
  if (level === 1) return '困难'
  if (level === 2) return '极难'
  if (level === 3) return '仅大成功(01)命中'
  return '不可能命中'
}

function judgeAttack(roll, target, level) {
  if (level <= 2) return C.judge(roll, target, ['regular', 'hard', 'extreme'][level])
  if (level === 3) {
    const j = C.judge(roll, 1, 'regular')
    return { ...j, result: j.result === '大成功' ? '大成功' : (j.result === '大失败' ? '大失败' : '失败'), ok: j.result === '大成功' }
  }
  return { roll, target, need: 0, result: '失败', ok: false, rank: 0 }
}

/* ---------------- 技能值与武器解析 ---------------- */
function lookupInMap(skills, name) {
  if (!skills || typeof skills !== 'object') return undefined
  const n = normText(name)
  for (const [k, v] of Object.entries(skills)) if (normText(k) === n) return Number(v)
  return undefined
}

export function skillValueOf(state, name) {
  const target = String(name ?? '').trim()
  if (!target) return { value: 0, label: '', missing: true }
  const direct = lookupInMap(state.skills, target)
  if (direct !== undefined && Number.isFinite(direct)) return { value: direct, label: target, from: 'sheet' }
  if (/^(STR|CON|SIZ|DEX|APP|INT|POW|EDU|LUCK)$/i.test(target)) {
    const key = target.toLowerCase()
    const v = state[key] ?? state.attributes?.[target.toUpperCase()]
    if (Number.isFinite(Number(v))) return { value: Number(v), label: target.toUpperCase(), from: 'attribute' }
  }
  const r = TB.getSkill(target)
  if (r.entry) {
    const viaCanonical = lookupInMap(state.skills, r.entry.name)
    if (viaCanonical !== undefined && Number.isFinite(viaCanonical)) return { value: viaCanonical, label: r.entry.name, from: 'sheet' }
    if (r.entry.special === 'half-dex') return { value: Math.floor(num(state.dex, 0) / 2), label: '闪避', from: 'base' }
    if (r.entry.special === 'edu') return { value: num(state.edu, 0), label: r.entry.name, from: 'base' }
    if (typeof r.entry.baseValue === 'number') return { value: r.entry.baseValue, label: r.entry.name, from: 'base' }
  }
  return { value: 0, label: target, missing: true }
}

function isMeleeSkill(skill) {
  const s = String(skill ?? '')
  if (!s) return null
  if (/格斗|斗殴|近战/.test(s)) return true
  if (/射击|投掷|炮术|爆破|弓/.test(s)) return false
  return null
}
function isMeleeWeapon(w) {
  const sk = isMeleeSkill(w.skill)
  if (sk !== null) return sk
  const info = parseRangeInfo(w.range)
  if (info.contact) return true
  if (info.base != null && info.base > 0) return false
  if (info.strBased) return false
  return true
}
function hasPenetration(w) {
  return w.penetrating === true || String(w.penetration ?? '').includes('贯穿') || /贯穿/.test(String(w.sectionTitle ?? ''))
}
function tableWeaponToObject(e) {
  return {
    name: e.name, skill: e.skill, damage: e.damage, penetration: e.penetration ?? '', range: e.range,
    attacks: e.attacks, ammo: e.ammo, malfunction: e.malfunction, era: e.era, sectionTitle: e.sectionTitle,
  }
}
function fillWeaponFromTable(w) {
  if (w.damage && w.skill && w.range) return w
  const r = TB.getWeapon({ name: w.name })
  const e = r.entry ?? (r.candidates && r.candidates.length === 1 ? r.candidates[0] : null)
  if (!e) return w
  return {
    ...tableWeaponToObject(e), ...w,
    skill: w.skill || e.skill, damage: w.damage || e.damage, range: w.range || e.range,
    penetration: w.penetration !== undefined ? w.penetration : e.penetration,
    malfunction: w.malfunction ?? e.malfunction, sectionTitle: e.sectionTitle,
  }
}
export function resolveWeapon(st, weapon) {
  if (weapon && typeof weapon === 'object') {
    let w = fillWeaponFromTable({ ...weapon })
    w.name = String(w.name ?? '自制武器')
    if (!w.damage) {
      if (isMeleeWeapon(w) === false) throw new Error(`武器「${w.name}」缺少 damage，请用 weaponDamage 或武器对象提供伤害表达式。`)
      w.damage = '1D3+DB'
    }
    return w
  }
  const name = typeof weapon === 'string' ? weapon.trim() : ''
  if (name) {
    for (const item of st.weapons ?? []) {
      if (typeof item === 'string') {
        if (normText(item) === normText(name)) {
          const r = TB.getWeapon({ name: item })
          const e = r.entry ?? (r.candidates?.[0] ?? null)
          if (e) return resolveWeapon(st, tableWeaponToObject(e))
        }
      } else if (item && typeof item === 'object' && normText(item.name) === normText(name)) {
        return resolveWeapon(st, item)
      }
    }
    const r = TB.getWeapon({ name })
    if (r.entry) return resolveWeapon(st, tableWeaponToObject(r.entry))
    if (r.candidates) throw new Error(`武器「${name}」有多个匹配：${r.candidates.map((c) => c.name).join('、')}。请写明全名，或用 weaponDamage/weaponSkill 直接提供数据。`)
    throw new Error(`未找到武器「${name}」。可先 coc_weapon search 确认名称，或用 weaponDamage 等参数自定义武器。`)
  }
  for (const item of st.weapons ?? []) {
    if (item && typeof item === 'object' && /徒手|拳|踢/.test(String(item.name ?? ''))) return resolveWeapon(st, item)
  }
  return { name: '徒手', skill: '格斗(斗殴)', damage: '1D3+DB', penetration: '', range: '接触', attacks: '1', ammo: '', malfunction: '', era: '' }
}
function pickMeleeWeapon(st, explicit) {
  if (explicit) return resolveWeapon(st, explicit)
  for (const item of st.weapons ?? []) {
    const w = typeof item === 'string' ? resolveWeapon(st, item) : (item && typeof item === 'object' ? resolveWeapon(st, item) : null)
    if (w && isMeleeWeapon(w) && String(w.damage ?? '').trim()) return w
  }
  return resolveWeapon(st, null)
}

/* ---------------- 参战者状态 ---------------- */
function normalizeHp(v) {
  if (v && typeof v === 'object') {
    const max = num(v.max, num(v.current, 0))
    return { current: Math.max(0, num(v.current, max)), max: Math.max(0, max) }
  }
  const n = Math.max(0, num(v, 0))
  return { current: n, max: n }
}

export function stateFromSheet(sheet) {
  const a = sheet.attributes ?? {}
  const d = sheet.derived ?? {}
  const str = num(a.STR, num(sheet.STR, 50))
  const con = num(a.CON, num(sheet.CON, 50))
  const siz = num(a.SIZ, num(sheet.SIZ, 50))
  const dex = num(a.DEX, num(sheet.DEX, 50))
  const edu = num(a.EDU, num(sheet.EDU, 50))
  const pow = num(a.POW, num(sheet.POW, 50))
  const app = num(a.APP, num(sheet.APP, 50))
  const intel = num(a.INT, num(sheet.INT, 50))
  const luck = num(a.LUCK, num(sheet.LUCK, num(C.derivedNum(d, 'luck'), 50)))
  const calc = dbBuildFromTotal(str + siz)
  const dBuild = C.derivedNum(d, 'build')
  const build = Number.isFinite(dBuild) ? dBuild : calc.build
  const db = typeof d.db === 'string' && d.db.trim() ? d.db.trim() : calc.db
  let hp
  const hpRaw = d.hp
  if (hpRaw && typeof hpRaw === 'object') hp = { current: Math.max(0, num(hpRaw.current, num(hpRaw.max, 0))), max: Math.max(0, num(hpRaw.max, num(hpRaw.current, 0))) }
  else if (hpRaw !== undefined && Number.isFinite(Number(hpRaw))) hp = { current: Math.max(0, Number(hpRaw)), max: Math.max(0, Number(hpRaw)) }
  else { const max = Math.floor((con + siz) / 10); hp = { current: max, max } }
  const conditions = sheet.conditions && typeof sheet.conditions === 'object' && !Array.isArray(sheet.conditions) ? { ...sheet.conditions } : {}
  return {
    kind: 'pc', name: sheet.name, sheetName: sheet.name,
    attributes: { STR: str, CON: con, SIZ: siz, DEX: dex, EDU: edu, POW: pow, APP: app, INT: intel, LUCK: luck },
    str, con, siz, dex, edu, pow, app, int: intel, luck, build, db,
    armor: num(sheet.armor, 0),
    skills: sheet.skills && typeof sheet.skills === 'object' ? sheet.skills : {},
    weapons: Array.isArray(sheet.weapons) ? sheet.weapons : [],
    hp, conditions, injuredAt: typeof sheet.injuredAt === 'string' ? sheet.injuredAt : '',
  }
}

function stateFromNpc(p) {
  const hp = normalizeHp(p.hp)
  const str = num(p.str, 50), con = num(p.con, 50), siz = num(p.siz, 50), dex = num(p.dex, 50)
  const edu = num(p.edu, 50), pow = num(p.pow, 50), app = num(p.app, 50), intel = num(p.int, 50)
  const build = num(p.build, dbBuildFromTotal(str + siz).build)
  return {
    kind: 'npc', name: p.name, str, con, siz, dex, edu, pow, app, int: intel,
    attributes: { STR: str, CON: con, SIZ: siz, DEX: dex, EDU: edu, POW: pow, APP: app, INT: intel },
    build, db: String(p.db ?? '0'), armor: num(p.armor, 0),
    skills: p.skills && typeof p.skills === 'object' ? p.skills : {},
    weapons: Array.isArray(p.weapons) ? p.weapons : [],
    hp, conditions: { ...(p.conditions ?? {}) }, injuredAt: typeof p.injuredAt === 'string' ? p.injuredAt : '',
  }
}

function actorState(b, p) {
  if (p.kind === 'pc') {
    const file = C.findSheetFile(p.sheetName ?? p.name)
    if (!file) throw new Error(`找不到角色卡「${p.sheetName ?? p.name}」，无法读取参战者状态。`)
    const sheet = C.readJson(file)
    if (!sheet) throw new Error(`角色卡读取失败：${file}`)
    const st = stateFromSheet(sheet)
    if (p.armorOverride !== undefined) st.armor = p.armorOverride
    return st
  }
  return stateFromNpc(p)
}

function participantKeyOf(b, p) {
  return Object.keys(b.participants ?? {}).find((k) => b.participants[k] === p) ?? ''
}

/** NPC 死亡后移出先攻顺序（记录保留在 participants 供历史查询）；并修正 turn 指针。 */
function removeDeadNpcFromOrder(b, p) {
  const key = participantKeyOf(b, p)
  if (!key) return
  const idx = b.order.indexOf(key)
  if (idx < 0) return
  const wasCurrent = idx === b.turn
  b.order = b.order.filter((k) => k !== key)
  if (!b.order.length) { b.turn = 0; return }
  if (idx < b.turn) b.turn -= 1
  else if (wasCurrent) b.turn = idx < b.order.length ? idx : b.order.length
}

function commitActor(b, p, st, hpCurrent, conditions, extra = null) {
  const cond = cleanConditions(conditions)
  if (p.kind === 'pc') {
    const file = C.findSheetFile(p.sheetName ?? p.name)
    if (!file) throw new Error(`角色卡「${p.sheetName ?? p.name}」不存在，无法保存状态。`)
    const sheet = C.readJson(file)
    if (!sheet) throw new Error(`角色卡读取失败：${file}`)
    const prevActive = C.getActive()
    const prevHp = sheet.derived?.hp
    sheet.derived = { ...(sheet.derived ?? {}) }
    sheet.derived.hp = prevHp && typeof prevHp === 'object'
      ? { ...prevHp, current: hpCurrent, max: st.hp.max }
      : { current: hpCurrent, max: st.hp.max }
    if (extra && Object.prototype.hasOwnProperty.call(extra, 'injuredAt')) {
      if (extra.injuredAt) sheet.injuredAt = String(extra.injuredAt)
      else delete sheet.injuredAt
    }
    sheet.conditions = cond
    C.persistSheet(sheet)
    if (prevActive?.name && prevActive.name !== sheet.name) {
      const af = C.findSheetFile(prevActive.name)
      if (af) C.setActive(prevActive.name, af)
    }
  } else {
    p.hp = { current: hpCurrent, max: st.hp.max }
    p.conditions = cond
    if (extra && Object.prototype.hasOwnProperty.call(extra, 'injuredAt')) {
      if (extra.injuredAt) p.injuredAt = String(extra.injuredAt)
      else delete p.injuredAt
    }
  }
  if (cond.dead && p.kind === 'npc') removeDeadNpcFromOrder(b, p)
  saveBattle(b)
}

/* ---------------- 战斗文件与参战者 ---------------- */
export function battleFile(campaign) { return path.join(C.runtimeDir('combats'), `${C.slug(campaign || C.currentCampaignName())}.json`) }
export function loadBattle(campaign = C.currentCampaignName()) { return C.readJson(battleFile(campaign), null) }
export function saveBattle(b) {
  b.updatedAt = new Date().toISOString()
  fs.mkdirSync(C.runtimeDir('combats'), { recursive: true })
  C.writeJson(battleFile(b.campaign), b)
  return b
}
export function requireBattle(campaign = C.currentCampaignName()) {
  const b = loadBattle(campaign)
  if (!b) throw new Error(`战役「${campaign}」当前没有进行中的战斗。先调用 coc_combat action=start 建立战斗（combatants 列出参战者）。`)
  return b
}

export function resolveParticipant(b, name) {
  const q = String(name ?? '').trim()
  if (!q) throw new Error('缺少参战者名称（name）。')
  const keys = Object.keys(b.participants ?? {})
  const nq = normText(q)
  const exactKey = keys.find((k) => normText(k) === nq)
  if (exactKey) return { key: exactKey, p: b.participants[exactKey] }
  const exactName = keys.filter((k) => normText(b.participants[k].name) === nq)
  if (exactName.length) return { key: exactName[0], p: b.participants[exactName[0]] }
  const partial = keys.filter((k) => normText(b.participants[k].name).includes(nq) || nq.includes(normText(b.participants[k].name)))
  if (partial.length === 1) return { key: partial[0], p: b.participants[partial[0]] }
  if (partial.length > 1) throw new Error(`参战者「${name}」有多个匹配：${partial.map((k) => b.participants[k].name).join('、')}。请用全名。`)
  throw new Error(`战斗中没有参战者「${name}」。现有：${keys.map((k) => b.participants[k].name).join('、') || '（无）'}`)
}

function newKey(b, name) {
  const base = C.slug(name) || 'participant'
  let key = base
  let i = 2
  while (b.participants[key]) key = `${base}-${i++}`
  return key
}

function addParticipant(b, desc) {
  let d
  if (typeof desc === 'string') d = { name: desc.trim() }
  else if (desc && typeof desc === 'object') d = { ...desc }
  else throw new Error('参战者必须是角色卡名（字符串）或对象。')
  const name = String(d.name ?? d.sheet ?? '').trim()
  if (!name) throw new Error('参战者缺少 name。')
  const wantsPc = d.kind === 'pc' || d.pc === true || (!d.npc && !d.kind && (d.sheet || C.findSheetFile(name)))
  if (wantsPc) {
    const file = C.findSheetFile(d.sheet || name)
    if (!file) throw new Error(`找不到角色卡「${d.sheet || name}」。PC 参战者需已有角色卡；NPC 请加 npc:true 并提供 hp/dex。`)
    const sheet = C.readJson(file)
    if (!sheet) throw new Error(`角色卡读取失败：${d.sheet || name}`)
    const sname = sheet.name || name
    const key = newKey(b, sname)
    const rec = {
      key, name: sname, kind: 'pc', sheetName: sname,
      readyFirearms: d.readyFirearms === true,
      armorOverride: d.armor != null ? num(d.armor, 0) : undefined,
      reactedThisRound: 0, acted: false, initiative: null,
    }
    b.participants[key] = rec
    b.order.push(key)
    return rec
  }
  let hpRaw = d.hp
  if (hpRaw == null && d.maxHp != null) hpRaw = { current: d.currentHp != null ? d.currentHp : d.maxHp, max: d.maxHp }
  if (hpRaw == null && d.HP != null) hpRaw = d.HP
  if (hpRaw == null) throw new Error(`NPC「${name}」需要 hp（最大生命值，或 {current,max} / maxHp）。`)
  const hp = normalizeHp(hpRaw)
  if (hp.max <= 0) throw new Error(`NPC「${name}」的 hp 必须大于 0。`)
  const attrs = d.attributes ?? {}
  const str = num(d.str ?? d.STR ?? attrs.STR, 50)
  const con = num(d.con ?? d.CON ?? attrs.CON, 50)
  const siz = num(d.siz ?? d.SIZ ?? attrs.SIZ, 50)
  const dex = num(d.dex ?? d.DEX ?? attrs.DEX, 50)
  const edu = num(d.edu ?? d.EDU ?? attrs.EDU, 50)
  const pow = num(d.pow ?? d.POW ?? attrs.POW, 50)
  const app = num(d.app ?? d.APP ?? attrs.APP, 50)
  const intel = num(d.int ?? d.INT ?? attrs.INT, 50)
  const calc = dbBuildFromTotal(str + siz)
  const key = newKey(b, name)
  const rec = {
    key, name, kind: 'npc', dex, con, str, siz, edu, pow, app, int: intel,
    build: d.build != null ? num(d.build, calc.build) : calc.build,
    db: d.db != null && String(d.db).trim() ? String(d.db) : calc.db,
    armor: num(d.armor, 0),
    hp: { current: Math.min(hp.current, hp.max), max: hp.max },
    skills: d.skills && typeof d.skills === 'object' ? { ...d.skills } : {},
    weapons: Array.isArray(d.weapons) ? d.weapons.map((w) => (w && typeof w === 'object' ? { ...w } : String(w))) : [],
    conditions: d.conditions && typeof d.conditions === 'object' ? { ...d.conditions } : {},
    readyFirearms: d.readyFirearms === true,
    reactedThisRound: 0, acted: false, initiative: null,
  }
  b.participants[key] = rec
  b.order.push(key)
  return rec
}

function bestCombatValue(st) {
  const vals = [skillValueOf(st, '闪避').value, skillValueOf(st, '格斗(斗殴)').value]
  for (const w of st.weapons ?? []) {
    if (w && typeof w === 'object' && w.skill) vals.push(skillValueOf(st, w.skill).value)
  }
  for (const w of ['射击(手枪)', '射击(步枪)', '射击(霰弹枪)', '射击(冲锋枪)', '射击(机枪)']) vals.push(skillValueOf(st, w).value)
  return Math.max(0, ...vals.filter((v) => Number.isFinite(v)))
}

function computeInitiative(b, p, st) {
  const dex = num(st.dex, 0)
  const best = bestCombatValue(st)
  if (b.initiativeMode === 'check') {
    const d = C.d100Detail({ bonus: p.readyFirearms ? 1 : 0, penalty: 0 })
    const j = C.judge(d.roll, dex, 'regular')
    const effect = j.result === '大成功' ? 'bonus-first-attack' : (j.result === '大失败' ? 'lose-first-attack' : '')
    return {
      mode: 'check', rank: j.rank, result: j.result, roll: d.roll, dex, best, effect, readyDie: p.readyFirearms === true,
      text: `DEX检定 d100=${d.roll}${p.readyFirearms ? '（备枪奖励骰）' : ''} → ${j.result}${effect === 'bonus-first-attack' ? '，首次攻击 +1 奖励骰' : (effect === 'lose-first-attack' ? '，失去首次攻击' : '')}`,
    }
  }
  const effective = dex + (p.readyFirearms ? 50 : 0)
  return { mode: 'dex', effective, dex, best, text: `DEX ${dex}${p.readyFirearms ? ' +50（备枪）' : ''}${p.readyFirearms ? ` = ${effective}` : ''}` }
}

/* 先攻检定的一次性效果（可选规则）：bonus-first-attack / lose-first-attack。 */
function initiativePendingEffect(p) {
  const eff = p?.initiative?.effect
  return eff === 'bonus-first-attack' || eff === 'lose-first-attack' ? eff : ''
}

function consumeInitiativeEffect(b, ref) {
  const p = ref.p
  const eff = initiativePendingEffect(p)
  if (!eff) return ''
  p.initiative.effect = ''
  p.initiative.effectApplied = eff
  saveBattle(b)
  return eff
}

function expireInitiativeEffects(b) {
  const expired = []
  for (const k of b.order) {
    const p = b.participants[k]
    const eff = initiativePendingEffect(p)
    if (!p || !eff) continue
    p.initiative.effect = ''
    p.initiative.effectExpired = true
    expired.push({ name: p.name, effect: eff })
  }
  return expired
}

/** 发动者行动能力统一校验（15c）。眩晕为可选规则：本工具按无法行动处理，解除时机由 KP 裁定。 */
function assertCanAct(st) {
  if (st.conditions.dead) throw new Error(`${st.name} 已死亡，无法行动。`)
  if (st.conditions.unconscious) throw new Error(`${st.name} 处于昏迷，无法行动。`)
  if (st.conditions.dying) throw new Error(`${st.name} 处于濒死，无法行动。`)
  if (st.conditions.stunned) throw new Error(`${st.name} 处于眩晕，无法行动（可选规则：眩晕按无法行动处理，解除时机由 KP 裁定）。`)
}

function compareKeys(b, ka, kb) {
  const pa = b.participants[ka], pb = b.participants[kb]
  if (!pa || !pb) return 0
  const ia = pa.initiative ?? {}, ib = pb.initiative ?? {}
  if (b.initiativeMode === 'check') {
    const dr = (ib.rank ?? -9) - (ia.rank ?? -9)
    if (dr) return dr
  } else {
    const de = (ib.effective ?? -999) - (ia.effective ?? -999)
    if (de) return de
  }
  const dd = (ib.dex ?? 0) - (ia.dex ?? 0)
  if (dd) return dd
  const db = (ib.best ?? 0) - (ia.best ?? 0)
  if (db) return db
  return String(pa.name).localeCompare(String(pb.name), 'zh-CN')
}

export function battleStatusText(b) {
  const lines = []
  lines.push(`【战斗】战役「${b.campaign}」｜第 ${b.round} 轮｜先攻：${b.initiativeMode === 'check' ? 'DEX 检定（重骰优于旧值才替换）' : 'DEX 顺序（备枪 +50）'}`)
  if (!b.order.length) lines.push('（尚无参战者，使用 coc_combat action=add 添加）')
  b.order.forEach((k, i) => {
    const p = b.participants[k]
    if (!p) return
    let tail = ''
    try {
      const st = actorState(b, p)
      tail = `｜HP ${st.hp.current}/${st.hp.max}｜状态：${conditionText(st.conditions)}`
    } catch (e) {
      tail = `｜（状态读取失败：${e.message}）`
    }
    const mark = i === b.turn ? '▶' : ' '
    let init = p.initiative?.text ? `｜先攻：${p.initiative.text}` : ''
    if (initiativePendingEffect(p)) init += '（首攻一次性效果待生效）'
    else if (p.initiative?.effectApplied) init += '（先攻一次性效果已结算）'
    else if (p.initiative?.effectExpired) init += '（先攻一次性效果首轮未用，已过期）'
    lines.push(`${mark} ${i + 1}. ${p.name}（${p.kind === 'pc' ? 'PC' : 'NPC'}）${tail}${init}`)
  })
  const atRoundEnd = b.order.length > 0 && b.turn >= b.order.length
  const cur = atRoundEnd ? null : b.participants[b.order[b.turn]]
  const next = atRoundEnd ? b.participants[b.order[0]] : b.participants[b.order[(b.turn + 1) % Math.max(1, b.order.length)]]
  lines.push(`当前行动：${cur ? cur.name : '—'}${atRoundEnd ? '（本轮行动已到末位，请调用 coc_combat action=next 进入下一轮）' : ''}${!atRoundEnd && b.order.length > 1 && next ? `；下一位：${next.name}` : ''}`)
  lines.push('可用：coc_attack（攻击/射击/全自动）、coc_maneuver（战技）、coc_heal（急救/医学/恢复）、coc_combat（next/turn/condition/damage/end）。')
  return lines.join('\n')
}

/* ---------------- 战斗生命周期 ---------------- */
export function startBattle({ campaign = C.currentCampaignName(), initiative = 'dex', combatants = [], force = false } = {}) {
  const camp = String(campaign || C.currentCampaignName())
  const existing = loadBattle(camp)
  if (existing && !force) throw new Error(`战役「${camp}」已有进行中的战斗（第 ${existing.round} 轮，${existing.order?.length ?? 0} 名参战者）。继续请用 add/status；重开请设 force=true，或先 action=end。`)
  if (!Array.isArray(combatants) || !combatants.length) throw new Error('combatants 不能为空：至少一名参战者（角色卡名，或 NPC 对象含 name/hp/dex 等）。')
  const now = new Date().toISOString()
  const b = {
    campaign: camp, initiativeMode: initiative === 'check' ? 'check' : 'dex',
    round: 1, turn: 0, started: true, createdAt: now, updatedAt: now, participants: {}, order: [],
  }
  for (const desc of combatants) addParticipant(b, desc)
  for (const k of Object.keys(b.participants)) {
    const p = b.participants[k]
    p.initiative = computeInitiative(b, p, actorState(b, p))
  }
  b.order = Object.keys(b.participants).sort((a, c) => compareKeys(b, a, c))
  b.turn = 0
  saveBattle(b)
  return b
}

export function addCombatant(campaign, desc) {
  const b = requireBattle(campaign)
  const atRoundEnd = b.order.length > 0 && b.turn >= b.order.length
  const curKey = b.order[b.turn]
  const rec = addParticipant(b, desc)
  try {
    rec.initiative = computeInitiative(b, rec, actorState(b, rec))
  } catch (e) {
    delete b.participants[rec.key]
    b.order = b.order.filter((k) => k !== rec.key)
    throw e
  }
  b.order = Object.keys(b.participants).sort((a, c) => compareKeys(b, a, c))
  if (atRoundEnd) b.turn = b.order.length
  else {
    const idx = b.order.indexOf(curKey)
    b.turn = idx >= 0 ? idx : 0
  }
  saveBattle(b)
  return { battle: b, participant: rec }
}

export function removeCombatant(campaign, name) {
  const b = requireBattle(campaign)
  const { key, p } = resolveParticipant(b, name)
  const atRoundEnd = b.order.length > 0 && b.turn >= b.order.length
  const curKey = b.order[b.turn]
  delete b.participants[key]
  b.order = b.order.filter((k) => k !== key)
  if (atRoundEnd) b.turn = b.order.length
  else {
    const idx = b.order.indexOf(curKey)
    b.turn = idx >= 0 ? idx : 0
    if (b.turn >= b.order.length) b.turn = 0
  }
  saveBattle(b)
  return { battle: b, name: p.name }
}

export function setTurn(campaign, name) {
  const b = requireBattle(campaign)
  const { key, p } = resolveParticipant(b, name)
  b.turn = Math.max(0, b.order.indexOf(key))
  saveBattle(b)
  return { battle: b, name: p.name }
}

export function endBattle(campaign = C.currentCampaignName()) {
  const camp = String(campaign || C.currentCampaignName())
  const b = loadBattle(camp)
  if (!b) return { ended: false, message: `战役「${camp}」当前没有进行中的战斗。` }
  fs.rmSync(battleFile(camp), { force: true })
  return { ended: true, message: `战斗结束：已移除战役「${camp}」的战斗状态（第 ${b.round} 轮）。PC 的 HP 与状态仍保留在角色卡上。` }
}

export function nextTurn(campaign = C.currentCampaignName()) {
  const b = requireBattle(campaign)
  if (!b.order.length) throw new Error('战斗中没有参战者。')
  const lines = []
  let endedRound = false
  b.turn += 1
  if (b.turn >= b.order.length) {
    endedRound = true
    for (const k of b.order) {
      const p = b.participants[k]
      if (!p) continue
      try {
        const st = actorState(b, p)
        const cond = { ...st.conditions }
        if (cond.dying && !cond.stabilized && !cond.dead) {
          const con = num(st.con, 0)
          const d = C.d100Detail({ bonus: 0, penalty: 0 })
          const j = C.judge(d.roll, con, 'regular')
          if (!j.ok) {
            cond.dead = true; cond.dying = false; cond.unconscious = true
            lines.push(`轮末濒死检定：${p.name} 体质 d100=${d.roll} vs CON ${con} → ${j.result} → 死亡。`)
            commitActor(b, p, st, 0, cond)
          } else {
            lines.push(`轮末濒死检定：${p.name} 体质 d100=${d.roll} vs CON ${con} → ${j.result} → 撑过这一轮（仍濒死）。`)
          }
        }
      } catch (e) {
        lines.push(`轮末检查跳过 ${p.name}：${e.message}`)
      }
    }
    const expired = expireInitiativeEffects(b)
    for (const it of expired) {
      lines.push(`先攻检定效果到期：${it.name} 的首轮一次性效果（${it.effect === 'bonus-first-attack' ? '首次攻击 +1 奖励骰' : '失去首次攻击'}）未使用，已清除。`)
    }
    b.round += 1
    b.turn = 0
    for (const k of b.order) {
      const p = b.participants[k]
      if (!p) continue
      p.reactedThisRound = 0
      p.acted = false
    }
    lines.unshift(`—— 第 ${b.round - 1} 轮结束，进入第 ${b.round} 轮 ——`)
  }
  saveBattle(b)
  return { battle: b, lines, endedRound }
}

export function changeConditions(campaign, name, { set, clear } = {}) {
  const b = requireBattle(campaign)
  const { key, p } = resolveParticipant(b, name)
  const st = actorState(b, p)
  const cond = { ...st.conditions }
  for (const [k, v] of Object.entries(set ?? {})) {
    if (v === false || v === null || v === undefined || v === '' || v === 0) delete cond[k]
    else cond[k] = v === true ? true : v
  }
  const toClear = Array.isArray(clear) ? clear : (clear ? [clear] : [])
  for (const k of toClear) delete cond[String(k)]
  commitActor(b, p, st, st.hp.current, cond)
  return { battle: b, name: p.name, conditions: cleanConditions(cond) }
}

/* ---------------- 伤害结算 ---------------- */
export function damageResultLines(res, targetName) {
  const lines = []
  if (res.noop) {
    lines.push(`→ ${targetName}：${(res.notes ?? []).join(' ')}`)
    return lines
  }
  lines.push(`→ ${targetName}：受到 ${res.dealt} 点伤害${res.armor ? `（原始 ${res.raw}，护甲 ${res.armor}）` : ''}，HP ${res.before} → ${res.after}（最大 ${res.maxHp}）。`)
  for (const n of res.notes ?? []) lines.push('  ' + n)
  lines.push(`  状态：${conditionText(res.conditions ?? {})}`)
  return lines
}

export function applyDamageToParticipant(b, key, opts = {}) {
  const p = b.participants[key]
  if (!p) throw new Error(`参战者「${key}」不存在。`)
  const st = actorState(b, p)
  const hp = { ...st.hp }
  const cond = { ...st.conditions }
  // hits 可为数字数组（旧格式）或逐发对象 { amount, ignoreArmor }（穿透弹逐发无视护甲）。
  const hitSpecs = (Array.isArray(opts.hits) ? opts.hits : [opts.amount]).map((x) => {
    if (x && typeof x === 'object') {
      return {
        amount: Math.max(0, num(x.amount ?? x.damage ?? x.total, 0)),
        ignoreArmor: x.ignoreArmor === true || x.penetrating === true || x.penetrate === true || opts.ignoreArmor === true,
      }
    }
    return { amount: Math.max(0, num(x, 0)), ignoreArmor: opts.ignoreArmor === true }
  })
  const rawHits = hitSpecs.map((x) => x.amount)
  const armorVal = opts.ignoreArmor ? 0 : Math.max(0, num(opts.armor ?? st.armor, 0))
  const dealtHits = hitSpecs.map((x) => Math.max(0, x.amount - (x.ignoreArmor ? 0 : armorVal)))
  const totalDealt = dealtHits.reduce((a, c) => a + c, 0)
  const maxHit = Math.max(0, ...dealtHits)
  const rawTotal = rawHits.reduce((a, c) => a + c, 0)
  const maxHp = Math.max(1, hp.max)
  const before = hp.current
  const out = {
    key, name: st.name, kind: st.kind, raw: rawTotal, armor: armorVal, dealt: 0, before, after: before, maxHp,
    unconscious: !!cond.unconscious, dying: !!cond.dying, stabilized: !!cond.stabilized, dead: !!cond.dead,
    majorWound: !!cond.majorWound, conCheck: null, notes: [], conditions: cond, noop: false,
  }
  if (cond.dead) {
    out.noop = true; out.notes.push('目标已死亡，未结算伤害。')
    return out
  }
  if (before <= 0) {
    if (opts.lethal) {
      cond.dead = true; cond.dying = false; cond.unconscious = true; cond.stabilized = false
      hp.current = 0
      out.dead = true; out.after = 0; out.dealt = totalDealt; out.conditions = cond; out.unconscious = true; out.dying = false
      out.notes.push('补刀/处决：目标死亡。')
      commitActor(b, p, st, 0, cond)
    } else {
      out.notes.push('目标已倒地（HP 0），进一步伤害通常被忽略；如需补刀/处决请传 lethal=true 或手动设置 dead。')
    }
    return out
  }
  if (totalDealt <= 0) {
    out.notes.push(armorVal > 0 && rawTotal > 0 ? `伤害被护甲（${armorVal}）完全吸收。` : '未造成伤害。')
    return out
  }
  // 新伤：记录最近一次受伤的战役游戏时间，并重置急救机会（15d）。无游戏时钟时不记录（留待 heal 时提示）。
  const injuryNow = TM.gameNow(b.campaign ?? C.currentCampaignName())
  const injuredAt = injuryNow ? TM.naiveOf(injuryNow) : ''
  delete cond.firstAidUsed
  const injuryExtra = { injuredAt }
  if (maxHit > maxHp) {
    hp.current = 0
    cond.dead = true; cond.dying = false; cond.unconscious = true; cond.stabilized = false; cond.majorWound = true
    out.dealt = totalDealt; out.after = 0; out.dead = true; out.dying = false; out.unconscious = true; out.majorWound = true
    out.conditions = cond
    out.notes.push(`单次伤害 ${maxHit} > 最大 HP ${maxHp} → 立即死亡。`)
    commitActor(b, p, st, 0, cond, injuryExtra)
    return out
  }
  const majorNow = maxHit > 0 && maxHit * 2 >= maxHp
  hp.current = Math.max(0, before - totalDealt)
  if (majorNow) {
    cond.majorWound = true
    cond.prone = true
    out.majorWound = true
    const con = num(st.con, 0)
    if (con > 0) {
      const d = C.d100Detail({ bonus: 0, penalty: 0 })
      const j = C.judge(d.roll, con, 'regular')
      out.conCheck = { roll: d.roll, con, result: j.result, ok: j.ok, need: j.need }
      if (!j.ok) {
        cond.unconscious = true
        out.notes.push(`重伤：体质检定 d100=${d.roll} vs CON ${con} → ${j.result} → 昏迷倒地。`)
      } else {
        out.notes.push(`重伤：体质检定 d100=${d.roll} vs CON ${con} → ${j.result} → 保持清醒但倒地。`)
      }
    } else {
      out.notes.push('重伤（无 CON 数据，未做体质检定）。')
    }
  }
  if (hp.current <= 0) {
    hp.current = 0
    cond.unconscious = true
    if (cond.majorWound) {
      cond.dying = true
      cond.stabilized = false
      out.notes.push('HP 归零且带有重伤标记 → 濒死（昏迷）。')
    } else {
      out.notes.push('HP 归零（无重伤标记）→ 昏迷，不会因本次伤害死亡。')
    }
  }
  out.dealt = totalDealt
  out.after = hp.current
  out.dying = !!cond.dying
  out.stabilized = !!cond.stabilized
  out.unconscious = !!cond.unconscious
  out.dead = !!cond.dead
  out.majorWound = !!cond.majorWound
  out.conditions = cond
  commitActor(b, p, st, hp.current, cond, injuryExtra)
  return out
}

/* ---------------- 技能成长标记（#11） ---------------- */
function findSheetSkillKey(sheet, label) {
  const key = String(label ?? '').trim()
  if (!key || !sheet?.skills || typeof sheet.skills !== 'object') return ''
  if (typeof sheet.skills[key] === 'number') return key
  const keys = Object.keys(sheet.skills).filter((s) => typeof sheet.skills[s] === 'number')
  const nk = normText(key)
  if (nk) {
    const exact = keys.find((s) => normText(s) === nk)
    if (exact) return exact
    const normMatch = keys.find((s) => normText(s).includes(nk) || nk.includes(normText(s)))
    if (normMatch) return normMatch
  }
  const found = keys.find((s) => s === key || s.includes(key) || key.includes(s))
  return found ?? ''
}

/** 战斗技能检定成功后给 PC 角色卡记成长标记（与 index.js 的 addGrowthMark 语义一致）。 */
function addCombatGrowthMark(ref, st, skillName, net) {
  const growth = { eligible: false, marked: null, added: false, blocked: '' }
  if (st?.kind !== 'pc' || ref?.p?.kind !== 'pc') { growth.blocked = 'npc'; return growth }
  if (num(net, 0) > 0) { growth.blocked = 'used-bonus-die'; return growth }
  const file = C.findSheetFile(ref.p.sheetName ?? ref.p.name)
  if (!file) { growth.blocked = 'no-sheet'; return growth }
  const sheet = C.readJson(file)
  if (!sheet) { growth.blocked = 'no-sheet'; return growth }
  const key = findSheetSkillKey(sheet, skillName)
  if (!key) { growth.blocked = 'no-skill'; return growth }
  growth.marked = key
  if (C.NO_GROWTH_SKILLS.includes(key)) { growth.blocked = 'no-growth-skill'; return growth }
  growth.eligible = true
  const marks = Array.isArray(sheet.growthMarks) ? [...sheet.growthMarks] : []
  if (marks.includes(key)) { growth.blocked = 'already'; return growth }
  marks.push(key)
  sheet.growthMarks = marks
  const prevActive = C.getActive()
  try {
    C.persistSheet(sheet)
    if (prevActive?.name && prevActive.name !== sheet.name) {
      const af = C.findSheetFile(prevActive.name)
      if (af) C.setActive(prevActive.name, af)
    }
  } catch {
    growth.eligible = false
    growth.blocked = 'persist-failed'
    return growth
  }
  growth.added = true
  return growth
}

function growthData(growth) {
  return {
    growth: growth?.added ? [growth.marked] : [],
    growthInfo: growth ?? { eligible: false, marked: null, added: false, blocked: '' },
  }
}

/* ---------------- 攻击 ---------------- */
function diceSuffix(net) {
  if (net > 0) return `，奖励骰 +${net}`
  if (net < 0) return `，惩罚骰 ${-net}`
  return ''
}

export function attackCombat(args = {}) {
  if (args.auto === true || args.volley != null || args.volleys != null) return autofireCombat(args)
  const campaign = args.campaign ?? C.currentCampaignName()
  const b = requireBattle(campaign)
  const atkRef = resolveParticipant(b, args.attacker)
  const tgtRef = resolveParticipant(b, args.target)
  if (atkRef.key === tgtRef.key) throw new Error('攻击者与目标不能是同一人。')
  const stA = actorState(b, atkRef.p)
  const stT = actorState(b, tgtRef.p)
  assertCanAct(stA)
  if (stT.conditions.dead) throw new Error(`${stT.name} 已死亡，不能成为攻击目标。`)
  const pendingEffect = initiativePendingEffect(atkRef.p)
  if (pendingEffect === 'lose-first-attack') {
    consumeInitiativeEffect(b, atkRef)
    return {
      text: `【先攻检定】${stA.name} 在先攻检定中掷出大失败：失去第一次攻击机会。本次攻击作废（未掷骰、未造成伤害），一次性效果已消耗；请调用 coc_combat action=next 继续。`,
      data: { kind: 'attack', attacker: stA.name, target: stT.name, lostFirstAttack: true, hit: false, roll: null, result: '先攻大失败：失去首次攻击', damage: null, growth: [], growthInfo: { eligible: false, marked: null, added: false, blocked: 'lost-first-attack' } },
    }
  }
  const w = resolveWeapon(stA, args.weapon)
  if (args.weaponDamage) w.damage = String(args.weaponDamage)
  if (args.penetrating === true) w.penetration = '贯穿'
  if (args.weaponRange) w.range = String(args.weaponRange)
  const skillName = String(args.skill ?? w.skill ?? '格斗(斗殴)').trim()
  const mode = args.mode === 'melee' || args.mode === 'ranged' ? args.mode : (isMeleeWeapon(w) ? 'melee' : 'ranged')
  const atkSkillVal = args.skillValue != null ? num(args.skillValue, 0) : skillValueOf(stA, skillName).value
  let bonusPool = Math.max(0, num(args.bonus, 0)) + (args.aim ? 1 : 0) + (args.pointBlank ? 1 : 0)
  const penaltyPool = Math.max(0, num(args.penalty, 0)) + (args.fastMoving ? 1 : 0) + (args.cover ? 1 : 0) + (args.reload ? 1 : 0) + (args.intoMelee ? 1 : 0)
  if (stA.conditions.suppressed) penaltyPool += 1
  if (mode === 'ranged') {
    if (num(stT.build, 0) >= 4) bonusPool += 1
    if (num(stT.build, 0) <= -2) penaltyPool += 1
  } else if (stT.conditions.prone) {
    bonusPool += 1
  }
  if (args.surprise) bonusPool += 1
  let initiativeBonus = false
  if (pendingEffect === 'bonus-first-attack') {
    consumeInitiativeEffect(b, atkRef)
    bonusPool += 1
    initiativeBonus = true
  }
  const net = clamp(bonusPool - penaltyPool, -2, 2)
  const diceOpts = net >= 0 ? { bonus: net, penalty: 0 } : { bonus: 0, penalty: -net }
  const rangeInfo = parseRangeInfo(w.range)
  let distance = args.distance != null && Number.isFinite(Number(args.distance)) ? Number(args.distance) : null
  const baseLevel = args.difficulty ? ({ regular: 0, hard: 1, extreme: 2 }[args.difficulty] ?? 0) : 0
  const extra = Math.max(0, num(args.extraLevels, 0))
  let totalLevel = baseLevel + extra
  let rangeNote = ''
  if (mode === 'ranged') {
    if (rangeInfo.base != null && rangeInfo.base > 0) {
      if (distance !== null) {
        const rd = rangeDifficulty(distance, rangeInfo.base)
        totalLevel = Math.max(baseLevel, rd.base) + rd.extra + extra
        rangeNote = `${distance} 码 / 基础射程 ${rangeInfo.base} 码 → ${rd.label}${extra ? `（额外 +${extra} 级）` : ''}`
      } else {
        distance = rangeInfo.base
        rangeNote = `未提供 distance，按基础射程 ${rangeInfo.base} 码处理`
      }
    } else if (rangeInfo.strBased) {
      rangeNote = `射程为「${rangeInfo.text}」，由 KP 判断难度`
    } else if (rangeInfo.contact) {
      rangeNote = '接触/即地目标'
    }
  }

  let defenseType = 'none'
  let counterWeapon = null
  let counterSkillName = ''
  if (mode === 'melee') {
    const targetCanAct = !stT.conditions.unconscious && !stT.conditions.dead && !stT.conditions.stunned
    if (args.surprise || !targetCanAct || args.defense === 'none') defenseType = 'none'
    else if (args.defense === 'dodge' || args.defense === 'fightback') defenseType = args.defense
    else {
      const dodgeV = args.defenseSkillValue != null ? num(args.defenseSkillValue, 0) : skillValueOf(stT, '闪避').value
      const cw = pickMeleeWeapon(stT, args.targetWeapon)
      const cs = cw.skill || '格斗(斗殴)'
      const cV = skillValueOf(stT, cs).value
      if (cV > dodgeV && cV > 0) defenseType = 'fightback'
      else if (dodgeV > 0) defenseType = 'dodge'
      else if (cV > 0) defenseType = 'fightback'
      else defenseType = 'none'
    }
    if (defenseType === 'fightback') { counterWeapon = pickMeleeWeapon(stT, args.targetWeapon); counterSkillName = counterWeapon.skill || '格斗(斗殴)' }
  }

  const atkRoll = args.attackRoll != null && Number.isFinite(Number(args.attackRoll)) ? Number(args.attackRoll) : C.d100Detail(diceOpts).roll
  const atkRes = judgeAttack(atkRoll, atkSkillVal, totalLevel)
  const malf = num(w.malfunction, 0)
  const jam = mode === 'ranged' && malf > 0 && atkRoll >= malf
  const extremeResult = atkRes.result === '极难成功' || atkRes.result === '大成功'
  const canExtreme = mode === 'melee' || rangeInfo.base == null || rangeInfo.base === 0 || distance == null || (rangeInfo.base > 0 && distance <= rangeInfo.base)

  const lines = []
  lines.push(mode === 'ranged' ? `【射击】${stA.name} → ${stT.name}（${w.name}）` : `【近战】${stA.name} → ${stT.name}（${w.name}）`)
  lines.push(`攻击检定：d100 = ${atkRoll}${diceSuffix(net)} vs ${skillName} ${atkSkillVal}（${levelLabel(totalLevel)}${rangeNote ? '；' + rangeNote : ''}）→ ${atkRes.result}${jam ? '；掷出值 ≥ 故障值，枪械故障未开火！' : ''}`)
  lines.push(`武器：${w.name}｜技能 ${skillName}｜伤害 ${w.damage}${hasPenetration(w) ? '｜贯穿' : ''}${w.range ? `｜射程 ${w.range}` : ''}${malf ? `｜故障值 ${malf}` : ''}`)
  if (args.aim) lines.push('修正：瞄准（+1 奖励骰）')
  if (args.pointBlank) lines.push('修正：贴身射击（+1 奖励骰）')
  if (args.fastMoving) lines.push('修正：快速移动目标（+1 惩罚骰）')
  if (args.cover) lines.push('修正：目标有掩体（+1 惩罚骰）')
  if (args.reload) lines.push('修正：装弹并射击（+1 惩罚骰）')
  if (args.intoMelee) lines.push('修正：向近战中射击（+1 惩罚骰）')
  if (mode === 'ranged' && num(stT.build, 0) >= 4) lines.push(`修正：目标体格 ${stT.build} ≥ 4（+1 奖励骰）`)
  if (mode === 'ranged' && num(stT.build, 0) <= -2) lines.push(`修正：目标体格 ${stT.build} ≤ -2（+1 惩罚骰）`)
  if (mode === 'melee' && stT.conditions.prone) lines.push('修正：目标倒地（+1 奖励骰）')
  if (stA.conditions.suppressed) lines.push('修正：攻击者被压制（+1 惩罚骰）')
  if (args.surprise) lines.push('突袭：目标未察觉，+1 奖励骰' + (mode === 'melee' ? '；无法闪避或反击（除非大失败，否则命中）' : ''))
  if (initiativeBonus) lines.push('先攻检定大成功：首次攻击 +1 奖励骰（一次性效果已消耗）')

  let hit = false
  let counterHit = false
  let defInfo = null
  if (mode === 'melee') {
    if (defenseType === 'none') {
      hit = atkRes.result !== '大失败'
    } else if (defenseType === 'dodge') {
      const dodgeV = args.defenseSkillValue != null ? num(args.defenseSkillValue, 0) : skillValueOf(stT, '闪避').value
      const defDice = stT.conditions.suppressed ? { bonus: 0, penalty: 1 } : { bonus: 0, penalty: 0 }
      const dRoll = args.defenseRoll != null && Number.isFinite(Number(args.defenseRoll)) ? Number(args.defenseRoll) : C.d100Detail(defDice).roll
      const dRes = C.judge(dRoll, dodgeV, 'regular')
      defInfo = { type: 'dodge', skill: '闪避', skillValue: dodgeV, roll: dRoll, result: dRes.result }
      hit = atkRes.ok && atkRes.rank > dRes.rank
    } else if (defenseType === 'fightback') {
      const cV = skillValueOf(stT, counterSkillName).value
      const defDice = stT.conditions.suppressed ? { bonus: 0, penalty: 1 } : { bonus: 0, penalty: 0 }
      const dRoll = args.defenseRoll != null && Number.isFinite(Number(args.defenseRoll)) ? Number(args.defenseRoll) : C.d100Detail(defDice).roll
      const dRes = C.judge(dRoll, cV, 'regular')
      defInfo = { type: 'fightback', skill: counterSkillName, skillValue: cV, roll: dRoll, result: dRes.result }
      if (dRes.ok && dRes.rank > atkRes.rank) counterHit = true
      else if (atkRes.ok && atkRes.rank >= dRes.rank) hit = true
    }
    if (jam) { hit = false; counterHit = false }
    if (defInfo) lines.push(`目标应对：${defInfo.type === 'dodge' ? '闪避' : '反击'} ${defInfo.skill} ${defInfo.skillValue}｜d100 = ${defInfo.roll} → ${defInfo.result}`)
    else lines.push('目标无法应对（无行动能力/被突袭/放弃防御）')
  } else {
    hit = !jam && atkRes.ok
  }

  let damageData = null
  if (hit) {
    const extreme = extremeResult && canExtreme
    const dm = rollDamage(w.damage, { db: stA.db ?? '0', extreme, penetrating: extreme && hasPenetration(w), distance: mode === 'ranged' ? distance : null, baseRange: mode === 'ranged' ? rangeInfo.base : null })
    lines.push(dm.detail)
    if (dm.statuses?.length) lines.push(`附带效果：${dm.statuses.join('、')}（按规则由 KP 裁定火焰持续/晕眩等效果）`)
    if (extremeResult && !canExtreme) lines.push('注意：超出基础射程，极难成功不造成满值/贯穿伤害，按普通伤害结算。')
    const res = applyDamageToParticipant(b, tgtRef.key, { amount: dm.total, ignoreArmor: args.ignoreArmor === true, lethal: args.lethal === true })
    lines.push(...damageResultLines(res, stT.name))
    damageData = { total: dm.total, detail: dm.detail, statuses: dm.statuses ?? [], result: res }
  } else if (counterHit) {
    const cw = counterWeapon
    const cDm = rollDamage(cw.damage ?? '1D3+DB', { db: stT.db ?? '0', extreme: false, penetrating: false, distance: null, baseRange: parseRangeInfo(cw.range).base })
    const cRes = applyDamageToParticipant(b, atkRef.key, { amount: cDm.total, ignoreArmor: args.ignoreArmor === true, lethal: args.lethal === true })
    lines.push(`反击命中：${stT.name} 以 ${cw.name}（${cw.skill ?? '格斗(斗殴)'}）反击，${cDm.detail}（反击即使极难成功也只算普通伤害）`)
    lines.push(...damageResultLines(cRes, stA.name))
    damageData = { counter: true, total: cDm.total, detail: cDm.detail, result: cRes }
  } else {
    if (jam) lines.push('结果：枪械故障，未开火/未命中。')
    else lines.push('结果：未命中。')
    if (atkRes.result === '大失败') lines.push('大失败：KP 可裁定武器脱手、误伤、卡壳或其他后果。')
  }

  const curT = actorState(b, tgtRef.p)
  const curA = actorState(b, atkRef.p)
  lines.push(`【当前状态】${stT.name}：HP ${curT.hp.current}/${curT.hp.max}｜状态：${conditionText(curT.conditions)}｜${stA.name}：HP ${curA.hp.current}/${curA.hp.max}`)
  const growth = atkRes.ok ? addCombatGrowthMark(atkRef, stA, skillName, net) : { eligible: false, marked: null, added: false, blocked: 'check-failed' }
  if (growth.added) lines.push(`成长标记：${growth.marked}`)
  return {
    text: lines.join('\n'),
    data: {
      kind: 'attack', mode, attacker: stA.name, target: stT.name, weapon: w.name, skill: skillName, skillValue: atkSkillVal,
      roll: atkRoll, result: atkRes.result, difficultyLevel: totalLevel, hit, jam, defense: defInfo, damage: damageData, ...growthData(growth),
    },
  }
}

/* ---------------- 全自动 / 连射 ---------------- */
export function autofireCombat(args = {}) {
  const campaign = args.campaign ?? C.currentCampaignName()
  const b = requireBattle(campaign)
  const atkRef = resolveParticipant(b, args.attacker)
  const tgtRef = resolveParticipant(b, args.target)
  if (atkRef.key === tgtRef.key) throw new Error('攻击者与目标不能是同一人。')
  const stA = actorState(b, atkRef.p)
  const stT = actorState(b, tgtRef.p)
  assertCanAct(stA)
  if (stT.conditions.dead) throw new Error(`${stT.name} 已死亡，不能成为攻击目标。`)
  const pendingEffect = initiativePendingEffect(atkRef.p)
  if (pendingEffect === 'lose-first-attack') {
    consumeInitiativeEffect(b, atkRef)
    return {
      text: `【先攻检定】${stA.name} 在先攻检定中掷出大失败：失去第一次攻击机会。本次全自动/连射作废（未掷骰、未造成伤害），一次性效果已消耗；请调用 coc_combat action=next 继续。`,
      data: { kind: 'autofire', attacker: stA.name, target: stT.name, lostFirstAttack: true, jammed: false, shots: 0, volleys: 0, hits: 0, penetratingHits: 0, penHits: 0, growth: [], growthInfo: { eligible: false, marked: null, added: false, blocked: 'lost-first-attack' } },
    }
  }
  const w = resolveWeapon(stA, args.weapon)
  if (args.weaponDamage) w.damage = String(args.weaponDamage)
  if (args.weaponRange) w.range = String(args.weaponRange)
  if (isMeleeWeapon(w) && args.mode !== 'ranged') throw new Error('全自动/连射只适用于远程武器。')
  const skillName = String(args.skill ?? w.skill ?? '射击(冲锋枪)').trim()
  const atkSkillVal = args.skillValue != null ? num(args.skillValue, 0) : skillValueOf(stA, skillName).value
  const rangeInfo = parseRangeInfo(w.range)
  let distance = args.distance != null && Number.isFinite(Number(args.distance)) ? Number(args.distance) : (rangeInfo.base != null && rangeInfo.base > 0 ? rangeInfo.base : null)
  let baseLevel = args.difficulty ? ({ regular: 0, hard: 1, extreme: 2 }[args.difficulty] ?? 0) : 0
  baseLevel += Math.max(0, num(args.extraLevels, 0))
  let rangeNote = ''
  if (rangeInfo.base != null && rangeInfo.base > 0 && args.distance != null && distance !== null) {
    const rd = rangeDifficulty(distance, rangeInfo.base)
    baseLevel = Math.max(baseLevel, rd.base) + rd.extra
    rangeNote = `${distance} 码 / 基础射程 ${rangeInfo.base} 码 → ${rd.label}`
  }
  // 有符号修正账本（奖励骰为正、惩罚骰为负）：build≥4、突袭、瞄准等奖励不再被 Math.max(0) 吞掉；
  // 压制按规则 +1 惩罚骰（−1）。
  let signedMod = Math.max(0, num(args.bonus, 0)) + (args.aim ? 1 : 0) + (args.pointBlank ? 1 : 0)
    - Math.max(0, num(args.penalty, 0)) - (args.fastMoving ? 1 : 0) - (args.cover ? 1 : 0) - (args.reload ? 1 : 0) - (args.intoMelee ? 1 : 0)
  if (stA.conditions.suppressed) signedMod -= 1
  if (num(stT.build, 0) >= 4) signedMod += 1
  if (num(stT.build, 0) <= -2) signedMod -= 1
  if (args.surprise) signedMod += 1
  let initiativeBonus = false
  if (pendingEffect === 'bonus-first-attack') {
    consumeInitiativeEffect(b, atkRef)
    signedMod += 1
    initiativeBonus = true
  }
  const volleys = Math.max(1, Math.min(10, int(args.volleys ?? 1, 1)))
  const shots = Math.max(1, Math.min(200, int(args.volley ?? args.volleySize ?? Math.max(3, Math.floor(atkSkillVal / 10)), 3)))
  const malf = num(w.malfunction, 0)
  const lines = [`【全自动/连射】${stA.name} → ${stT.name}（${w.name}）｜${volleys} 次齐射 × 每次 ${shots} 发｜技能 ${skillName} ${atkSkillVal}｜伤害 ${w.damage}${hasPenetration(w) ? '｜贯穿' : ''}${rangeNote ? `｜${rangeNote}` : ''}`]
  if (rangeInfo.base != null && rangeInfo.base > 0 && args.distance == null) lines.push(`未提供 distance，按基础射程 ${rangeInfo.base} 码处理`)
  const modNotes = []
  if (signedMod !== 0) modNotes.push(`基础修正（奖励−惩罚）${signedMod > 0 ? '+' : ''}${signedMod}`)
  if (stA.conditions.suppressed) modNotes.push('攻击者被压制：惩罚骰 +1')
  if (num(stT.build, 0) >= 4) modNotes.push(`目标体格 ${stT.build} ≥ 4：奖励骰 +1`)
  if (num(stT.build, 0) <= -2) modNotes.push(`目标体格 ${stT.build} ≤ -2：惩罚骰 +1`)
  if (args.surprise) modNotes.push('突袭：奖励骰 +1')
  if (initiativeBonus) modNotes.push('先攻检定大成功：首次攻击 +1 奖励骰（一次性效果已消耗）')
  if (args.aim) modNotes.push('瞄准：奖励骰 +1')
  if (args.pointBlank) modNotes.push('贴身射击：奖励骰 +1')
  if (args.fastMoving) modNotes.push('快速移动目标：惩罚骰 +1')
  if (args.cover) modNotes.push('目标有掩体：惩罚骰 +1')
  if (args.reload) modNotes.push('装弹并射击：惩罚骰 +1')
  if (args.intoMelee) modNotes.push('向近战中射击：惩罚骰 +1')
  if (modNotes.length) lines.push(`修正账本：${modNotes.join('；')}。`)
  let jammed = false
  let totalHits = 0
  let anyDamage = false
  let lastRes = null
  let anyPenHits = 0
  let growthEligible = false
  let growthBlocked = ''
  for (let i = 0; i < volleys; i++) {
    if (jammed) break
    // 第 i+1 次齐射先扣 i 个齐射惩罚骰（0, 1, 2, 3, …），与已有奖励骰逐颗抵消；
    // 抵消后仍超出 2 个惩罚骰的部分（每 1 个）转为难度 +1 级。等价于：rawNet = signedMod - i。
    const rawNet = signedMod - i
    const net = clamp(rawNet, -2, 2)
    const levelAdd = Math.max(0, -rawNet - 2)
    const diceOpts = net >= 0 ? { bonus: net, penalty: 0 } : { bonus: 0, penalty: -net }
    const roll = C.d100Detail(diceOpts).roll
    const level = baseLevel + levelAdd
    const res = judgeAttack(roll, atkSkillVal, level)
    let line = `第 ${i + 1} 次齐射：d100=${roll}（${net > 0 ? `奖励骰 +${net}` : net < 0 ? `惩罚骰 ${-net}` : '无修正'}，${levelLabel(level)}）→ ${res.result}`
    if (levelAdd > 0) line += `；齐射超出 2 个惩罚骰的部分转为难度 +${levelAdd} 级`
    if (malf > 0 && roll >= malf) {
      jammed = true
      lines.push(line + '；掷出值 ≥ 故障值 → 卡壳/故障，后续齐射中止！')
      break
    }
    if (!res.ok) {
      lines.push(line + '；未命中。')
      if (res.result !== '大失败' && !growthBlocked) growthBlocked = 'check-failed'
      continue
    }
    if (net <= 0) growthEligible = true
    else if (!growthBlocked) growthBlocked = 'used-bonus-die'
    const extremeHit = res.result === '极难成功' || res.result === '大成功'
    const hardHit = res.rank >= 2
    // README：常规成功命中半数（向下取整，至少 1 发）；困难成功/极难成功命中全部；
    // 极难成功前 half 发造成贯穿，但本次检定有效难度已达极难（level ≥ 2）时不贯穿。
    const hitCount = Math.min(shots, hardHit ? shots : Math.max(1, Math.floor(shots / 2)))
    const penHits = extremeHit && level < 2 ? Math.min(hitCount, Math.max(1, Math.floor(shots / 2))) : 0
    const hits = []
    for (let h = 0; h < hitCount; h++) {
      const penetrate = h < penHits
      const dm = rollDamage(w.damage, { db: stA.db ?? '0', extreme: penetrate, penetrating: penetrate, distance: args.distance != null ? distance : null, baseRange: rangeInfo.base })
      hits.push({ amount: dm.total, ignoreArmor: penetrate || args.ignoreArmor === true })
    }
    const rd = applyDamageToParticipant(b, tgtRef.key, { hits, ignoreArmor: args.ignoreArmor === true, lethal: args.lethal === true })
    totalHits += hitCount
    anyPenHits += penHits
    anyDamage = true
    lastRes = rd
    const hitsRaw = hits.map((x) => x.amount)
    const kindLabel = extremeHit ? '极难成功' : (hardHit ? '困难成功' : '常规成功')
    const hitNote = hardHit
      ? `（${kindLabel}：命中全部 ${shots} 发${extremeHit ? (penHits ? `，其中前 ${penHits} 发穿透（伤害取满并无视护甲）` : '；本次难度已达极难或更高，不造成贯穿') : ''}）`
      : `（${kindLabel}：命中半数 ${hitCount} 发）`
    lines.push(`${line}；命中 ${hitCount} 发${hitNote}；单发伤害 [${hitsRaw.join(', ')}] 合计 ${hitsRaw.reduce((a, c) => a + c, 0)}${rd.armor ? `，护甲 ${rd.armor} 吸收后实伤 ${rd.dealt}` : ''}。`)
    lines.push(`  ${stT.name}：HP ${rd.before} → ${rd.after}｜状态：${conditionText(rd.conditions ?? {})}`)
    for (const n of rd.notes ?? []) lines.push('  ' + n)
    if (rd.dead) break
  }
  if (!anyDamage) lines.push('结果：本次全自动/连射未能造成有效命中。')
  if (lastRes) {
    const cur = actorState(b, tgtRef.p)
    lines.push(`【当前状态】${stT.name}：HP ${cur.hp.current}/${cur.hp.max}｜状态：${conditionText(cur.conditions)}`)
  }
  const growth = anyDamage
    ? addCombatGrowthMark(atkRef, stA, skillName, growthEligible ? 0 : 1)
    : { eligible: false, marked: null, added: false, blocked: growthBlocked || 'check-failed' }
  if (growth.added) lines.push(`成长标记：${growth.marked}`)
  return {
    text: lines.join('\n'),
    data: { kind: 'autofire', attacker: stA.name, target: stT.name, weapon: w.name, shots, volleys, jammed, hits: totalHits, penetratingHits: anyPenHits, penHits: anyPenHits, signedMod, ...growthData(growth) },
  }
}

/* ---------------- 战技 ---------------- */
export function maneuverCombat(args = {}) {
  const campaign = args.campaign ?? C.currentCampaignName()
  const b = requireBattle(campaign)
  const atkRef = resolveParticipant(b, args.attacker)
  const tgtRef = resolveParticipant(b, args.target)
  if (atkRef.key === tgtRef.key) throw new Error('发动者与目标不能是同一人。')
  const stA = actorState(b, atkRef.p)
  const stT = actorState(b, tgtRef.p)
  assertCanAct(stA)
  if (stT.conditions.dead) throw new Error(`${stT.name} 已死亡。`)
  const maneuver = String(args.maneuver ?? '').trim()
  if (!maneuver) throw new Error('请提供 maneuver（如 缴械、压制、脱离压制、推倒、撞落、夺取物品、击晕）。')
  const skillName = String(args.skill ?? '格斗(斗殴)').trim()
  const atkSkillVal = args.skillValue != null ? num(args.skillValue, 0) : skillValueOf(stA, skillName).value
  const buildA = num(stA.build, 0)
  const buildT = num(stT.build, 0)
  const diff = buildA - buildT
  const lines = [`【战技】${stA.name} → ${stT.name}：${maneuver}（${skillName} ${atkSkillVal}）`]
  lines.push(`体格比较：${stA.name} 体格 ${buildA} vs ${stT.name} 体格 ${buildT}（差值 ${diff > 0 ? '+' + diff : diff}）`)
  if (diff <= -3) {
    lines.push('发动方体格比目标小 3 级或以上：战技不可能成功。')
    return { text: lines.join('\n'), data: { kind: 'maneuver', maneuver, success: false, impossible: true, growth: [], growthInfo: { eligible: false, marked: null, added: false, blocked: 'impossible' } } }
  }
  const buildPenalty = diff === -2 ? 2 : (diff === -1 ? 1 : 0)
  if (buildPenalty) lines.push(`体格劣势：发动方承受 ${buildPenalty} 个惩罚骰`)
  const bonusPool = Math.max(0, num(args.bonus, 0)) + (args.surprise ? 1 : 0)
  const penaltyPool = Math.max(0, num(args.penalty, 0)) + buildPenalty + (stA.conditions.suppressed ? 1 : 0)
  if (stA.conditions.suppressed) lines.push('发动方被压制：承受 1 个惩罚骰')
  if (args.surprise) lines.push('突袭：目标未察觉，+1 奖励骰')
  const net = clamp(bonusPool - penaltyPool, -2, 2)
  const diceOpts = net >= 0 ? { bonus: net, penalty: 0 } : { bonus: 0, penalty: -net }
  const atkRoll = args.attackRoll != null && Number.isFinite(Number(args.attackRoll)) ? Number(args.attackRoll) : C.d100Detail(diceOpts).roll
  const atkRes = C.judge(atkRoll, atkSkillVal, 'regular')
  lines.push(`发动方检定：d100 = ${atkRoll}${diceSuffix(net)} vs ${skillName} ${atkSkillVal} → ${atkRes.result}`)
  let defense = args.defense ?? 'dodge'
  if (args.surprise || stT.conditions.unconscious || stT.conditions.stunned || stT.conditions.dead) defense = 'none'
  let success = false
  let defInfo = null
  let counterStrike = false
  if (defense === 'none') {
    success = args.surprise ? atkRes.result !== '大失败' : atkRes.ok
    lines.push('目标无法应对（被突袭/无行动能力/放弃防御）。')
  } else if (defense === 'dodge') {
    const dodgeV = args.defenseSkillValue != null ? num(args.defenseSkillValue, 0) : skillValueOf(stT, '闪避').value
    const defDice = stT.conditions.suppressed ? { bonus: 0, penalty: 1 } : { bonus: 0, penalty: 0 }
    const dRoll = args.defenseRoll != null && Number.isFinite(Number(args.defenseRoll)) ? Number(args.defenseRoll) : C.d100Detail(defDice).roll
    const dRes = C.judge(dRoll, dodgeV, 'regular')
    defInfo = { type: 'dodge', skill: '闪避', skillValue: dodgeV, roll: dRoll, result: dRes.result }
    success = atkRes.ok && atkRes.rank > dRes.rank
    lines.push(`目标闪避：d100 = ${dRoll}${stT.conditions.suppressed ? '（被压制惩罚骰）' : ''} vs 闪避 ${dodgeV} → ${dRes.result}${success ? '；发动方成功' : '；目标闪避成功（平手算目标胜）'}`)
  } else if (defense === 'fightback' || defense === 'counter') {
    const cs = String(args.counterSkill ?? (defense === 'counter' ? skillName : '格斗(斗殴)')).trim()
    const cV = args.defenseSkillValue != null ? num(args.defenseSkillValue, 0) : skillValueOf(stT, cs).value
    const defDice = stT.conditions.suppressed ? { bonus: 0, penalty: 1 } : { bonus: 0, penalty: 0 }
    const dRoll = args.defenseRoll != null && Number.isFinite(Number(args.defenseRoll)) ? Number(args.defenseRoll) : C.d100Detail(defDice).roll
    const dRes = C.judge(dRoll, cV, 'regular')
    defInfo = { type: defense, skill: cs, skillValue: cV, roll: dRoll, result: dRes.result }
    if (dRes.ok && dRes.rank > atkRes.rank) {
      if (defense === 'fightback') counterStrike = true
      success = false
      lines.push(`目标反击：d100 = ${dRoll} vs ${cs} ${cV} → ${dRes.result}${defense === 'fightback' ? '；目标反击胜出，对发动方造成伤害' : '；目标以战技反击胜出（效果由 KP 裁定）'}`)
    } else {
      success = atkRes.ok && atkRes.rank >= dRes.rank
      lines.push(`目标反击：d100 = ${dRoll} vs ${cs} ${cV} → ${dRes.result}${success ? '；发动方战技成功（平手算发动方胜）' : '；发动方战技失败'}`)
    }
  } else {
    throw new Error(`未知 defense「${defense}」。可用 dodge / fightback / counter / none。`)
  }
  const condT = { ...stT.conditions }
  const condA = { ...stA.conditions }
  if (counterStrike) {
    const cw = pickMeleeWeapon(stT, args.targetWeapon)
    const cDm = rollDamage(cw.damage ?? '1D3+DB', { db: stT.db ?? '0', extreme: false, penetrating: false, distance: null, baseRange: parseRangeInfo(cw.range).base })
    const cRes = applyDamageToParticipant(b, atkRef.key, { amount: cDm.total })
    lines.push(`反击伤害：${stT.name} 以 ${cw.name} ${cDm.detail}`)
    lines.push(...damageResultLines(cRes, stA.name))
  }
  if (success) {
    const effectLines = []
    if (/脱离|挣脱|摆脱/.test(maneuver)) {
      delete condA.suppressed; delete condA.grappled
      commitActor(b, atkRef.p, stA, stA.hp.current, condA)
      effectLines.push('效果：发动方脱离压制（移除被压制/被抓住状态）。')
    } else if (/缴械|卸除|夺/.test(maneuver)) {
      condT.disarmed = true
      effectLines.push('效果：目标被缴械/物品被夺（状态“被缴械”，武器脱手）。')
    } else if (/压制|擒|锁喉|抓住|控制/.test(maneuver)) {
      condT.suppressed = true
      effectLines.push('效果：目标被压制（其后续行动承受 1 个惩罚骰；或所有盟友对目标的行动获得 1 个奖励骰）。')
    } else if (/推倒|撞倒|摔倒|撞落|推落|推出|推下/.test(maneuver)) {
      condT.prone = true
      effectLines.push('效果：目标倒地（若被推落/撞出，按高度由 KP 另判坠落伤害）。')
    } else if (/击晕|打晕/.test(maneuver)) {
      condT.stunned = true
      effectLines.push('效果（可选规则）：目标眩晕（next 行动等由 KP 裁定，下一轮解除）。')
    } else {
      effectLines.push('效果：战技成功，按 KP 对「' + maneuver + '」的描述结算。')
    }
    if (!/脱离|挣脱|摆脱/.test(maneuver)) commitActor(b, tgtRef.p, stT, stT.hp.current, condT)
    lines.push(...effectLines)
  } else if (!counterStrike) {
    lines.push('结果：战技未成功，目标保持原状。')
    if (atkRes.result === '大失败') lines.push('大失败：KP 可裁定发动方失衡、倒地或反被压制等后果。')
  }
  const curT = actorState(b, tgtRef.p)
  lines.push(`【当前状态】${stT.name}：HP ${curT.hp.current}/${curT.hp.max}｜状态：${conditionText(curT.conditions)}`)
  const growth = atkRes.ok ? addCombatGrowthMark(atkRef, stA, skillName, net) : { eligible: false, marked: null, added: false, blocked: 'check-failed' }
  if (growth.added) lines.push(`成长标记：${growth.marked}`)
  return {
    text: lines.join('\n'),
    data: { kind: 'maneuver', maneuver, attacker: stA.name, target: stT.name, skill: skillName, roll: atkRoll, result: atkRes.result, defense: defInfo, success, counterStrike, ...growthData(growth) },
  }
}

/* ---------------- 治疗与恢复 ---------------- */
function findSheetOrParticipant(b, name) {
  if (b) {
    try {
      const ref = resolveParticipant(b, name)
      return { mode: 'battle', key: ref.key, p: ref.p, st: actorState(b, ref.p) }
    } catch { /* fall through to sheet lookup */ }
  }
  const file = C.findSheetFile(name)
  if (!file) throw new Error(`找不到参战者或角色卡「${name}」。`)
  const sheet = C.readJson(file)
  if (!sheet) throw new Error(`角色卡读取失败：${file}`)
  const st = stateFromSheet(sheet)
  return { mode: 'sheet', file, st }
}

function commitHealTarget(b, tgt, hpCurrent, conditions) {
  const cond = cleanConditions(conditions)
  if (tgt.mode === 'battle') {
    commitActor(b, tgt.p, tgt.st, hpCurrent, cond)
    return
  }
  const prevActive = C.getActive()
  const sheet = C.readJson(tgt.file)
  if (!sheet) throw new Error(`角色卡读取失败：${tgt.file}`)
  const prevHp = sheet.derived?.hp
  sheet.derived = { ...(sheet.derived ?? {}) }
  sheet.derived.hp = prevHp && typeof prevHp === 'object'
    ? { ...prevHp, current: hpCurrent, max: tgt.st.hp.max }
    : { current: hpCurrent, max: tgt.st.hp.max }
  sheet.conditions = cond
  C.persistSheet(sheet)
  if (prevActive?.name && prevActive.name !== sheet.name) {
    const af = C.findSheetFile(prevActive.name)
    if (af) C.setActive(prevActive.name, af)
  }
}

function rollHealCheck(args, st, skillName, difficulty = 'regular') {
  const val = args.skillValue != null ? num(args.skillValue, 0) : skillValueOf(st, skillName).value
  const bonus = Math.max(0, num(args.bonus, 0))
  const penalty = Math.max(0, num(args.penalty, 0))
  const net = clamp(bonus - penalty, -2, 2)
  const diceOpts = net >= 0 ? { bonus: net, penalty: 0 } : { bonus: 0, penalty: -net }
  const roll = args.roll != null && Number.isFinite(Number(args.roll)) ? Number(args.roll) : C.d100Detail(diceOpts).roll
  const res = C.judge(roll, val, difficulty)
  return { roll, val, difficulty, res, net, skillName }
}

export function healCombat(args = {}) {
  const action = String(args.action ?? '').trim()
  const b = loadBattle(args.campaign ?? C.currentCampaignName())
  const target = findSheetOrParticipant(b, args.name)
  const st = target.st
  const cond = { ...st.conditions }
  const hp = { ...st.hp }
  if (cond.dead) throw new Error(`${st.name} 已死亡，无法治疗。`)
  const name = st.name
  const lines = []
  const before = hp.current
  const skillName = String(args.skill ?? (action === 'medicine' ? '医学' : '急救')).trim()
  let healerSt = st
  if (args.healer) {
    try {
      const hb = b
      if (hb) {
        const ref = resolveParticipant(hb, args.healer)
        healerSt = actorState(hb, ref.p)
      } else {
        const f = C.findSheetFile(args.healer)
        if (!f) throw new Error('not found')
        healerSt = stateFromSheet(C.readJson(f))
      }
    } catch {
      const f = C.findSheetFile(args.healer)
      if (f) healerSt = stateFromSheet(C.readJson(f))
      else throw new Error(`找不到治疗者「${args.healer}」。`)
    }
  }
  let firstAidTime = null
  if (action === 'firstAid') {
    if (cond.firstAidUsed) throw new Error(`${name} 已接受过急救（规则：急救只能尝试一次；无法再次使用急救，请考虑医学或恢复）。`)
    if (hp.current >= hp.max && !cond.dying && !cond.unconscious) throw new Error(`${name} 未受伤，无需急救。`)
    firstAidTime = { forced: args.force === true, elapsedMinutes: null, note: '' }
    let timeNote = ''
    if (args.force === true) {
      timeNote = 'KP 明确覆盖（force=true）：跳过急救 1 小时时限校验。'
    } else {
      const campName = args.campaign ?? b?.campaign ?? C.currentCampaignName()
      const now = TM.gameNow(campName)
      if (!now) {
        timeNote = '未设置战役游戏时钟（coc_time），无法校验急救 1 小时时限；本次按允许处理，建议先设置游戏时钟。'
      } else if (!st.injuredAt) {
        timeNote = '未记录受伤时间（injuredAt），无法校验急救 1 小时时限；本次按 1 小时内允许处理。'
      } else {
        const injuredDate = TM.parseGameTime(st.injuredAt)
        if (!injuredDate) {
          timeNote = `受伤时间记录无效（${st.injuredAt}），无法校验急救 1 小时时限；本次按允许处理。`
        } else {
          const elapsedMin = (now.getTime() - injuredDate.getTime()) / 60000
          firstAidTime.elapsedMinutes = Math.round(elapsedMin * 100) / 100
          if (elapsedMin > 60 + 1e-9) {
            throw new Error(`${name} 最近一次受伤于 ${TM.displayOf(injuredDate, true)}，当前游戏时间 ${TM.displayOf(now, true)}，已过去约 ${Math.floor(elapsedMin)} 分钟，超过急救 1 小时（60 分钟）时限：伤后超过 1 小时不能进行急救。如 KP 明确裁定可以覆盖，请传 force=true。`)
          }
          timeNote = `距最近一次受伤约 ${Math.max(0, Math.floor(elapsedMin))} 分钟（≤60 分钟），在急救 1 小时时限内。`
        }
      }
    }
    firstAidTime.note = timeNote
    const chk = rollHealCheck(args, healerSt, skillName, 'regular')
    lines.push(`【急救】${name}${args.healer ? `（治疗者：${args.healer}）` : ''}｜${skillName} ${chk.val}｜d100=${chk.roll}${diceSuffix(chk.net)} → ${chk.res.result}`)
    if (timeNote) lines.push(timeNote)
    if (chk.res.ok) {
      cond.firstAidUsed = true
      if (cond.dying && !cond.stabilized) {
        hp.current = 1
        cond.stabilized = true
        cond.firstAidUsed = true
        lines.push('急救成功：濒死角色以 1 点临时生命值稳定下来（仍为濒死状态；之后每小时做一次体质检定；只有稳定后才能用医学治疗）。')
      } else {
        const gain = 1
        hp.current = Math.min(hp.max, hp.current + gain)
        cond.firstAidUsed = true
        lines.push(`急救成功：恢复 1 点生命值（${before} → ${hp.current}）。`)
      }
    } else {
      cond.firstAidUsed = true
      lines.push(`急救失败：本次未恢复生命值${cond.dying ? '；仍为濒死状态，下一轮结束继续体质检定' : ''}。急救机会已用掉（再次尝试视为孤注，由 KP 裁定）。`)
    }
    commitHealTarget(b, target, hp.current, cond)
  } else if (action === 'medicine') {
    if (cond.dying && !cond.stabilized) throw new Error(`${name} 处于濒死且尚未由急救稳定：必须先用急救（action=firstAid）成功稳定，才能用医学治疗。`)
    const difficulty = args.difficulty ? String(args.difficulty) : (args.notSameDay === true ? 'hard' : 'regular')
    const chk = rollHealCheck(args, healerSt, skillName, difficulty)
    lines.push(`【医学】${name}${args.healer ? `（治疗者：${args.healer}）` : ''}｜${skillName} ${chk.val}｜d100=${chk.roll}${diceSuffix(chk.net)} → ${chk.res.result}${difficulty === 'hard' ? '（困难：非当天治疗）' : ''}`)
    if (chk.res.ok) {
      const gain = C.die(3)
      hp.current = Math.min(hp.max, hp.current + gain)
      if (cond.dying && cond.stabilized) {
        cond.dying = false
        cond.stabilized = false
        lines.push(`医学成功：移除濒死标记并恢复 ${gain} 点生命值（${before} → ${hp.current}）。`)
      } else {
        lines.push(`医学成功：恢复 ${gain} 点生命值（${before} → ${hp.current}）。${cond.unconscious ? '目标仍处于昏迷（是否苏醒由 KP 裁定，可用 coc_combat condition clear unconscious）。' : ''}`)
      }
    } else {
      lines.push('医学失败：未恢复生命值。')
    }
    commitHealTarget(b, target, hp.current, cond)
  } else if (action === 'recovery') {
    if (cond.dying) throw new Error(`${name} 处于濒死状态：先稳定/治疗，不能进行每周重伤恢复检定。`)
    if (!cond.majorWound) throw new Error(`${name} 没有重伤标记，不能做每周重伤恢复检定（轻伤用 action=daily）。`)
    const chk = rollHealCheck(args, st, 'CON', 'regular')
    lines.push(`【每周重伤恢复】${name}｜体质检定 CON ${chk.val}｜d100=${chk.roll}${diceSuffix(chk.net)} → ${chk.res.result}`)
    if (chk.res.rank >= 3) {
      const gain = C.die(3) + C.die(3)
      hp.current = Math.min(hp.max, hp.current + gain)
      cond.majorWound = false
      lines.push(`极难/大成功：恢复 2D3 = ${gain} 点生命值（${before} → ${hp.current}），并擦除重伤标记。`)
    } else if (chk.res.ok) {
      const gain = C.die(3)
      hp.current = Math.min(hp.max, hp.current + gain)
      lines.push(`成功：恢复 1D3 = ${gain} 点生命值（${before} → ${hp.current}）。`)
    } else if (chk.res.result === '大失败') {
      lines.push('大失败：未恢复生命值；KP 可裁定出现并发症/永久伤残。')
    } else {
      lines.push('失败：本周未恢复生命值。')
    }
    if (cond.majorWound && hp.current * 2 >= hp.max) {
      cond.majorWound = false
      lines.push(`生命值恢复到一半以上（${hp.current}/${hp.max}）：重伤标记擦除。`)
    }
    commitHealTarget(b, target, hp.current, cond)
  } else if (action === 'daily') {
    if (cond.majorWound) throw new Error(`${name} 带有重伤标记：请用 action=recovery 做每周体质检定，不能进行每日 +1 恢复。`)
    if (cond.dying) throw new Error(`${name} 处于濒死状态，无法进行每日恢复。`)
    if (hp.current >= hp.max) lines.push(`${name} 生命值已满（${hp.current}/${hp.max}），无需每日恢复。`)
    else {
      hp.current = Math.min(hp.max, hp.current + 1)
      lines.push(`【每日恢复】${name}：无重伤标记，+1 HP（${before} → ${hp.current}/${hp.max}）。`)
    }
    commitHealTarget(b, target, hp.current, cond)
  } else if (action === 'dyingCheck') {
    if (!cond.dying) throw new Error(`${name} 当前不处于濒死状态。`)
    if (cond.stabilized) {
      const chk = rollHealCheck(args, st, 'CON', 'regular')
      lines.push(`【每小时体质检定（已稳定）】${name}｜CON ${chk.val}｜d100=${chk.roll}${diceSuffix(chk.net)} → ${chk.res.result}`)
      if (chk.res.ok) lines.push('撑过这一小时：仍保持稳定（1 点临时生命值）。')
      else {
        hp.current = 0
        cond.stabilized = false
        lines.push('失败：失去 1 点临时生命值，重新陷入濒死（需要再次急救稳定；未稳定时每轮结束做体质检定）。')
      }
    } else {
      const chk = rollHealCheck(args, st, 'CON', 'regular')
      lines.push(`【濒死体质检定】${name}｜CON ${chk.val}｜d100=${chk.roll}${diceSuffix(chk.net)} → ${chk.res.result}`)
      if (!chk.res.ok) {
        cond.dead = true; cond.dying = false; cond.unconscious = true
        lines.push('失败：死亡。')
      } else lines.push('成功：撑过本轮（仍濒死，下一轮结束再次检定）。')
    }
    commitHealTarget(b, target, hp.current, cond)
  } else {
    throw new Error(`未知 action「${action}」。可用 firstAid / medicine / recovery / daily / dyingCheck。`)
  }
  lines.push(`【当前状态】${name}：HP ${hp.current}/${hp.max}｜状态：${conditionText(cond)}`)
  return {
    text: lines.join('\n'),
    data: {
      kind: 'heal', action, name, hpAfter: hp.current, maxHp: hp.max, conditions: cleanConditions(cond),
      injuryElapsedMinutes: firstAidTime ? firstAidTime.elapsedMinutes : null,
      force: firstAidTime ? firstAidTime.forced : false,
      firstAidTime,
    },
  }
}
