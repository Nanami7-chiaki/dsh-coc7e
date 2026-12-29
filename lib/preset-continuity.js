// preset-continuity.js — 守秘人预设专用：把当前战役的「连续性状态卡」动态注入每轮上下文。
//
// 通过 DSH 的 systemPrompt.context 注册动态上下文段（name: coc7e:continuity）：
// - 每轮组上下文时读取本会话绑定的战役（<工作区>/.coc7e/session-campaigns.json），
//   渲染 continuity.statusCard(camp)；状态改变 → revision 变 → 状态卡文本变 →
//   DSH 的 runtime-context 快照视为新版本，在下一轮替换旧快照（bili 的 durable 保护
//   会让最新的 runtime-context 快照免于折叠）。
// - 只挂在「守秘人」预设里（install.mjs 生成 cordis.patch.yml 时给 keeper preset 添加本行）。
import * as C from './core.js'
import * as CT from './continuity.js'

export const name = 'coc7e-continuity'

export const inject = ['systemPrompt', 'workingDirectory']

function cardFor(ctx, context) {
  try {
    const session = context?.session ?? context?.agent?.session
    const sid = session?.id
    if (!session || !sid) return ''
    const wd = ctx?.workingDirectory
    const cwd = wd && typeof wd.get === 'function' ? wd.get(session) : session.header?.cwd
    if (!cwd) return ''
    const campaign = C.campaignForSession(cwd, String(sid))
    if (!campaign) return ''
    const camp = C.withWorkspace(cwd, () => C.getCampaign(campaign), String(sid))
    if (!camp || !camp.continuity) return '' // 没有开始连续性记录（未用 init/brief/协议工具）时不注入，避免噪音
    return CT.statusCard(camp, { maxChars: 1000 })
  } catch {
    return ''
  }
}

export function apply(ctx) {
  ctx.systemPrompt.context({
    name: 'coc7e:continuity',
    order: 130,
    required: true,
    interpolate: false,
    text: (context) => cardFor(ctx, context),
  })
}
