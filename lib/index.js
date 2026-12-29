// index.js — CoC 7e 守秘人插件（宿主半）：跑团工具 + 侧边栏设置页 API
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import { attributeLabelList, attributeValue, normalizeAttributeName } from './attributes.js'
import { importPdfBuffer, importPdfFile } from './pdf.js'
import { startAiSplit, cancelAiSplit } from './reader.js'
import { startReview, clearReview, rebuildReviewReport, cancelReview } from './reviewer.js'
import * as L from './lore.js'
import * as TB from './tables.js'
import * as CB from './combat.js'
import * as M from './madness.js'
import * as MG from './magic.js'
import * as TM from './time.js'
import * as CT from './continuity.js'
import * as CG from './chargen.js'
import * as CH from './chase.js'
import { startPlaytest, resumePlaytest, playtestStatus, stopPlaytest, recoverInterruptedPlaytests } from './playtest.js'
import * as MP from './maps.js'
import { startMapScan, cancelMapScan } from './mapper.js'

export const name = 'coc7e'
export const inject = ['webServer']

const T = { output: { schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] }, render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }] } }
const TR = {
  output: {
    schema: {
      type: 'object',
      properties: { text: { type: 'string' }, data: { type: 'object', additionalProperties: true } },
      required: ['text'],
    },
    render: (_a, v) => [{ type: 'text', text: String(v?.text ?? '') }],
  },
}
const tool = (def) => def

/* ---------------- 工具实现 ---------------- */
function resolveTarget(skill, sheet) {
  const key = String(skill ?? '').trim()
  if (!key) return { value: null, label: '未指定', type: null, key: '' }
  const skills = sheet?.skills ?? {}
  if (typeof skills[key] === 'number') return { value: skills[key], label: key, type: 'skill', key }
  // 属性支持中英文别名（力量/STR、智力/INT、幸运/LUCK…），与 coc_chargen / 追逐共用 attributes.js
  const attrKey = normalizeAttributeName(key)
  if (attrKey) {
    const attrVal = attrKey === 'LUCK' ? attributeValue(sheet, 'LUCK') : attributeValue(sheet?.attributes ?? {}, attrKey)
    if (attrVal !== null) return { value: attrVal, label: key, type: 'attr', key: attrKey }
  }
  const found = Object.keys(skills).find((s) => s.includes(key))
  if (found && typeof skills[found] === 'number') return { value: skills[found], label: found, type: 'skill', key: found }
  return { value: null, label: key, type: null, key }
}

function currentSheet() {
  const r = C.loadSheet()
  return r?.sheet ?? null
}

/** 本会话已载入的调查员名字（当前激活卡 + 本会话暂存目录里的全部角色卡），供连续性判定「涉及玩家」用。 */
function sessionPlayerNames() {
  const names = new Set()
  const cur = currentSheet()
  if (cur?.name) names.add(String(cur.name))
  try {
    const dir = C.runDir('sheets')
    if (dir) {
      for (const fn of fs.readdirSync(dir)) {
        if (!fn.endsWith('.json')) continue
        const j = C.readJson(path.join(dir, fn), null)
        if (j?.name) names.add(String(j.name))
      }
    }
  } catch {}
  return [...names]
}

/* ---------------- 检定记录 / 技能成长标记（第五章：孤注、对抗、成长、幸运） ---------------- */
const recentCheckStores = new Map()
let checkSeq = 0

function checkStore() {
  const key = `${C.runBase() ?? 'host'}|${C.runSessionId() ?? ''}`
  let st = recentCheckStores.get(key)
  if (!st) {
    st = { checks: [] }
    recentCheckStores.set(key, st)
    if (recentCheckStores.size > 200) {
      for (const k of recentCheckStores.keys()) {
        if (k !== key) { recentCheckStores.delete(k); break }
      }
    }
  }
  return st
}

function rememberCheck(rec) {
  rec.id = ++checkSeq
  rec.at = new Date().toISOString()
  const st = checkStore()
  st.checks.push(rec)
  if (st.checks.length > 200) st.checks.shift()
  return rec
}

function findLastCheck(skill) {
  const list = checkStore().checks
  const key = String(skill ?? '').trim()
  for (let i = list.length - 1; i >= 0; i--) {
    const r = list[i]
    if (!key) return r
    if (r.skill === key || r.label === key || r.row?.skill === key) return r
  }
  if (key) {
    for (let i = list.length - 1; i >= 0; i--) {
      const r = list[i]
      if (String(r.skill ?? '').includes(key) || String(r.label ?? '').includes(key)) return r
    }
  }
  return null
}

function sheetSkillName(sheet, label) {
  const key = String(label ?? '').trim()
  if (!key || !sheet?.skills) return null
  if (typeof sheet.skills[key] === 'number') return key
  const found = Object.keys(sheet.skills).find((s) => s === key || s.includes(key))
  return found && typeof sheet.skills[found] === 'number' ? found : null
}

/** 给角色卡加技能成长标记并立即持久化；返回是否新增。 */
function addGrowthMark(sheet, skillName) {
  const name = sheetSkillName(sheet, skillName)
  if (!name) return { ok: false, name: null, added: false, blocked: 'no-skill' }
  if (C.NO_GROWTH_SKILLS.includes(name)) return { ok: false, name, added: false, blocked: 'no-growth-skill' }
  const marks = Array.isArray(sheet.growthMarks) ? [...sheet.growthMarks] : []
  if (marks.includes(name)) return { ok: true, name, added: false, blocked: 'already' }
  marks.push(name)
  sheet.growthMarks = marks
  try { C.persistSheet(sheet) } catch { /* ignore */ }
  return { ok: true, name, added: true, blocked: '' }
}

function removeGrowthMark(sheet, skillName) {
  const marks = Array.isArray(sheet.growthMarks) ? sheet.growthMarks : []
  const next = marks.filter((m) => m !== skillName)
  if (next.length === marks.length) return false
  sheet.growthMarks = next
  return true
}

function fmtCheck(r) {
  const bonus = Number(r.bonus) || 0
  const penalty = Number(r.penalty) || 0
  const extra = bonus || penalty
    ? `（${bonus ? `奖励骰×${bonus}` : ''}${bonus && penalty ? ' ' : ''}${penalty ? `惩罚骰×${penalty}` : ''}；十位 ${(r.tens ?? []).join('/')}）`
    : ''
  return `${r.skill} 检定（${C.DIFFICULTY[r.difficulty] ?? '普通'}）→ 1d100 = ${r.roll}${extra}；目标 ${r.target}，需 ≤ ${r.need} → ${r.result}${r.reason ? `（${r.reason}）` : ''}`
}

