// chase.js — CoC 7e 第七章「追逐」：速度检定、地点轨、行动点（AP）、险境、障碍与载具冲突
// 规则依据：keeper rulebook 第七章（PDF 110–123）；数据：data/tables/vehicles.json。
import path from 'node:path'
import * as C from './core.js'
import * as CB from './combat.js'
import * as CG from './chargen.js'
import { ATTR_CN, normalizeAttributeName } from './attributes.js'

const VEHICLES_FILE = path.join(C.PKG_ROOT, 'data', 'tables', 'vehicles.json')
let vehiclesCache = null

/* ---------------- 通用小工具 ---------------- */
const num = (v, d = 0) => { const n = Number(v); return Number.isFinite(n) ? n : d }
const int = (v, d = 0) => Math.floor(num(v, d))
const norm = (s) => String(s ?? '').toLowerCase().replace(/[\s，,。；;：:（）()《》「」『』·・\-—–_/\\]/g, '')
const round2 = (n) => Math.round(n * 100) / 100

const DIFFICULTY_ALIASES = { regular: 'regular', normal: 'regular', 普通: 'regular', 常规: 'regular', hard: 'hard', 困难: 'hard', extreme: 'extreme', 极难: 'extreme' }
function normDifficulty(d) {
  const raw = String(d ?? 'regular').trim()
  return DIFFICULTY_ALIASES[raw.toLowerCase()] ?? DIFFICULTY_ALIASES[raw] ?? 'regular'
}
export function difficultyLabel(d) { return C.DIFFICULTY[normDifficulty(d)] ?? '普通' }
function defaultAccidentKey(diff) {
  const d = normDifficulty(diff)
  return d === 'hard' ? 'moderate' : d === 'extreme' ? 'severe' : 'light'
}

/* ---------------- 载具数据 ---------------- */
export function vehiclesTable() {
  if (!vehiclesCache) {
    const t = C.readJson(VEHICLES_FILE, null)
    if (!t) throw new Error('缺少载具数据 data/tables/vehicles.json')
    vehiclesCache = t
  }
  return vehiclesCache
}

export function listVehicles() {
  const out = []
  for (const c of vehiclesTable().categories ?? []) {
    for (const v of c.vehicles ?? []) out.push({ ...v, category: c.key, categoryLabel: c.label, skill: c.skill, categoryNote: c.note ?? '' })
  }
  return out
}

export function findVehicle(query) {
  const q = String(query ?? '').trim()
  if (!q) return { error: '缺少载具名（vehicle）。' }
  const all = listVehicles()
  const n = norm(q)
  let hits = all.filter((v) => norm(v.name) === n)
  if (!hits.length) hits = all.filter((v) => norm(v.name).includes(n) || n.includes(norm(v.name)))
  if (hits.length === 1) return { entry: hits[0] }
  if (!hits.length) return { error: `载具表中找不到「${q}」。可用的载具：${all.map((v) => v.name).join('、')}（或传 {vehicle:"载具名"}，也可用 {name:"自定义载具", mov, build, skillValue} 自定义）。` }
  return { candidates: hits }
}

export function accidentOptions() { try { return vehiclesTable().accidents ?? [] } catch { return [] } }

export function findAccident(severity) {
  const list = accidentOptions()
  const raw = String(severity ?? '').trim()
  if (!raw) return null
  const key = raw.toLowerCase()
  const aliases = {
    '轻微': 'light', '轻微事故': 'light', light: 'light',
    '中度': 'moderate', '中度事故': 'moderate', moderate: 'moderate',
    '严重': 'severe', '严重事故': 'severe', severe: 'severe',
    '场面混乱': 'chaos', chaos: 'chaos', '道路惨案': 'catastrophe', catastrophe: 'catastrophe',
  }
  const k = aliases[key] ?? key
  return list.find((a) => a.key === k || a.label === raw || a.damage === raw) ?? null
}

export function accidentLabel(severity) {
  const a = findAccident(severity)
  return a ? `${a.label}（${a.damage} 体格）` : String(severity ?? '')
}

function normalizeSkills(v) {
  if (v == null) return []
  if (Array.isArray(v)) return v.map((s) => String(s).trim()).filter(Boolean)
  return String(v).split(/[\/、,，;；]+/).map((s) => s.trim()).filter(Boolean)
}

/* ---------------- 追逐文件 ---------------- */
export function chaseFile(campaign = 'default') {
  return path.join(C.runtimeDir('chases'), `${C.slug(campaign || 'default')}.json`)
}
export function loadChase(campaign = 'default') { return C.readJson(chaseFile(campaign), null) }
export function saveChase(ch) { C.writeJson(chaseFile(ch.campaign), ch); return ch }
export function requireChase(campaign = 'default') {
  const ch = loadChase(campaign)
  if (!ch) throw new Error(`战役「${campaign}」当前没有追逐。请先用 coc_chase { action: "start", ... } 开始追逐。`)
  if (ch.status !== 'active') throw new Error(`战役「${campaign}」的追逐已结束（可用 action=status 查看记录，或 action=start 开始新的追逐）。`)
  return ch
}

function pushHistory(ch, entry) {
  ch.history = ch.history ?? []
  ch.history.push({ at: new Date().toISOString(), round: ch.round, ...entry })
  if (ch.history.length > 300) ch.history = ch.history.slice(-300)
}

/* ---------------- 角色卡 / 参战者 ---------------- */
function sheetByName(name) {
  const q = String(name ?? '').trim()
  if (!q) return null
  const f = C.findSheetFile(q)
  if (!f) return null
  const sheet = C.readJson(f, null)
  return sheet ? { sheet, file: f } : null
}

function findSkillInSheet(sheet, name) {
  const skills = sheet?.skills ?? {}
  const n = norm(name)
  for (const [k, v] of Object.entries(skills)) if (norm(k) === n && Number.isFinite(Number(v))) return int(v, 0)
  return null
}

function characterParticipant(sheet, file, side) {
  const a = sheet.attributes ?? {}
  const d = sheet.derived ?? {}
  const hpObj = d.hp && typeof d.hp === 'object' ? d.hp : { current: d.hp, max: d.hp }
  const mov = int(d.mov, 8)
  return {
    name: String(sheet.name),
    side,
    kind: 'character',
    sheetFile: file,
    attributes: { ...a },
    skills: { ...(sheet.skills ?? {}) },
    dex: int(a.DEX, 0),
    str: int(a.STR, 0),
    build: int(d.build, 0),
    baseBuild: int(d.build, 0),
    baseMov: mov,
    mov,
    speed: null,
    speedAdjust: 0,
    position: 0,
    ap: 0,
    apDebt: 0,
    hp: int(hpObj.current, int(hpObj.max, 0)),
    maxHp: int(hpObj.max, int(hpObj.current, 0)),
    armor: int(sheet.armor ?? 0, 0),
    note: '',
    active: true,
  }
}

function vehicleParticipant(o, side) {
  const fv = findVehicle(o.vehicle)
  if (fv.error) throw new Error(fv.error)
  if (fv.candidates) throw new Error(`载具「${o.vehicle}」匹配到多辆：${fv.candidates.map((v) => v.name).join('、')}。请写完整载具名。`)
  const v = fv.entry
  let driverSheet = null, driverFile = null
  if (o.driver != null && String(o.driver).trim()) {
    const hit = sheetByName(o.driver)
    if (!hit) throw new Error(`找不到驾驶员角色卡「${o.driver}」。`)
    driverSheet = hit.sheet
    driverFile = hit.file
  }
  const drivingSkill = String(o.skill ?? v.skill ?? '驾驶').trim()
  let skillValue = null
  if (o.skillValue != null && o.skillValue !== '') skillValue = int(o.skillValue, 0)
  else if (driverSheet) {
    const hit = findSkillInSheet(driverSheet, drivingSkill)
    if (hit != null) skillValue = hit
    else {
      try { const b = CG.baseSkillOf(drivingSkill, driverSheet.attributes ?? {}); if (b.matched) skillValue = b.base } catch { /* ignore */ }
    }
  }
  const passengers = []
  if (driverSheet) {
    const hpObj = driverSheet.derived?.hp ?? {}
    passengers.push({
      name: driverSheet.name,
      hp: int(hpObj.current, int(hpObj.max, 0)),
      maxHp: int(hpObj.max, 0),
      sheetFile: driverFile,
      driver: true,
    })
  }
  if (Array.isArray(o.passengers)) {
    for (const ps of o.passengers) {
      if (typeof ps === 'string') {
        const hit = sheetByName(ps)
        if (hit) {
          const hpObj = hit.sheet.derived?.hp ?? {}
          passengers.push({ name: hit.sheet.name, hp: int(hpObj.current, int(hpObj.max, 0)), maxHp: int(hpObj.max, 0), sheetFile: hit.file })
        } else {
          passengers.push({ name: ps, hp: null, maxHp: null })
        }
      } else if (ps && typeof ps === 'object') {
        const hp = ps.hp != null ? int(ps.hp, 0) : null
        const entry = { name: String(ps.name ?? '乘客'), hp, maxHp: ps.maxHp != null ? int(ps.maxHp, hp ?? 0) : hp }
        if (ps.armor != null) entry.armor = int(ps.armor, 0)
        passengers.push(entry)
      }
    }
  }
  const baseMov = o.mov != null ? int(o.mov, v.mov) : int(v.mov, 0)
  const baseBuild = o.build != null ? num(o.build, v.build) : num(v.build, 0)
  const p = {
    name: String(o.name ?? (driverSheet ? `${driverSheet.name}的${v.name}` : v.name)),
    side,
    kind: 'vehicle',
    driver: driverSheet ? driverSheet.name : (o.driver != null && String(o.driver).trim() ? String(o.driver) : null),
    driverFile,
    vehicle: { name: v.name, category: v.category, categoryLabel: v.categoryLabel, armor: int(v.armor, 0), passengersText: String(v.passengers ?? '') },
    drivingSkill,
    skillValue,
    attributes: driverSheet ? { ...(driverSheet.attributes ?? {}) } : {},
    skills: driverSheet ? { ...(driverSheet.skills ?? {}) } : {},
    dex: int(o.dex ?? driverSheet?.attributes?.DEX ?? 50, 50),
    str: 0,
    build: baseBuild,
    baseBuild,
    baseMov,
    mov: baseMov,
    speed: null,
    speedAdjust: 0,
    position: 0,
    ap: 0,
    apDebt: 0,
    armor: int(v.armor, 0),
    damageTaken: 0,
    accidentBuildLoss: 0,
    damaged: false,
    wrecked: false,
    crashed: false,
    passengers,
    note: String(o.note ?? ''),
    active: true,
  }
  return applyOverrides(p, o)
}

