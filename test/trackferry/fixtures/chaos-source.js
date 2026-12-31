/**
 * @name TrackFerry Chaos Source
 * @description TrackFerry 兼容性深度测试用可控音源（按歌曲序号制造预览/失败/超时/降级场景）
 * @version 3.2.1
 * @author lx-harbor tests
 * @homepage https://github.com/YunHair/lx-harbor
 */

const { EVENT_NAMES, on, send } = globalThis.lx
const base = globalThis.__BRIDGE_BASE__ || 'http://127.0.0.1:7970'
const calls = {}
const sources = {}

for (const id of ['kw', 'kg', 'tx', 'wy', 'mg']) {
  sources[id] = {
    name: `Chaos ${id}`,
    type: 'music',
    actions: ['musicUrl'],
    qualitys: ['128k', '320k', 'flac'],
  }
}

const audio = (span) => `${base}/mock/audio?span=${span}`

on(EVENT_NAMES.request, ({ source, action, info }) => {
  if (action !== 'musicUrl') return Promise.reject(new Error(`unsupported action: ${action}`))
  const mi = (info && info.musicInfo) || {}
  const m = /(\d+)$/.exec(String(mi.songmid || ''))
  const idx = m ? Number(m[1]) : 1
  const q = String((info && info.type) || '320k')
  const key = `${source}|${q}|${idx}`
  calls[key] = (calls[key] || 0) + 1

  // 2 号：kw 320k 首次只给试听片段，第二次重新取链给完整音频（验证同源重取）
  if (idx === 2 && source === 'kw' && q === '320k' && calls[key] === 1) {
    return Promise.resolve(audio(15))
  }
  // 3 号：kw 永远只给试听片段（验证试听拦截与报错）
  if (idx === 3 && source === 'kw') {
    return Promise.resolve(audio(12))
  }
  // 4 号：kw 320k 取链抛错，128k 正常（验证同源音质降级）
  if (idx === 4 && source === 'kw') {
    if (q === '320k') return Promise.reject(new Error('模拟 320k 取链失败'))
    if (q === '128k') return Promise.resolve(audio(120))
  }
  // 5 号：kw 128k 返回 JSON 接口地址（验证非音频内容被拒绝）
  if (idx === 5 && source === 'kw') {
    if (q === '128k') return Promise.resolve(`${base}/rest/ping.view`)
    return Promise.reject(new Error('模拟取链失败'))
  }
  // 7 号：所有音质都永不返回（验证取链超时与整体不挂死）
  if (idx === 7) {
    return new Promise(() => {})
  }
  return Promise.resolve(audio(120))
})

send(EVENT_NAMES.inited, { status: true, openDevTools: false, sources })
