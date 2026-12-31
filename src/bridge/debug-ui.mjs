import fs from 'node:fs'
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto'
import { createSourceManager, MAX_SOURCE_BYTES } from './source-manager.mjs'

const HTML_PATH = new URL('./debug-ui.html', import.meta.url)
const HTML = fs.readFileSync(HTML_PATH, 'utf8')
const MAX_BODY_BYTES = 5 * 1024 * 1024

const md5 = (s) => createHash('md5').update(s).digest('hex')

function safeEqual(a, b) {
  const ha = createHash('sha256').update(String(a)).digest()
  const hb = createHash('sha256').update(String(b)).digest()
  return timingSafeEqual(ha, hb)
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

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function httpError(status, message, code = '') {
  const err = new Error(message)
  err.status = status
  err.code = code
  return err
}

async function readJsonBody(req, maxBytes = MAX_BODY_BYTES) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > maxBytes) throw httpError(413, '请求体过大')
    chunks.push(chunk)
  }
  if (!size) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    throw httpError(400, '请求体不是合法 JSON')
  }
}

export function createDebugHandler({ config, service, logger, startedAt, manager, sessionAuth }) {
  const sources = manager || createSourceManager({ config, service, logger })
  // 统一版：同一浏览器已登录 Web 工作台时，可直接进入调试台（设置页内嵌 / 新窗口）；
  // 未登录时仍按原逻辑要求 Subsonic 账号的 HTTP Basic 认证。
  const isAllowed = (req) => checkBasicAuth(req, config) || (typeof sessionAuth === 'function' && sessionAuth(req))

  async function addSource(req, res) {
    try {
      const body = await readJsonBody(req)
      const result = await sources.add(body)
      return sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      return sendJson(res, err.status || 500, {
        ok: false,
        error: err.code || 'add_failed',
        message: err.message || '添加音源失败',
      })
    }
  }

  async function deleteSource(req, res) {
    try {
      const body = await readJsonBody(req)
      const result = await sources.remove(body.file)
      return sendJson(res, 200, { ok: true, ...result })
    } catch (err) {
      return sendJson(res, err.status || 500, {
        ok: false,
        error: err.code || 'delete_failed',
        message: err.message || '删除音源失败',
      })
    }
  }

  return async function handleDebug(req, res) {
    const url = new URL(req.url || '/debug', 'http://localhost')
    const pathname = url.pathname

    // 忘记密码：凭服务器上生成的重置码即可重置，不需要已登录
    if (pathname === '/debug/api/account/reset' && req.method === 'POST') {
      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        return sendJson(res, err.status || 400, { ok: false, error: 'bad_request', message: err.message })
      }
      try {
        const r = config.account.resetWithCode({
          code: String(body.code || ''),
          newPassword: String(body.newPassword || ''),
        })
        config.user = r.user
        config.passwordIsDefault = false
        logger.warn(`通过重置码修改了 ${r.user} 的密码`)
        return sendJson(res, 200, { ok: true, user: r.user })
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.code || 'failed', message: err.message })
      }
    }

    if (!isAllowed(req)) {
      res.writeHead(401, {
        'WWW-Authenticate': 'Basic realm="lx-harbor debug", charset="UTF-8"',
        'Content-Type': 'text/plain; charset=utf-8',
        'Cache-Control': 'no-store',
      })
      res.end('需要登录：使用内置 Subsonic 账号（在 Web 工作台「设置 → 内置 Subsonic 桥接」里查看/修改）')
      return
    }

    if (pathname === '/debug' || pathname === '/debug/') {
      const body = Buffer.from(HTML)
      res.writeHead(200, {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Length': body.length,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
        'Content-Security-Policy':
          "default-src 'self'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; connect-src 'self'; frame-ancestors 'self'; base-uri 'none'",
      })
      res.end(req.method === 'HEAD' ? undefined : body)
      return
    }

    if (pathname === '/debug/api/session') {
      const salt = randomBytes(8).toString('hex')
      const token = config.account?.verifier ? config.account.verifier(salt) : md5(config.password + salt)
      const caps = service.runtime.capabilities()
      return sendJson(res, 200, {
        ok: true,
        name: 'lx-harbor',
        version: '1.0.4',
        uptime_s: Math.round((Date.now() - startedAt) / 1000),
        endpoint: '/rest',
        user: config.user,
        auth: { u: config.user, t: token, s: salt, v: '1.16.1', c: 'TrackFerry-Debug' },
        enabledSources: service.enabledSources,
        capabilities: caps,
        scripts: sources.describeScripts(),
        alerts: service.runtime.getAlerts(20),
        failures: service.runtime.failureSummary ? service.runtime.failureSummary() : [],
        settings: {
          maxQuality: config.maxQuality,
          searchTimeoutMs: config.searchTimeoutMs,
          urlCacheTtlMs: config.urlCacheTtlMs,
          mockSearch: config.mockSearch,
          logLevel: config.logLevel,
          defaultPassword: config.passwordIsDefault,
        },
      })
    }

    if (pathname === '/debug/api/sources' && req.method === 'GET') {
      return sendJson(res, 200, { ok: true, ...sources.snapshot() })
    }

    if (pathname === '/debug/api/sources/add' && req.method === 'POST') {
      return addSource(req, res)
    }

    if (pathname === '/debug/api/sources/delete' && req.method === 'POST') {
      return deleteSource(req, res)
    }

    if (pathname === '/debug/api/account' && req.method === 'GET') {
      const reset = config.account?.readResetCode?.() || null
      return sendJson(res, 200, {
        ok: true,
        user: config.user,
        source: config.account?.account?.source || 'env',
        updated: config.account?.account?.updated || null,
        resetPending: !!reset && Date.now() < Number(reset.expires || 0),
        resetExpires: reset && Date.now() < Number(reset.expires || 0) ? reset.expires : null,
        defaultPassword: !!config.passwordIsDefault,
      })
    }

    if (pathname === '/debug/api/account/password' && req.method === 'POST') {
      let body
      try {
        body = await readJsonBody(req)
      } catch (err) {
        return sendJson(res, err.status || 400, { ok: false, error: 'bad_request', message: err.message })
      }
      try {
        const r = config.account.change({
          currentPassword: String(body.currentPassword || ''),
          user: typeof body.user === 'string' ? body.user : undefined,
          newPassword: typeof body.newPassword === 'string' ? body.newPassword : undefined,
        })
        config.user = r.user
        config.passwordIsDefault = false
        logger.info(`账号已更新：用户名 ${r.user}`)
        return sendJson(res, 200, { ok: true, user: r.user })
      } catch (err) {
        return sendJson(res, 400, { ok: false, error: err.code || 'failed', message: err.message })
      }
    }

    if (pathname === '/debug/api/account/reset-code' && req.method === 'POST') {
      // 只生成，不把码返回给浏览器：必须在服务器上执行 cli 才能看到
      try {
        const r = config.account.createResetCode(30)
        return sendJson(res, 200, {
          ok: true,
          expires: r.expires,
          ttlMinutes: r.ttlMinutes,
          hint: '请在服务器上执行： node cli.mjs reset-code',
        })
      } catch (err) {
        return sendJson(res, 500, { ok: false, error: 'failed', message: err.message })
      }
    }

    if (pathname === '/debug/api/alerts' && req.method === 'GET') {
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') || 20), 50))
      return sendJson(res, 200, { ok: true, alerts: service.runtime.getAlerts(limit) })
    }

    if (pathname === '/debug/api/logs') {
      const limit = Math.max(1, Math.min(Number(url.searchParams.get('limit') || 200), 400))
      const level = String(url.searchParams.get('level') || '').toLowerCase()
      const q = String(url.searchParams.get('q') || '').trim().toLowerCase()
      const order = { debug: 10, info: 20, warn: 30, error: 40 }
      let entries = logger.getEntries(400)
      if (level && order[level]) entries = entries.filter((e) => (order[e.level] || 0) >= order[level])
      if (q) entries = entries.filter((e) => e.message.toLowerCase().includes(q))
      entries = entries.slice(-limit)
      return sendJson(res, 200, {
        ok: true,
        entries,
        failureSummary: service.runtime.failureSummary ? service.runtime.failureSummary() : [],
      })
    }

    if (pathname === '/debug/api/clear-cache' && req.method === 'POST') {
      const cleared = service.clearCaches()
      logger.info('调试台清空缓存', cleared)
      return sendJson(res, 200, { ok: true, cleared })
    }

    return sendJson(res, 404, { ok: false, error: 'not_found' })
  }
}

export { MAX_SOURCE_BYTES }