function npcParticipant(o, side) {
  const name = String(o.name ?? '').trim()
  if (o.mov == null && o.dex == null && o.attributes == null && o.con == null && o.speedResult == null && o.speedRoll == null) {
    throw new Error(`找不到角色卡「${name}」。若这是 NPC/怪物，请提供 mov、dex（以及可选 con/skills/attributes/build 等）；角色卡请确认名字与角色卡库里的一致。`)
  }
  if (!name) throw new Error('参战者缺少 name。')
  const baseMov = int(o.mov, 8)
  const attrs = { ...(o.attributes ?? {}) }
  const con = o.con != null ? int(o.con, 0) : (attrs.CON != null ? int(attrs.CON, 0) : null)
  return {
    name,
    side,
    kind: 'npc',
    attributes: attrs,
    skills: { ...(o.skills ?? {}) },
    con,
    dex: int(o.dex ?? attrs.DEX ?? 0, 0),
    str: int(o.str ?? attrs.STR ?? 0, 0),
    build: int(o.build ?? attrs.build ?? 0, 0),
    baseBuild: int(o.build ?? attrs.build ?? 0, 0),
    baseMov,
    mov: baseMov,
    speed: null,
    speedAdjust: 0,
    position: 0,
    ap: 0,
    apDebt: 0,
    hp: o.hp != null ? int(o.hp, 0) : null,
    maxHp: o.maxHp != null ? int(o.maxHp, o.hp ?? 0) : (o.hp != null ? int(o.hp, 0) : null),
    armor: int(o.armor ?? 0, 0),
    note: String(o.note ?? ''),
    active: true,
  }
}

function applyOverrides(p, o) {
  if (o.mov != null) { p.baseMov = int(o.mov, p.baseMov); p.mov = p.baseMov }
  if (o.dex != null) p.dex = int(o.dex, p.dex)
  if (o.note != null) p.note = String(o.note)
  if (o.speedResult != null) p.speedResult = o.speedResult
  if (o.speedRoll != null) p.speedRoll = int(o.speedRoll, 0)
  if (o.speedValue != null) p.speedValue = int(o.speedValue, 0)
  if (o.speedAdjust != null) p._manualAdjust = int(o.speedAdjust, 0)
  if (o.con != null) p.con = int(o.con, 0)
  if (o.hp != null) { p.hp = int(o.hp, 0); if (p.maxHp == null) p.maxHp = p.hp }
  if (o.maxHp != null) p.maxHp = int(o.maxHp, p.maxHp ?? 0)
  if (o.armor != null) p.armor = int(o.armor, 0)
  if (o.location != null) p._location = int(o.location, 1)
  return p
}

function parseParticipant(spec, side) {
  if (typeof spec === 'string') {
    const hit = sheetByName(spec)
    if (hit) return characterParticipant(hit.sheet, hit.file, side)
    const fv = findVehicle(spec)
    if (fv.entry) return vehicleParticipant({ vehicle: fv.entry.name }, side)
    throw new Error(`找不到角色卡「${spec}」。若是 NPC/怪物请用对象 {name, mov, dex, con, ...}；载具请用 {vehicle:"载具名", driver:"角色名"}。`)
  }
  if (!spec || typeof spec !== 'object') throw new Error('参战者格式无效：应为角色卡名字符串或对象。')
  const o = spec
  if (o.vehicle != null) return vehicleParticipant(o, side)
  const looksLikeStats = o.mov != null || o.dex != null || o.attributes != null || o.hp != null || o.con != null || o.skills != null || o.build != null
  const ref = o.sheet ?? o.character ?? o.sheetName ?? null
  if (ref != null) {
    const hit = sheetByName(ref)
    if (!hit) throw new Error(`找不到角色卡「${ref}」。`)
    return applyOverrides(characterParticipant(hit.sheet, hit.file, side), o)
  }
  if (o.name != null && !looksLikeStats) {
    const hit = sheetByName(o.name)
    if (hit) return applyOverrides(characterParticipant(hit.sheet, hit.file, side), o)
  }
  return applyOverrides(npcParticipant(o, side), o)
}

function findParticipant(ch, name) {
  const q = String(name ?? '').trim()
  if (!q) throw new Error('缺少参战者名称 name。')
  const n = norm(q)
  let hits = ch.participants.filter((p) => norm(p.name) === n)
  if (!hits.length) hits = ch.participants.filter((p) => norm(p.name).includes(n))
  if (hits.length === 1) return hits[0]
  if (!hits.length) throw new Error(`追逐中没有参战者「${q}」。当前参战者：${ch.participants.map((p) => p.name).join('、')}`)
  throw new Error(`「${q}」匹配到多名参战者：${hits.map((p) => p.name).join('、')}。请写完整名称。`)
}

/* ---------------- 速度检定（追逐前） ---------------- */
function speedTarget(p) {
  if (p.kind === 'vehicle') {
    if (p.speedValue != null) return int(p.speedValue, 0)
    if (p.skillValue != null && Number.isFinite(Number(p.skillValue))) return int(p.skillValue, 0)
    return null
  }
  if (p.speedValue != null) return int(p.speedValue, 0)
  if (p.con != null) return int(p.con, 0)
  if (p.attributes?.CON != null && Number.isFinite(Number(p.attributes.CON))) return int(p.attributes.CON, 0)
  return null
}

function normalizeSpeedResult(g) {
  const s = String(g ?? '').trim().toLowerCase()
  if (!s) return null
  if (/极难|大成功|extreme/.test(s)) return { label: '极难成功', adjust: 1 }
  if (/失败|大失败|fail/.test(s)) return { label: '失败', adjust: -1 }
  if (/成功|success|regular|hard|困难/.test(s)) return { label: '成功', adjust: 0 }
  return null
}

export function rollSpeedCheck(p) {
  const skill = p.kind === 'vehicle' ? (p.drivingSkill || '驾驶技能') : 'CON（体质）'
  if (p._manualAdjust != null) {
    p.speed = { skill, target: speedTarget(p), roll: null, result: '手动指定', adjust: p._manualAdjust, manual: true }
    p.speedAdjust = p._manualAdjust
    p.mov = Math.max(0, p.baseMov + p.speedAdjust)
    return p.speed
  }
  let ok = null
  if (p.speedResult != null && p.speedResult !== '') {
    const sr = normalizeSpeedResult(p.speedResult)
    if (!sr) throw new Error(`无法识别速度检定结果「${p.speedResult}」（可用：极难成功 / 成功 / 失败，或 extreme / success / fail）。`)
    p.speed = { skill, target: speedTarget(p), roll: null, result: sr.label, adjust: sr.adjust, manual: true }
  } else if (p.speedRoll != null && p.speedRoll !== '') {
    const target = speedTarget(p)
    if (target == null) throw new Error(`无法为「${p.name}」结算速度检定：缺少 CON（体质）或驾驶技能值。请提供 con/skillValue、speedResult，或传 skipSpeed:true。`)
    const roll = Math.max(1, Math.min(100, int(p.speedRoll, 1)))
    const j = C.judge(roll, target, 'regular')
    const adjust = j.result === '极难成功' || j.result === '大成功' ? 1 : (j.ok ? 0 : -1)
    ok = j.ok
    p.speed = { skill, target, roll, result: j.result, adjust, detail: `d100=${roll} vs ${target} → ${j.result}` }
  } else {
    const target = speedTarget(p)
    if (target == null) throw new Error(`无法为「${p.name}」自动做速度检定：缺少 CON（体质）或驾驶技能值。请提供 con、skillValue、speedResult 或 speedRoll，或传 skipSpeed:true 由 KP 手动处理速度。`)
    const det = C.d100Detail({})
    const j = C.judge(det.roll, target, 'regular')
    const adjust = j.result === '极难成功' || j.result === '大成功' ? 1 : (j.ok ? 0 : -1)
    ok = j.ok
    p.speed = { skill, target, roll: det.roll, result: j.result, adjust, detail: `d100=${det.roll} vs ${target} → ${j.result}` }
  }
  if (ok != null) {
    // 速度检定无奖惩骰；载具驾驶员用驾驶技能成功可获成长标记，角色的 CON 是属性不标记
    p.speed.growth = markCheckGrowth(p, { label: skill, ok, isAttr: p.kind !== 'vehicle', bonus: 0, penalty: 0 })
  }
  p.speedAdjust = p.speed.adjust
  p.mov = Math.max(0, p.baseMov + p.speedAdjust)
  return p.speed
}

