// madness.js — CoC 7e 第八章「理智」：完整疯狂表（表Ⅶ–表Ⅹ）、理智状态机、发作/潜伏/治疗/自救规则
// 数据：data/tables/madness.json（由规则书 PDF 第八章抽取生成）。
// 状态保存在角色卡的 `madness` 字段中，随 coc_sheet / coc_load_sheet 存档一起保存。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import { PKG_ROOT } from './core.js'

const ROUND_MS = 10 * 60 * 1000 // 即时发作：每轮 10 分钟（规则书表Ⅶ）
const HOUR_MS = 60 * 60 * 1000
const MAX_TEMP_MS = 24 * HOUR_MS // 超过即视为旧版真实时间戳（临时疯狂总时长 1D10 小时）
const TEMP_CAP_MS = 10 * HOUR_MS // 旧数据迁移的安全上限：1D10 小时的最大值

export const TYPE_LABELS = { temporary: '临时性疯狂', indefinite: '不定性疯狂', permanent: '永久性疯狂' }
export const PHASE_LABELS = { bout: '疯狂发作中', latent: '潜伏期' }
export const BOUT_KIND_LABELS = { immediate: '即时症状（表Ⅶ，逐轮处理）', summary: '总结症状（表Ⅷ，快进处理）' }
export const TABLE_TITLES = { immediate: '表Ⅶ 疯狂发作·即时症状', summary: '表Ⅷ 疯狂发作·总结症状', phobia: '表Ⅸ 恐惧症状表', mania: '表Ⅹ 躁狂症状表' }

/* ---------------- 表数据 ---------------- */
let cache = null
export function loadTables() {
  if (cache) return cache
  try {
    cache = JSON.parse(fs.readFileSync(path.join(PKG_ROOT, 'data', 'tables', 'madness.json'), 'utf8'))
  } catch {
    cache = { boutImmediate: [], boutSummary: [], phobias: [], manias: [] }
  }
  return cache
}

export function tableRows(kind) {
  const t = loadTables()
  const map = { immediate: t.boutImmediate, bout: t.boutImmediate, summary: t.boutSummary, phobia: t.phobias, mania: t.manias }
  return map[kind] ?? []
}

/** 掷表：kind = immediate | summary | phobia | mania；roll 可指定（KP 直接选结果）。 */
export function rollTable(kind, roll) {
  const rows = tableRows(kind)
  if (!rows.length) throw new Error('疯狂表数据为空：请检查 data/tables/madness.json 是否随插件安装。')
  const n = rows.length
  const r = roll != null ? Math.max(1, Math.min(n, Math.floor(Number(roll)) || 1)) : C.die(n)
  const e = rows[r - 1]
  return { kind, roll: r, entry: { roll: e.roll, name: e.name, latin: e.latin ?? '', desc: e.desc ?? '' } }
}

export function formatTableResult(res) {
  const e = res.entry
  const die = res.kind === 'phobia' || res.kind === 'mania' ? '1d100' : '1d10'
  const latin = e.latin ? `（${e.latin}）` : ''
  const name = res.kind === 'phobia' || res.kind === 'mania' ? `${e.name}${latin}` : e.name
  return `${TABLE_TITLES[res.kind] ?? res.kind} ${die} = ${res.roll}：${name} —— ${e.desc}`
}

/* ---------------- 损失表达式（最大值用于大失败与习惯恐惧） ---------------- */
function lossPart(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/\s+/g, '')
  if (!s) throw new Error('理智损失表达式为空，应为数字、骰子表达式（如 1D6）或 "成功损失/失败损失"（如 1/1d6）。')
  const m = s.match(/^(\d*)d(\d+)([+-]\d+)?$/)
  if (m) {
    const n = Math.min(200, Number(m[1]) || 1)
    const faces = Number(m[2])
    if (!Number.isFinite(faces) || faces < 2 || faces > 1000) throw new Error(`无法解析理智损失表达式：${raw}`)
    const mod = Number(m[3] || 0)
    return { expr: s, n, faces, mod, min: Math.max(0, n + mod), max: Math.max(0, n * faces + mod) }
  }
  const v = Number(s)
  if (Number.isFinite(v) && v >= 0) return { expr: s, flat: v, min: v, max: v }
  throw new Error(`无法解析理智损失表达式：${raw}`)
}

/** 解析 "成功/失败" 损失表达式，得到两段的最小/最大值；max 为本次遭遇的最大理智损失。 */
export function parseLoss(spec) {
  const raw = String(spec ?? '0/0').trim()
  const parts = raw.split('/').map((x) => x.trim())
  if (parts.length > 2) throw new Error(`无法解析理智损失表达式：${spec}（格式应为 "成功损失/失败损失"，如 1/1d6）`)
  const success = lossPart(parts[0] || '0')
  const failure = lossPart(parts[1] || parts[0] || '0')
  return { success, failure, max: Math.max(success.max, failure.max) }
}

export function rollLossPart(p) {
  if (p.flat != null) return Math.max(0, Math.floor(p.flat))
  let sum = 0
  for (let i = 0; i < p.n; i++) sum += C.die(p.faces)
  return Math.max(0, sum + p.mod)
}

/* ---------------- 角色卡上的疯狂状态 ---------------- */
function dayKey(d = new Date()) {
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}
export { dayKey }

function logState(state, type, text, at) {
  if (!state) return
  state.history.push({ at: (at instanceof Date ? at : new Date()).toISOString(), type, text })
  if (state.history.length > 120) state.history.splice(0, state.history.length - 120)
}

function naiveOfDate(d) {
  const x = d instanceof Date ? d : new Date(d)
  const p = (n) => String(n).padStart(2, '0')
  return `${x.getFullYear()}-${p(x.getMonth() + 1)}-${p(x.getDate())}T${p(x.getHours())}:${p(x.getMinutes())}:${p(x.getSeconds())}`
}

/** 解析无时区的游戏挂钟时间（本地时间），无效返回 null。 */
function parseNaive(input) {
  if (input == null || input === '') return null
  if (input instanceof Date) return Number.isFinite(input.getTime()) ? new Date(input.getTime()) : null
  const s = String(input).trim().replace('：', ':').replace(/\//g, '-')
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?$/)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3])
  const hh = m[4] == null ? 0 : Number(m[4]), mi = m[5] == null ? 0 : Number(m[5]), ss = m[6] == null ? 0 : Number(m[6])
  const d = new Date(y, mo - 1, day, hh, mi, ss, 0)
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day || d.getHours() !== hh || d.getMinutes() !== mi || d.getSeconds() !== ss) return null
  return d
}

function shortNaive(naive) {
  return String(naive ?? '').slice(0, 16).replace('T', ' ')
}

function dateOrNull(value) {
  if (value == null) return null
  const d = value instanceof Date ? new Date(value.getTime()) : new Date(value)
  return Number.isFinite(d.getTime()) ? d : null
}

export function maxSanity(sheet) {
  const mythos = Number(sheet?.skills?.['克苏鲁神话']) || 0
  return Math.max(0, 99 - mythos)
}

export function setSan(sheet, value) {
  if (!sheet) return value
  const max = maxSanity(sheet)
  const cur = Math.max(0, Math.min(max, Math.round(Number(value) || 0)))
  sheet.derived = sheet.derived ?? {}
  const old = sheet.derived.san
  sheet.derived.san = old && typeof old === 'object' ? { ...old, current: cur, max } : { current: cur, max }
  return cur
}

export function ensureMadness(sheet) {
  if (!sheet) return null
  const m = sheet.madness && typeof sheet.madness === 'object' ? sheet.madness : {}
  const state = {
    type: ['temporary', 'indefinite', 'permanent'].includes(m.type) ? m.type : null,
    phase: ['bout', 'latent'].includes(m.phase) ? m.phase : null,
    bout: m.bout && typeof m.bout === 'object' ? m.bout : null,
    since: m.since ?? '',
    tempUntil: m.tempUntil ?? '',
    tempUntilAt: m.tempUntilAt ?? '',
    dailyLoss: m.dailyLoss && typeof m.dailyLoss === 'object' ? { date: m.dailyLoss.date ?? '', lost: Number(m.dailyLoss.lost) || 0 } : { date: '', lost: 0 },
    phobias: Array.isArray(m.phobias) ? m.phobias : [],
    manias: Array.isArray(m.manias) ? m.manias : [],
    mythosInsanities: Number(m.mythosInsanities) || 0,
    realityResist: !!m.realityResist,
    keyConnection: m.keyConnection ?? '',
    keyConnectionLost: !!m.keyConnectionLost,
    encounters: m.encounters && typeof m.encounters === 'object' ? m.encounters : {},
    history: Array.isArray(m.history) ? m.history : [],
  }
  sheet.madness = state
  return state
}

