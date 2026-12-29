// continuity.js — 战役连续性层：结构化连续性记录、协议/承诺、NPC 状态与自动注入用状态卡
//
// 设计要点：
// - 连续性记录保存在 campaign.continuity 中，由工具写入（唯一事实源），状态卡由它确定性渲染。
// - 任何会改变状态卡内容的修改都会递增 continuity.revision；守秘人预设通过 DSH 的
//   systemPrompt.context 在每轮组上下文时动态渲染状态卡，文本变化即会以新的
//   runtime-context 快照替换旧快照，不依赖对话摘要是否“记得”。
// - 协议证据校验：涉及调查员/玩家的协议（parties 或 terms 任一提到玩家指代/已知玩家角色名），只有玩家明确答应、且有玩家原话引用时才能标为 accepted。
import * as C from './core.js'

export const STATUS_LABEL = {
  proposed: '未答复提议',
  accepted: '已接受',
  rejected: '已拒绝',
  fulfilled: '已履行',
  unfulfilled: '未履行',
  broken: '已破裂',
}

export const STATUS_TRANSITIONS = {
  proposed: ['accepted', 'rejected'],
  accepted: ['fulfilled', 'unfulfilled', 'broken'],
  rejected: ['proposed'],
  fulfilled: [],
  unfulfilled: [],
  broken: [],
}

export const EVIDENCE_LABEL = {
  player: '玩家原话',
  npc: 'NPC 表态',
  roll: '检定/机制结果',
  scene: '场景事实',
  none: '无',
}

