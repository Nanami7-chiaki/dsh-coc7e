// maps.js — 模组地图：从 PDF 提取候选图片、把视觉模型输出的拓扑规范化成图、
// 读写 maps/maps.json，并给 KP 提供文本查询（列表 / 详情 / 直达邻接 / 最短路径）。
//
// 数据（每张地图）：
//   { id, title, kind, directed, legend, notes, imageNo, page, image,
//     nodes: [{ id, name, number?, description?, notes?, x?, y? }],
//     edges: [{ id, from, to, direction: 'both'|'forward'|'reverse', label?, notes? }] }
// direction: both=双向；forward=只能 from→to；reverse=只能 to→from。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import * as C from './core.js'

const MAX_SCAN_PAGES = 80
const MAX_CANDIDATES = 24

const KIND_LABELS = { region: '区域图', floorplan: '平面图', site: '场景图', other: '其他' }

let unpdfModule
async function loadUnpdf() {
  if (!unpdfModule) unpdfModule = await import('../vendor/unpdf/dist/index.mjs')
  return unpdfModule
}

export function moduleDir(id) { return path.join(C.DIRS.modules, C.slug(id)) }
export function mapsDir(id) { return path.join(moduleDir(id), 'maps') }
export function mapsFile(id) { return path.join(mapsDir(id), 'maps.json') }
export function loadMaps(id) { return C.readJson(mapsFile(id), null) }
export function saveMaps(id, data) { C.writeJson(mapsFile(id), data) }
export function clearMaps(id) { fs.rmSync(mapsDir(id), { recursive: true, force: true }) }

function str(v) { return v == null ? '' : String(v).trim() }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : null }
function sha1(buf) { return crypto.createHash('sha1').update(buf).digest('hex') }

/* ---------------- PDF 候选图提取 ---------------- */

/** 判断一张 PDF 内嵌图片是否值得作为「地图候选」交给视觉模型。
 * 过滤：过小图（图标/头像）、极端长宽比、整页背景图（如全页底纹/整页插图）。 */
export function isMapCandidate(im, pageWidth, pageHeight) {
  const w = Number(im?.width) || 0
  const h = Number(im?.height) || 0
  if (w < 180 || h < 140) return false
  const aspect = w / h
  if (aspect < 0.25 || aspect > 4) return false
  const b = im?.bounds || {}
  const area = (Number(b.width) || 0) * (Number(b.height) || 0)
  const pageArea = (Number(pageWidth) || 612) * (Number(pageHeight) || 792)
  const fill = area / pageArea
  if (fill < 0.015 || fill > 0.82) return false
  return true
}

/**
 * 从模组 PDF 提取地图候选图片并写入 <module>/maps/images/。
 * opts: { file?: 绝对路径或 DATA 下相对路径（默认模组 source.pdf）, pageFrom?, pageTo?, maxImages? }
 * 返回：{ totalPages, pageFrom, pageTo, truncated, scannedAll, candidates:[{no,candidateId,page,width,height,bytes,sha1,file}], omitted, totalFound, warnings }
 */
