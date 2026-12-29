// api-test.mjs — 不启动 DSH，用假 webServer 起一个本地 HTTP 服务，验证 /coc7e/api 的
// JSON 分支与原生 PDF 上传分支。自动使用临时 DSH_HOME；PDF 分支可选（参数或 COC7E_TEST_PDF）。
// 用法：node scripts/api-test.mjs [pdf]
import fs from 'node:fs'
import { useTempHome, removeTempHome, startApi, optionalPdf, createChecker } from './test-harness.mjs'

const tmpHome = useTempHome('api')
const chk = createChecker('API')
const { C, post, close } = await startApi()
const pdf = optionalPdf()

try {
  const st = await post('state', JSON.stringify({ op: 'state' }))
  console.log('state:', st.status, 'modules=' + st.json.data?.modules?.length, 'active=' + (st.json.data?.active?.name ?? '-'))
  chk.check(st.status === 200 && st.json.ok === true, 'state 返回 200 ok')
  chk.check(st.json.data?.version === C.VERSION, 'state.version 与 C.VERSION 一致')
  chk.check(Array.isArray(st.json.data?.modules), 'state.modules 是数组')

  const imp = await post('modules.import', JSON.stringify({ op: 'modules.import', title: 'HTTP 导入测试', text: '# 第一幕：码头\n\n正文一段。', splitMode: 'none' }))
  console.log('modules.import:', imp.status, JSON.stringify({ ok: imp.json.ok, id: imp.json.data?.id, err: imp.json.error }))
  chk.check(imp.status === 200 && imp.json.ok === true, 'modules.import 返回 200 ok')
  if (imp.json.data?.id) {
    const got = await post('modules.get', JSON.stringify({ op: 'modules.get', id: imp.json.data.id }))
    chk.check(got.json.ok === true && (got.json.data?.text ?? '').includes('正文一段'), 'modules.get 能读回导入的正文')
  }

  if (pdf) {
    const buf = fs.readFileSync(pdf)
    const up = await post('modules.importPdf', buf, {
      raw: true,
      value: { 'content-type': 'application/pdf', 'x-module-title': encodeURIComponent('HTTP 上传测试') },
    })
    console.log('pdf upload:', up.status, JSON.stringify({ ok: up.json.ok, id: up.json.data?.id, pages: up.json.data?.pages, chars: up.json.data?.chars, err: up.json.error }))
    chk.check(up.status === 200 && up.json.ok === true, 'PDF 上传返回 200 ok')
    const m = up.json.data
    if (m?.id) {
      const outline = await post('modules.get', JSON.stringify({ op: 'modules.get', id: m.id }))
      console.log('modules.get:', outline.status, 'textLength=' + (outline.json.data?.text?.length ?? 0))
      chk.check(outline.json.ok === true && (outline.json.data?.text?.length ?? 0) > 0, '上传的 PDF 模组可读取正文')
    }
  } else {
    console.log('  skip - 未提供测试 PDF（第二个参数或 COC7E_TEST_PDF），跳过原生 PDF 上传分支')
  }

  const unknown = await post('nope', JSON.stringify({ op: 'nope' }))
  chk.check(unknown.status >= 400 || unknown.json.ok === false, '未知操作返回错误')
  console.log('dataDir:', C.DATA)
} catch (err) {
  chk.check(false, `未捕获错误：${err?.message ?? err}`)
} finally {
  await close()
  removeTempHome(tmpHome)
  chk.finish()
}