function toolDefs(host) {
  return [
    tool({
      name: 'coc_roll',
      description: '掷骰。expr 支持 NdM 与加法，例如 "1d100"、"2d6+1d4+3"、"3d6"。伤害、幸运、随机表数值都走这个工具，不要自己编数字。',
      parameters: { type: 'object', properties: { expr: { type: 'string', description: '骰子表达式，如 1d6、2d6+3、d100' }, label: { type: 'string', description: '这次掷骰的用途，例如「.38 左轮伤害」' } }, required: [] },
      ...T,
      async execute(args) {
        const r = C.rollExpr(args.expr ?? '1d100')
        return { text: `${args.label ? args.label + '：' : ''}${r.display} = ${r.total}` }
      },
    }),
    tool({
      name: 'coc_check',
      description: '进行一次 CoC 7 版技能/属性检定：掷 1d100（可带奖励骰/惩罚骰），按目标值判定大成功/极难/困难/普通/失败/大失败，并返回结构化的检定数据。成功使用技能会自动在角色卡上标记「技能成长」（净奖励骰 > 0，即奖励骰多于惩罚骰时成功不标记；仅惩罚骰或奖惩等量抵消时成功仍标记；属性/幸运/理智检定、克苏鲁神话与信用评级不标记）。任何需要判定成败的场合都必须调用本工具，禁止口算或编造骰值。',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: '检定的技能或属性名，如「侦查」「聆听」「心理学」「闪避」；属性可用中文或英文（力量/STR、体质/CON、体型/SIZ、敏捷/DEX、外貌/APP、智力/INT、意志/POW、教育/EDU、幸运/LUCK）；目标值自动从当前角色卡取' },
          target: { type: 'number', description: '也可直接给目标值（覆盖角色卡）' },
          difficulty: { type: 'string', description: '难度：regular 普通 / hard 困难 / extreme 极难，默认 regular' },
          bonus: { type: 'number', description: '奖励骰 0-3' },
          penalty: { type: 'number', description: '惩罚骰 0-3' },
          combat: { type: 'boolean', description: '是否战斗中的检定（战斗检定不可孤注一掷，但成功仍可获得技能成长标记）' },
          luckCheck: { type: 'boolean', description: '是否幸运检定（不可孤注、不获得技能成长标记）' },
          sanCheck: { type: 'boolean', description: '是否理智检定（不可孤注、不获得技能成长标记；通常用 coc_san）' },
          reason: { type: 'string', description: '为什么有利/不利，一句话' },
        },
        required: ['skill'],
      },
      ...TR,
      async execute(args) {
        const sheet = currentSheet()
        const res = resolveTarget(args.skill, sheet)
        const diff = ['regular', 'hard', 'extreme'].includes(args.difficulty) ? args.difficulty : 'regular'
        const target = args.target != null ? Number(args.target) : res.value
        const label = args.target != null ? args.skill : res.label
        if (target == null || !Number.isFinite(target)) {
          const names = Object.keys(sheet?.skills ?? {}).join('、') || '（当前没有载入角色卡）'
          throw new Error(`找不到技能或属性「${args.skill}」的目标值。可用属性：${attributeLabelList()}（中文/英文均可）；没有载入角色卡或未列出时可用 target 参数直接给数值。现有技能：${names}`)
        }
        const bonus = Math.max(0, Math.min(3, Number(args.bonus) || 0))
        const penalty = Math.max(0, Math.min(3, Number(args.penalty) || 0))
        const { roll, tens, values } = C.d100Detail({ bonus, penalty })
        const j = C.judge(roll, target, diff)
        const skillKey = res.type === 'skill' ? res.key : label
        const nameInSheet = sheetSkillName(sheet, skillKey)
        const isLuck = args.luckCheck === true || ['幸运', 'LUCK'].includes(String(args.skill ?? '').trim().toUpperCase())
        const isSan = args.sanCheck === true || ['理智', '理智值', 'SAN'].includes(String(args.skill ?? '').trim().toUpperCase())
        const isCombat = args.combat === true
        const netBonus = Math.max(0, bonus - penalty)
        const growth = { eligible: false, marked: null, added: false, blocked: '' }
        if (j.ok) {
          if (netBonus > 0) growth.blocked = 'used-bonus-die'
          else if (isLuck || isSan) growth.blocked = 'not-a-skill-check'
          else if (res.type === 'attr') growth.blocked = 'attribute'
          else {
            const g = addGrowthMark(sheet, nameInSheet)
            growth.eligible = g.ok
            growth.marked = g.name
            growth.added = g.added
            growth.blocked = g.blocked
          }
        }
        const canPush = !j.ok && j.result !== '大失败' && !isLuck && !isSan && !isCombat
        const rec = rememberCheck({
          tool: 'coc_check',
          kind: isLuck ? 'luck' : isSan ? 'san' : isCombat ? 'combat' : res.type === 'attr' ? 'attr' : 'skill',
          sheet: sheet?.name ?? null,
          skill: nameInSheet ?? label, label, target: j.target, difficulty: diff, need: j.need,
          roll: j.roll, result: j.result, ok: j.ok, rank: j.rank, bonus, penalty, tens, values,
          canPush, pushed: false, luckUsed: false,
          growthMarked: growth.marked, growthAdded: growth.added,
          reason: args.reason ?? '',
        })
        const lines = [fmtCheck({ ...j, skill: label, difficulty: diff, bonus, penalty, tens, reason: args.reason })]
        if (j.result === '大成功') lines.push('✦ 大成功：达成目标之外还有额外好运，由 KP 决定。')
        if (j.result === '大失败') lines.push('✦ 大失败：立即生效的严重后果（KP 裁定），不能通过孤注一掷或幸运挽回。')
        if (!j.ok && canPush) lines.push(`↻ 这次检定失败了：可以孤注一掷（coc_push skill="${label}"，先让玩家说明如何孤注），或按可选规则花费幸运（coc_spend_luck）。`)
        else if (!j.ok && j.result !== '大失败' && (isLuck || isSan)) lines.push('（幸运/理智检定不可孤注一掷。）')
        else if (!j.ok && j.result !== '大失败' && isCombat) lines.push('（战斗检定不可孤注一掷。）')
        if (growth.added) lines.push(`✎ 已标记技能成长：${growth.marked}`)
        else if (j.ok && netBonus > 0) lines.push('（使用了奖励骰：不获得技能成长标记）')
        return { text: lines.join('\n'), data: { ...rec } }
      },
    }),
    tool({
      name: 'coc_push',
      description: '孤注一掷（5.3）：对上一次失败的技能/属性检定再作一次、也是最后一次检定。不能用于幸运/理智/战斗检定、对抗检定或大失败；每个目标只有一次机会；失败时 KP 可施加严重后果。调用前先让玩家说明「如何孤注」（额外努力/时间/风险）。',
      parameters: {
        type: 'object',
        properties: {
          skill: { type: 'string', description: '要孤注的技能/属性名（省略则取最近一次检定）' },
          bonus: { type: 'number', description: '奖励骰 0-3（仅净奖励骰 > 0，即奖励骰多于惩罚骰时，孤注成功不获得技能成长标记；仅惩罚骰或奖惩等量抵消时成功仍标记）' },
          penalty: { type: 'number', description: '惩罚骰 0-3' },
          approach: { type: 'string', description: '玩家如何孤注（额外努力/时间/风险），记录用' },
          reason: { type: 'string', description: '为什么有利/不利，一句话' },
        },
        required: [],
      },
      ...TR,
      async execute(args) {
        const rec = findLastCheck(args.skill)
        if (!rec) throw new Error('没有可孤注的检定记录：先通过 coc_check 做一次失败的技能/属性检定。')
        if (rec.tool === 'coc_opposed') throw new Error('对抗检定不能孤注一掷（5.7）。')
        if (rec.tool === 'coc_combined') throw new Error('组合技能检定不支持孤注一掷；如需要，请让玩家分别进行技能检定。')
        if (rec.tool === 'coc_push' || rec.pushed) throw new Error('这次检定已经孤注一掷过了：每个目标只有一次孤注机会。')
        if (rec.result === '大成功') throw new Error('上次检定已经大成功，不需要孤注一掷。')
        if (rec.result === '大失败') throw new Error('大失败立即生效，不能通过孤注一掷挽回。')
        if (rec.ok) throw new Error('上次检定已经成功，不需要孤注一掷（只有失败的技能/属性检定才能孤注）。')
        if (rec.luckUsed) throw new Error('已经花费幸运改变了这次检定的结果，不能再孤注一掷。')
        if (!rec.canPush) {
          if (rec.kind === 'luck') throw new Error('幸运检定不能孤注一掷。')
          if (rec.kind === 'san') throw new Error('理智检定不能孤注一掷。')
          if (rec.kind === 'combat') throw new Error('战斗检定不能孤注一掷。')
          throw new Error('这次检定不能孤注一掷（只有技能与属性检定可以孤注）。')
        }
        const sheet = currentSheet()
        if (rec.sheet) {
          if (!sheet) throw new Error(`这次检定属于角色卡「${rec.sheet}」，但当前没有载入角色卡：请先用 coc_sheet use / coc_load_sheet 载入该角色卡，再孤注一掷。`)
          if (sheet.name !== rec.sheet) throw new Error(`这次检定属于角色卡「${rec.sheet}」，当前激活角色卡是「${sheet.name}」：请先切换回原角色卡再孤注一掷（不会把成长记到别的角色卡上）。`)
        }
        const bonus = Math.max(0, Math.min(3, Number(args.bonus) || 0))
        const penalty = Math.max(0, Math.min(3, Number(args.penalty) || 0))
        const { roll, tens, values } = C.d100Detail({ bonus, penalty })
        const j = C.judge(roll, rec.target, rec.difficulty)
        rec.pushed = true
        rec.canPush = false
        const netBonus = Math.max(0, bonus - penalty)
        let marked = null
        if (j.ok && netBonus === 0 && sheet) {
          const name = sheetSkillName(sheet, rec.skill)
          if (name && !C.NO_GROWTH_SKILLS.includes(name)) {
            const g = addGrowthMark(sheet, name)
            if (g.added) marked = g.name
          }
        }
        const rec2 = rememberCheck({
          tool: 'coc_push', kind: 'push', parent: rec.id, sheet: rec.sheet, skill: rec.skill, label: rec.label,
          target: rec.target, difficulty: rec.difficulty, need: j.need, roll: j.roll, result: j.result, ok: j.ok, rank: j.rank,
          bonus, penalty, tens, values, canPush: false, pushed: true, luckUsed: false,
          growthMarked: marked, growthAdded: !!marked,
          approach: args.approach ?? '', reason: args.reason ?? '',
        })
        const lines = [fmtCheck({ ...j, skill: rec.label, difficulty: rec.difficulty, bonus, penalty, tens, reason: args.reason })]
        lines.unshift(args.approach ? `孤注一掷（${args.approach}）：` : '孤注一掷：')
        if (j.ok) {
          lines.push('✦ 孤注成功：目标实现，如同原检定成功，不发生失败后果。')
          if (marked) lines.push(`✎ 已标记技能成长：${marked}`)
          if (netBonus > 0) lines.push('（使用了奖励骰：不获得技能成长标记）')
        } else {
          lines.push(`✦ 孤注失败（${j.result}）：KP 可以施加严重后果（伤害、理智损失、装备损失、被俘，或让目标实现但付出代价），并让局势朝恐怖方向发展。`)
          if (j.result === '大失败') lines.push('大失败立即生效。')
        }
        return { text: lines.join('\n'), data: { ...rec2 } }
      },
    }),
    tool({
      name: 'coc_opposed',
      description: '对抗检定（5.7）：双方各选一项技能或属性各掷 1d100 比较成功等级。大成功>极难>困难>常规>失败/大失败；平手时技能/属性值高者胜，仍平局则僵局/重骰。不可孤注；不使用难度等级，显著优劣改用奖励/惩罚骰。A 方（玩家）默认从当前角色卡取目标值，B 方（NPC）请给 targetB。',
      parameters: {
        type: 'object',
        properties: {
          skillA: { type: 'string', description: 'A 方（玩家）技能或属性名' },
          targetA: { type: 'number', description: 'A 方目标值（省略则从当前角色卡取）' },
          bonusA: { type: 'number', description: 'A 方奖励骰 0-3' },
          penaltyA: { type: 'number', description: 'A 方惩罚骰 0-3' },
          skillB: { type: 'string', description: 'B 方（对手）技能或属性名' },
          targetB: { type: 'number', description: 'B 方目标值（NPC 必填；省略会尝试从角色卡取）' },
          bonusB: { type: 'number', description: 'B 方奖励骰 0-3' },
          penaltyB: { type: 'number', description: 'B 方惩罚骰 0-3' },
          reason: { type: 'string', description: '情境说明' },
        },
        required: ['skillA', 'skillB'],
      },
      ...TR,
      async execute(args) {
        const sheet = currentSheet()
        const resA = resolveTarget(args.skillA, sheet)
        const targetA = args.targetA != null ? Number(args.targetA) : resA.value
        const labelA = args.targetA != null ? args.skillA : resA.label
        const resB = resolveTarget(args.skillB, sheet)
        const targetB = args.targetB != null ? Number(args.targetB) : resB.value
        const labelB = args.targetB != null ? args.skillB : resB.label
        if (targetA == null || !Number.isFinite(targetA)) throw new Error(`A 方「${args.skillA}」找不到目标值：请先载入角色卡，或提供 targetA。`)
        if (targetB == null || !Number.isFinite(targetB)) throw new Error(`B 方「${args.skillB}」找不到目标值：NPC 请提供 targetB 数值。`)
        const bonusA = Math.max(0, Math.min(3, Number(args.bonusA) || 0))
        const penaltyA = Math.max(0, Math.min(3, Number(args.penaltyA) || 0))
        const bonusB = Math.max(0, Math.min(3, Number(args.bonusB) || 0))
        const penaltyB = Math.max(0, Math.min(3, Number(args.penaltyB) || 0))
        const dA = C.d100Detail({ bonus: bonusA, penalty: penaltyA })
        const dB = C.d100Detail({ bonus: bonusB, penalty: penaltyB })
        const cmp = C.opposedRoll(dA.roll, targetA, dB.roll, targetB)
        const winnerLabel = cmp.winner === 'A' ? 'A 方胜出' : cmp.winner === 'B' ? 'B 方胜出' : '平局（僵局，或双方重骰）'
        let why = `成功等级：${cmp.a.result} vs ${cmp.b.result}`
        if (cmp.winner && cmp.tieBreak) {
          why += `；同级，技能/属性更高者胜（${cmp.winner === 'A' ? `${labelA} ${targetA} > ${labelB} ${targetB}` : `${labelB} ${targetB} > ${labelA} ${targetA}`}）`
        }
        let marked = null
        if (cmp.winner === 'A' && cmp.a.ok && Math.max(0, bonusA - penaltyA) === 0 && sheet) {
          const name = sheetSkillName(sheet, resA.type === 'skill' ? resA.key : labelA)
          if (name && !C.NO_GROWTH_SKILLS.includes(name)) {
            const g = addGrowthMark(sheet, name)
            if (g.added) marked = g.name
          }
        }
        const rec = rememberCheck({
          tool: 'coc_opposed', kind: 'opposed', sheet: sheet?.name ?? null,
          skill: sheetSkillName(sheet, labelA) ?? labelA, label: labelA,
          target: targetA, difficulty: 'regular', need: targetA, roll: dA.roll, result: cmp.a.result, ok: cmp.a.ok, rank: cmp.a.rank,
          bonus: bonusA, penalty: penaltyA, tens: dA.tens, values: dA.values,
          canPush: false, pushed: false, luckUsed: false,
          growthMarked: marked, growthAdded: !!marked,
          opponent: {
            label: labelB, target: targetB, roll: dB.roll, result: cmp.b.result, ok: cmp.b.ok, rank: cmp.b.rank,
            bonus: bonusB, penalty: penaltyB, tens: dB.tens, values: dB.values,
          },
          winner: cmp.winner,
        })
        const aExtra = bonusA || penaltyA ? `（奖励 ${bonusA}/惩罚 ${penaltyA}；十位 ${dA.tens.join('/')}）` : ''
        const bExtra = bonusB || penaltyB ? `（奖励 ${bonusB}/惩罚 ${penaltyB}；十位 ${dB.tens.join('/')}）` : ''
        const lines = [
          `对抗检定（不可孤注）：A「${labelA}」目标 ${targetA} → 1d100 = ${dA.roll}${aExtra} → ${cmp.a.result}`,
          `　　　　　　　B「${labelB}」目标 ${targetB} → 1d100 = ${dB.roll}${bExtra} → ${cmp.b.result}`,
          `→ ${winnerLabel}（${why}）`,
        ]
        if (marked) lines.push(`✎ 已标记技能成长：${marked}`)
        if (args.reason) lines.push(`情境：${args.reason}`)
        return { text: lines.join('\n'), data: { ...rec } }
      },
    }),
    tool({
      name: 'coc_combined',
      description: '组合技能检定（5.9）：只掷一次 1d100，把同一结果与多项技能/属性分别比较；mode=all 需全部成功，mode=any 只需任一成功。任何单项成功且净奖励骰为 0（无奖励骰、仅惩罚骰或奖惩等量抵消）的技能都会获得技能成长标记（净奖励骰 > 0 即奖励骰多于惩罚骰时不标记）。',
      parameters: {
        type: 'object',
        properties: {
          skills: {
            type: 'array',
            description: '要组合的技能/属性列表',
            items: {
              type: 'object',
              properties: {
                skill: { type: 'string', description: '技能或属性名' },
                target: { type: 'number', description: '可选：直接给目标值（默认从当前角色卡取）' },
              },
              required: ['skill'],
            },
          },
          mode: { type: 'string', description: 'all 全部成功（默认）/ any 任一成功' },
          difficulty: { type: 'string', description: '难度：regular 普通 / hard 困难 / extreme 极难，默认 regular' },
          bonus: { type: 'number', description: '奖励骰 0-3' },
          penalty: { type: 'number', description: '惩罚骰 0-3' },
          reason: { type: 'string', description: '情境说明' },
        },
        required: ['skills'],
      },
      ...TR,
      async execute(args) {
        const list = Array.isArray(args.skills) ? args.skills : []
        if (!list.length) throw new Error('skills 不能为空：给出至少一项技能或属性。')
        const sheet = currentSheet()
        const diff = ['regular', 'hard', 'extreme'].includes(args.difficulty) ? args.difficulty : 'regular'
        const mode = args.mode === 'any' ? 'any' : 'all'
        const bonus = Math.max(0, Math.min(3, Number(args.bonus) || 0))
        const penalty = Math.max(0, Math.min(3, Number(args.penalty) || 0))
        const d = C.d100Detail({ bonus, penalty })
        const netBonus = Math.max(0, bonus - penalty)
        const rows = []
        const marked = []
        for (const item of list) {
          const res = resolveTarget(item?.skill, sheet)
          const target = item?.target != null ? Number(item.target) : res.value
          const label = item?.target != null ? item?.skill : res.label
          if (target == null || !Number.isFinite(target)) throw new Error(`找不到技能或属性「${item?.skill}」的目标值（可用属性：${attributeLabelList()}；也可给 target 数值）。`)
          const j = C.judge(d.roll, target, diff)
          let mark = null
          if (j.ok && netBonus === 0 && sheet) {
            const name = sheetSkillName(sheet, res.type === 'skill' ? res.key : label)
            if (name && !C.NO_GROWTH_SKILLS.includes(name)) {
              const g = addGrowthMark(sheet, name)
              if (g.added) { mark = g.name; marked.push(g.name) }
            }
          }
          rows.push({ skill: label, target: j.target, need: j.need, roll: j.roll, result: j.result, ok: j.ok, rank: j.rank, marked: mark })
        }
        const overall = mode === 'all' ? rows.every((r) => r.ok) : rows.some((r) => r.ok)
        const rec = rememberCheck({
          tool: 'coc_combined', kind: 'combined', sheet: sheet?.name ?? null,
          skill: rows.map((r) => r.skill).join(' + '), label: rows.map((r) => r.skill).join(' + '),
          target: rows[0]?.target ?? 0, difficulty: diff, need: rows[0]?.need ?? 0, roll: d.roll,
          result: overall ? '成功' : '失败', ok: overall, rank: overall ? 1 : 0,
          bonus, penalty, tens: d.tens, values: d.values, canPush: false, pushed: false, luckUsed: false,
          growthMarked: marked, growthAdded: marked.length > 0, mode, rows,
        })
        const lines = [
          `组合技能检定（${mode === 'all' ? '全部成功' : '任一成功'}；${C.DIFFICULTY[diff]}）→ 1d100 = ${d.roll}${bonus || penalty ? `（奖励 ${bonus}/惩罚 ${penalty}；十位 ${d.tens.join('/')}）` : ''}`,
          ...rows.map((r) => `· ${r.skill}（目标 ${r.target}，需 ≤ ${r.need}）→ ${r.result}${r.marked ? ' ✎ 成长标记' : ''}`),
          `→ 总体：${overall ? '成功' : '失败'}`,
        ]
        if (args.reason) lines.push(`情境：${args.reason}`)
        return { text: lines.join('\n'), data: { ...rec } }
      },
    }),
    tool({
      name: 'coc_spend_luck',
      description: '可选规则（5.16）：对上一次技能/属性检定 1:1 花费幸运值改变掷骰结果（从当前角色卡扣幸运）。可把失败改成成功或提升成功等级；不可用于幸运/伤害/理智检定、孤注一掷之后、或大成功/大失败（01/大失败阈值总是生效，不能通过幸运改变）；最低改到 02（不能买出 01 大成功）。用了幸运则本次不得技能成长标记（自动撤销）。',
      parameters: {
        type: 'object',
        properties: {
          points: { type: 'number', description: '要花费的幸运点数（1 点 = 掷骰结果减 1）' },
          toRoll: { type: 'number', description: '想把 d100 结果改成多少（按 1:1 自动计算花费）' },
        },
        required: [],
      },
      ...TR,
      async execute(args) {
        const rec = findLastCheck()
        if (!rec) throw new Error('没有可花费幸运的检定记录：先通过 coc_check 进行一次技能/属性检定。')
        if (rec.tool === 'coc_push') throw new Error('孤注一掷的结果不能用幸运值改变（5.16）。')
        if (rec.tool !== 'coc_check') throw new Error('只有 coc_check 的技能/属性检定可以用这个工具花费幸运。')
        if (rec.luckUsed) throw new Error('这次检定已经用幸运改变过了：只能花费幸运改变一次检定结果。')
        if (rec.result === '大成功' || rec.result === '大失败') throw new Error(`结果为「${rec.result}」：大成功、大失败总是要应用，不能通过幸运值改变。`)
        if (rec.pushed) throw new Error('孤注一掷的结果不能用幸运值改变。')
        const sheet = currentSheet()
        if (!sheet) throw new Error('当前没有载入角色卡，无法扣除幸运值。')
        if (rec.sheet && rec.sheet !== sheet.name) throw new Error(`这次检定属于「${rec.sheet}」，当前角色卡是「${sheet.name}」；请切回原角色再花费幸运。`)
        const luckBefore = C.derivedNum(sheet.derived, 'luck')
        if (!Number.isFinite(luckBefore)) throw new Error('当前角色卡没有幸运值。')
        let cost, newRoll
        if (args.toRoll != null) {
          newRoll = Number(args.toRoll)
          if (!Number.isFinite(newRoll)) throw new Error('toRoll 必须是数字。')
          cost = rec.roll - newRoll
        } else if (args.points != null) {
          cost = Number(args.points)
          if (!Number.isFinite(cost)) throw new Error('points 必须是数字。')
          newRoll = rec.roll - cost
        } else {
          if (rec.ok) throw new Error(`这次检定已经成功（${rec.result}）；若要提升成功等级，请给 toRoll 或 points。`)
          cost = rec.roll - rec.need
          newRoll = rec.roll - cost
        }
        if (!(cost > 0)) throw new Error('花费的幸运必须大于 0，且只能让掷骰结果变小。')
        if (newRoll < 2) throw new Error('不能把结果改到 01：大成功（01）不能通过花费幸运制造出来（最低改到 02）。')
        if (cost > luckBefore) throw new Error(`幸运值不足：需要 ${cost} 点，当前只有 ${luckBefore} 点。`)
        const before = { roll: rec.roll, result: rec.result, ok: rec.ok }
        const j = C.judge(newRoll, rec.target, rec.difficulty)
        C.setDerived(sheet, 'luck', luckBefore - cost)
        let unmarked = false
        if (rec.growthAdded && rec.growthMarked) unmarked = removeGrowthMark(sheet, rec.growthMarked)
        C.persistSheet(sheet)
        rec.originalRoll = before.roll
        rec.roll = newRoll
        rec.result = j.result
        rec.ok = j.ok
        rec.rank = j.rank
        rec.luckUsed = true
        rec.luckSpent = cost
        rec.canPush = false
        rec.growthAdded = false
        rec.growthMarked = null
        const lines = [
          `花费 ${cost} 点幸运：d100 ${before.roll} → ${newRoll}；幸运 ${luckBefore} → ${luckBefore - cost}`,
          `${rec.label} 检定（${C.DIFFICULTY[rec.difficulty] ?? '普通'}，需 ≤ ${rec.need}）：${before.result} → ${j.result}`,
        ]
        if (unmarked) lines.push('（已用幸运改变结果：撤销本次检定的技能成长标记）')
        lines.push('（本次检定不能再孤注一掷。）')
        return { text: lines.join('\n'), data: { ...rec } }
      },
    }),
    tool({
      name: 'coc_improve',
      description: '幕间成长（5.11）：对角色卡上所有带成长标记的技能各骰 1D100，结果大于当前技能值或大于 95 则骰 1D10 提升该技能（可超过 100%）；技能提升到 90% 或更高时 SAN +2D6；随后清除全部成长标记。克苏鲁神话与信用评级不会获得标记。模组结束或章节间歇使用。',
      parameters: { type: 'object', properties: {}, required: [] },
      ...TR,
      async execute() {
        const sheet = currentSheet()
        if (!sheet) throw new Error('当前没有载入角色卡。先用 coc_sheet use 载入角色卡。')
        sheet.skills = sheet.skills ?? {}
        const marks = Array.isArray(sheet.growthMarks) ? [...sheet.growthMarks] : []
        if (!marks.length) return { text: '当前调查员没有技能成长标记，无需进行幕间成长。', data: { gains: [], sanGain: 0 } }
        const lines = ['幕间成长：']
        const gains = []
        let sanTotal = 0
        for (const mark of marks) {
          const cur = Number(sheet.skills?.[mark])
          if (!Number.isFinite(cur)) { lines.push(`· ${mark}：角色卡上没有该技能，跳过`); continue }
          if (C.NO_GROWTH_SKILLS.includes(mark)) { lines.push(`· ${mark}：不可获得技能成长，跳过`); continue }
          const roll = C.die(100)
          if (roll > cur || roll > 95) {
            const gain = C.die(10)
            const next = cur + gain
            sheet.skills[mark] = next
            gains.push({ skill: mark, from: cur, roll, gain, to: next })
            lines.push(`· ${mark} ${cur}%：1d100 = ${roll} → 提升 1d10 = ${gain} → ${next}%`)
            if (cur < 90 && next >= 90) {
              const d = C.rollExpr('2d6')
              sanTotal += d.total
              lines.push(`  ✦ 技能达到 90% 或更高：理智 +2d6 = ${d.display} = +${d.total}`)
            }
          } else {
            lines.push(`· ${mark} ${cur}%：1d100 = ${roll} ≤ ${cur} → 未提升`)
          }
        }
        if (sanTotal > 0) {
          const curSan = C.derivedNum(sheet.derived, 'san')
          const mythos = Number(sheet.skills?.['克苏鲁神话']) || 0
          const cap = 99 - mythos
          const nextSan = Math.min(cap, curSan + sanTotal)
          C.setDerived(sheet, 'san', nextSan)
          lines.push(`理智：${curSan} → ${nextSan}${nextSan < curSan + sanTotal ? `（上限 ${cap}）` : ''}`)
        }
        sheet.growthMarks = []
        const tick = M.interludeTick(sheet)
        if (tick.length) {
          lines.push('习惯恐惧（每次幕间成长：对每种神话存在的累计理智损失上限/累计损失 −1）：')
          lines.push(...tick.map((t) => `· ${t}`))
        }
        C.persistSheet(sheet)
        lines.push('已清除所有技能成长标记。')
        return { text: lines.join('\n'), data: { gains, sanGain: sanTotal, interlude: tick } }
      },
    }),
    tool({
      name: 'coc_san',
      description: '进行理智（SAN）检定并自动推进第八章的疯狂状态机，示例 loss="0/1d6"。目睹神话、尸体、怪物或超自然现象时必须调用。自动处理：大失败损失本次遭遇的最大值；单次损失 ≥5 时进行智力检定，成功进入临时性疯狂（1D10 小时）；一天内累计损失 ≥ 当前理智 1/5 时进入不定性疯狂；发作期间免疫、潜伏期再次损失立即再发作；疯狂发作按表Ⅶ/表Ⅷ掷症状（可用 boutKind 选择即时/总结）；传入 source（如「深潜者」）时按 8.5 习惯恐惧记录并封顶；传 mythos=true 表示由神话引发的疯狂（首次克苏鲁神话 +5、之后 +1，并降低最大理智值）。自动把状态写入当前角色卡（madness 字段）。若已用 coc_time 设置游戏时间，疯狂计时（临时性疯狂到期、每日累计）以游戏时间为准（可传 campaign）。',
      parameters: {
        type: 'object',
        properties: {
          current: { type: 'number', description: '当前理智值，可省略（省略时读当前角色卡）' },
          loss: { type: 'string', description: '理智损失，格式 "成功/失败"，例如 "0/1d6"、"1/1d10"' },
          bonus: { type: 'number', description: '奖励骰 0-3（有心理准备时，或自救时使用关键连接）' },
          penalty: { type: 'number', description: '惩罚骰 0-3（毫无防备时）' },
          label: { type: 'string', description: '触发源，例如「灯室里的东西」' },
          source: { type: 'string', description: '神话存在/来源的规范名（如「深潜者」「食尸鬼」），用于 8.5 习惯恐惧累计（同一来源累计损失达到其最大可能损失后不再损失）' },
          mythos: { type: 'boolean', description: '本次疯狂是否由克苏鲁神话存在/知识引发（触发疯狂时克苏鲁神话技能首次 +5、之后每次 +1，并降低最大理智值）' },
          boutKind: { type: 'string', enum: ['immediate', 'summary'], description: '疯狂发作类型：immediate 即时症状（表Ⅶ，逐轮）/ summary 总结症状（表Ⅷ，快进）；默认 immediate' },
          campaign: { type: 'string', description: '战役名（默认 default）；若已用 coc_time 设置游戏时间，按该战役的游戏时间计算疯狂计时' },
          force: { type: 'boolean', description: '发作期间通常免疫进一步的理智检定；KP 判定必须结算时可传 true 强行检定' },
        },
        required: [],
      },
      ...TR,
      async execute(args) {
        const sheet = currentSheet()
        if (sheet && args.current != null && Number.isFinite(Number(args.current))) M.setSan(sheet, Number(args.current))
        const campaign = String(args.campaign ?? C.currentCampaignName())
        const now = TM.gameNow(campaign) ?? undefined
        const r = M.runSanCheck({
          sheet, current: sheet ? undefined : args.current, loss: args.loss ?? '1/1d6',
          bonus: args.bonus, penalty: args.penalty, label: args.label, source: args.source,
          mythos: args.mythos === true, boutKind: args.boutKind, force: args.force === true, now,
        })
        if (sheet) C.persistSheet(sheet)
        return { text: r.text, data: r.data }
      },
    }),
    tool({
      name: 'coc_sheet',
      description: '读写当前调查员卡（游戏期间暂存在当前会话工作区的 .coc7e/sheets，一局结束用 coc_save_sheet 归档到 profile-data/coc7e/characters；没有会话工作区时仍在 profile-data/coc7e/sheets）。action：get 取当前卡；list 列出所有可用角色；use 载入指定角色为当前卡；patch 深度合并局部更新（适合改物品、武器、背景、备注、幸运、技能成长等工具不会自动写回的字段；战斗/追逐/理智/魔法等工具已自动写回 HP/MP/SAN 与成长标记，不要用 patch 重复改这些数值）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'get / list / use / patch' },
          name: { type: 'string', description: 'get、use 时指定角色名；patch 时可省略（改当前卡）' },
          patch: { type: 'object', additionalProperties: true, description: 'patch 要合并的字段，例如 {"derived":{"hp":{"current":8}},"items":["手电筒"]}' },
        },
        required: ['action'],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? 'get').toLowerCase()
        if (action === 'list') {
          const rows = C.listSheets().map((s) => `· ${s.name}（${s.occupation || '—'}）HP ${s.hp} SAN ${s.san} LUCK ${s.luck}〔${s.source}〕`).join('\n')
          return { text: `可用调查员：\n${rows || '（暂无）'}` }
        }
        if (action === 'use') {
          const r = C.loadSheet(args.name)
          if (!r) throw new Error(`找不到角色：${args.name}`)
          return { text: `已载入调查员：${r.sheet.name}（${r.sheet.occupation ?? '—'}）\n${JSON.stringify(C.sheetBrief(r.sheet), null, 2)}` }
        }
        if (action === 'patch') {
          const r = C.loadSheet(args.name)
          if (!r) throw new Error('当前没有载入角色卡，无法 patch。先用 coc_sheet use 或 coc_load_sheet 载入。')
          const merged = C.mergeSheet(r.sheet, args.patch ?? {})
          C.persistSheet(merged)
          return { text: `已更新 ${merged.name}\n${JSON.stringify(C.sheetBrief(merged), null, 2)}` }
        }
        const r = C.loadSheet(args.name)
        if (!r) return { text: '当前没有载入角色卡。用 coc_sheet list 看有哪些，或在侧边栏设置页导入角色卡。' }
        return { text: JSON.stringify(r.sheet, null, 2) }
      },
    }),
    tool({
      name: 'coc_save_sheet',
      description: '一局游戏结束后，把当前调查员卡的完整状态存入本地存档（profile-data/coc7e/characters），并把本局在工作区 .coc7e 暂存的战役记录归档到 profile-data/coc7e/campaigns；供以后新游戏用 coc_load_sheet 调取角色、coc_log 继续战役。可附 campaign 与 note。',
      parameters: {
        type: 'object',
        properties: {
          name: { type: 'string', description: '存档用角色名，默认用当前角色卡的名字' },
          campaign: { type: 'string', description: '本局战役/模组名，例如「雨夜灯塔」' },
          note: { type: 'string', description: '备注：结局、获得物品、永久损失等' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const r = C.loadSheet()
        if (!r) throw new Error('没有可保存的角色卡：先载入或导入一张调查员卡。')
        const oldName = r.sheet.name
        const renamed = !!args.name && String(args.name).trim() !== String(oldName ?? '').trim()
        const sheet = renamed ? { ...r.sheet, name: String(args.name).trim() } : r.sheet
        let renameNote = ''
        if (renamed) {
          // 存档改名 = 重命名当前调查员：同步暂存卡/激活指针，删除旧名的暂存与旧归档，避免新旧名字并存
          C.persistSheet(sheet)
          const stagedDir = path.resolve(C.runDir('sheets') ?? C.DIRS.sheets)
          if (r.file && fs.existsSync(r.file) && path.resolve(path.dirname(r.file)) === stagedDir && path.resolve(r.file) !== path.resolve(path.join(stagedDir, `${C.slug(sheet.name)}.json`))) {
            try { fs.rmSync(r.file, { force: true }) } catch {}
          }
          const oldArchive = path.join(C.DIRS.characters, `${C.slug(oldName)}.json`)
          if (oldName && fs.existsSync(oldArchive)) {
            try { fs.rmSync(oldArchive, { force: true }) } catch {}
          }
          renameNote = `\n已改名为「${sheet.name}」（旧名「${oldName}」的暂存卡与旧归档已替换）`
        }
        const f = C.saveSnapshot(sheet, { campaign: args.campaign ?? C.currentCampaignName(), note: args.note ?? '' })
        const archived = C.archiveCampaigns()
        const campLine = archived.length
          ? `\n已归档战役记录：${archived.length} 个\n${archived.map((x) => `· ${x}`).join('\n')}`
          : ''
        return { text: `已保存存档：${sheet.name}\n位置：${f}${renameNote}${campLine}\n${JSON.stringify(C.sheetBrief(sheet), null, 2)}` }
      },
    }),
    tool({
      name: 'coc_load_sheet',
      description: '开始新游戏时调取本地存档的调查员卡：不带 name 列出所有可用角色（本局暂存/本地存档/自带）；给出 name 则载入为当前角色卡（首次在会话中载入时复制到工作区 .coc7e/sheets 暂存）并返回完整数据。',
      parameters: { type: 'object', properties: { name: { type: 'string', description: '要载入的存档角色名' } }, required: [] },
      ...T,
      async execute(args) {
        if (!args.name) {
          const rows = C.listSheets().map((s) => `· ${s.name}（${s.occupation || '—'}）HP ${s.hp} SAN ${s.san} LUCK ${s.luck}〔${s.source}${s.campaign ? ' · ' + s.campaign : ''}〕${s.savedAt ? ' 存档于 ' + s.savedAt.slice(0, 10) : ''}`).join('\n')
          return { text: `本地调查员：\n${rows || '（暂无存档）'}` }
        }
        const r = C.loadSheet(args.name)
        if (!r) return { text: `没有找到「${args.name}」。先用 coc_load_sheet（不带参数）查看可用角色。` }
        return { text: `已载入「${r.sheet.name}」\n${JSON.stringify(r.sheet, null, 2)}` }
      },
    }),
    tool({
      name: 'coc_log',
      description: '战役存档与线索板（游戏期间暂存在工作区 .coc7e/campaigns；新一局会先读取 profile-data/coc7e/campaigns 的同名存档继续，一局结束用 coc_save_sheet 归档回该目录）。action：init 新建/更新战役头；get 查看当前状态；scene 推进幕与场景（场景检查点：可同时更新在场名单 present 与未解决事项 issues，返回最新连续性状态卡）；event 追加事件；flag 设置标记；clue 记录一条已揭示线索（同一 id 只记一次，防剧透重复）；clues 列出已揭示线索。推进剧情前先 get。事件/线索/场景的时间戳优先取 coc_time 设置的游戏时间（未设时钟时用真实时间）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'init / get / scene / event / flag / clue / clues' },
          campaign: { type: 'string', description: '战役名（缺省 default）' },
          title: { type: 'string', description: 'init：模组标题' },
          act: { type: 'string', description: 'scene：第几幕，例如「第一幕 抵达汐屿」' },
          scene: { type: 'string', description: 'scene：当前场景' },
          text: { type: 'string', description: 'event：发生了什么' },
          key: { type: 'string', description: 'flag：标记名' },
          value: { type: 'string', description: 'flag：标记值' },
          clueId: { type: 'string', description: 'clue：线索 id' },
          clueText: { type: 'string', description: 'clue：给玩家看的线索描述' },
          present: { type: 'array', description: 'scene：更新当前在场调查员/同行者名单（不传则保留原名单；传 [] 清空）' },
          issues: { type: 'array', description: 'scene：更新未解决事项列表（不传则保留原列表；传 [] 清空）' },
          note: { type: 'string', description: 'scene：本次场景推进的补充说明（写入事件日志）' },
        },
        required: ['action'],
      },
      ...T,
      async execute(args) {
        const camp = C.getCampaign(args.campaign ?? C.currentCampaignName())
        const action = String(args.action ?? 'get').toLowerCase()
        if (action === 'get') {
          CT.ensureContinuity(camp)
          try { C.bindSessionCampaign(camp.campaign) } catch {}
          return { text: JSON.stringify(camp, null, 2) }
        }
        if (action === 'init') {
          camp.title = args.title ?? camp.title ?? ''
          CT.ensureContinuity(camp)
          C.saveCampaign(camp)
          return { text: `战役已初始化：${camp.campaign}${camp.title ? ' · ' + camp.title : ''}` }
        }
        if (action === 'scene') {
          if (args.act != null) camp.act = args.act
          if (args.scene != null) camp.scene = args.scene
          CT.ensureContinuity(camp)
          if (args.present != null) CT.setPresent(camp, args.present)
          if (args.issues != null) CT.setIssues(camp, args.issues)
          camp.events.push({ at: TM.gameStamp(camp.campaign), type: 'scene', text: `${camp.act ?? ''}｜${camp.scene ?? ''}` })
          if (args.note != null && String(args.note).trim()) camp.events.push({ at: TM.gameStamp(camp.campaign), type: 'note', text: String(args.note).trim() })
          C.saveCampaign(camp)
          const card = CT.statusCard(camp)
          return { text: `已推进：${camp.act ?? ''}｜${camp.scene ?? ''}\n\n${card}`, data: { campaign: camp.campaign, act: camp.act ?? '', scene: camp.scene ?? '', revision: camp.continuity.revision, card } }
        }
        if (action === 'event') {
          camp.events.push({ at: TM.gameStamp(camp.campaign), type: 'event', text: args.text ?? '' })
          C.saveCampaign(camp)
          return { text: `已记录事件（共 ${camp.events.length} 条）` }
        }
        if (action === 'flag') {
          camp.flags[args.key ?? 'flag'] = args.value ?? 'true'
          C.saveCampaign(camp)
          return { text: `标记 ${args.key ?? 'flag'} = ${camp.flags[args.key ?? 'flag']}` }
        }
        if (action === 'clue') {
          const id = args.clueId ?? (args.clueText ?? '').slice(0, 20) ?? 'clue'
          if (camp.clues.some((c) => c.id === id)) return { text: `线索「${id}」已揭示过，未重复记录。` }
          camp.clues.push({ id, text: args.clueText ?? '', at: TM.gameStamp(camp.campaign) })
          C.saveCampaign(camp)
          return { text: `线索已记录：${id}（共 ${camp.clues.length} 条）` }
        }
        return { text: `已揭示线索：\n${camp.clues.map((c) => `· ${c.id}：${c.text}`).join('\n') || '（暂无）'}` }
      },
    }),
    tool({
      name: 'coc_table',
      description: '掷 CoC 7 版第八章完整疯狂表：immediate（或 bout）表Ⅶ 即时疯狂发作（1d10）、summary 表Ⅷ 总结疯狂发作（1d10）、phobia 表Ⅸ 恐惧症（1d100）、mania 表Ⅹ 躁狂症（1d100）。可传 roll 直接指定结果（KP 选结果）。',
      parameters: { type: 'object', properties: { table: { type: 'string', description: 'immediate（或 bout）/ summary / phobia / mania' }, roll: { type: 'number', description: '可选：直接指定掷骰结果（1-10 或 1-100）' } }, required: ['table'] },
      ...TR,
      async execute(args) {
        const t = String(args.table ?? 'immediate').toLowerCase()
        const kind = ['bout', 'immediate', 'summary', 'phobia', 'mania'].includes(t) ? t : 'immediate'
        const r = M.tableResult(kind, args.roll)
        return { text: r.text, data: r.data }
      },
    }),
    tool({
      name: 'coc_import_module',
      description: '导入模组正文（markdown/纯文本）到本地模组库，按标题生成 id、自动猜分幕。默认会开启一个独立的 AI 精读会话，让 AI 通读全文、按内容逻辑分卷并写详细整理（modules/<id>/index.md + parts/part-NN.md）；精读完成后自动进入独立的 AI 审查子阶段（逐卷对照原文核查修订并写审查报告）；AI 不可用时自动回退为固定规则切分。',
      parameters: {
        type: 'object',
        properties: {
          title: { type: 'string', description: '模组标题' },
          text: { type: 'string', description: '模组全文' },
          system: { type: 'string', description: '系统，默认 coc7e' },
          splitMode: { type: 'string', enum: ['ai', 'fixed', 'none'], description: '切分方式：ai=开启独立会话让 AI 精读分卷（默认）；fixed=按页数/字数固定切分；none=不切分' },
          split: { type: 'boolean', description: '兼容旧参数：false 等同于 splitMode=none，true 等同于 fixed' },
          pagesPerPart: { type: 'integer', description: 'fixed 时按页切分每卷页数，默认 25' },
          charsPerPart: { type: 'integer', description: 'fixed 时文本模组每卷字数，默认 12000' },
        },
        required: ['title', 'text'],
      },
      ...T,
      async execute(args) {
        const mode = splitModeOf(args)
        const r = C.importModule({ title: args.title, text: args.text, system: args.system, autoSplit: false })
        const sp = await applySplit(host, r.id, mode, { pagesPerPart: args.pagesPerPart, charsPerPart: args.charsPerPart })
        const splitMsg = sp.started
          ? `已开启独立会话让 AI 通读全文、按内容分卷并写索引（会话 ${sp.sessionId}）；精读完成后会自动进入 AI 审查子阶段（逐卷对照原文修订并生成 review/report.md）。通常需要几分钟，完成后用 coc_module action=outline / index / reviewReport 查看`
          : mode === 'none' ? '未切分'
          : `已按固定规则切分 ${sp.parts} 卷（索引 index.md）${sp.aiError ? `；AI 精读未启用：${sp.aiError}` : ''}`
        return { text: `已导入模组《${r.title}》（id: ${r.id}），识别出 ${r.acts.length} 个分幕，${splitMsg}。\n${r.acts.map((a) => '· ' + a.title).join('\n') || '（未识别到分幕标题）'}` }
      },
    }),
    tool({
      name: 'coc_import_pdf',
      description: '导入本地 PDF 模组：读取 PDF 文字层，按页转成 markdown 存入模组库并保留原 PDF，随后默认开启独立 AI 精读会话按内容分卷写索引，完成后自动进入独立 AI 审查子阶段（逐卷对照原文修订并写 review/report.md）。file 可填绝对路径，或 profile-data/coc7e 下的相对路径。扫描版/图片版 PDF 文字层为空，会给出提示。',
      parameters: {
        type: 'object',
        properties: {
          file: { type: 'string', description: 'PDF 文件路径（绝对路径或 profile-data/coc7e 下的相对路径）' },
          title: { type: 'string', description: '可选，覆盖模组标题（默认用 PDF 元数据标题或文件名）' },
          splitMode: { type: 'string', enum: ['ai', 'fixed', 'none'], description: '切分方式：ai=AI 精读（默认）；fixed=按页固定切分；none=不切分' },
          split: { type: 'boolean', description: '兼容旧参数：false=none，true=fixed' },
          pagesPerPart: { type: 'integer', description: 'fixed 时每卷页数，默认 25' },
        },
        required: ['file'],
      },
      ...T,
      async execute(args) {
        const mode = splitModeOf(args)
        const r = await importPdfFile(args.file, { title: args.title })
        const sp = await applySplit(host, r.id, mode, { pagesPerPart: args.pagesPerPart })
        const warn = r.scanned
          ? '\n注意：这份 PDF 的文字层很少，可能是扫描版/图片版，导出正文基本是空白，需要 OCR 或手工整理。'
          : ''
        const splitMsg = sp.started
          ? `；已开启独立会话让 AI 通读全文、按内容分卷并写索引（会话 ${sp.sessionId}），完成后会自动进入 AI 审查子阶段`
          : mode === 'none' ? ''
          : `；已按固定规则切分 ${sp.parts} 卷（索引 index.md）${sp.aiError ? `；AI 精读未启用：${sp.aiError}` : ''}`
        return { text: `已导入《${r.title}》（id: ${r.id}，${r.pages} 页，${r.chars} 字）${splitMsg}，识别出 ${r.acts.length} 个分幕：\n${r.acts.map((a) => '· ' + a.title).join('\n') || '（未识别到分幕标题）'}${warn}` }
      },
    }),
    tool({
      name: 'coc_module',
      description: '读本地模组库，长模组按需取用，别一次读完。action：outline 目录/分卷/AI 精读与审查状态/笔记；index 读 AI 精读或固定切分生成的目录索引；read 按字符读正文；pages 按页读（PDF）；search 关键词检索并返回页码；splitAi 开启独立 AI 精读会话让 AI 按内容重新分卷（异步，完成后自动进入 AI 审查）；review 对 AI 精读整理稿启动独立 AI 审查/修订会话（逐卷对照原文，异步）；reviewReport 读 AI 审查报告；split 按固定页数/字数重新切分；readPart 读某卷；write 写 KP 精读笔记（如 act-01.card）；notes 列笔记；readNote 读笔记；scanMaps 触发独立 AI 地图扫描（从 PDF 提取候选图片逐张识图，识别地图并提取地点—通路拓扑，可用 pageFrom/pageTo 限定页码）；maps 查看该模组已识别地图的列表。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['outline', 'index', 'read', 'pages', 'search', 'split', 'splitAi', 'review', 'reviewReport', 'readPart', 'write', 'notes', 'readNote', 'scanMaps', 'maps'], description: '见工具描述' },
          id: { type: 'string', description: '模组 id；outline 省略时列出全部模组' },
          variant: { type: 'string', description: 'module=正文（默认）/ kp=KP 文档 / player=可给玩家的资料' },
          from: { type: 'integer', description: 'read 的起始字符位置，默认 0' },
          max: { type: 'integer', description: 'read 一次返回的最大字符数，默认 8000，上限 20000' },
          pageFrom: { type: 'integer', description: 'pages 的起始页（从 1 开始）' },
          pageTo: { type: 'integer', description: 'pages 的结束页（含）' },
          query: { type: 'string', description: 'search 的关键词，多个词用空格分隔（同时命中优先）' },
          part: { type: 'string', description: 'readPart 的卷名，如 part-01' },
          name: { type: 'string', description: 'write/readNote 的笔记名，如 act-01.card' },
          text: { type: 'string', description: 'write 的笔记正文' },
          pagesPerPart: { type: 'integer', description: 'split 每卷页数，默认 25' },
          force: { type: 'boolean', description: 'split 时覆盖已有分卷' },
        },
        required: ['action'],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? '')
        if (action === 'index') {
          if (!args.id) throw new Error('index 需要模组 id')
          const m = C.getModule(args.id)
          if (!m) throw new Error(`模组不存在：${args.id}`)
          const p = path.join(C.DIRS.modules, C.slug(String(args.id)), 'index.md')
          if (!fs.existsSync(p)) throw new Error('这个模组还没有目录索引；可以 action=split 生成')
          return { text: C.readText(p) ?? '' }
        }
        if (action === 'reviewReport') {
          if (!args.id) throw new Error('reviewReport 需要模组 id')
          const mid = C.slug(String(args.id))
          const mm = C.getModule(mid)
          if (!mm) throw new Error(`模组不存在：${args.id}`)
          const rp = path.join(C.DIRS.modules, mid, 'review', 'report.md')
          if (!fs.existsSync(rp)) throw new Error('这个模组还没有 AI 审查报告；可用 action=review 启动审查（需要先 AI 精读分卷）')
          return { text: C.readText(rp) ?? '' }
        }
        if (action === 'maps') {
          if (!args.id) throw new Error('maps 需要模组 id')
          const data = MP.loadMaps(args.id)
          if (!data) throw new Error('这个模组还没有地图数据；可用 action=scanMaps 触发扫描')
          return { text: `《${data.moduleTitle ?? String(args.id)}》\n` + MP.formatMapList(data, data.moduleTitle ?? String(args.id)), data: { maps: data.maps ?? [], lastScan: data.lastScan ?? null } }
        }
        if (action === 'scanMaps') {
          if (!args.id) throw new Error('scanMaps 需要模组 id')
          const r = await startMapScan(host, args.id, { pageFrom: args.pageFrom, pageTo: args.pageTo })
          if (!r.started) return { text: `地图扫描未能启动：${r.error || '未知原因'}` }
          return { text: r.already ? `地图扫描已在进行中（会话 ${r.sessionId}）。` : `已开启独立 AI 会话扫描《${args.id}》的地图（会话 ${r.sessionId}）：从 PDF 提取候选图片逐张识图，将识别出的地图存为地点—通路拓扑。通常需要几分钟，完成后可用 coc_map 查看，action=outline 也能看到进度。` }
        }
        if (action === 'outline') {
          if (!args.id) {
            const list = C.listModules()
            return {
              text: list.length
                ? '本地模组：\n' + list.map((m) => {
                  const aiState = m.aiSplit?.status === 'running' ? ' · AI 精读中' : m.aiSplit?.status === 'error' ? ' · AI 精读失败' : ''
                  const rvState = m.review?.status === 'running' ? ' · AI 审查中' : m.review?.status === 'done' ? ` · AI 审查完成（${m.review.reviewed}/${m.review.total} 卷）` : m.review?.status === 'error' ? ' · AI 审查失败' : ''
                  const mapState = m.mapScan?.status === 'running' ? ' · 地图扫描中' : m.mapScan?.status === 'done' ? ` · 地图 ${m.mapScan.maps ?? 0} 张` : m.mapScan?.status === 'error' ? ' · 地图扫描失败' : ''
                  return `· ${m.id} — 《${m.title}》 ${m.acts.length} 幕 ${(m.bytes / 1024).toFixed(1)}KB${m.sourceKind === 'pdf' ? `（PDF ${m.pages} 页）` : ''}${m.parts ? ` · ${m.parts} 卷` : ''}${aiState}${rvState}${mapState}`
                }).join('\n')
                : '（本地还没有模组，可让玩家在侧边栏「克苏鲁跑团」里导入 PDF）',
            }
          }
          const m = C.getModule(args.id)
          if (!m) throw new Error(`模组不存在：${args.id}`)
          const body = String((args.variant === 'kp' ? m.kp : args.variant === 'player' ? m.player : m.text) ?? '')
          const parts = C.listParts(args.id)
          const notes = C.listNotes(args.id)
          const aiStatus = m.aiSplit?.status
          const rv = m.review ?? null
          const modeLabel = aiStatus === 'running'
            ? `AI 精读中（独立会话 ${m.aiSplit.sessionId}）`
            : aiStatus === 'error'
              ? `AI 精读失败：${m.aiSplit.error ?? '未知原因'}（可 action=splitAi 重试）`
              : m.parts?.mode === 'ai' ? 'AI 精读' : m.parts?.count ? '固定规则' : ''
          const reviewLine = rv
            ? rv.status === 'running'
              ? `AI 审查中（独立会话 ${rv.sessionId ?? '?'}，已审查 ${(rv.reviewedParts ?? []).filter((x) => x !== 'index').length}/${(m.aiSplit?.parts ?? []).length} 卷）`
              : rv.status === 'error'
                ? `AI 审查失败：${rv.error ?? '未知原因'}（可 action=review 重试；审查记录在 review/report.md）`
                : rv.status === 'done'
                  ? `AI 审查完成（${(rv.reviewedParts ?? []).filter((x) => x !== 'index').length}/${(m.aiSplit?.parts ?? []).length} 卷）${rv.summary ? `：${String(rv.summary).slice(0, 160)}` : ''}；用 action=reviewReport 读完整报告`
                  : ''
            : ''
          const ms = m.mapScan ?? null
          const mapLine = ms
            ? ms.status === 'running'
              ? `地图扫描中（独立会话 ${ms.sessionId ?? '?'}），稍后用 action=outline 或 coc_map list 查看`
              : ms.status === 'error'
                ? `地图扫描失败：${ms.error ?? '未知原因'}（可 action=scanMaps 重试）`
                : ms.status === 'done'
                  ? `地图扫描完成：识别出 ${ms.maps ?? 0} 张地图${ms.candidates ? `（候选图 ${ms.candidates} 张）` : ''}；用 coc_map action=list/get 查看`
                  : ''
            : (m.source?.kind === 'pdf' ? '尚未扫描地图（可 action=scanMaps 触发）' : '')
          return {
            text: [
              `《${m.title}》 id:${m.id}，共 ${body.length} 字${m.source?.pages ? `，${m.source.pages} 页` : ''}`,
              `分幕：${m.acts.map((a) => a.title).join(' / ') || '（未识别标题）'}`,
              parts.length ? `已分卷 ${parts.length} 卷：${parts.map((p) => p.id).join(', ')}${modeLabel ? `（${modeLabel}）` : ''}${C.listModules().find((x) => x.id === m.id)?.hasIndex ? '，先 action=index 读索引' : ''}` : (aiStatus === 'running' ? `AI 精读中（独立会话 ${m.aiSplit.sessionId}），稍后 action=outline 查看进度` : '未分卷（可 action=splitAi 让 AI 精读后按内容分卷）'),
              notes.length ? `已有笔记：${notes.map((n) => n.name).join(', ')}` : '还没有笔记',
              ...(reviewLine ? [reviewLine] : []),
              ...(mapLine ? [mapLine] : []),
              '',
              `检索：action=search, id=${m.id}, query="关键词"；读正文：action=read/pages/readPart（优先 action=index → readPart）。`,
            ].join('\n'),
          }
        }
        if (!args.id) throw new Error('缺少模组 id')
        if (action === 'search') {
          const r = C.moduleSearch(args.id, args.query, { maxHits: 8 })
          if (!r.hits.length) return { text: `《${args.id}》里没找到「${args.query}」。共 ${r.total} 块。` }
          return {
            text: r.hits.map((h) => `【${h.label}】命中 ${h.score}\n…${h.snippet}…`).join('\n\n') + `\n\n共 ${r.total} 块，最多返回 8 条；要细读用 read/pages。`,
          }
        }
        if (action === 'split') {
          const r = C.moduleSplit(args.id, { pagesPerPart: args.pagesPerPart, force: !!args.force })
          if (!r.existed) {
            try {
              const file = path.join(C.DIRS.modules, C.slug(String(args.id)), 'module.json')
              const meta = C.readJson(file)
              if (meta?.aiSplit) { delete meta.aiSplit; C.writeJson(file, meta) }
            } catch { /* ignore */ }
          }
          return { text: r.existed ? `已有分卷：${r.parts.join(', ')}（要重切用 force=true）` : `已切分 ${r.parts.length} 卷：${r.parts.join(', ')}；索引在 ${r.index}。用 action=readPart 读。` }
        }
        if (action === 'splitAi') {
          const sp = await applySplit(host, args.id, 'ai')
          return {
            text: sp.started
              ? `已开启独立会话让 AI 精读《${args.id}》并按内容分卷（会话 ${sp.sessionId}）。AI 会通读原文、写 parts/part-NN.md 与 index.md，通常需要几分钟；期间可 action=outline 查看状态，完成后 action=index 读索引。`
              : `AI 精读未能启动：${sp.aiError || '未知原因'}；已按固定规则切分 ${sp.parts} 卷。`,
          }
        }
        if (action === 'review') {
          const r = await startReview(host, args.id)
          return {
            text: r.started
              ? `已开启独立会话让 AI 审查《${args.id}》的精读整理稿（会话 ${r.sessionId}）。AI 会逐卷对照原文检查遗漏与错误、修订分卷并写审查报告，通常需要几分钟；期间可 action=outline 查看状态，完成后 action=reviewReport 读报告。`
              : `AI 审查未能启动：${r.error || '未知原因'}`,
          }
        }
        if (action === 'readPart') {
          const text = C.readPart(args.id, args.part)
          const from = Math.max(0, Number(args.from ?? 0) | 0)
          const max = Math.min(20000, Math.max(500, Number(args.max ?? 12000) | 0))
          const slice = text.slice(from, from + max)
          const next = from + slice.length
          return { text: slice + (next < text.length ? `\n\n---（本卷还有 ${text.length - next} 字；继续读用 from=${next}）---` : '\n\n---（本卷已读完）---') }
        }
        if (action === 'write') {
          const r = C.writeModuleNote(args.id, args.name, args.text)
          return { text: `笔记已写入 ${r.file}（${r.bytes} 字节）。` }
        }
        if (action === 'notes') {
          const notes = C.listNotes(args.id)
          return { text: notes.length ? notes.map((n) => `· ${n.name}（${n.bytes} 字节，${n.updated.slice(0, 16).replace('T', ' ')}）`).join('\n') : '（还没有笔记）' }
        }
        if (action === 'readNote') return { text: C.readNote(args.id, args.name) }
        const m = C.getModule(args.id)
        if (!m) throw new Error(`模组不存在：${args.id}`)
        const body = String((args.variant === 'kp' ? m.kp : args.variant === 'player' ? m.player : m.text) ?? '')
        if (action === 'pages') {
          const marks = [...body.matchAll(/^##\s*第\s*(\d+)\s*页\s*$/gm)]
          if (!marks.length) throw new Error('这个模组不是按页导入的，请用 action=read 读取')
          const pick = (n) => {
            const i = marks.findIndex((x) => Number(x[1]) === n)
            if (i < 0) return null
            const start = marks[i].index + marks[i][0].length
            const end = i + 1 < marks.length ? marks[i + 1].index : body.length
            return { text: body.slice(start, end).trim() }
          }
          const a = Math.max(1, Number(args.pageFrom ?? 1) | 0)
          const b = Math.min(marks.length, Number(args.pageTo ?? a) | 0)
          const parts = []
          for (let n = a; n <= b; n++) {
            const p = pick(n)
            if (p) parts.push(`【第 ${n} 页】\n${p.text}`)
          }
          return { text: parts.join('\n\n') || `第 ${a}–${b} 页没有内容` }
        }
        const from = Math.max(0, Number(args.from ?? 0) | 0)
        const max = Math.min(20000, Math.max(500, Number(args.max ?? 8000) | 0))
        const slice = body.slice(from, from + max)
        const next = from + slice.length
        const tail = next < body.length ? `\n\n---（后面还有 ${body.length - next} 字；继续读用 from=${next}）---` : '\n\n---（已读完）---'
        return { text: slice + tail }
      },
    }),
    tool({
      name: 'coc_lore',
      description: '检索 CoC 7e 规则书知识库（规则书第 11–14 章）：书/神话典籍（books）、法术（spells）、神话造物/外星科技（artifacts）、怪物与野兽（creatures）、神话诸神（gods）。用于 KP 查阅神话典籍内容、法术消耗与效果、神祇与怪物设定。action=search 按关键词搜索（空格分隔多个词，需全部命中），action=browse 按分类浏览，action=categories 查看分类与数量。命中后用 coc_lore_get 读取完整条目。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'search（默认，按关键词搜索）/ browse（浏览分类列表）/ categories（查看分类）', enum: ['search', 'browse', 'categories'] },
          category: { type: 'string', description: '分类：books 书 / spells 法术 / artifacts 神话造物 / creatures 怪物与野兽 / gods 诸神（也可用中文分类名）' },
          query: { type: 'string', description: '关键词（可多个，空格/逗号分隔）' },
          limit: { type: 'number', description: '返回条数 1–50，默认 10' },
          offset: { type: 'number', description: '分页偏移，默认 0' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? 'search')
        if (action === 'categories') {
          const rows = L.loreStats()
          const lines = ['## CoC 7e 知识库分类（规则书第 11–14 章）']
          for (const r of rows) lines.push(`- ${r.id}：${r.label} — ${r.count} 条`)
          lines.push('用法：coc_lore action=search category=分类 query=关键词；coc_lore action=browse category=分类；用 coc_lore_get 读取条目全文。')
          return { text: lines.join('\n') }
        }
        const category = String(args.category ?? '')
        if (action === 'browse') {
          const res = L.searchLore({ query: '', category, limit: args.limit ?? 10, offset: args.offset ?? 0 })
          return { text: L.formatLoreList(res, category ? '' : '全部知识库') }
        }
        const q = String(args.query ?? '').trim()
        if (!q && !category) return { text: '请提供 query 或 category；分类列表可用 action=categories 查看。' }
        const res = L.searchLore({ query: q, category, limit: args.limit ?? 10, offset: args.offset ?? 0 })
        return { text: L.formatLoreList(res) }
      },
    }),
    tool({
      name: 'coc_lore_get',
      description: '读取 CoC 7e 规则书知识库中一条条目的完整正文与数据（法术的消耗/施法用时/别名、典籍的理智损失/克苏鲁神话/学时、造物的使用者、怪物与诸神的数据与能力）。可用 id（来自 coc_lore 结果）或名称（支持别名、包含匹配）。',
      parameters: {
        type: 'object',
        properties: {
          id: { type: 'string', description: '条目编号，如 spell-005、best-001、book-012' },
          name: { type: 'string', description: '条目名称，如「克苏鲁」「死灵之书」「血肉熔解术」' },
          category: { type: 'string', description: '限定分类（可选）：books / spells / artifacts / creatures / gods' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const r = L.getLore({ id: args.id ?? '', name: args.name ?? '', category: args.category ?? '' })
        if (r.entry) return { text: L.formatLoreEntry(r.entry) }
        if (r.error) {
          const lines = [r.error]
          if (r.suggestions?.length) {
            lines.push('可能的条目：')
            for (const s of r.suggestions) lines.push(`- [${s.id}] ${s.name}（${s.label}）`)
          }
          return { text: lines.join('\n') }
        }
        const lines = [r.message ?? '匹配到多个条目']
        for (const c of r.candidates ?? []) lines.push(`- [${c.id}] ${c.name}（${c.label}）`)
        lines.push('请用 id 指定，或换取更精确的名称。')
        return { text: lines.join('\n') }
      },
    }),
    tool({
      name: 'coc_skill_list',
      description: '查询 CoC 7e 技能基础值表（第四章，87 项技能）：列出技能名称与基础值，标注专攻组（艺术与手艺/科学/格斗/射击）、非常规技能与现代技能（Ω）。action=list 列出全部（可用 group 过滤专攻组）；action=search 按关键词搜索；action=get 用 skill 查单个技能详情，专攻组会展开各专攻；若当前角色卡存在，闪避/语言（母语）会附带派生基础值。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list 全部 / search 搜索 / get 查单个技能', enum: ['list', 'search', 'get'] },
          query: { type: 'string', description: '关键词（技能名/专攻组）' },
          skill: { type: 'string', description: '技能名（action=get 时使用），如「侦查」「闪避」「格斗(斗殴)」「语言（母语）」' },
          group: { type: 'string', description: '按专攻组过滤：艺术与手艺 / 科学 / 格斗 / 射击' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? (args.skill ? 'get' : args.query ? 'search' : 'list'))
        if (action === 'get') {
          const r = TB.getSkill(String(args.skill ?? args.query ?? ''))
          if (r.entry) {
            const sheet = currentSheet()
            const lines = [TB.formatSkillDetail(r.entry, sheet)]
            const g = r.entry.group
            if (g && r.groups && r.groups[g]) {
              lines.push('', `专攻组「${g}」：`)
              for (const m of r.groups[g]) {
                const e = TB.searchSkills({ query: m, limit: 10 }).items.find((x) => x.name === m)
                if (e) lines.push(`- ${e.name}：${e.base}`)
              }
            }
            return { text: lines.join('\n') }
          }
          if (r.error) return { text: r.error }
          const lines = ['匹配到多个技能，请用 skill 指定：']
          for (const c of r.candidates) lines.push(`- ${c.name}（${c.base}）`)
          return { text: lines.join('\n') }
        }
        const res = TB.searchSkills({ query: action === 'search' ? String(args.query ?? '') : '', group: String(args.group ?? ''), limit: 300 })
        return { text: TB.formatSkillList(res) }
      },
    }),
    tool({
      name: 'coc_occupation',
      description: '查询 CoC 7e 职业表（第三章，28 个范例职业）：职业标签（原作向/现代/无标签）、本职技能列表、信用评级范围与本职技能点公式。action=list 列出全部（era=1920s 时排除【现代】职业）；action=search 按关键词搜索（职业名/技能）；action=get 用 name 查职业详情。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'list 全部 / search 搜索 / get 详情', enum: ['list', 'search', 'get'] },
          query: { type: 'string', description: '关键词（职业名/技能名）' },
          name: { type: 'string', description: '职业名（action=get 时使用），如「私家侦探」「教授」' },
          era: { type: 'string', description: '时代筛选：1920s 排除【现代】职业；modern 全部可用', enum: ['', '1920s', 'modern'] },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? (args.name ? 'get' : args.query ? 'search' : 'list'))
        if (action === 'get') {
          const r = TB.getOccupation(String(args.name ?? args.query ?? ''))
          if (r.entry) return { text: TB.formatOccupationDetail(r.entry) }
          if (r.error) return { text: r.error }
          const lines = ['匹配到多个职业，请用 name 指定：']
          for (const c of r.candidates) lines.push(`- ${c.name}${c.tag ? `【${c.tag}】` : ''}：信用评级 ${c.creditRating.text}`)
          return { text: lines.join('\n') }
        }
        const res = TB.searchOccupations({ query: action === 'search' ? String(args.query ?? '') : '', era: String(args.era ?? '') })
        return { text: TB.formatOccupationList(res) }
      },
    }),
    tool({
      name: 'coc_weapon',
      description: '查询 CoC 7e 表XVII 武器列表（104 件，PDF 372–376）：8 个分节（常规武器、手枪、步枪、霰弹枪、突击步枪、冲锋枪、机枪、爆炸物/重武器/其他），含技能、伤害、贯穿、基础射程、每轮、装弹量、价格（20s/现代）、故障值、时代。action=sections 列出分节与数量；action=list 列出（可按 section/era 过滤）；action=search 按关键词搜索；action=get 用 name 查单件武器详情（含原书备注）。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'sections 分节 / list 列出 / search 搜索 / get 详情', enum: ['sections', 'list', 'search', 'get'] },
          query: { type: 'string', description: '关键词（武器名/技能/伤害等，可多个）' },
          section: { type: 'string', description: '分节（key 或标题关键词）：melee 常规武器 / pistol 手枪 / rifle 步枪 / shotgun 霰弹枪 / assault 突击步枪 / smg 冲锋枪 / mg 机枪 / explosive 爆炸物' },
          era: { type: 'string', description: '时代筛选：any 全部 / 1920s / modern', enum: ['any', '1920s', 'modern'] },
          name: { type: 'string', description: '武器名（action=get 时使用），如「.45左轮」「汤普森冲锋枪」「塑胶炸弹」' },
          limit: { type: 'number', description: '返回条数 1–200，默认 40' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? (args.name ? 'get' : args.query ? 'search' : 'list'))
        if (action === 'sections') {
          const rows = TB.weaponSections()
          const lines = ['## 表XVII 武器列表 分节', ...rows.map((s) => `- ${s.key}：${s.title} — ${s.count} 件`)]
          lines.push('用法：coc_weapon action=list section=section_key；action=search query=关键词；action=get name=武器名。')
          return { text: lines.join('\n') }
        }
        if (action === 'get') {
          const r = TB.getWeapon({ name: String(args.name ?? args.query ?? ''), section: String(args.section ?? '') })
          if (r.entry) return { text: TB.formatWeaponDetail(r.entry) }
          if (r.error) return { text: r.error }
          const lines = ['匹配到多件武器，请用 name 指定或加 section：']
          for (const c of r.candidates) lines.push(`- [${c.sectionTitle}] ${c.name}｜${c.damage}`)
          return { text: lines.join('\n') }
        }
        const res = TB.searchWeapons({ query: action === 'search' ? String(args.query ?? '') : '', section: String(args.section ?? ''), era: String(args.era ?? 'any'), limit: args.limit ?? 40 })
        return { text: TB.formatWeaponList(res) }
      },
    }),
    tool({
      name: 'coc_equipment',
      description: '查询 CoC 7e 附录Ⅲ 装备与物价表（1920 年代与现代，563 条）：按时代、分类、子分类与关键词搜索物品与价格（如「无线电话筒」「男装」「住宿」「汽车」），也含 1920 年代黑市武器。action=categories 列出各时代分类与数量；action=list 按 era/category 列出；action=search 按关键词搜索（物品名/分类/描述/价格）；action=blackmarket 查看黑市武器。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'categories 分类 / list 列出 / search 搜索 / blackmarket 黑市武器', enum: ['categories', 'list', 'search', 'blackmarket'] },
          query: { type: 'string', description: '关键词（物品名/分类/价格等，可多个）' },
          era: { type: 'string', description: '时代：1920s 或 modern', enum: ['1920s', 'modern'] },
          category: { type: 'string', description: '分类名，如 男装、女装、住宿、通讯、机动车、火器、子弹和近战武器' },
          subcategory: { type: 'string', description: '子分类名，如 户外服饰、帐篷、旅馆（每晚)、电报、火车票' },
          limit: { type: 'number', description: '返回条数 1–200，默认 40' },
          offset: { type: 'number', description: '分页偏移，默认 0' },
        },
        required: [],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? (args.query ? 'search' : 'categories'))
        if (action === 'categories') {
          const rows = TB.equipmentStats()
          const lines = ['## 附录Ⅲ 装备与物价表 分类']
          for (const era of rows) {
            lines.push(`### ${era.label}`)
            for (const c of era.categories) lines.push(`- ${c.name}：${c.count} 条`)
          }
          lines.push('用法：coc_equipment action=list era=1920s category=男装；action=search query=关键词；action=blackmarket 查看 1920 年代黑市武器。')
          return { text: lines.join('\n') }
        }
        if (action === 'blackmarket') {
          const bm = TB.blackMarket()
          const lines = [`## ${bm.title ?? '1920 年代黑市武器'}`, bm.note ?? '']
          for (const e of bm.entries ?? []) lines.push(`- ${e.name}：${e.detail}`)
          return { text: lines.filter(Boolean).join('\n') }
        }
        const res = TB.searchEquipment({
          query: action === 'search' ? String(args.query ?? '') : '',
          era: String(args.era ?? ''),
          category: String(args.category ?? ''),
          subcategory: String(args.subcategory ?? ''),
          limit: args.limit ?? 40,
          offset: args.offset ?? 0,
        })
        return { text: TB.formatEquipmentList(res) }
      },
    }),
    tool({
      name: 'coc_combat',
      description: 'CoC 7e 第六章战斗管理：开始/结束战斗、添加/移除参战者、查看战斗状态、推进回合（轮末自动对濒死者做体质检定）、切换当前行动者、设置状态（倒地/昏迷/濒死/重伤/被压制/被缴械等）、直接结算伤害。PC 用角色卡名（自动读取 HP、敏捷、技能、武器与护甲），NPC 用对象提供 name/hp/dex 及可选 skills/weapons/build/db/armor。战斗状态暂存在工作区 .coc7e/combats/<campaign>.json（无会话工作区时在 profile-data/coc7e/combats/<campaign>.json），PC 的 HP 与状态会写回角色卡。用法：先用 action=start 并提供 combatants 列表，再用 coc_attack/coc_maneuver/coc_heal，最后 action=next 结束当前角色回合。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'add', 'remove', 'status', 'next', 'turn', 'condition', 'damage', 'end'], description: 'start 开始战斗 / add 添加参战者 / remove 移除 / status 查看 / next 下一回合 / turn 指定行动者 / condition 设置状态 / damage 直接结算伤害 / end 结束战斗' },
          campaign: { type: 'string', description: '战役名（默认 default），同一战役同时只有一场战斗' },
          force: { type: 'boolean', description: 'start 时若已有战斗，是否强制用新战斗覆盖' },
          initiative: { type: 'string', enum: ['dex', 'check'], description: '先攻方式：dex（默认，按 DEX 从高到低，备枪 +50）或 check（可选规则：各做 DEX 检定，按成功等级排序，备枪奖励骰）' },
          combatants: { type: 'array', items: { type: 'object', additionalProperties: true }, description: '参战者列表：角色卡名字符串，或 NPC 对象 {name,hp,maxHp/currentHp,dex,con,str,siz,edu,int,pow,skills,weapons,build,db,armor,conditions,readyFirearms}' },
          combatant: { type: 'object', additionalProperties: true, description: 'action=add 时加入的参战者（格式同 combatants 元素）' },
          name: { type: 'string', description: '参战者名称（remove/turn/condition/damage 用）' },
          set: { type: 'object', additionalProperties: true, description: 'condition 时设置状态对象：{ prone:true, unconscious:true, dying:true, stabilized:true, dead:true, majorWound:true, firstAidUsed:true, suppressed:true, disarmed:true, stunned:true, grappled:true }；值设 false 表示清除' },
          clear: { type: 'array', items: { type: 'string' }, description: 'condition 时要清除的状态名列表，如 ["unconscious","dying"]' },
          damage: { type: 'string', description: 'damage 时的伤害数值或骰子表达式，如 "12" 或 "2D6+2"' },
          ignoreArmor: { type: 'boolean', description: 'damage 时是否无视护甲' },
          armor: { type: 'number', description: 'damage 时临时使用的护甲值（覆盖角色卡/参战者的护甲）' },
          lethal: { type: 'boolean', description: 'damage 时对已倒地（HP 0）目标补刀/处决（默认对 HP 0 目标的额外伤害被忽略）' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const action = String(args.action ?? 'status')
        const campaign = String(args.campaign ?? C.currentCampaignName())
        if (action === 'start') {
          const b = CB.startBattle({ campaign, initiative: args.initiative, combatants: args.combatants, force: args.force === true })
          return { text: `【战斗开始】战役「${b.campaign}」\n${CB.battleStatusText(b)}`, data: { campaign: b.campaign, round: b.round, initiativeMode: b.initiativeMode, order: b.order } }
        }
        if (action === 'add') {
          const { battle, participant } = CB.addCombatant(campaign, args.combatant ?? args.name)
          return { text: `已加入参战者：${participant.name}（先攻：${participant.initiative?.text ?? '—'}）\n${CB.battleStatusText(battle)}`, data: { name: participant.name } }
        }
        if (action === 'remove') {
          const { battle, name } = CB.removeCombatant(campaign, args.name)
          return { text: `已移除参战者：${name}\n${CB.battleStatusText(battle)}`, data: { name } }
        }
        if (action === 'status') {
          const b = CB.loadBattle(campaign)
          if (!b) return { text: `战役「${campaign}」当前没有进行中的战斗。用 coc_combat action=start 建立战斗。` }
          return { text: CB.battleStatusText(b), data: { campaign: b.campaign, round: b.round, order: b.order } }
        }
        if (action === 'next') {
          const { battle, lines, endedRound } = CB.nextTurn(campaign)
          const adv = endedRound ? TM.autoAdvance(campaign, { seconds: 10 }, '战斗：结束一轮（1 轮≈10 秒）') : null
          const extra = adv ? [`⏱ 战斗轮结束，游戏时间自动推进 10 秒。`] : []
          return { text: [...lines, CB.battleStatusText(battle), ...extra].join('\n'), data: { round: battle.round, turn: battle.turn, order: battle.order, endedRound } }
        }
        if (action === 'turn') {
          const { battle, name } = CB.setTurn(campaign, args.name)
          return { text: `当前行动者设为：${name}\n${CB.battleStatusText(battle)}`, data: { turn: battle.turn, order: battle.order } }
        }
        if (action === 'condition') {
          const r = CB.changeConditions(campaign, args.name, { set: args.set, clear: args.clear })
          return { text: `已更新 ${r.name} 状态：${CB.conditionText(r.conditions)}\n${CB.battleStatusText(r.battle)}`, data: { name: r.name, conditions: r.conditions } }
        }
        if (action === 'damage') {
          const b = CB.requireBattle(campaign)
          const ref = CB.resolveParticipant(b, args.name)
          const inp = CB.resolveDamageInput(args.damage)
          const res = CB.applyDamageToParticipant(b, ref.key, { amount: inp.amount, ignoreArmor: args.ignoreArmor === true, armor: args.armor, lethal: args.lethal === true })
          const lines = [`【直接伤害】${ref.p.name}：${inp.detail}`]
          lines.push(...CB.damageResultLines(res, ref.p.name))
          return { text: lines.join('\n'), data: { name: ref.p.name, amount: inp.amount, result: { before: res.before, after: res.after, dealt: res.dealt, dead: !!res.dead, conditions: res.conditions } } }
        }
        if (action === 'end') {
          const r = CB.endBattle(campaign)
          return { text: r.message }
        }
        throw new Error(`未知 action「${action}」。可用 start/add/remove/status/next/turn/condition/damage/end。`)
      },
    }),
    tool({
      name: 'coc_attack',
      description: 'CoC 7e 第六章攻击：近战（对抗闪避/反击）与射击（按距离调整难度）。自动计算奖励/惩罚骰（瞄准、贴身、快速移动、掩体、装弹、混战、目标体格、目标倒地、被压制、突袭），判定大成功/大失败、枪械故障、极难伤害（非贯穿取满值/贯穿满值+额外骰）、霰弹枪多档伤害，并把伤害、重伤与濒死写回参战者/角色卡。参数 auto=true（或 volley/volleys）时按全自动/连射规则结算（多次齐射、惩罚骰与难度递增、每发独立伤害）。亦可传 weaponDamage/weaponSkill/weaponRange/penetrating 自定义武器数据。',
      parameters: {
        type: 'object',
        properties: {
          campaign: { type: 'string', description: '战役名（默认 default），需已有进行中的战斗' },
          attacker: { type: 'string', description: '攻击者名称（参战者名称或角色卡名，需在战斗中）' },
          target: { type: 'string', description: '目标名称' },
          weapon: { type: 'string', description: '武器名（如 格斗(斗殴) 对应徒手 / .45左轮 / 12号霰弹枪），省略则用徒手（或角色卡中带 徒手/拳/踢 的武器）' },
          skill: { type: 'string', description: '用于攻击检定的技能名（默认取武器技能，如 格斗(斗殴)、射击(手枪)）' },
          skillValue: { type: 'number', description: '覆盖技能值（由 KP 指定）' },
          mode: { type: 'string', enum: ['melee', 'ranged'], description: 'melee 近战 / ranged 射击；默认按武器技能判断' },
          defense: { type: 'string', enum: ['auto', 'dodge', 'fightback', 'none'], description: '近战目标的应对：auto（自动选较优的闪避/反击）/dodge/fightback/none' },
          targetWeapon: { type: 'string', description: '目标反击时所用武器（默认选其近战武器或徒手）' },
          defenseSkillValue: { type: 'number', description: '覆盖目标应对技能值' },
          bonus: { type: 'number', description: '额外奖励骰数（与其他修正累加后封顶 ±2）' },
          penalty: { type: 'number', description: '额外惩罚骰数' },
          difficulty: { type: 'string', enum: ['regular', 'hard', 'extreme'], description: '基础难度等级（远程还会叠加距离难度）' },
          extraLevels: { type: 'number', description: '额外难度等级（如掩体/环境由 KP 裁定加级）' },
          distance: { type: 'number', description: '到目标距离（码）；远程按基础射程自动定难度与霰弹枪伤害档' },
          aim: { type: 'boolean', description: '已瞄准一轮：+1 奖励骰' },
          pointBlank: { type: 'boolean', description: '贴身射击（≤DEX/5 尺）：+1 奖励骰' },
          fastMoving: { type: 'boolean', description: '目标快速移动：+1 惩罚骰' },
          cover: { type: 'boolean', description: '目标有掩体：+1 惩罚骰' },
          reload: { type: 'boolean', description: '装弹并射击：+1 惩罚骰' },
          intoMelee: { type: 'boolean', description: '向近战中的目标射击：+1 惩罚骰' },
          surprise: { type: 'boolean', description: '突袭未察觉的目标：+1 奖励骰；近战无法应对（除非大失败必中）' },
          attackRoll: { type: 'number', description: '覆盖攻击检定 d100（测试/KP 指定）' },
          defenseRoll: { type: 'number', description: '覆盖目标应对检定 d100' },
          ignoreArmor: { type: 'boolean', description: '伤害无视护甲' },
          lethal: { type: 'boolean', description: '对已倒地（HP 0）目标补刀/处决' },
          weaponDamage: { type: 'string', description: '临时覆盖武器伤害表达式（如 "1D10+2" 或 "1D6+半DB"）' },
          weaponRange: { type: 'string', description: '临时覆盖武器射程（如 "15码"）' },
          penetrating: { type: 'boolean', description: '临时把武器视为贯穿（如穿甲弹/贯穿近战武器）' },
          auto: { type: 'boolean', description: '全自动/连射模式（仅远程）' },
          volley: { type: 'number', description: '全自动每次齐射的子弹数（默认 max(3, 技能值/10)）' },
          volleys: { type: 'number', description: '全自动齐射次数（默认 1，对应武器每轮攻击次数）' },
        },
        required: ['attacker', 'target'],
      },
      ...TR,
      async execute(args) {
        const r = CB.attackCombat({ ...args, campaign: String(args.campaign ?? C.currentCampaignName()) })
        return { text: r.text, data: r.data }
      },
    }),
    tool({
      name: 'coc_maneuver',
      description: 'CoC 7e 第六章战技（6.3）：缴械/夺取物品、压制、脱离压制、推倒/撞落悬崖等。自动比较体格（小 3 级不可能、小 2 级 2 惩罚骰、小 1 级 1 惩罚骰），与目标闪避/反击/战技反击对抗（闪避平手守方胜；反击平手发动方胜），成功后按描述写入状态（被缴械/被压制/倒地/眩晕，或发动方脱离压制）。',
      parameters: {
        type: 'object',
        properties: {
          campaign: { type: 'string', description: '战役名（默认 default）' },
          attacker: { type: 'string', description: '发动战技者名称' },
          target: { type: 'string', description: '战技目标名称' },
          maneuver: { type: 'string', description: '战技目标描述，如 缴械、夺取物品、压制、脱离压制、推倒、撞落、击晕' },
          skill: { type: 'string', description: '发动技能（默认 格斗(斗殴)）' },
          skillValue: { type: 'number', description: '覆盖发动技能值' },
          defense: { type: 'string', enum: ['dodge', 'fightback', 'counter', 'none'], description: '目标应对：dodge（默认）/fightback（普通反击，造成伤害）/counter（战技反击）/none' },
          counterSkill: { type: 'string', description: '目标反击技能（fightback 默认 格斗(斗殴)；counter 默认同发动技能）' },
          defenseSkillValue: { type: 'number', description: '覆盖目标应对技能值' },
          targetWeapon: { type: 'string', description: '目标反击时使用的武器' },
          bonus: { type: 'number', description: '额外奖励骰数' },
          penalty: { type: 'number', description: '额外惩罚骰数' },
          surprise: { type: 'boolean', description: '突袭：+1 奖励骰，目标无法应对（除非大失败成功）' },
          attackRoll: { type: 'number', description: '覆盖发动检定 d100' },
          defenseRoll: { type: 'number', description: '覆盖目标应对检定 d100' },
        },
        required: ['attacker', 'target', 'maneuver'],
      },
      ...TR,
      async execute(args) {
        const r = CB.maneuverCombat({ ...args, campaign: String(args.campaign ?? C.currentCampaignName()) })
        return { text: r.text, data: r.data }
      },
    }),
    tool({
      name: 'coc_heal',
      description: 'CoC 7e 第六章伤害与治疗：action=firstAid 急救（每名伤者一次，濒死时成功→1 点临时 HP 稳定）；medicine 医学（濒死须先由急救稳定；成功移除濒死并 +1D3 HP，或非濒死 +1D3；非当天治疗为困难）；recovery 每周重伤恢复（体质检定：极难/大成功 2D3 并擦除重伤，成功 1D3，HP≥一半自动擦除重伤）；daily 无重伤者每日 +1 HP；dyingCheck 濒死体质检定（已稳定者每小时检定，失败失去临时 HP；未稳定者失败死亡；轮末自动检定由 coc_combat action=next 处理）。目标可为战斗中的参战者或角色卡。若已用 coc_time 设置游戏时间，medicine/recovery/daily/dyingCheck 会自动推进相应的游戏时间；firstAid 急救不自动扣时，但会按受伤时刻校验须在 1 小时内（force:true 可覆盖；无时钟或无 injuredAt 记录时允许并提示）。',
      parameters: {
        type: 'object',
        properties: {
          campaign: { type: 'string', description: '战役名（默认 default）；无战斗时按角色卡名直接处理' },
          name: { type: 'string', description: '伤者名称（参战者名称或角色卡名）' },
          action: { type: 'string', enum: ['firstAid', 'medicine', 'recovery', 'daily', 'dyingCheck'], description: 'firstAid 急救 / medicine 医学 / recovery 每周重伤恢复 / daily 每日恢复 / dyingCheck 濒死或每小时体质检定' },
          healer: { type: 'string', description: '治疗者名称（可选，默认用伤者自己的技能；急救/医学检定用治疗者的技能）' },
          skill: { type: 'string', description: '覆盖技能名（默认 急救/医学，recovery 与 dyingCheck 固定用 CON）' },
          skillValue: { type: 'number', description: '覆盖检定技能值' },
          bonus: { type: 'number', description: '奖励骰数' },
          penalty: { type: 'number', description: '惩罚骰数' },
          difficulty: { type: 'string', enum: ['regular', 'hard', 'extreme'], description: '覆盖难度（默认 regular，medicine 在 notSameDay 时 hard）' },
          notSameDay: { type: 'boolean', description: 'medicine：伤后非当天治疗，难度为困难' },
          force: { type: 'boolean', description: 'firstAid：KP 明确裁定跳过伤后 1 小时时限校验' },
          roll: { type: 'number', description: '覆盖检定 d100' },
        },
        required: ['name', 'action'],
      },
      ...TR,
      async execute(args) {
        const campaign = String(args.campaign ?? C.currentCampaignName())
        const r = CB.healCombat({ ...args, campaign })
        const action = String(args.action ?? '')
        const cond = r.data?.conditions ?? {}
        let delta = null, why = ''
        if (action === 'medicine') { delta = { hours: 1 }; why = '医学治疗（至少 1 小时）' }
        else if (action === 'recovery') { delta = { days: 7 }; why = '每周重伤恢复检定（1 周）' }
        else if (action === 'daily') { delta = { days: 1 }; why = '每日轻伤恢复（1 天）' }
        else if (action === 'dyingCheck') {
          if (cond.stabilized) { delta = { hours: 1 }; why = '濒死（已稳定）：每小时体质检定' }
          else { delta = { seconds: 10 }; why = '濒死（未稳定）：每轮结束体质检定（1 轮≈10 秒）' }
        }
        let note = ''
        if (delta) {
          const adv = TM.autoAdvance(campaign, delta, why)
          if (adv) note = '\n⏱ ' + adv.text.replace(/^⏱\s*/, '')
        }
        return { text: r.text + note, data: r.data }
      },
    }),
    tool({
      name: 'coc_madness',
      description: 'CoC 7e 第八章「理智」的完整疯狂管理（理智检定本身用 coc_san；掷表用 coc_table）。action：status 查看疯狂状态/恐惧症/躁狂症/每日累计/习惯恐惧；advance 推进时间（rounds 轮、hours 小时、minutes 分钟；即时发作按轮、总结发作按小时、临时性疯狂按 1D10 小时到期）；endBout 结束当前发作（进入潜伏期）；endTemporary 临时性疯狂恢复（1D10 小时到/夜晚安全休息）；realityCheck 现实认知检定（成功看穿幻觉并获得幻觉抗性直到下次失智；失败 −1 SAN，处于潜在疯狂则立刻发作）；treat 每月治疗不定性疯狂（私人护理 01–95 成功、收容所 01–threshold 默认 50、96–100 拒绝治疗 −1D6；成功后先恢复 1D3 SAN 再理智检定，成功则康复）；psychotherapy 心理治疗（成功 +1D3 SAN；大失败 −1D6；要治愈恐惧症/躁狂症则传 cureKind 与 cureIndex/cureName，双检定都成功才治愈并代替理智恢复）；selfHelp 自救（指定背景条目为心理支柱，SAN 检定，成功 +1D6；失败 −1 SAN，可传 removeAnchor=true 自动删除该背景；用关键连接 keyConnection=true 时获得奖励骰，成功并从不定性疯狂恢复，失败则失去关键连接；大成功可指定 newKeyConnection）；addSymptom/removeSymptom 增删恐惧症/躁狂症（会同步写入/移出角色背景）；setKey 设置关键连接；tick 手动结算习惯恐惧 −1；clear 清空疯狂状态。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'advance', 'endBout', 'endTemporary', 'realityCheck', 'treat', 'psychotherapy', 'selfHelp', 'addSymptom', 'removeSymptom', 'setKey', 'tick', 'clear'], description: '要执行的操作' },
          name: { type: 'string', description: '可选：角色名（缺省用当前角色卡）' },
          campaign: { type: 'string', description: '战役名（默认 default）；若已用 coc_time 设置游戏时间，倒计时/每日累计按游戏时间计算，advance 同时推进游戏时钟' },
          rounds: { type: 'number', description: 'advance：推进的轮数（即时发作每轮 10 分钟）' },
          hours: { type: 'number', description: 'advance：推进的小时数（总结发作按小时倒计时）' },
          minutes: { type: 'number', description: 'advance：额外推进的分钟数' },
          mode: { type: 'string', enum: ['private', 'asylum'], description: 'treat：private 私人护理 / asylum 收容所' },
          threshold: { type: 'number', description: 'treat：收容所每月成功阈值（5-95，默认 50；私人护理固定 01-95）' },
          target: { type: 'number', description: 'psychotherapy：医生/咨询师的心理治疗检定目标值（默认 50）' },
          cureKind: { type: 'string', enum: ['phobia', 'mania'], description: 'psychotherapy/addSymptom：症状类型' },
          cureIndex: { type: 'number', description: 'psychotherapy/removeSymptom：要治愈/删除的症状序号（1 起，见 status 列表）' },
          cureName: { type: 'string', description: 'psychotherapy/removeSymptom：要治愈的症状名称（可部分匹配）' },
          anchor: { type: 'string', description: 'selfHelp：作为心理支柱的背景条目（不能是恐惧症/躁狂症/创伤/神话条目）' },
          keyConnection: { type: 'boolean', description: 'selfHelp：是否使用关键连接（奖励骰，成功从不定性疯狂恢复，失败失去关键连接）' },
          removeAnchor: { type: 'boolean', description: 'selfHelp：检定失败时是否自动从背景中删除心理支柱条目（默认 false，只提示修改）' },
          newKeyConnection: { type: 'string', description: 'selfHelp：大成功（01）时可指定来取代旧的关键连接的新背景条目' },
          text: { type: 'string', description: 'setKey：关键连接（背景条目）文字' },
          symptomRoll: { type: 'number', description: 'addSymptom：直接指定表Ⅸ/Ⅹ 的 d100 结果' },
          symptomName: { type: 'string', description: 'addSymptom：直接指定症状名称（可部分匹配）' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const action = String(args.action ?? 'status').toLowerCase()
        const campaign = String(args.campaign ?? C.currentCampaignName())
        const now = TM.gameNow(campaign) ?? undefined
        const r = C.loadSheet(args.name)
        const sheet = r?.sheet ?? null
        const need = () => { if (!sheet) throw new Error('当前没有载入角色卡。先用 coc_sheet use 或 coc_load_sheet 载入角色卡（也可用 name 指定角色名）。'); return sheet }
        if (action === 'status') {
          return { text: M.statusText(sheet, now), data: { sheet: sheet?.name ?? '', madness: sheet?.madness ?? null } }
        }
        const sh = need()
        let out
        if (action === 'advance') out = M.advanceTime(sh, { rounds: args.rounds, hours: args.hours, minutes: args.minutes, now })
        else if (action === 'endbout') out = M.endBout(sh, now)
        else if (action === 'endtemporary') out = M.endTemporary(sh, now)
        else if (action === 'realitycheck') out = M.realityCheck(sh, { now })
        else if (action === 'treat') out = M.treat(sh, { mode: args.mode, threshold: args.threshold, now })
        else if (action === 'psychotherapy') {
          const cure = args.cureKind ? { kind: args.cureKind, index: args.cureIndex, name: args.cureName } : null
          out = M.psychotherapy(sh, { target: args.target, cure, now })
        } else if (action === 'selfhelp') {
          out = M.selfHelp(sh, { anchor: args.anchor, keyConnection: args.keyConnection === true, removeAnchor: args.removeAnchor === true, newKeyConnection: args.newKeyConnection, now })
        } else if (action === 'addsymptom') {
          const add = M.addSymptomFromTable(sh, { kind: args.cureKind, roll: args.symptomRoll, name: args.symptomName, now })
          out = {
            text: `已记录${add.kind === 'phobia' ? '恐惧症' : '躁狂症'}：${add.entry.name}${add.entry.latin ? `（${add.entry.latin}）` : ''}（表${add.kind === 'phobia' ? 'Ⅸ' : 'Ⅹ'} 1d100 = ${add.entry.roll}）—— ${add.entry.desc}\n已同步写入角色背景条目。`,
            data: { kind: add.kind, entry: add.entry, added: !!add.item },
          }
        } else if (action === 'removesymptom') {
          const kind = args.cureKind === 'mania' ? 'mania' : 'phobia'
          const st = M.ensureMadness(sh)
          const removed = M.removeSymptom(sh, st, kind, args.cureIndex ?? args.cureName)
          out = { text: removed ? `已移除${kind === 'phobia' ? '恐惧症' : '躁狂症'}「${removed.name}」并从背景中删除对应条目。` : '没有找到要移除的症状，请先用 status 查看列表。', data: { removed: removed?.name ?? null } }
        } else if (action === 'setkey') {
          M.setKeyConnection(sh, args.text)
          out = { text: `关键连接已设定：${args.text}`, data: { keyConnection: args.text } }
        } else if (action === 'tick') {
          const t = M.interludeTick(sh)
          out = { text: t.length ? `习惯恐惧累计 −1：\n${t.map((x) => `· ${x}`).join('\n')}` : '没有可结算的习惯恐惧记录。', data: { changes: t } }
        } else if (action === 'clear') {
          M.clearMadness(sh)
          out = { text: '已清空角色卡的疯狂状态（不影响 SAN 数值与恐惧症/躁狂症）。', data: {} }
        } else throw new Error(`未知操作：${action}`)
        C.persistSheet(sh)
        let clockNote = ''
        if (action === 'advance' && Number(out?.data?.elapsedMinutes) > 0) {
          const adv = TM.autoAdvance(campaign, { minutes: out.data.elapsedMinutes }, '疯狂状态推进（coc_madness advance）')
          if (adv) clockNote = '\n⏱ ' + adv.text.replace(/^⏱\s*/, '')
        }
        return { text: out.text + clockNote, data: out.data ?? {} }
      },
    }),
    tool({
      name: 'coc_magic',
      description: 'CoC 7e 第九章「魔法」：神话典籍泛读/精读/查阅、法术学习/重新学习/施放/孤注一掷反噬、成为相信者、魔法值自然回复、POW 成长检定、9.4 克苏鲁神话技能自发用法。action：status 查看魔法状态（相信者状态、MP、已学法术、已读书籍、POW 成长机会）；believe 成为/标记不信者（成为相信者立刻损失等同于当前克苏鲁神话的 SAN）；read 阅读典籍（book + mode：skim 泛读 / full 精读 / research 查阅；可传 languageSkill/bonus/penalty/auto/forceSan/query；泛读自动加 CMI/神秘学并损失 SAN；精读每次需 神话学时×2^已精读次数 周（最多精读 12 次），先 SAN 后按 克苏鲁神话<神话等级?CMF:CMI 加点并给语言成长标记；查阅按 1D4 小时 + 1d100≤神话等级 判定）；learn 学习法术（spell + source: book/teacher/entity，book 可选；困难 INT 检定，可 push 孤注一掷并传 pushSanLoss；KP 可传 fromBook 强制指定来源、force:true 放宽已泛读检查）；relearn 重新学习（2D6 周 + 困难 INT）；cast 施放（spell；首次施放困难 POW 检定，失败后下次必须 push:true 或 interrupted:true；成功或孤注一掷后掌握免检；可传 units 份数/参与者数、mpCost/sanCost/powCost 指定可变消耗、costVariant 选择「消耗（…）」变体（如 活的血肉）、intent 目标、powWon 记录 POW 对抗胜出、auto 由 KP 判成功、multiplier/sideEffectRoll 指定反噬结果）；recover 魔法值自然回复（hours，每小时 1+floor(POW/100)，上限 POW/5）；powGrowth POW 成长检定（1D100>POW 或≥96 → POW+1D10，不增 SAN；lucky:true 用幸运检定 01 奖励）；spontaneous 9.4 克苏鲁神话技能自发用法（必传 mpCost/sanCost；传 targetPOW 则改为与目标 POW 对抗，否则普通难度检定；push 失败额外 1D6 倍消耗 + 1D8 副作用）。消耗解析继承规则：请神术子→请神术、通神术子→通神术、召唤术子→召唤法术（外神仆役特例）、束缚术子→独立束缚术；MP 不足 1:1 从 HP 扣；SAN 消耗自动走疯狂状态机。若已用 coc_time 设置游戏时间：read full 自动推进 对应周数、read research 自动推进 1D4 小时、cast 按规则解析的施法用时自动推进（骰子/可变时间会提示 KP 用 coc_time advance 或传 timeMinutes 裁定）、recover 按 hours 推进；learn/relearn 的时间由 KP 用 coc_time advance 结算。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'believe', 'read', 'learn', 'relearn', 'cast', 'recover', 'powGrowth', 'spontaneous'], description: '要执行的操作' },
          name: { type: 'string', description: '可选：角色名（缺省用当前角色卡）' },
          campaign: { type: 'string', description: '战役名（默认 default）；若已用 coc_time 设置游戏时间，精读/查阅/施法/魔法回复会自动推进游戏时钟' },
          spell: { type: 'string', description: '法术名称或编号（如 spell-023）' },
          book: { type: 'string', description: '典籍名称或编号（如 book-003；同名多版本时建议用编号）' },
          fromBook: { type: 'string', description: 'learn：KP 强制指定来源典籍（名称或编号；跳过「建议法术」列表校验，默认仍需已泛读）' },
          force: { type: 'boolean', description: 'learn：放宽典籍来源检查（可跳过已泛读；需配合 fromBook 或 book）' },
          mode: { type: 'string', enum: ['skim', 'full', 'research'], description: 'read：skim 泛读 / full 精读 / research 查阅（默认 skim）' },
          query: { type: 'string', description: 'read + research：要查阅的具体知识' },
          languageSkill: { type: 'string', description: 'read：指定用于泛读检定的语言技能（默认按典籍语种自动在角色卡中查找）' },
          source: { type: 'string', enum: ['book', 'teacher', 'entity'], description: 'learn：学习来源（默认 book）' },
          bonus: { type: 'number', description: '奖励骰数量' },
          penalty: { type: 'number', description: '惩罚骰数量' },
          auto: { type: 'boolean', description: '跳过检定，由 KP 判定成功（阅读/学习/施法/重新学习）' },
          push: { type: 'boolean', description: '孤注一掷（施法首次失败后再次尝试 / 学习失败后 / 自发用法）' },
          interrupted: { type: 'boolean', description: 'cast：上次施法失败后本次施法被外部事件打断（需继续按首次规则处理而非强制孤注一掷）' },
          intent: { type: 'string', description: 'cast/spontaneous：施法目标或意图（供 KP 裁定）' },
          units: { type: 'number', description: 'cast：消耗按「每 N 名/剂/份」计算时的份数或参与者数' },
          mpCost: { type: 'number', description: '可变魔法值消耗的具体数值（KP 决定）' },
          sanCost: { type: 'number', description: '可变理智值消耗的具体数值（KP 决定）' },
          powCost: { type: 'number', description: '可变 POW 消耗的具体数值（KP 决定）' },
          costVariant: { type: 'string', description: 'cast：选择「消耗（…）」变体（如 活的血肉 / 死肉 / 消耗（活的血肉））' },
          costCondition: { type: 'string', description: 'cast：costVariant 的别名' },
          powWon: { type: 'boolean', description: 'cast：KP 判定施法者在 POW 对抗中胜出（获得一次 POW 成长检定机会）' },
          hours: { type: 'number', description: 'recover：自然回复的小时数' },
          lucky: { type: 'boolean', description: 'powGrowth：由幸运检定 01 奖励的一次成长检定' },
          targetPOW: { type: 'number', description: 'spontaneous：目标 POW（提供则用克苏鲁神话与目标 POW 对抗，否则普通难度检定）' },
          forceSan: { type: 'boolean', description: 'read/believe/spontaneous：即使正处于临时性疯狂发作也强制进行 SAN 损失结算（默认发作中免疫）' },
          believer: { type: 'boolean', description: 'believe：true 成为相信者（默认）/ false 标记为不信者' },
          multiplier: { type: 'number', description: 'push 失败：直接指定 1D6 倍率（测试或 KP 明确结果时用）' },
          sideEffectRoll: { type: 'number', description: 'push 失败：直接指定 1D8 副作用结果' },
          pushSanLoss: { type: 'number', description: 'learn + push 失败：KP 裁定的额外理智损失数值' },
          timeMinutes: { type: 'number', description: 'cast：KP 裁定的施法用时（分钟）；用于施法用时为骰子/可变、或需手动指定时长的法术（与施法用时明确可换算时自动推进）' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const action = String(args.action ?? 'status').toLowerCase()
        const campaign = String(args.campaign ?? C.currentCampaignName())
        const now = TM.gameNow(campaign) ?? undefined
        const r = C.loadSheet(args.name)
        const sheet = r?.sheet ?? null
        if (action === 'status') {
          return { text: MG.statusText(sheet), data: { sheet: sheet?.name ?? '', magic: sheet?.magic ?? null } }
        }
        const need = () => { if (!sheet) throw new Error('当前没有载入角色卡。用 coc_sheet use 或 coc_load_sheet 载入角色卡（也可用 name 指定角色名）。'); return sheet }
        const sh = need()
        const ctl = MG.createMagicController()
        let out
        if (action === 'believe') out = ctl.setBeliever(sh, args.believer !== false, { forceSan: args.forceSan === true, now })
        else if (action === 'read') out = ctl.readBook(sh, { book: args.book, mode: args.mode, query: args.query, languageSkill: args.languageSkill, bonus: args.bonus, penalty: args.penalty, auto: args.auto === true, forceSan: args.forceSan === true, now })
        else if (action === 'learn') out = ctl.learnSpell(sh, { spell: args.spell, source: args.source, book: args.book, fromBook: args.fromBook, force: args.force === true, bonus: args.bonus, penalty: args.penalty, auto: args.auto === true, push: args.push === true, pushSanLoss: args.pushSanLoss, now })
        else if (action === 'relearn') out = ctl.relearnSpell(sh, { spell: args.spell, bonus: args.bonus, penalty: args.penalty, auto: args.auto === true, now })
        else if (action === 'cast') out = ctl.castSpell(sh, { spell: args.spell, bonus: args.bonus, penalty: args.penalty, auto: args.auto === true, push: args.push === true, interrupted: args.interrupted === true, intent: args.intent, units: args.units, mpCost: args.mpCost, sanCost: args.sanCost, powCost: args.powCost, costVariant: args.costVariant, costCondition: args.costCondition, powWon: args.powWon === true, multiplier: args.multiplier, sideEffectRoll: args.sideEffectRoll, now })
        else if (action === 'recover') out = ctl.recoverMp(sh, { hours: args.hours })
        else if (action === 'powgrowth') out = ctl.powGrowth(sh, { lucky: args.lucky === true })
        else if (action === 'spontaneous') out = ctl.spontaneousUse(sh, { intent: args.intent, mpCost: args.mpCost, sanCost: args.sanCost, targetPOW: args.targetPOW, bonus: args.bonus, penalty: args.penalty, push: args.push === true, multiplier: args.multiplier, sideEffectRoll: args.sideEffectRoll, now })
        else throw new Error('未知操作：' + action)
        C.persistSheet(sh)
        let clockNote = ''
        const adv = (delta, reason) => { const a = TM.autoAdvance(campaign, delta, reason); if (a) clockNote += '\n⏱ ' + a.text.replace(/^⏱\s*/, '') }
        if (action === 'read') {
          if (out?.data?.mode === 'full' && Number(out.data.weeks) > 0) adv({ days: Number(out.data.weeks) * 7 }, '精读典籍（' + out.data.weeks + ' 周）')
          else if (Number(out?.data?.research?.hours) > 0) adv({ hours: Number(out.data.research.hours) }, '查阅典籍（' + out.data.research.hours + ' 小时）')
        } else if (action === 'cast' && out?.data?.spell) {
          try {
            const entry = MG.resolveSpell(args.spell)
            const ct = MG.spellCastTime(entry, { units: args.units, mp: out.data.cost?.mp, pow: out.data.cost?.pow, timeMinutes: args.timeMinutes })
            if (ct.seconds != null && ct.seconds > 0) adv({ seconds: ct.seconds }, '施放「' + entry.name + '」· 施法用时 ' + ct.text)
            else if (ct.seconds == null && ct.raw) clockNote += '\n⏱ 施法用时「' + ct.raw + '」需 KP 掷骰/裁定；裁定后用 coc_time advance 结算时间流逝（也可在重试时传 timeMinutes）。'
          } catch { /* 时钟换算失败不影响施法结果 */ }
        } else if (action === 'recover' && Number(args.hours) > 0) adv({ hours: Number(args.hours) }, '魔法值自然回复（' + args.hours + ' 小时）')
        return { text: out.text + clockNote, data: out.data ?? {} }
      },
    }),
    tool({
      name: 'coc_time',
      description: 'CoC 7e 战役游戏时钟：记录与推进游戏内时间，衔接战斗轮、疯狂持续、施法用时、读书/学习、治疗恢复与魔法值回复。action：status 查看当前游戏时间/已流逝/最近记录；set 设定或调整游戏时钟（开局建议设一次，at 如 "1925-09-12 19:30"；也可用 date+time 或 year/month/day/hour/minute/second；start:true 重置计时起点）；advance 向前推进时间（seconds/minutes/hours/days/weeks/months/years + reason，不能倒退）；note 在当前游戏时间记一条说明。设置后：coc_heal 的 medicine/recovery/daily/dyingCheck、coc_madness 的 advance、coc_magic 的 read(full/research)/cast(可确定用时)/recover、coc_combat 的 next（1 轮≈10 秒）会自动推进时钟；coc_log 的时间戳改用游戏时间；coc_san/coc_madness/coc_magic 的倒计时按游戏时间计算。KP 必须在玩家进行耗时行动（调查、等待、旅行、休息、读书、施法准备等）时主动 advance，让时间流逝有真实后果。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['status', 'set', 'advance', 'note'], description: '操作' },
          campaign: { type: 'string', description: '战役名（默认 default）' },
          at: { type: 'string', description: 'set：完整时间，如 "1925-09-12 19:30" 或 "1925-09-12T19:30:00"' },
          date: { type: 'string', description: 'set：日期 YYYY-MM-DD（配合 time）' },
          time: { type: 'string', description: 'set：时刻 HH:mm[:ss]（默认 00:00）' },
          year: { type: 'number', description: 'set：年（与 month/day/hour/minute/second 搭配）' },
          month: { type: 'number', description: 'set：月' },
          day: { type: 'number', description: 'set：日' },
          hour: { type: 'number', description: 'set：时' },
          minute: { type: 'number', description: 'set：分' },
          second: { type: 'number', description: 'set：秒' },
          start: { type: 'boolean', description: 'set：true 表示重新开始计时（重置计时起点）' },
          reason: { type: 'string', description: 'set/advance：说明（如「前往图书馆查阅旧报纸」「乘火车去波士顿」）' },
          seconds: { type: 'number', description: 'advance：秒' },
          minutes: { type: 'number', description: 'advance：分钟' },
          hours: { type: 'number', description: 'advance：小时' },
          days: { type: 'number', description: 'advance：天' },
          weeks: { type: 'number', description: 'advance：周' },
          months: { type: 'number', description: 'advance：月' },
          years: { type: 'number', description: 'advance：年' },
          text: { type: 'string', description: 'note：记录文字' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const campaign = String(args.campaign ?? C.currentCampaignName())
        const action = String(args.action ?? 'status').toLowerCase()
        if (action === 'status') { const out = TM.timeStatus(campaign); return { text: out.text, data: out.data } }
        if (action === 'set') { const out = TM.setGameTime(campaign, args); return { text: out.text, data: out.data } }
        if (action === 'advance') {
          const delta = { seconds: args.seconds, minutes: args.minutes, hours: args.hours, days: args.days, weeks: args.weeks, months: args.months, years: args.years }
          const out = TM.advanceGameTime(campaign, delta, { reason: args.reason })
          return { text: out.text, data: out.data }
        }
        if (action === 'note') { const out = TM.noteGameTime(campaign, args.text); return { text: out.text, data: out.data } }
        throw new Error('未知操作：' + action + '。可用 status / set / advance / note。')
      },
    }),
    tool({
      name: 'coc_chargen',
      description: 'CoC 7e 第三章角色创建：action=roll 掷调查员属性（3D6×5、(2D6+6)×5，含年龄调整、教育增强检定、幸运）并给出衍生值（HP/MP/SAN/MOV/DB/体格）；action=budget 按职业与最终属性列出本职技能点方案（公式如「教育x4」或有多个「或」选项）、兴趣技能点（INT×2）、信用评级范围与本职技能；action=assets 按信用评级与时代（1920s/modern）查表Ⅱ现金/其他资产/消费水平；action=build 建卡并保存为当前角色卡（写入当前会话工作区 .coc7e/sessions/<sessionId>/sheets/；无会话工作区时写入 profile-data/coc7e/sheets/；同名且已有暂存卡或 characters/ 归档时需 overwrite:true；overwrite 会覆盖暂存卡，若 characters/ 存在同名归档也会同步覆盖该归档（备注「重建角色卡」）并在 warnings 提示）。典型流程：coc_occupation 选职业 → coc_chargen action=roll（或 method:"pointbuy" 配 attributes 合计 460，或 method:"manual" 传属性（属性键可用英文 STR 等或中文 力量 等））→ action=budget 看点数 → action=build（attributes 传最终属性，occupational/interest 传 {技能名:点数}，信用评级占本职技能点，可传 background 六项背景与关键连接）。克苏鲁神话不可分配；兴趣点不可用于信用评级；未用完点数按规则作废。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['roll', 'budget', 'assets', 'build'], description: 'roll 掷属性 / budget 算职业点数 / assets 查资产表 / build 建卡保存' },
          name: { type: 'string', description: '角色名（build 必填）' },
          age: { type: 'number', description: '年龄 15–90（roll 默认 25，build 默认 30）' },
          era: { type: 'string', description: '时代：1920s（默认）或 modern/现代（影响资产表）' },
          occupation: { type: 'string', description: '职业名（budget/build 用，可用 coc_occupation action=list 查看；或传 customOccupation:true 自建职业）' },
          customOccupation: { type: 'boolean', description: 'build：true 表示自建职业（需 occupationalPoints）' },
          occupationalPoints: { type: 'number', description: '自建职业的本职技能点' },
          occupationSkills: { type: 'string', description: '自建职业的本职技能说明' },
          creditMin: { type: 'number', description: '自建职业信用评级下限' },
          creditMax: { type: 'number', description: '自建职业信用评级上限' },
          attributes: { type: 'object', additionalProperties: true, description: '8 项属性 {STR,CON,SIZ,DEX,APP,INT,POW,EDU}，属性键也可用中文（力量/体质/体型/敏捷/外貌/智力/意志/教育）：roll 时为初始属性（manual）或购点输入（pointbuy，合计 460、每项 15–90，INT/SIZ≥40）；budget/build 时为最终属性' },
          luck: { type: 'number', description: '幸运（roll 覆盖随机；build 覆盖随机 3D6×5）' },
          method: { type: 'string', enum: ['standard', 'pointbuy', 'manual'], description: 'roll：standard 随机（默认）/ pointbuy 购点 / manual 使用给定属性并应用年龄调整' },
          ageAlloc: { type: 'object', additionalProperties: true, description: '年龄扣减分配，如 {STR:3, SIZ:2}（省略则自动按顺位扣减）' },
          allowLow: { type: 'boolean', description: '购点制允许 INT/SIZ 低于 40' },
          pointOption: { type: 'string', description: 'build：本职技能点方案（序号或表达式，默认取总点最高）' },
          occupational: { type: 'object', additionalProperties: true, description: 'build：本职技能点分配 {技能名:点数, 信用评级:点数}' },
          interest: { type: 'object', additionalProperties: true, description: 'build：兴趣技能点分配 {技能名:点数}' },
          creditRating: { type: 'number', description: 'build：信用评级（须在职业范围内，占本职技能点）' },
          relaxCreditRange: { type: 'boolean', description: 'build：KP 允许信用评级低于职业下限' },
          overwrite: { type: 'boolean', description: 'build：覆盖同名暂存卡（同名已有暂存卡或 characters/ 归档时均需传 overwrite:true；若 characters/ 有同名归档也会同步覆盖，备注「重建角色卡」，并在 warnings 提示）' },
          background: { type: 'object', additionalProperties: true, description: 'build：背景对象（形象描述/思想/信念/重要之人/意义非凡之地/宝贵之物/特质/关键连接）' },
          backgroundText: { type: 'string', description: 'build：自由文本背景' },
          gender: { type: 'string', description: '性别' },
          items: { type: 'array', description: 'build：物品列表（字符串或对象）' },
          weapons: { type: 'array', description: 'build：武器列表 [{name,skill,damage,ammo,...}]' },
          notes: { type: 'string', description: 'build：备注' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const action = String(args.action ?? 'roll').toLowerCase()
        if (action === 'roll') {
          const r = CG.rollAttributes({ age: args.age, method: args.method, attributes: args.attributes, luck: args.luck, ageAlloc: args.ageAlloc, allowLow: args.allowLow === true })
          const methodLabel = { standard: '随机（3D6×5 / (2D6+6)×5）', pointbuy: '购点（合计 460）', manual: '手动/自定义属性' }[r.method] ?? r.method
          const lines = []
          lines.push(`【调查员属性】${methodLabel} · 年龄 ${r.age}（${r.band}）`)
          lines.push('属性：' + CG.ATTRIBUTE_ORDER.map((k) => `${CG.ATTRIBUTE_LABELS[k]} ${r.attributes[k]}`).join(' · '))
          lines.push('初始：' + CG.ATTRIBUTE_ORDER.map((k) => `${CG.ATTRIBUTE_LABELS[k]} ${r.initialAttributes[k]}`).join(' · '))
          lines.push(`幸运 ${r.luck}（掷骰：${r.luckRolls.join('、')}）`)
          lines.push(`衍生：HP ${r.derived.hp.max} · MP ${r.derived.mp.max} · SAN ${r.derived.san.current}/${r.derived.san.max} · MOV ${r.derived.mov} · DB ${r.derived.db} · 体格 ${r.derived.build}`)
          lines.push('半值：' + CG.ATTRIBUTE_ORDER.map((k) => `${CG.ATTRIBUTE_LABELS[k]} ${r.halves[k]}`).join(' · '))
          lines.push('五分之一：' + CG.ATTRIBUTE_ORDER.map((k) => `${CG.ATTRIBUTE_LABELS[k]} ${r.fifths[k]}`).join(' · '))
          if (r.adjustments.length) { lines.push('', '调整记录：'); for (const a of r.adjustments) lines.push('  · ' + a) }
          if (r.warnings.length) { lines.push('', '提示：'); for (const w of r.warnings) lines.push('  · ' + w) }
          lines.push('', '下一步：coc_chargen action=budget（occupation + attributes）查看技能点方案，再用 action=build 建卡（attributes 传这里的最终属性）。')
          return { text: lines.join('\n'), data: { age: r.age, band: r.band, method: r.method, initialAttributes: r.initialAttributes, attributes: r.attributes, luck: r.luck, derived: r.derived, halves: r.halves, fifths: r.fifths, adjustments: r.adjustments, eduChecks: r.eduChecks, warnings: r.warnings } }
        }
        if (action === 'budget') {
          if (!args.occupation) throw new Error('budget 需要 occupation（职业名；可用 coc_occupation action=list 查看）。')
          if (!args.attributes || typeof args.attributes !== 'object') throw new Error('budget 需要 attributes（8 项最终属性，可用 coc_chargen action=roll 生成）。')
          const b = CG.occupationBudget(String(args.occupation), args.attributes)
          const lines = []
          lines.push(`【职业预算】${b.entry.name}${b.entry.tag ? `（${b.entry.tag}）` : ''}`)
          lines.push(`本职技能点公式：${b.formula}`)
          lines.push('可选方案：')
          for (const o of b.options) lines.push(`  ${o.index}. ${o.expression} → ${o.total} 点`)
          lines.push(`兴趣技能点：INT×2 = ${b.interestPoints}`)
          lines.push(`信用评级范围：${b.creditRange.text}（信用评级须在此范围并占用本职技能点）`)
          lines.push(`本职技能：${b.skillsText}`)
          lines.push('', '下一步：coc_chargen action=build，用 pointOption 选方案，occupational/interest 传 {技能名:点数}。')
          return { text: lines.join('\n'), data: { occupation: b.entry.name, formula: b.formula, options: b.options, interestPoints: b.interestPoints, creditRange: b.creditRange, skillsText: b.skillsText } }
        }
        if (action === 'assets') {
          const a = CG.lookupAssets(args.creditRating, args.era ?? '1920s')
          const lines = []
          lines.push(`【表Ⅱ 现金与其他资产】${a.eraLabel} · 信用评级 ${a.creditRating}（${a.level}）`)
          lines.push(`现金：${a.cashText}（规则 ${a.rules.cash}）`)
          lines.push(`其他资产：${a.assetsText}（规则 ${a.rules.assets}）`)
          lines.push(`消费水平：${a.spendingText}（规则 ${a.rules.spending}）`)
          return { text: lines.join('\n'), data: a }
        }
        if (action === 'build') {
          const r = CG.buildCharacter({ ...args, customOccupation: args.customOccupation === true, relaxCreditRange: args.relaxCreditRange === true, overwrite: args.overwrite === true })
          const s = r.sheet
          const b = r.budget
          const lines = []
          lines.push(`【建卡完成】角色「${s.name}」— ${s.occupation}${s.gender ? ` · ${s.gender}` : ''} · ${s.age} 岁 · ${s.era === 'modern' ? '现代' : '1920 年代'}`)
          lines.push('属性：' + CG.ATTRIBUTE_ORDER.map((k) => `${CG.ATTRIBUTE_LABELS[k]} ${s.attributes[k]}`).join(' · '))
          lines.push(`衍生：HP ${s.derived.hp.current}/${s.derived.hp.max} · MP ${s.derived.mp.current}/${s.derived.mp.max} · SAN ${s.derived.san.current}/${s.derived.san.max} · 幸运 ${s.derived.luck} · MOV ${s.derived.mov} · DB ${s.derived.db} · 体格 ${s.derived.build}`)
          lines.push('技能：')
          for (const [k, v] of Object.entries(s.skills)) {
            if (k === '信用评级') continue
            const bi = r.baseInfo[k]
            const parts = []
            if (bi) { parts.push(`基础 ${bi.base}`); if (bi.occupational) parts.push(`本职 +${bi.occupational}`); if (bi.interest) parts.push(`兴趣 +${bi.interest}`) }
            lines.push(`  · ${k} ${v}%${parts.length ? `（${parts.join('，')}）` : ''}`)
          }
          if (s.skills['信用评级'] != null) lines.push(`  · 信用评级 ${s.skills['信用评级']}%`)
          lines.push(`本职技能点：已分配 ${b.occupationalSpent}/${b.chosenOption.total}（${b.chosenOption.expression}，公式 ${b.formula ?? b.chosenOption.expression}）；兴趣技能点：已分配 ${b.interestSpent}/${b.interestPoints}（INT×2）`)
          lines.push(`职业信用评级范围：${b.creditRange.text}`)
          if (r.assets) lines.push(`资产（${r.assets.eraLabel} · ${r.assets.level}）：现金 ${r.assets.cashText} · 其他资产 ${r.assets.assetsText} · 消费水平 ${r.assets.spendingText}`)
          if (s.background) { lines.push('背景：'); for (const ln of String(s.background).split('\n')) lines.push('  · ' + ln) }
          if (s.madness?.keyConnection) lines.push(`关键连接：${s.madness.keyConnection}`)
          lines.push(`已保存为当前角色卡：${r.file}`)
          if (r.warnings.length) { lines.push('', '提示：'); for (const w of r.warnings) lines.push('  · ' + w) }
          return { text: lines.join('\n'), data: { name: s.name, file: r.file, occupation: s.occupation, attributes: s.attributes, derived: s.derived, skills: s.skills, budget: { formula: b.formula ?? b.chosenOption.expression, chosenOption: b.chosenOption, occupationalSpent: b.occupationalSpent, interestPoints: b.interestPoints, interestSpent: b.interestSpent, creditRange: b.creditRange }, assets: r.assets, warnings: r.warnings } }
        }
        throw new Error(`未知 action「${action}」。可用 roll / budget / assets / build。`)
      },
    }),
    tool({
      name: 'coc_chase',
      description: 'CoC 7e 第七章追逐：action：start 开始追逐（fleeing 逃离者、pursuers 追逐者、locations 地点轨、startGap 起始间距默认 2、hazards/obstacles 初始布置；自动做速度检定并按 MOV 比较判断是否直接逃脱，AP=1+(MOV−全场最低 MOV)、按 DEX 排序，force:true 强制进入）；status 查看当前追逐（地点轨、各 gap 的险境/障碍、行动顺序、AP、HP、载具状态与最近记录）；next 结束当前行动者回合/进入下一轮（自动重算 AP；一轮结束自动推进 10 秒游戏时钟）；move 1 AP 移动到下一地点（可 cautious:1–2，每 1 AP 换 1 个奖励骰、最多 2 个；有险境时自动做检定，失败自动失去 1D3 AP 并按难度/参数处理事故或伤害；不可越过未毁障碍）；passObstacle 角色用技能越过障碍（1 AP）；breakObstacle 破坏障碍（载具冲撞：每点体格 1D10，摧毁则反冲一半耐久伤害、未摧毁则失事并结算中度事故；角色用技能默认力量，可传 damage）；addLocation 追加地点；addHazard/addObstacle 在 gap 布置（gap 为目的地地点序号：地点1→地点2 是 gap 2）；addParticipant 中途加入（side:"flee"|"pursue"，可传 participant 对象与 location）；remove 移出参战者；accident 对载具裁定表Ⅵ事故；penalize 裁定丢失 AP；end 结束追逐（result/reason）；vehicles 查看表Ⅴ载具与表Ⅵ事故。追逐状态暂存在工作区 .coc7e/chases/<campaign>.json（无会话工作区时在 profile-data/coc7e/chases/）。参战者元素可为：角色卡名字符串、载具对象 {name?, vehicle:"标准轿车", driver:"角色名", passengers:[], skillValue?, mov?, location?}、NPC 对象 {name, mov, dex, con?, hp?, build?, skills?, attributes?, speedResult?, speedRoll?}；角色卡对象也可传 {sheet:"角色名"}。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['start', 'status', 'next', 'move', 'passObstacle', 'breakObstacle', 'addHazard', 'addObstacle', 'addLocation', 'addParticipant', 'remove', 'accident', 'penalize', 'end', 'vehicles'] },
          campaign: { type: 'string', description: '战役名（默认 default），同一战役同时只有一场追逐' },
          title: { type: 'string', description: 'start：追逐标题' },
          fleeing: { type: 'array', description: 'start：逃离者列表（角色卡名/载具对象/NPC对象）' },
          pursuers: { type: 'array', description: 'start：追逐者列表' },
          locations: { type: 'array', description: 'start：地点名称列表（字符串或 {name}），不足 startGap+1 时自动补「地点N」' },
          startGap: { type: 'number', description: 'start：逃离者与追逐者的起始地点间距（默认 2；KP 可缩为 1，不可更长）' },
          force: { type: 'boolean', description: 'start：已有追逐时强制覆盖 / 逃离者 MOV 更高时仍强制进入追逐；move/passObstacle/breakObstacle：非当前行动者也可由 KP 代为执行' },
          hazards: { type: 'array', description: 'start：初始险境 [{gap,name,skills,difficulty,damage,accident,apLoss,note}]' },
          obstacles: { type: 'array', description: 'start：初始障碍 [{gap,name,durability,skills,difficulty,note}]' },
          skipSpeed: { type: 'boolean', description: 'start/addParticipant：跳过自动速度检定（用 speedAdjust/speedResult/speedRoll 手算）' },
          name: { type: 'string', description: '参战者名称 / 险境名 / 障碍名 / 地点名（按 action 而定）' },
          side: { type: 'string', enum: ['flee', 'pursue'], description: 'addParticipant：加入方（逃离者/追逐者）' },
          participant: { type: 'object', additionalProperties: true, description: 'addParticipant：参战者对象（角色卡名、载具或 NPC）' },
          location: { type: 'number', description: 'addParticipant 或参战者对象中的地点（1 基）' },
          gap: { type: 'number', description: 'addHazard/addObstacle：目的地地点序号（2..地点数；地点1→地点2 为 gap 2）' },
          skills: { type: 'array', description: 'addHazard/addObstacle：可用技能列表' },
          difficulty: { type: 'string', description: '险境/障碍/检定的难度：regular（普通）/ hard（困难）/ extreme（极难），也接受中文' },
          durability: { type: 'number', description: 'addObstacle：障碍耐久（门 5–15、砖墙 25、大树 50、桥墩 100）' },
          replace: { type: 'boolean', description: 'addHazard/addObstacle：替换该 gap 已有记录' },
          note: { type: 'string', description: '险境/障碍备注' },
          skill: { type: 'string', description: 'move/passObstacle/breakObstacle：检定技能名或属性名（如 运动/跳跃/力量/驾驶/敏捷）' },
          target: { type: 'number', description: '覆盖检定目标值' },
          skillValue: { type: 'number', description: '覆盖检定目标值（同 target）' },
          bonus: { type: 'number', description: '额外奖励骰' },
          penalty: { type: 'number', description: '额外惩罚骰' },
          roll: { type: 'number', description: '预先掷好的 d100（KP 指定/测试用）' },
          cautious: { type: 'number', description: 'move：谨慎通过险境的点数（0–2；每点 +1 AP 换 +1 奖励骰）' },
          apLoss: { type: 'number', description: '险境失败时裁定失去的 AP（默认 1D3）/ penalize：固定 AP 损失' },
          accident: { type: 'string', description: '险境事故/事故 action：轻微/中度/严重/场面混乱/道路惨案 或 light/moderate/severe/chaos/catastrophe' },
          severity: { type: 'string', description: 'accident：同 accident（兼容旧名）' },
          damage: { type: 'string', description: 'move 险境对角色造成的伤害（如 "1D6"）或固定值；breakObstacle 载具冲撞/角色破坏时覆盖伤害' },
          result: { type: 'string', description: 'end：追逐结果说明' },
          reason: { type: 'string', description: 'end：结束原因（result 的别名）/ penalize：AP 损失原因' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const action = String(args.action ?? 'status').toLowerCase()
        const campaign = String(args.campaign ?? C.currentCampaignName())
        if (action === 'start') {
          const r = CH.startChase({ ...args, campaign })
          return { text: r.text, data: r.data }
        }
        if (action === 'status') {
          const r = CH.chaseStatus(campaign)
          return { text: r.text, data: r.data }
        }
        if (action === 'next') {
          const r = CH.nextTurn(campaign)
          const lines = [...r.lines, '', CH.chaseStatusText(r.chase)]
          if (r.endedRound) {
            const adv = TM.autoAdvance(campaign, { seconds: 10 }, '追逐：结束一轮（1 轮≈10 秒）')
            if (adv) lines.push('⏱ 游戏时间自动推进 10 秒（追逐轮结束）')
          }
          return { text: lines.join('\n'), data: { campaign, round: r.chase.round, current: r.chase.order[r.chase.turnIndex] ?? null, order: r.chase.order, endedRound: r.endedRound } }
        }
        if (action === 'move') {
          const r = CH.moveParticipant({ ...args, campaign })
          const p = r.chase.participants.find((x) => x.name === (args.name ?? r.entry.actor))
          return { text: r.lines.join('\n'), data: { campaign, position: p?.position ?? null, entry: r.entry, growth: r.growth ?? null } }
        }
        if (action === 'passobstacle') {
          const r = CH.passObstacle({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, entry: r.entry, growth: r.growth ?? null } }
        }
        if (action === 'breakobstacle') {
          const r = CH.breakObstacle({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, entry: r.entry, growth: r.growth ?? null } }
        }
        if (action === 'addhazard') {
          const r = CH.addHazard({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, hazard: r.hazard } }
        }
        if (action === 'addobstacle') {
          const r = CH.addObstacle({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, obstacle: r.obstacle } }
        }
        if (action === 'addlocation') {
          const r = CH.addLocation({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, locations: r.chase.locations } }
        }
        if (action === 'addparticipant') {
          const r = CH.addParticipant({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, participant: r.participant.name, order: r.chase.order, growth: r.growth ?? null } }
        }
        if (action === 'remove') {
          const r = CH.removeParticipant({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, order: r.chase.order, status: r.chase.status } }
        }
        if (action === 'accident') {
          const r = CH.applyAccidentByName({ ...args, campaign, accident: args.accident ?? args.severity })
          return { text: r.lines.join('\n'), data: { campaign, result: r.result } }
        }
        if (action === 'penalize') {
          const r = CH.penalizeParticipant({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, result: r.result } }
        }
        if (action === 'end') {
          const r = CH.endChase({ ...args, campaign })
          return { text: r.lines.join('\n'), data: { campaign, result: r.chase.result } }
        }
        if (action === 'vehicles') {
          const t = CH.vehiclesTable()
          const lines = [`## ${t.title ?? '表Ⅴ 载具'}（${t.count ?? ''}）`]
          if (t.source) lines.push(`来源：${t.source}`)
          for (const c of t.categories ?? []) {
            lines.push('', `### ${c.label}（技能：${c.skill}）${c.note ? ' — ' + c.note : ''}`)
            for (const v of c.vehicles ?? []) lines.push(`- ${v.name}：MOV ${v.mov} · 体格 ${v.build} · 乘客护甲 ${v.armor} · 乘客 ${v.passengers}`)
          }
          lines.push('', '### 表Ⅵ 事故')
          for (const a of t.accidents ?? []) lines.push(`- ${a.label}：${a.damage} 体格${a.examples ? `（${a.examples}）` : ''}`)
          if ((t.notes ?? []).length) { lines.push('', '备注：'); for (const n of t.notes) lines.push('- ' + n) }
          return { text: lines.join('\n'), data: { count: t.count, categories: (t.categories ?? []).map((c) => ({ key: c.key, label: c.label, skill: c.skill, count: (c.vehicles ?? []).length })), accidents: t.accidents } }
        }
        throw new Error(`未知 action「${action}」。可用 start / status / next / move / passObstacle / breakObstacle / addHazard / addObstacle / addLocation / addParticipant / remove / accident / penalize / end / vehicles。`)
      },
    }),

    tool({
      name: 'coc_brief',
      description: '读取当前战役的「连续性简报」：结构化状态卡（幕/场景/在场者/已确认协议/未答复提议/NPC 状态/未解决事项）+ NPC 已确认事实与未证实说法 + 各协议的依据证据 + 已揭示线索 + 最近事件。只读。上下文压缩风险前、场景转换时、长对话接续或玩家问到约定/承诺/NPC 态度时先调用它；它与自动注入的状态卡同源。',
      parameters: {
        type: 'object',
        properties: {
          campaign: { type: 'string', description: '战役名（缺省 default）' },
          events: { type: 'number', description: '附带最近事件条数（默认 10，0 表示不列事件）' },
        },
        required: [],
      },
      ...TR,
      async execute(args) {
        const camp = C.getCampaign(args.campaign ?? C.currentCampaignName())
        try { C.bindSessionCampaign(camp.campaign) } catch {}
        const r = CT.brief(camp, { events: args.events })
        return { text: r.text, data: r.data }
      },
    }),
    tool({
      name: 'coc_npc',
      description: '维护 NPC 的连续性状态（防止压缩后记错态度/把 NPC 没说过的话当成事实）。action：set 新增或更新（name 必填；facts=已确认事实，只有玩家亲眼所见或可靠证据证实的才写；claims=NPC 的说法/猜测，未证实，绝不写进 facts；attitude=对调查员的态度；notes=备注）；get 查看单个 NPC；list 查看全部 NPC 与在场名单；present 设置在场调查员/同行者名单（present 数组或顿号/逗号分隔字符串；传 [] 清空）；remove 删除。facts/claims 传入时整体替换，不传则保留原值。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'set / get / list / present / remove' },
          campaign: { type: 'string', description: '战役名（缺省 default）' },
          name: { type: 'string', description: 'NPC 名字（set/get/remove）' },
          attitude: { type: 'string', description: 'set：NPC 对调查员的态度' },
          facts: { type: 'array', description: 'set：已确认事实（字符串数组；也可传用；或换行分隔的字符串）' },
          claims: { type: 'array', description: 'set：NPC 的说法/猜测（未证实）' },
          notes: { type: 'string', description: 'set：备注' },
          present: { type: 'array', description: 'present：当前在场调查员/同行者名单（字符串数组；传 [] 清空）' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const camp = C.getCampaign(args.campaign ?? C.currentCampaignName())
        const action = String(args.action ?? '').toLowerCase()
        const co = CT.ensureContinuity(camp)
        if (action === 'list') {
          const npcs = Object.values(co.npcs)
          const lines = [`在场：${co.present.length ? co.present.join('、') : '（未记录）'}`, 'NPC：']
          if (!npcs.length) lines.push('（暂无）')
          for (const n of npcs) lines.push(`· ${n.name}（态度：${n.attitude}）｜已确认事实：${n.facts.join('；') || '（无）'}｜说法（未证实）：${n.claims.join('；') || '（无）'}${n.notes ? '｜备注：' + n.notes : ''}`)
          lines.push('', CT.statusCard(camp))
          return { text: lines.join('\n'), data: { present: co.present, npcs: co.npcs, card: CT.statusCard(camp) } }
        }
        if (action === 'get') {
          const name = String(args.name ?? '').trim()
          if (!name) throw new Error('coc_npc get 需要 name')
          const n = co.npcs[name]
          if (!n) return { text: `没有记录 NPC「${name}」。` }
          return { text: JSON.stringify(n, null, 2), data: { npc: n } }
        }
        if (action === 'present') {
          const r = CT.setPresent(camp, args.present ?? [])
          C.saveCampaign(camp)
          const card = CT.statusCard(camp)
          return { text: `${r.changed ? '已更新在场名单' : '在场名单未变化'}：${r.present.join('、') || '（空）'}\n\n${card}`, data: { present: r.present, revision: r.revision, card } }
        }
        if (action === 'remove') {
          const r = CT.setNpc(camp, { ...args, remove: true })
          if (r.changed) C.saveCampaign(camp)
          return { text: r.removed ? `已删除 NPC「${args.name}」。` : `没有记录 NPC「${args.name}」。`, data: { removed: r.removed, revision: r.revision } }
        }
        if (action === 'set') {
          const r = CT.setNpc(camp, args)
          if (r.changed) C.saveCampaign(camp)
          const card = CT.statusCard(camp)
          return { text: `已记录 NPC「${r.npc.name}」（态度：${r.npc.attitude}；已确认事实 ${r.npc.facts.length} 条，未证实说法 ${r.npc.claims.length} 条）\n\n${card}`, data: { npc: r.npc, revision: r.revision, card } }
        }
        throw new Error(`未知 action「${action}」。可用 set / get / list / present / remove。`)
      },
    }),
    tool({
      name: 'coc_agreement',
      description: '维护「约定/承诺」的连续性记录（防止压缩后把提议当成已答应、忘记约定或捏造承诺）。action：propose 记录一条提议（parties 双方、terms 内容、source 来源）；accept 标记已接受（涉及调查员/玩家的约定必须有玩家明确答应的原话引用：evidenceKind:"player" + evidence 引用原话；缺证据或只凭“没反对/默认/失联/KP 自述”会被拒绝）；reject 拒绝；fulfill 已履行；unfulfilled 未履行；broken 破裂；list 列出全部；get 查看单条；remove 删除。状态只能按 提议→接受/拒绝、接受→履行/未履行/破裂 转换。未答复的提议不是事实。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', description: 'propose / accept / reject / fulfill / unfulfilled / broken / list / get / remove' },
          campaign: { type: 'string', description: '战役名（缺省 default）' },
          id: { type: 'string', description: '约定编号，如 A1（accept/reject/fulfill/unfulfilled/broken/get/remove 用）' },
          parties: { type: 'array', description: 'propose：双方，例如 ["调查员","特纳"]' },
          terms: { type: 'string', description: 'propose：约定内容/条款' },
          source: { type: 'string', description: 'propose：来源（谁提出/哪一幕）' },
          evidenceKind: { type: 'string', description: 'player / npc / roll / scene（accept 时必填；player 表示玩家原话）' },
          evidence: { type: 'string', description: '支持该状态的证据：原话引用或事实（accept 必填）' },
          note: { type: 'string', description: '备注' },
        },
        required: ['action'],
      },
      ...TR,
      async execute(args) {
        const camp = C.getCampaign(args.campaign ?? C.currentCampaignName())
        const action = String(args.action ?? '').toLowerCase()
        const co = CT.ensureContinuity(camp)
        const playerNames = sessionPlayerNames()
        if (action === 'list') return { text: CT.agreementsText(camp) + '\n\n' + CT.statusCard(camp), data: { agreements: co.agreements, card: CT.statusCard(camp) } }
        if (action === 'get') {
          const a = co.agreements.find((x) => x.id === String(args.id ?? '').trim())
          if (!a) throw new Error(`没有找到约定 ${args.id}`)
          return { text: JSON.stringify(a, null, 2), data: { agreement: a } }
        }
        if (action === 'remove') {
          const r = CT.removeAgreement(camp, args.id)
          C.saveCampaign(camp)
          const card = CT.statusCard(camp)
          return { text: `已删除约定 ${r.removed.id}。\n\n${card}`, data: { removed: r.removed, revision: r.revision, card } }
        }
        if (action === 'propose') {
          const r = CT.proposeAgreement(camp, { ...args, playerNames })
          C.saveCampaign(camp)
          const card = CT.statusCard(camp)
          return { text: `已记录提议 ${r.agreement.id}（${CT.STATUS_LABEL[r.agreement.status]}）：${r.agreement.parties.join('、')} —— ${r.agreement.terms}\\n这是提议，尚未被接受；叙事中只能当作未答复的提议。\n\n${card}`, data: { agreement: r.agreement, revision: r.revision, card } }
        }
        const map = { accept: 'accepted', reject: 'rejected', fulfill: 'fulfilled', unfulfilled: 'unfulfilled', broken: 'broken' }
        const to = map[action]
        if (!to) throw new Error(`未知 action「${action}」。可用 propose / accept / reject / fulfill / unfulfilled / broken / list / get / remove。`)
        const r = CT.setAgreementStatus(camp, args.id, to, { evidenceKind: args.evidenceKind, evidence: args.evidence, note: args.note, source: args.source, playerNames })
        C.saveCampaign(camp)
        const a = r.agreement
        const card = CT.statusCard(camp)
        return { text: `约定 ${a.id} 已标记为「${CT.STATUS_LABEL[a.status]}」：${a.parties.join('、')} —— ${a.terms}${a.evidence ? `（依据：${CT.EVIDENCE_LABEL[a.evidenceKind]}「${a.evidence}」）` : ''}\n\n${card}`, data: { agreement: a, revision: r.revision, card } }
      },
    }),
    tool({
      name: 'coc_map',
      description: '查看模组地图的拓扑（地点与通路），用于判断调查员能否从一个地点到达另一个地点、要经过哪些地点。action：list 列出已识别地图（module 可指定模组）；get 查看某张地图的全部地点、通路、图例与说明；neighbors 查某地点可直接到达的相邻地点（自动区分双向/单向）；route 查两地点之间的最短通路（会正确绕开逆行的单向边）。地图未识别时可用 coc_module action=scanMaps 触发扫描。KP 在调查员决定前往某地、判断路径是否可行、描述路途时应参考地图，不要编造地图上没有的通路或抄近路。',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'get', 'neighbors', 'route'], description: '见工具描述' },
          module: { type: 'string', description: '模组 id 或标题关键词（省略时：若只有一个模组含地图则自动选它，否则列出含地图的模组）' },
          map: { type: 'string', description: '地图 id、标题关键词或页码（省略时：只有一张地图则自动选它）' },
          node: { type: 'string', description: 'neighbors 用的地点名、编号或 id' },
          from: { type: 'string', description: 'route 的起点地点名/编号' },
          to: { type: 'string', description: 'route 的终点地点名/编号' },
        },
        required: ['action'],
      },
      ...T,
      async execute(args) {
        const action = String(args.action ?? 'list')
        if (action === 'list') {
          const picked = args.module ? MP.pickModuleMaps(args.module) : null
          if (picked) return { text: `《${picked.title}》（id: ${picked.id}）\n` + MP.formatMapList(picked.data, picked.title) }
          const all = MP.mapModules()
          if (!all.length) return { text: '本地还没有已识别地图的模组。PDF 模组导入后会自动在后台扫描地图；也可在侧边栏点「扫描地图」或 coc_module action=scanMaps 触发。' }
          return { text: '含地图的模组：\n' + all.map((x) => `· ${x.id}《${x.title}》 — ${x.data.maps.length} 张地图`).join('\n') + '\n用 action=list 加 module 参数查看该模组的地图列表。' }
        }
        if (!args.module) throw new Error('需要 module（模组 id 或标题）')
        const picked = MP.pickModuleMaps(args.module)
        const map = MP.pickMap(picked.data, args.map)
        if (action === 'get') return { text: MP.formatMapDetail(map) }
        if (action === 'neighbors') return { text: MP.neighborsText(map, args.node) }
        if (action === 'route') return { text: MP.routeText(map, args.from, args.to) }
        throw new Error('未知 action：' + action)
      },
    }),
  ]
}