function speedLine(p) {
  const s = p.speed
  if (!s) return `${p.name}：MOV ${p.mov}（未做速度检定）`
  return `${p.name}：${s.skill} 检定${s.roll != null ? ` d100=${s.roll}（目标 ${s.target}）→ ${s.result}` : `（手动：${s.result}）`}，速度 ${s.adjust >= 0 ? '+' : ''}${s.adjust} → MOV ${p.mov}`
}

/* ---------------- AP 与行动顺序 ---------------- */
function minMov(ch) {
  const list = ch.participants.filter((p) => !p.wrecked).map((p) => p.mov)
  return list.length ? Math.min(...list) : 0
}

function assignRoundAp(ch) {
  const min = minMov(ch)
  const paidNotes = []
  for (const p of ch.participants) {
    if (p.wrecked) { p.ap = 0; continue }
    const base = 1 + Math.max(0, p.mov - min)
    const debt = Math.max(0, int(p.apDebt, 0))
    const paid = Math.min(base, debt)
    p.ap = base - paid
    p.apDebt = debt - paid
    if (paid > 0) paidNotes.push(`${p.name} −${paid}`)
  }
  ch.minMov = min
  return { min, paidNotes }
}

function loseAp(p, n) {
  const loss = Math.max(0, int(n, 0))
  const fromNow = Math.min(int(p.ap, 0), loss)
  p.ap = int(p.ap, 0) - fromNow
  const debt = loss - fromNow
  if (debt > 0) p.apDebt = int(p.apDebt, 0) + debt
  return { loss, fromNow, debtAdded: debt, ap: p.ap, apDebt: int(p.apDebt, 0) }
}

function chargeAp(p, n) {
  const cost = Math.max(0, int(n, 0))
  if (int(p.ap, 0) < cost) throw new Error(`「${p.name}」行动点不足：需要 ${cost} AP，剩余 ${int(p.ap, 0)} AP。可先结束回合让其他人行动，或由 KP 裁定。`)
  p.ap = int(p.ap, 0) - cost
}

function buildOrder(participants) {
  const list = participants.filter((p) => !p.wrecked).map((p) => {
    const det = C.d100Detail({})
    const j = C.judge(det.roll, p.dex || 0, 'regular')
    return { p, tieRoll: det.roll, tieRank: j.rank, tieResult: j.result }
  })
  list.sort((a, b) => (b.p.dex - a.p.dex) || (b.tieRank - a.tieRank) || (a.tieRoll - b.tieRoll) || String(a.p.name).localeCompare(String(b.p.name), 'zh-CN'))
  const ties = list.filter((x) => list.filter((y) => y.p.dex === x.p.dex).length > 1)
  return {
    order: list.map((x) => x.p.name),
    notes: ties.map((x) => `${x.p.name}（DEX ${x.p.dex}）：d100=${x.tieRoll} → ${x.tieResult}`),
  }
}

function actorFor(ch, name, force = false) {
  const p = findParticipant(ch, name)
  if (p.wrecked) throw new Error(`「${p.name}」已报废，无法行动。`)
  const cur = ch.order[ch.turnIndex]
  if (force !== true && cur !== p.name) throw new Error(`当前是「${cur ?? '（无）'}」的回合，不是「${p.name}」。请按行动顺序行动，或传 force:true 由 KP 代为执行。`)
  return p
}

/* ---------------- 技能检定 ---------------- */
function targetFor(p, skill) {
  if (p.kind === 'vehicle') {
    if (p.skillValue != null && Number.isFinite(Number(p.skillValue))) return { target: int(p.skillValue, 0), label: p.drivingSkill || '驾驶技能', isDriving: true }
    return { target: null, label: p.drivingSkill || '驾驶技能', isDriving: true }
  }
  const s = String(skill ?? '').trim()
  if (!s) return { target: null, label: '' }
  const up = ATTR_CN[s] ?? s.toUpperCase()
  const attrs = p.attributes ?? {}
  if (['STR', 'CON', 'SIZ', 'DEX', 'APP', 'INT', 'POW', 'EDU'].includes(up) && Number.isFinite(Number(attrs[up]))) {
    return { target: int(attrs[up], 0), label: up, isAttr: true }
  }
  if (up === 'CON' && p.con != null && Number.isFinite(Number(p.con))) return { target: int(p.con, 0), label: 'CON', isAttr: true }
  if (up === 'DEX' && Number.isFinite(Number(p.dex))) return { target: int(p.dex, 0), label: 'DEX', isAttr: true }
  if (up === 'STR' && Number.isFinite(Number(p.str))) return { target: int(p.str, 0), label: 'STR', isAttr: true }
  const n = norm(s)
  for (const [k, v] of Object.entries(p.skills ?? {})) {
    if (norm(k) === n && Number.isFinite(Number(v))) return { target: int(v, 0), label: k }
  }
  try {
    const b = CG.baseSkillOf(s, attrs)
    if (b.matched) return { target: b.base, label: b.matched, isBase: true }
  } catch { /* 专攻组等无法计算基础值，交给 KP 传 target */ }
  return { target: null, label: s }
}

function performCheck(p, opts = {}) {
  let label = String(opts.skill ?? '').trim() || '检定'
  let target = null
  let isAttr = false
  if (opts.targetOverride != null && opts.targetOverride !== '') {
    target = int(opts.targetOverride, 0)
  } else {
    const t = targetFor(p, opts.skill)
    target = t.target
    if (t.label) label = t.label
    isAttr = t.isAttr === true
  }
  if (p.kind !== 'vehicle' && opts.skill && normalizeAttributeName(String(opts.skill).trim())) isAttr = true
  const difficulty = normDifficulty(opts.difficulty)
  const bonus = Math.max(0, int(opts.bonus, 0))
  let penalty = Math.max(0, int(opts.penalty, 0))
  if (p.kind === 'vehicle' && p.damaged) penalty += 1
  if (target == null) {
    throw new Error(`无法确定「${p.name}」做「${label}」检定的目标值。可传 skillValue/target 指定技能值并传 roll（预先掷出的 d100），或用 coc_skill_list 核对技能名。`)
  }
  let detail = null, roll
  if (opts.roll != null && opts.roll !== '') {
    roll = Math.max(1, Math.min(100, int(opts.roll, 1)))
  } else {
    detail = C.d100Detail({ bonus, penalty })
    roll = detail.roll
  }
  const j = C.judge(roll, target, difficulty)
  const growth = markCheckGrowth(p, {
    label: p.kind === 'vehicle' ? (p.drivingSkill || label) : label,
    ok: j.ok, isAttr, bonus, penalty,
  })
  return { label, target, roll, difficulty, difficultyLabel: C.DIFFICULTY[difficulty], result: j.result, ok: j.ok, rank: j.rank, bonus, penalty, detail, isAttr, growth }
}

/* ---------------- 技能成长标记（追逐中的成功检定） ---------------- */
function growthTargetFor(p) {
  if (!p) return null
  if (p.kind === 'character' && p.sheetFile) return { name: p.name, file: p.sheetFile }
  if (p.kind === 'vehicle' && p.driver) return { name: p.driver, file: p.driverFile ?? null }
  return null
}

function loadSheetForGrowth(target) {
  if (!target) return null
  if (target.name) {
    try { const hit = C.loadSheet(target.name); if (hit?.sheet) return hit } catch { /* ignore */ }
  }
  if (target.file) {
    const sh = C.readJson(target.file, null)
    if (sh) return { sheet: sh, file: target.file }
  }
  return null
}

function sheetSkillNameFor(sheet, label) {
  const key = String(label ?? '').trim()
  const skills = sheet?.skills
  if (!key || !skills || typeof skills !== 'object') return null
  const numeric = (v) => v != null && Number.isFinite(Number(v))
  if (numeric(skills[key])) return key
  const n = norm(key)
  for (const [k, v] of Object.entries(skills)) {
    if (numeric(v) && norm(k) === n) return k
  }
  // 与 lib/index.js addGrowthMark 的兼容口径一致：角色卡技能键包含传入名（如「驾驶」→「汽车驾驶」）
  const found = Object.keys(skills).find((s) => s === key || s.includes(key))
  return found && numeric(skills[found]) ? found : null
}

function restoreActiveSheet(prevActive) {
  if (!prevActive?.name) return
  const cur = C.getActive()
  if (cur?.name === prevActive.name) return
  const f = C.findSheetFile(prevActive.name)
  if (f) C.setActive(prevActive.name, f)
}

/**
 * 按 lib/index.js addGrowthMark 的语义，为角色卡参战者（角色卡本人 / 由角色卡驾驶的载具驾驶员）补成长标记并持久化。
 * 纯 NPC、无角色卡的载具、属性检定、已用净奖励骰、不可成长技能或已标记的技能不写入。
 */
