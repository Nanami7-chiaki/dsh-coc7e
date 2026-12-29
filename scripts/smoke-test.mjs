// smoke-test.mjs — 不启动 DSH，用假 ctx 验证工具注册与核心行为（含可选 PDF 导入）。
// 自动使用临时 DSH_HOME，不写入真实用户数据。用法：node scripts/smoke-test.mjs [pdf]
import fs from 'node:fs'
import path from 'node:path'
import { useTempHome, removeTempHome, startTools, optionalPdf } from './test-harness.mjs'

const tmpHome = useTempHome('smoke')
const { C, names, call } = await startTools()
const pdf = optionalPdf()
console.log('registered:', names.join(', '))

try {
  const roll = await call('coc_roll', { expr: '1d6+2', label: '测试' })
  console.log('[coc_roll]', (roll?.text ?? JSON.stringify(roll)).slice(0, 400))
  if (!roll?.text) throw new Error('coc_roll 没有返回文本')

  const sheet = await call('coc_sheet', { action: 'list' })
  console.log('[coc_sheet]', (sheet?.text ?? JSON.stringify(sheet)).slice(0, 400))
  if (!sheet?.text) throw new Error('coc_sheet list 没有返回文本')

  const imported = await call('coc_import_module', { title: '文本模组测试', text: '# 第一幕：码头\n\n# 第二幕：灯塔\n\n正文。' })
  console.log('[coc_import_module]', (imported?.text ?? '').slice(0, 400))
  if (!C.listModules().some((m) => m.id === '文本模组测试')) throw new Error('导入后 listModules 找不到模组')

  if (pdf) {
    const t0 = Date.now()
    const v = await call('coc_import_pdf', { file: pdf, title: '' })
    console.log(`pdf import: ${Date.now() - t0}ms`)
    const mods = C.listModules()
    const m = mods.find((x) => x.sourceKind === 'pdf') || mods[0]
    console.log('top module:', m.id, m.title, 'pages=' + m.pages, 'kind=' + m.sourceKind, 'acts=' + (m.acts?.length ?? 0))
    console.log('source.pdf exists:', fs.existsSync(path.join(C.DIRS.modules, m.id, 'source.pdf')))
    await call('coc_module', { action: 'outline', id: m.id })
    await call('coc_module', { action: 'pages', id: m.id, pageFrom: 3, pageTo: 3 })
    await call('coc_module', { action: 'search', id: m.id, query: '作者' })
    await call('coc_module', { action: 'split', id: m.id, pagesPerPart: 20, force: true })
    await call('coc_module', { action: 'readPart', id: m.id, part: 'part-02' })
    await call('coc_module', { action: 'write', id: m.id, name: 'act-01.card', text: '# 第一幕卡片\n\n- 场景：码头\n- 线索：灯塔钥匙' })
    console.log('notes listed:', JSON.stringify(C.listNotes(m.id)))
    console.log('parts listed:', JSON.stringify(C.listParts(m.id).map((p) => p.id)))
    if (v?.scanned) console.log('WARN scanned pdf')
  } else {
    console.log('  skip - 未提供测试 PDF（第二个参数或 COC7E_TEST_PDF），跳过 PDF 导入分支')
  }
  console.log('dataDir:', C.DATA)
  console.log('SMOKE_TEST_OK')
} catch (err) {
  console.error('SMOKE_TEST_FAILED:', err?.stack || err)
  process.exitCode = 1
} finally {
  removeTempHome(tmpHome)
}