/* ---------------- HTTP API ---------------- */
function originAllowed(req) {
  const o = String(req.headers?.origin ?? '')
  if (!o) return true
  return /^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(o)
}

function readBody(req, limit = 24 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('请求体过大')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8')
      if (!raw.trim()) return resolve({})
      try { resolve(JSON.parse(raw)) } catch { reject(new Error('请求体不是合法 JSON')) }
    })
    req.on('error', reject)
  })
}

function readRaw(req, limit = 64 * 1024 * 1024) {
  return new Promise((resolve, reject) => {
    const chunks = []
    let size = 0
    req.on('data', (c) => {
      size += c.length
      if (size > limit) { reject(new Error('PDF 超过 64MB')); req.destroy(); return }
      chunks.push(c)
    })
    req.on('end', () => resolve(Buffer.concat(chunks)))
    req.on('error', reject)
  })
}

function sendJson(res, status, payload) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
  res.end(JSON.stringify(payload))
}

function splitModeOf(args) {
  const raw = String(args?.splitMode ?? '').toLowerCase()
  if (raw === 'ai' || raw === 'fixed' || raw === 'none') return raw
  if (args?.split === false) return 'none'
  if (args?.split === true) return 'fixed'
  return 'ai'
}

/** 统一处理导入后的切分：none 不切；fixed 固定规则切分；ai 开启独立会话精读（失败自动回退 fixed）。 */
async function applySplitCore(host, id, mode, opts = {}) {
  if (mode === 'none') return { splitMode: 'none', started: false, parts: 0 }
  if (mode === 'fixed') {
    const r = C.moduleSplit(id, { force: true, pagesPerPart: opts.pagesPerPart, charsPerPart: opts.charsPerPart })
    try {
      const file = path.join(C.DIRS.modules, C.slug(String(id)), 'module.json')
      const meta = C.readJson(file)
      if (meta?.aiSplit) { delete meta.aiSplit; C.writeJson(file, meta) }
    } catch { /* ignore */ }
    try { clearReview(id) } catch { /* ignore */ }
    return { splitMode: 'fixed', started: false, parts: Array.isArray(r.parts) ? r.parts.length : 0 }
  }
  const ai = await startAiSplit(host, id)
  if (ai.started) return { splitMode: 'ai', started: true, parts: 0, sessionId: ai.sessionId, already: !!ai.already }
  return { splitMode: 'fixed', started: false, parts: ai.parts ?? 0, aiError: ai.reason ?? '' }
}