export async function extractCandidates(id, opts = {}) {
  const dir = moduleDir(id)
  const { getDocumentProxy, inspectPages, extractImages } = await loadUnpdf()
  const file = opts.file
    ? (path.isAbsolute(String(opts.file)) ? String(opts.file) : path.join(C.DATA, String(opts.file)))
    : path.join(dir, 'source.pdf')
  if (!fs.existsSync(file)) throw new Error('找不到原始 PDF 文件，无法扫描地图')
  const buf = fs.readFileSync(file)
  const doc = await getDocumentProxy(new Uint8Array(buf))
  let totalPages = 0
  try {
    const info = await inspectPages(doc)
    totalPages = Number(info?.totalPages) || (Array.isArray(info?.pages) ? info.pages.length : 0)
  } catch { /* ignore */ }
  if (!totalPages) totalPages = Number(doc.numPages) || 0
  if (!totalPages) throw new Error('PDF 没有可读取的页面')

  const maxImages = Math.max(1, Math.min(60, Number(opts.maxImages) || MAX_CANDIDATES))
  let pageFrom = Math.floor(Number(opts.pageFrom) || 1)
  pageFrom = Math.max(1, Math.min(totalPages, pageFrom))
  let pageTo = Math.floor(Number(opts.pageTo) || 0)
  if (!pageTo) pageTo = Math.min(totalPages, pageFrom + MAX_SCAN_PAGES - 1)
  pageTo = Math.max(pageFrom, Math.min(totalPages, pageTo))
  const scannedAll = pageFrom === 1 && pageTo === totalPages
  const truncated = !scannedAll

  const imgDir = path.join(mapsDir(id), 'images')
  fs.mkdirSync(imgDir, { recursive: true })
  if (scannedAll) {
    // 全量扫描时清掉旧候选图，避免残留
    try { for (const f of fs.readdirSync(imgDir)) fs.rmSync(path.join(imgDir, f), { force: true }) } catch { /* ignore */ }
  }

  const seen = new Set()
  const found = []
  const warnings = []
  for (let p = pageFrom; p <= pageTo; p++) {
    let imgs = []
    try { imgs = await extractImages(doc, p, { format: 'png' }) } catch (err) {
      warnings.push(`第 ${p} 页图片提取失败：${err?.message ?? String(err)}`)
      continue
    }
    if (!Array.isArray(imgs) || !imgs.length) continue
    let vw = 612
    let vh = 792
    try {
      const page = await doc.getPage(p)
      const vp = page.getViewport({ scale: 1 })
      vw = vp.width
      vh = vp.height
    } catch { /* ignore */ }
    const pageSeen = new Set()
    for (const im of imgs) {
      if (!isMapCandidate(im, vw, vh)) continue
      const key = `${str(im.key)}|${im.width}x${im.height}`
      if (pageSeen.has(key)) continue // 同一页重复的 XObject 只保留一次
      pageSeen.add(key)
      const data = im.data instanceof Uint8Array ? im.data : new Uint8Array(im.data ?? [])
      if (!data.length) continue
      const h = sha1(data)
      if (seen.has(h)) continue // 多页复用的同一张图只保留第一次
      seen.add(h)
      found.push({ page: p, key: str(im.key), width: Number(im.width) || 0, height: Number(im.height) || 0, bytes: data.length, sha1: h, area: (Number(im.width) || 0) * (Number(im.height) || 0), data })
    }
  }

  const totalFound = found.length
  found.sort((a, b) => b.area - a.area)
  let chosen = found
  let omitted = 0
  if (found.length > maxImages) {
    chosen = found.slice(0, maxImages)
    omitted = found.length - maxImages
  }
  chosen.sort((a, b) => (a.page - b.page) || (b.area - a.area))

  const candidates = []
  chosen.forEach((im, i) => {
    const no = i + 1
    const candidateId = `p${im.page}-${im.sha1.slice(0, 8)}`
    const rel = `maps/images/${candidateId}.png`
    try { fs.writeFileSync(path.join(dir, rel), Buffer.from(im.data)) } catch (err) {
      warnings.push(`第 ${im.page} 页候选图保存失败：${err?.message ?? String(err)}`)
      return
    }
    candidates.push({ no, candidateId, page: im.page, width: im.width, height: im.height, bytes: im.bytes, sha1: im.sha1, file: rel })
  })
  return { file, totalPages, pageFrom, pageTo, truncated, scannedAll, candidates, omitted, totalFound, warnings }
}

/* ---------------- 拓扑规范化 ---------------- */

export function normalizeKind(v) {
  const raw = str(v).toLowerCase()
  if (!raw) return 'site'
  if (['region', 'area', 'world', 'town', 'city', 'overland', '区域', '区域图', '城镇', '野外', '大地图'].some((k) => raw.includes(k))) return 'region'
  if (['floorplan', 'floor', 'interior', 'building', 'dungeon', '平面', '平面图', '建筑', '室内', '楼层'].some((k) => raw.includes(k))) return 'floorplan'
  if (['site', 'scene', 'encounter', '场地', '场景', '场景图'].some((k) => raw.includes(k))) return 'site'
  return 'other'
}

