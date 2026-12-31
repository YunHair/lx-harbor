/**
 * 「Subsonic调试」原生视图（1.0.5 起整合进主界面左侧栏）
 * 原独立 /debug 页面的功能全部搬到这里，复用工作台登录会话与 /debug/api/* 接口：
 *   服务状态、告警、音源脚本管理、搜索测试、播放器、Subsonic API 控制台、运行日志、清空缓存。
 * 所有界面元素都使用工作台统一主题变量与组件风格，随明暗主题切换。
 */
;(function () {
  'use strict'
  if (window.__sdLoaded) return
  window.__sdLoaded = true

  const SOURCE_NAMES = { kw: '酷我', kg: '酷狗', tx: 'QQ', wy: '网易云', mg: '咪咕' }
  const API_PRESETS = {
    ping: {},
    getScanStatus: {},
    search3: { query: '晴天', songCount: 5, albumCount: 0, artistCount: 0 },
    getSong: { id: '' },
    getAlbum: { id: '' },
    getArtist: { id: '' },
    getCoverArt: { id: '', size: 300 },
    getLyricsBySongId: { id: '' },
    getStarred2: {},
    getPlaylists: {},
  }
  const state = {
    session: null,
    auth: null,
    query: '',
    tab: 'songs',
    songs: [],
    albums: [],
    artists: [],
    songMore: false,
    albumMore: false,
    artistMore: false,
    queue: [],
    queueIndex: -1,
    currentSong: null,
    quality: '320k',
    busy: false,
    sourceTab: 'file',
    pendingFile: null,
    dismissedAlerts: new Set(),
    currentTech: null,
    logsTimer: null,
    lastLogsAt: 0,
  }

  const $ = (sel, root = document) => root.querySelector(sel)
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel))

  function el(tag, attrs = {}, ...children) {
    const node = document.createElement(tag)
    for (const [k, v] of Object.entries(attrs || {})) {
      if (v == null || v === false) continue
      if (k === 'class') node.className = v
      else if (k === 'style') node.setAttribute('style', v)
      else if (k === 'text') node.textContent = v
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v)
      else if (k === 'dataset') Object.assign(node.dataset, v)
      else if (k in node && k !== 'list' && k !== 'form') {
        try { node[k] = v } catch { node.setAttribute(k, v) }
      } else {
        node.setAttribute(k, v)
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue
      node.append(child instanceof Node ? child : document.createTextNode(String(child)))
    }
    return node
  }

  function toastMsg(message, kind = '') {
    try {
      if (typeof toast === 'function') {
        toast(message, kind === 'error' ? 'err' : kind === 'ok' ? 'ok' : '')
        return
      }
    } catch {}
    window.alert(message)
  }

  function fmtDuration(sec) {
    const n = Math.max(0, Math.round(Number(sec) || 0))
    return `${Math.floor(n / 60)}:${String(n % 60).padStart(2, '0')}`
  }

  function authParams(extra = {}) {
    const a = state.auth
    const p = new URLSearchParams()
    if (a) {
      p.set('u', a.u)
      p.set('t', a.t)
      p.set('s', a.s)
      p.set('v', a.v)
      p.set('c', a.c)
    }
    p.set('f', 'json')
    for (const [k, v] of Object.entries(extra)) {
      if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
    }
    return p
  }

  function restUrl(method, extra = {}) {
    return `/rest/${method}.view?${authParams(extra).toString()}`
  }

  function sourceOfSong(song) {
    const p = String(song.path || '')
    const key = p.includes('/') ? p.split('/')[0] : ''
    return key ? { key, name: SOURCE_NAMES[key] || key } : { key: '', name: '—' }
  }

  function sourceOfId(id) {
    const m = /^(?:alb|art)_([a-z]+)_/.exec(String(id || ''))
    const key = m ? m[1] : ''
    return key ? { key, name: SOURCE_NAMES[key] || key } : { key: '', name: '—' }
  }

  function sourceBadge(info) {
    if (!info || !info.key) return null
    return el('span', { class: 'badge gray', text: info.name })
  }

  function coverNode(coverArt, label = '无封面') {
    if (!coverArt) return el('div', { class: 'sd-cover', text: label })
    const img = el('img', {
      src: restUrl('getCoverArt', { id: coverArt, size: 240 }),
      alt: '',
      loading: 'lazy',
      onerror: (e) => { const parent = e.target.parentElement; if (parent) parent.textContent = '无封面' },
    })
    return el('div', { class: 'sd-cover' }, img)
  }

  async function apiCall(method, extra = {}) {
    const url = restUrl(method, extra)
    const t0 = performance.now()
    const resp = await fetch(url, { cache: 'no-store' })
    const ms = Math.round(performance.now() - t0)
    if (method === 'getCoverArt' || method === 'stream' || method === 'download') {
      return { url, status: resp.status, ms, contentType: resp.headers.get('content-type') || '', blob: await resp.blob() }
    }
    let json = null
    try { json = await resp.json() } catch {}
    const sub = json && json['subsonic-response']
    if (!resp.ok || !sub) throw new Error(`HTTP ${resp.status}`)
    if (sub.status !== 'ok') throw new Error(`${(sub.error && sub.error.message) || '请求失败'} (code ${(sub.error && sub.error.code) ?? '?'})`)
    return { url, status: resp.status, ms, data: sub }
  }

  function setConn(ok, text) {
    const node = $('#sdConn')
    if (!node) return
    node.className = 'badge ' + (ok ? 'ok' : 'fail')
    node.textContent = text
  }

  function stat(label, valueNode) {
    return el('div', { class: 'sd-stat' }, el('small', { text: label }), valueNode)
  }

  function renderOverview() {
    const s = state.session
    if (!s) return
    const ver = $('#sdVersion')
    if (ver) ver.textContent = `v${s.version}`
    const grid = $('#sdStats')
    if (grid) {
      grid.replaceChildren()
      grid.append(stat('Subsonic 地址', el('b', { text: location.origin })))
      grid.append(stat('用户名', el('b', { text: s.user })))
      grid.append(stat('运行时间', el('b', { text: `${Math.floor(s.uptime_s / 3600)}h ${Math.floor((s.uptime_s % 3600) / 60)}m ${s.uptime_s % 60}s` })))
      grid.append(stat('启用平台', el('div', { class: 'sd-badges' }, ...(s.enabledSources.length ? s.enabledSources.map((id) => sourceBadge({ key: id, name: SOURCE_NAMES[id] || id })) : [el('span', { class: 'muted', text: '无' })]))))
      grid.append(stat('最高音质', el('b', { text: s.settings.maxQuality })))
      grid.append(stat('搜索超时', el('b', { text: `${s.settings.searchTimeoutMs} ms` })))
      grid.append(stat('日志级别', el('b', { text: s.settings.logLevel })))
      grid.append(stat('已加载脚本', el('b', { text: String((s.scripts || []).length) })))
    }
    renderAlerts()
    renderScripts()
  }

  function renderAlerts() {
    const box = $('#sdAlerts')
    if (!box) return
    box.replaceChildren()
    const alerts = ((state.session && state.session.alerts) || []).filter((a) => !state.dismissedAlerts.has(a.key))
    for (const alert of alerts) {
      const actions = el('div', { class: 'sd-alert-actions' })
      if (alert.updateUrl) {
        actions.append(el('a', { class: 'btn btn-sm ghost', href: alert.updateUrl, target: '_blank', rel: 'noopener noreferrer', text: '打开更新页' }))
      }
      actions.append(el('button', {
        type: 'button', class: 'btn btn-sm', text: '知道了',
        onclick: () => { state.dismissedAlerts.add(alert.key); renderAlerts() },
      }))
      box.append(el('div', { class: 'sd-alert' },
        el('div', { class: 'sd-alert-main' },
          el('b', { text: `音源更新提示 · ${alert.script}` }),
          el('pre', { text: alert.log || '该音源提示有新版本' }),
          el('span', { class: 'muted', text: `${alert.local || ''}${alert.version ? ' · 当前 v' + alert.version : ''}${alert.updateUrl ? '' : ' · 未提供更新地址'}` }),
        ),
        actions,
      ))
    }
    if (state.session && state.session.settings && state.session.settings.defaultPassword) {
      box.append(el('div', { class: 'sd-alert warn' },
        el('div', { class: 'sd-alert-main' },
          el('b', { text: '安全提示' }),
          el('span', { class: 'muted', text: '当前仍在使用默认密码 trackferry，请到左侧「Subsonic设置」修改用户名和密码。' }),
        ),
        el('button', { type: 'button', class: 'btn btn-sm', text: '去修改', onclick: () => { const nav = document.querySelector('.nav-item[data-view="subsonic"]'); if (nav) nav.click() } }),
      ))
    }
  }

  function renderScripts() {
    const box = $('#sdScriptList')
    if (!box) return
    box.replaceChildren()
    const scripts = (state.session && state.session.scripts) || []
    if (!scripts.length) {
      box.append(el('p', { class: 'muted', text: '还没有加载任何音源脚本。可以在下方添加，或到「音源库」页采集并灌入。' }))
      return
    }
    for (const script of scripts) {
      const status = script.inited && !script.error
        ? el('span', { class: 'badge ok', text: '已就绪' })
        : el('span', { class: 'badge fail', text: script.error ? `失败：${script.error}` : '未初始化' })
      const srcBadges = (script.sources || []).map((id) => sourceBadge({ key: id, name: SOURCE_NAMES[id] || id }))
      const sizeKb = Math.round(((script.size || 0) / 1024) * 10) / 10
      const actions = el('div', { class: 'sd-row-actions' })
      if (script.managed) {
        actions.append(el('button', { type: 'button', class: 'btn btn-sm danger-ghost', text: '删除', onclick: () => deleteSource(script.file) }))
      } else {
        actions.append(el('span', { class: 'muted', text: '外部脚本' }))
      }
      box.append(el('div', { class: 'sd-source-row' },
        el('div', { class: 'grow' },
          el('div', {}, el('b', { text: script.name }), ' ', el('span', { class: 'muted', text: `v${script.version || '?'} · ${script.file} · ${sizeKb} KB` })),
          el('div', { class: 'sd-badges', style: 'margin-top:4px' }, ...srcBadges),
        ),
        status,
        actions,
      ))
    }
  }

  async function deleteSource(fileName) {
    if (!confirm(`确定删除音源脚本 ${fileName} 吗？删除后对应平台会立即失效。`)) return
    try {
      const resp = await fetch('/debug/api/sources/delete', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ file: fileName }),
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok || !data.ok) throw new Error(data.message || data.error || `HTTP ${resp.status}`)
      toastMsg(`已删除音源：${fileName}`, 'ok')
      await loadSession()
      await loadLogs()
    } catch (err) {
      toastMsg(`删除失败：${err.message}`, 'error')
    }
  }

  async function addSource() {
    const overwrite = $('#sdSourceOverwrite').checked
    let payload
    if (state.sourceTab === 'file') {
      if (!state.pendingFile) { toastMsg('请先选择 .js 文件', 'error'); return }
      payload = { filename: state.pendingFile.name, content: state.pendingFile.content, overwrite }
    } else if (state.sourceTab === 'paste') {
      const filename = $('#sdSourcePasteName').value.trim() || `pasted-${Date.now()}.js`
      const content = $('#sdSourcePasteContent').value
      if (!content.trim()) { toastMsg('请粘贴 JS 内容', 'error'); return }
      payload = { filename, content, overwrite }
    } else {
      const url = $('#sdSourceUrl').value.trim()
      if (!url) { toastMsg('请输入音源脚本链接', 'error'); return }
      payload = { url, overwrite }
      const filename = $('#sdSourceUrlName').value.trim()
      if (filename) payload.filename = filename
    }
    const btn = $('#sdAddSourceBtn')
    btn.disabled = true
    btn.textContent = '正在添加…'
    try {
      const resp = await fetch('/debug/api/sources/add', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      })
      const data = await resp.json().catch(() => ({}))
      if (!resp.ok || !data.ok) throw new Error(data.message || data.error || `HTTP ${resp.status}`)
      toastMsg(`已添加音源：${(data.script && data.script.name) || payload.filename || 'OK'}`, 'ok')
      state.pendingFile = null
      $('#sdSourceFile').value = ''
      $('#sdSourceFileInfo').textContent = '选择 .js 文件（最大 2MB）'
      $('#sdSourcePasteContent').value = ''
      $('#sdSourceUrl').value = ''
      $('#sdSourceUrlName').value = ''
      $('#sdSourceOverwrite').checked = false
      await loadSession()
      await loadLogs()
    } catch (err) {
      toastMsg(`添加失败：${err.message}`, 'error')
    } finally {
      btn.disabled = false
      btn.textContent = '添加音源'
    }
  }

  async function loadSession() {
    const resp = await fetch('/debug/api/session', { cache: 'no-store' })
    if (!resp.ok) throw new Error(resp.status === 401 ? '未登录工作台' : `HTTP ${resp.status}`)
    const data = await resp.json()
    state.session = data
    state.auth = data.auth
    renderOverview()
    setConn(true, '已连接')
    const meta = $('#sdSessionMeta')
    if (meta) meta.textContent = `lx-harbor ${data.version} · 已加载 ${(data.scripts || []).length} 个脚本 · 已启用 ${(data.enabledSources || []).length} 个平台`
  }

  function setBusy(busy) {
    state.busy = busy
    const btn = $('#sdSearchBtn')
    if (btn) btn.disabled = busy
  }

  async function doSearch() {
    const q = $('#sdSearchInput').value.trim()
    if (!q) { toastMsg('请输入搜索关键词'); return }
    state.query = q
    state.songs = []
    state.albums = []
    state.artists = []
    state.songMore = state.albumMore = state.artistMore = false
    setBusy(true)
    $('#sdSearchMeta').textContent = `正在搜索“${q}”…`
    try {
      const res = await apiCall('search3', {
        query: q, songCount: 20, songOffset: 0, albumCount: 10, albumOffset: 0, artistCount: 10, artistOffset: 0,
      })
      const r = res.data.searchResult3 || {}
      state.songs = r.song || []
      state.albums = r.album || []
      state.artists = r.artist || []
      state.songMore = state.songs.length >= 20
      state.albumMore = state.albums.length >= 10
      state.artistMore = state.artists.length >= 10
      $('#sdSearchMeta').textContent = `“${q}” · ${state.songs.length} 首歌曲 · ${state.albums.length} 张专辑 · ${state.artists.length} 位歌手 · ${res.ms}ms`
      renderResults()
    } catch (err) {
      $('#sdSearchMeta').textContent = `搜索失败：${err.message}`
      toastMsg(`搜索失败：${err.message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  async function loadMore() {
    if (state.busy || !state.query) return
    setBusy(true)
    try {
      if (state.tab === 'songs') {
        const res = await apiCall('search3', { query: state.query, songCount: 20, songOffset: state.songs.length, albumCount: 0, artistCount: 0 })
        const more = (res.data.searchResult3 && res.data.searchResult3.song) || []
        const seen = new Set(state.songs.map((s) => s.id))
        for (const s of more) if (!seen.has(s.id)) { state.songs.push(s); seen.add(s.id) }
        state.songMore = more.length >= 20
      } else if (state.tab === 'albums') {
        const res = await apiCall('search3', { query: state.query, songCount: 0, artistCount: 0, albumCount: 10, albumOffset: state.albums.length })
        const more = (res.data.searchResult3 && res.data.searchResult3.album) || []
        const seen = new Set(state.albums.map((a) => a.id))
        for (const a of more) if (!seen.has(a.id)) { state.albums.push(a); seen.add(a.id) }
        state.albumMore = more.length >= 10
      } else {
        const res = await apiCall('search3', { query: state.query, songCount: 0, albumCount: 0, artistCount: 10, artistOffset: state.artists.length })
        const more = (res.data.searchResult3 && res.data.searchResult3.artist) || []
        const seen = new Set(state.artists.map((a) => a.id))
        for (const a of more) if (!seen.has(a.id)) { state.artists.push(a); seen.add(a.id) }
        state.artistMore = more.length >= 10
      }
      renderResults()
    } catch (err) {
      toastMsg(`加载更多失败：${err.message}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  function renderResults() {
    const setCnt = (id, n) => { const node = $(id); if (node) node.textContent = String(n) }
    setCnt('#sdCntSongs', state.songs.length)
    setCnt('#sdCntAlbums', state.albums.length)
    setCnt('#sdCntArtists', state.artists.length)
    $$('#sdResultTabs .seg-btn').forEach((btn) => btn.classList.toggle('active', btn.dataset.tab === state.tab))
    const box = $('#sdResults')
    const moreRow = $('#sdMoreRow')
    if (!box || !moreRow) return
    box.replaceChildren()
    moreRow.replaceChildren()
    if (state.tab === 'songs') {
      if (!state.songs.length) box.append(el('p', { class: 'muted', text: '没有找到歌曲。' }))
      else box.append(renderSongList(state.songs))
      if (state.songMore) moreRow.append(el('button', { type: 'button', class: 'btn btn-sm', text: '加载更多歌曲', onclick: loadMore }))
    } else if (state.tab === 'albums') {
      if (!state.albums.length) box.append(el('p', { class: 'muted', text: '没有找到专辑。' }))
      else {
        const grid = el('div', { class: 'sd-card-grid' })
        for (const album of state.albums) {
          grid.append(el('button', { type: 'button', class: 'sd-mini-card', onclick: () => openAlbum(album.id) },
            coverNode(album.coverArt, '无封面'),
            el('b', { text: album.name || '未命名专辑' }),
            el('small', { text: `${album.artist || '未知歌手'} · ${album.songCount || 0} 首` }),
            sourceBadge(sourceOfId(album.id)),
          ))
        }
        box.append(grid)
      }
      if (state.albumMore) moreRow.append(el('button', { type: 'button', class: 'btn btn-sm', text: '加载更多专辑', onclick: loadMore }))
    } else {
      if (!state.artists.length) box.append(el('p', { class: 'muted', text: '没有找到歌手。' }))
      else {
        const grid = el('div', { class: 'sd-card-grid' })
        for (const artist of state.artists) {
          grid.append(el('button', { type: 'button', class: 'sd-mini-card', onclick: () => openArtist(artist.id) },
            coverNode(artist.coverArt, '无头像'),
            el('b', { text: artist.name || '未知歌手' }),
            el('small', { text: `${artist.albumCount || 0} 张专辑` }),
            sourceBadge(sourceOfId(artist.id)),
          ))
        }
        box.append(grid)
      }
      if (state.artistMore) moreRow.append(el('button', { type: 'button', class: 'btn btn-sm', text: '加载更多歌手', onclick: loadMore }))
    }
  }

  function renderSongList(songs) {
    const list = el('ol', { class: 'sd-song-list' })
    for (const song of songs) {
      const src = sourceOfSong(song)
      const actions = el('div', { class: 'sd-song-actions' },
        el('button', { type: 'button', class: 'sd-mini-btn', text: '播放', onclick: () => playQueue(songs, songs.indexOf(song)) }),
        el('button', { type: 'button', class: 'sd-mini-btn', text: '详情', onclick: () => showSongDetail(song) }),
        song.albumId ? el('button', { type: 'button', class: 'sd-mini-btn', text: '专辑', onclick: () => openAlbum(song.albumId) }) : null,
        song.artistId ? el('button', { type: 'button', class: 'sd-mini-btn', text: '歌手', onclick: () => openArtist(song.artistId) }) : null,
        song.coverArt ? el('button', { type: 'button', class: 'sd-mini-btn', text: '封面', onclick: () => showCover(song) }) : null,
        el('button', { type: 'button', class: 'sd-mini-btn', text: '歌词', onclick: () => showLyrics(song) }),
        el('button', { type: 'button', class: 'sd-mini-btn dl', text: '下载', onclick: () => downloadSong(song) }),
      )
      list.append(el('li', { class: 'sd-song-row' },
        coverNode(song.coverArt, '—'),
        el('div', { class: 'sd-song-main' },
          el('b', { text: song.title || '未命名' }),
          el('small', { text: [song.artist, song.album, fmtDuration(song.duration)].filter(Boolean).join(' · ') }),
        ),
        sourceBadge(src),
        actions,
      ))
    }
    return list
  }

  function openDialog(title, nodes) {
    $('#sdDialogTitle').textContent = title
    $('#sdDialogBody').replaceChildren(...nodes)
    const dlg = $('#sdDialog')
    if (dlg && !dlg.open) dlg.showModal()
  }

  function closeDialog() {
    const dlg = $('#sdDialog')
    if (dlg && dlg.open) dlg.close()
  }

  async function showSongDetail(song) {
    try {
      const res = await apiCall('getSong', { id: song.id })
      openDialog(`歌曲详情 · ${song.title || ''}`, [el('pre', { class: 'sd-result', text: JSON.stringify(res.data.song, null, 2) })])
    } catch (err) { toastMsg(`读取歌曲失败：${err.message}`, 'error') }
  }

  async function openAlbum(id) {
    try {
      const res = await apiCall('getAlbum', { id })
      const album = res.data.album
      const songs = album.song || []
      const nodes = [el('div', { class: 'sd-detail-head' },
        coverNode(album.coverArt, '无封面'),
        el('div', {},
          el('h3', { text: album.name || '未命名专辑' }),
          el('p', { class: 'muted', text: [album.artist, `${songs.length} 首`, album.year || ''].filter(Boolean).join(' · ') }),
          el('div', { class: 'sd-detail-actions' },
            el('button', { type: 'button', class: 'btn btn-sm primary', text: '播放整张专辑', onclick: () => { playQueue(songs, 0); toastMsg('开始播放专辑', 'ok') } }),
          ),
        ),
      )]
      nodes.push(songs.length ? renderSongList(songs) : el('p', { class: 'muted', text: '这张专辑没有可播放的歌曲。' }))
      openDialog('专辑详情', nodes)
    } catch (err) { toastMsg(`读取专辑失败：${err.message}`, 'error') }
  }

  async function openArtist(id) {
    try {
      const res = await apiCall('getArtist', { id })
      const artist = res.data.artist
      const albums = artist.album || []
      const nodes = [el('div', { class: 'sd-detail-head' },
        coverNode(artist.coverArt, '无头像'),
        el('div', {},
          el('h3', { text: artist.name || '未知歌手' }),
          el('p', { class: 'muted', text: `${albums.length} 张专辑` }),
        ),
      )]
      if (!albums.length) nodes.push(el('p', { class: 'muted', text: '这位歌手没有专辑。' }))
      else {
        const grid = el('div', { class: 'sd-card-grid' })
        for (const album of albums) {
          grid.append(el('button', { type: 'button', class: 'sd-mini-card', onclick: () => openAlbum(album.id) },
            coverNode(album.coverArt, '无封面'),
            el('b', { text: album.name || '未命名专辑' }),
            el('small', { text: `${album.songCount || 0} 首` }),
          ))
        }
        nodes.push(grid)
      }
      openDialog('歌手详情', nodes)
    } catch (err) { toastMsg(`读取歌手失败：${err.message}`, 'error') }
  }

  function showCover(song) {
    if (!song.coverArt) return
    const url = restUrl('getCoverArt', { id: song.coverArt, size: 600 })
    openDialog(`封面 · ${song.title || ''}`, [
      el('img', { src: url, alt: '封面', class: 'sd-preview-img' }),
      el('p', { class: 'muted', text: url.replace(/t=[^&]+/, 't=***') }),
    ])
  }

  async function showLyrics(song) {
    try {
      const res = await apiCall('getLyricsBySongId', { id: song.id })
      const list = (res.data.lyricsList && res.data.lyricsList.structuredLyrics) || []
      const lines = []
      for (const item of list) {
        for (const line of item.line || []) {
          if (line.value) lines.push(line.start != null ? `[${line.start}ms] ${line.value}` : line.value)
        }
      }
      openDialog(`歌词 · ${song.title || ''}`, [
        lines.length ? el('pre', { class: 'sd-result', text: lines.join('\n') }) : el('p', { class: 'muted', text: '这首歌没有返回歌词。' }),
      ])
    } catch (err) { toastMsg(`读取歌词失败：${err.message}`, 'error') }
  }

  function streamUrl(song, quality = state.quality) {
    const extra = { id: song.id }
    if (quality === 'raw') {
      extra.format = 'raw'
      extra.maxBitRate = 0
    } else {
      extra.format = 'mp3'
      extra.maxBitRate = quality === '128k' ? 128 : 320
    }
    return restUrl('stream', extra)
  }

  function playQueue(songs, index = 0) {
    if (!songs || !songs.length) return
    state.queue = songs.slice()
    state.queueIndex = Math.max(0, Math.min(index, songs.length - 1))
    playCurrent()
  }

  function setVerify(kind, status, detail) {
    const box = $('#sdVerifyBox')
    if (!box) return
    box.className = 'sd-verify' + (kind ? ' ' + kind : '')
    $('#sdVerifyStatus').textContent = status
    $('#sdVerifyDetail').textContent = detail || ''
  }

  function sniffFormat(head) {
    const b = head
    const ascii = (from, to) => String.fromCharCode(...b.subarray(from, to))
    if (b.length >= 4 && ascii(0, 4) === 'fLaC') return { format: 'flac', lossless: true }
    if (b.length >= 12 && ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WAVE') return { format: 'wav', lossless: true }
    if (b.length >= 12 && ascii(4, 8) === 'ftyp') {
      const brand = ascii(8, 12).toLowerCase()
      return { format: brand.startsWith('alac') ? 'alac' : 'm4a', lossless: brand.startsWith('alac') }
    }
    if (b.length >= 4 && ascii(0, 4) === 'OggS') return { format: 'ogg', lossless: false }
    if (b.length >= 2 && (b[0] === 0xff && (b[1] & 0xe0) === 0xe0)) return { format: 'mp3', lossless: false }
    if (b.length >= 3 && ascii(0, 3) === 'ID3') return { format: 'mp3', lossless: false }
    return null
  }

  async function detectTech(url, knownTotal = 0, durationSec = 0) {
    let resp
    try {
      resp = await fetch(url, { headers: { Range: 'bytes=0-2047' }, cache: 'no-store' })
    } catch {
      return { format: 'unknown', lossless: false, label: '读取失败', kbps: 0 }
    }
    const ct = (resp.headers.get('content-type') || '').toLowerCase()
    const total = knownTotal || Number((resp.headers.get('content-range') || '').split('/').pop() || 0)
    const head = new Uint8Array(await resp.arrayBuffer().catch(() => new ArrayBuffer(0)))
    try { await resp.body?.cancel() } catch {}
    const sniff = sniffFormat(head)
    const fmt = sniff?.format || (ct.includes('flac') ? 'flac' : ct.includes('mp4') ? 'm4a' : ct.includes('mpeg') ? 'mp3' : 'unknown')
    const lossless = sniff ? sniff.lossless : /flac|alac|wav|ape|aiff/.test(fmt)
    const kbps = total && durationSec ? Math.round((total * 8) / durationSec / 1000) : 0
    const label = lossless ? `${fmt.toUpperCase()} 无损${kbps ? ' · ' + kbps + 'kbps' : ''}` : `${fmt.toUpperCase()} ${kbps ? kbps + 'kbps' : '有损'}`
    return { format: fmt, lossless, kbps, bytes: total, label, contentType: ct }
  }

  function renderTech(tech, extra = '') {
    const box = $('#sdTechLine')
    if (!box) return
    box.replaceChildren()
    if (!tech) return
    const cls = tech.format === 'unknown' ? 'unknown' : tech.lossless ? 'lossless' : 'lossy'
    box.append(el('span', { class: `sd-tech-badge ${cls}` }, el('b', { text: tech.lossless ? '无损' : '有损' }), ' ' + tech.label))
    if (tech.bytes) box.append(el('span', { class: 'sd-tech-badge' }, (tech.bytes / 1048576).toFixed(1) + ' MB'))
    if (extra) box.append(el('span', { class: 'sd-tech-badge unknown', text: extra }))
  }

  function safeFileName(song, ext) {
    const clean = (v) => String(v || '').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim()
    const parts = [clean(song.artist), clean(song.title)].filter(Boolean)
    return `${(parts.join(' - ') || 'track').slice(0, 120)}.${ext}`
  }

  function downloadUrl(song, mode) {
    const extra = { id: song.id }
    if (mode === 'flac') extra.format = 'flac'
    else if (mode === 'mp3-128') { extra.format = 'mp3'; extra.maxBitRate = '128' }
    else { extra.format = 'mp3'; extra.maxBitRate = '320' }
    return restUrl('download', extra)
  }

  async function downloadSong(song) {
    if (!song) { toastMsg('没有选中歌曲'); return }
    const mode = ($('#sdDownloadFormat') && $('#sdDownloadFormat').value) || 'flac'
    const url = downloadUrl(song, mode)
    const btn = $('#sdDownloadCurrent')
    if (btn) { btn.disabled = true; btn.textContent = '准备中…' }
    try {
      const tech = await detectTech(url, Number(song.size) || 0, Number(song.duration) || 0)
      const ext = tech.format === 'unknown' ? 'mp3' : tech.format
      const a = el('a', { href: url, download: safeFileName(song, ext) })
      document.body.append(a)
      a.click()
      a.remove()
      toastMsg(`开始下载：${safeFileName(song, ext)}（${tech.label}）`, 'ok')
    } catch (err) {
      toastMsg(`下载失败：${err.message}`, 'error')
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = '下载当前曲目' }
    }
  }

  async function verifyStream(song, url) {
    setVerify('', '校验中…', '正在检查是否整首、字节数是否正常')
    const t0 = performance.now()
    let resp
    try {
      resp = await fetch(url, { headers: { Range: 'bytes=0-1' }, cache: 'no-store' })
    } catch (err) {
      setVerify('bad', '连接失败', err.message)
      return { ok: false }
    }
    const ms = Math.round(performance.now() - t0)
    if (!resp.ok && resp.status !== 206) {
      const text = await resp.text().catch(() => '')
      let msg = ''
      try { msg = JSON.parse(text)['subsonic-response'].error.message } catch {}
      setVerify('bad', `取流失败（HTTP ${resp.status}）`, `${msg || text.slice(0, 200)}\n耗时 ${ms}ms`)
      return { ok: false }
    }
    const ct = resp.headers.get('content-type') || ''
    const range = resp.headers.get('content-range') || ''
    const bytes = Number((range.split('/').pop() || '0').replace(/\D/g, '')) || 0
    try { await resp.body?.cancel() } catch {}
    const meta = Number(song.duration) || 0
    const kbps = /mp4|m4a/.test(ct) ? 256 : 320
    const realSec = bytes ? Math.round((bytes * 8) / (kbps * 1000)) : 0
    const ratio = meta && realSec ? realSec / meta : 0
    const lines = [
      `类型 ${ct || '未知'} · 大小 ${(bytes / 1048576).toFixed(1)}MB · 耗时 ${ms}ms`,
      `元数据时长 ${meta}s，按 ${kbps}kbps 估算约 ${realSec}s（${ratio ? Math.round(ratio * 100) + '%' : '—'}）`,
    ]
    if (meta && ratio && ratio < 0.6) {
      setVerify('warn', '可能只有片段（短于整首）', lines.join('\n'))
      return { ok: true, short: true, bytes }
    }
    setVerify('ok', '整首可用', lines.join('\n'))
    return { ok: true, bytes, short: false }
  }

  async function playCurrent() {
    const song = state.queue[state.queueIndex]
    if (!song) return
    state.currentSong = song
    const audio = $('#sdAudio')
    const url = streamUrl(song)
    $('#sdNowPlaying').textContent = `${song.title || '未命名'}${song.artist ? ' — ' + song.artist : ''}`
    const check = await verifyStream(song, url)
    if (!check.ok) {
      toastMsg('这首放不了，看「运行日志」里的播放失败原因', 'error')
      return
    }
    audio.src = url
    audio.load()
    audio.play().catch((err) => {
      if (err && err.name !== 'AbortError') toastMsg(`播放失败：${err.message}`, 'error')
    })
    const tech = await detectTech(url, check.bytes || 0, Number(song.duration) || 0)
    state.currentTech = tech
    renderTech(tech, check.short ? '疑似片段' : '')
    $('#sdStreamInfo').textContent = `音质 ${state.quality} · ${url.replace(/t=[^&]+/, 't=***')}`
  }

  function bindPlayer() {
    const audio = $('#sdAudio')
    if (!audio) return
    audio.addEventListener('playing', () => { $('#sdStreamInfo').textContent = `正在播放 · 音质 ${state.quality}` })
    audio.addEventListener('waiting', () => { $('#sdStreamInfo').textContent = `缓冲中… · 音质 ${state.quality}` })
    audio.addEventListener('ended', () => {
      if (state.queueIndex + 1 < state.queue.length) {
        state.queueIndex += 1
        playCurrent()
      }
    })
    audio.addEventListener('error', () => {
      if (!audio.src) return
      const code = audio.error && audio.error.code
      $('#sdStreamInfo').textContent = `播放出错${code ? '（code ' + code + '）' : ''}`
      toastMsg('音频播放失败，可查看日志或换一个音源', 'error')
    })
    $('#sdQuality').addEventListener('change', async (e) => {
      state.quality = e.target.value
      if (state.currentSong) {
        const t = await detectTech(streamUrl(state.currentSong), 0, Number(state.currentSong.duration) || 0)
        state.currentTech = t
        renderTech(t, '切换后')
      }
      if (state.currentSong && !audio.paused) {
        const pos = audio.currentTime
        audio.src = streamUrl(state.currentSong)
        audio.load()
        audio.addEventListener('loadedmetadata', function once() {
          audio.removeEventListener('loadedmetadata', once)
          try { audio.currentTime = pos } catch {}
          audio.play().catch(() => {})
        }, { once: true })
      }
      $('#sdStreamInfo').textContent = `音质切换为 ${state.quality}`
    })
    $('#sdStopBtn').addEventListener('click', () => {
      audio.pause()
      audio.removeAttribute('src')
      audio.load()
      state.currentSong = null
      $('#sdNowPlaying').textContent = '未播放'
      $('#sdStreamInfo').textContent = '已停止'
    })
  }

  function initConsole() {
    const select = $('#sdApiMethod')
    if (!select) return
    for (const method of Object.keys(API_PRESETS)) select.append(el('option', { value: method, text: method }))
    const applyPreset = () => { $('#sdApiParams').value = JSON.stringify(API_PRESETS[select.value] || {}, null, 2) }
    select.addEventListener('change', applyPreset)
    applyPreset()
    $('#sdApiUseCurrent').addEventListener('click', () => {
      if (!state.currentSong) { toastMsg('还没有播放歌曲'); return }
      let params = {}
      try { params = JSON.parse($('#sdApiParams').value || '{}') } catch { params = {} }
      params.id = state.currentSong.id
      $('#sdApiParams').value = JSON.stringify(params, null, 2)
      toastMsg('已填入当前歌曲 ID', 'ok')
    })
    $('#sdApiSend').addEventListener('click', sendConsole)
  }

  async function sendConsole() {
    const method = $('#sdApiMethod').value
    let params
    try { params = JSON.parse($('#sdApiParams').value || '{}') } catch { toastMsg('参数不是合法 JSON', 'error'); return }
    const out = $('#sdApiResult')
    const url = restUrl(method, params)
    const masked = url.replace(/t=[^&]+/, 't=***')
    const t0 = performance.now()
    try {
      const resp = await fetch(url, { cache: 'no-store' })
      const ms = Math.round(performance.now() - t0)
      if (method === 'getCoverArt' || method === 'stream' || method === 'download') {
        const blob = await resp.blob()
        out.replaceChildren()
        out.append(el('div', { class: 'muted', text: `GET ${masked}\nHTTP ${resp.status} · ${ms}ms · ${resp.headers.get('content-type') || ''} · ${blob.size} bytes` }))
        if (resp.ok && (blob.type || '').startsWith('image/')) out.append(el('img', { src: URL.createObjectURL(blob), class: 'sd-preview-img', alt: '' }))
        else if (method !== 'stream') out.append(el('pre', { class: 'sd-result', text: await blob.text() }))
      } else {
        const text = await resp.text()
        let pretty = text
        try { pretty = JSON.stringify(JSON.parse(text), null, 2) } catch {}
        out.textContent = `GET ${masked}\nHTTP ${resp.status} · ${ms}ms\n\n${pretty}`
      }
    } catch (err) {
      out.textContent = `GET ${masked}\n请求失败：${err.message}`
      toastMsg(`请求失败：${err.message}`, 'error')
    }
  }

  async function loadAlerts() {
    try {
      const resp = await fetch('/debug/api/alerts?limit=20', { cache: 'no-store' })
      if (!resp.ok) return
      const data = await resp.json()
      if (!state.session) return
      state.session.alerts = data.alerts || []
      renderAlerts()
    } catch {}
  }

  async function loadLogs() {
    try {
      const params = new URLSearchParams({ limit: '200' })
      const level = $('#sdLogsLevel').value
      const q = $('#sdLogsQ').value.trim()
      if (level) params.set('level', level)
      if (q) params.set('q', q)
      const resp = await fetch(`/debug/api/logs?${params}`, { cache: 'no-store' })
      if (!resp.ok) return
      const data = await resp.json()
      const box = $('#sdLogs')
      const atBottom = box.scrollHeight - box.scrollTop - box.clientHeight < 40
      const entries = data.entries || []
      box.replaceChildren()
      if (!entries.length) box.textContent = '暂无日志'
      else {
        for (const entry of entries) {
          const when = (entry.local || new Date(entry.time).toLocaleString('zh-CN', { hour12: false })).slice(11, 19)
          const levelName = String(entry.level || 'info').toLowerCase()
          box.append(el('div', { class: `sd-log-line ${levelName}` },
            el('span', { class: 'sd-log-time', text: when }),
            el('span', { class: `sd-log-lvl ${levelName}`, text: levelName }),
            el('span', { class: 'sd-log-msg', text: entry.message }),
          ))
        }
      }
      if (atBottom) box.scrollTop = box.scrollHeight
      const failBox = $('#sdLogsFailures')
      failBox.replaceChildren()
      for (const f of (data.failureSummary || []).slice(0, 6)) {
        failBox.append(el('div', { class: 'sd-log-fail-item' },
          el('b', { text: f.script }),
          el('span', { text: `${f.source} ${f.quality}` }),
          el('span', { class: 'sd-log-fail-n', text: `失败 ${f.count} 次` }),
          el('span', { class: 'sd-log-fail-why', text: f.reason || '' }),
        ))
      }
    } catch {}
  }

  async function clearCache() {
    try {
      const resp = await fetch('/debug/api/clear-cache', { method: 'POST', cache: 'no-store' })
      const data = await resp.json()
      if (!data.ok) throw new Error(data.error || 'failed')
      const c = data.cleared || {}
      toastMsg(`缓存已清空：搜索结果 ${c.searchQueries ?? 0} / 页面 ${c.searchPages ?? 0} / 专辑 ${c.albums ?? 0} / 歌手 ${c.artists ?? 0} / 直链 ${c.urls ?? 0} / 封面 ${c.covers ?? 0}`, 'ok')
      loadLogs()
    } catch (err) {
      toastMsg(`清空缓存失败：${err.message}`, 'error')
    }
  }

  function bindEvents() {
    const on = (sel, ev, fn) => { const n = $(sel); if (n) n.addEventListener(ev, fn) }
    on('#sdSearchForm', 'submit', (e) => { e.preventDefault(); doSearch() })
    $$('#sdResultTabs .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => { state.tab = btn.dataset.tab; renderResults() })
    })
    on('#sdRefreshBtn', 'click', async () => {
      try {
        await loadSession()
        await loadLogs()
        toastMsg('状态已刷新', 'ok')
      } catch (err) { toastMsg(`刷新失败：${err.message}`, 'error') }
    })
    on('#sdClearCacheBtn', 'click', clearCache)
    on('#sdDownloadCurrent', 'click', () => {
      if (!state.currentSong) { toastMsg('先播放一首歌'); return }
      downloadSong(state.currentSong)
    })
    on('#sdDialogClose', 'click', closeDialog)
    const dlg = $('#sdDialog')
    if (dlg) dlg.addEventListener('click', (e) => { if (e.target === e.currentTarget) closeDialog() })
    on('#sdLogsLevel', 'change', loadLogs)
    let logSearchTimer = null
    const logQ = $('#sdLogsQ')
    if (logQ) logQ.addEventListener('input', () => { clearTimeout(logSearchTimer); logSearchTimer = setTimeout(loadLogs, 200) })
    on('#sdLogsClear', 'click', () => {
      const box = $('#sdLogs')
      if (box) box.textContent = '已清屏（服务端日志仍在，刷新后恢复）'
      const f = $('#sdLogsFailures')
      if (f) f.replaceChildren()
    })
    $$('#sdSourceTabs .seg-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.sourceTab = btn.dataset.sourceTab
        $$('#sdSourceTabs .seg-btn').forEach((b) => b.classList.toggle('active', b === btn))
        for (const name of ['file', 'paste', 'url']) {
          const panel = $('#sdPanel' + name.charAt(0).toUpperCase() + name.slice(1))
          if (panel) panel.hidden = name !== state.sourceTab
        }
      })
    })
    on('#sdSourceFile', 'change', async (e) => {
      const file = e.target.files && e.target.files[0]
      if (!file) {
        state.pendingFile = null
        $('#sdSourceFileInfo').textContent = '选择 .js 文件（最大 2MB）'
        return
      }
      if (file.size > 2 * 1024 * 1024) {
        toastMsg('文件超过 2MB 限制', 'error')
        e.target.value = ''
        state.pendingFile = null
        return
      }
      try {
        const content = await file.text()
        state.pendingFile = { name: file.name, content }
        $('#sdSourceFileInfo').textContent = `已选择：${file.name}（${file.size} 字节）`
      } catch (err) {
        toastMsg(`读取文件失败：${err.message}`, 'error')
        state.pendingFile = null
      }
    })
    on('#sdAddSourceBtn', 'click', addSource)
    bindPlayer()
    initConsole()
  }

  async function enter() {
    try {
      await loadSession()
    } catch (err) {
      setConn(false, '未连接')
      const box = $('#sdStats')
      if (box && !box.childElementCount) {
        box.replaceChildren(el('div', { class: 'sd-stat' }, el('small', { text: '连接失败' }), el('b', { text: err.message || String(err) })))
      }
    }
    await loadLogs()
    if (!state.logsTimer) {
      state.logsTimer = setInterval(() => {
        const view = $('#view-subsonic-debug')
        if (document.hidden || !view || !view.classList.contains('active')) return
        loadAlerts()
        const auto = $('#sdLogsAuto')
        if (!auto || auto.checked) loadLogs()
      }, 3000)
    }
  }

  let inited = false
  function init() {
    if (inited) return
    inited = true
    bindEvents()
    window.__sdEnter = enter
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', init)
  else init()
})()
