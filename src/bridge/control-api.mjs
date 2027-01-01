import { createHash, timingSafeEqual } from 'node:crypto'

function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest()
  const hb = createHash('sha256').update(String(b)).digest()
  return timingSafeEqual(ha, hb)
}

function isLoopback(address) {
  const a = String(address || '').replace(/^::ffff:/, '')
  return a === '127.0.0.1' || a === '::1'
}

function checkBasicAuth(req, config) {
  const header = req.headers.authorization || ''
  if (!header.startsWith('Basic ')) return false
  try {
    const decoded = Buffer.from(header.slice(6), 'base64').toString('utf8')
    const idx = decoded.indexOf(':')
    if (idx < 0) return false
    const user = decoded.slice(0, idx)
    const pass = decoded.slice(idx + 1)
    if (config.account) return config.account.verify(user, pass)
    return safeEqual(user, config.user) && safeEqual(pass, config.password)
  } catch {
    return false
  }
}

function authorized(req, config) {
  const token = process.env.LXHARBOR_INTERNAL_TOKEN || ''
  const provided = req.headers['x-lxharbor-internal']
  if (token && typeof provided === 'string' && provided.length === token.length && safeEqual(provided, token)) {
    // 内部令牌只允许同机回环调用（猎手适配器与桥接在同一进程）
    return isLoopback(req.socket && req.socket.remoteAddress)
  }
  return checkBasicAuth(req, config)
}

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

async function readJson(req, maxBytes = 3 * 1024 * 1024) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) {
      const err = new Error('请求体过大')
      err.status = 413
      err.code = 'too_large'
      throw err
    }
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    const err = new Error('请求体不是合法 JSON')
    err.status = 400
    err.code = 'bad_request'
    throw err
  }
}

function uploadResult(result) {
  const s = result.script || {}
  return {
    ok: true,
    id: s.id,
    name: s.name || s.id,
    file: s.id,
    enabled: s.enabled !== false,
    platforms: s.sources || [],
    activeSources: s.activeSources || [],
    disabledSources: s.disabledSources || [],
    script: s,
    scripts: result.scripts || [],
    enabledSources: result.enabledSources || [],
    capabilities: result.capabilities || {},
  }
}

/**
 * 猎手专属的桥接控制接口（/ _lxharbor / v1），与调试台分离：
 *  - 同机回环 + 进程内随机令牌（内置账号静默使用，不落盘）
 *  - 或标准 HTTP Basic（外部接入的 lx-harbor / lx-subsonic-bridge 实例）
 */
export function createControlHandler({ config, service, manager, logger }) {
  return async function handleControl(req, res, pathname) {
    try {
      if (!authorized(req, config)) {
        res.writeHead(401, {
          'WWW-Authenticate': 'Basic realm="lx-harbor control", charset="UTF-8"',
          'Content-Type': 'application/json; charset=utf-8',
          'Cache-Control': 'no-store',
        })
        res.end(JSON.stringify({ ok: false, error: 'unauthorized', message: '需要桥接账号认证' }))
        return true
      }

      if (pathname === '/_lxharbor/v1/ping' && req.method === 'GET') {
        const cap = service.runtime.capabilities()
        sendJson(res, 200, {
          ok: true,
          name: 'lx-harbor',
          version: '1.1.0',
          user: config.user,
          scripts: manager.describeScripts().length,
          enabledSources: service.enabledSources,
          capabilities: cap,
        })
        return true
      }

      if (pathname === '/_lxharbor/v1/sources' && req.method === 'GET') {
        sendJson(res, 200, { ok: true, ...manager.snapshot() })
        return true
      }

      if (pathname === '/_lxharbor/v1/sources/upload' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await manager.add({
          content: body.content,
          filename: body.filename,
          overwrite: body.overwrite === true,
        })
        sendJson(res, 200, uploadResult(result))
        return true
      }

      if (pathname === '/_lxharbor/v1/sources/import' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await manager.add({
          url: body.url,
          filename: body.filename,
          overwrite: body.overwrite === true,
        })
        sendJson(res, 200, uploadResult(result))
        return true
      }

      if (pathname === '/_lxharbor/v1/sources/delete' && req.method === 'POST') {
        const body = await readJson(req)
        const result = await manager.remove(body.id)
        sendJson(res, 200, { ok: true, deleted: result.deleted, ...manager.snapshot() })
        return true
      }

      if (pathname === '/_lxharbor/v1/sources/toggle' && req.method === 'POST') {
        const body = await readJson(req)
        const result = manager.setEnabled(body.id, body.enabled !== false)
        sendJson(res, 200, {
          ok: true,
          id: result.script && result.script.id,
          enabled: result.script ? result.script.enabled : body.enabled !== false,
          script: result.script,
        })
        return true
      }

      if (pathname === '/_lxharbor/v1/sources/platforms' && req.method === 'POST') {
        const body = await readJson(req)
        const result = manager.setPlatforms(body.id, body.disabledSources)
        sendJson(res, 200, {
          ok: true,
          id: result.script && result.script.id,
          disabledSources: result.script ? result.script.disabledSources : [],
          script: result.script,
        })
        return true
      }

      sendJson(res, 404, { ok: false, error: 'not_found', message: `未知接口：${pathname}` })
      return true
    } catch (err) {
      const status = err.status || 500
      logger.warn(`桥接控制接口失败 ${req.method} ${pathname}: ${err.message}`)
      sendJson(res, status, {
        ok: false,
        error: err.code || 'internal_error',
        message: err.message || '内部错误',
      })
      return true
    }
  }
}