function markCheckGrowth(p, info = {}) {
  const target = growthTargetFor(p)
  if (!target) return null
  const out = {
    actor: p.name,
    sheet: target.name,
    skill: null,
    label: String(info.label ?? ''),
    eligible: false,
    marked: null,
    added: false,
    blocked: '',
  }
  if (!info.ok) { out.blocked = 'not-success'; return out }
  const netBonus = Math.max(0, int(info.bonus, 0) - int(info.penalty, 0))
  if (netBonus > 0) { out.blocked = 'used-bonus-die'; return out }
  if (info.isAttr === true) { out.blocked = 'attribute'; return out }
  const prevActive = C.getActive()
  const loaded = loadSheetForGrowth(target)
  if (!loaded?.sheet) { restoreActiveSheet(prevActive); out.blocked = 'no-sheet'; return out }
  const sheet = loaded.sheet
  out.sheet = sheet.name ?? target.name
  const name = sheetSkillNameFor(sheet, info.label)
  if (!name) { restoreActiveSheet(prevActive); out.blocked = 'no-skill'; return out }
  out.skill = name
  out.marked = name
  if (C.NO_GROWTH_SKILLS.includes(name)) { restoreActiveSheet(prevActive); out.blocked = 'no-growth-skill'; return out }
  out.eligible = true
  const marks = Array.isArray(sheet.growthMarks) ? [...sheet.growthMarks] : []
  if (marks.some((m) => m === name || norm(m) === norm(name))) { restoreActiveSheet(prevActive); out.blocked = 'already'; return out }
  marks.push(name)
  sheet.growthMarks = marks
  try {
    C.persistSheet(sheet)
  } catch {
    restoreActiveSheet(prevActive)
    out.eligible = false
    out.marked = null
    out.blocked = 'persist-failed'
    return out
  }
  restoreActiveSheet(prevActive)
  out.added = true
  return out
}

/* ---------------- 伤害 / 事故 ---------------- */
function resolveDamage(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return { amount: Math.max(0, Math.floor(value)), detail: `固定伤害 ${value}` }
  const s = String(value ?? '').trim()
  if (!s) throw new Error('缺少伤害数值或表达式。')
  if (/^\d+$/.test(s)) return { amount: Number(s), detail: `固定伤害 ${s}` }
  const r = CB.rollDamage(s)
  return { amount: Math.max(0, r.total), detail: r.detail }
}

function refreshVehicleState(p) {
  if (p.kind !== 'vehicle') return
  const b = num(p.build, 0)
  const half = Math.floor(num(p.baseBuild, 0) / 2)
  p.damaged = b > 0 && b <= half
  p.wrecked = b <= 0
  if (p.wrecked) p.ap = 0
}

function recomputeVehicleBuild(p) {
  p.build = Math.max(0, round2(num(p.baseBuild, 0) - Math.floor(Math.max(0, int(p.damageTaken, 0)) / 10) - num(p.accidentBuildLoss, 0)))
  refreshVehicleState(p)
}

function sheetHpOf(sheet) {
  const d = sheet?.derived ?? {}
  const hpObj = d.hp && typeof d.hp === 'object' ? d.hp : { current: d.hp, max: d.hp }
  const cur = Math.max(0, int(hpObj.current, 0))
  return { current: cur, max: Math.max(0, int(hpObj.max, cur)) }
}

function conditionNames(cond) {
  return Object.entries(cond ?? {}).filter(([, v]) => v === true).map(([k]) => k).join('、') || '无'
}

/**
 * 按角色卡当前值结算伤害并写回（走 loadSheet/persistSheet，支持工作区暂存），同时更新重伤/昏迷/濒死/死亡状态。
 * entry 可为追逐参战者或载具乘客对象（含 hp/maxHp）；找不到角色卡时退回 NPC 式 HP 扣减。
 */
function applyDamageToEntry(entry, amount, lines = [], opts = {}) {
  const amt = Math.max(0, int(amount, 0))
  const prevActive = C.getActive()
  const nm = String(opts.name ?? entry?.name ?? '').trim()
  let loaded = null
  if (nm) loaded = C.loadSheet(nm)
  if (!loaded && opts.file) {
    const sh = C.readJson(opts.file, null)
    if (sh) loaded = { sheet: sh, file: opts.file }
  }
  if (!loaded?.sheet) {
    if (entry && entry.hp != null) {
      const before = int(entry.hp, 0)
      entry.hp = Math.max(0, before - amt)
      return { hpBefore: before, hpAfter: entry.hp, maxHp: entry.maxHp, conditions: null, notes: [], saved: false }
    }
    return { hpBefore: null, hpAfter: null, maxHp: null, conditions: null, notes: [], saved: false }
  }
  const sheet = loaded.sheet
  const hp = sheetHpOf(sheet)
  const maxHp = hp.max || hp.current
  const before = hp.current
  let after = Math.max(0, before - amt)
  const cond = { ...(sheet.conditions ?? {}) }
  const notes = []
  if (amt > 0 && cond.dead !== true) {
    if (amt > maxHp && maxHp > 0) {
      after = 0
      cond.dead = true; cond.dying = false; cond.unconscious = true; cond.majorWound = true
      notes.push('单次伤害超过最大耐久值 → 死亡')
    } else {
      if (maxHp > 0 && amt * 2 >= maxHp) {
        cond.majorWound = true; cond.prone = true
        notes.push('单次伤害 ≥ 最大耐久值一半 → 重伤')
        const con = int(sheet.attributes?.CON, 0)
        if (con > 0 && !cond.unconscious) {
          const d = C.d100Detail({ bonus: 0, penalty: 0 })
          const j = C.judge(d.roll, con, 'regular')
          if (!j.ok) { cond.unconscious = true; notes.push(`重伤体质检定 d100=${d.roll} vs CON ${con} → ${j.result} → 昏迷`) }
          else notes.push(`重伤体质检定 d100=${d.roll} vs CON ${con} → ${j.result}`)
        }
      }
      if (after <= 0) {
        if (cond.majorWound) { cond.dying = true; cond.unconscious = true; notes.push('耐久值归零且已重伤 → 濒死') }
        else { cond.unconscious = true; notes.push('耐久值归零 → 昏迷') }
      }
    }
  }
  sheet.derived = { ...(sheet.derived ?? {}) }
  const prevHpObj = sheet.derived.hp && typeof sheet.derived.hp === 'object' ? sheet.derived.hp : {}
  sheet.derived.hp = { ...prevHpObj, current: after, max: maxHp }
  sheet.conditions = cond
  C.persistSheet(sheet)
  if (prevActive?.name && prevActive.name !== sheet.name) {
    const af = C.findSheetFile(prevActive.name)
    if (af) C.setActive(prevActive.name, af)
  }
  if (entry) { entry.hp = after; entry.maxHp = maxHp }
  if (lines.length && notes.length) lines.push(`${sheet.name}：${notes.join('；')}（当前状态：${conditionNames(cond)}）`)
  return { hpBefore: before, hpAfter: after, maxHp, conditions: cond, notes, saved: true }
}

function applyVehicleDamagePoints(p, points, lines = []) {
  const pts = Math.max(0, int(points, 0))
  if (!pts) return { points: 0, buildLost: 0, build: p.build, text: '无伤害' }
  p.damageTaken = int(p.damageTaken, 0) + pts
  const before = num(p.build, 0)
  recomputeVehicleBuild(p)
  const lost = round2(before - num(p.build, 0))
  const text = `累计伤害 ${p.damageTaken} / 10 → 体格 ${before} → ${p.build}${p.wrecked ? '（报废）' : p.damaged ? '（损坏：驾驶相关检定 +1 惩罚骰）' : ''}`
  return { points: pts, buildLost: lost, build: p.build, damaged: p.damaged, wrecked: p.wrecked, text }
}

function applyAccidentTo(ch, p, severity, lines = []) {
  if (p.kind !== 'vehicle') throw new Error('交通事故表（表VI）只适用于载具。')
  const acc = findAccident(severity)
  if (!acc) {
    const list = accidentOptions().map((a) => `${a.key}（${a.label} ${a.damage}）`).join('、')
    throw new Error(`未知事故等级「${severity}」。可用：${list || 'light/moderate/severe/chaos/catastrophe'}。`)
  }
  const roll = CB.rollDamage(acc.damage)
  const total = Math.max(0, roll.total)
  const before = num(p.build, 0)
  p.accidentBuildLoss = num(p.accidentBuildLoss, 0) + total
  recomputeVehicleBuild(p)
  lines.push(`交通事故【${acc.label} ${acc.damage}】：${roll.detail} → 体格 ${before} → ${p.build}（${total} 点体格损失）${p.wrecked ? '·报废' : p.damaged ? '·损坏' : ''}`)
  const passengerResults = []
  const vehicleArmor = Math.max(0, int(p.armor, 0))
  for (const ps of p.passengers ?? []) {
    const armorVal = Math.max(0, int(ps.armor != null ? ps.armor : vehicleArmor, 0))
    const dealt = Math.max(0, total - armorVal)
    if (ps.hp == null && !ps.sheetFile) {
      passengerResults.push({ name: ps.name, hp: null, hpBefore: null, maxHp: ps.maxHp ?? null, raw: total, armor: armorVal, dealt, conditions: null, saved: false })
      continue
    }
    const dmg = applyDamageToEntry(ps, dealt, lines, { name: ps.name, file: ps.sheetFile })
    passengerResults.push({
      name: ps.name,
      hp: ps.hp,
      hpBefore: dmg.hpBefore,
      hpAfter: dmg.hpAfter ?? ps.hp,
      maxHp: dmg.maxHp ?? ps.maxHp ?? null,
      raw: total,
      armor: armorVal,
      dealt,
      conditions: dmg.conditions ?? null,
      saved: dmg.saved === true,
    })
  }
  if ((p.passengers ?? []).length) {
    lines.push(`乘客事故伤害（原始 ${total}，先按乘客护甲减免）：${passengerResults.map((x) => x.hp == null ? `${x.name}（HP 未登记；原始 ${x.raw}，护甲 ${x.armor}，实伤 ${x.dealt}）` : `${x.name} 原始 ${x.raw} / 护甲 ${x.armor} / 实伤 ${x.dealt}${x.hpBefore != null && x.hpBefore !== x.hp ? `，HP ${x.hpBefore} → ${x.hp}` : `，HP ${x.hp}`}`).join('、')}`)
  }
  let apLoss = null, apRes = null
  if (!p.wrecked) {
    apLoss = C.die(3)
    apRes = loseAp(p, apLoss)
    lines.push(`事故使载具失去 ${apLoss} AP（本轮余 ${apRes.ap}${apRes.debtAdded ? `，下轮欠 ${apRes.debtAdded} AP` : ''}）。`)
  }
  return { accident: acc.key, label: acc.label, damage: acc.damage, roll: roll.detail, buildLoss: total, build: p.build, damaged: p.damaged, wrecked: p.wrecked, passengers: passengerResults, apLoss }
}

