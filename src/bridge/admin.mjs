/**
 * 内置 Subsonic 桥接的管理接口（供 Web 工作台「设置 → 内置 Subsonic 桥接」调用）。
 *
 * 与猎手内核（src/server/web.js）同进程：server.mjs 把本对象挂到
 * globalThis.__LXHARBOR_BRIDGE_ADMIN__，由猎手已登录管理员会话的 /api/bridge/* 路由调用。
 * 负责：
 *  - 账号读写（AccountStore）：用户名 / 密码在界面里设置，不再使用环境变量；
 *  - 桥接常用设置（最高音质 MAX_QUALITY、调试台开关 DEBUG_UI）：改完立即生效，
 *    并写入 <数据目录>/sources/.lxbridge-settings.json，重启后保持；
 *  - 状态汇总（脚本数、启用平台、运行时间、对外路径）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const { version: SERVER_VERSION } = require('../../package.json')

const QUALITIES = ['128k', '320k', 'flac', 'flac24bit']
const SETTINGS_FILE = '.lxbridge-settings.json'

export function createBridgeAdmin({ config, accountStore, service, runtime, logger, startedAt = Date.now(), sourceDir }) {
  const settingsFile = path.join(sourceDir || config.sourceDir || '.', SETTINGS_FILE)

  // 启动时先载入上次通过界面保存的桥接设置（覆盖环境变量默认值）
  try {
    if (fs.existsSync(settingsFile)) {
      const saved = JSON.parse(fs.readFileSync(settingsFile, 'utf8'))
      if (saved && QUALITIES.includes(saved.maxQuality)) config.maxQuality = saved.maxQuality
      if (saved && typeof saved.debugUi === 'boolean') config.debugUi = saved.debugUi
    }
  } catch (err) {
    logger?.warn(`读取桥接设置失败（忽略，使用环境变量默认值）：${err.message}`)
  }

  function saveSettings() {
    try {
      fs.mkdirSync(path.dirname(settingsFile), { recursive: true })
      const tmp = `${settingsFile}.tmp-${process.pid}`
      fs.writeFileSync(tmp, JSON.stringify({ maxQuality: config.maxQuality, debugUi: !!config.debugUi }, null, 2))
      fs.renameSync(tmp, settingsFile)
    } catch (err) {
      logger?.warn(`保存桥接设置失败：${err.message}`)
      const e = new Error(`保存桥接设置失败：${err.message}`)
      e.code = 'save_failed'
      throw e
    }
  }

  function health() {
    const caps = service.runtime.capabilities()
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
      },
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
    const { maxQuality, debugUi } = body || {}
    if (maxQuality !== undefined) {
      if (!QUALITIES.includes(maxQuality)) {
        const err = new Error(`最高音质只能是 ${QUALITIES.join(' / ')}`)
        err.code = 'bad_request'
        throw err
      }
      config.maxQuality = maxQuality
    }
    if (debugUi !== undefined) config.debugUi = !!debugUi
    saveSettings()
    logger?.info(`桥接设置已更新：最高音质 ${config.maxQuality}，调试台 ${config.debugUi ? '开启' : '关闭'}`)
    return info()
  }

  return { info, health, updateAccount, updateSettings, settingsFile }
}