function removeBackgroundLine(sheet, line) {
  if (!sheet || !line || typeof sheet.background !== 'string') return false
  if (!sheet.background.includes(line)) return false
  sheet.background = sheet.background.replace(line, '').replace(/\n{3,}/g, '\n\n').trim()
  return true
}

export function addSymptom(sheet, state, kind, entry, now = new Date()) {
  const list = kind === 'phobia' ? state.phobias : state.manias
  const name = entry.name
  if (list.some((x) => x.name === name)) return null
  const bgEntry = `【${kind === 'phobia' ? '恐惧症' : '躁狂症'}】${name}${entry.latin ? `（${entry.latin}）` : ''}：${entry.desc ?? ''}`
  const item = { roll: entry.roll, name, latin: entry.latin ?? '', desc: entry.desc ?? '', since: now.toISOString(), bgEntry }
  list.push(item)
  if (sheet && typeof sheet.background === 'string') {
    sheet.background = sheet.background.trim() ? `${sheet.background.trim()}\n${bgEntry}` : bgEntry
  }
  return item
}

export function removeSymptom(sheet, state, kind, ref) {
  const list = kind === 'phobia' ? state.phobias : state.manias
  let idx = -1
  if (typeof ref === 'number' || /^\d+$/.test(String(ref ?? ''))) {
    const n = Number(ref)
    if (n >= 1 && n <= list.length) idx = n - 1
  }
  if (idx < 0 && ref != null) {
    const q = String(ref).trim()
    idx = list.findIndex((x) => x.name === q || x.name.includes(q))
  }
  if (idx < 0) return null
  const [item] = list.splice(idx, 1)
  removeBackgroundLine(sheet, item.bgEntry)
  return item
}

