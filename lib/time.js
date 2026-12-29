// time.js — 战役游戏时间（游戏内时钟，存于 campaign.time）
// 游戏时间用「无时区」的本地挂钟字符串保存（YYYY-MM-DDTHH:mm:ss），不随现实时间/时区漂移。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import * as M from './madness.js'

const pad2 = (n) => String(n).padStart(2, '0')
const WEEKDAYS = ['日', '一', '二', '三', '四', '五', '六']

/** Date → 游戏时间存储格式（无时区挂钟）。 */
export function naiveOf(d) {
  const x = d instanceof Date ? d : new Date(d)
  return `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())}T${pad2(x.getHours())}:${pad2(x.getMinutes())}:${pad2(x.getSeconds())}`
}

/** 便于阅读的游戏时间文本。 */
export function displayOf(d, forceSeconds = false) {
  const x = d instanceof Date ? d : new Date(d)
  const base = `${x.getFullYear()}-${pad2(x.getMonth() + 1)}-${pad2(x.getDate())} ${pad2(x.getHours())}:${pad2(x.getMinutes())}`
  return forceSeconds || x.getSeconds() ? `${base}:${pad2(x.getSeconds())}` : base
}

export function weekdayOf(d) {
  const x = d instanceof Date ? d : new Date(d)
  return `星期${WEEKDAYS[x.getDay()]}`
}

/** 解析游戏时间输入：支持 "YYYY-MM-DD"、"YYYY-MM-DD HH:mm"、"YYYY-MM-DDTHH:mm[:ss]"（斜杠/全角冒号也可）。 */
export function parseGameTime(input) {
  if (input instanceof Date) return new Date(input.getTime())
  if (input == null) return null
  const s = String(input).trim().replace(/：/g, ':').replace(/\//g, '-')
  if (!s) return null
  const m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})(?:[ T]+(\d{1,2}):(\d{2})(?::(\d{2}))?)?(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?$/i)
  if (!m) return null
  const y = Number(m[1]), mo = Number(m[2]), day = Number(m[3])
  const hh = m[4] == null ? 0 : Number(m[4])
  const mi = m[5] == null ? 0 : Number(m[5])
  const ss = m[6] == null ? 0 : Number(m[6])
  if (mo < 1 || mo > 12 || day < 1 || day > 31 || hh > 23 || mi > 59 || ss > 59) return null
  const d = new Date(y, mo - 1, day, hh, mi, ss, 0)
  if (d.getFullYear() !== y || d.getMonth() !== mo - 1 || d.getDate() !== day || d.getHours() !== hh || d.getMinutes() !== mi) return null
  return d
}

/** 在基准时间上叠加日历式增量（月/年按自然月，日按 setDate，时/分/秒按秒）。 */
export function applyDelta(base, delta = {}) {
  let d = new Date(base.getTime())
  const num = (v) => Math.trunc(Number(v) || 0)
  const months = num(delta.years) * 12 + num(delta.months)
  if (months) {
    const day = d.getDate()
    d.setDate(1)
    d.setMonth(d.getMonth() + months)
    const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
    d.setDate(Math.min(day, last))
  }
  const days = num(delta.weeks) * 7 + num(delta.days)
  if (days) d.setDate(d.getDate() + days)
  const secs = num(delta.hours) * 3600 + num(delta.minutes) * 60 + num(delta.seconds)
  if (secs) d = new Date(d.getTime() + secs * 1000)
  return d
}

export function isEmptyDelta(delta = {}) {
  const num = (v) => Number(v) || 0
  return !num(delta.years) && !num(delta.months) && !num(delta.weeks) && !num(delta.days) && !num(delta.hours) && !num(delta.minutes) && !num(delta.seconds)
}

