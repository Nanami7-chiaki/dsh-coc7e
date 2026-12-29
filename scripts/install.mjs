// install.mjs — 把 coc7e-dsh 插件装机到 DSH desktop profile。
//
//   node scripts/install.mjs              安装（复制 + 重写 profile 补丁块）
//   node scripts/install.mjs --uninstall  卸载（删包 + 删补丁块）
//   node scripts/install.mjs --write-patch 由 prompts/ 重新生成仓库内 cordis.patch.yml
//   node scripts/install.mjs --check-patch 校验仓库内 cordis.patch.yml 与 prompts/ 是否同步
//
// 说明：profile 目录在工作区外，写入需要 danger-full-access。
// 守秘人模式的 persona 提示词在安装时从 prompts/keeper.md 内联进补丁，
// 不依赖 !!js 求值，避免补丁方言差异。
// 本文件也可被脚本 import（buildBlock / checkPatch / COPY_ITEMS / IMPL_FILES），不会触发安装副作用。
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

export const PKG = dirname(dirname(fileURLToPath(import.meta.url)))
export const PKG_NAME = 'dsh-coc7e'
export const PROFILE = join(homedir(), '.dsh', 'profiles', 'desktop')
export const DEST = join(PROFILE, 'node_modules', PKG_NAME)
export const PATCH = join(PROFILE, 'cordis.patch.yml')
export const START = '# coc7e:start'
export const END = '# coc7e:end'

// 随包分发的内容（data 是 coc_lore / coc_tables 等开箱即用的数据表，必须随包复制）
export const COPY_ITEMS = ['package.json', 'cordis.patch.yml', 'lib', 'prompts', 'sheets', 'modules', 'data', 'vendor', 'locale', 'icon.svg', 'README.md']
// 静态自检：实现文件不得依赖宿主私有包（profile 下没有 @deepseek-ai/dsh-tools 等）
export const IMPL_FILES = ['lib/index.js', 'lib/preset-entry.js', 'lib/core.js', 'lib/pdf.js', 'lib/maps.js', 'lib/mapper.js', 'lib/continuity.js', 'lib/preset-continuity.js']

export function stripBlock(text) {
  const re = new RegExp(`${START.replace('#', '\\#')}[\\s\\S]*?${END}\\n?`)
  return text.replace(re, '').replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}

export function buildBlock() {
  const indent = (text) => text.trimEnd().split('\n').map((line) => (line.length ? '                ' + line : '')).join('\n')
  const preset = ({ rowId, presetId, name, description, order, personaFile, continuity = false }) => {
    const persona = indent(readFileSync(join(PKG, 'prompts', personaFile), 'utf8'))
    const continuityRow = continuity ? `          - id: coc7e-continuity\n            name: ${PKG_NAME}/preset-continuity\n` : ''
    return `    - id: ${rowId}
      name: '@deepseek-ai/dsh-agent-preset'
      config:
        id: ${presetId}
        name: ${name}
        description: ${description}
        order: ${order}
        plugins:
          - id: persona
            name: '@deepseek-ai/dsh-persona'
            config:
              prefix: |
${persona}
          - id: time-context
            name: '@deepseek-ai/dsh-time-context'
          - id: coc7e-tools
            name: ${PKG_NAME}/preset-entry
${continuityRow}          - id: compaction
            name: cordis:group
            group: true
            isolate:
              compaction: true
              toolResultPruner: true
            config:
              - id: compaction-basic
                name: '@deepseek-ai/dsh-compaction-basic'
              - id: command-compact
                name: '@deepseek-ai/dsh-command-compact'
              - id: tool-result-pruner
                name: '@deepseek-ai/dsh-compaction-tool-result-pruner'
                config:
                  thresholdChars: 8192
                  headChars: 4096
                  tailChars: 1024
`
  }
  const presets = [
    preset({
      rowId: 'preset-coc7e-keeper',
      presetId: 'coc7e-keeper',
      name: '克苏鲁的呼唤 · 守秘人',
      description: 'AI 当 KP，带你以调查员身份进入克苏鲁神话的世界；开新对话时选择这个模式即可开始跑团。',
      order: 5,
      personaFile: 'keeper.md',
      continuity: true,
    }),
  ]
  if (existsSync(join(PKG, 'prompts', 'spec.md'))) {
    presets.push(preset({
      rowId: 'preset-coc7e-spec',
      presetId: 'coc7e-spec',
      name: '克苏鲁的呼唤 · 剧情模式（spec）',
      description: 'AI 当剧情审查编辑，逐卷审阅本地模组整理稿、对照原文修订并生成审查报告；也用于讨论模组结构与剧情。',
      order: 6,
      personaFile: 'spec.md',
    }))
  }
  return `${START}
# 由 scripts/install.mjs 生成：插件本体 +「克苏鲁的呼唤 · 守秘人」与「克苏鲁的呼唤 · 剧情模式（spec）」两个对话模式
- insert:
    - id: coc7e
      name: ${PKG_NAME}
${presets.join('')}${END}
`
}

