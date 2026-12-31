import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')

const num = (v, fallback) => {
  const n = Number(v)
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function loadConfig(env = process.env) {
  return {
    root: ROOT,
    host: env.HOST || '0.0.0.0',
    port: num(env.PORT, 7970),
    // 内置 Subsonic 账号由 AccountStore 管理，在 Web 工作台「设置 → 内置 Subsonic 桥接」配置；
    // 这里的 user/password 仅作为运行时镜像（server.mjs 启动后会同步为账号存储的值）。
    user: 'trackferry',
    password: 'trackferry',
    passwordIsDefault: true,
    sourceFile: env.LX_SOURCE_FILE || '',
    sourceDir: env.LX_SOURCE_DIR || path.join(ROOT, 'sources'),
    enabledSources: (env.ENABLED_SOURCES || '')
      .split(',')
      .map((s) => s.trim().toLowerCase())
      .filter(Boolean),
    searchTimeoutMs: num(env.SEARCH_TIMEOUT_MS, 3500),
    requestTimeoutMs: num(env.REQUEST_TIMEOUT_MS, 8000),
    resolveTimeoutMs: num(env.RESOLVE_TIMEOUT_MS, 3000),
    urlCacheTtlMs: num(env.URL_CACHE_TTL_MS, 120000),
    searchCacheTtlMs: num(env.SEARCH_CACHE_TTL_MS, 300000),
    maxQuality: ['128k', '320k', 'flac', 'flac24bit'].includes(env.MAX_QUALITY)
      ? env.MAX_QUALITY
      : '320k',
    logLevel: env.LOG_LEVEL || 'info',
    mockSearch: env.BRIDGE_MOCK_SEARCH === '1',
    neteaseCookie: env.NETEASE_COOKIE || '',
    initTimeoutMs: num(env.LX_INIT_TIMEOUT_MS, 10000),
    debugUi: env.DEBUG_UI !== '0' && env.DEBUG_UI !== 'false',
    timezone: env.TZ || env.TIMEZONE || 'Asia/Shanghai',
    accountFile: env.ACCOUNT_FILE || '',
  }
}
