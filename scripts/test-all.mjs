#!/usr/bin/env node
// test-all.mjs — 依次运行 scripts/ 下全部 *-test.mjs（每个测试获得独立临时 DSH_HOME）。
// 用法：node scripts/test-all.mjs [名称片段...]；可选环境变量 COC7E_TEST_PDF 提供真实 PDF 以启用可选 PDF 分支。
// 退出码：0 全部通过（跳过计为 skip）；1 有失败。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const scriptsDir = path.join(root, 'scripts')
const filters = process.argv.slice(2).filter((a) => !a.startsWith('-'))
const all = fs.readdirSync(scriptsDir).filter((f) => f.endsWith('-test.mjs')).sort()
const tests = filters.length ? all.filter((f) => filters.some((a) => f.includes(a))) : all
if (!tests.length) {
  console.error('没有匹配的测试脚本。可用：' + all.join(', '))
  process.exit(1)
}

const baseHome = fs.mkdtempSync(path.join(os.tmpdir(), 'coc7e-testall-'))
const passed = []
const skipped = []
const failed = []
const t0 = Date.now()
console.log(`运行 ${tests.length} 个测试（${all.length} 个可用）...`)

for (const t of tests) {
  const home = path.join(baseHome, t.replace(/\.mjs$/, ''))
  fs.mkdirSync(home, { recursive: true })
  const started = Date.now()
  // 输出写到临时文件而不是管道：受限沙箱里 child_process 的 pipe stdio 会 EPERM
  const logFile = path.join(baseHome, t + '.log')
  const fd = fs.openSync(logFile, 'w')
  const opts = {
    cwd: root,
    env: { ...process.env, DSH_HOME: home },
    stdio: ['ignore', fd, fd],
    timeout: 300000,
    windowsHide: true,
  }
  let r
  try {
    r = spawnSync(process.execPath, [path.join(scriptsDir, t)], opts)
  } finally {
    fs.closeSync(fd)
  }
  if (r.error?.code === 'ETIMEDOUT') r = { ...r, status: 124 }
  const ms = Date.now() - started
  let out = ''
  try { out = fs.readFileSync(logFile, 'utf8') } catch {}
  if (r.error?.code === 'ETIMEDOUT') out += '\n测试超时（300 秒）'
  else if (r.error) out += `\nspawn 错误：${r.error.message}`
  if (r.status === 42) {
    const skipLine = out.split('\n').filter((l) => l.includes('skip -')).pop() || '跳过'
    skipped.push(t)
    console.log(`SKIP  ${t}  (${ms}ms)  ${skipLine.trim()}`)
  } else if (r.status === 0) {
    passed.push(t)
    console.log(`PASS  ${t}  (${ms}ms)`)
  } else {
    failed.push({ t, code: r.status, signal: r.signal, out })
    console.log(`FAIL  ${t}  (exit ${r.status}${r.signal ? ' signal ' + r.signal : ''}, ${ms}ms)`)
  }
}

try { fs.rmSync(baseHome, { recursive: true, force: true }) } catch { /* ignore */ }

if (failed.length) {
  console.log('\n===== 失败详情 =====')
  for (const f of failed) {
    console.log(`\n----- ${f.t} (exit ${f.code}) -----`)
    const lines = f.out.trimEnd().split('\n')
    console.log(lines.slice(-25).join('\n'))
  }
}
console.log(`\n结果：${passed.length} 通过，${skipped.length} 跳过，${failed.length} 失败，共 ${tests.length} 个，用时 ${((Date.now() - t0) / 1000).toFixed(1)}s`)
if (skipped.length) console.log('跳过：' + skipped.join(', '))
if (failed.length) {
  console.log('TEST_ALL_FAILED')
  process.exit(1)
}
console.log('TEST_ALL_OK')