/** PDF 模组导入（或重新切分）后，若还没有地图扫描记录，自动在后台启动地图扫描。 */
function maybeAutoMapScan(host, id) {
  try {
    const mid = C.slug(String(id))
    const meta = C.readJson(path.join(C.DIRS.modules, mid, 'module.json'), null)
    if (!meta || meta.source?.kind !== 'pdf') return
    if (meta.mapScan) return
    if (!fs.existsSync(path.join(C.DIRS.modules, mid, 'source.pdf'))) return
    startMapScan(host, mid).catch(() => { /* 地图扫描失败不影响导入/切分 */ })
  } catch { /* ignore */ }
}

async function applySplit(host, id, mode, opts = {}) {
  const r = await applySplitCore(host, id, mode, opts)
  maybeAutoMapScan(host, id)
  return r
}

async function handleApi(host, op, body) {
  switch (op) {
    case 'state': {
      const sheet = C.loadSheet()
      return {
        dataDir: C.DATA, version: C.VERSION,
        active: sheet ? { name: sheet.sheet.name, brief: C.sheetBrief(sheet.sheet), file: sheet.file } : null,
        sheets: C.listSheets(),
        modules: C.listModules(),
        library: Object.fromEntries(Object.keys(C.LIB_KINDS).map((k) => [k, C.listLibrary(k)])),
      }
    }
    case 'modules.import': {
      const mode = splitModeOf(body)
      const r = C.importModule({ ...body, autoSplit: false })
      const sp = await applySplit(host, r.id, mode, { pagesPerPart: body.pagesPerPart, charsPerPart: body.charsPerPart })
      return { ...r, ...sp, parts: sp.parts ?? 0, index: sp.parts ? 'index.md' : '', splitError: sp.aiError ?? r.splitError, modules: C.listModules() }
    }
    case 'modules.get': { const m = C.getModule(body.id); if (!m) throw new Error('模组不存在'); return m }
    case 'modules.save': {
      const m = C.getModule(body.id)
      if (!m) throw new Error('模组不存在')
      const dir = path.join(C.DIRS.modules, C.slug(body.id))
      if (typeof body.text === 'string') C.writeText(path.join(dir, 'module.md'), body.text)
      if (typeof body.kp === 'string') C.writeText(path.join(dir, 'kp.md'), body.kp)
      if (typeof body.player === 'string') C.writeText(path.join(dir, 'player.md'), body.player)
      return { ok: true, modules: C.listModules() }
    }
    case 'modules.export': {
      const m = C.getModule(body.id)
      if (!m) throw new Error('模组不存在')
      return { filename: `${m.title}.md`, text: m.text, kp: m.kp, player: m.player }
    }
    case 'modules.delete': {
      try { cancelAiSplit(body.id) } catch { /* ignore */ }
      try { cancelReview(body.id) } catch { /* ignore */ }
      try { cancelMapScan(body.id) } catch { /* ignore */ }
      C.deleteModule(body.id)
      return { modules: C.listModules() }
    }
    case 'modules.importPdfPath': {
      const r = await importPdfFile(String(body.file ?? ''), { title: body.title })
      const sp = await applySplit(host, r.id, splitModeOf(body), { pagesPerPart: body.pagesPerPart })
      return { ...r, ...sp, parts: sp.parts ?? 0, index: sp.parts ? 'index.md' : '', splitError: sp.aiError ?? r.splitError, modules: C.listModules() }
    }
    case 'modules.split': {
      const sp = await applySplit(host, body.id, 'fixed', { pagesPerPart: body.pagesPerPart, charsPerPart: body.charsPerPart })
      return { ...sp, modules: C.listModules() }
    }
    case 'modules.splitAi': {
      const sp = await applySplit(host, body.id, 'ai')
      return { ...sp, modules: C.listModules() }
    }
    case 'modules.maps': {
      const data = MP.loadMaps(body.id)
      return data ?? { moduleId: String(body.id ?? ''), maps: [], candidates: [], skipped: [] }
    }
    case 'modules.scanMaps': {
      const r = await startMapScan(host, body.id, { pageFrom: body.pageFrom, pageTo: body.pageTo, file: body.file, maxImages: body.maxImages })
      return { ...r, modules: C.listModules() }
    }
    case 'modules.review': {
      const rv = await startReview(host, body.id)
      return { ...rv, modules: C.listModules() }
    }
    case 'modules.reviewReport': {
      const m = C.getModule(body.id)
      if (!m) throw new Error('模组不存在')
      const rp = path.join(C.DIRS.modules, C.slug(String(body.id)), 'review', 'report.md')
      if (!fs.existsSync(rp)) throw new Error('这个模组还没有 AI 审查报告，先运行审查')
      return { filename: `${m.title}-审查报告.md`, text: C.readText(rp) ?? '', modules: C.listModules() }
    }
    case 'modules.index': {
      const m = C.getModule(body.id)
      if (!m) throw new Error('模组不存在')
      const p = path.join(C.DIRS.modules, C.slug(String(body.id)), 'index.md')
      if (!fs.existsSync(p)) throw new Error('这个模组还没有目录索引，先切分')
      return { filename: `${m.title}-目录索引.md`, text: C.readText(p) ?? '' }
    }
    case 'modules.importPdf': {
      // 仅在路由层 raw 分支不可用时兜底：body.pdf 是 base64
      const buf = Buffer.from(String(body.pdf ?? ''), 'base64')
      const r = await importPdfBuffer(buf, { title: body.title })
      const sp = await applySplit(host, r.id, splitModeOf(body), { pagesPerPart: body.pagesPerPart })
      return { ...r, ...sp, parts: sp.parts ?? 0, index: sp.parts ? 'index.md' : '', splitError: sp.aiError ?? r.splitError, modules: C.listModules() }
    }
    case 'characters.import': {
      const raw = typeof body.json === 'string' ? JSON.parse(body.json) : body.sheet
      const arr = Array.isArray(raw) ? raw : [raw]
      const saved = []
      for (const sh of arr) {
        if (!sh?.name) throw new Error('角色卡缺少 name 字段')
        C.writeJson(path.join(C.DIRS.characters, `${C.slug(sh.name)}.json`), { ...sh, savedAt: new Date().toISOString() })
        saved.push(sh.name)
      }
      return { saved, sheets: C.listSheets() }
    }
    case 'characters.export': {
      const f = C.findSheetFile(body.name)
      if (!f) throw new Error(`找不到角色：${body.name}`)
      return { filename: `${path.basename(f, '.json')}.json`, json: C.readJson(f) }
    }
    case 'characters.delete': {
      const f = C.findSheetFile(body.name)
      if (!f) throw new Error('找不到角色')
      fs.rmSync(f, { force: true })
      return { sheets: C.listSheets() }
    }
    case 'characters.load': {
      const r = C.loadSheet(body.name)
      if (!r) throw new Error('找不到角色')
      return { active: C.sheetBrief(r.sheet), sheet: r.sheet }
    }
    case 'sheet.save': {
      const r = C.loadSheet()
      if (!r) throw new Error('当前没有载入角色卡')
      C.saveSnapshot({ ...r.sheet, ...(body.sheet ?? {}) }, { campaign: body.campaign ?? '', note: body.note ?? '' })
      return { sheets: C.listSheets() }
    }
    case 'library.list': return { books: C.listLibrary(body.kind) }
    case 'library.get': { const v = C.getLibrary(body.kind, body.id); if (!v) throw new Error('文件不存在'); return v }
    case 'library.import': { const r = C.importLibrary(body); return { ...r, books: C.listLibrary(r.kind) } }
    case 'library.export': { const v = C.getLibrary(body.kind, body.id); if (!v) throw new Error('文件不存在'); return { filename: `${v.id}.${v.ext}`, text: v.text } }
    case 'library.delete': {
      const k = C.LIB_KINDS[body.kind] ? body.kind : 'books'
      const id = C.slug(body.id)
      for (const ext of ['md', 'txt']) fs.rmSync(path.join(C.DIRS.library, k, `${id}.${ext}`), { force: true })
      fs.rmSync(path.join(C.DIRS.library, k, `${id}.json`), { force: true })
      return { books: C.listLibrary(k) }
    }
    // ---- 测试辅助：AI 自动对跑（不参与正常游戏流程） ----
    case 'playtest.importModule': {
      const payload = JSON.parse(fs.readFileSync(String(body.path ?? ''), 'utf8'))
      const r = C.importModule({ title: payload.title, text: payload.text, autoSplit: false })
      const mode = payload.splitMode === 'fixed' || payload.splitMode === 'none' ? payload.splitMode : 'ai'
      const sp = await applySplit(host, r.id, mode)
      return { ...r, ...sp, modules: C.listModules() }
    }
    case 'playtest.start': return await startPlaytest(host, body)
    case 'playtest.status': return playtestStatus()
    case 'playtest.stop': return stopPlaytest()
    case 'playtest.resume': return await resumePlaytest(host, body)
    default: throw new Error(`未知操作：${op}`)
  }
}

