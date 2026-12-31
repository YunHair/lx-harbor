/**
 * 内置 Subsonic 桥接的管理接口（供 Web 工作台左侧「Subsonic设置」调用）。
 *
 * 与猎手内核（src/server/web.js）同进程：server.mjs 把本对象挂到
 * globalThis.__LXHARBOR_BRIDGE_ADMIN__，由猎手已登录管理员会话的 /api/bridge/* 路由调用。
 * 负责：
 *  - 账号读写（AccountStore）：用户名 / 密码在界面里设置，不再使用环境变量；
 *  - 桥接设置（原 lx-subsonic-bridge 的环境变量项统一搬进界面）：
 *      最高音质 MAX_QUALITY、调试台开关 DEBUG_UI、启用平台 ENABLED_SOURCES、
 *      搜索/请求/取链/初始化超时、直链/搜索缓存 TTL、日志级别 LOG_LEVEL、
 *      网易云 Cookie NETEASE_COOKIE。改完立即生效，写入 <数据目录>/sources/.lxbridge-settings.json，
 *      重启后保持，且优先于环境变量默认值；
 *  - 清空内存缓存（直链 / 搜索 / 封面等）；
 *  - 状态汇总（脚本数、启用平台、运行时间、对外路径）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { version: SERVER_VERSION } = require('../../package.json')

const QUALITIES = ['128k', '320k', 'flac', 'flac24bit']
const LOG_LEVELS = ['debug', 'info', 'warn', 'error']
// 与 src/bridge/search/index.mjs 的 SOURCE_ORDER 一致
const PLATFORMS = ['kw', 'kg', 'tx', 'wy', 'mg']
const SETTINGS_FILE = '.lxbridge-settings.json'

// [最小值, 最大值, 默认值]，单位毫秒
const MS_RANGES = {
  searchTimeoutMs: [800, 15000, 3500],
  requestTimeoutMs: [1000, 30000, 8000],
  resolveTimeoutMs: [500, 15000, 3000],
  initTimeoutMs: [1000, 60000, 10000],
  urlCacheTtlMs: [5000, 3600000, 120000],
  searchCacheTtlMs: [10000, 3600000, 300000],
}
const MS_KEYS = Object.keys(MS_RANGES)

export function createBridgeAdmin({ config, accountStore, service, runtime, logger, startedAt = Date.now(), sourceDir }) {
  const settingsFile = path.join(sourceDir || config.sourceDir || '.', SETTINGS_FILE)

  function badRequest(message) {
    const err = new Error(message)
    err.code = 'bad_request'
    return err
  }

  function capsMap() {
    try {
      return (runtime && typeof runtime.capabilities === 'function' && runtime.capabilities()) || {}
    } catch {
      return {}
    }
  }

  function supportedPlatforms(caps = capsMap()) {
    return PLATFORMS.filter((id) => caps[id] && Array.isArray(caps[id].qualitys) && caps[id].qualitys.length)
  }

  function cleanPlatforms(value) {
    if (!Array.isArray(value)) throw badRequest('启用平台必须是平台列表（如 ["kw","kg"]）')
    const picked = new Set()
    for (const raw of value) {
      const id = String(raw == null ? '' : raw).trim().toLowerCase()
      if (!PLATFORMS.includes(id)) throw badRequest(`未知平台：${raw}（可选 ${PLATFORMS.join(' / ')}）`)
      picked.add(id)
    }
    if (!picked.size) throw badRequest('至少启用一个平台（kw / kg / tx / wy / mg）')
    return PLATFORMS.filter((id) => picked.has(id))
  }

  function cleanMs(key, value) {
    const [min, max, def] = MS_RANGES[key]
    const n = Number(value)
    if (!Number.isFinite(n) || !Number.isInteger(n)) throw badRequest(`${key} 必须是整数毫秒`)
    if (n < min || n > max) throw badRequest(`${key} 取值范围 ${min}–${max} 毫秒（默认 ${def}）`)
    return n
  }

  /**
   * 校验并应用一组设置：
   *  - 先全部校验完再落地，任何一项非法都不改动现有配置；
   *  - enabledSources 保存后立即 refreshSources()，若所选平台当前都没有脚本支持则回滚并报错；
   *  - 网易云 Cookie：传 clearNeteaseCookie=true 清除；传非空 neteaseCookie 覆盖；传空串视为不修改。
   */
  function applySettings(patch = {}) {
    const next = {}
    if (patch.maxQuality !== undefined) {
      if (!QUALITIES.includes(patch.maxQuality)) throw badRequest(`最高音质只能是 ${QUALITIES.join(' / ')}`)
      next.maxQuality = patch.maxQuality
    }
    if (patch.debugUi !== undefined) next.debugUi = !!patch.debugUi
    if (patch.enabledSources !== undefined) next.enabledSources = cleanPlatforms(patch.enabledSources)
    for (const key of MS_KEYS) {
      if (patch[key] !== undefined) next[key] = cleanMs(key, patch[key])
    }
    if (patch.logLevel !== undefined) {
      const lv = String(patch.logLevel == null ? '' : patch.logLevel).trim().toLowerCase()
      if (!LOG_LEVELS.includes(lv)) throw badRequest(`日志级别只能是 ${LOG_LEVELS.join(' / ')}`)
      next.logLevel = lv
    }
    if (patch.clearNeteaseCookie === true) {
      next.neteaseCookie = ''
    } else if (patch.neteaseCookie !== undefined) {
      const v = String(patch.neteaseCookie == null ? '' : patch.neteaseCookie).trim()
      if (v.length > 4096) throw badRequest('网易云 Cookie 过长（最多 4096 字符）')
      if (v) next.neteaseCookie = v
    }

    // 校验全部通过，开始落地
    for (const [key, value] of Object.entries(next)) {
      if (key === 'enabledSources') continue
      config[key] = value
    }
    if (next.logLevel !== undefined && logger && typeof logger.setLevel === 'function') {
      logger.setLevel(next.logLevel)
    }
    // 取链/初始化超时在 LxRuntime 构造时按值拷贝，这里同步过去使改动立即生效
    if (runtime) {
      if (next.requestTimeoutMs !== undefined) runtime.requestTimeoutMs = config.requestTimeoutMs
      if (next.resolveTimeoutMs !== undefined) runtime.resolveTimeoutMs = config.resolveTimeoutMs
      if (next.initTimeoutMs !== undefined) runtime.initTimeoutMs = config.initTimeoutMs
    }
    if (next.enabledSources !== undefined) {
      const prevSources = config.enabledSources
      config.enabledSources = next.enabledSources
      let effective = []
      try {
        effective = service.refreshSources() || []
      } catch (err) {
        logger?.warn(`应用启用平台失败：${err.message}`)
        effective = []
      }
      if (!effective.length) {
        // 所选平台没有任何已加载脚本支持：回滚，避免把桥接弄成「一个平台都没启用」
        config.enabledSources = prevSources
        try {
          service.refreshSources()
        } catch {}
        const sup = supportedPlatforms()
        throw badRequest(`所选平台当前都没有脚本支持，未保存（已加载脚本支持的平台：${sup.join(' / ') || '无'}）`)
      }
      const unsupported = next.enabledSources.filter((id) => !effective.includes(id))
      if (unsupported.length) {
        logger?.warn(`这些平台当前没有脚本支持，暂未生效（导入支持它们的脚本后自动启用）：${unsupported.join(', ')}`)
      }
    }
    return next
  }

  function saveSettings() {
    try {
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true })
      const tmp = `${settingsFile}.tmp-${process.pid}`
      const data = {
        maxQuality: config.maxQuality,
        debugUi: !!config.debugUi,
        enabledSources: Array.isArray(config.enabledSources) ? config.enabledSources : [],
        logLevel: config.logLevel,
        neteaseCookie: config.neteaseCookie || '',
      }
      for (const key of MS_KEYS) data[key] = config[key]
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2))
      fs.renameSync(tmp, settingsFile)
    } catch (err) {
      logger?.warn(`保存桥接设置失败：${err.message}`)
      const e = new Error(`保存桥接设置失败：${err.message}`)
      e.code = 'save_failed'
      throw e
    }
  }

  // 启动时载入上次通过界面保存的桥接设置（覆盖环境变量默认值）。
  // 逐项应用：某一项失效（例如手改坏了 JSON 字段）只忽略该项，不拖累其它项。
  try {
    if (fs.existsSync(settingsFile)) {
      const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
      if (saved && typeof saved === 'object') {
        const keys = ['maxQuality', 'debugUi', 'enabledSources', ...MS_KEYS, 'logLevel', 'neteaseCookie']
        let needRefresh = false
        for (const key of keys) {
          if (saved[key] === undefined) continue
          // enabledSources 为空数组＝「默认全部平台」，跳过即可，不必告警
          if (key === 'enabledSources') {
            if (!Array.isArray(saved[key]) || !saved[key].length) continue
            try {
              config.enabledSources = cleanPlatforms(saved[key])
              needRefresh = true
            } catch (err) {
              logger?.warn(`已保存的桥接设置 ${key} 无效，已忽略：${err.message}`)
            }
            continue
          }
          try {
            applySettings({ [key]: saved[key] })
          } catch (err) {
            logger?.warn(`已保存的桥接设置 ${key} 无效，已忽略：${err.message}`)
          }
        }
        if (needRefresh) {
          // 启动时即使所选平台暂时没有脚本支持也保留这份选择（导入支持它们的脚本后自动生效），
          // 不像界面保存那样回滚报错——否则「先存设置、后灌脚本」的顺序会把用户选择丢掉。
          let effective = []
          try {
            effective = service.refreshSources() || []
          } catch (err) {
            logger?.warn(`应用已保存的启用平台失败：${err.message}`)
          }
          if (!effective.length) {
            logger?.warn(`已保存的启用平台（${config.enabledSources.join(', ')}）当前没有脚本支持，暂未生效`)
          }
        }
      }
    }
  } catch (err) {
    logger?.warn(`读取桥接设置失败（忽略，使用环境变量默认值）：${err.message}`)
  }

  function health() {
    const caps = capsMap()
    return {
      ok: true,
      name: 'lx-harbor',
      version: SERVER_VERSION,
      uptime_s: Math.round((Date.now() - startedAt) / 1000),
      scripts: service.runtime.instances.length,
      enabledSources: service.enabledSources || [],
      capabilities: caps,
    }
  }

  function info() {
    const acct = accountStore.account || {}
    const caps = capsMap()
    const supported = supportedPlatforms(caps)
    const configured = Array.isArray(config.enabledSources) ? config.enabledSources : []
    return {
      embedded: true,
      name: 'lx-harbor',
      version: SERVER_VERSION,
      account: {
        user: accountStore.user,
        source: acct.source || 'default',
        updated: acct.updated || null,
        updatedTs: acct.updated ? Date.parse(acct.updated) || null : null,
        defaultPassword: accountStore.isDefaultPassword(),
      },
      settings: {
        maxQuality: config.maxQuality,
        debugUi: !!config.debugUi,
        // 配置里保存的启用平台；空数组表示「跟随默认＝全部平台」，与 ENABLED_SOURCES 为空时一致
        enabledSources: configured,
        logLevel: config.logLevel,
        // 只回传「是否已设置」，不回传 Cookie 原文
        neteaseCookieSet: !!config.neteaseCookie,
        ...Object.fromEntries(MS_KEYS.map((key) => [key, config[key]])),
      },
      platforms: PLATFORMS.map((id) => ({
        id,
        supported: supported.includes(id),
        enabled: (service.enabledSources || []).includes(id),
        scripts: (caps[id] && caps[id].scripts) || [],
      })),
      capabilities: caps,
      endpoints: {
        server: '/',
        rest: '/rest',
        debug: '/debug',
        health: '/health',
      },
      health: health(),
    }
  }

  function updateAccount(body = {}) {
    const { user, newPassword } = body || {}
    if (typeof user === 'string' && !user.trim() && !newPassword) {
      const err = new Error('请填写用户名或新密码')
      err.code = 'bad_request'
      throw err
    }
    const r = accountStore.setCredentials({ user, newPassword })
    config.user = accountStore.user
    config.passwordIsDefault = accountStore.isDefaultPassword()
    logger?.info(`内置 Subsonic 账号已更新：用户名 ${r.user}${newPassword ? '（密码已修改）' : ''}`)
    return info()
  }

  function updateSettings(body = {}) {
    const changed = applySettings(body || {})
    saveSettings()
    const keys = Object.keys(changed)
    logger?.info(
      `桥接设置已更新（${keys.join(', ') || '无变化'}）：最高音质 ${config.maxQuality}，平台 ${(service.enabledSources || []).join('/') || '无'}，` +
        `搜索预算 ${config.searchTimeoutMs}ms，调试台 ${config.debugUi ? '开启' : '关闭'}，日志 ${config.logLevel}`,
    )
    return info()
  }

  function clearCache() {
    const cleared = service.clearCaches()
    logger?.info(
      `桥接缓存已清空：直链 ${cleared.urls}，专辑 ${cleared.albums}，歌手 ${cleared.artists}，封面 ${cleared.covers}，搜索 ${cleared.searchQueries + cleared.searchPages}`,
    )
    return { cleared }
  }

  return { info, health, updateAccount, updateSettings, clearCache, settingsFile }
}
