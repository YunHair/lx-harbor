#!/usr/bin/env node
/**
 * lx-harbor 统一入口
 *
 *   一个进程、一个对外端口：
 *     /                音源港湾（猎手）Web 界面：采集 → 沙箱检测 → 批量灌入
 *     /rest/*          Subsonic / OpenSubsonic 兼容接口（给 TrackFerry 等客户端）
 *     /debug           落雪音源桥接调试台
 *     /_lxharbor/v1/*  猎手灌入内置桥接的控制接口（回环令牌或 Basic 认证）
 *     /health          统一健康检查
 *
 *   猎手内核（CommonJS）仍在 127.0.0.1 的随机端口上运行，只接受本进程反向代理；
 *   桥接运行时（ESM）与猎手在同一进程内，共用 /data 数据目录。
 */
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'

import { loadConfig } from './src/bridge/config.mjs'
import { createLogger } from './src/bridge/logger.mjs'
import { LxRuntime, discoverSourceFiles } from './src/bridge/lx-runtime.mjs'
import { BridgeService } from './src/bridge/bridge-service.mjs'
import { createHandler as createBridgeHandler } from './src/bridge/subsonic-api.mjs'
import { createDebugHandler } from './src/bridge/debug-ui.mjs'
import { createControlHandler } from './src/bridge/control-api.mjs'
import { AccountStore } from './src/bridge/account-store.mjs'
import { createSourceManager } from './src/bridge/source-manager.mjs'
import { createBridgeAdmin } from './src/bridge/admin.mjs'

const ROOT = path.dirname(fileURLToPath(import.meta.url))
const require = createRequire(import.meta.url)

const PUBLIC_PORT = Number(process.env.PORT || 7970)
const PUBLIC_HOST = process.env.PUBLIC_HOST || process.env.HOST || '0.0.0.0'
const DATA_DIR = path.resolve(process.env.DATA_DIR || path.join(ROOT, 'data'))
const SOURCE_DIR = path.resolve(process.env.LX_SOURCE_DIR || path.join(DATA_DIR, 'sources'))

// 1) 先按「对外端口」加载桥接配置（loadConfig 读取 PORT）
const config = loadConfig({ ...process.env, PORT: String(PUBLIC_PORT), LX_SOURCE_DIR: SOURCE_DIR })
const logger = createLogger(config.logLevel, config.timezone)
const startedAt = Date.now()

// 2) 再为进程内猎手内核准备环境：随机回环端口 + 进程内随机令牌（不落盘）
const internalToken = randomBytes(32).toString('hex')
const PUBLIC_BASE = `http://127.0.0.1:${PUBLIC_PORT}`
process.env.LXHARBOR_INTERNAL_TOKEN = internalToken
process.env.LXHARBOR_EMBEDDED = '1'
process.env.LXHARBOR_BRIDGE_URL = PUBLIC_BASE
process.env.PORT = '0'
process.env.PUBLIC_PORT = String(PUBLIC_PORT)
process.env.BIND_HOST = '127.0.0.1'
process.env.DATA_DIR = DATA_DIR
process.env.LX_SOURCE_DIR = SOURCE_DIR