const STATUS_ALIAS = {
  proposed: ['proposed', 'pending', '提议', '提议中', '未答复', '未答复提议', '待答复', '待定', '提出'],
  accepted: ['accepted', 'agree', 'agreed', '接受', '已接受', '答应', '已答应', '同意', '达成', '约定', '已确认'],
  rejected: ['rejected', '拒绝', '已拒绝', '回绝', '未答应'],
  fulfilled: ['fulfilled', '履行', '已履行', '兑现', '已兑现', '完成'],
  unfulfilled: ['unfulfilled', 'missed', '未履行', '没履行', '落空'],
  broken: ['broken', '破裂', '已破裂', '撕毁', '违背', '翻脸', '违约'],
}
const EVIDENCE_ALIAS = {
  player: ['player', '玩家', '调查员', '玩家原话', '原话'],
  npc: ['npc', 'npc表态', 'npc表态/转述', '转述', '表态'],
  roll: ['roll', '检定', '机制', '机制结果', '检定结果'],
  scene: ['scene', '场景', '场景事实', '目击'],
  none: ['none', '无', '没有', ''],
}
// 玩家指代规则（连续性证据校验）：
// - 多字中文指代词允许在 terms 自由文本中包含匹配；
// - 英文 pc/player（含复数）必须是独立英文词，不能用 includes('pc')（否则 "NPC" 会命中 "pc"）；
// - 单字「你」只匹配独立成词或明确的第二人称短语，且排除「迷你」等构词，不能拿子串去扫任意名称；
// - 已知玩家角色名在 parties 中按整项/独立 token 匹配（"NPC 李明" 不算李明本人），在 terms 中按独立指称匹配。
const PLAYER_TEXT_TOKENS = ['玩家角色', '调查员', '玩家', '你们', '队伍']
const PLAYER_EN_RE = /(?<![a-z0-9_])(?:pcs?|players?)(?![a-z0-9_])/i
const PLAYER_YOU_TOKEN_RE = /(?<!迷)你(?=$|[\s，。！？、；：,.!?;:…—\-/|"'“”‘’（）()【】\[\]《》])/
const PLAYER_YOU_PHRASE_RE = /(?<!迷)你(?:先|再|也|都|就|还|已经|曾经|曾|必须|一定|务必|应当|应该|要|将|会|得|能|可以|可|愿意|愿|肯|同意|答应|承诺|保证|发誓|说好|说定|说|带|去|来|到|送|做|等|把|给|跟|和|与|帮|负责|处理|交|拿|付|签|别|不要|不许|不准|不能|不用|不必|不会|不|没|的|自己|俩|是否|是不是|若|如果|明天|今天|今晚|明早|明晚|现在|马上|立刻|待会|稍后|改天|下次|回头|到时|之后|以后|准时)/
const PARTY_SEP_RE = /[\s:：\-—–/|,，、;；()（）[\]【】]+/
const CJK_RE = /[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/
// 中文自由文本没有空格：名字出现在 terms 里时，前后若紧邻其他汉字，只认落在常见虚词/谓语动词边界上的独立指称
// （如「李明答应」「交给李明」算提到李明；「李明华答应」不算提到李明）。
const NAME_LEAD_WORDS = ['调查员', '玩家角色', '玩家', '非玩家角色', '以及', '然后', '如果', '因为', '只要', '除了', '关于', '让', '叫', '给', '向', '对', '跟', '和', '与', '由', '请', '找', '要', '派', '同', '帮', '替', '为', '是', '有', '等', '把', '将', '被', '及', '或', '朝', '冲', '说', '告诉', '通知', '邀请', '要求', '命令', '嘱咐', '叮嘱', '提醒', '催', '约', '问']
const NAME_FOLLOW_WORDS = ['答应', '承诺', '保证', '发誓', '同意', '愿意', '说好', '说定', '说', '会', '要', '将', '把', '给', '跟', '和', '与', '去', '来', '带', '同', '向', '对', '不', '没', '已', '也', '都', '就', '还', '在', '请', '必', '愿', '负', '帮', '处', '交', '拿', '付', '签', '的', '先', '再', '可', '能', '得', '应', '该', '是', '有', '做', '拒', '等', '答', '承', '允', '许', '若', '则', '只', '需', '想']

export function normalizeStatus(v) {
  const raw = String(v ?? '').trim().toLowerCase()
  if (!raw) return null
  for (const [canon, list] of Object.entries(STATUS_ALIAS)) if (list.includes(raw)) return canon
  return null
}

export function normalizeEvidenceKind(v) {
  const raw = String(v ?? '').trim().toLowerCase()
  if (raw === '') return null
  for (const [canon, list] of Object.entries(EVIDENCE_ALIAS)) if (list.includes(raw)) return canon
  return null
}

export function normalizeList(v) {
  if (v == null) return []
  if (Array.isArray(v)) return v.map((x) => String(x ?? '').trim()).filter(Boolean)
  return String(v).split(/[\n,，、;；]+/).map((x) => x.trim()).filter(Boolean)
}

export function normalizeParties(v) { return normalizeList(v) }

function short(s, n) {
  const t = String(s ?? '').replace(/\s+/g, ' ').trim()
  return t.length > n ? t.slice(0, Math.max(0, n - 1)) + '…' : t
}

export function normalizeParty(party) {
  return String(party ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
}

function normalizePlayerNames(playerNames) {
  if (playerNames == null || playerNames === '') return []
  const list = Array.isArray(playerNames) ? playerNames : [playerNames]
  return list.map((x) => String(x ?? '').replace(/\s+/g, ' ').trim().toLowerCase()).filter(Boolean)
}

function partyTokens(low) {
  return low.split(PARTY_SEP_RE).map((x) => x.trim()).filter(Boolean)
}

function isNpcParty(low, tokens) {
  if (/^npc(?:$|[^a-z0-9_])/.test(low)) return true
  if (low.includes('非玩家角色')) return true
  if (tokens.includes('npc') || tokens.includes('非玩家角色')) return true
  return /^非玩家(?:$|[\s:：\-—–/|（(])/.test(low)
}

/** 单个 party 项是否把玩家列为一方：整项归一化后按角色前缀 / 独立 token 判定，不做裸子串匹配。 */
export function partyInvolvesPlayer(party, playerNames = []) {
  const low = normalizeParty(party)
  if (!low) return false
  const tokens = partyTokens(low)
  if (isNpcParty(low, tokens)) return false
  if (PLAYER_TEXT_TOKENS.some((t) => low.includes(t))) return true
  if (PLAYER_EN_RE.test(low)) return true
  if (tokens.includes('你')) return true
  const names = normalizePlayerNames(playerNames)
  return names.some((n) => low === n || tokens.includes(n))
}

function isNpcPrefixed(text, idx) {
  const before = text.slice(0, idx)
  return /(?:^|[^a-z0-9_])(?:npc|非玩家角色|非玩家)\s*[:：\-—–]?\s*$/.test(before)
}

function cjkNameBoundaryOk(text, idx, name) {
  const prev = idx > 0 ? text[idx - 1] : ''
  const nextIdx = idx + name.length
  const next = nextIdx < text.length ? text[nextIdx] : ''
  const leftOk = !prev || !CJK_RE.test(prev) || NAME_LEAD_WORDS.some((w) => text.slice(0, idx).endsWith(w))
  const rightOk = !next || !CJK_RE.test(next) || NAME_FOLLOW_WORDS.some((w) => text.startsWith(w, nextIdx))
  return leftOk && rightOk
}

function asciiNameBoundaryOk(text, idx, name) {
  const prev = idx > 0 ? text[idx - 1] : ''
  const nextIdx = idx + name.length
  const next = nextIdx < text.length ? text[nextIdx] : ''
  return !/[a-z0-9_]/.test(prev) && !/[a-z0-9_]/.test(next)
}

function textMentionsName(rawText, rawName) {
  const text = String(rawText ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  const name = String(rawName ?? '').replace(/\s+/g, ' ').trim().toLowerCase()
  if (!text || !name) return false
  const cjk = CJK_RE.test(name)
  let from = 0
  while (from <= text.length - name.length) {
    const idx = text.indexOf(name, from)
    if (idx < 0) return false
    if (!isNpcPrefixed(text, idx) && (cjk ? cjkNameBoundaryOk(text, idx, name) : asciiNameBoundaryOk(text, idx, name))) return true
    from = idx + 1
  }
  return false
}

/** terms 自由文本是否提到玩家（调查员/玩家指代或已知玩家角色名）。 */
export function termsMentionPlayer(terms, playerNames = []) {
  const text = String(terms ?? '').replace(/\s+/g, ' ').trim()
  if (!text) return false
  const low = text.toLowerCase()
  // 「非玩家角色」是 NPC，不应命中「玩家」
  const withoutNpcLabel = low.replace(/非玩家(?:角色)?/g, ' ')
  if (PLAYER_TEXT_TOKENS.some((t) => withoutNpcLabel.includes(t))) return true
  if (PLAYER_EN_RE.test(text)) return true
  if (PLAYER_YOU_TOKEN_RE.test(text) || PLAYER_YOU_PHRASE_RE.test(text)) return true
  return normalizePlayerNames(playerNames).some((n) => textMentionsName(text, n))
}

export function playerInvolved(parties, playerNames = [], terms = '') {
  const names = normalizePlayerNames(playerNames)
  if (normalizeParties(parties).some((p) => partyInvolvesPlayer(p, names))) return true
  return termsMentionPlayer(terms, names)
}

/** 取得（并按默认值补齐）战役的连续性记录；不会递增 revision。 */
export function ensureContinuity(camp) {
  if (!camp || typeof camp !== 'object') throw new Error('战役记录无效')
  let co = camp.continuity
  if (!co || typeof co !== 'object') co = camp.continuity = {}
  if (!Number.isFinite(co.revision)) co.revision = 1
  if (typeof co.updatedAt !== 'string') co.updatedAt = ''
  if (!Array.isArray(co.present)) co.present = []
  if (!Array.isArray(co.issues)) co.issues = []
  if (!co.npcs || typeof co.npcs !== 'object' || Array.isArray(co.npcs)) co.npcs = {}
  if (!Array.isArray(co.agreements)) co.agreements = []
  const maxId = co.agreements.reduce((mx, a) => {
    const m = /^A(\d+)$/.exec(String(a?.id ?? ''))
    return m ? Math.max(mx, Number(m[1])) : mx
  }, 0)
  if (!Number.isFinite(co.nextAgreement) || co.nextAgreement < maxId + 1) co.nextAgreement = maxId + 1
  for (const a of co.agreements) {
    if (!a || typeof a !== 'object') continue
    a.parties = normalizeParties(a.parties)
    a.terms = String(a.terms ?? '').trim()
    a.status = normalizeStatus(a.status) ?? 'proposed'
    a.evidenceKind = normalizeEvidenceKind(a.evidenceKind) ?? 'none'
    a.evidence = String(a.evidence ?? '').trim()
    a.source = String(a.source ?? '').trim()
    if (!Array.isArray(a.history)) a.history = []
    a.playerInvolved = a.playerInvolved === true
  }
  for (const k of Object.keys(co.npcs)) {
    const n = co.npcs[k]
    if (!n || typeof n !== 'object') { delete co.npcs[k]; continue }
    n.name = String(n.name ?? k).trim() || k
    n.attitude = String(n.attitude ?? '未知').trim() || '未知'
    n.facts = normalizeList(n.facts)
    n.claims = normalizeList(n.claims)
    n.notes = String(n.notes ?? '').trim()
  }
  return co
}

function bump(co) {
  co.revision = (Number(co.revision) || 0) + 1
  co.updatedAt = new Date().toISOString()
  return co.revision
}

/* ---------------- 在场 / 未解决事项 ---------------- */
export function setPresent(camp, list) {
  const co = ensureContinuity(camp)
  const next = normalizeList(list)
  const changed = JSON.stringify(co.present) !== JSON.stringify(next)
  if (changed) { co.present = next; bump(co) }
  return { changed, present: co.present, revision: co.revision }
}

export function setIssues(camp, list) {
  const co = ensureContinuity(camp)
  const next = normalizeList(list)
  const changed = JSON.stringify(co.issues) !== JSON.stringify(next)
  if (changed) { co.issues = next; bump(co) }
  return { changed, issues: co.issues, revision: co.revision }
}

/* ---------------- NPC 状态 ---------------- */
export function setNpc(camp, args = {}) {
  const co = ensureContinuity(camp)
  const name = String(args.name ?? '').trim()
  if (!name) throw new Error('coc_npc 需要 name（NPC 名字）')
  const existed = Object.prototype.hasOwnProperty.call(co.npcs, name)
  if (args.remove === true || String(args.action ?? '').toLowerCase() === 'remove') {
    if (!existed) return { removed: false, changed: false, npc: null, revision: co.revision }
    delete co.npcs[name]
    bump(co)
    return { removed: true, changed: true, npc: null, revision: co.revision }
  }
  const prev = existed ? co.npcs[name] : { name, attitude: '未知', facts: [], claims: [], notes: '' }
  const next = { name, attitude: prev.attitude, facts: [...prev.facts], claims: [...prev.claims], notes: prev.notes }
  if (args.attitude != null) next.attitude = String(args.attitude).trim() || '未知'
  if (args.facts != null) next.facts = normalizeList(args.facts)
  if (args.claims != null) next.claims = normalizeList(args.claims)
  if (args.notes != null) next.notes = String(args.notes).trim()
  const changed = !existed || JSON.stringify(prev) !== JSON.stringify(next)
  co.npcs[name] = next
  if (changed) bump(co)
  return { npc: next, changed, removed: false, revision: co.revision }
}

/* ---------------- 约定 / 承诺 ---------------- */
function findAgreement(co, id) {
  const a = co.agreements.find((x) => x.id === String(id ?? '').trim())
  if (!a) throw new Error(`没有找到约定 ${id}（先用 coc_agreement action=list 查看编号）`)
  return a
}

function evidenceForAccepted(a, { evidenceKind, evidence, playerNames }) {
  // 既看 parties 也看 terms；提议阶段若已显式标记涉及玩家，也一并沿用（宁可多要玩家原话，不可漏掉）。
  const involved = a?.playerInvolved === true || playerInvolved(a?.parties, playerNames, a?.terms)
  if (involved) {
    const kind = normalizeEvidenceKind(evidenceKind)
    const quote = String(evidence ?? '').trim()
    if (kind !== 'player' || !quote) {
      throw new Error(`拒绝把「${a.id}」标为已接受：它涉及调查员/玩家。只有玩家明确答应才算数，必须提供 evidenceKind:"player" 且 evidence 为玩家答应的原话引用（不能拿“没有反对/默认/失联/KP 自述”当依据）。`)
    }
    if (/^(没(有)?人?(反对|意见|说什么|回应|拒绝)|默认|默许|失联|无人反对|无异议|点头默认|没表示)[。.!！…\s]*$/.test(quote)) {
      throw new Error(`拒绝把「${a.id}」标为已接受：evidence「${quote}」不是玩家明确答应的原话（“没反对/默认/失联”不算答应）。请引用玩家明确答应的原话。`)
    }
    return { kind: 'player', quote }
  }
  const kind = normalizeEvidenceKind(evidenceKind)
  const quote = String(evidence ?? '').trim()
  if (!kind || kind === 'none' || !quote) throw new Error(`把「${a.id}」标为已接受需要确认依据：请提供 evidenceKind（npc/roll/scene/player）与 evidence 原话或事实引用。`)
  return { kind, quote }
}

export function proposeAgreement(camp, args = {}, opts = {}) {
  const co = ensureContinuity(camp)
  const parties = normalizeParties(args.parties)
  const terms = String(args.terms ?? '').trim()
  if (!parties.length) throw new Error('coc_agreement propose 需要 parties（双方：谁与谁）')
  if (!terms) throw new Error('coc_agreement propose 需要 terms（约定的内容）')
  if (new Set(parties.map((x) => normalizeParty(x))).size !== parties.length) throw new Error('coc_agreement propose 的 parties 不能重复列出同一方（请写清双方：谁与谁）')
  const playerNames = normalizePlayerNames(opts.playerNames ?? args.playerNames)
  const involvesPlayer = opts.playerInvolved === true || args.playerInvolved === true || playerInvolved(parties, playerNames, terms)
  const id = `A${co.nextAgreement}`
  co.nextAgreement = Number(co.nextAgreement) + 1
  const now = new Date().toISOString()
  const a = {
    id, parties, terms, status: 'proposed',
    playerInvolved: involvesPlayer,
    evidenceKind: 'none', evidence: '',
    source: String(args.source ?? '').trim(),
    createdAt: now, updatedAt: now,
    history: [{ at: now, from: null, to: 'proposed', evidenceKind: 'none', evidence: '', note: String(args.note ?? '').trim() }],
  }
  co.agreements.push(a)
  bump(co)
  return { agreement: a, revision: co.revision, co }
}

export function setAgreementStatus(camp, id, toRaw, opts = {}) {
  const co = ensureContinuity(camp)
  const a = findAgreement(co, id)
  const to = normalizeStatus(toRaw)
  if (!to) throw new Error(`未知的协议状态「${toRaw}」。可用：${Object.keys(STATUS_LABEL).join(' / ')}`)
  if (to === a.status) return { agreement: a, changed: false, revision: co.revision, co }
  const allowed = STATUS_TRANSITIONS[a.status] ?? []
  if (!allowed.includes(to)) throw new Error(`不允许把「${a.id}」从「${STATUS_LABEL[a.status]}」改为「${STATUS_LABEL[to]}」；当前只允许：${allowed.map((s) => STATUS_LABEL[s]).join('、') || '无'}`)
  const playerNames = normalizePlayerNames(opts.playerNames)
  let evidenceKind = a.evidenceKind
  let evidence = a.evidence
  if (to === 'accepted') {
    const ev = evidenceForAccepted(a, { evidenceKind: opts.evidenceKind, evidence: opts.evidence, playerNames })
    evidenceKind = ev.kind
    evidence = ev.quote
  } else if (opts.evidence != null && String(opts.evidence).trim()) {
    const kind = normalizeEvidenceKind(opts.evidenceKind)
    if (!kind || kind === 'none') throw new Error('若提供 evidence，请同时给合法的 evidenceKind（player/npc/roll/scene）')
    evidenceKind = kind
    evidence = String(opts.evidence).trim()
  }
  const now = new Date().toISOString()
  const from = a.status
  a.status = to
  a.evidenceKind = evidenceKind
  a.evidence = evidence
  if (opts.source != null) a.source = String(opts.source).trim()
  a.updatedAt = now
  a.history.push({ at: now, from, to, evidenceKind, evidence, note: String(opts.note ?? '').trim() })
  bump(co)
  return { agreement: a, changed: true, revision: co.revision, co }
}

export function removeAgreement(camp, id) {
  const co = ensureContinuity(camp)
  const idx = co.agreements.findIndex((x) => x.id === String(id ?? '').trim())
  if (idx < 0) throw new Error(`没有找到约定 ${id}`)
  const [removed] = co.agreements.splice(idx, 1)
  bump(co)
  return { removed, revision: co.revision }
}

/* ---------------- 状态卡（确定性、预算内） ---------------- */
export function statusCard(camp, opts = {}) {
  const maxChars = Math.max(240, Number(opts.maxChars) || 1000)
  const co = ensureContinuity(camp)
  const title = short(camp?.title || camp?.campaign || '未命名战役', 40)
  const head = `【CoC 连续性状态卡 · rev ${co.revision}】自动注入，不是玩家发言；与记忆/摘要冲突时以本卡为准。`
  const loc = `战役：${title}｜幕：${short(camp?.act || '未设置', 40)}｜场景：${short(camp?.scene || '未设置', 60)}`
  const presentLine = `在场调查员/同行者：${co.present.length ? co.present.map((x) => short(x, 20)).join('、') : '（未记录）'}`
  const accepted = co.agreements.filter((a) => a.status === 'accepted')
  const proposed = co.agreements.filter((a) => a.status === 'proposed')
  const ruleLine = `已确认协议：${accepted.length ? accepted.map((a) => a.id).join('、') : '无'}｜未答复提议：${proposed.length ? proposed.map((a) => a.id).join('、') : '无'}｜NPC 未确认的说法不是事实；完整信息用 coc_brief。`
  const lines = [head, loc, presentLine, ruleLine]
  const tryPush = (line) => {
    if (!line) return false
    const next = lines.concat(line).join('\n')
    if (next.length > maxChars) return false
    lines.push(line)
    return true
  }
  let n = 0
  for (const a of accepted) {
    if (n >= 4) break
    if (tryPush(`· 已接受 ${a.id}（${a.parties.map((x) => short(x, 14)).join('、')}）：${short(a.terms, 50)}`)) n++
  }
  n = 0
  for (const a of proposed) {
    if (n >= 3) break
    if (tryPush(`· 未答复提议 ${a.id}（${a.parties.map((x) => short(x, 14)).join('、')}）：${short(a.terms, 50)}`)) n++
  }
  for (const x of Object.values(co.npcs).slice(0, 6)) {
    tryPush(`· NPC ${short(x.name, 18)}（${short(x.attitude, 12)}）${x.facts.length ? `：${short(x.facts.slice(0, 2).join('；'), 40)}` : ''}`)
  }
  if (co.issues.length) tryPush(`未解决：${short(co.issues.join('；'), 90)}`)
  return lines.join('\n')
}

export function agreementsText(camp, _playerNames = []) {
  const co = ensureContinuity(camp)
  if (!co.agreements.length) return '（暂无约定记录）'
  return co.agreements.map((a) => {
    const ev = a.evidence ? `｜依据：${EVIDENCE_LABEL[a.evidenceKind] ?? a.evidenceKind}「${a.evidence}」` : ''
    return `· ${a.id} [${STATUS_LABEL[a.status]}]（${a.parties.join('、')}）${a.terms}${a.source ? `｜来源：${a.source}` : ''}${ev}｜更新：${a.updatedAt ?? '—'}`
  }).join('\n')
}

/* ---------------- 简报（状态卡 + 完整结构化详情） ---------------- */
export function brief(camp, opts = {}) {
  const co = ensureContinuity(camp)
  const evLimit = Math.max(0, Math.min(50, Number(opts.events ?? 10) || 10))
  const card = statusCard(camp, { maxChars: opts.cardMaxChars ?? 1000 })
  const lines = [card, '', `【战役简报】${camp?.title || camp?.campaign || '未命名战役'}（campaign：${camp?.campaign ?? 'default'}）${camp?.time?.at ? `｜游戏时间：${camp.time.at}` : ''}`, `连续性 rev ${co.revision}${co.updatedAt ? `｜更新于 ${co.updatedAt}` : ''}`]
  lines.push('', `未解决事项（${co.issues.length}）：`)
  if (co.issues.length) for (const x of co.issues) lines.push(`· ${x}`)
  else lines.push('（无）')
  lines.push('', 'NPC：')
  const npcs = Object.values(co.npcs)
  if (!npcs.length) lines.push('（无）')
  for (const n of npcs) {
    lines.push(`· ${n.name}（态度：${n.attitude}）`)
    lines.push(`  已确认事实：${n.facts.length ? n.facts.join('；') : '（无）'}`)
    lines.push(`  NPC 的说法（未证实）：${n.claims.length ? n.claims.join('；') : '（无）'}`)
    if (n.notes) lines.push(`  备注：${n.notes}`)
  }
  lines.push('', `约定（${co.agreements.length}）：`)
  if (!co.agreements.length) lines.push('（无）')
  for (const a of co.agreements) {
    lines.push(`· ${a.id} [${STATUS_LABEL[a.status]}] 双方：${a.parties.join('、')}｜条款：${a.terms}`)
    const ev = a.evidence ? `依据：${EVIDENCE_LABEL[a.evidenceKind] ?? a.evidenceKind}「${a.evidence}」` : '依据：（无）'
    lines.push(`  ${ev}${a.source ? `｜来源：${a.source}` : ''}｜建立：${a.createdAt ?? '—'}｜更新：${a.updatedAt ?? '—'}`)
  }
  const clues = camp?.clues ?? []
  lines.push('', `已揭示线索（${clues.length}）：`)
  if (clues.length) for (const c of clues.slice(-12)) lines.push(`· ${c.id}：${c.text}`)
  else lines.push('（无）')
  const events = camp?.events ?? []
  const recent = evLimit > 0 ? events.slice(-evLimit) : []
  lines.push('', `最近事件（显示 ${recent.length} / 共 ${events.length} 条）：`)
  if (recent.length) for (const e of recent) lines.push(`· [${e.at}] (${e.type}) ${short(e.text, 200)}`)
  else lines.push('（无）')
  lines.push('', `标记：${Object.keys(camp?.flags ?? {}).length ? JSON.stringify(camp.flags) : '（无）'}`)
  lines.push('', '使用：状态变更用 coc_log / coc_npc / coc_agreement；压缩或场景转换前调用 coc_brief 核对。')
  return {
    text: lines.join('\n'),
    data: {
      campaign: camp?.campaign ?? 'default',
      revision: co.revision,
      card,
      present: co.present,
      issues: co.issues,
      npcs: co.npcs,
      agreements: co.agreements,
    },
  }
}
