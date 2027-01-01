'use strict'
/**
 * 内置 Subsonic 桥接适配器（lx-harbor / lx-subsonic-bridge）
 *
 * 把「落雪音源脚本 → Subsonic 兼容服务」当作猎手的一个灌入目标：
 *  - 默认账号在统一服务首次启动时自动创建（type='subsonic', builtin=true）
 *  - 内置账号走同机回环 + 进程内随机令牌，不依赖/不保存桥接密码，改密码也不会失联
 *  - 外部地址的 lx-harbor / lx-subsonic-bridge 用 HTTP Basic（Subsonic 用户名密码）接入
 *
 * 统一接口：verify / list / upload / importUrl / toggle / remove / setPlatforms / validate / baseUrl
 * 桥接侧实现见 src/bridge/control-api.mjs（/_lxharbor/v1/*）。
 */
const crypto = require('crypto')
const net = require('../net')

function baseUrl(acct) {
  const raw = String((acct && acct.url) || '').replace(/\/+$/, '')
  // 内置在线音源强制走本机回环地址：内部令牌只允许回环来源（control-api authorized），
  // 若账号里存的是对外地址（如 192.168.x.x，1.0.7~1.0.8 表单会写入 location.origin），
  // 从该地址进来的连接来源不是回环，令牌会被拒（401）。LXHARBOR_BRIDGE_URL 由统一入口
  // server.mjs 注入，始终是 127.0.0.1:对外端口；不经统一入口启动时退回账号原地址。
  if (acct && acct.builtin && process.env.LXHARBOR_BRIDGE_URL) {
    return String(process.env.LXHARBOR_BRIDGE_URL).replace(/\/+$/, '')
  }
  return raw
}

function sha256Str(s) { return crypto.createHash('sha256').update(String(s), 'utf8').digest('hex') }

function authHeaders(acct) {
  const headers = { 'Content-Type': 'application/json' }
  const token = process.env.LXHARBOR_INTERNAL_TOKEN || ''
  if (acct && acct.builtin && token) {
    headers['X-LxHarbor-Internal'] = token
    return headers
  }
  const user = String((acct && acct.username) || '')
  const pass = String((acct && acct.password) || '')
  headers.Authorization = 'Basic ' + Buffer.from(`${user}:${pass}`, 'utf8').toString('base64')
  return headers
}

async function req(acct, method, path, body) {
  if (!baseUrl(acct)) return { ok: false, status: 0, data: { message: '未配置服务地址' }, text: '' }
  const init = { method, headers: authHeaders(acct) }
  if (body !== undefined) init.body = JSON.stringify(body)
  let res
  try {
    res = await net.fetchWithTimeout(baseUrl(acct) + path, init, (acct && acct.timeoutMs) || 25000)
  } catch (e) {
    return { ok: false, status: 0, data: { message: '无法连接：' + String((e && e.message) || e) }, text: '' }
  }
  const text = await res.text()
  let data = null
  try { data = JSON.parse(text) } catch (e) { data = null }
  return { ok: res.ok, status: res.status, data, text }
}

function errMsg(r, fallback) {
  const d = r && r.data
  return (d && (d.message || d.error)) || fallback || `HTTP ${r && r.status}`
}

function safeFilename(name, fallback) {
  let base = String(name || '').trim() || fallback || 'source.js'
  base = base.replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim()
  if (!/\.js$/i.test(base)) base += '.js'
  if (base.length > 110) base = base.slice(0, 107) + '.js'
  return base || 'source.js'
}

async function verify(acct) {
  const r = await req(acct, 'GET', '/_lxharbor/v1/ping')
  if (r.ok && r.data && r.data.ok) {
    const src = Array.isArray(r.data.enabledSources) && r.data.enabledSources.length
      ? `启用平台 ${r.data.enabledSources.join('/')}` : '暂无可用平台'
    return { ok: true, msg: `已连接 Subsonic 桥接（${r.data.scripts || 0} 个脚本，${src}）` }
  }
  if (r.status === 401) {
    if (acct && acct.builtin) {
      return { ok: false, msg: '认证失败：内置在线音源走内部令牌自动认证，无需用户名密码；请经统一入口重启服务后重试' }
    }
    return { ok: false, msg: '认证失败：请填写 Subsonic 用户名与密码' }
  }
  return { ok: false, msg: errMsg(r, '连接 Subsonic 桥接失败') }
}

async function list(acct) {
  const r = await req(acct, 'GET', '/_lxharbor/v1/sources')
  if (!r.ok || !r.data || !r.data.ok) throw new Error(errMsg(r, '读取桥接音源列表失败'))
  return (Array.isArray(r.data.scripts) ? r.data.scripts : [])
    .filter(s => s && s.managed !== false)
    .map(s => ({
      id: s.id,
      name: s.name || s.id,
      enabled: s.enabled !== false,
      owner: 'subsonic',
      supportedSources: Array.isArray(s.sources) ? s.sources.slice() : [],
      disabledSources: Array.isArray(s.disabledSources) ? s.disabledSources.slice() : [],
      filename: s.baseFile || s.id,
      version: s.version || '',
      size: s.size,
      managed: true,
      inited: s.inited !== false,
      error: s.error || null
    }))
}