function sendJson(res, status, obj) {
  const body = Buffer.from(JSON.stringify(obj))
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function sendText(res, status, text) {
  const body = Buffer.from(String(text))
  res.writeHead(status, {
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': body.length,
    'Cache-Control': 'no-store',
  })
  res.end(body)
}

function ensureWritableDir(dir, label) {
  try {
    fs.mkdirSync(dir, { recursive: true })
    fs.accessSync(dir, fs.constants.W_OK)
  } catch (err) {
    const uid = typeof process.getuid === 'function' ? process.getuid() : 1000
    const gid = typeof process.getgid === 'function' ? process.getgid() : 1000
    const code = (err && err.code) || (err && err.message) || 'EACCES'
    const msg = [
      `${label}不可写：${dir}（${code}）`,
      `当前进程以 UID=${uid} GID=${gid} 运行（容器内默认为非 root 的 node 用户）。`,
      `如果挂载的是宿主机目录，请先在宿主机把该目录交给这个用户：`,
      `  sudo chown -R ${uid}:${gid} <宿主机上挂载到 ${DATA_DIR} 的目录>`,
      `也可以改用 Docker 命名卷（首次创建会自动继承镜像内的属主）：`,
      `  docker volume create lx-harbor-data && docker run ... -v lx-harbor-data:${DATA_DIR} ...`,
      `或检查挂载路径是否存在、是否误加了只读选项。`,
    ].join('\n')
    const friendly = new Error(msg)
    friendly.friendly = true
    throw friendly
  }
}

async function main() {
  // 0) 先确认数据目录可写，避免以 EACCES 堆栈刷屏后反复重启
  ensureWritableDir(DATA_DIR, '数据目录')
  ensureWritableDir(SOURCE_DIR, '音源目录')

  // 3) 启动桥接运行时（落雪音源脚本 → Subsonic）
  const runtime = new LxRuntime({
    logger,
    requestTimeoutMs: config.requestTimeoutMs,
    resolveTimeoutMs: config.resolveTimeoutMs,
    initTimeoutMs: config.initTimeoutMs,
    bridgeBase: PUBLIC_BASE,
  })
  const files = await discoverSourceFiles(config, logger)
  if (!files.length) {
    logger.warn(`尚未安装音源脚本。可在 Web 界面「一键全流程」自动采集并灌入，或把 .js 放进 ${SOURCE_DIR}`)
  } else {
    logger.info(`发现 ${files.length} 个音源脚本: ${files.map((f) => path.basename(f)).join(', ')}`)
    await runtime.loadFiles(files)
  }

  // 内置 Subsonic 账号：首次启动生成默认账号，之后以数据目录里的账号文件为准；
  // 修改入口是 Web 工作台左侧「Subsonic设置」（不再读取环境变量）。
  const accountStore = new AccountStore({
    file: config.accountFile || path.join(SOURCE_DIR, '.lxbridge-account.json'),
    logger,
  })
  config.account = accountStore
  config.user = accountStore.user
  config.passwordIsDefault = accountStore.isDefaultPassword()

  const service = new BridgeService({ runtime, config, logger })
  const manager = createSourceManager({ config, service, logger })
  manager.applyPersistedState()

  // 桥接管理接口（账号 / 最高音质 / 调试台开关）：挂到全局供同进程的猎手 Web 工作台调用
  const bridgeAdmin = createBridgeAdmin({
    config,
    accountStore,
    service,
    runtime,
    logger,
    startedAt,
    sourceDir: SOURCE_DIR,
  })
  globalThis.__LXHARBOR_BRIDGE_ADMIN__ = bridgeAdmin

  // 4) 启动进程内猎手内核（随机回环端口）
  const hunterWeb = require('./src/server/web.js')
  await new Promise((resolve, reject) => {
    if (hunterWeb.server.listening) return resolve()
    hunterWeb.server.once('listening', resolve)
    hunterWeb.server.once('error', reject)
  })
  const hunterPort = hunterWeb.server.address().port
  logger.info(`猎手内核已就绪（内部回环端口 ${hunterPort}）`)

  // 把内置在线音源服务的业务日志汇入工作台「日志」页：同一个产品、同一个日志入口。
  // 接口逐请求访问日志（entry.access）不转发，避免刷屏；逐请求明细仍在「Subsonic调试」页查看。
  if (typeof hunterWeb.pushLog === 'function') {
    logger.addSink((entry) => {
      if (!entry || entry.access) return
      try {
        hunterWeb.pushLog({
          msg: entry.message,
          module: '在线音源',
          level: entry.level === 'debug' ? 'info' : entry.level,
          at: Date.parse(entry.time) || Date.now(),
        })
      } catch {}
    })
  }

  const bridgeHandler = createBridgeHandler({ service, config, logger, startedAt })
  const debugHandler = createDebugHandler({
    config,
    service,
    logger,
    startedAt,
    manager,
    // 已登录 Web 工作台的管理员会话可直接调用 /debug/api/*（左侧栏「Subsonic调试」原生视图使用）
    sessionAuth: typeof hunterWeb.isAuthed === 'function' ? hunterWeb.isAuthed : null,
  })
  const controlHandler = createControlHandler({ config, service, logger, manager })

  function bridgeFallback(req, res) {
    return bridgeHandler(req, res).catch((err) => {
      logger.error('桥接请求处理异常:', err)
      if (!res.headersSent) sendJson(res, 500, { error: 'internal_error', message: 'bridge internal error' })
      else {
        try {
          res.destroy()
        } catch {}
      }
    })
  }

  function proxyToHunter(req, res) {
    const headers = { ...req.headers, host: `127.0.0.1:${hunterPort}` }
    if (req.headers.host) headers['x-forwarded-host'] = req.headers.host
    const remote = req.socket && req.socket.remoteAddress
    if (remote && !headers['x-forwarded-for']) headers['x-forwarded-for'] = remote
    const proxyReq = http.request(
      {
        hostname: '127.0.0.1',
        port: hunterPort,
        method: req.method,
        path: req.url,
        headers,
      },
      (proxyRes) => {
        try {
          res.writeHead(proxyRes.statusCode || 502, proxyRes.headers)
        } catch {
          proxyRes.resume()
          return
        }
        proxyRes.pipe(res)
        proxyRes.on('error', () => {
          try {
            res.destroy()
          } catch {}
        })
      },
    )
    proxyReq.setNoDelay(true)
    proxyReq.on('error', (err) => {
      logger.error('代理到猎手内核失败:', err.message)
      if (!res.headersSent) sendJson(res, 502, { ok: false, error: 'hunter_unavailable', message: '音源港湾内核尚未就绪' })
      else res.destroy()
    })
    req.on('aborted', () => proxyReq.destroy())
    req.pipe(proxyReq)
  }

  const server = http.createServer((req, res) => {
    const requestStart = Date.now()
    let pathname = '/'
    try {
      pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname)
    } catch {
      return sendText(res, 400, 'bad request')
    }
    // 与上游桥接一致的访问日志：搜索/取流/详情等关键接口无论快慢都记一条，
    // 方便排查 TrackFerry 实际调用了哪些接口、耗时多少；其它请求仅慢请求或 debug 级别记录。
    res.on('finish', () => {
      const ms = Date.now() - requestStart
      const remote = String((req.socket && req.socket.remoteAddress) || '').replace(/^::ffff:/, '')
      if (config.logLevel === 'debug' || ms > 2000) {
        logger.access('debug', `${req.method} ${pathname} ${res.statusCode} ${ms}ms ${remote}`)
      } else if (
        pathname.startsWith('/rest/') &&
        pathname !== '/rest/ping.view' &&
        pathname !== '/rest/getCoverArt.view'
      ) {
        const level = res.statusCode >= 500 ? 'warn' : 'info'
        logger.access(level, `接口 ${pathname.replace('/rest/', '').replace(/\.view$/i, '')} · ${res.statusCode} · ${ms}ms ← ${remote}`)
      }
    })
    const handle = async () => {
      // 控制接口（给猎手灌入用）
      if (pathname.startsWith('/_lxharbor/')) return controlHandler(req, res, pathname)
      // 调试台：/debug 只做兼容跳转到工作台左侧栏「Subsonic调试」；/debug/api/* 供其调用（工作台会话鉴权）
      if (pathname === '/debug' || pathname === '/debug/') {
        if (config.debugUi) return debugHandler(req, res)
        return sendJson(res, 404, { ok: false, error: 'debug_disabled', message: '调试台兼容入口已关闭（DEBUG_UI=0）；左侧栏「Subsonic调试」仍可正常使用' })
      }
      if (pathname.startsWith('/debug/')) return debugHandler(req, res)
      // 统一健康检查
      if (pathname === '/health') return bridgeHandler(req, res)
      // Subsonic 兼容接口与模拟音频
      if (pathname === '/rest' || pathname.startsWith('/rest/') || pathname.startsWith('/mock/')) {
        return bridgeHandler(req, res)
      }
      // 其余：音源港湾 Web 界面 + /api/*
      return proxyToHunter(req, res)
    }
    Promise.resolve(handle()).catch((err) => {
      logger.error('统一入口未捕获异常:', err)
      if (!res.headersSent) sendText(res, 500, 'internal error')
      else {
        try {
          res.destroy()
        } catch {}
      }
    })
  })

  server.keepAliveTimeout = 75000
  server.headersTimeout = 80000
  server.requestTimeout = 0

  await new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err && err.code === 'EADDRINUSE') {
        const friendly = new Error(
          `对外端口 ${PUBLIC_PORT} 已被占用（EADDRINUSE）。请停掉占用该端口的进程/容器，或改宿主机映射端口：\n` +
            `  docker run：把 -p 7970:7970 改成 -p 7971:7970（容器内端口保持 7970）\n` +
            `  docker compose：设置 HARBOR_PORT=7971 后重新 up -d`,
        )
        friendly.friendly = true
        reject(friendly)
        return
      }
      reject(err)
    })
    server.listen(PUBLIC_PORT, PUBLIC_HOST, resolve)
  })

  logger.info(`音源港湾 lx-harbor 已启动：http://${PUBLIC_HOST === '0.0.0.0' ? '<本机IP>' : PUBLIC_HOST}:${PUBLIC_PORT}`)
  logger.info(`Web 工作台（采集 → 沙箱检测 → 灌入）：http://<本机IP>:${PUBLIC_PORT}/`)
  logger.info(`Subsonic 服务器地址（TrackFerry 等客户端填这个）：http://<本机IP>:${PUBLIC_PORT}  （API 前缀 /rest，用户名 ${config.user}）`)
  if (config.debugUi) logger.info(`调试台兼容跳转：http://<本机IP>:${PUBLIC_PORT}/debug → 工作台左侧栏「Subsonic调试」`)
  logger.info(`内置 Subsonic 账号：${config.user}（可在 Web 工作台左侧「Subsonic设置」修改账号、密码与音质）`)
  logger.info(`数据目录：${DATA_DIR}；音源目录：${SOURCE_DIR}`)
  if (config.passwordIsDefault) logger.warn('当前内置 Subsonic 账号仍在使用默认密码，请登录 Web 工作台左侧「Subsonic设置」修改')

  const shutdown = (signal) => {
    logger.info(`收到 ${signal}，正在关闭…`)
    try {
      service.flush()
    } catch {}
    try {
      server.close()
    } catch {}
    try {
      hunterWeb.server.close()
    } catch {}
    // 与上游桥接一致：给在途下载/导入最多 3 秒收尾，避免重启时把正在播放的流立刻切断
    setTimeout(() => process.exit(0), 3000).unref()
  }
  process.on('SIGINT', () => shutdown('SIGINT'))
  process.on('SIGTERM', () => shutdown('SIGTERM'))
}

main().catch((err) => {
  if (err && err.friendly) {
    console.error(`[lx-harbor] 启动失败：\n${err.message}`)
  } else {
    console.error('[lx-harbor] 启动失败:', err)
  }
  process.exit(1)
})