export function deltaText(delta = {}) {
  const num = (v) => Number(v) || 0
  const parts = []
  if (Math.trunc(num(delta.years))) parts.push(`${Math.trunc(num(delta.years))} 年`)
  if (Math.trunc(num(delta.months))) parts.push(`${Math.trunc(num(delta.months))} 个月`)
  if (Math.trunc(num(delta.weeks))) parts.push(`${Math.trunc(num(delta.weeks))} 周`)
  if (Math.trunc(num(delta.days))) parts.push(`${Math.trunc(num(delta.days))} 天`)
  if (Math.trunc(num(delta.hours))) parts.push(`${Math.trunc(num(delta.hours))} 小时`)
  if (num(delta.minutes)) parts.push(`${num(delta.minutes)} 分钟`)
  if (num(delta.seconds)) parts.push(`${num(delta.seconds)} 秒`)
  return parts.join(' ') || '0 分钟'
}

export function formatDuration(totalSeconds) {
  let sec = Math.round(Math.abs(Number(totalSeconds) || 0))
  const d = Math.floor(sec / 86400); sec -= d * 86400
  const h = Math.floor(sec / 3600); sec -= h * 3600
  const m = Math.floor(sec / 60); const s = sec - m * 60
  const parts = []
  if (d) parts.push(`${d} 天`)
  if (h) parts.push(`${h} 小时`)
  if (m) parts.push(`${m} 分钟`)
  if (s) parts.push(`${s} 秒`)
  return parts.join(' ') || '0 分钟'
}

function clockOf(camp) {
  return camp?.time && typeof camp.time === 'object' && camp.time.at ? camp.time : null
}

/** 读取战役的游戏时间（Date），未设置返回 null。 */
export function gameNow(name = C.currentCampaignName()) {
  const c = clockOf(C.getCampaign(name))
  return c ? parseGameTime(c.at) : null
}

/** 用于给事件/日志打时间戳：已设时钟用游戏时间，否则退回真实时间 ISO。 */
export function gameStamp(name = C.currentCampaignName()) {
  const d = gameNow(name)
  return d ? naiveOf(d) : new Date().toISOString()
}

function pushHistory(clock, entry) {
  if (!Array.isArray(clock.history)) clock.history = []
  clock.history.push({ realAt: new Date().toISOString(), ...entry })
  if (clock.history.length > 80) clock.history.splice(0, clock.history.length - 80)
}

/**
 * 游戏时钟结算：扫描当前会话暂存的角色卡（C.runDir('sheets')）以及当前 active 卡。
 * 只写回发生变化的卡；不改 active 指针，不接管/迁移其它目录的存档。
 */