function autoEndCheck(ch, lines) {
  if (ch.status !== 'active') return false
  const active = ch.participants.filter((p) => !p.wrecked)
  const hasFlee = active.some((p) => p.side === 'flee')
  const hasPursue = active.some((p) => p.side === 'pursue')
  if (hasFlee && hasPursue) return false
  ch.status = 'ended'
  ch.endedAt = new Date().toISOString()
  ch.result = !hasFlee && !hasPursue ? '所有参战者失去行动能力' : (!hasFlee ? '逃离方全部失去行动能力（追逐方获胜）' : '追逐方全部失去行动能力（逃离方成功逃脱）')
  lines.push(`【追逐结束】${ch.result}`)
  pushHistory(ch, { kind: 'end', text: ch.result })
  return true
}

/* ---------------- 地点轨 / 险境 / 障碍 ---------------- */
function hazardAt(ch, gap) {
  return (ch.hazards ?? []).find((h) => int(h.gap, 0) === gap)
}
function obstacleAt(ch, gap) {
  return (ch.obstacles ?? []).find((o) => int(o.gap, 0) === gap && !o.destroyed && num(o.durability, 0) > 0)
}

function addHazardRecord(ch, args) {
  const name = String(args.name ?? '').trim()
  if (!name) throw new Error('缺少险境名称 name。')
  const gap = int(args.gap, 0)
  if (gap < 2 || gap > ch.locations.length) throw new Error(`险境 gap 必须在 2–${ch.locations.length} 之间（gap 是目的地地点序号：从地点1前往地点2经过 gap:2；当前地点：${ch.locations.map((l, i) => `${i + 1}「${l.name}」`).join('、')}）。`)
  const existing = hazardAt(ch, gap)
  if (existing && args.replace !== true) throw new Error(`gap ${gap} 已有险境「${existing.name}」（传 replace:true 可替换）。`)
  const h = {
    gap, name,
    skills: normalizeSkills(args.skills ?? args.skill),
    difficulty: args.difficulty ? normDifficulty(args.difficulty) : null,
    damage: args.damage != null && args.damage !== '' ? args.damage : null,
    accident: args.accident != null && args.accident !== '' ? args.accident : null,
    apLoss: args.apLoss != null ? int(args.apLoss, 0) : null,
    note: String(args.note ?? ''),
  }
  if (existing) ch.hazards = (ch.hazards ?? []).filter((x) => int(x.gap, 0) !== gap)
  ch.hazards = ch.hazards ?? []
  ch.hazards.push(h)
  ch.hazards.sort((a, b) => int(a.gap, 0) - int(b.gap, 0))
  return h
}

function addObstacleRecord(ch, args) {
  const name = String(args.name ?? '').trim()
  if (!name) throw new Error('缺少障碍名称 name。')
  const gap = int(args.gap, 0)
  if (gap < 2 || gap > ch.locations.length) throw new Error(`障碍 gap 必须在 2–${ch.locations.length} 之间（gap 是目的地地点序号：从地点1前往地点2经过 gap:2）。`)
  const existing = obstacleAt(ch, gap)
  if (existing && args.replace !== true) throw new Error(`gap ${gap} 已有障碍「${existing.name}」（传 replace:true 可替换）。`)
  const dur = num(args.durability != null ? args.durability : args.hp, NaN)
  if (!Number.isFinite(dur) || dur <= 0) throw new Error('障碍需要 durability（耐久值，正数）。参考：室内门/薄围栏 5，后屋门 10，坚固室外门 15，9寸砖墙 25，大树 50，混凝土桥墩 100。')
  const o = {
    gap, name, durability: dur, maxDurability: args.maxDurability != null ? num(args.maxDurability, dur) : dur,
    skills: normalizeSkills(args.skills ?? args.skill),
    difficulty: args.difficulty ? normDifficulty(args.difficulty) : null,
    note: String(args.note ?? ''),
    destroyed: false,
  }
  if (existing) ch.obstacles = (ch.obstacles ?? []).filter((x) => !(int(x.gap, 0) === gap && !x.destroyed))
  ch.obstacles = ch.obstacles ?? []
  ch.obstacles.push(o)
  ch.obstacles.sort((a, b) => int(a.gap, 0) - int(b.gap, 0))
  return o
}

function formatHazardTag(h) {
  const bits = []
  if ((h.skills ?? []).length) bits.push(h.skills.join('/'))
  else bits.push('技能由 KP 指定')
  if (h.difficulty) bits.push(difficultyLabel(h.difficulty))
  if (h.damage != null) bits.push(`伤害 ${h.damage}`)
  if (h.accident != null) bits.push(`事故 ${accidentLabel(h.accident)}`)
  if (h.apLoss != null) bits.push(`AP 损失 ${h.apLoss}`)
  if (h.note) bits.push(h.note)
  return `险境「${h.name}」[${bits.join('；')}]`
}

function formatObstacleTag(o) {
  const bits = []
  if ((o.skills ?? []).length) bits.push(o.skills.join('/'))
  if (o.difficulty) bits.push(difficultyLabel(o.difficulty))
  if (o.note) bits.push(o.note)
  return `障碍「${o.name}」${bits.length ? `[${bits.join('；')}]` : ''} 耐久 ${o.durability}/${o.maxDurability}`
}

