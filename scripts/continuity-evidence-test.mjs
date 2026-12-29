// continuity-evidence-test.mjs — 审计 #20 回归测试：玩家参与判定（parties + terms）与协议接受证据规则。
// 用法：node scripts/continuity-evidence-test.mjs
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-cont-evidence-${Date.now()}-${process.pid}`)
process.env.DSH_HOME = tmpHome

const CT = await import('../lib/continuity.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
function eq(actual, expected, msg) {
  check(Object.is(actual, expected), `${msg}（实际：${JSON.stringify(actual)}）`)
}
function expectThrow(fn, needle, msg) {
  try {
    fn()
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const m = String(e?.message ?? e)
    check(!needle || m.includes(needle), `${msg} → 「${m}」`)
  }
}
function newCamp() {
  return { campaign: 'evidence-test', title: '证据规则测试', continuity: { revision: 1, agreements: [] } }
}

/* ---------- [1] playerInvolved：parties 按角色/整项/token 判定，不做裸子串匹配 ---------- */
console.log('[1] playerInvolved：parties 精确判定，消除子串误判')
eq(CT.playerInvolved(['NPC 店主'], ['李明']), false, 'NPC 店主 不因含子串 pc 被当成玩家')
eq(CT.playerInvolved(['NPC 李明'], ['李明']), false, 'NPC 李明 不因含玩家名子串被当成玩家')
eq(CT.playerInvolved(['npc 店主'], ['李明']), false, '小写 npc 店主 同样不误判')
eq(CT.playerInvolved(['NPC 店主'], []), false, '未载入角色卡（空 playerNames）时 NPC 店主 仍为 false')
eq(CT.playerInvolved(['NPC玩家'], []), false, 'NPC 前缀优先于 玩家 字样')
eq(CT.playerInvolved(['非玩家角色 李明'], ['李明']), false, '非玩家角色 是 NPC，不算玩家')
eq(CT.playerInvolved(['李明（NPC）'], ['李明']), false, '括号标注 NPC 的李明不算玩家本人')
eq(CT.playerInvolved(['调查员'], ['李明']), true, '调查员 是玩家方')
eq(CT.playerInvolved(['玩家角色'], []), true, '玩家角色 是玩家方')
eq(CT.playerInvolved(['玩家'], []), true, '玩家 是玩家方')
eq(CT.playerInvolved(['李明'], ['李明']), true, '玩家名整项相等（李明）识别为玩家')
eq(CT.playerInvolved(['李明'], []), false, '没有玩家名时，普通名字 李明 不按玩家处理')
eq(CT.playerInvolved(['李'], ['李明']), false, 'party 里的短名字 李 不靠子串命中玩家名 李明')
eq(CT.playerInvolved(['调查员 李明'], ['李明']), true, '调查员 李明 识别为玩家方')
eq(CT.playerInvolved(['玩家：李明'], ['李明']), true, '玩家：李明 识别为玩家方')
eq(CT.playerInvolved(['PC: 李明'], ['李明']), true, 'PC: 李明 识别为玩家方')
eq(CT.playerInvolved(['李明（侦探）'], ['李明']), true, '带职业括号的李明按独立 token 识别')
eq(CT.playerInvolved(['PC'], []), true, 'PC 独立英文词识别为玩家')
eq(CT.playerInvolved(['players'], []), true, 'players 复数词形识别为玩家')
eq(CT.playerInvolved(['Alice'], ['alice']), true, '英文玩家名大小写不敏感精确匹配')
eq(CT.playerInvolved(['Mini'], ['Min']), false, '英文名 Min 不做子串匹配 Mini')
eq(CT.playerInvolved(['迷你'], []), false, '迷你 里的 你 不误判为第二人称')
eq(CT.playerInvolved(['迷你世界'], []), false, '迷你世界 不误判为玩家')
eq(CT.playerInvolved([], []), false, '空 parties 且空 names 为 false')
eq(CT.playerInvolved(['店主'], undefined, ''), false, 'playerNames 为 undefined、terms 为空时安全返回 false')
eq(CT.playerInvolved(['李明'], '李明'), true, 'playerNames 传单个字符串也兼容')
eq(CT.normalizeParty('  PC： 李明 '), 'pc： 李明', 'normalizeParty 归一化空白与大小写')

/* ---------- [2] terms 自由文本：玩家指代词 / 单字 你 / 玩家角色名 ---------- */
console.log('[2] terms 自由文本：玩家指代与玩家名')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '调查员承诺把银钥匙交给店主'), true, 'terms 提 调查员 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '玩家角色承诺把银钥匙交给店主'), true, 'terms 提 玩家角色 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '把银钥匙交给你们'), true, 'terms 提 你们 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '队伍答应明早出发'), true, 'terms 提 队伍 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], 'PC 答应把银钥匙交给店主'), true, 'terms 中 PC 独立词 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], 'The player promised to return it'), true, 'terms 中 player 独立词 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], 'NPC 店主答应把货交给警长'), false, 'terms 中的 NPC 不因含 pc 命中玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], 'The npc shopkeeper agreed'), false, '英文 npc 不命中 pc')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '非玩家角色店主答应交货'), false, '非玩家角色 不命中 玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '你答应把银钥匙交给店主'), true, 'terms「你答应…」识别为涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '你会把银钥匙交给店主'), true, 'terms「你会…」识别为涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '你承诺不把此事说出去'), true, 'terms「你承诺…」识别为涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '你明天把银钥匙送来'), true, 'terms「你明天把…」等带时间状语的正常第二人称约定识别为涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '请 你 明天把钥匙送来'), true, 'terms 中独立成词的 你 识别为涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '赠送迷你模型给店主'), false, '迷你 不因含 你 误判')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '店主把迷你会员卡交给警长'), false, '迷你会员卡 不因含 你会 误判')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '李明承诺把银钥匙交给店主'), true, 'terms 出现已知玩家名（谓语前）→ 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '把银钥匙交给李明'), true, 'terms 出现已知玩家名（介词后）→ 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], '李明华承诺把银钥匙交给店主'), false, '李明华 不当作玩家名 李明')
eq(CT.playerInvolved(['店主', '警长'], ['李明'], 'NPC 李明承诺把银钥匙交给店主'), false, 'terms 中显式 NPC 李明 不算玩家李明')
eq(CT.playerInvolved(['店主', '警长'], ['Alice'], 'Alice promised to pay the shopkeeper'), true, 'terms 出现英文玩家名 → 涉及玩家')
eq(CT.playerInvolved(['店主', '警长'], ['Alice'], 'Alicex promised to pay'), false, '英文名 Alice 不做子串匹配 Alicex')
eq(CT.termsMentionPlayer('调查员答应明早出发', []), true, 'termsMentionPlayer 导出：调查员')
eq(CT.termsMentionPlayer('NPC 店主答应', []), false, 'termsMentionPlayer 导出：NPC 店主')
eq(CT.termsMentionPlayer('非玩家角色店主答应', []), false, 'termsMentionPlayer 导出：非玩家角色')
eq(CT.partyInvolvesPlayer('NPC 李明', ['李明']), false, 'partyInvolvesPlayer 导出：NPC 李明')
eq(CT.partyInvolvesPlayer('李明', ['李明']), true, 'partyInvolvesPlayer 导出：李明')

/* ---------- [3] 原绕过场景：parties 不写玩家、terms 提玩家 ---------- */
console.log('[3] 接受证据规则：原绕过路径已堵')
const camp = newCamp()
const p = CT.proposeAgreement(camp, { parties: ['店主', '警长'], terms: '调查员承诺把银钥匙交给店主', source: '口头约定' })
eq(p.agreement.id, 'A1', '提议编号 A1')
eq(p.agreement.playerInvolved, true, '提案记录 playerInvolved:true（terms 提调查员）')
expectThrow(() => CT.setAgreementStatus(camp, 'A1', 'accepted', { evidenceKind: 'npc', evidence: '店主说调查员答应了', playerNames: ['李明'] }), '涉及调查员/玩家', 'parties 是 NPC、terms 提调查员：用 npc 证据接受被拒绝')
eq(p.agreement.status, 'proposed', '被拒绝后 A1 仍保持未答复提议')
expectThrow(() => CT.setAgreementStatus(camp, 'A1', 'accepted', {}), '涉及调查员/玩家', '无证据接受被拒绝')
expectThrow(() => CT.setAgreementStatus(camp, 'A1', 'accepted', { evidenceKind: 'player', evidence: '没人反对' }), '不是玩家明确答应的原话', '“没人反对”不算玩家答应')
const acc = CT.setAgreementStatus(camp, 'A1', 'accepted', { evidenceKind: 'player', evidence: '“好，我答应把银钥匙交给店主。”', playerNames: ['李明'] })
check(acc.agreement.status === 'accepted' && acc.agreement.evidenceKind === 'player' && acc.agreement.evidence.includes('我答应'), '同一协议用 evidenceKind:player + 玩家原话可接受')

/* ---------- [4] terms 写「你答应…」或出现玩家名 ---------- */
console.log('[4] 接受证据规则：terms 第二人称 / 玩家角色名')
const pYou = CT.proposeAgreement(camp, { parties: ['店主', '警长'], terms: '你答应把银钥匙交给店主' })
eq(pYou.agreement.playerInvolved, true, 'terms「你答应…」的提议标记 playerInvolved:true')
expectThrow(() => CT.setAgreementStatus(camp, pYou.agreement.id, 'accepted', { evidenceKind: 'npc', evidence: '店主转述' }), '涉及调查员/玩家', 'terms「你答应…」不能用 npc 证据接受')
const okYou = CT.setAgreementStatus(camp, pYou.agreement.id, 'accepted', { evidenceKind: 'player', evidence: '“我答应，明天把钥匙送来。”' })
eq(okYou.agreement.status, 'accepted', 'terms「你答应…」用 player 原话可接受')

const pName = CT.proposeAgreement(camp, { parties: ['店主', '警长'], terms: '李明承诺把银钥匙交给店主' })
eq(pName.agreement.playerInvolved, false, '提议时未传 playerNames：字段不预判（接受时会用当前玩家名重算）')
expectThrow(() => CT.setAgreementStatus(camp, pName.agreement.id, 'accepted', { evidenceKind: 'npc', evidence: '店主转述李明答应了', playerNames: ['李明'] }), '涉及调查员/玩家', '接受阶段传入玩家名后，terms 中的玩家名阻止 npc 证据')
const okName = CT.setAgreementStatus(camp, pName.agreement.id, 'accepted', { evidenceKind: 'player', evidence: '“我李明答应把银钥匙交给店主。”', playerNames: ['李明'] })
eq(okName.agreement.status, 'accepted', 'terms 出现玩家名时 player 原话可接受')

const pName2 = CT.proposeAgreement(camp, { parties: ['店主', '警长'], terms: '李明承诺把银钥匙交给店主', playerNames: ['李明'] })
eq(pName2.agreement.playerInvolved, true, '提议时在 args.playerNames 传玩家名也能识别')
const pName3 = CT.proposeAgreement(camp, { parties: ['店主', '警长'], terms: '李明承诺把银钥匙交给店主' }, { playerNames: ['李明'] })
eq(pName3.agreement.playerInvolved, true, 'proposeAgreement 第三参 opts.playerNames 也可识别')
const pExplicit = CT.proposeAgreement(camp, { parties: ['甲', '乙'], terms: '丙丁交易', playerInvolved: true })
eq(pExplicit.agreement.playerInvolved, true, '显式 playerInvolved:true 向后兼容地强制按涉及玩家处理')
expectThrow(() => CT.setAgreementStatus(camp, pExplicit.agreement.id, 'accepted', { evidenceKind: 'npc', evidence: '甲答应了' }), '涉及调查员/玩家', '显式 playerInvolved:true 的协议不能用 npc 证据')

/* ---------- [5] NPC-only 协议与旧记录兼容 ---------- */
console.log('[5] NPC-only 协议与旧记录兼容')
const pNpc = CT.proposeAgreement(camp, { parties: ['哈里斯', '特纳'], terms: '分赃', source: '哈里斯' })
eq(pNpc.agreement.playerInvolved, false, 'NPC 间分赃协议不涉及玩家')
expectThrow(() => CT.setAgreementStatus(camp, pNpc.agreement.id, 'accepted', {}), '确认依据', 'NPC-only 协议无证据仍不能被接受')
const okNpc = CT.setAgreementStatus(camp, pNpc.agreement.id, 'accepted', { evidenceKind: 'npc', evidence: '哈里斯当面答应', playerNames: ['李明'] })
check(okNpc.agreement.status === 'accepted' && okNpc.agreement.evidenceKind === 'npc', 'NPC-only 协议仍可用 npc 证据正常接受')

const legacy = { id: 'A90', parties: ['哈里斯', '特纳'], terms: '分赃', status: 'proposed', evidenceKind: 'none', evidence: '', source: '', createdAt: '', updatedAt: '', history: [] }
camp.continuity.agreements.push(legacy)
const legacyOk = CT.setAgreementStatus(camp, 'A90', 'accepted', { evidenceKind: 'npc', evidence: '口头答应' })
eq(legacyOk.agreement.status, 'accepted', '缺少 playerInvolved 字段的旧 NPC-only 记录仍可用 npc 证据接受')
const legacyBad = { id: 'A91', parties: ['店主', '警长'], terms: '调查员承诺把银钥匙交给店主', status: 'proposed', evidenceKind: 'none', evidence: '' }
camp.continuity.agreements.push(legacyBad)
expectThrow(() => CT.setAgreementStatus(camp, 'A91', 'accepted', { evidenceKind: 'npc', evidence: '店主转述' }), '涉及调查员/玩家', '缺少 playerInvolved 字段的旧记录，terms 提玩家仍须 player 证据')

/* ---------- [6] propose 校验与向后兼容 ---------- */
console.log('[6] propose 校验与向后兼容')
expectThrow(() => CT.proposeAgreement(camp, { parties: [], terms: 'x' }), '需要 parties', '缺 parties 仍拒绝')
expectThrow(() => CT.proposeAgreement(camp, { parties: ['店主'], terms: '   ' }), '需要 terms', '缺 terms 仍拒绝')
expectThrow(() => CT.proposeAgreement(camp, { parties: ['店主', ' 店主 '], terms: 'x' }), '不能重复列出同一方', '重复列出同一方被拒绝')
const pSingle = CT.proposeAgreement(camp, { parties: ['店主'], terms: '明早开门' })
eq(pSingle.agreement.parties.length, 1, '单个 party 的既有用法未被破坏')

console.log(failures ? `\nFAILED: ${failures} 项未通过` : '\nCONTINUITY_EVIDENCE_TEST_OK')
process.exit(failures ? 1 : 0)
