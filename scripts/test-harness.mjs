// test-harness.mjs — 共享测试脚手架：临时 DSH_HOME、断言、可控骰子队列、假 ctx 工具装载、本地 HTTP API。
// 用法：在脚本最顶部（任何 ../lib/*.js 动态导入之前）调用 useTempHome，避免写入真实 profile-data。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'

/** 为本次测试创建独立 DSH_HOME（必须在导入 lib/core.js 之前调用）。返回目录，测试结束用 removeTempHome 清理。 */
export function useTempHome(tag = 'test') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), `coc7e-${tag}-`))
  process.env.DSH_HOME = dir
  return dir
}

export function removeTempHome(dir) {
  if (!dir) return
  try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
}

/** 断言计数器：check 即时打印，finish 汇总并设置退出码。 */
export function createChecker(label) {
  let passed = 0
  const failures = []
  const check = (cond, msg) => {
    if (cond) { passed++; console.log(`  ok - ${msg}`) } else { failures.push(msg); console.error(`  FAIL - ${msg}`) }
  }
  const expectThrow = async (fn, needle, msg) => {
    let err = null
    try { await fn() } catch (e) { err = e }
    check(!!err, msg)
    if (err && needle) check(String(err?.message ?? err).includes(needle), `${msg} → 提示包含「${needle}」`)
    return err
  }
  const finish = (extra = '') => {
    console.log(`\n${label}: ${passed} 通过，${failures.length} 失败${extra ? '（' + extra + '）' : ''}`)
    if (failures.length) {
      for (const f of failures) console.log('  - ' + f)
      process.exitCode = 1
      console.log(label + '_FAILED')
      return false
    }
    console.log(label + '_OK')
    return true
  }
  return { check, expectThrow, finish, get passed() { return passed }, get failures() { return failures.slice() } }
}

/** 可控骰子队列：安装后 Math.random 从队列取值；队列耗尽会抛出明确错误。 */
export function diceQueue() {
  const realRandom = Math.random
  const queue = []
  const rndDie = (n, v) => (v - 1 + 0.5) / n
  const pushDie = (n, v) => { queue.push(rndDie(n, v)) }
  const pushDice = (n, ...vals) => { for (const v of vals) pushDie(n, v) }
  // 普通 1D100（无奖励/惩罚）：先个位骰、再十位骰，各为 1D10。
  const pushD100 = (roll) => {
    const r = Math.max(1, Math.min(100, Number(roll) || 1))
    const tens = Math.floor(r / 10) % 10
    const units = r % 10
    pushDie(10, units === 0 ? 10 : units)
    pushDie(10, tens === 0 ? 10 : tens)
  }
  const drain = () => { const n = queue.length; queue.length = 0; return n }
  const size = () => queue.length
  const restore = () => { Math.random = realRandom }
  Math.random = () => {
    if (!queue.length) throw new Error('随机数队列为空：测试缺少预设骰值')
    return queue.shift()
  }
  return { pushDie, pushDice, pushD100, drain, size, restore, realRandom }
}

/** 用假 ctx 装载全部 coc_* 工具（需先设置 DSH_HOME）。返回 call(name,args,exec) 与工具表。 */
export async function startTools(extraCtx = {}) {
  const C = await import('../lib/core.js')
  const I = await import('../lib/index.js')
  const tools = new Map()
  const ctx = {
    tools: { register: (def) => { tools.set(def.name, def) } },
    webServer: { register: () => {} },
    effect: () => {},
    connection: { requestRejection: () => undefined },
    ...extraCtx,
  }
  const names = I.registerTools(ctx)
  const call = async (name, args = {}, exec = {}) => {
    const def = tools.get(name)
    if (!def) throw new Error('missing tool ' + name)
    return await def.execute(args, exec)
  }
  return { C, I, tools, names, call, ctx }
}

/** 启动一个仅测试用的本地 HTTP 服务，把 /coc7e/api 挂到假 ctx 上（需先设置 DSH_HOME）。 */
export async function startApi(extraCtx = {}) {
  const C = await import('../lib/core.js')
  const I = await import('../lib/index.js')
  let route = null
  const ctx = {
    effect: (fn) => { fn() },
    webServer: { register: (r) => { route = r } },
    connection: { requestRejection: () => undefined },
    ...extraCtx,
  }
  I.apply(ctx)
  if (!route) throw new Error('route not registered')
  const server = http.createServer((req, res) => route.handler(req, res))
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  const base = `http://127.0.0.1:${server.address().port}/coc7e/api`
  async function post(op, body, headers = {}) {
    const res = await fetch(base + (headers.raw ? `?op=${op}` : ''), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers.value },
      body,
    })
    return { status: res.status, json: await res.json() }
  }
  async function close() { await new Promise((r) => server.close(r)) }
  return { C, I, route, post, close, base }
}

/** 解析可选 PDF 路径：优先命令行参数，其次环境变量 COC7E_TEST_PDF；不存在返回 null。 */
export function optionalPdf(argv = process.argv) {
  const p = argv[2] || process.env.COC7E_TEST_PDF || ''
  return p && fs.existsSync(p) ? p : null
}
