// pdf.js — PDF 模组导入：用内置的 unpdf（基于 pdf.js）提取文字层，
// 再交给 core.importModule 存成普通模组目录（module.md + module.json + source.pdf）。
//
// unpdf 是 vendor 进来的（vendor/unpdf，MIT + Apache-2.0），不依赖网络安装，
// 也不依赖宿主进程里的任何 npm 包；所以宿主半和预设半用同一份实现。
import fs from 'node:fs'
import path from 'node:path'
import * as C from './core.js'

let unpdfModule
async function loadUnpdf() {
  if (!unpdfModule) unpdfModule = await import('../vendor/unpdf/dist/index.mjs')
  return unpdfModule
}

/** 提取 PDF 每一页的文字。mergePages:false 保留页边界，方便按页定位线索。 */
export async function extractPdf(buffer) {
  const { extractText, getDocumentProxy } = await loadUnpdf()
  const doc = await getDocumentProxy(new Uint8Array(buffer))
  let info = {}
  try {
    const meta = await doc.getMetadata()
    info = meta?.info ?? {}
  } catch {
    info = {}
  }
  const { totalPages, text } = await extractText(doc, { mergePages: false })
  const pages = (Array.isArray(text) ? text : [text]).map((s) => String(s ?? '').replace(/\r\n?/g, '\n'))
  const chars = pages.join('').replace(/\s+/g, '').length
  const scanned = totalPages > 0 && chars < totalPages * 12
  return { pages, totalPages, chars, scanned, info }
}

/** 用 PDF 文字层生成模组 markdown：标题 + 每页一节，页码保留。 */
export function pagesToMarkdown(title, pages) {
  const out = [
    `# ${title}`,
    '',
    `> 由 PDF 自动提取，共 ${pages.length} 页；按页保留原始顺序，页码可用于定位线索。`,
    '',
  ]
  pages.forEach((p, i) => {
    const body = String(p).replace(/\r/g, '').trim()
    out.push(`## 第 ${i + 1} 页`, '', body || '（本页没有文字层，可能是插图或扫描页）', '')
  })
  return out.join('\n')
}

function metaTitle(info) {
  const t = typeof info?.Title === 'string' ? info.Title.trim() : ''
  return t && t.length <= 120 ? t : ''
}

/**
 * 导入一个 PDF（Buffer）。
 * opts.title 优先，其次 PDF 元数据标题，最后 fallbackTitle/「未命名模组」。
 * 返回 { id, title, acts, pages, chars, scanned, preview }。
 */
export async function importPdfBuffer(buffer, opts = {}) {
  if (!buffer || !buffer.length) throw new Error('PDF 文件为空')
  const ext = await extractPdf(buffer)
  if (!ext.totalPages) throw new Error('PDF 没有可读取的页面')
  const title =
    String(opts.title ?? '').trim() ||
    metaTitle(ext.info) ||
    String(opts.fallbackTitle ?? '').trim() ||
    '未命名模组'
  const text = pagesToMarkdown(title, ext.pages)
  const r = C.importModule({
    title,
    text,
    id: opts.id,
    system: opts.system || 'coc7e',
    source: { kind: 'pdf', pages: ext.totalPages, chars: ext.chars, bytes: buffer.length },
    // 切分（AI 精读 / 固定规则）由调用方在导入后统一处理，这里只负责写入模组
    autoSplit: opts.autoSplit === true,
    pagesPerPart: opts.pagesPerPart,
    charsPerPart: opts.charsPerPart,
  })
  if (opts.keepSource !== false) {
    try {
      fs.writeFileSync(path.join(C.DIRS.modules, r.id, 'source.pdf'), buffer)
    } catch {
      // 原 PDF 存不下不致命，模组文字已经入库
    }
  }
  return { ...r, pages: ext.totalPages, chars: ext.chars, scanned: ext.scanned, preview: text.slice(0, 500) }
}

/** 从磁盘路径导入 PDF；路径可以是绝对路径或 ~/.dsh/profile-data/coc7e 下的相对路径。 */
export async function importPdfFile(filePath, opts = {}) {
  const abs = path.isAbsolute(filePath) ? filePath : path.join(C.DATA, filePath)
  if (!fs.existsSync(abs)) throw new Error(`找不到 PDF 文件：${abs}`)
  const buf = fs.readFileSync(abs)
  const fallbackTitle = path.basename(abs, path.extname(abs))
  return importPdfBuffer(buf, { ...opts, fallbackTitle })
}
