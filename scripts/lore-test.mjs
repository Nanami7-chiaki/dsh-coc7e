// lore-test.mjs — 知识库（规则书第 11–14 章：书/法术/神话造物/怪物与野兽/诸神）离线测试。
// 用法：node scripts/lore-test.mjs（自动使用临时 DSH_HOME）
import { useTempHome, removeTempHome, startTools, createChecker } from './test-harness.mjs'

const tmpHome = useTempHome('lore')
const chk = createChecker('LORE')
const { call } = await startTools()

try {
  const L = await import('../lib/lore.js')

  // [1] 分类与计数
  const stats = L.loreStats()
  const byId = Object.fromEntries(stats.map((s) => [s.id, s.count]))
  console.log('stats:', JSON.stringify(byId))
  chk.check(L.LORE_CATS && Object.keys(L.LORE_CATS).length === 5, '知识库 5 个分类')
  chk.check(byId.books === 45 && byId.spells === 112 && byId.artifacts === 20 && byId.creatures === 54 && byId.gods === 29, '分类条数 45/112/20/54/29')
  chk.check(stats.reduce((n, s) => n + s.count, 0) === 260, '总条数 260')
  chk.check(L.resolveCategory('法术') === 'spells' && L.resolveCategory('怪物与野兽') === 'creatures' && L.resolveCategory('外星科技') === 'artifacts', '中文分类别名解析')
  chk.check(L.resolveCategory('不存在') === undefined && L.resolveCategory('') === null, '未知分类返回 undefined、空分类返回 null')

  // [2] 搜索
  const all = L.searchLore({ query: '', limit: 5 })
  chk.check(all.total === 260 && all.items.length === 5, '空查询分页返回全部 260 条')
  chk.check(L.searchLore({ query: '克苏鲁' }).total > 0, '关键词「克苏鲁」有命中')
  chk.check(L.searchLore({ query: '克苏鲁 法术' }).total <= L.searchLore({ query: '克苏鲁' }).total, '多词查询是 AND 收窄')
  chk.check(L.searchLore({ query: 'zzzz不存在的词zzzz' }).total === 0, '无意义关键词 0 命中')
  chk.check(L.searchLore({ query: '克苏鲁', category: 'gods' }).items.every((i) => i.category === 'gods'), '分类过滤只返回 gods')
  chk.check(L.searchLore({ query: '克苏鲁', category: '错误分类' }).error?.includes('未知分类'), 'searchLore 未知分类返回 error')
  chk.check(L.searchLore({ query: '克苏鲁', limit: 1, offset: 1 }).offset === 1, 'limit/offset 分页参数生效')

  // [3] 条目读取
  const gods = L.searchLore({ query: '', category: 'gods', limit: 1 })
  const gid = gods.items[0].id
  const gname = gods.items[0].name
  const byIdRes = L.getLore({ id: gid })
  chk.check(byIdRes.entry?.id === gid && byIdRes.entry?.category === 'gods', '按 id 读取条目')
  chk.check(L.getLore({ id: gid.toUpperCase() }).entry?.id === gid, 'id 大小写不敏感')
  const byName = L.getLore({ name: gname, category: 'gods' })
  chk.check(byName.entry?.id === gid || byName.ambiguous === true, '按名称（限定分类）可读取或给出候选')
  chk.check(L.getLore({ id: 'no-such-id' }).error?.includes('找不到'), '不存在的 id 返回错误')
  chk.check(L.getLore({ name: '' }).error?.includes('需要提供'), '空 id/name 返回错误')
  const fmt = L.formatLoreEntry(byIdRes.entry)
  chk.check(fmt.includes(`【${gname}】`) && fmt.includes('编号：') && fmt.includes('—— 正文 ——'), 'formatLoreEntry 含名称/编号/正文')
  const list = L.formatLoreList(all, '测试列表')
  chk.check(list.includes('## 测试列表') && list.includes('共 260 条') && list.includes('coc_lore_get'), 'formatLoreList 含标题与提示')

  // [4] coc_lore / coc_lore_get 工具
  const cats = await call('coc_lore', { action: 'categories' })
  chk.check(cats.text.includes('books') && cats.text.includes('spells') && cats.text.includes('gods'), 'coc_lore categories 列出各分类')
  const browse = await call('coc_lore', { action: 'browse', category: 'spells', limit: 3 })
  chk.check(browse.text.includes('法术') && browse.text.includes('共 112 条'), 'coc_lore browse 法术分类')
  const search = await call('coc_lore', { query: gname, category: 'gods', limit: 5 })
  chk.check(search.text.includes(gname) || search.text.includes(gid), 'coc_lore search 命中诸神条目')
  const empty = await call('coc_lore', {})
  chk.check(empty.text.includes('请提供 query 或 category'), 'coc_lore 无参数给出用法提示')
  const get = await call('coc_lore_get', { id: gid })
  chk.check(get.text.includes(`【${gname}】`) && get.text.includes('编号：'), 'coc_lore_get 按 id 返回完整条目')
  const missing = await call('coc_lore_get', { name: 'zzzz不存在的条目zzzz' })
  chk.check(missing.text.includes('未找到条目') || missing.text.includes('找不到'), 'coc_lore_get 找不到时给出提示')
  const bad = await call('coc_lore', { action: 'search', query: '克苏鲁', category: '错误分类' })
  chk.check(bad.text.includes('未知分类'), 'coc_lore 未知分类返回错误文本')
} catch (err) {
  chk.check(false, `未捕获错误：${err?.stack || err}`)
} finally {
  removeTempHome(tmpHome)
  chk.finish()
}