/**
 * 注册全部 coc_* 工具。宿主半与「守秘人」预设共用这一份实现：
 * 预设组合内部通过 lib/preset-entry.js 调用，保证模式会话一定拿到工具。
 */
function toolWorkspace(ctx, exec) {
  try {
    const session = exec?.agent?.session
    if (!session) return null
    const wd = ctx?.workingDirectory
    if (wd && typeof wd.get === 'function') {
      const cwd = wd.get(session)
      if (cwd) return cwd
    }
    return session.header?.cwd ?? null
  } catch {
    return null
  }
}

export function registerTools(ctx) {
  // 每个工具都带着「会话工作区」执行：游戏期数据先暂存在 <工作区>/.coc7e，
  // 一局结束由 coc_save_sheet 归档回 profile-data/coc7e。没有会话上下文时行为不变。
  const defs = toolDefs(ctx).map((def) => ({
    ...def,
    async execute(args, exec) {
      const cwd = toolWorkspace(ctx, exec)
      if (!cwd) return def.execute(args, exec)
      const sid = exec?.agent?.session?.id
      return C.withWorkspace(cwd, () => def.execute(args, exec), sid ? String(sid) : null)
    },
  }))
  for (const t of defs) ctx.tools.register(t)
  return defs.map((t) => t.name)
}

