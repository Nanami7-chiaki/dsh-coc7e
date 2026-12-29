// preset-entry.js — 「克苏鲁的呼唤 · 守秘人」模式内部挂载的插件半。
//
// 由 profile 补丁里 preset 的 plugins 列表引用（绝对路径），因此只在该模式
// 的会话作用域里激活：注册全部 coc_* 工具（以 registerTools 返回清单为准）。宿主半（lib/index.js）只负责
// 侧边栏设置页的 HTTP API。
//
// 另外写两个探针文件，便于排查“模式里到底有没有加载”：
//   profile-data/coc7e/preset-boot.log  每次挂载追加一行 JSON（只保留最近 200 行）
//   profile-data/coc7e/preset-status.json 最近一次挂载的工具清单
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'
import { registerTools } from './index.js'

export const name = 'coc7e-preset'

export const inject = ['tools', 'workingDirectory']

function scopeInfo(ctx) {
  const out = {}
  try {
    const s = ctx?.scope
    out.scopeType = typeof s
    if (s && typeof s === 'object') {
      for (const k of ['name', 'id', 'label', 'key']) if (s[k] !== undefined) out[k] = String(s[k])
    }
  } catch {}
  return out
}

const BOOT_LOG_MAX_LINES = 200

function appendBootLog(line) {
  const file = path.join(C.DATA, 'preset-boot.log')
  try {
    let lines = []
    try { lines = fs.readFileSync(file, 'utf8').split('\n').filter(Boolean) } catch {}
    lines.push(line)
    fs.writeFileSync(file, lines.slice(-BOOT_LOG_MAX_LINES).join('\n') + '\n')
  } catch {}
}

export function apply(ctx) {
  let tools = []
  let error
  try {
    C.ensureDirs()
    tools = registerTools(ctx)
  } catch (err) {
    error = err?.message ?? String(err)
    throw err
  } finally {
    const rec = { at: new Date().toISOString(), version: C.VERSION, pid: process.pid, tools, error, ...scopeInfo(ctx) }
    try {
      appendBootLog(JSON.stringify(rec))
    } catch {}
    try {
      C.writeJson(path.join(C.DATA, 'preset-status.json'), rec)
    } catch {}
  }
}