/* ---------------- 开始追逐 ---------------- */
export function startChase(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const force = args.force === true
  const existing = loadChase(campaign)
  if (existing && existing.status === 'active' && !force) {
    throw new Error(`战役「${campaign}」已有进行中的追逐（第 ${existing.round} 轮）。如需放弃并重新开始请传 force:true，或先 action=end。`)
  }
  const fleeSpecs = args.fleeing ?? args.evaders ?? args.flee
  const pursueSpecs = args.pursuers ?? args.chasers ?? args.pursue
  if (!Array.isArray(fleeSpecs) || !fleeSpecs.length) throw new Error('缺少 fleeing（逃离者列表：角色卡名字符串，或 {name,...}/{vehicle,...} 对象）。')
  if (!Array.isArray(pursueSpecs) || !pursueSpecs.length) throw new Error('缺少 pursuers（追逐者列表：角色卡名字符串，或 {name,...}/{vehicle,...} 对象）。')

  const startGap = args.startGap == null ? 2 : Math.max(1, Math.min(20, int(args.startGap, 2)))
  const fleeing = fleeSpecs.map((s) => parseParticipant(s, 'flee'))
  const pursuers = pursueSpecs.map((s) => parseParticipant(s, 'pursue'))
  const all = [...fleeing, ...pursuers]
  const seen = new Set()
  for (const p of all) {
    if (seen.has(p.name)) throw new Error(`参战者名称重复：「${p.name}」。请为同名角色/载具加区分（如 {name:"哈维的轿车", vehicle:"标准轿车", driver:"哈维"}）。`)
    seen.add(p.name)
  }

  const locsRaw = Array.isArray(args.locations) ? args.locations : []
  const count = Math.max(locsRaw.length, startGap + 1)
  const locations = []
  for (let i = 0; i < count; i++) {
    const raw = locsRaw[i]
    const name = raw == null ? `地点${i + 1}` : (typeof raw === 'string' ? raw.trim() || `地点${i + 1}` : String(raw.name ?? '').trim() || `地点${i + 1}`)
    locations.push({ name })
  }

  const skipSpeed = args.skipSpeed === true
  for (const p of all) {
    if (skipSpeed && p._manualAdjust == null && p.speedResult == null && p.speedRoll == null) {
      p.speed = null
      p.mov = p.baseMov
    } else {
      rollSpeedCheck(p)
    }
  }
  const speedLines = all.map(speedLine)
  const speedGrowth = all.map((p) => p.speed?.growth ?? null).filter(Boolean)
  const growthLines = speedGrowth.filter((g) => g.added && g.marked).map((g) => `成长标记：${g.marked}`)

  const maxPursue = Math.max(...pursuers.map((p) => p.mov))
  const escaped = fleeing.every((p) => p.mov > maxPursue) && force !== true
  if (escaped) {
    const lines = ['【速度检定】', ...speedLines, '', `逃离者调整后的 MOV 高于所有追逐者（追逐者最高 MOV ${maxPursue}）→ 逃离者成功逃脱，不进入追逐。`]
    lines.push(...growthLines)
    return { started: false, escaped: true, growth: speedGrowth, text: lines.join('\n'), data: { campaign, escaped: true, growth: speedGrowth, speedChecks: all.map((p) => ({ name: p.name, mov: p.mov, speed: p.speed })) } }
  }

  const ch = {
    campaign,
    title: String(args.title ?? '').trim() || `${fleeing.map((p) => p.name).join('、')} 的追逐`,
    status: 'active',
    round: 1,
    turnIndex: 0,
    startGap,
    locations,
    participants: all,
    order: [],
    orderNotes: [],
    hazards: [],
    obstacles: [],
    history: [],
    startedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
  for (const p of fleeing) {
    p.position = p._location != null ? Math.max(0, Math.min(locations.length - 1, p._location - 1)) : Math.min(startGap, locations.length - 1)
    delete p._location
  }
  for (const p of pursuers) {
    p.position = p._location != null ? Math.max(0, Math.min(locations.length - 1, p._location - 1)) : 0
    delete p._location
  }
  if (Array.isArray(args.hazards)) for (const h of args.hazards) addHazardRecord(ch, h ?? {})
  if (Array.isArray(args.obstacles)) for (const o of args.obstacles) addObstacleRecord(ch, o ?? {})

  const built = buildOrder(ch.participants)
  ch.order = built.order
  ch.orderNotes = built.notes
  assignRoundAp(ch)
  ch.turnIndex = 0
  pushHistory(ch, { kind: 'start', text: `追逐开始：${fleeing.map((p) => p.name).join('、')} 逃离，${pursuers.map((p) => p.name).join('、')} 追赶（起点间距 ${startGap} 个地点）` })

  const lines = []
  lines.push('【速度检定】')
  lines.push(...speedLines)
  if (force === true && fleeing.every((p) => p.mov > maxPursue)) lines.push('（逃离者 MOV 更高，但 KP 传了 force:true，仍进入追逐。）')
  if (built.notes.length) lines.push(`DEX 相同时的先后对抗：${built.notes.join('；')}`)
  lines.push('')
  lines.push(chaseStatusText(ch))
  if (growthLines.length) lines.push(...growthLines)
  saveChase(ch)
  return { started: true, escaped: false, chase: ch, growth: speedGrowth, text: lines.join('\n'), data: { campaign, started: true, round: 1, order: ch.order, current: ch.order[0] ?? null, growth: speedGrowth } }
}

/* ---------------- 状态文本 ---------------- */
export function chaseStatusText(ch) {
  if (!ch) return '（没有追逐记录）'
  const lines = []
  lines.push(`【追逐】${ch.title ?? '追逐'} · 第 ${ch.round} 轮${ch.status === 'ended' ? ' · 已结束' : ''}`)
  if (ch.result) lines.push(`结果：${ch.result}`)
  lines.push('')
  for (let i = 0; i < ch.locations.length; i++) {
    const loc = ch.locations[i]
    const here = ch.participants.filter((p) => p.position === i).map((p) => `${p.name}${p.wrecked ? '（报废）' : p.crashed ? '（失事）' : ''}`).join('、') || '（无人）'
    lines.push(`地点${i + 1}「${loc.name}」：${here}`)
    if (i < ch.locations.length - 1) {
      const g = i + 2
      const bits = []
      for (const h of (ch.hazards ?? []).filter((x) => int(x.gap, 0) === g)) bits.push(formatHazardTag(h))
      for (const o of (ch.obstacles ?? []).filter((x) => int(x.gap, 0) === g && !x.destroyed)) bits.push(formatObstacleTag(o))
      for (const o of (ch.obstacles ?? []).filter((x) => int(x.gap, 0) === g && x.destroyed)) bits.push(`已摧毁障碍「${o.name}」`)
      lines.push(`  ↓ gap ${g}（地点${i + 1}→地点${i + 2}）：${bits.length ? bits.join('；') : '（无险境/障碍）'}`)
    }
  }
  lines.push('')
  lines.push('参战者（DEX 行动顺序）：')
  const cur = ch.status === 'active' ? ch.order[ch.turnIndex] : null
  ch.order.forEach((name, idx) => {
    const p = ch.participants.find((x) => x.name === name)
    if (!p) return
    const marker = name === cur ? ' ▶' : ''
    const posName = ch.locations[p.position]?.name ?? `地点${p.position + 1}`
    const side = p.side === 'flee' ? '逃离者' : '追逐者'
    const kind = p.kind === 'character' ? '角色' : p.kind === 'vehicle' ? '载具' : 'NPC'
    const movText = p.speed ? `MOV ${p.mov}（基础 ${p.baseMov}，速度检定 ${p.speed.adjust >= 0 ? '+' : ''}${p.speed.adjust}）` : `MOV ${p.mov}（基础 ${p.baseMov}，速度未检定）`
    const apText = `AP ${p.ap}${p.apDebt ? `（下轮欠 ${p.apDebt} AP）` : ''}`
    const bits = [`${idx + 1}.${marker} ${p.name} [${side}/${kind}] 地点${p.position + 1}「${posName}」`, movText, apText]
    if (p.kind === 'vehicle') {
      bits.push(`体格 ${p.build}/${p.baseBuild}${p.damaged && !p.wrecked ? '（损坏：驾驶检定 +1 惩罚骰）' : ''}${p.wrecked ? '（报废）' : ''}${p.crashed ? '（失事）' : ''}`)
      bits.push(`乘客护甲 ${p.armor}`)
      if (p.driver) bits.push(`驾驶员 ${p.driver}（${p.drivingSkill} ${p.skillValue ?? '?'}）`)
      if ((p.passengers ?? []).length) bits.push(`乘客：${p.passengers.map((x) => `${x.name}${x.hp == null ? '' : ` HP ${x.hp}${x.maxHp != null ? '/' + x.maxHp : ''}`}`).join('、')}`)
    } else if (p.hp != null) {
      bits.push(`HP ${p.hp}${p.maxHp != null ? '/' + p.maxHp : ''}`)
    }
    lines.push('  ' + bits.join(' | '))
  })
  if (ch.status === 'active') {
    lines.push('')
    lines.push(`当前行动者：${cur ?? '（无）'}`)
    lines.push('提示：move = 1 AP（经险境时做检定；谨慎可每 1 AP 换 1 个奖励骰，最多 2 个）；passObstacle / breakObstacle = 1 AP；next 结束当前回合，一轮结束自动推进约 10 秒游戏时间。')
  }
  const hist = (ch.history ?? []).slice(-6)
  if (hist.length) {
    lines.push('')
    lines.push('最近记录：')
    for (const h of hist) lines.push(`  · [第${h.round ?? '?'}轮] ${h.text ?? ''}`)
  }
  return lines.join('\n')
}

export function chaseStatus(campaign = 'default') {
  const ch = loadChase(campaign)
  if (!ch) return { text: `战役「${campaign}」当前没有追逐记录。用 coc_chase { action: "start", ... } 开始追逐。`, data: { campaign, chase: null } }
  const cur = ch.status === 'active' ? (ch.order[ch.turnIndex] ?? null) : null
  return { text: chaseStatusText(ch), data: { campaign, status: ch.status, round: ch.round, order: ch.order, current: cur } }
}

/* ---------------- 回合推进 ---------------- */
export function nextTurn(campaign = 'default') {
  const ch = requireChase(campaign)
  const lines = []
  const curName = ch.order[ch.turnIndex]
  const cur = ch.participants.find((p) => p.name === curName)
  if (cur && cur.ap > 0) lines.push(`（${cur.name} 仍有 ${cur.ap} AP，回合被跳过）`)
  let endedRound = false
  const activeInOrder = () => ch.order.every((n) => { const x = ch.participants.find((y) => y.name === n); return !x || x.wrecked })
  if (activeInOrder()) {
    lines.push('没有可行动者。可结束追逐（action=end）或添加参战者。')
  } else {
    let guard = 0
    while (guard++ < ch.order.length * 2 + 4) {
      ch.turnIndex++
      if (ch.turnIndex >= ch.order.length) {
        ch.round++
        const ap = assignRoundAp(ch)
        ch.turnIndex = 0
        endedRound = true
        lines.push(`—— 第 ${ch.round - 1} 轮结束，进入第 ${ch.round} 轮：全场最低 MOV ${ap.min}，各参战者 AP 重算为 1+(MOV−${ap.min})${ap.paidNotes.length ? `；偿还上轮欠 AP：${ap.paidNotes.join('、')}` : ''} ——`)
        pushHistory(ch, { round: ch.round, kind: 'round', text: `进入第 ${ch.round} 轮` })
      }
      const name = ch.order[ch.turnIndex]
      const p = ch.participants.find((x) => x.name === name)
      if (p && !p.wrecked) break
      if (activeInOrder()) break
    }
    const nextName = ch.order[ch.turnIndex]
    const nextP = ch.participants.find((p) => p.name === nextName)
    lines.push(`当前行动者：${nextName && nextP && !nextP.wrecked ? nextName : '（无可用行动者）'}`)
  }
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, endedRound }
}