export function addSymptomFromTable(sheet, { kind, roll, name, now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡，无法记录恐惧症/躁狂症。')
  const k = kind === 'mania' ? 'mania' : 'phobia'
  let entry
  if (name) {
    const rows = tableRows(k)
    entry = rows.find((e) => e.name === name || e.name.includes(name))
    if (!entry) throw new Error(`${k === 'phobia' ? '恐惧症' : '躁狂症'}表里找不到「${name}」。`)
  } else {
    entry = rollTable(k, roll).entry
  }
  const item = addSymptom(sheet, state, k, entry, now instanceof Date ? now : new Date())
  return { kind: k, entry, item, table: k }
}

/* ---------------- 发作 ---------------- */
export function triggerBout(sheet, state, opts = {}) {
  const when = opts.now instanceof Date ? opts.now : new Date()
  const anchorClock = opts.anchorClock === true || (opts.anchorClock == null && opts.now instanceof Date)
  const kind = opts.kind === 'summary' ? 'summary' : 'immediate'
  const immediate = kind === 'immediate'
  const rows = tableRows(immediate ? 'immediate' : 'summary')
  if (!rows.length) throw new Error('疯狂发作表为空：请检查 data/tables/madness.json')
  const roll = opts.symptomRoll != null ? Math.max(1, Math.min(10, Math.floor(Number(opts.symptomRoll)) || 1)) : C.die(10)
  const e = rows[roll - 1]
  const bout = { kind, roll, name: e.name, desc: e.desc, startedAt: when.toISOString() }
  if (immediate) {
    const rounds = opts.rounds != null ? Math.max(1, Math.floor(Number(opts.rounds)) || 1) : C.die(10)
    bout.rounds = rounds
    bout.remainingRounds = rounds
  } else {
    const hours = opts.hours != null ? Math.max(1, Math.floor(Number(opts.hours)) || 1) : C.die(10)
    bout.hours = hours
    bout.remainingHours = hours
  }
  bout.untilAt = anchorClock ? naiveOfDate(new Date(when.getTime() + boutDurationMs(bout))) : ''
  if (roll === 9) {
    const src = rollTable('phobia', opts.fearRoll)
    bout.fear = { roll: src.roll, ...src.entry }
    if (!immediate) addSymptom(sheet, state, 'phobia', src.entry, when)
  }
  if (roll === 10) {
    const src = rollTable('mania', opts.maniaRoll)
    bout.mania = { roll: src.roll, ...src.entry }
    if (!immediate) addSymptom(sheet, state, 'mania', src.entry, when)
  }
  if (roll === 3 && !immediate && sheet) {
    // 表Ⅷ-3 遍体鳞伤：HP 减少到疯狂前的一半（不会造成重伤）
    const hpCur = C.derivedNum(sheet?.derived, 'hp')
    if (Number.isFinite(hpCur) && hpCur > 0) {
      const next = Math.floor(hpCur / 2)
      const hpObj = sheet.derived.hp
      if (hpObj && typeof hpObj === 'object') {
        hpObj.current = next
      } else {
        sheet.derived.hp = { current: next, max: Number.isFinite(Number(hpObj)) ? Number(hpObj) : hpCur }
      }
      bout.hpBefore = hpCur
      bout.hpAfter = next
    }
  }
  state.bout = bout
  state.phase = 'bout'
  return bout
}

export function boutSummaryText(bout) {
  if (!bout) return ''
  const kindLabel = BOUT_KIND_LABELS[bout.kind] ?? bout.kind
  const dur = bout.kind === 'immediate' ? `剩余 ${bout.remainingRounds ?? bout.rounds} 轮` : `剩余 ${bout.remainingHours ?? bout.hours} 小时`
  const lines = [`发作（${kindLabel}）：${bout.roll}) ${bout.name} —— ${bout.desc}（${dur}）`]
  if (bout.fear) lines.push(`  ↳ 恐惧源：表Ⅸ 1d100 = ${bout.fear.roll}：${bout.fear.name}${bout.fear.latin ? `（${bout.fear.latin}）` : ''}${bout.kind === 'summary' ? '（已加入恐惧症）' : '（发作期间想象其存在）'}`)
  if (bout.mania) lines.push(`  ↳ 躁狂诱因：表Ⅹ 1d100 = ${bout.mania.roll}：${bout.mania.name}${bout.mania.latin ? `（${bout.mania.latin}）` : ''}${bout.kind === 'summary' ? '（已加入躁狂症）' : '（发作期间沉溺其中）'}`)
  if (bout.hpBefore != null) lines.push(`  ↳ 遍体鳞伤：HP ${bout.hpBefore} → ${bout.hpAfter}（不会造成重伤）`)
  return lines.join('\n')
}

/** 触发疯狂（临时性/不定性）：处理持续时间、发作、神话副作用。 */
export function triggerInsanity(sheet, state, opts = {}) {
  const when = opts.now instanceof Date ? opts.now : new Date()
  const anchorClock = opts.anchorClock === true || (opts.anchorClock == null && opts.now instanceof Date)
  const type = opts.type === 'indefinite' ? 'indefinite' : 'temporary'
  const lines = []
  if (type === 'temporary') {
    // 注意随机顺序：先临时性疯狂总时长 1D10 小时，再发作症状与时长
    const totalHours = opts.tempHours != null ? Math.max(1, Math.floor(Number(opts.tempHours)) || 1) : C.die(10)
    const deadline = new Date(when.getTime() + totalHours * HOUR_MS)
    state.tempUntil = deadline.toISOString()
    state.tempUntilAt = anchorClock ? naiveOfDate(deadline) : ''
    lines.push(anchorClock
      ? `临时性疯狂持续 1D10 = ${totalHours} 小时（约至 ${shortNaive(state.tempUntilAt)} 游戏时间）`
      : `临时性疯狂持续 1D10 = ${totalHours} 小时（约至 ${state.tempUntil.slice(0, 16).replace('T', ' ')} UTC）`)
  } else {
    state.tempUntil = ''
    state.tempUntilAt = ''
  }
  state.type = type
  state.since = state.since || when.toISOString()
  state.phase = 'bout'
  state.bout = null
  const bout = triggerBout(sheet, state, { kind: opts.boutKind, now: when, anchorClock, symptomRoll: opts.symptomRoll, hours: opts.hours, rounds: opts.rounds, fearRoll: opts.fearRoll, maniaRoll: opts.maniaRoll })
  lines.push(boutSummaryText(bout))
  if (opts.mythos && sheet) {
    const m = applyMythosInsanity(sheet, state)
    lines.push(`✦ 克苏鲁神话副作用：${state.mythosInsanities === 1 ? '首次' : `第 ${state.mythosInsanities} 次`}神话引发的疯狂 → 克苏鲁神话 +${m.gain}（现 ${m.total}%），最大理智值降为 ${m.maxSan}`)
  }
  logState(state, 'bout', `${TYPE_LABELS[type]}发作：${bout.roll}) ${bout.name}`, when)
  return { type, bout, lines }
}

export function applyMythosInsanity(sheet, state) {
  sheet.skills = sheet.skills && typeof sheet.skills === 'object' ? sheet.skills : {}
  const cur = Number(sheet.skills['克苏鲁神话']) || 0
  state.mythosInsanities = (Number(state.mythosInsanities) || 0) + 1
  const gain = state.mythosInsanities === 1 ? 5 : 1
  sheet.skills['克苏鲁神话'] = cur + gain
  const max = maxSanity(sheet)
  const sanCur = C.derivedNum(sheet.derived, 'san')
  sheet.derived = sheet.derived ?? {}
  const old = sheet.derived.san
  sheet.derived.san = old && typeof old === 'object' ? { ...old, max, current: Number.isFinite(sanCur) ? Math.min(sanCur, max) : sanCur } : { current: Number.isFinite(sanCur) ? Math.min(sanCur, max) : sanCur, max }
  return { gain, total: sheet.skills['克苏鲁神话'], maxSan: max }
}

/** 临时疯狂到期时间：有时钟/有游戏锚点时用游戏挂钟；无时钟时回退为旧 tempUntil 墙钟。 */
function tempDeadlineFor(state, gameMode = false) {
  if (!state) return null
  const anchored = parseNaive(state.tempUntilAt)
  if (anchored) return gameMode ? anchored : null
  if (!state.tempUntil) return null
  const t = Date.parse(state.tempUntil)
  return Number.isFinite(t) ? new Date(t) : null
}

function boutDurationMs(bout) {
  if (!bout) return 0
  if (bout.kind === 'summary') {
    const h = Number(bout.remainingHours ?? bout.hours)
    return Math.max(0, Number.isFinite(h) ? h : 0) * HOUR_MS
  }
  const r = Number(bout.remainingRounds ?? bout.rounds)
  return Math.max(0, Number.isFinite(r) ? r : 0) * ROUND_MS
}

function setBoutRemaining(bout, leftMs) {
  if (!bout) return
  const left = Math.max(0, Number(leftMs) || 0)
  if (bout.kind === 'summary') {
    bout.remainingHours = left === 0 ? 0 : Math.round((left / HOUR_MS) * 1e6) / 1e6
  } else {
    bout.remainingRounds = left === 0 ? 0 : Math.max(1, Math.ceil(left / ROUND_MS))
  }
}

function expireTemporary(state, when, gameMode = false) {
  if (state?.type !== 'temporary') return false
  const deadline = tempDeadlineFor(state, gameMode)
  if (!deadline || when.getTime() < deadline.getTime()) return false
  logState(state, 'recover', '临时性疯狂持续时间结束，恢复', when)
  state.type = null
  state.phase = null
  state.bout = null
  state.tempUntil = ''
  state.tempUntilAt = ''
  state.since = ''
  return true
}

/**
 * 给旧数据补游戏时间锚点（仅有时钟时调用）：
 * - 旧版 tempUntil 是真实时间 ISO，若剩余超过 1D10 上限，按 10 小时重锚，避免出现“约 100 年后到期”；
 * - 旧发作期没有 untilAt，按当前游戏时间 + 剩余时长补锚，之后由绝对 deadline 推进。
 */
function ensureGameAnchors(state, now) {
  if (!state) return false
  let changed = false
  if (state.type === 'temporary' && !parseNaive(state.tempUntilAt) && state.tempUntil) {
    const t = Date.parse(state.tempUntil)
    if (Number.isFinite(t)) {
      const remain = t - now.getTime()
      const deadline = remain > MAX_TEMP_MS ? new Date(now.getTime() + TEMP_CAP_MS) : new Date(t)
      state.tempUntil = deadline.toISOString()
      state.tempUntilAt = naiveOfDate(deadline)
      changed = true
    }
  }
  if (state.phase === 'bout' && state.bout && !parseNaive(state.bout.untilAt)) {
    state.bout.untilAt = naiveOfDate(new Date(now.getTime() + boutDurationMs(state.bout)))
    changed = true
  }
  return changed
}

/**
 * 把状态结算到某个游戏时刻。有时钟时先补锚点/按绝对 deadline 更新剩余量并结束发作；
 * 无时钟时只沿用旧行为检查 tempUntil。expireTemporary 始终在 bout 免疫判断之前执行。
 */
function syncStateToTime(state, when, gameMode = false) {
  const result = { changed: false, endedBout: false, expiredTemporary: false, typeAfterBout: null }
  if (!state) return result
  let changed = false
  if (gameMode) {
    if (ensureGameAnchors(state, when)) changed = true
    if (state.phase === 'bout' && state.bout) {
      const deadline = parseNaive(state.bout.untilAt)
      if (deadline) {
        const leftMs = deadline.getTime() - when.getTime()
        const oldR = state.bout.remainingRounds
        const oldH = state.bout.remainingHours
        if (leftMs <= 0) {
          setBoutRemaining(state.bout, 0)
          endBoutInternal(state, when)
          result.endedBout = true
          result.typeAfterBout = state.type
          changed = true
        } else {
          setBoutRemaining(state.bout, leftMs)
          if (oldR !== state.bout.remainingRounds || oldH !== state.bout.remainingHours) changed = true
        }
      }
    }
  }
  if (expireTemporary(state, when, gameMode)) {
    result.expiredTemporary = true
    changed = true
  }
  result.changed = changed
  return result
}

/**
 * 供 time.js 在 setGameTime / advanceGameTime 后调用：结算单张角色卡并返回可序列化结果。
 * mode='advance'：按绝对 deadline（缺锚点的旧数据先补锚）结算到 after；
 * mode='set'：旧墙钟 tempUntil 按旧时钟→新时钟的偏移重锚（超过上限则钳到 10 小时）；
 * 已锚定的 deadline 始终按绝对游戏时间，不受重复调用影响（幂等）。
 */
export function settleMadnessClock(sheet, opts = {}) {
  const state = ensureMadness(sheet)
  const out = {
    changed: false, messages: [], endedBout: false, expiredTemporary: false, migrated: false,
    data: { type: null, phase: null, tempUntil: '', tempUntilAt: '', bout: null, remainingRounds: null, remainingHours: null },
  }
  if (!state) return out
  const after = dateOrNull(opts.after)
  if (!after) return out
  const before = dateOrNull(opts.before)
  const wallNow = dateOrNull(opts.wallNow) ?? new Date()
  const mode = opts.mode === 'set' ? 'set' : 'advance'
  const messages = []
  let changed = false

  // 旧数据迁移：只有 tempUntil（墙钟或旧版游戏时间 ISO），没有 tempUntilAt 游戏锚点。
  if (state.type === 'temporary' && state.tempUntil && !parseNaive(state.tempUntilAt)) {
    const t = Date.parse(state.tempUntil)
    if (Number.isFinite(t)) {
      const oldDeadline = new Date(t)
      if (mode === 'set') {
        const refOld = before ?? wallNow
        let remain = oldDeadline.getTime() - refOld.getTime()
        if (!Number.isFinite(remain)) remain = 0
        const clamped = remain > MAX_TEMP_MS
        if (clamped) remain = TEMP_CAP_MS
        const deadline = new Date(after.getTime() + Math.max(0, remain))
        state.tempUntil = deadline.toISOString()
        state.tempUntilAt = naiveOfDate(deadline)
        changed = true
        out.migrated = true
        messages.push(clamped
          ? `检测到旧版真实时间戳：临时性疯狂已按 1D10 小时上限重锚到 ${shortNaive(state.tempUntilAt)}。`
          : `临时性疯狂截止已按游戏时钟重锚到 ${shortNaive(state.tempUntilAt)}。`)
      } else {
        const refOld = before ?? after
        const remain = oldDeadline.getTime() - refOld.getTime()
        if (remain > MAX_TEMP_MS) {
          const deadline = new Date(refOld.getTime() + TEMP_CAP_MS)
          state.tempUntil = deadline.toISOString()
          state.tempUntilAt = naiveOfDate(deadline)
          messages.push(`检测到旧版真实时间戳：临时性疯狂已按 1D10 小时上限重锚到 ${shortNaive(state.tempUntilAt)}。`)
        } else {
          state.tempUntilAt = naiveOfDate(oldDeadline)
        }
        changed = true
        out.migrated = true
      }
    }
  }

  // 已锚定的临时疯狂：让 tempUntil 与游戏挂钟保持一致（兼容只读 tempUntil 的展示/旧调用）。
  if (state.type === 'temporary' && parseNaive(state.tempUntilAt)) {
    const anchored = parseNaive(state.tempUntilAt)
    if (!state.tempUntil || Date.parse(state.tempUntil) !== anchored.getTime()) {
      state.tempUntil = anchored.toISOString()
      changed = true
    }
  }

  // 旧发作期没有游戏 deadline：推进时按“推进前 + 剩余时长”补锚；调时按新时钟保留剩余时长。
  if (state.phase === 'bout' && state.bout && !parseNaive(state.bout.untilAt)) {
    const ref = mode === 'advance' ? (before ?? after) : after
    state.bout.untilAt = naiveOfDate(new Date(ref.getTime() + boutDurationMs(state.bout)))
    changed = true
  }

  const synced = syncStateToTime(state, after, true)
  if (synced.changed) changed = true
  out.endedBout = synced.endedBout
  out.expiredTemporary = synced.expiredTemporary
  if (synced.endedBout) {
    const t = synced.typeAfterBout
    messages.push(t ? `疯狂发作结束：进入${TYPE_LABELS[t] ?? t}潜伏期。` : '疯狂发作结束。')
  }
  if (synced.expiredTemporary) messages.push('临时性疯狂持续时间结束：恢复正常。')
  out.changed = changed
  out.messages = messages
  out.data = {
    type: state.type, phase: state.phase, tempUntil: state.tempUntil, tempUntilAt: state.tempUntilAt ?? '',
    bout: state.bout, remainingRounds: state.bout?.remainingRounds ?? null, remainingHours: state.bout?.remainingHours ?? null,
    endedBout: out.endedBout, expiredTemporary: out.expiredTemporary, migrated: out.migrated,
  }
  return out
}

function endBoutInternal(state, when) {
  state.bout = null
  state.phase = state.type ? 'latent' : null
  if (state.type) logState(state, 'latent', `${TYPE_LABELS[state.type]}进入潜伏期：任何额外的理智损失都会立刻再次发作`, when)
}

/* ---------------- 理智检定主流程 ---------------- */
/**
 * 进行 SAN 检定并推进疯狂状态机。返回 { text, data }；若传入 sheet 会原地修改（调用方负责 persistSheet）。
 * args: { sheet, current, loss, bonus, penalty, label, source, mythos, boutKind, force, now }
 */
export function runSanCheck(args = {}) {
  const sheet = args.sheet ?? null
  const gameMode = args.now instanceof Date
  const when = gameMode ? args.now : new Date()
  const state = sheet ? ensureMadness(sheet) : null
  const before = Number(args.current ?? C.derivedNum(sheet?.derived, 'san'))
  if (!Number.isFinite(before)) throw new Error('当前没有可用的理智值：请传 current，或先用 coc_load_sheet / coc_sheet use 载入角色卡。')
  const label = args.label ? `（${args.label}）` : ''
  const lines = []
  const data = { before, label: args.label ?? '' }

  if (state) syncStateToTime(state, when, gameMode)

  // 发作期间免疫进一步的理智检定/损失
  if (state && state.phase === 'bout' && args.force !== true) {
    return {
      text: `当前正处于疯狂发作中（${state.bout?.roll ?? ''}) ${state.bout?.name ?? '发作'}）：发作期间免疫进一步的理智检定与理智损失。发作结束后若触发源仍在场，需补做理智检定；如 KP 判定必须现在检定可传 force=true。`,
      data: { skipped: true, reason: 'in-bout-immunity', before, after: before },
    }
  }

  // 习惯恐惧：对同一来源累计损失达到其最大理智损失后不再损失
  const srcKey = String(args.source ?? '').trim()
  let enc = null
  if (state && srcKey) {
    if (!state.encounters[srcKey]) state.encounters[srcKey] = { cap: 0, lost: 0 }
    enc = state.encounters[srcKey]
  }
  const lossSpec = parseLoss(args.loss ?? '1/1d6')
  if (enc) {
    if (!(enc.cap > 0)) enc.cap = lossSpec.max
  }
  if (enc && enc.lost >= enc.cap) {
    return {
      text: `（习惯恐惧）对「${srcKey}」已经习惯了（累计损失 ${enc.lost}/${enc.cap}，已达该来源的最大理智损失）：本次不再进行理智检定、不再损失理智值。注意幕间成长时累计值 −1，恐惧会随时间回来。`,
      data: { skipped: true, reason: 'habituated', before, after: before, source: srcKey, lost: enc.lost, cap: enc.cap },
    }
  }

  const d = C.d100Detail({ bonus: args.bonus, penalty: args.penalty })
  const j = C.judge(d.roll, before, 'regular')
  const fumble = j.result === '大失败'
  let delta = fumble ? lossSpec.max : (j.ok ? rollLossPart(lossSpec.success) : rollLossPart(lossSpec.failure))
  if (!Number.isFinite(delta) || delta < 0) delta = 0
  let habNote = ''
  if (enc) {
    const room = Math.max(0, enc.cap - enc.lost)
    const applied = Math.min(delta, room)
    enc.lost += applied
    if (delta > applied) habNote = `（习惯恐惧：本次损失被限制为 ${applied} 点，累计 ${enc.lost}/${enc.cap}）`
    if (enc.lost >= enc.cap) habNote += '——已对该来源习惯，之后再遇不再损失理智'
    delta = applied
  }
  const after = Math.max(0, before - delta)
  const threshold = Math.max(1, Math.ceil(before / 5))
  if (state) {
    if (state.dailyLoss.date !== dayKey(when)) state.dailyLoss = { date: dayKey(when), lost: 0 }
    state.dailyLoss.lost += delta
    if (delta >= 1) state.realityResist = false
  }
  if (sheet) setSan(sheet, after)

  lines.push(`SAN 检定${label}：1d100 = ${d.roll} → ${fumble ? '大失败' : (j.ok ? '成功' : '失败')}，损失 ${delta} 点理智：${before} → ${after}`)
  if (fumble) lines.push(`✦ 大失败：损失本次遭遇的最大理智值 ${lossSpec.max} 点。`)
  if (habNote) lines.push(habNote)

  let currentAfter = after
  const triggered = { temporary: false, indefinite: false, bout: false, int: null, permanent: false }

  if (sheet && state) {
    if (after <= 0) {
      // 归零：永久性疯狂
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      state.tempUntil = ''
      state.tempUntilAt = ''
      state.since = state.since || when.toISOString()
      logState(state, 'permanent', '理智归零：永久性疯狂', when)
      triggered.permanent = true
      lines.push('✦ 理智归零：永久性疯狂（角色退场）。克苏鲁神话知识永远改变了调查员——KP 可以与玩家一起描写这个结局。')
      data.permanent = true
    } else if (state.type !== 'permanent') {
      const wasLatent = (state.type === 'temporary' || state.type === 'indefinite') && state.phase === 'latent'
      if (wasLatent && delta >= 1) {
        // 潜伏期任何额外理智损失 → 立刻再次发作
        state.phase = 'bout'
        state.bout = null
        const bout = triggerBout(sheet, state, { kind: args.boutKind, now: when, anchorClock: gameMode })
        lines.push(`⚠ 潜伏期再次遭受理智损失（${delta} 点）：${TYPE_LABELS[state.type]}立刻再次发作！`)
        lines.push(boutSummaryText(bout))
        if (args.mythos) {
          const m = applyMythosInsanity(sheet, state)
          lines.push(`✦ 克苏鲁神话副作用：克苏鲁神话 +${m.gain}（现 ${m.total}%），最大理智值降为 ${m.maxSan}`)
        }
        logState(state, 'bout', `潜伏期再发作：${bout.roll}) ${bout.name}`, when)
        triggered.bout = true
      } else if (delta >= 1) {
        const dailyThreshold = state.dailyLoss.lost >= threshold
        const temporaryCandidate = delta >= 5
        if (dailyThreshold) {
          // 不定性疯狂：一天内累计损失 ≥ 当前理智的 1/5
          triggered.indefinite = true
          const r = triggerInsanity(sheet, state, { type: 'indefinite', now: when, anchorClock: gameMode, boutKind: args.boutKind, mythos: args.mythos })
          triggered.bout = true
          lines.push(`⚠ 一天内累计损失 ${state.dailyLoss.lost} 点 ≥ 当前理智的 1/5（阈值 ${threshold}）：陷入不定性疯狂！`)
          lines.push(...r.lines)
        } else if (temporaryCandidate) {
          // 单次 ≥5 → 智力检定，成功才进入临时性疯狂
          const intv = Number(sheet.attributes?.INT)
          if (Number.isFinite(intv)) {
            const id = C.d100Detail({})
            const ij = C.judge(id.roll, intv, 'regular')
            triggered.int = { roll: id.roll, target: intv, ok: ij.ok, result: ij.result }
            lines.push(`单次损失 ≥5：进行智力检定 → 1d100 = ${id.roll} ≤ INT ${intv}？${ij.ok ? '成功——明白了这一切的含义' : '失败——压抑了这段记忆'}（${ij.result}）`)
            if (ij.ok) {
              triggered.temporary = true
              const r = triggerInsanity(sheet, state, { type: 'temporary', now: when, anchorClock: gameMode, boutKind: args.boutKind, mythos: args.mythos })
              triggered.bout = true
              lines.push('⚠ 进入临时性疯狂，开始疯狂发作！')
              lines.push(...r.lines)
            } else {
              lines.push('（智力检定失败：抑制住了疯狂，不进入临时性疯狂；但今天累计的理智损失仍会计入不定性疯狂阈值。）')
            }
          } else {
            lines.push('⚠ 单次损失 ≥5：触发临时疯狂（智力检定成功才发作）——当前没有角色卡属性，无法自动进行 INT 检定。')
          }
        }
      }
    }
    currentAfter = C.derivedNum(sheet.derived, 'san')
    if (targetFromState(state) && after > 0 && currentAfter !== after) lines.push(`（最大理智值上限 = 99 − 克苏鲁神话 ${Number(sheet.skills?.['克苏鲁神话']) || 0} = ${maxSanity(sheet)}；当前理智调整为 ${currentAfter}）`)
    if (enc) data.habituation = { ...enc }
    data.state = { type: state.type, phase: state.phase, tempUntil: state.tempUntil, dailyLoss: state.dailyLoss, mythosInsanities: state.mythosInsanities }
  } else {
    // 无角色卡：只给提示
    if (delta >= 5 && delta > 0) lines.push('⚠ 单次损失 ≥5：触发临时疯狂（需通过 INT 检定才发作；载入角色卡后 coc_san 会自动处理）。')
    if (delta > 0 && delta >= threshold) lines.push('⚠ 单次损失 ≥ 当前理智的 1/5：可能触发不定性疯狂。')
    if (after <= 0) lines.push('✦ 理智归零：永久性疯狂。')
  }

  data.roll = d.roll
  data.ok = j.ok
  data.result = fumble ? '大失败' : (j.ok ? '成功' : '失败')
  data.fumble = fumble
  data.delta = delta
  data.after = currentAfter
  data.threshold = threshold
  data.triggered = triggered
  if (delta >= 1) {
    lines.push(`今日累计理智损失：${state ? state.dailyLoss.lost : delta}（不定性疯狂阈值：当前理智的 1/5 = ${threshold}）`)
  }
  return { text: lines.join('\n'), data }
}

/**
 * 自动理智损失（无需 SAN 检定）：阅读神话典籍、施法消耗理智、成为相信者等。
 * 跳过 SAN 检定/习惯恐惧/大失败，但照常推进每日累计与临时/不定性/永久性疯狂状态机。
 * args: { sheet, amount, label, mythos, boutKind, force, now }
 */
export function runSanLoss(args = {}) {
  const sheet = args.sheet ?? null
  const gameMode = args.now instanceof Date
  const when = gameMode ? args.now : new Date()
  const state = sheet ? ensureMadness(sheet) : null
  const before = Number(args.current ?? C.derivedNum(sheet?.derived, 'san'))
  if (!Number.isFinite(before)) throw new Error('当前没有可用的理智值：请传 current，或先用 coc_load_sheet / coc_sheet use 载入角色卡。')
  const label = args.label ? `（${args.label}）` : ''
  const lines = []
  const data = { before, label: args.label ?? '', auto: true }

  if (state) syncStateToTime(state, when, gameMode)

  // 发作期间免疫进一步的理智损失
  if (state && state.phase === 'bout' && args.force !== true) {
    return {
      text: `当前正处于疯狂发作中（${state.bout?.roll ?? ''}) ${state.bout?.name ?? '发作'}）：发作期间免疫进一步的理智损失。`,
      data: { skipped: true, reason: 'in-bout-immunity', before, after: before },
    }
  }

  let delta = Math.round(Number(args.amount) || 0)
  if (!Number.isFinite(delta) || delta < 0) delta = 0
  const after = Math.max(0, before - delta)
  const threshold = Math.max(1, Math.ceil(before / 5))
  if (state) {
    if (state.dailyLoss.date !== dayKey(when)) state.dailyLoss = { date: dayKey(when), lost: 0 }
    state.dailyLoss.lost += delta
    if (delta >= 1) state.realityResist = false
  }
  if (sheet) setSan(sheet, after)
  lines.push(`理智损失${label}（自动损失，无需检定）：-${delta} 点，${before} → ${after}`)

  let currentAfter = after
  const triggered = { temporary: false, indefinite: false, bout: false, int: null, permanent: false }

  if (sheet && state) {
    if (after <= 0) {
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      state.tempUntil = ''
      state.tempUntilAt = ''
      state.since = state.since || when.toISOString()
      logState(state, 'permanent', '理智归零：永久性疯狂', when)
      triggered.permanent = true
      lines.push('✦ 理智归零：永久性疯狂（角色退场）。克苏鲁神话知识永远改变了调查员——KP 可以与玩家一起描写这个结局。')
      data.permanent = true
    } else if (state.type !== 'permanent') {
      const wasLatent = (state.type === 'temporary' || state.type === 'indefinite') && state.phase === 'latent'
      if (wasLatent && delta >= 1) {
        state.phase = 'bout'
        state.bout = null
        const bout = triggerBout(sheet, state, { kind: args.boutKind, now: when, anchorClock: gameMode })
        lines.push(`⚠ 潜伏期再次遭受理智损失（${delta} 点）：${TYPE_LABELS[state.type]}立刻再次发作！`)
        lines.push(boutSummaryText(bout))
        if (args.mythos) {
          const m = applyMythosInsanity(sheet, state)
          lines.push(`✦ 克苏鲁神话副作用：克苏鲁神话 +${m.gain}（现 ${m.total}%），最大理智值降为 ${m.maxSan}`)
        }
        logState(state, 'bout', `潜伏期再发作：${bout.roll}) ${bout.name}`, when)
        triggered.bout = true
      } else if (delta >= 1) {
        const dailyThreshold = state.dailyLoss.lost >= threshold
        const temporaryCandidate = delta >= 5
        if (dailyThreshold) {
          triggered.indefinite = true
          const r = triggerInsanity(sheet, state, { type: 'indefinite', now: when, anchorClock: gameMode, boutKind: args.boutKind, mythos: args.mythos })
          triggered.bout = true
          lines.push(`⚠ 一天内累计损失 ${state.dailyLoss.lost} 点 ≥ 当前理智的 1/5（阈值 ${threshold}）：陷入不定性疯狂！`)
          lines.push(...r.lines)
        } else if (temporaryCandidate) {
          const intv = Number(sheet.attributes?.INT)
          if (Number.isFinite(intv)) {
            const id = C.d100Detail({})
            const ij = C.judge(id.roll, intv, 'regular')
            triggered.int = { roll: id.roll, target: intv, ok: ij.ok, result: ij.result }
            lines.push(`单次损失 ≥5：进行智力检定 → 1d100 = ${id.roll} ≤ INT ${intv}？${ij.ok ? '成功——明白了这一切的含义' : '失败——压抑了这段记忆'}（${ij.result}）`)
            if (ij.ok) {
              triggered.temporary = true
              const r = triggerInsanity(sheet, state, { type: 'temporary', now: when, anchorClock: gameMode, boutKind: args.boutKind, mythos: args.mythos })
              triggered.bout = true
              lines.push('⚠ 进入临时性疯狂，开始疯狂发作！')
              lines.push(...r.lines)
            } else {
              lines.push('（智力检定失败：抑制住了疯狂，不进入临时性疯狂；但今天累计的理智损失仍会计入不定性疯狂阈值。）')
            }
          } else {
            lines.push('⚠ 单次损失 ≥5：触发临时疯狂（智力检定成功才发作）——当前没有角色卡属性，无法自动进行 INT 检定。')
          }
        }
      }
    }
    currentAfter = C.derivedNum(sheet.derived, 'san')
    if (targetFromState(state) && after > 0 && currentAfter !== after) lines.push(`（最大理智值上限 = 99 − 克苏鲁神话 ${Number(sheet.skills?.['克苏鲁神话']) || 0} = ${maxSanity(sheet)}；当前理智调整为 ${currentAfter}）`)
    data.state = { type: state.type, phase: state.phase, tempUntil: state.tempUntil, dailyLoss: state.dailyLoss, mythosInsanities: state.mythosInsanities }
  } else {
    if (delta >= 5 && delta > 0) lines.push('⚠ 单次损失 ≥5：触发临时疯狂（需通过 INT 检定才发作；载入角色卡后会自动处理）。')
    if (delta > 0 && delta >= threshold) lines.push('⚠ 单次损失 ≥ 当前理智的 1/5：可能触发不定性疯狂。')
    if (after <= 0) lines.push('✦ 理智归零：永久性疯狂。')
  }

  data.delta = delta
  data.after = currentAfter
  data.threshold = threshold
  data.triggered = triggered
  if (delta >= 1) lines.push(`今日累计理智损失：${state ? state.dailyLoss.lost : delta}（不定性疯狂阈值：当前理智的 1/5 = ${threshold}）`)
  return { text: lines.join('\n'), data }
}

function targetFromState(state) {
  return !!state && (state.type === 'temporary' || state.type === 'indefinite')
}

/* ---------------- 状态展示 ---------------- */
export function madnessBrief(sheet) {
  const m = sheet?.madness
  if (!m || !m.type) return { type: null, text: '正常' }
  if (m.type === 'permanent') return { type: 'permanent', text: '永久性疯狂' }
  const phase = m.phase === 'bout' ? '发作中' : '潜伏期'
  return { type: m.type, phase: m.phase, text: `${TYPE_LABELS[m.type]}·${phase}` }
}

function fmtLocal(iso) {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return String(iso)
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`
}

export function statusText(sheet, now) {
  if (!sheet) return '当前没有载入角色卡。'
  const gameMode = now instanceof Date
  const ref = gameMode ? now : new Date()
  const state = ensureMadness(sheet)
  if (gameMode) syncStateToTime(state, ref, true)
  const san = C.derivedNum(sheet.derived, 'san')
  const max = maxSanity(sheet)
  const lines = [`调查员：${sheet.name ?? '—'}｜理智 ${san}/${max}（最大理智值 = 99 − 克苏鲁神话 ${Number(sheet.skills?.['克苏鲁神话']) || 0}）`]
  if (!state.type) {
    lines.push('疯狂状态：无（当前没有临时性/不定性/永久性疯狂）')
  } else {
    lines.push(`疯狂状态：${TYPE_LABELS[state.type]}${state.phase ? ` · ${PHASE_LABELS[state.phase]}` : ''}${state.permanent ? '' : ''}`)
    if (state.type === 'temporary' && tempDeadlineFor(state, gameMode)) {
      const deadline = tempDeadlineFor(state, gameMode)
      const mins = Math.max(0, Math.round((deadline.getTime() - ref.getTime()) / 60000))
      const label = gameMode && parseNaive(state.tempUntilAt) ? shortNaive(state.tempUntilAt) : fmtLocal(state.tempUntil || deadline.toISOString())
      lines.push(`  · 临时性疯狂总时长约至 ${label}（剩余约 ${Math.floor(mins / 60)} 小时 ${mins % 60} 分钟）；或在夜晚安全场所好好休息可提前恢复`)
    } else if (state.type === 'temporary' && state.tempUntilAt) {
      lines.push(`  · 临时性疯狂总时长约至 ${shortNaive(state.tempUntilAt)}（游戏时间；按游戏时钟结算剩余时长）；或在夜晚安全场所好好休息可提前恢复`)
    }
    if (state.phase === 'bout' && state.bout) {
      lines.push(...boutSummaryText(state.bout).split('\n').map((l) => `  · ${l}`))
      lines.push('  · 发作期间免疫进一步的理智检定；发作结束后进入潜伏期，任何额外理智损失都会再次发作')
    } else if (state.phase === 'latent') {
      lines.push('  · 潜伏期：任何额外理智损失（≥1 点）都会立刻再次发作；发作结束后若触发源仍在场需补做理智检定')
    }
    if (state.type === 'indefinite') lines.push('  · 不定性疯狂须通过治疗（treat）、心理治疗/自救（selfHelp）或幕间恢复；不会自行结束')
    if (state.type === 'permanent') lines.push('  · 永久性疯狂：角色退场，元叙事上已无法继续扮演')
  }
  lines.push(`恐惧症（${state.phobias.length}）：${state.phobias.map((x) => `${x.name}${x.latin ? `（${x.latin}）` : ''}`).join('、') || '无'}`)
  lines.push(`躁狂症（${state.manias.length}）：${state.manias.map((x) => `${x.name}${x.latin ? `（${x.latin}）` : ''}`).join('、') || '无'}`)
  const dk = dayKey(ref)
  const daily = state.dailyLoss.date === dk ? state.dailyLoss.lost : 0
  lines.push(`今日（${dk}）累计理智损失：${daily}（不定性疯狂阈值 = ceil(当前理智/5) = ${Math.max(1, Math.ceil((Number.isFinite(san) ? san : 0) / 5))}）`)
  lines.push(`关键连接：${state.keyConnection || '（未设定）'}${state.keyConnectionLost ? '〔已失去〕' : ''}；神话引发的疯狂累计 ${state.mythosInsanities} 次；幻觉抗性：${state.realityResist ? '有（下次失去理智值后消失）' : '无'}`)
  const encRows = Object.entries(state.encounters).filter(([, v]) => v && (Number(v.lost) > 0 || Number(v.cap) > 0))
  if (encRows.length) lines.push(`习惯恐惧记录：${encRows.map(([k, v]) => `${k} ${v.lost}/${v.cap}`).join('；')}`)
  const bg = typeof sheet.background === 'string' ? sheet.background.trim() : ''
  if (bg) lines.push(`背景条目（自救可选心理支柱；不含恐惧症/躁狂/创伤/神话条目）：${bg.replace(/\n/g, ' / ').slice(0, 400)}`)
  if (state.history.length) {
    lines.push('最近记录：')
    for (const h of state.history.slice(-5)) lines.push(`  · [${String(h.at).slice(0, 16).replace('T', ' ')}] ${h.text}`)
  }
  return lines.join('\n')
}

/* ---------------- 时间推进 ---------------- */
function advanceDurationLabel(rounds, hours, minutes) {
  const parts = []
  if (rounds > 0) parts.push(`${rounds} 轮`)
  if (hours > 0) parts.push(`${hours} 小时`)
  if (minutes > 0) parts.push(`${minutes} 分钟`)
  if (rounds > 0 && hours === 0 && minutes === 0) return `${rounds} 轮（${rounds * 10} 分钟）`
  return parts.join(' + ')
}

export function advanceTime(sheet, { rounds = 0, hours = 0, minutes = 0, now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const gameMode = now instanceof Date
  const base = gameMode ? now : new Date()
  const lines = []
  const r = Math.max(0, Math.floor(Number(rounds) || 0))
  const h = Math.max(0, Number(hours) || 0)
  const m = Math.max(0, Number(minutes) || 0)
  const elapsedMs = r * ROUND_MS + h * HOUR_MS + m * 60 * 1000
  const elapsedMin = Math.round((elapsedMs / 60000) * 1e9) / 1e9
  const targetMs = base.getTime() + elapsedMs
  const endAt = new Date(targetMs)
  if (gameMode) ensureGameAnchors(state, base)

  if (state.phase === 'bout' && state.bout) {
    const kind = state.bout.kind === 'summary' ? 'summary' : 'immediate'
    let deadline = null
    if (gameMode) {
      deadline = parseNaive(state.bout.untilAt)
      if (!deadline) {
        deadline = new Date(base.getTime() + boutDurationMs(state.bout))
        state.bout.untilAt = naiveOfDate(deadline)
      }
    }
    if (elapsedMs > 0) {
      // 有时钟：用绝对 deadline 与目标时刻之差，避免重复推进造成双重扣除。
      // 无时钟：沿用旧字段 remainingRounds/remainingHours 递减，作为回退行为。
      const leftMs = deadline ? Math.max(0, deadline.getTime() - targetMs) : Math.max(0, boutDurationMs(state.bout) - elapsedMs)
      setBoutRemaining(state.bout, leftMs)
      const label = advanceDurationLabel(r, h, m)
      lines.push(kind === 'immediate'
        ? `推进 ${label}：即时疯狂发作剩余 ${state.bout.remainingRounds} 轮`
        : `推进 ${label}：总结性疯狂发作剩余 ${state.bout.remainingHours} 小时`)
      if (leftMs <= 0) {
        const endedType = state.type
        endBoutInternal(state, endAt)
        lines.push(endedType ? `发作结束：进入${TYPE_LABELS[endedType]}潜伏期。` : '发作结束。')
      }
    }
  }

  if (expireTemporary(state, endAt, gameMode)) {
    lines.push('临时性疯狂持续时间结束：恢复正常。')
  } else if (state.phase === 'latent' && state.type === 'temporary') {
    const deadline = tempDeadlineFor(state, gameMode)
    if (deadline) {
      const left = Math.max(0, Math.ceil((deadline.getTime() - targetMs) / 60000))
      lines.push(`临时性疯狂剩余约 ${Math.floor(left / 60)} 小时 ${left % 60} 分钟。`)
    }
  }
  if (!lines.length) lines.push('时间推进没有改变疯狂状态。')
  return { text: lines.join('\n'), data: { type: state.type, phase: state.phase, tempUntil: state.tempUntil, tempUntilAt: state.tempUntilAt ?? '', bout: state.bout, elapsedMinutes: elapsedMin } }
}

export function endBout(sheet, now) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const gameMode = now instanceof Date
  const when = gameMode ? now : new Date()
  if (gameMode) {
    const synced = syncStateToTime(state, when, true)
    if (synced.endedBout) {
      if (synced.expiredTemporary) {
        return { text: '疯狂发作结束，且临时性疯狂持续时间已到：恢复正常。', data: { type: state.type, phase: state.phase } }
      }
      return {
        text: `疯狂发作结束：${state.type ? `进入${TYPE_LABELS[state.type]}潜伏期（之后任何额外理智损失都会立刻再次发作）` : '恢复正常'}。`,
        data: { type: state.type, phase: state.phase },
      }
    }
    if (synced.expiredTemporary) {
      return { text: '临时性疯狂持续时间已到：恢复正常。', data: { type: state.type, phase: state.phase } }
    }
  }
  if (state.phase !== 'bout') return { text: '当前没有正在进行的疯狂发作。', data: { type: state.type, phase: state.phase } }
  endBoutInternal(state, when)
  if (state.type === 'temporary' && expireTemporary(state, when, gameMode)) {
    return { text: '疯狂发作结束，且临时性疯狂持续时间已到：恢复正常。', data: { type: state.type, phase: state.phase } }
  }
  return {
    text: `疯狂发作结束：${state.type ? `进入${TYPE_LABELS[state.type]}潜伏期（之后任何额外理智损失都会立刻再次发作）` : '恢复正常'}。`,
    data: { type: state.type, phase: state.phase },
  }
}

export function endTemporary(sheet, now) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  if (state.type === 'indefinite') throw new Error('不定性疯狂不会自行结束：需要通过 treat（每月治疗）、selfHelp（自救，使用关键连接可从不定性疯狂恢复）或心理咨询处理。')
  if (state.type === 'permanent') throw new Error('永久性疯狂无法恢复。')
  if (state.type !== 'temporary') return { text: '当前没有临时性疯狂需要结束。', data: { type: null, phase: null } }
  logState(state, 'recover', '临时性疯狂结束（1D10 小时已到 / 夜晚安全场所休息）')
  state.type = null
  state.phase = null
  state.bout = null
  state.tempUntil = ''
  state.tempUntilAt = ''
  state.since = ''
  return { text: '临时性疯狂结束：恢复正常（1D10 小时已到，或夜晚在安全场所好好休息）。', data: { type: null, phase: null } }
}

/* ---------------- 现实认知检定 ---------------- */
export function realityCheck(sheet, { now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const gameMode = now instanceof Date
  const when = gameMode ? now : new Date()
  if (gameMode) syncStateToTime(state, when, true)
  if (state.phase === 'bout') {
    return { text: '发作期间无法进行现实认知检定（发作中免疫任何进一步的理智检定与损失）。', data: { skipped: true, reason: 'in-bout' } }
  }
  const before = C.derivedNum(sheet.derived, 'san')
  const d = C.d100Detail({})
  const j = C.judge(d.roll, before, 'regular')
  const lines = [`现实认知检定：1d100 = ${d.roll}，当前理智 ${before} → ${j.result}`]
  const data = { roll: d.roll, ok: j.ok, result: j.result, before }
  if (j.ok) {
    state.realityResist = true
    logState(state, 'reality', '现实认知检定成功：看穿幻觉，获得对抗幻觉的抗性（直到下次失去理智值）', when)
    lines.push('成功：看穿所有幻觉，并对幻觉获得抗性，直到下次失去理智值。')
  } else {
    const after = setSan(sheet, before - 1)
    state.realityResist = false
    lines.push(`失败：损失 1 点理智值（${before} → ${after}）${j.result === '大失败' ? '（大失败）' : ''}。`)
    data.after = after
    if (after <= 0) {
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      lines.push('✦ 理智归零：永久性疯狂。')
      data.permanent = true
    } else if (state.type === 'temporary' || state.type === 'indefinite') {
      const bout = triggerBout(sheet, state, { kind: 'immediate', now: when, anchorClock: gameMode })
      lines.push('⚠ 处于潜在疯狂中：立刻进入疯狂发作！')
      lines.push(boutSummaryText(bout))
      logState(state, 'bout', `现实认知检定失败引发发作：${bout.roll}) ${bout.name}`, when)
      data.bout = true
    }
  }
  data.type = state.type
  data.phase = state.phase
  return { text: lines.join('\n'), data }
}

/* ---------------- 每月治疗（私人护理 / 收容所） ---------------- */
export function treat(sheet, { mode = 'private', threshold, now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const when = now instanceof Date ? now : new Date()
  if (state.type === 'permanent') throw new Error('永久性疯狂无法治疗（角色已退场）。')
  if (state.type !== 'indefinite') {
    throw new Error('只有不定性疯狂需要并可以接受每月治疗；临时性疯狂会在 1D10 小时后（或安全休息后）自行结束。')
  }
  const m = String(mode).toLowerCase() === 'asylum' ? 'asylum' : 'private'
  const th = m === 'asylum' ? Math.max(5, Math.min(95, Math.floor(Number(threshold) || 50))) : 95
  const d = C.d100Detail({})
  const roll = d.roll
  const lines = [`每月治疗（${m === 'asylum' ? `收容所，成功阈值 01–${th}` : '私人护理，成功阈值 01–95'}）：1d100 = ${roll}`]
  const data = { mode: m, roll, threshold: th, success: false }
  const refuse = roll >= 96
  if (refuse) {
    const loss = C.rollExpr('1d6')
    const before = C.derivedNum(sheet.derived, 'san')
    const after = setSan(sheet, before - loss.total)
    lines.push(`96–100：拒绝治疗 → 失去 1D6 = ${loss.total} 点理智值（${before} → ${after}），下个月的治疗也不会有进展。`)
    logState(state, 'treat', `治疗被拒绝：理智 ${before} → ${after}`, when)
    data.lost = loss.total
    data.after = after
    if (after <= 0) {
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      lines.push('✦ 理智归零：永久性疯狂。')
      data.permanent = true
    }
    return { text: lines.join('\n'), data }
  }
  const success = roll <= th
  data.success = success
  if (!success) {
    lines.push('治疗没有起到任何正面或负面作用；下个月可以再试。')
    logState(state, 'treat', '治疗无效', when)
    return { text: lines.join('\n'), data }
  }
  lines.push('治疗成功：')
  // 先恢复 1D3 点理智值，随后以恢复后的当前理智进行一次理智检定，成功则从不定性疯狂中恢复
  const gain = C.rollExpr('1d3')
  const before = C.derivedNum(sheet.derived, 'san')
  const after = setSan(sheet, before + gain.total)
  lines.push(`理智恢复 1D3 = ${gain.total}：${before} → ${after}${after < before + gain.total ? `（最大理智值上限 ${maxSanity(sheet)}）` : ''}`)
  data.gain = gain.total
  data.after = after
  const check = C.d100Detail({})
  const sj = C.judge(check.roll, after, 'regular')
  lines.push(`随后理智检定：1d100 = ${check.roll} ≤ ${after}？${sj.ok ? '成功' : '失败'}（${sj.result}）`)
  data.sanCheck = { roll: check.roll, ok: sj.ok, result: sj.result, target: after }
  if (sj.ok) {
    state.type = null
    state.phase = null
    state.bout = null
    state.tempUntil = ''
    state.tempUntilAt = ''
    state.since = ''
    lines.push('✦ 理智检定成功：从不定性疯狂中恢复。')
    logState(state, 'recover', '每月治疗成功，从不定性疯狂恢复', when)
    data.recovered = true
  } else {
    lines.push('理智检定失败：仍处于不定性疯狂，下个月可以再次尝试治疗。')
    logState(state, 'treat', '治疗成功但理智检定失败：未恢复', when)
  }
  return { text: lines.join('\n'), data }
}

/* ---------------- 心理治疗（每月，可恢复 SAN / 大失败损失） ---------------- */
export function psychotherapy(sheet, { target, cure, now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const when = now instanceof Date ? now : new Date()
  const t = Math.max(1, Math.floor(Number(target) || 50))
  const d = C.d100Detail({})
  const j = C.judge(d.roll, t, 'regular')
  const lines = [`心理治疗（目标 ${t}）：1d100 = ${d.roll} → ${j.result}`]
  const data = { roll: d.roll, ok: j.ok, result: j.result, target: t }
  if (j.result === '大失败') {
    const loss = C.rollExpr('1d6')
    const before = C.derivedNum(sheet.derived, 'san')
    const after = setSan(sheet, before - loss.total)
    lines.push(`大失败：患者失去 1D6 = ${loss.total} 点理智值（${before} → ${after}），且治疗关系破裂。`)
    logState(state, 'psychotherapy', `心理治疗大失败：理智 −${loss.total}`, when)
    data.lost = loss.total
    data.after = after
    if (after <= 0) {
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      data.permanent = true
      lines.push('✦ 理智归零：永久性疯狂。')
    }
    return { text: lines.join('\n'), data }
  }
  if (!j.ok) {
    lines.push('失败：不增加理智值。')
    logState(state, 'psychotherapy', '心理治疗失败', when)
    return { text: lines.join('\n'), data }
  }
  if (cure && (cure.kind === 'phobia' || cure.kind === 'mania') && (cure.index != null || cure.name != null)) {
    const before = C.derivedNum(sheet.derived, 'san')
    const c = C.d100Detail({})
    const cj = C.judge(c.roll, before, 'regular')
    lines.push(`治愈症状随后理智检定：1d100 = ${c.roll} ≤ ${before}？${cj.ok ? '成功' : '失败'}（${cj.result}）`)
    data.sanCheck = { roll: c.roll, ok: cj.ok, result: cj.result, target: before }
    if (cj.result === '大失败') {
      const loss = C.rollExpr('1d6')
      const after = setSan(sheet, before - loss.total)
      lines.push(`✖ 任一检定大失败：患者失去 1D6 = ${loss.total} 点理智值（${before} → ${after}）。`)
      data.lost = loss.total
      data.after = after
      if (after <= 0) {
        state.type = 'permanent'
        state.phase = null
        state.bout = null
        data.permanent = true
        lines.push('✦ 理智归零：永久性疯狂。')
      }
      return { text: lines.join('\n'), data }
    }
    if (cj.ok) {
      const removed = removeSymptom(sheet, state, cure.kind, cure.index ?? cure.name)
      if (removed) {
        lines.push(`✦ 治愈${cure.kind === 'phobia' ? '恐惧症' : '躁狂症'}「${removed.name}」并已从背景中移除（代替理智恢复奖励，本次不获得理智值）。`)
        data.cured = removed.name
        logState(state, 'psychotherapy', `治愈${cure.kind === 'phobia' ? '恐惧症' : '躁狂症'}：${removed.name}`, when)
      } else {
        lines.push('（没有找到要治愈的症状，本次没有奖励。）')
      }
    } else {
      lines.push('理智检定失败：症状未治愈，也没有理智恢复。')
    }
    return { text: lines.join('\n'), data }
  }
  const gain = C.rollExpr('1d3')
  const before = C.derivedNum(sheet.derived, 'san')
  const after = setSan(sheet, before + gain.total)
  lines.push(`成功：理智 +1D3 = ${gain.total}（${before} → ${after}${after < before + gain.total ? `，上限 ${maxSanity(sheet)}` : ''}）。`)
  logState(state, 'psychotherapy', `心理治疗成功：理智 +${gain.total}`, when)
  data.gain = gain.total
  data.after = after
  return { text: lines.join('\n'), data }
}

/* ---------------- 自救 ---------------- */
export function selfHelp(sheet, { anchor, keyConnection = false, removeAnchor = false, newKeyConnection, now } = {}) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const gameMode = now instanceof Date
  const when = gameMode ? now : new Date()
  if (gameMode) syncStateToTime(state, when, true)
  if (state.type === 'permanent') throw new Error('永久性疯狂无法自救（角色已退场）。')
  if (state.phase === 'bout') throw new Error('疯狂发作期间无法进行自救（先结束发作或推进时间）。')
  const before = C.derivedNum(sheet.derived, 'san')
  if (!Number.isFinite(before)) throw new Error('角色卡没有理智值。')
  const useKey = keyConnection === true
  const keyText = useKey ? (state.keyConnection || String(anchor ?? '').trim()) : ''
  if (useKey && state.keyConnectionLost) throw new Error('关键连接已失去：不能再用它进行自救（可先通过新的背景条目重新建立关键连接）。')
  if (useKey && !keyText) throw new Error('尚未设定关键连接：请用 anchor 指定背景条目，或用 coc_madness { action: "setKey", text } 设定。')
  const anchorText = String(anchor ?? keyText ?? '').trim()
  if (!anchorText) throw new Error('请用 anchor 指定作为心理支柱的背景条目（不能是恐惧症/躁狂症/创伤/神话相关条目）。')
  const d = C.d100Detail({ bonus: useKey ? 1 : 0 })
  const j = C.judge(d.roll, before, 'regular')
  const lines = [`自救（心理支柱：${anchorText}${useKey ? `；使用关键连接「${keyText}」→ 奖励骰` : ''}）：1d100 = ${d.roll}${useKey ? `（十位 ${d.tens.join('/')}）` : ''} → ${j.ok ? '成功' : '失败'}（${j.result}）`]
  const data = { roll: d.roll, ok: j.ok, result: j.result, before, anchor: anchorText, keyConnection: useKey }
  if (j.ok) {
    const gain = C.rollExpr('1d6')
    const after = setSan(sheet, before + gain.total)
    lines.push(`成功：理智 +1D6 = ${gain.total}（${before} → ${after}${after < before + gain.total ? `，上限 ${maxSanity(sheet)}` : ''}）。`)
    data.gain = gain.total
    data.after = after
    if (useKey && state.type === 'indefinite') {
      // 使用关键连接成功：除了理智恢复，还从不定性疯狂中恢复
      state.type = null
      state.phase = null
      state.bout = null
      state.tempUntil = ''
      state.tempUntilAt = ''
      state.since = ''
      lines.push('✦ 关键连接发挥了作用：从不定性疯狂中恢复过来。')
      data.recovered = true
    }
    if (j.result === '大成功' || j.result === '极难成功') {
      if (j.result === '大成功') {
        const newKey = String(newKeyConnection ?? '').trim()
        if (newKey) {
          state.keyConnection = newKey
          state.keyConnectionLost = false
          lines.push(`✦ 大成功（01）：立即指定新的关键连接「${newKey}」（取代过去丢失/现有的关键连接）。`)
          data.newKeyConnection = newKey
        } else {
          lines.push('✦ 大成功（01）：可以立即指定一个新的关键连接，取代过去丢失的关键连接（调用时传 newKeyConnection 即可记录）。')
        }
      }
    }
    logState(state, 'selfHelp', `自救成功：理智 +${gain.total}${data.recovered ? '，从不定性疯狂恢复' : ''}`, when)
  } else {
    const after = setSan(sheet, before - 1)
    lines.push(`失败：理智 −1（${before} → ${after}）。需要据此适当修改这条背景${removeAnchor ? '（已移除）' : '（如要直接删除该背景条目请用 coc_sheet patch）'}${useKey ? '，并失去关键连接。' : '。'}`)
    data.after = after
    if (useKey) {
      state.keyConnectionLost = true
      state.keyConnection = ''
      lines.push(`关键连接「${keyText}」已失去。`)
      data.keyConnectionLost = true
    }
    const removed = removeAnchor ? removeBackgroundLine(sheet, anchorText) : false
    if (removed) lines.push(`已从背景中移除心理支柱：「${anchorText}」。`)
    data.backgroundRemoved = removed
    logState(state, 'selfHelp', `自救失败：理智 −1${useKey ? '，失去关键连接' : ''}`, when)
    if (after <= 0) {
      state.type = 'permanent'
      state.phase = null
      state.bout = null
      data.permanent = true
      lines.push('✦ 理智归零：永久性疯狂。')
    }
  }
  return { text: lines.join('\n'), data }
}

/* ---------------- 幕间：习惯恐惧累计 −1 ---------------- */
export function interludeTick(sheet) {
  if (!sheet) return []
  const state = ensureMadness(sheet)
  const lines = []
  for (const [name, enc] of Object.entries(state.encounters)) {
    if (!enc || !(Number(enc.lost) > 0)) continue
    const before = Number(enc.lost) || 0
    enc.lost = Math.max(0, before - 1)
    lines.push(`习惯恐惧「${name}」：累计损失 ${before} → ${enc.lost}（上限 ${enc.cap}）`)
  }
  return lines
}

/** 兼容旧 coc_table：返回 { text, data } */
export function tableResult(kind, roll) {
  const k = ['immediate', 'bout'].includes(kind) ? 'immediate' : ['summary', 'phobia', 'mania'].includes(kind) ? (kind === 'summary' ? 'summary' : kind) : 'immediate'
  const res = rollTable(k, roll)
  return { text: formatTableResult(res), data: { table: k, roll: res.roll, name: res.entry.name, latin: res.entry.latin, desc: res.entry.desc } }
}

export function clearMadness(sheet) {
  if (!sheet) return
  sheet.madness = {
    type: null, phase: null, bout: null, since: '', tempUntil: '', tempUntilAt: '',
    dailyLoss: { date: '', lost: 0 }, phobias: [], manias: [], mythosInsanities: 0,
    realityResist: false, keyConnection: '', keyConnectionLost: false, encounters: {}, history: [],
  }
}

export function setKeyConnection(sheet, text) {
  const state = ensureMadness(sheet)
  if (!state) throw new Error('当前没有载入角色卡。')
  const t = String(text ?? '').trim()
  if (!t) throw new Error('请用 text 给出关键连接（背景条目）的文字。')
  state.keyConnection = t
  state.keyConnectionLost = false
  if (typeof sheet.background === 'string' && !sheet.background.includes(t)) {
    sheet.background = sheet.background.trim() ? `${sheet.background.trim()}\n${t}` : t
  }
  logState(state, 'key', `关键连接：${t}`)
  return state
}
