// continuity-test.mjs — 连续性层离线测试：结构化记录、协议状态机与证据校验、NPC、状态卡、场景检查点、自动注入提供者。
// 用法：node scripts/continuity-test.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const tmpHome = path.join(os.tmpdir(), `coc7e-cont-${Date.now()}`)
process.env.DSH_HOME = tmpHome

const C = await import('../lib/core.js')
const I = await import('../lib/index.js')
const CT = await import('../lib/continuity.js')
const PC = await import('../lib/preset-continuity.js')

let failures = 0
function check(cond, msg) {
  if (cond) console.log('  ok -', msg)
  else { failures++; console.error('  FAIL -', msg) }
}
async function expectThrow(fn, needle, msg) {
  try {
    await (typeof fn === 'function' ? fn() : fn)
    check(false, `${msg}（应抛错但成功返回）`)
  } catch (e) {
    const m = String(e?.message ?? e)
    check(!needle || m.includes(needle), `${msg} → 「${m}」`)
  }
}

/* ---------- 工具装载 ---------- */
const tools = new Map()
const ctx = {
  tools: { register: (def) => tools.set(def.name, def) },
  webServer: { register: () => {} },
  effect: () => {},
  workingDirectory: { get: (session) => session?.header?.cwd ?? null },
}
const names = I.registerTools(ctx)
console.log('registered tools:', names.length)
check(names.length === 35, '35 tools registered')
check(names.includes('coc_brief') && names.includes('coc_npc') && names.includes('coc_agreement'), '新增 coc_brief / coc_npc / coc_agreement 已注册')
const call = async (name, args = {}, exec = {}) => {
  const def = tools.get(name)
  if (!def) throw new Error(`missing tool ${name}`)
  return await def.execute(args, exec)
}

C.ensureDirs()
const ws = path.join(tmpHome, 'ws')
fs.mkdirSync(ws, { recursive: true })
const session = { id: 'sess-cont-1', header: { cwd: ws } }
const exec = { agent: { session } }
const pointerFile = path.join(ws, '.coc7e', 'session-campaigns.json')
const campFile = path.join(ws, '.coc7e', 'sessions', 'sess-cont-1', 'campaigns', 'cont-test.json')

/* ---------- [1] init / scene 检查点 / 会话绑定 ---------- */
console.log('[1] init / scene 检查点 / 会话绑定')
let r = await call('coc_log', { action: 'init', campaign: 'cont-test', title: '连续性测试模组' }, exec)
check(r.text.includes('战役已初始化：cont-test'), 'coc_log init 成功')
check(fs.existsSync(pointerFile), 'init 写入会话→战役绑定文件')
let map = JSON.parse(fs.readFileSync(pointerFile, 'utf8'))
check(map['sess-cont-1'] === 'cont-test', '会话绑定指向 cont-test')
check(C.campaignForSession(ws, 'sess-cont-1') === 'cont-test', 'campaignForSession 读到 cont-test')

r = await call('coc_log', { action: 'scene', campaign: 'cont-test', act: '第一幕 抵达', scene: '码头', present: ['林恩', '艾达'], issues: ['找回失踪的简'], note: '抵达小镇' }, exec)
check(r.text.includes('CoC 连续性状态卡'), 'scene 返回连续性状态卡')
check(r.text.includes('在场调查员/同行者：林恩、艾达'), 'scene present 更新到场名单')
check(r.text.includes('找回失踪的简'), 'scene issues 更新未解决事项')
check(r.data.revision >= 2, 'scene 递增 revision')
let camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
check(camp.continuity && camp.continuity.present.length === 2 && camp.continuity.issues.length === 1, 'continuity 已持久化到战役文件')
check(camp.events.some((e) => e.type === 'note' && e.text === '抵达小镇'), 'scene note 写入事件日志')

r = await call('coc_brief', { campaign: 'cont-test' }, exec)
check(r.text.includes('【战役简报】连续性测试模组'), 'coc_brief 输出简报')
check(r.text.includes('未解决事项（1）') && r.text.includes('找回失踪的简'), '简报含未解决事项')
check(r.text.includes('已确认协议：无') && r.text.includes('未答复提议：无'), '状态卡显式写「已确认协议：无 / 未答复提议：无」')
check(r.text.includes('【CoC 连续性状态卡 · rev '), '简报头部含状态卡')
check(r.data.revision >= 2 && Array.isArray(r.data.agreements), 'coc_brief data 含 revision 与 agreements')