async function remove(acct, id) {
  const r = await req(acct, 'POST', '/_lxharbor/v1/sources/delete', { id })
  if (r.ok && r.data && r.data.ok) return { success: true }
  // 已不存在视为删除成功：支持猎手「删空后重灌」「替换时旧版已被别处删掉」等场景
  if (r.status === 404 || /不存在|not_found/.test(errMsg(r, ''))) return { success: true, alreadyGone: true }
  return { success: false, message: errMsg(r, '删除桥接音源失败') }
}

async function toggle(acct, id, enabled, opts) {
  const r = await req(acct, 'POST', '/_lxharbor/v1/sources/toggle', { id, enabled: !!enabled })
  if (r.ok && r.data && r.data.ok) return { success: true, enabled: r.data.enabled !== false }
  return { success: false, message: errMsg(r, '切换桥接音源状态失败') }
}

async function setPlatforms(acct, id, disabledSources) {
  const r = await req(acct, 'POST', '/_lxharbor/v1/sources/platforms', {
    id,
    disabledSources: Array.isArray(disabledSources) ? disabledSources : []
  })
  if (r.ok && r.data && r.data.ok) return { success: true, disabledSources: r.data.disabledSources || [] }
  return { success: false, message: errMsg(r, '更新桥接平台开关失败') }
}

async function afterUpload(acct, r) {
  if (!r.ok || !r.data || !r.data.ok) return { success: false, message: errMsg(r, '灌入 Subsonic 桥接失败') }
  const d = r.data
  const out = {
    success: true,
    id: d.id,
    name: d.name || d.id,
    platforms: (d.script && d.script.sources) || d.platforms || [],
    enabled: d.enabled !== false
  }
  // 桥接默认上传即启用；账号显式选择「灌入后不启用」时再停用
  if (acct && acct.enableAfterImport === false && out.id) {
    const t = await toggle(acct, out.id, false, { reason: 'after-import' })
    out.enabled = false
    if (!t.success) out.message = '已灌入但停用失败：' + t.message
  }
  return out
}

/**
 * 上传脚本内容。桥接按文件名保存、不按 @name 生成 id：
 *  - 优先使用 @name 派生的文件名（便于用户在 sources 目录里认出来）
 *  - 若同名文件已存在（通常是另一个同名但内容不同的脚本），自动加内容哈希后缀重试，绝不改脚本正文
 */
async function upload(acct, content, filename) {
  const code = String(content == null ? '' : content)
  const preferred = safeFilename(filename || 'source.js')
  let r = await req(acct, 'POST', '/_lxharbor/v1/sources/upload', { filename: preferred, content: code, overwrite: false })
  if (r.status === 409) {
    const ext = preferred.endsWith('.js') ? '.js' : ''
    const stem = ext ? preferred.slice(0, -3) : preferred
    const alt = `${stem}-${sha256Str(code).slice(0, 8)}${ext || '.js'}`
    r = await req(acct, 'POST', '/_lxharbor/v1/sources/upload', { filename: alt, content: code, overwrite: false })
  }
  return afterUpload(acct, r)
}

async function importUrl(acct, url, filename) {
  let r = await req(acct, 'POST', '/_lxharbor/v1/sources/import', {
    url: String(url || ''),
    filename: filename ? safeFilename(filename) : undefined,
    overwrite: false
  })
  if (r.status === 409 && filename) {
    const preferred = safeFilename(filename)
    const alt = `${preferred.slice(0, -3)}-${Date.now().toString(36)}.js`
    r = await req(acct, 'POST', '/_lxharbor/v1/sources/import', { url: String(url || ''), filename: alt, overwrite: false })
  }
  return afterUpload(acct, r)
}

async function validate(acct, code) {
  const ping = await req(acct, 'GET', '/_lxharbor/v1/ping')
  return { status: ping.status, data: ping.data, text: ping.text, codeLength: String(code || '').length }
}

function baseUrlPublic(acct) {
  const u = baseUrl(acct)
  return u.endsWith('/rest') ? u : u + '/rest'
}

function targetUsername(acct) { return 'subsonic' }
function isPublicSource() { return true }

module.exports = {
  kind: 'subsonic',
  // 桥接按文件名存脚本，不按 @name 生成 id：同名脚本可以并存，不需要猎手做改名规避
  uniqueName: false,
  verify, list, upload, importUrl, toggle, remove, setPlatforms, validate,
  baseUrl: baseUrlPublic, targetUsername, isPublicSource
}