/* ---------------- 移动 / 险境 ---------------- */
function convergenceLines(ch, p) {
  const opp = ch.participants.filter((x) => x.side !== p.side && x.position === p.position && !x.wrecked)
  if (!opp.length) return []
  return [`⚠ 同地点：${p.name} 与 ${opp.map((x) => x.name).join('、')} 都在「${ch.locations[p.position]?.name ?? '?'}」（攻击/战技请用 coc_attack / coc_maneuver，或由 KP 裁定）。`]
}

export function moveParticipant(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = actorFor(ch, args.name, args.force === true)
  if (p.crashed) throw new Error(`「${p.name}」已失事，无法移动。可由 KP 裁定是否弃车或更换载具。`)
  const fromIdx = p.position
  if (fromIdx >= ch.locations.length - 1) {
    throw new Error(`「${p.name}」已在最后一个地点「${ch.locations[fromIdx].name}」，前方没有地点。可用 coc_chase action=addLocation 追加地点。`)
  }
  const gap = fromIdx + 2
  const obstacle = obstacleAt(ch, gap)
  if (obstacle) {
    throw new Error(`前方（地点${fromIdx + 1}→地点${fromIdx + 2}，gap ${gap}）有障碍「${obstacle.name}」（耐久 ${obstacle.durability}/${obstacle.maxDurability}），无法直接移动。请先用 passObstacle（技能越过）或 breakObstacle（破坏/载具冲撞）；均消耗 1 AP。`)
  }
  const hazard = hazardAt(ch, gap)
  const cautious = Math.max(0, Math.min(2, int(args.cautious ?? 0, 0)))
  const extraBonus = Math.max(0, int(args.bonus ?? 0, 0))
  const extraPenalty = Math.max(0, int(args.penalty ?? 0, 0))
  if (cautious > 0 && !hazard) throw new Error('此处没有险境，无需谨慎行动（cautious）。')
  const cost = 1 + cautious
  if (!hazard && args.roll != null) { /* 无险境时忽略 roll */ }
  chargeAp(p, cost)

  const fromName = ch.locations[fromIdx].name
  const toName = ch.locations[fromIdx + 1].name
  const lines = [`${p.name} 从「${fromName}」前往「${toName}」（消耗 ${cost} AP${cautious ? `，含 ${cautious} 个奖励骰` : ''}）。`]
  const entry = { kind: 'move', actor: p.name, from: fromName, to: toName, gap, cost, cautious, hazard: hazard ? hazard.name : null, growth: null }
  p.position = fromIdx + 1

  if (hazard) {
    const skill = args.skill ?? args.skillName ?? (hazard.skills?.length ? hazard.skills[0] : '')
    if (!skill && (args.target == null && args.skillValue == null)) {
      throw new Error(`险境「${hazard.name}」未登记技能，且未传 skill。请传此次用于越过险境的技能名（如 运动/跳跃/驾驶/敏捷等）。`)
    }
    const difficulty = args.difficulty ?? hazard.difficulty ?? 'regular'
    const check = performCheck(p, { skill, difficulty, bonus: cautious + extraBonus, penalty: extraPenalty, roll: args.roll, targetOverride: args.target ?? args.skillValue })
    entry.check = check
    entry.growth = check.growth ?? null
    const diceText = check.bonus || check.penalty ? `，${check.bonus ? `奖励骰 ${check.bonus}` : ''}${check.bonus && check.penalty ? ' / ' : ''}${check.penalty ? `惩罚骰 ${check.penalty}` : ''}` : ''
    lines.push(`险境「${hazard.name}」：${check.label} 检定 d100=${check.roll}（目标 ${check.target}${diceText}；${check.difficultyLabel}难度）→ ${check.result}`)
    if (check.ok) {
      lines.push(`成功越过险境，抵达「${toName}」。`)
    } else {
      const loss = args.apLoss != null ? int(args.apLoss, 0) : (hazard.apLoss != null ? int(hazard.apLoss, 0) : C.die(3))
      const apRes = loseAp(p, loss)
      lines.push(`失败：失去 ${loss} AP（本轮余 ${apRes.ap}${apRes.debtAdded ? `，下轮欠 ${apRes.debtAdded} AP` : ''}），但仍移动到「${toName}」。`)
      entry.apLoss = loss
      if (p.kind === 'vehicle') {
        const sevKey = args.accident ?? hazard.accident ?? defaultAccidentKey(check.difficulty)
        const acc = applyAccidentTo(ch, p, sevKey, lines)
        entry.accident = acc
        autoEndCheck(ch, lines)
      } else {
        const dmgExpr = args.damage ?? hazard.damage ?? null
        if (dmgExpr != null && dmgExpr !== '') {
          const dmg = resolveDamage(dmgExpr)
          const dr = applyDamageToEntry(p, dmg.amount, lines, { name: p.name, file: p.sheetFile })
          const hpText = dr.hpBefore != null && dr.hpBefore !== dr.hpAfter
            ? `HP ${dr.hpBefore} → ${dr.hpAfter}${dr.maxHp != null ? '/' + dr.maxHp : ''}`
            : `HP ${dr.hpAfter}${dr.maxHp != null ? '/' + dr.maxHp : ''}`
          lines.push(`受到 ${dmg.amount} 点伤害（${dmg.detail}）→ ${hpText}${dr.saved ? `（状态：${conditionNames(dr.conditions)}）` : ''}`)
          entry.damage = { amount: dmg.amount, detail: dmg.detail, hpAfter: dr.hpAfter, hpBefore: dr.hpBefore, conditions: dr.conditions ?? null }
        }
      }
    }
  } else {
    lines.push(`没有险境，顺利抵达「${toName}」。`)
  }
  lines.push(...convergenceLines(ch, p))
  if (entry.growth?.added && entry.growth.marked) lines.push(`成长标记：${entry.growth.marked}`)
  entry.text = lines.join(' ')
  pushHistory(ch, entry)
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, entry, growth: entry.growth ?? null }
}

/* ---------------- 越过障碍 ---------------- */
export function passObstacle(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = actorFor(ch, args.name, args.force === true)
  if (p.kind === 'vehicle') throw new Error('载具不能以技能检定越过障碍，请用 breakObstacle（冲撞破坏障碍，每点体格 1D10 伤害）。')
  if (p.crashed) throw new Error(`「${p.name}」已失事，无法行动。`)
  const fromIdx = p.position
  if (fromIdx >= ch.locations.length - 1) throw new Error(`「${p.name}」已在最后一个地点，前方没有地点。`)
  const gap = fromIdx + 2
  const ob = obstacleAt(ch, gap)
  if (!ob) throw new Error(`前方（gap ${gap}）没有障碍，直接 move 即可。`)
  const skill = args.skill ?? (ob.skills?.length ? ob.skills[0] : '')
  if (!skill) throw new Error(`请指定越过障碍的技能 skill（例如 运动/跳跃/攀爬/锁匠/力量）；该障碍登记：${(ob.skills ?? []).join('、') || '无'}。`)
  chargeAp(p, 1)
  const check = performCheck(p, { skill, difficulty: args.difficulty ?? ob.difficulty ?? 'regular', bonus: args.bonus ?? 0, penalty: args.penalty ?? 0, roll: args.roll, targetOverride: args.target ?? args.skillValue })
  const fromName = ch.locations[fromIdx].name
  const toName = ch.locations[fromIdx + 1].name
  const lines = [`${p.name} 试图越过障碍「${ob.name}」（消耗 1 AP）。`]
  lines.push(`${check.label} 检定 d100=${check.roll}（目标 ${check.target}；${check.difficultyLabel}难度）→ ${check.result}`)
  const entry = { kind: 'passObstacle', actor: p.name, obstacle: ob.name, gap, check, growth: check.growth ?? null }
  if (check.ok) {
    p.position = fromIdx + 1
    lines.push(`成功越过障碍，抵达「${toName}」。`)
    lines.push(...convergenceLines(ch, p))
  } else {
    lines.push(`失败：障碍「${ob.name}」仍然阻挡去路，${p.name} 留在「${fromName}」（已消耗 1 AP）。`)
  }
  if (entry.growth?.added && entry.growth.marked) lines.push(`成长标记：${entry.growth.marked}`)
  entry.text = lines.join(' ')
  pushHistory(ch, entry)
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, entry, growth: entry.growth ?? null }
}