/* ---------- [2] NPC facts / claims ---------- */
console.log('[2] NPC 状态')
r = await call('coc_npc', { action: 'set', campaign: 'cont-test', name: '特纳', attitude: '警惕', facts: ['住在镇外', '养着两条猎犬'], claims: ['声称没有见过简'], notes: '小屋在湖边' }, exec)
check(r.text.includes('已记录 NPC「特纳」') && r.text.includes('态度：警惕'), 'coc_npc set 成功')
check(r.text.includes('NPC 特纳（警惕）'), '状态卡显示 NPC 与态度')
camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
check(camp.continuity.npcs['特纳'].facts.length === 2 && camp.continuity.npcs['特纳'].claims.length === 1, 'facts 与 claims 分开保存')
r = await call('coc_npc', { action: 'set', campaign: 'cont-test', name: '特纳', claims: ['声称简从未到过镇上'] }, exec)
camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
const npc = camp.continuity.npcs['特纳']
check(npc.attitude === '警惕' && npc.facts.length === 2 && npc.claims.length === 1 && npc.claims[0].includes('从未'), '未传的 attitude/facts 保留，claims 整体替换')
r = await call('coc_npc', { action: 'get', campaign: 'cont-test', name: '特纳' }, exec)
check(r.text.includes('"claims"') && r.text.includes('声称简从未到过镇上'), 'coc_npc get 返回 NPC JSON')
r = await call('coc_npc', { action: 'list', campaign: 'cont-test' }, exec)
check(r.text.includes('特纳') && r.text.includes('未证实'), 'coc_npc list 显示 NPC 与说法标记')
r = await call('coc_brief', { campaign: 'cont-test' }, exec)
check(r.text.includes('已确认事实：住在镇外；养着两条猎犬') && r.text.includes('NPC 的说法（未证实）：声称简从未到过镇上'), '简报区分已确认事实与 NPC 未证实说法')
r = await call('coc_npc', { action: 'present', campaign: 'cont-test', present: ['林恩', '艾达', '特纳'] }, exec)
check(r.text.includes('在场调查员/同行者：林恩、艾达、特纳'), 'coc_npc present 更新在场名单')
r = await call('coc_npc', { action: 'remove', campaign: 'cont-test', name: '特纳' }, exec)
check(r.text.includes('已删除 NPC「特纳」'), 'coc_npc remove 删除 NPC')
camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
check(!camp.continuity.npcs['特纳'], 'NPC 已从存档删除')