function settleMadnessForClock({ mode, before = null, after, wallNow = new Date() }) {
  const out = { checked: 0, changed: 0, sheets: [] }
  const files = []
  const staged = C.runDir('sheets')
  if (staged) {
    try {
      const entries = fs.readdirSync(staged, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
      for (const ent of entries) {
        if (ent.isFile() && ent.name.endsWith('.json')) files.push(path.join(staged, ent.name))
      }
    } catch { /* 暂存目录尚未建立：没有可结算的卡 */ }
  }
  let activeName = ''
  try {
    const active = C.getActive()
    if (active) {
      activeName = active.name || ''
      let file = active.file && fs.existsSync(active.file) ? active.file : null
      if (!file && active.name) {
        try { file = C.findSheetFile(active.name) } catch { file = null }
      }
      if (file) files.push(file)
    }
  } catch { /* active 指针损坏时不阻塞时间推进 */ }

  const seen = new Set()
  for (const file of files) {
    let key
    try { key = path.resolve(file) } catch { key = file }
    if (seen.has(key)) continue
    seen.add(key)
    const sheet = C.readJson(file, null)
    if (!sheet || typeof sheet !== 'object' || Array.isArray(sheet)) continue
    out.checked++
    const res = M.settleMadnessClock(sheet, { mode, before, after, wallNow })
    if (!res.changed) continue
    const name = sheet.name || activeName || path.basename(file, '.json')
    try {
      C.writeJson(file, sheet)
    } catch (e) {
      out.sheets.push({ name, messages: [`结算写回失败：${String(e?.message ?? e)}`], ...res.data, writeFailed: true })
      continue
    }
    out.changed++
    out.sheets.push({ name, messages: res.messages, ...res.data })
  }
  return out
}

function madnessSettlementText(settled) {
  const lines = []
  for (const sheet of settled?.sheets ?? []) {
    for (const message of sheet.messages ?? []) lines.push(`  · ${sheet.name}：${message}`)
  }
  return lines.length ? `\n⌛ 疯狂状态结算：\n${lines.join('\n')}` : ''
}

/* ---------------- 供工具调用 ---------------- */

export function setGameTime(name = C.currentCampaignName(), args = {}) {
  const camp = C.getCampaign(name)
  let at = null
  if (args.at != null && String(args.at).trim()) at = parseGameTime(args.at)
  else if (args.date != null && String(args.date).trim()) at = parseGameTime(`${String(args.date).trim()} ${String(args.time ?? '00:00').trim()}`)
  else if (args.year != null) {
    const y = Number(args.year), mo = Number(args.month ?? 1), day = Number(args.day ?? 1)
    const hh = Number(args.hour ?? 0), mi = Number(args.minute ?? 0), ss = Number(args.second ?? 0)
    at = parseGameTime(`${y}-${mo}-${day} ${hh}:${pad2(mi)}:${pad2(ss)}`)
  }
  if (!at) throw new Error('无法识别游戏时间。请提供 at（例如 "1925-09-12 19:30"）或 date + time（date:"1925-09-12", time:"19:30"）。')
  const oldAt = camp.time?.at ?? ''
  const had = !!oldAt
  const beforeClock = had ? parseGameTime(oldAt) : null
  if (!camp.time || typeof camp.time !== 'object') camp.time = {}
  const clock = camp.time
  if (!Array.isArray(clock.history)) clock.history = []
  const naive = naiveOf(at)
  const restart = !had || args.start === true || !clock.startedAt
  clock.at = naive
  if (restart) clock.startedAt = naive
  clock.updatedAt = new Date().toISOString()
  const what = had && args.start !== true ? '调整' : (had ? '重设（重新开始计时）' : '设定')
  pushHistory(clock, { at: naive, kind: 'set', text: String(args.reason ?? `${what}游戏时间`) })
  C.saveCampaign(camp)
  const madness = settleMadnessForClock({ mode: 'set', before: beforeClock, after: at, wallNow: new Date() })
  const lines = [
    `${had && args.start !== true ? '游戏时间已调整' : '游戏时间已设定'}为：${displayOf(at)}（${weekdayOf(at)}）`,
    `计时起点：${displayOf(parseGameTime(clock.startedAt))}`,
  ]
  if (args.reason) lines.push(`说明：${args.reason}`)
  return {
    text: lines.join('\n') + madnessSettlementText(madness),
    data: { campaign: camp.campaign, at: clock.at, startedAt: clock.startedAt, weekday: weekdayOf(at), madness },
  }
}

export function advanceGameTime(name = C.currentCampaignName(), delta = {}, opts = {}) {
  const camp = C.getCampaign(name)
  const clock = clockOf(camp)
  if (!clock) throw new Error('本战役尚未设置游戏时间。请先调用 coc_time { action: "set", at: "1925-09-12 19:30" } 建立战役时钟。')
  if (isEmptyDelta(delta)) throw new Error('请指定要推进的时间：seconds / minutes / hours / days / weeks / months / years 至少一项。')
  for (const k of ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds']) {
    if (Number(delta[k]) < 0) throw new Error('游戏时间只能向前推进（各项增量必须 ≥ 0）。')
  }
  // 只保留有效数值字段：工具参数里未传的键是 undefined，会原样进入返回值并触发
  // DSH 的 "value is not lossless JSON" 校验（coc_time advance 因此报错）。
  const cleanDelta = {}
  for (const k of ['years', 'months', 'weeks', 'days', 'hours', 'minutes', 'seconds']) {
    if (delta[k] != null && Number.isFinite(Number(delta[k]))) cleanDelta[k] = Number(delta[k])
  }
  const before = parseGameTime(clock.at)
  const after = applyDelta(before, cleanDelta)
  const dtxt = deltaText(cleanDelta)
  const reason = String(opts.reason ?? '').trim()
  clock.at = naiveOf(after)
  clock.updatedAt = new Date().toISOString()
  pushHistory(clock, { at: clock.at, kind: 'advance', delta: cleanDelta, deltaText: dtxt, text: reason })
  C.saveCampaign(camp)
  const madness = settleMadnessForClock({ mode: 'advance', before, after, wallNow: new Date() })
  return {
    text: `⏱ 游戏时间推进：${displayOf(before)} → ${displayOf(after)}（${dtxt}）${reason ? ` · ${reason}` : ''}` + madnessSettlementText(madness),
    data: { campaign: camp.campaign, before: naiveOf(before), after: clock.at, delta: cleanDelta, deltaText: dtxt, madness },
  }
}

/** 引擎类工具（读书/施法/恢复/治疗/疯狂推进）在设置过时钟时自动调用；未设时钟静默跳过。 */
export function autoAdvance(name = C.currentCampaignName(), delta = {}, reason = '') {
  if (isEmptyDelta(delta)) return null
  const camp = C.getCampaign(name)
  if (!clockOf(camp)) return null
  try { return advanceGameTime(name, delta, { reason }) } catch { return null }
}

export function noteGameTime(name = C.currentCampaignName(), text = '') {
  const camp = C.getCampaign(name)
  const clock = clockOf(camp)
  const msg = String(text ?? '').trim()
  if (!clock) throw new Error('本战役尚未设置游戏时间。请先调用 coc_time { action: "set", at: "1925-09-12 19:30" } 建立战役时钟。')
  if (!msg) throw new Error('请提供要记录的文字（text）。')
  pushHistory(clock, { at: clock.at, kind: 'note', text: msg })
  clock.updatedAt = new Date().toISOString()
  C.saveCampaign(camp)
  return { text: `已记下（游戏时间 ${displayOf(parseGameTime(clock.at))}）：${msg}`, data: { campaign: camp.campaign, at: clock.at, note: msg } }
}

export function timeStatus(name = C.currentCampaignName()) {
  const camp = C.getCampaign(name)
  const clock = clockOf(camp)
  if (!clock) {
    return {
      text: `战役「${camp.campaign}」尚未设置游戏时间。\n开局时请调用：coc_time { action: "set", at: "1925-09-12 19:30" }（按模组开场的日期/时间；模组没写明时可自行设定并告知玩家）。`,
      data: { campaign: camp.campaign, time: null },
    }
  }
  const at = parseGameTime(clock.at)
  const started = clock.startedAt ? parseGameTime(clock.startedAt) : null
  const lines = [`战役「${camp.campaign}」游戏时间：${displayOf(at, true)}（${weekdayOf(at)}）`]
  if (started) lines.push(`计时起点：${displayOf(started)}｜已流逝：${formatDuration((at.getTime() - started.getTime()) / 1000)}`)
  const rows = Array.isArray(clock.history) ? clock.history.slice(-6) : []
  if (rows.length) {
    lines.push('最近时间记录：')
    for (const h of rows) {
      const when = displayOf(parseGameTime(h.at))
      const kind = h.kind === 'set' ? '设定' : (h.kind === 'advance' ? `推进 ${h.deltaText || ''}`.trim() : '记录')
      lines.push(`· [${when}] ${kind}${h.text ? `：${h.text}` : ''}`)
    }
  }
  return { text: lines.join('\n'), data: { campaign: camp.campaign, at: clock.at, startedAt: clock.startedAt || '', history: clock.history } }
}