export function normalizeDirection(v) {
  const raw = str(v).toLowerCase()
  if (!raw) return 'both'
  if (['both', 'bidirectional', 'two-way', 'twoway', '2way', 'undirected', '双向', '来回', '往返'].includes(raw)) return 'both'
  if (['reverse', 'reverse-only', 'backward', 'to-from', '反向', '反向单向', '只可返回', '仅反向'].includes(raw)) return 'reverse'
  if (['forward', 'forward-only', 'from-to', '单向', '正向', '仅正向', '只可前往'].includes(raw)) return 'forward'
  const packed = raw.replace(/[^a-z0-9]/g, '')
  if (raw.includes('reverse') || raw.includes('反向') || raw.includes('回程') || raw.includes('返回') || packed.includes('reverse') || packed.includes('backward')) return 'reverse'
  if (raw.includes('forward') || raw.includes('正向') || raw.includes('单向') || packed.includes('forward') || packed.includes('oneway') || packed.includes('fromto')) return 'forward'
  return 'both'
}

/**
 * 把模型/手写的原始地图对象规范化成内部结构。
 * raw: { title, kind, legend, notes, nodes:[{id?,name,number?,description?,notes?,x?,y?}], edges:[{from,to,direction?,label?,notes?}] }
 * meta: { imageNo, page, image, id? }
 * 校验：nodes 至少 1 个；edges 的 from/to 必须能匹配到 node 的 id / name / number（纯数字按编号匹配）。
 */
export function normalizeMap(raw, meta = {}) {
  if (!raw || typeof raw !== 'object') throw new Error('地图数据必须是一个对象')
  const nodesRaw = Array.isArray(raw.nodes) ? raw.nodes : []
  if (!nodesRaw.length) throw new Error('nodes 不能为空：至少给出一个地点')

  const nodes = []
  const lookup = new Map()
  const usedIds = new Set()
  const register = (key, id) => {
    const k = str(key).toLowerCase()
    if (k && !lookup.has(k)) lookup.set(k, id)
  }
  nodesRaw.forEach((n, i) => {
    if (n == null) return
    const src = typeof n === 'string' ? { name: n } : n
    const name = str(src.name ?? src.title ?? src.label) || `地点 ${i + 1}`
    let nid = str(src.id) || `n${i + 1}`
    while (usedIds.has(nid)) nid = `${nid}-${i + 1}`
    usedIds.add(nid)
    const node = { id: nid, name }
    const number = str(src.number ?? src.num ?? src.no)
    if (number) node.number = number
    const description = str(src.description ?? src.desc ?? src.detail)
    if (description) node.description = description
    const notes = str(src.notes ?? src.note)
    if (notes) node.notes = notes
    for (const k of ['x', 'y']) {
      const v = num(src[k])
      if (v !== null) node[k] = v
    }
    nodes.push(node)
    for (const key of [node.id, node.name, node.number]) register(key, node.id)
    if (node.number) register(`${node.number} ${node.name}`, node.id)
  })
  if (!nodes.length) throw new Error('nodes 不能为空：至少给出一个地点')

  const resolveRef = (v) => {
    const k = str(v).toLowerCase()
    if (!k) return null
    if (lookup.has(k)) return lookup.get(k)
    const m = k.match(/^(\d+)\s*(?:[.、:)）]|\s)\s*(.*)$/)
    if (m) {
      if (m[2] && lookup.has(m[2])) return lookup.get(m[2])
      if (lookup.has(m[1])) return lookup.get(m[1])
    }
    const hits = nodes.filter((n) => n.name.toLowerCase().includes(k) || k.includes(n.name.toLowerCase()))
    if (hits.length === 1) return hits[0].id
    return null
  }

  const edgesRaw = Array.isArray(raw.edges) ? raw.edges : []
  const edges = []
  const missing = []
  const edgeSeen = new Set()
  for (const e of edgesRaw) {
    if (!e || typeof e !== 'object') continue
    const from = resolveRef(e.from ?? e.fromId ?? e.source)
    const to = resolveRef(e.to ?? e.toId ?? e.target ?? e.dest)
    if (!from || !to) { missing.push(`${str(e.from ?? e.source)} → ${str(e.to ?? e.target)}`); continue }
    if (from === to) continue
    const direction = normalizeDirection(e.direction ?? e.dir)
    const label = str(e.label ?? e.name ?? e.via)
    const notes = str(e.notes ?? e.note)
    const key = `${from}|${to}|${direction}|${label}`
    if (edgeSeen.has(key)) continue
    edgeSeen.add(key)
    const edge = { id: `e${edges.length + 1}`, from, to, direction }
    if (label) edge.label = label
    if (notes) edge.notes = notes
    edges.push(edge)
  }
  if (missing.length) throw new Error(`edges 引用了不存在的地点：${missing.join('；')}。from/to 要使用 nodes 里的 name、id 或 number。`)

  const title = str(raw.title) || (meta.page ? `第 ${meta.page} 页地图` : '未命名地图')
  const kind = normalizeKind(raw.kind)
  const directed = edges.some((e) => e.direction !== 'both')
  const map = { id: meta.id || '', title, kind, directed }
  const legend = str(raw.legend)
  if (legend) map.legend = legend
  const notes = str(raw.notes ?? raw.note)
  if (notes) map.notes = notes
  if (meta.imageNo != null) map.imageNo = Number(meta.imageNo)
  if (meta.page != null) map.page = Number(meta.page)
  if (meta.image) map.image = str(meta.image)
  map.nodes = nodes
  map.edges = edges
  return map
}

