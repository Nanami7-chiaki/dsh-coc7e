#!/usr/bin/env node
// check.mjs — 轻量静态检查：语法、实现文件自检、cordis.patch.yml 同步、工具表与 README 一致性、安装清单。
// 用法：node scripts/check.mjs（不安装、不改文件；退出码 0/1）
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { PKG, IMPL_FILES, COPY_ITEMS, checkPatch } from './install.mjs'

let failures = 0
function record(name, ok, detail = '') {
  console.log(`${ok ? 'ok  ' : 'FAIL'} - ${name}${detail ? '：' + detail : ''}`)
  if (!ok) failures++
}

// [1] 语法检查
const targets = [
  ...fs.readdirSync(path.join(PKG, 'lib')).filter((f) => f.endsWith('.js')).map((f) => 'lib/' + f),
  ...fs.readdirSync(path.join(PKG, 'scripts')).filter((f) => f.endsWith('.mjs')).map((f) => 'scripts/' + f),
]
const syntax = []
for (const rel of targets) {
  // 用临时文件收集输出，避免带管道的子进程在受限沙箱里 EPERM（stdio:'pipe' 被禁时仍可运行）
  const logFile = path.join(os.tmpdir(), `coc7e-check-${process.pid}-${syntax.length}.log`)
  const fd = fs.openSync(logFile, 'w')
  let r
  try {
    r = spawnSync(process.execPath, ['--check', path.join(PKG, rel)], { stdio: ['ignore', fd, fd], windowsHide: true, timeout: 60000 })
  } finally {
    fs.closeSync(fd)
  }
  if (r.error || r.status !== 0) {
    let out = ''
    try { out = fs.readFileSync(logFile, 'utf8') } catch {}
    try { fs.rmSync(logFile, { force: true }) } catch {}
    syntax.push(`${rel}: ${(r.error?.message || out || '').trim().split('\n').slice(-2).join(' ')}`)
  } else {
    try { fs.rmSync(logFile, { force: true }) } catch {}
  }
}
record(`node --check（${targets.length} 个文件）`, syntax.length === 0, syntax.join('；'))

// [2] 实现文件不得 import 宿主私有包
const badImports = []
for (const rel of IMPL_FILES) {
  const text = fs.readFileSync(path.join(PKG, rel), 'utf8')
  const hits = [...text.matchAll(/(?:from\s+|import\s*\(\s*)['"]@deepseek-ai\/[^'"]+/g)].map((m) => m[0])
  if (hits.length) badImports.push(`${rel}: ${hits.join(', ')}`)
}
record('实现文件不依赖 @deepseek-ai/* 私有包', badImports.length === 0, badImports.join('；'))

// [3] cordis.patch.yml 与 prompts/（keeper.md / spec.md）同步
const patch = checkPatch()
record('cordis.patch.yml 与 prompts/ 同步', patch.ok, patch.ok ? '' : '运行 node scripts/install.mjs --write-patch 重新生成')

// [4] 安装清单包含 data
record('安装复制清单包含 data（规则数据表/知识库）', COPY_ITEMS.includes('data'), COPY_ITEMS.join(', '))

// [5] package.json 字段
const pkg = JSON.parse(fs.readFileSync(path.join(PKG, 'package.json'), 'utf8'))
record('package.json 版本号非空且有 scripts.test/check', !!pkg.version && !!pkg.scripts?.test && !!pkg.scripts?.check, `v${pkg.version}，test=${pkg.scripts?.test}，check=${pkg.scripts?.check}`)
record('package.json files 含 lib/prompts/data', ['lib', 'prompts', 'data'].every((x) => (pkg.files || []).includes(x)), JSON.stringify(pkg.files))

// [6] 工具清单与 README 工具表一致（动态注册，仅用临时 DSH_HOME）
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'coc7e-check-'))
process.env.DSH_HOME = home
try {
  const I = await import('../lib/index.js')
  const tools = new Map()
  I.registerTools({
    tools: { register: (def) => { tools.set(def.name, def) } },
    webServer: { register: () => {} },
    effect: () => {},
    connection: { requestRejection: () => undefined },
  })
  const readme = fs.readFileSync(path.join(PKG, 'README.md'), 'utf8')
  const missing = [...tools.keys()].filter((n) => !readme.includes('| `' + n + '` |'))
  record(`README 工具表覆盖全部 ${tools.size} 个工具`, missing.length === 0, missing.join(', '))
} catch (err) {
  record('动态注册工具并核对 README', false, err?.message ?? String(err))
}

// [7] 内置数据文件存在
const dataFiles = [
  'data/tables/skills.json', 'data/tables/occupations.json', 'data/tables/weapons.json', 'data/tables/equipment.json',
  'data/tables/vehicles.json', 'data/tables/madness.json',
  'data/lore/books.json', 'data/lore/spells.json', 'data/lore/artifacts.json', 'data/lore/creatures.json', 'data/lore/gods.json',
]
const missingData = dataFiles.filter((f) => !fs.existsSync(path.join(PKG, f)))
record('内置数据文件齐全（rules/lore）', missingData.length === 0, missingData.join(', '))

try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }

console.log(failures ? `\nCHECK_FAILED（${failures} 项）` : '\nCHECK_OK')
process.exitCode = failures ? 1 : 0