/** 仓库内 cordis.patch.yml 是否与 prompts/ 当前内容一致 */
export function checkPatch() {
  const file = join(PKG, 'cordis.patch.yml')
  const have = existsSync(file) ? readFileSync(file, 'utf8') : ''
  return { ok: have === buildBlock(), file }
}

function main(argv = process.argv) {
  const uninstall = argv.includes('--uninstall')
  const writePatch = argv.includes('--write-patch')
  const checkOnly = argv.includes('--check-patch')

  if (checkOnly) {
    const r = checkPatch()
    if (!r.ok) {
      console.error('cordis.patch.yml 与 prompts/ 不同步。请运行：node scripts/install.mjs --write-patch')
      return 1
    }
    console.log('cordis.patch.yml 与 prompts/ 同步。')
    return 0
  }

  if (writePatch) {
    writeFileSync(join(PKG, 'cordis.patch.yml'), buildBlock())
    console.log('已生成：', join(PKG, 'cordis.patch.yml'))
    return 0
  }

  if (uninstall) {
    rmSync(DEST, { recursive: true, force: true })
    if (existsSync(PATCH)) writeFileSync(PATCH, stripBlock(readFileSync(PATCH, 'utf8')))
    console.log('已卸载：', DEST)
    console.log('请重启 DSH 生效。')
    return 0
  }

  // 1) 复制包
  mkdirSync(dirname(DEST), { recursive: true })
  rmSync(DEST, { recursive: true, force: true })
  for (const item of COPY_ITEMS) {
    const from = join(PKG, item)
    if (!existsSync(from)) continue
    cpSync(from, join(DEST, item), { recursive: true })
  }

  // 2) 重写 profile 补丁块
  const before = existsSync(PATCH) ? readFileSync(PATCH, 'utf8') : ''
  writeFileSync(PATCH, stripBlock(before) + '\n' + buildBlock())

  // 3) 静态自检：实现文件不得依赖宿主私有包
  let failed = false
  for (const rel of IMPL_FILES) {
    const impl = readFileSync(join(DEST, rel), 'utf8')
    const bad = [...impl.matchAll(/from\s+['"]@deepseek-ai\/[^'"]+/g)].map((m) => m[0])
    if (bad.length) {
      console.error(`安装失败：${rel} 仍引用宿主私有包：`, bad.join(', '))
      failed = true
    }
  }

  const statusPath = join(homedir(), '.dsh', 'profile-data', 'coc7e', 'status.json')
  console.log('已安装到：', DEST)
  console.log('补丁块已写入：', PATCH)
  console.log('重启 DSH 后，用下面的文件确认插件是否加载：', statusPath)
  return failed ? 1 : 0
}

const isMain = process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url
if (isMain) process.exitCode = main(process.argv)