/* ---------------- 查询与文本输出 ---------------- */

export function mapKindLabel(kind) { return KIND_LABELS[kind] || KIND_LABELS.other }
export function nodeLabel(n) { return n?.number ? `[${n.number}] ${n.name}` : String(n?.name ?? n?.id ?? '') }
export function nodeById(map, id) { return (map.nodes ?? []).find((n) => n.id === id) ?? null }

export function findNode(map, query) {
  const q = str(query).toLowerCase()
  if (!q) throw new Error('需要地点名、编号或 id')
  const exact = map.nodes.find((n) => [n.id, n.name, n.number].some((v) => v && str(v).toLowerCase() === q))
  if (exact) return exact
  const m = q.match(/^(\d+)\s*(?:[.、:)）]|\s)\s*(.*)$/)
  if (m) {
    const byNum = map.nodes.find((n) => n.number && String(n.number).toLowerCase() === m[1])
    if (byNum && (!m[2] || byNum.name.toLowerCase().includes(m[2]))) return byNum
  }
  const hits = map.nodes.filter((n) => n.name.toLowerCase().includes(q) || q.includes(n.name.toLowerCase()))
  if (hits.length === 1) return hits[0]
  if (hits.length > 1) throw new Error(`地点「${query}」不唯一，匹配到：${hits.map(nodeLabel).join('、')}；请用编号或更完整的名称。`)
  throw new Error(`地图「${map.title}」里没有地点「${query}」。可用地点：${map.nodes.map(nodeLabel).join('、')}`)
}

/** 从 nodeId 出发可直接到达的邻接：返回 [{ edge, other: nodeId, oneway }]（已按方向过滤）。 */
export function adjacentEdges(map, nodeId) {
  const out = []
  for (const e of map.edges ?? []) {
    if (e.direction !== 'reverse' && e.from === nodeId) out.push({ edge: e, other: e.to, oneway: e.direction === 'forward' })
    if (e.direction !== 'forward' && e.to === nodeId) out.push({ edge: e, other: e.from, oneway: e.direction === 'reverse' })
  }
  return out
}