/** 宿主半：只负责 /coc7e/api（侧边栏设置页）与数据目录初始化。 */
export function apply(ctx) {
  C.ensureDirs()
  seedModules()
  migrateAiSplits()
  migrateModuleSplits()
  migrateReviews()
  migrateMapScans()
  try { recoverInterruptedPlaytests() } catch { /* ignore */ }
  writeStatus({ tools: [], role: 'host' })

  ctx.effect(() => ctx.webServer.register({
    kind: 'prefix',
    path: '/coc7e/api',
    handler: async (req, res) => {
      if (!originAllowed(req)) { sendJson(res, 403, { ok: false, error: 'origin 不被允许' }); return }
      try {
        if (req.method !== 'POST') { sendJson(res, 405, { ok: false, error: '仅支持 POST' }); return }
        const url = new URL(req.url ?? '/', 'http://127.0.0.1')
        const rawPdf = url.searchParams.get('op') === 'modules.importPdf' ||
          String(req.headers['content-type'] ?? '').includes('application/pdf')
        if (rawPdf) {
          const buf = await readRaw(req)
          let title = ''
          try { title = decodeURIComponent(String(req.headers['x-module-title'] ?? '')) } catch {}
          const data = await importPdfBuffer(buf, { title })
          const spRaw = url.searchParams.get('splitMode')
          const sp = url.searchParams.get('split')
          const mode = spRaw === 'ai' || spRaw === 'fixed' || spRaw === 'none' ? spRaw : sp === 'false' ? 'none' : sp === 'true' ? 'fixed' : 'ai'
          const split = await applySplit(ctx, data.id, mode, { pagesPerPart: Number(url.searchParams.get('pagesPerPart')) || undefined })
          sendJson(res, 200, { ok: true, data: { ...data, ...split, parts: split.parts ?? 0, index: split.parts ? 'index.md' : '', modules: C.listModules() } })
          return
        }
        const body = await readBody(req)
        const data = await handleApi(ctx, String(body.op ?? ''), body)
        sendJson(res, 200, { ok: true, data })
      } catch (err) {
        sendJson(res, 400, { ok: false, error: err?.message ?? String(err) })
      }
    },
  }), 'coc7e: /coc7e/api')
}