/* ---------------- 破坏障碍 ---------------- */
export function breakObstacle(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = actorFor(ch, args.name, args.force === true)
  if (p.crashed) throw new Error(`「${p.name}」已失事，无法行动。`)
  const fromIdx = p.position
  if (fromIdx >= ch.locations.length - 1) throw new Error(`「${p.name}」已在最后一个地点，前方没有地点。`)
  const gap = fromIdx + 2
  const ob = obstacleAt(ch, gap)
  if (!ob) throw new Error(`前方（gap ${gap}）没有障碍。`)
  chargeAp(p, 1)
  const before = num(ob.durability, 0)
  const lines = [`${p.name} 试图破坏障碍「${ob.name}」（耐久 ${before}/${ob.maxDurability}，消耗 1 AP）。`]
  const entry = { kind: 'breakObstacle', actor: p.name, obstacle: ob.name, gap, growth: null }

  if (p.kind === 'vehicle') {
    if (ob.difficulty) lines.push(`障碍难度（${difficultyLabel(ob.difficulty)}）只影响技能检定；载具冲撞按体格造成伤害，不进行技能检定，不受障碍难度影响。`)
    let damage
    if (args.damage != null && args.damage !== '') {
      damage = resolveDamage(args.damage)
    } else {
      const dice = Math.max(1, Math.ceil(num(p.build, 0)))
      const rolls = []
      for (let i = 0; i < dice; i++) rolls.push(C.die(10))
      const total = rolls.reduce((a, b) => a + b, 0)
      damage = { amount: total, detail: `载具冲撞：${dice}D10（每点体格 1D10）= ${rolls.join('+')} = ${total}` }
    }
    ob.durability = Math.max(0, before - damage.amount)
    entry.damage = damage.amount
    entry.roll = damage.detail
    lines.push(`${damage.detail} → 障碍耐久 ${before} → ${ob.durability}`)
    if (ob.durability <= 0) {
      ob.destroyed = true
      lines.push(`障碍「${ob.name}」被摧毁！`)
      const battering = Math.floor(before / 2)
      if (battering > 0) {
        const vr = applyVehicleDamagePoints(p, battering, lines)
        entry.battering = { points: battering, buildLost: vr.buildLost, build: vr.build, text: vr.text }
        lines.push(`反冲：障碍受冲击前耐久 ${before} 的一半 = ${battering} 点伤害 → ${vr.text}`)
      } else {
        lines.push('反冲：障碍受冲击前耐久一半不足 10 点，载具忽略（每 10 点伤害才降 1 体格）。')
      }
      autoEndCheck(ch, lines)
    } else {
      lines.push('障碍未被摧毁 → 载具失事！')
      p.crashed = true
      entry.crashed = true
      const sevKey = args.accident ?? 'moderate'
      const acc = applyAccidentTo(ch, p, sevKey, lines)
      entry.accident = acc
      autoEndCheck(ch, lines)
    }
  } else {
    const skill = args.skill ?? '力量'
    const check = performCheck(p, { skill, difficulty: args.difficulty ?? ob.difficulty ?? 'regular', bonus: args.bonus ?? 0, penalty: args.penalty ?? 0, roll: args.roll, targetOverride: args.target ?? args.skillValue })
    entry.check = check
    entry.growth = check.growth ?? null
    lines.push(`${check.label} 检定 d100=${check.roll}（目标 ${check.target}；${check.difficultyLabel}难度）→ ${check.result}`)
    if (check.ok) {
      if (args.damage != null && args.damage !== '') {
        const dmg = resolveDamage(args.damage)
        ob.durability = Math.max(0, before - dmg.amount)
        entry.damage = dmg.amount
        lines.push(`${dmg.detail} → 障碍耐久 ${before} → ${ob.durability}`)
        if (ob.durability <= 0) { ob.destroyed = true; lines.push(`障碍「${ob.name}」被摧毁！`) }
      } else {
        lines.push('检定成功，但未提供 damage（如 1D6），障碍耐久不变（伤害由 KP 裁定；可用 coc_attack/武器伤害传 damage）。')
      }
    } else {
      lines.push(`失败：障碍「${ob.name}」毫发无损（已消耗 1 AP）。`)
    }
    if (entry.growth?.added && entry.growth.marked) lines.push(`成长标记：${entry.growth.marked}`)
  }
  entry.text = lines.join(' ')
  pushHistory(ch, entry)
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, entry, growth: entry.growth ?? null }
}

/* ---------------- 险境/障碍/地点/参战者管理 ---------------- */
export function addHazard(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const h = addHazardRecord(ch, args)
  const lines = [`已在 gap ${h.gap}（地点${h.gap - 1}→地点${h.gap}）加入${formatHazardTag(h)}。`]
  pushHistory(ch, { kind: 'addHazard', text: lines[0] })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, hazard: h }
}

export function addObstacle(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const o = addObstacleRecord(ch, args)
  const lines = [`已在 gap ${o.gap}（地点${o.gap - 1}→地点${o.gap}）加入${formatObstacleTag(o)}。`]
  pushHistory(ch, { kind: 'addObstacle', text: lines[0] })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, obstacle: o }
}

export function addLocation(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const idx = ch.locations.length + 1
  const name = String(args.name ?? '').trim() || `地点${idx}`
  ch.locations.push({ name })
  const lines = [`已追加地点${idx}「${name}」。`]
  pushHistory(ch, { kind: 'addLocation', text: lines[0] })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines }
}

export function addParticipant(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const sideRaw = String(args.side ?? '').trim().toLowerCase()
  if (!['flee', 'pursue'].includes(sideRaw)) throw new Error('中途加入须指定 side: "flee"（逃离者）或 "pursue"（追逐者）。')
  const spec = args.participant ?? args
  const p = parseParticipant(spec, sideRaw)
  if (ch.participants.some((x) => x.name === p.name)) throw new Error(`参战者「${p.name}」已在追逐中。`)
  if (!(args.skipSpeed === true) || p._manualAdjust != null || p.speedResult != null || p.speedRoll != null) rollSpeedCheck(p)
  if (p._location != null) p.position = Math.max(0, Math.min(ch.locations.length - 1, p._location - 1))
  else p.position = sideRaw === 'flee' ? ch.locations.length - 1 : 0
  delete p._location
  const min = Math.min(...ch.participants.filter((x) => !x.wrecked).map((x) => x.mov), p.mov)
  p.ap = 1 + Math.max(0, p.mov - min)
  p.apDebt = 0
  // 按 DEX 插入行动顺序（同值排在后方）
  let idx = 0
  while (idx < ch.order.length) {
    const q = ch.participants.find((x) => x.name === ch.order[idx])
    if (q && q.dex >= p.dex) idx++
    else break
  }
  ch.order.splice(idx, 0, p.name)
  if (idx <= ch.turnIndex) ch.turnIndex++
  ch.participants.push(p)
  const lines = [`「${p.name}」以${p.side === 'flee' ? '逃离者' : '追逐者'}身份中途加入（地点${p.position + 1}「${ch.locations[p.position].name}」，${speedLine(p)}，AP ${p.ap}）。`]
  const growth = p.speed?.growth ?? null
  if (growth?.added && growth.marked) lines.push(`成长标记：${growth.marked}`)
  pushHistory(ch, { kind: 'addParticipant', actor: p.name, text: lines.join(' ') })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, participant: p, growth }
}

export function removeParticipant(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = findParticipant(ch, args.name)
  const removedIdx = ch.order.indexOf(p.name)
  const wasCurrent = ch.order[ch.turnIndex] === p.name
  ch.order = ch.order.filter((n) => n !== p.name)
  ch.participants = ch.participants.filter((x) => x !== p)
  if (removedIdx >= 0 && removedIdx < ch.turnIndex) ch.turnIndex--
  const lines = [`已将「${p.name}」移出追逐。`]
  if (!ch.participants.length) {
    ch.status = 'ended'
    ch.endedAt = new Date().toISOString()
    ch.result = '所有参战者已离场，追逐结束'
    lines.push(`【追逐结束】${ch.result}`)
  } else {
    if (wasCurrent && ch.turnIndex >= ch.order.length) {
      ch.round++
      const ap = assignRoundAp(ch)
      ch.turnIndex = 0
      lines.push(`—— 进入第 ${ch.round} 轮：AP 已按 MOV 重算（全场最低 MOV ${ap.min}）——`)
    }
    autoEndCheck(ch, lines)
  }
  pushHistory(ch, { kind: 'removeParticipant', actor: p.name, text: lines.join(' ') })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines }
}

/* ---------------- 事故 / AP 裁定 / 结束 ---------------- */
export function applyAccidentByName(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = findParticipant(ch, args.name)
  if (p.kind !== 'vehicle') throw new Error('交通事故表（表VI）只适用于载具。角色受到伤害请用 coc_combat action=damage 或由 KP 直接结算 HP。')
  const severity = args.accident ?? args.severity ?? 'moderate'
  const lines = []
  const res = applyAccidentTo(ch, p, severity, lines)
  autoEndCheck(ch, lines)
  pushHistory(ch, { kind: 'accident', actor: p.name, text: lines.join(' '), accident: res.accident })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, result: res }
}

export function penalizeParticipant(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const p = findParticipant(ch, args.name)
  const loss = args.apLoss != null ? int(args.apLoss, 1) : C.die(3)
  const res = loseAp(p, loss)
  const reason = String(args.reason ?? '').trim()
  const lines = [`${p.name} 失去 ${loss} AP${reason ? `（${reason}）` : ''}：本轮余 ${res.ap}${res.debtAdded ? `，下轮欠 ${res.debtAdded} AP` : ''}。`]
  pushHistory(ch, { kind: 'penalize', actor: p.name, text: lines.join(' '), apLoss: loss })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines, result: res }
}

export function endChase(args = {}) {
  const campaign = String(args.campaign ?? 'default')
  const ch = requireChase(campaign)
  const result = String(args.result ?? args.reason ?? '').trim()
  ch.status = 'ended'
  ch.endedAt = new Date().toISOString()
  ch.result = result || 'KP 结束追逐'
  const lines = [`【追逐结束】${ch.result}`]
  pushHistory(ch, { kind: 'end', text: ch.result })
  ch.updatedAt = new Date().toISOString()
  saveChase(ch)
  return { chase: ch, lines }
}