export function formatMapDetail(map) {
  const lines = []
  lines.push(`【地图 ${map.id}】${map.title}`)
  const src = [map.page ? `PDF 第 ${map.page} 页` : '', map.image ? `图片 ${map.image}` : '', `类型：${mapKindLabel(map.kind)}`, map.directed ? '含单向通路（有向图）' : '无向图（全部双向）'].filter(Boolean).join(' · ')
  lines.push(`来源：${src}`)
  if (map.legend) lines.push(`图例/说明：${map.legend}`)
  if (map.notes) lines.push(`备注：${map.notes}`)
  lines.push(`地点（${map.nodes.length}）：`)
  for (const n of map.nodes) {
    const extra = [n.description, n.notes].filter(Boolean).join('；')
    lines.push(`- ${nodeLabel(n)}${extra ? `：${extra}` : ''}`)
  }
  lines.push(`通路（${map.edges.length} 条）：`)
  if (!map.edges.length) lines.push('（图中没有可确认的连接关系；地点之间可能只是位置分布）')
  for (const e of map.edges) {
    const a = nodeById(map, e.from)
    const b = nodeById(map, e.to)
    const detail = [e.label, e.notes].filter(Boolean).join('；')
    const suffix = detail ? `（${detail}）` : ''
    if (e.direction === 'both') lines.push(`- ${nodeLabel(a)} ↔ ${nodeLabel(b)}${suffix}`)
    else if (e.direction === 'forward') lines.push(`- ${nodeLabel(a)} → ${nodeLabel(b)}（单向，只能从「${a?.name}」前往「${b?.name}」）${suffix}`)
    else lines.push(`- ${nodeLabel(b)} → ${nodeLabel(a)}（单向，只能从「${b?.name}」前往「${a?.name}」）${suffix}`)
  }
  return lines.join('\n')
}

export function formatMapList(mapsData, moduleTitle = '') {
  const maps = mapsData?.maps ?? []
  if (!maps.length) return `这个模组${moduleTitle ? `《${moduleTitle}》` : ''}还没有识别出的地图。`
  const lines = [`已识别地图（${maps.length} 张）：`]
  for (const m of maps) {
    lines.push(`· [${m.id}] ${m.title} — PDF 第 ${m.page ?? '?'} 页 · ${mapKindLabel(m.kind)} · ${m.nodes.length} 地点 / ${m.edges.length} 通路${m.directed ? ' · 含单向' : ' · 无向'}`)
  }
  lines.push('用 coc_map action=get 查看某张地图的全部地点与通路；action=neighbors 查某地点可直达哪里；action=route 查两地点间的最短路径。')
  return lines.join('\n')
}

export function neighborsText(map, query) {
  const node = findNode(map, query)
  const adj = adjacentEdges(map, node.id)
  if (!adj.length) return `地图「${map.title}」中，${nodeLabel(node)} 没有可直达的其他地点（可能是孤立地点，或图中未标出连接）。`
  const lines = [`地图「${map.title}」中，${nodeLabel(node)} 可直接到达（${adj.length} 条）：`]
  for (const a of adj) {
    const other = nodeById(map, a.other)
    const detail = [a.edge.label, a.edge.notes].filter(Boolean).join('；')
    lines.push(`- ${a.oneway ? '→ 单向可前往' : '↔'} ${nodeLabel(other)}${detail ? `（${detail}）` : ''}`)
  }
  if (adj.some((a) => a.oneway)) lines.push('注意：标「→ 单向」的通路只能从本地点前往对方，对方不能沿原路返回。')
  return lines.join('\n')
}