/* ---------- [3] 协议状态机与证据校验 ---------- */
console.log('[3] 约定/协议状态机与证据校验')
r = await call('coc_agreement', { action: 'propose', campaign: 'cont-test', parties: ['调查员', '特纳'], terms: '带调查员去湖边小屋', source: '特纳在码头提出' }, exec)
check(r.text.includes('已记录提议 A1') && r.text.includes('未答复提议'), 'propose 记录 A1（未答复提议）')
check(r.text.includes('已确认协议：无') && r.text.includes('未答复提议：A1'), '提议不进入已确认协议')
await expectThrow(() => call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A1' }, exec), '涉及调查员/玩家', '玩家约定无证据时 accept 被拒绝')
await expectThrow(() => call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A1', evidenceKind: 'npc', evidence: '特纳答应了' }, exec), '涉及调查员/玩家', 'NPC 证据不能作为玩家约定的依据')
await expectThrow(() => call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A1', evidenceKind: 'player', evidence: '没人反对' }, exec), '不是玩家明确答应的原话', '“没人反对”不算玩家答应的证据')
await expectThrow(() => call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A1', evidenceKind: 'player', evidence: '   ' }, exec), '拒绝把', 'player 证据为空时被拒绝')
r = await call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A1', evidenceKind: 'player', evidence: '“好，你带路，我们跟你去小屋。”' }, exec)
check(r.text.includes('已标记为「已接受」') && r.text.includes('已确认协议：A1') && r.text.includes('未答复提议：无'), '玩家原话证据 → A1 已接受')
camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
const a1 = camp.continuity.agreements.find((a) => a.id === 'A1')
check(a1.status === 'accepted' && a1.evidenceKind === 'player' && a1.evidence.includes('你带路') && a1.history.length === 2, 'A1 保存证据、历史记录')
check(a1.parties.join(',') === '调查员,特纳', 'A1 双方保存')

await expectThrow(() => call('coc_agreement', { action: 'reject', campaign: 'cont-test', id: 'A1' }, exec), '不允许把', 'accepted 不能直接 reject')
r = await call('coc_agreement', { action: 'propose', campaign: 'cont-test', parties: ['哈里斯', '特纳'], terms: '分赃', source: '哈里斯' }, exec)
check(r.text.includes('已记录提议 A2'), 'propose 记录 A2')
await expectThrow(() => call('coc_agreement', { action: 'fulfill', campaign: 'cont-test', id: 'A2' }, exec), '不允许把', 'proposed 不能直接 fulfill')
await expectThrow(() => call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A2' }, exec), '确认依据', 'NPC 间约定无依据也不能 accept')
r = await call('coc_agreement', { action: 'accept', campaign: 'cont-test', id: 'A2', evidenceKind: 'npc', evidence: '哈里斯当面答应' }, exec)
check(r.text.includes('已标记为「已接受」'), 'A2 以 NPC 证据接受')

r = await call('coc_agreement', { action: 'fulfill', campaign: 'cont-test', id: 'A1', note: '特纳带到了小屋' }, exec)
check(r.text.includes('已标记为「已履行」'), 'A1 可标记已履行')
check(r.text.includes('已确认协议：A2') && !r.text.includes('已确认协议：A1'), '履行后 A1 不再计入已确认协议（只剩 A2）')
camp = JSON.parse(fs.readFileSync(campFile, 'utf8'))
check(camp.continuity.agreements.find((a) => a.id === 'A1').history.length === 3, 'A1 历史记录 3 条')
await expectThrow(() => call('coc_agreement', { action: 'reject', campaign: 'cont-test', id: 'A1' }, exec), '不允许把', 'fulfilled 终态不能再转换')

r = await call('coc_agreement', { action: 'propose', campaign: 'cont-test', parties: ['调查员', '酒保'], terms: '借船' }, exec)
r = await call('coc_agreement', { action: 'reject', campaign: 'cont-test', id: 'A3' }, exec)
check(r.text.includes('已标记为「已拒绝」'), 'A3 被拒绝')
await expectThrow(() => call('coc_agreement', { action: 'fulfill', campaign: 'cont-test', id: 'A3' }, exec), '不允许把', 'rejected 不能直接 fulfill')
r = await call('coc_agreement', { action: 'list', campaign: 'cont-test' }, exec)
check(r.text.includes('A1') && r.text.includes('A2') && r.text.includes('A3'), 'list 列出全部约定')
r = await call('coc_agreement', { action: 'get', campaign: 'cont-test', id: 'A2' }, exec)
check(r.text.includes('"evidenceKind": "npc"') && r.text.includes('哈里斯当面答应'), 'get 返回单条约定 JSON')

/* ---------- [4] 状态卡确定性、revision、预算 ---------- */
console.log('[4] 状态卡确定性 / revision / 预算')
C.withWorkspace(ws, () => {
  const c = C.getCampaign('cont-test')
  const cardA = CT.statusCard(c)
  const cardB = CT.statusCard(c)
  check(cardA === cardB, '同一状态两次渲染完全一致（确定性）')
  const rev = c.continuity.revision
  check(cardA.includes(`rev ${rev}`), '状态卡头部含 revision')
  check(cardA.includes('自动注入，不是玩家发言') && cardA.includes('与记忆/摘要冲突时以本卡为准'), '状态卡含防提示注入规则句')
  CT.setPresent(c, ['林恩'])
  const cardC = CT.statusCard(c)
  check(cardC !== cardA && cardC.includes(`rev ${rev + 1}`) && !cardC.includes('艾达、特纳'), '状态改变→revision 增加且状态卡文本改变')
  CT.setIssues(c, ['找回失踪的简'])
  check(CT.statusCard(c) === cardC, '相同内容 setIssues 不重复递增')
  const r = CT.brief(c)
  check(r.text.includes('依据：玩家原话「“好，你带路，我们跟你去小屋。”」'), '简报列出协议证据（玩家原话）')
  check(r.text.includes('A1 [已履行]') && r.text.includes('A3 [已拒绝]'), '简报列出已履行/已拒绝约定')
  // 预算：构造超量连续性数据
  const big = {
    campaign: 'big', title: '压力测试', act: '第一幕', scene: '长长长长的场景名'.repeat(4),
    time: { at: '1925-09-12T19:30:00' },
    continuity: {
      revision: 7, present: Array.from({ length: 12 }, (_, i) => `调查员${i}`),
      issues: Array.from({ length: 20 }, (_, i) => `未解决事项${i}需要继续追查`),
      npcs: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`NPC${i}`, { name: `NPC${i}`, attitude: '警惕', facts: [`事实${i}`, '更多事实'], claims: [], notes: '' }])),
      agreements: Array.from({ length: 30 }, (_, i) => ({
        id: `A${i + 1}`, parties: ['调查员', `对方${i}`], terms: `约定条款${i}：带路/保密/交易等`,
        status: i % 3 === 0 ? 'accepted' : i % 3 === 1 ? 'proposed' : 'fulfilled',
        evidenceKind: 'player', evidence: `“玩家答应第${i}条”`, source: '', createdAt: '', updatedAt: '', history: [],
      })),
    },
  }
  const bigCard = CT.statusCard(big, { maxChars: 1000 })
  check(bigCard.length <= 1000, `超量数据下状态卡长度 ${bigCard.length} ≤ 1000`)
  check(bigCard.includes('已确认协议：') && bigCard.includes('未答复提议：'), '超预算时仍保留已确认协议/未答复提议摘要行')
  check(bigCard.includes('完整信息用 coc_brief'), '超预算时仍保留 coc_brief 提示')
  check(CT.statusCard(big).length <= 1000, '默认预算同样 ≤ 1000')
}, 'sess-cont-1')
check(C.withWorkspace(ws, () => C.bindSessionCampaign('x')) === false, '无 sessionId 时 bindSessionCampaign 返回 false')

/* ---------- [5] 自动注入提供者 preset-continuity ---------- */
console.log('[5] preset-continuity 动态上下文提供者')
let captured = null
const fakeCtx = {
  systemPrompt: { context: (section) => { captured = section } },
  workingDirectory: { get: (s) => s?.header?.cwd ?? null },
}
PC.apply(fakeCtx)
check(PC.inject.includes('systemPrompt') && PC.inject.includes('workingDirectory'), 'inject 声明 systemPrompt 与 workingDirectory')
check(captured && captured.name === 'coc7e:continuity' && captured.order === 130 && captured.required === true && captured.interpolate === false, '已注册 coc7e:continuity（order 130 / required / 非插值）')
const live = captured.text({ session, agent: { session } })
check(typeof live === 'string' && live.includes('【CoC 连续性状态卡 · rev '), '按会话 id + 工作区渲染状态卡')
check(live.includes('场景：码头') && live.includes('在场调查员/同行者：林恩'), '注入文本反映最新场景与在场名单')
check(live.length <= 1000, '注入文本 ≤ 1000 字符')
check(captured.text({ session: { id: 'unknown-session', header: { cwd: ws } } }) === '', '未绑定的会话返回空字符串（不注入）')
check(captured.text({ session: { id: 'sess-cont-1', header: { cwd: path.join(tmpHome, 'nowhere') } } }) === '', '无绑定的工作区返回空字符串')
const throwingCtx = { systemPrompt: { context: (s) => { captured = s } }, workingDirectory: { get: () => { throw new Error('boom') } } }
PC.apply(throwingCtx)
check(captured.text({ session, agent: { session } }) === '', '工作目录服务抛错时安全返回空字符串')

// 没有连续性记录的战役不注入
C.withWorkspace(ws, () => C.saveCampaign({ campaign: 'plain', acts: [], scene: '旧场景', events: [], flags: {}, clues: [] }), 'sess-plain')
check(C.campaignForSession(ws, 'sess-plain') === 'plain', 'saveCampaign 自动写入会话绑定')
check(captured.text({ session: { id: 'sess-plain', header: { cwd: ws } } }) === '', '没有 continuity 的战役不注入')

/* ---------- [6] 无会话（宿主/离线）行为 ---------- */
console.log('[6] 无会话调用与未知 action')
r = await call('coc_brief', { campaign: 'offline-cont' })
check(r.text.includes('【战役简报】offline-cont'), '无会话调用 coc_brief 使用 profile-data 战役')
await expectThrow(() => call('coc_npc', { action: 'bogus', campaign: 'cont-test' }, exec), '未知 action', 'coc_npc 未知 action 抛错')
await expectThrow(() => call('coc_agreement', { action: 'bogus', campaign: 'cont-test' }, exec), '未知 action', 'coc_agreement 未知 action 抛错')
const rm = JSON.parse(fs.readFileSync(campFile, 'utf8'))
check(rm.continuity.agreements.length === 3, '离线/异常调用后约定数量未被破坏')

console.log(failures ? `\nFAILED: ${failures} 项未通过` : '\nCONTINUITY_TEST_OK')
process.exit(failures ? 1 : 0)