/* ---------------- 数据准备 ---------------- */
function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true })
  for (const ent of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, ent.name), d = path.join(dst, ent.name)
    if (ent.isDirectory()) copyDir(s, d)
    else fs.copyFileSync(s, d)
  }
}

/** 上次运行中断（DSH 重启）的 AI 精读：有卷+索引就当完成，否则回退固定切分并标记失败。 */
function migrateAiSplits() {
  try {
    for (const m of C.listModules()) {
      const dir = path.join(C.DIRS.modules, C.slug(m.id))
      const file = path.join(dir, 'module.json')
      const meta = C.readJson(file)
      if (!meta || meta.aiSplit?.status !== 'running') continue
      const parts = Array.isArray(meta.aiSplit.parts) ? meta.aiSplit.parts : []
      if (parts.length && fs.existsSync(path.join(dir, 'index.md'))) {
        meta.aiSplit = { ...meta.aiSplit, status: 'done', finishedAt: meta.aiSplit.finishedAt || new Date().toISOString() }
        C.writeJson(file, meta)
        continue
      }
      try { C.moduleSplit(m.id, { force: true }) } catch { /* ignore */ }
      const next = C.readJson(file) ?? meta
      next.aiSplit = { ...(next.aiSplit ?? meta.aiSplit), status: 'error', error: 'DSH 重启导致精读会话中断，已回退为固定切分；可在侧边栏重新点「AI 精读」或在对话里用 coc_module action=splitAi 重试。', finishedAt: new Date().toISOString() }
      next.parts = { ...(next.parts ?? {}), mode: 'fixed' }
      C.writeJson(file, next)
    }
  } catch { /* ignore */ }
}