export function routeText(map, fromQuery, toQuery) {
  const start = findNode(map, fromQuery)
  const goal = findNode(map, toQuery)
  if (start.id === goal.id) return `起点与终点相同：${nodeLabel(start)}。`
  const adj = new Map()
  for (const n of map.nodes) adj.set(n.id, [])
  for (const e of map.edges ?? []) {
    if (e.direction !== 'reverse') adj.get(e.from)?.push({ to: e.to, edge: e, forward: true })
    if (e.direction !== 'forward') adj.get(e.to)?.push({ to: e.from, edge: e, forward: false })
  }
  const prev = new Map()
  const seen = new Set([start.id])
  const queue = [start.id]
  while (queue.length && !seen.has(goal.id)) {
    const cur = queue.shift()
    for (const step of adj.get(cur) ?? []) {
      if (seen.has(step.to)) continue
      seen.add(step.to)
      prev.set(step.to, { from: cur, edge: step.edge })
      queue.push(step.to)
    }
  }
  if (!seen.has(goal.id)) return `地图「${map.title}」上找不到从 ${nodeLabel(start)} 到 ${nodeLabel(goal)} 的连通路径（可能被单向通路阻断，或图中没有标出完整连接）。不要把不存在的路当作可通行。`
  const hops = []
  let cur = goal.id
  while (cur !== start.id) {
    const p = prev.get(cur)
    hops.push({ from: p.from, to: cur, edge: p.edge })
    cur = p.from
  }
  hops.reverse()
  const segs = [nodeLabel(start)]
  for (const h of hops) {
    const detail = [h.edge.label, h.edge.notes].filter(Boolean).join('；')
    segs.push(`—${detail ? `〔${detail}〕` : '〔通路〕'}→ ${nodeLabel(nodeById(map, h.to))}`)
  }
  const ones = hops.filter((h) => h.edge.direction !== 'both').length
  return `地图「${map.title}」中从 ${nodeLabel(start)} 到 ${nodeLabel(goal)} 的最短通路（${hops.length} 段${ones ? `，其中 ${ones} 段为单向` : ''}）：\n${segs.join(' ')}`
}

/* ---------------- 模块 / 地图选择 ---------------- */

export function mapModules() {
  const out = []
  for (const ent of C.listDir(C.DIRS.modules)) {
    if (!ent.isDirectory()) continue
    const data = C.readJson(mapsFile(ent.name), null)
    if (!data || !Array.isArray(data.maps) || !data.maps.length) continue
    const meta = C.readJson(path.join(C.DIRS.modules, ent.name, 'module.json'), null)
    out.push({ id: meta?.id ?? ent.name, title: meta?.title ?? ent.name, data })
  }
  return out
}

export function pickModuleMaps(query) {
  const all = mapModules()
  const q = str(query).toLowerCase()
  if (!q) {
    if (all.length === 1) return all[0]
    if (!all.length) throw new Error('本地还没有已识别地图的模组（PDF 模组导入后会自动扫描地图，或由 KP/设置页手动触发扫描）。')
    throw new Error(`有多个模组含地图，请用 module 指定：${all.map((m) => `【${m.title}】(${m.id})`).join('、')}`)
  }
  const exact = all.find((m) => m.id.toLowerCase() === q || m.title.toLowerCase() === q)
  if (exact) return exact
  const hits = all.filter((m) => m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q))
  if (hits.length === 1) return hits[0]
  if (!hits.length) throw new Error(`没有找到含地图的模组「${query}」。有地图的模组：${all.map((m) => `【${m.title}】(${m.id})`).join('、') || '（无）'}`)
  throw new Error(`模组名「${query}」匹配到多个：${hits.map((m) => `【${m.title}】(${m.id})`).join('、')}`)
}

export function pickMap(data, query) {
  const maps = data?.maps ?? []
  const q = str(query).toLowerCase()
  if (!q) {
    if (maps.length === 1) return maps[0]
    throw new Error(`这个模组有 ${maps.length} 张地图，请用 map 指定：${maps.map((m) => `[${m.id}] ${m.title}`).join('、')}`)
  }
  const exact = maps.find((m) => m.id.toLowerCase() === q || m.title.toLowerCase() === q)
  if (exact) return exact
  const hits = maps.filter((m) => m.id.toLowerCase().includes(q) || m.title.toLowerCase().includes(q) || String(m.page) === q)
  if (hits.length === 1) return hits[0]
  if (!hits.length) throw new Error(`模组「${data?.moduleTitle || data?.moduleId || ''}」里没有地图「${query}」。可用地图：${maps.map((m) => `[${m.id}] ${m.title}`).join('、')}`)
  throw new Error(`地图名「${query}」匹配到多张：${hits.map((m) => `[${m.id}] ${m.title}`).join('、')}`)
}
