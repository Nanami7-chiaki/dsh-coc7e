// client.js — CoC 7e 侧边栏设置页（在 DSH-better-sidebar 注册一个 tab）
window.__ModuleLoader__.load({
  id: 'dsh-coc7e',
  factory: (require) => {
    var module = { exports: {} }
    var exports = module.exports

    const react = require('react')
    const React = react
    const h = react.createElement

    const API = '/coc7e/api'
    async function api(op, payload) {
      const res = await fetch(API, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ op, ...(payload || {}) }),
      })
      let body = null
      try { body = await res.json() } catch {}
      if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
      return body.data
    }

    async function uploadPdf(file, title) {
      const res = await fetch(API + '?op=modules.importPdf', {
        method: 'POST',
        headers: { 'content-type': 'application/pdf', 'x-module-title': encodeURIComponent(title || '') },
        body: file,
      })
      let body = null
      try { body = await res.json() } catch {}
      if (!res.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${res.status}`)
      return body.data
    }

    function download(filename, text) {
      const blob = new Blob([text], { type: 'text/markdown;charset=utf-8' })
      const url = URL.createObjectURL(blob)
      const a = document.createElement('a')
      a.href = url
      a.download = filename
      document.body.appendChild(a)
      a.click()
      a.remove()
      setTimeout(() => URL.revokeObjectURL(url), 2000)
    }

    const S = {
      bg: 'transparent', dim: 'var(--dsw-alias-text-secondary,#8b8b96)',
      border: '1px solid var(--dsw-alias-border-l1,#2e2e36)',
      card: 'var(--dsw-alias-bg-layer-2,#1d1d24)', line: 'var(--dsw-alias-border-l1,#2e2e36)',
      accent: 'var(--dsw-alias-brand-primary,#7aa2ff)',
    }
    const btn = (label, onClick, opts = {}) => h('button', {
      onClick, title: opts.title,
      style: {
        fontSize: 12, padding: '4px 9px', cursor: 'pointer', borderRadius: 6,
        border: S.border, background: opts.primary ? S.accent : 'transparent',
        color: opts.primary ? '#0b0b10' : 'var(--dsw-alias-text-primary,#e6e6ea)',
        marginRight: 6, opacity: opts.disabled ? 0.5 : 1,
      },
      disabled: !!opts.disabled,
    }, label)

    const row = (children, extra) => h('div', { style: { display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: 6, borderBottom: '1px solid ' + S.line, padding: '7px 0', ...(extra || {}) } }, children)
    const small = (t) => h('div', { style: { fontSize: 11, color: S.dim, marginTop: 2 } }, t)
    const input = (value, onChange, ph, extra) => h('input', {
      value: value ?? '', placeholder: ph, onChange: (e) => onChange(e.target.value),
      style: { flex: 1, minWidth: 0, fontSize: 12, padding: '4px 7px', borderRadius: 5, border: S.border, background: 'transparent', color: 'inherit', ...(extra || {}) },
    })
    const area = (value, onChange, ph, rows = 6) => h('textarea', {
      value: value ?? '', placeholder: ph, rows, spellCheck: false,
      onChange: (e) => onChange(e.target.value),
      style: { width: '100%', boxSizing: 'border-box', fontSize: 12, padding: 8, borderRadius: 6, border: S.border, background: 'transparent', color: 'inherit', fontFamily: 'ui-monospace,Consolas,monospace', resize: 'vertical' },
    })

    function useData(visible) {
      const [state, setState] = React.useState(null)
      const [error, setError] = React.useState('')
      const [tick, setTick] = React.useState(0)
      React.useEffect(() => {
        if (!visible) return
        let alive = true
        api('state').then((s) => { if (alive) { setState(s); setError('') } }).catch((e) => alive && setError(e.message))
        return () => { alive = false }
      }, [visible, tick])
      const aiRunning = !!(state?.modules || []).some((m) => (m.aiSplit && m.aiSplit.status === 'running') || (m.review && m.review.status === 'running') || (m.mapScan && m.mapScan.status === 'running'))
      React.useEffect(() => {
        if (!visible || !aiRunning) return
        const timer = setInterval(() => setTick((t) => t + 1), 2500)
        return () => clearInterval(timer)
      }, [visible, aiRunning])
      return { state, error, setError, reload: () => setTick((t) => t + 1) }
    }

    /* ---------- 模组 ---------- */
    function ModulesSection({ state, reload, setError }) {
      const [title, setTitle] = React.useState('')
      const [text, setText] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const [open, setOpen] = React.useState(null)
      const [preview, setPreview] = React.useState('')
      const run = (fn) => { setBusy(true); fn().catch((e) => setError(e.message)).finally(() => setBusy(false)) }
      const toggle = (m) => run(async () => {
        if (open === m.id) { setOpen(null); return }
        setPreview('')
        setOpen(m.id)
        const d = await api('modules.get', { id: m.id })
        setPreview(d.text || '（正文为空）')
      })
      const pickFile = async (file) => {
        if (!file) return
        const t = await file.text()
        setText(t)
        if (!title) setTitle(file.name.replace(/\.[^.]+$/, ''))
      }
      const pickPdf = (file) => {
        if (!file) return
        const fallback = file.name.replace(/\.[^.]+$/, '')
        const t = title.trim() || fallback
        run(async () => {
          const d = await uploadPdf(file, t)
          if (d.scanned) alert(`已导入《${d.title}》（${d.pages} 页），但这份 PDF 文字层很少，可能是扫描版/图片版，正文基本是空白。`)
          if (d.started) alert(`已导入《${d.title}》，AI 精读已在独立会话中开始（会话 ${d.sessionId}）。AI 会通读全文、按内容分卷并写索引，完成后会自动进入独立的 AI 审查子阶段（逐卷对照原文修订并生成审查报告），通常需要几分钟，进度会在列表里自动刷新。\nPDF 导入后还会自动在后台开启地图扫描：独立 AI 会话逐张识图，识别地图并提取地点—通路拓扑（可能比精读更久，进度同样显示在列表里）。`)
          else if (d.aiError) alert(`已导入《${d.title}》，但 AI 精读未能启动：${d.aiError}\n已按固定规则切分为 ${d.parts} 卷，可在列表中点「AI 精读」重试。\nPDF 地图扫描会在后台照常进行。`)
          reload()
        })
      }
      const list = state?.modules || []
      return h('div', null,
        h('div', { style: { fontSize: 12, color: S.dim, marginBottom: 8, lineHeight: 1.6 } },
          '导入模组：可以直接上传 PDF（读取文字层，原 PDF 一并保留），也可以粘贴/选择 markdown 文本。导入时会开启一个独立的 AI 精读会话，让 AI 通读全文、按内容逻辑分卷并写好详细整理（目录索引 index.md + parts/part-NN.md）；精读完成后会自动进入「AI 审查」子阶段：另一个独立会话逐卷对照原文核查遗漏与错误（NPC 设定、线索、检定、法术/怪物数据等），修订分卷并生成审查报告（review/report.md）。之后 KP 先读索引再按卷读，也可以只读审查报告里的修订说明。AI 不可用时自动回退为按页/按字数的固定切分。分幕标题会自动从一级/二级标题识别。PDF 模组导入后还会在后台自动开启地图扫描：独立 AI 会话逐张查看 PDF 内嵌的候选图片，识别出地图并把地点与通路提取为无向/有向拓扑图供 KP 查询（可在卡片上「重扫地图 / 地图」查看；需要支持识图的模型）。'),
        h('div', { style: { display: 'flex', gap: 6, marginBottom: 6 } },
          input(title, setTitle, '模组标题，如《雨夜灯塔》'),
          h('label', { style: { fontSize: 12, padding: '4px 9px', border: S.border, borderRadius: 6, cursor: busy ? 'default' : 'pointer', opacity: busy ? 0.5 : 1 } },
            '上传 PDF…',
            h('input', { type: 'file', accept: '.pdf,application/pdf', disabled: busy, style: { display: 'none' }, onChange: (e) => { pickPdf(e.target.files && e.target.files[0]); e.target.value = '' } })),
          h('label', { style: { fontSize: 12, padding: '4px 9px', border: S.border, borderRadius: 6, cursor: 'pointer' } },
            '文本文件…',
            h('input', { type: 'file', accept: '.md,.markdown,.txt', style: { display: 'none' }, onChange: (e) => { pickFile(e.target.files && e.target.files[0]); e.target.value = '' } }))),
        area(text, setText, '也可以直接把模组全文粘贴到这里…', Math.min(10, Math.max(4, Math.round((text.length || 0) / 120)))),
        h('div', { style: { margin: '6px 0 12px' } },
          btn(busy ? '导入中…' : '导入模组', () => run(async () => {
            if (!title.trim()) throw new Error('请填模组标题')
            if (!text.trim()) throw new Error('请粘贴或选择模组正文')
            const d = await api('modules.import', { title, text, system: 'coc7e', splitMode: 'ai' })
            if (d.started) alert(`已导入《${d.title}》，AI 精读已在独立会话中开始（会话 ${d.sessionId}）。AI 会通读全文、按内容分卷并写索引，完成后会自动进入独立的 AI 审查子阶段（逐卷对照原文修订并生成审查报告），通常需要几分钟，进度会在列表里自动刷新。`)
            else if (d.aiError) alert(`已导入《${d.title}》，但 AI 精读未能启动：${d.aiError}\n已按固定规则切分为 ${d.parts} 卷，可在列表中点「AI 精读」重试。`)
            setText(''); setTitle(''); reload()
          }), { primary: true, disabled: busy }),
          small(`${text.length} 字`)),
        list.length === 0 ? small('（还没有导入模组）') : list.map((m) => {
          const ai = m.aiSplit || null
          const running = ai && ai.status === 'running'
          const rv = m.review || null
          const reviewRunning = rv && rv.status === 'running'
          const ms = m.mapScan || null
          const mapRunning = !!(ms && ms.status === 'running')
          const canScanMaps = m.sourceKind === 'pdf'
          const canReview = !!(ai && ai.status === 'done' && m.parts)
          const modeChar = ai && ai.status === 'done' ? 'AI 精读' : (m.splitMode === 'ai' ? 'AI 精读' : m.splitMode === 'fixed' ? '固定切分' : '')
          const countChar = m.parts ? `${m.parts} 卷${modeChar ? '（' + modeChar + '）' : ''}` : (running ? 'AI 精读中…' : '未切分')
          return h('div', { key: m.id, style: { marginBottom: 6, border: S.border, borderRadius: 8, padding: 8, background: S.card } },
          row([
            h('div', { style: { flex: 1, minWidth: 0 } },
              h('div', { style: { fontSize: 13, fontWeight: 600 } }, m.title),
              small(`${m.acts.length} 幕 · ${(m.bytes / 1024).toFixed(1)}KB${m.sourceKind === 'pdf' ? ` · PDF ${m.pages} 页` : ''} · ${countChar} · ${m.id}`),
              ai && ai.status === 'error' ? h('div', { style: { fontSize: 11, color: 'var(--dsw-alias-state-error-primary,#f2a1a1)', marginTop: 2, whiteSpace: 'pre-wrap' } }, `AI 精读失败：${ai.error || '未知原因'}`) : null,
              rv ? h('div', { style: { fontSize: 11, marginTop: 2, whiteSpace: 'pre-wrap', color: reviewRunning ? S.dim : rv.status === 'error' ? 'var(--dsw-alias-state-error-primary,#f2a1a1)' : 'var(--dsw-alias-text-primary,#e6e6ea)' } },
                reviewRunning ? `AI 审查中（独立会话 ${rv.sessionId || '?'}）· 已审 ${rv.reviewed || 0}/${rv.total || 0} 卷${rv.indexReviewed ? ' · index 已审' : ''}`
                  : rv.status === 'error' ? `AI 审查失败：${rv.error || '未知原因'}${rv.reviewed ? `（已审 ${rv.reviewed}/${rv.total} 卷）` : ''}`
                    : `AI 审查完成 ${rv.reviewed || 0}/${rv.total || 0} 卷${rv.changes ? ` · 改动 ${rv.changes} 处` : ''}${rv.summary ? ` · ${String(rv.summary).slice(0, 60)}` : ''}`) : null,
              ms ? h('div', { style: { fontSize: 11, marginTop: 2, whiteSpace: 'pre-wrap', color: mapRunning ? S.dim : ms.status === 'error' ? 'var(--dsw-alias-state-error-primary,#f2a1a1)' : 'var(--dsw-alias-text-primary,#e6e6ea)' } },
                mapRunning ? `地图扫描中（独立会话 ${ms.sessionId || '?'}）· 候选图 ${ms.candidates || 0} 张${ms.maps ? ` · 已识别 ${ms.maps} 张` : ''}`
                  : ms.status === 'error' ? `地图扫描失败：${ms.error || '未知原因'}`
                    : ms.status === 'done' ? `地图扫描完成：识别 ${ms.maps || 0} 张地图${ms.candidates ? `（候选图 ${ms.candidates} 张）` : ''}${ms.note ? ` · ${ms.note}` : ''}`
                      : '') : null,
              running ? small(`独立会话 ${ai.sessionId}${ai.parts ? ` · 已写 ${ai.parts} 卷` : ''}${ai.indexWritten ? ' · 已写索引' : ''}`) : null),
            btn(open === m.id ? '收起' : '查看', () => toggle(m)),
            m.parts
              ? btn('索引', () => run(async () => {
                const d = await api('modules.index', { id: m.id })
                download(d.filename || `${m.id}-index.md`, d.text || '')
              }))
              : null,
            btn(running ? 'AI 精读中…' : (m.parts ? '重新精读' : 'AI 精读'), () => run(async () => {
              const d = await api('modules.splitAi', { id: m.id })
              if (!d.started) setError(`AI 精读未能启动：${d.aiError || '未知原因'}${d.parts ? `（已按固定规则切分为 ${d.parts} 卷）` : ''}`)
              reload()
            }), { primary: !m.parts && !running, disabled: busy || running, title: '开启独立会话让 AI 通读全文、按内容分卷并写索引' }),
            btn(reviewRunning ? 'AI 审查中…' : (rv && rv.status === 'done' ? '重新审查' : 'AI 审查'), () => run(async () => {
              if (!canReview) { setError('需要先完成 AI 精读（有分卷与 index.md）才能审查'); return }
              const d = await api('modules.review', { id: m.id })
              if (!d.started) setError(`AI 审查未能启动：${d.error || '未知原因'}`)
              reload()
            }), { disabled: busy || running || reviewRunning || !canReview, title: '开启独立会话逐卷对照原文审查修订（需要 AI 精读完成）' }),
            m.review && m.review.hasReport
              ? btn('审查报告', () => run(async () => {
                const d = await api('modules.reviewReport', { id: m.id })
                download(d.filename || `${m.id}-review.md`, d.text || '')
              }))
              : null,
            canScanMaps ? btn(mapRunning ? '地图扫描中…' : (ms && ms.status === 'done' ? '重扫地图' : '扫描地图'), () => run(async () => {
              const d = await api('modules.scanMaps', { id: m.id })
              if (d.started) {
                if (!d.already) alert(`已开启独立 AI 地图扫描会话（${d.sessionId}）：会从 PDF 提取候选图片并逐张识图，把识别出的地图存为地点—通路拓扑，通常需要几分钟；进度会在列表里自动刷新。`)
                reload()
              } else setError(`地图扫描未能启动：${d.error || '未知原因'}`)
            }), { disabled: busy || mapRunning, title: '开启独立 AI 会话识别 PDF 中的地图并提取地点—通路关系（需要支持识图的模型）' }) : null,
            ms ? btn('地图', () => run(async () => {
              const d = await api('modules.maps', { id: m.id })
              const list = d.maps || []
              if (!list.length) { alert('还没有识别出地图。'); return }
              alert(list.map((mp) => `《${mp.title}》[${mp.id}]（${mp.directed ? '含单向通路' : '双向通路'}）：${(mp.nodes || []).length} 个地点，${(mp.edges || []).length} 条通路${mp.page ? ` · 第 ${mp.page} 页` : ''}\n` + (mp.nodes || []).slice(0, 40).map((n) => '  · ' + (n.number ? `[${n.number}] ` : '') + n.name + (n.description ? ` — ${String(n.description).slice(0, 50)}` : '')).join('\n') + ((mp.nodes || []).length > 40 ? '\n  …' : '')).join('\n\n'))
            }), { title: '查看已识别地图的地点列表（完整拓扑与寻路请让 KP 用 coc_map 工具）' }) : null,
            btn('固定切分', () => run(async () => {
              if (m.parts && !confirm('固定切分会覆盖现有的 AI 精读整理，确定吗？')) return
              await api('modules.split', { id: m.id }); reload()
            }), { disabled: busy || running || reviewRunning, title: '按页数/字数固定切分（不调用 AI）' }),
            btn('导出', () => run(async () => {
              const d = await api('modules.export', { id: m.id })
              download(d.filename || `${m.id}.md`, d.text || '')
            })),
            btn('删除', () => {
              if (!confirm(`删除模组「${m.title}」？`)) return
              run(async () => { await api('modules.delete', { id: m.id }); reload() })
            }),
          ]),
          open === m.id ? h('div', { style: { marginTop: 8 } },
            small((m.acts || []).map((a) => a.title).join(' / ')),
            h('div', { style: { marginTop: 6, maxHeight: 260, overflow: 'auto', fontSize: 12, whiteSpace: 'pre-wrap', lineHeight: 1.55, borderTop: '1px solid ' + S.line, paddingTop: 6 } },
              preview || '正在读取…'),
            h('div', { style: { marginTop: 6 } },
              btn('导出正文', () => run(async () => {
                const d = await api('modules.export', { id: m.id })
                download(d.filename || `${m.id}.md`, d.text || '')
              })))) : null,
        )}))
    }

    /* ---------- 规则书 ---------- */
    const KINDS = [['rules', '规则书'], ['books', '书籍'], ['mythos', '神话典籍'], ['spells', '法术'], ['creatures', '怪物'], ['beasts', '野兽'], ['gods', '诸神'], ['items', '造物/外星科技']]
    function LibrarySection({ state, reload, setError }) {
      const [kind, setKind] = React.useState('rules')
      const [title, setTitle] = React.useState('')
      const [text, setText] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const run = (fn) => { setBusy(true); fn().catch((e) => setError(e.message)).finally(() => setBusy(false)) }
      const books = (state?.library && state.library[kind]) || []
      return h('div', null,
        h('div', { style: { fontSize: 12, color: S.dim, marginBottom: 8, lineHeight: 1.6 } },
          '本地 CoC 知识库：规则书、书籍、神话典籍、法术、怪物、野兽、诸神、造物。导入 markdown/txt（PDF 请先转为文本）。以后 KP 工具可以检索这些内容。'),
        row([
          h('select', {
            value: kind, onChange: (e) => setKind(e.target.value),
            style: { fontSize: 12, padding: '4px 6px', borderRadius: 5, border: S.border, background: 'transparent', color: 'inherit' },
          }, KINDS.map(([k, l]) => h('option', { key: k, value: k }, l))),
          input(title, setTitle, '条目标题'),
          h('label', { style: { fontSize: 12, padding: '4px 9px', border: S.border, borderRadius: 6, cursor: 'pointer' } },
            '选择文件…',
            h('input', {
              type: 'file', accept: '.md,.markdown,.txt,.pdf', style: { display: 'none' },
              onChange: async (e) => {
                const f = e.target.files && e.target.files[0]
                e.target.value = ''
                if (!f) return
                if (/\.pdf$/i.test(f.name)) { setError('PDF 无法直接在浏览器解析：请先转成 markdown/txt 再导入。'); return }
                const t = await f.text()
                setText(t)
                if (!title) setTitle(f.name.replace(/\.[^.]+$/, ''))
              },
            })),
        ]),
        area(text, setText, '粘贴正文，或选择题注文件…', 5),
        h('div', { style: { margin: '6px 0 12px' } },
          btn(busy ? '导入中…' : '导入', () => run(async () => {
            if (!title.trim()) throw new Error('请填标题')
            if (!text.trim()) throw new Error('请贴正文或选文件')
            await api('library.import', { kind, title, text, ext: 'md' })
            setTitle(''); setText(''); reload()
          }), { primary: true, disabled: busy }),
          small(`${text.length} 字`)),
        books.length === 0 ? small('（这一栏还没有内容）') : books.map((b) => h('div', { key: b.id }, row([
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: 13 } }, b.title || b.id),
            small(`${(b.bytes / 1024).toFixed(1)}KB · ${b.id}.${b.ext}`)),
          btn('导出', () => run(async () => {
            const d = await api('library.export', { kind, id: b.id })
            download(d.filename, d.text || '')
          })),
          btn('删除', () => {
            if (!confirm(`删除「${b.title || b.id}」？`)) return
            run(async () => { await api('library.delete', { kind, id: b.id }); reload() })
          }),
        ]))))
    }

    /* ---------- 角色卡 ---------- */
    function CharacterSection({ state, reload, setError }) {
      const [campaign, setCampaign] = React.useState('')
      const [note, setNote] = React.useState('')
      const [busy, setBusy] = React.useState(false)
      const run = (fn) => { setBusy(true); fn().catch((e) => setError(e.message)).finally(() => setBusy(false)) }
      const active = state?.active
      const sheets = state?.sheets || []
      return h('div', null,
        h('div', { style: { fontSize: 12, color: S.dim, marginBottom: 8, lineHeight: 1.6 } },
          '角色卡存档：一局结束时把当前调查员存到本地，下一局用「载入」或让 KP 调用 coc_load_sheet 调取。也可以导入/导出 JSON 角色卡。'),
        active
          ? h('div', { style: { border: S.border, borderRadius: 8, padding: 8, marginBottom: 10, background: S.card } },
            h('div', { style: { fontSize: 13, fontWeight: 600 } }, `当前调查员：${active.brief.name}`),
            small(`${active.brief.occupation || '—'} · HP ${active.brief.hp?.current}/${active.brief.hp?.max} · SAN ${active.brief.san} · LUCK ${active.brief.luck} · 技能 ${active.brief.skills}`),
            h('div', { style: { display: 'flex', gap: 6, marginTop: 8 } },
              input(campaign, setCampaign, '战役/模组名（可选）'),
              input(note, setNote, '备注（可选）'),
              btn('保存到本地存档', () => run(async () => {
                await api('sheet.save', { campaign, note })
                setNote(''); reload()
              }), { primary: true, disabled: busy })))
          : h('div', { style: { fontSize: 12, color: S.dim, marginBottom: 10 } }, '当前没有载入调查员卡。'),
        h('div', { style: { display: 'flex', gap: 6, alignItems: 'center', marginBottom: 6 } },
          h('label', { style: { fontSize: 12, padding: '4px 9px', border: S.border, borderRadius: 6, cursor: 'pointer' } },
            '导入角色卡 JSON…',
            h('input', {
              type: 'file', accept: '.json', style: { display: 'none' },
              onChange: async (e) => {
                const f = e.target.files && e.target.files[0]
                e.target.value = ''
                if (!f) return
                const t = await f.text()
                run(async () => {
                  await api('characters.import', { json: t })
                  reload()
                })
              },
            })),
          small('支持单张卡或数组')),
        sheets.length === 0 ? small('（没有角色卡）') : sheets.map((s) => h('div', { key: s.name + s.source }, row([
          h('div', { style: { flex: 1, minWidth: 0 } },
            h('div', { style: { fontSize: 13 } }, s.name),
            small(`${s.occupation || '—'} · HP ${s.hp} SAN ${s.san} · ${s.source}${s.campaign ? ' · ' + s.campaign : ''}${s.savedAt ? ' · ' + String(s.savedAt).slice(0, 10) : ''}`)),
          btn('载入', () => run(async () => { await api('characters.load', { name: s.name }); reload() })),
          btn('导出', () => run(async () => {
            const d = await api('characters.export', { name: s.name })
            download(d.filename, JSON.stringify(d.json, null, 2))
          })),
          s.source !== '自带' ? btn('删除', () => {
            if (!confirm(`删除角色「${s.name}」？`)) return
            run(async () => { await api('characters.delete', { name: s.name }); reload() })
          }) : null,
        ]))))
    }

    /* ---------- 主组件 ---------- */
    function CoCSettings({ visible }) {
      const [tab, setTab] = React.useState('modules')
      const { state, error, setError, reload } = useData(visible)
      const tabs = [['modules', '模组'], ['library', '规则书'], ['characters', '角色卡']]
      return h('div', { style: { padding: '10px 12px 24px', fontSize: 13, color: 'var(--dsw-alias-text-primary,#e6e6ea)', boxSizing: 'border-box', width: '100%', height: '100%', minHeight: 0, flex: '1 1 auto', overflowY: 'auto', overflowX: 'hidden' } },
        h('div', { style: { display: 'flex', gap: 4, marginBottom: 10 } },
          tabs.map(([k, l]) => h('button', {
            key: k, onClick: () => setTab(k),
            style: {
              fontSize: 12, padding: '4px 10px', borderRadius: 999, cursor: 'pointer',
              border: S.border, color: tab === k ? '#0b0b10' : 'inherit',
              background: tab === k ? S.accent : 'transparent',
            },
          }, l))),
        error ? h('div', {
          style: { border: '1px solid var(--dsw-alias-state-error-primary,#f2a1a1)', color: 'var(--dsw-alias-state-error-primary,#f2a1a1)', borderRadius: 6, padding: '6px 8px', marginBottom: 8, fontSize: 12, whiteSpace: 'pre-wrap' },
          onClick: () => setError(''),
        }, error) : null,
        !state && !error ? small('加载中…') : null,
        state && tab === 'modules' ? h(ModulesSection, { state, reload, setError }) : null,
        state && tab === 'library' ? h(LibrarySection, { state, reload, setError }) : null,
        state && tab === 'characters' ? h(CharacterSection, { state, reload, setError }) : null)
    }

    const inject = ['betterSidebar']
    function apply(ctx) {
      ctx.effect(() => {
        const service = ctx.get('betterSidebar')
        if (!service) return
        return service.registerTab({
          id: 'coc7e:settings',
          title: '克苏鲁跑团',
          description: '模组、规则书、角色卡的导入导出与存档',
          order: 45,
          component: (props) => h(CoCSettings, props || {}),
        })
      }, 'coc7e: sidebar settings tab')
    }

    exports.name = 'coc7e-client'
    exports.apply = apply
    exports.inject = inject
    return module.exports
  },
})