/** 老版本导入的模组没有分卷/索引，启动时补生成一次（失败不影响加载）。 */
function migrateModuleSplits() {
  try {
    for (const m of C.listModules()) {
      if (m.parts || !m.bytes) continue
      try { C.moduleSplit(m.id) } catch { /* 单个失败跳过 */ }
    }
  } catch { /* ignore */ }
}

/** DSH 重启导致运行中的审查中断：标记失败并重建报告（已审查的卷保留）。 */
function migrateReviews() {
  try {
    for (const m of C.listModules()) {
      if (m.review?.status !== 'running') continue
      const file = path.join(C.DIRS.modules, C.slug(m.id), 'module.json')
      const meta = C.readJson(file)
      if (!meta || meta.review?.status !== 'running') continue
      meta.review = {
        ...meta.review,
        status: 'error',
        finishedAt: meta.review.finishedAt || new Date().toISOString(),
        error: 'DSH 重启导致审查会话中断；已完成的卷保留，可重新点「AI 审查」或 coc_module action=review 重试。',
      }
      C.writeJson(file, meta)
      try { rebuildReviewReport(m.id) } catch { /* ignore */ }
    }
  } catch { /* ignore */ }
}

/** DSH 重启导致运行中的地图扫描中断：标记失败，可重新扫描。 */
function migrateMapScans() {
  try {
    for (const m of C.listModules()) {
      if (m.mapScan?.status !== 'running') continue
      const file = path.join(C.DIRS.modules, C.slug(m.id), 'module.json')
      const meta = C.readJson(file)
      if (!meta || meta.mapScan?.status !== 'running') continue
      meta.mapScan = {
        ...meta.mapScan,
        status: 'error',
        finishedAt: meta.mapScan.finishedAt || new Date().toISOString(),
        error: 'DSH 重启导致地图扫描会话中断；可重新点「扫描地图」或 coc_module action=scanMaps 重试。',
      }
      C.writeJson(file, meta)
    }
  } catch { /* ignore */ }
}

function seedModules() {
  const builtin = path.join(C.PKG_ROOT, 'modules')
  if (!fs.existsSync(builtin)) return
  for (const ent of fs.readdirSync(builtin, { withFileTypes: true })) {
    if (!ent.isDirectory()) continue
    const dst = path.join(C.DIRS.modules, ent.name)
    if (!fs.existsSync(path.join(dst, 'module.json'))) copyDir(path.join(builtin, ent.name), dst)
  }
}

function writeStatus(extra = {}) {
  try {
    C.writeJson(path.join(C.DATA, 'status.json'), {
      version: C.VERSION, startedAt: new Date().toISOString(), pid: process.pid, dataDir: C.DATA, ...extra,
    })
  } catch {}
}
