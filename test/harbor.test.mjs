/**
 * lx-harbor 统一服务集成测试（零依赖，Node 18+）
 *
 * 覆盖：
 *  - 单端口统一入口：/（猎手界面）、/rest（Subsonic）、/debug（调试台）、/health、/_lxharbor/v1
 *  - 首次启动自动播种内置 Subsonic 账号，且无需密码即可测试连接（回环令牌）
 *  - 桥接脚本上传 → 平台能力生效 → 停用/平台级停用即时生效 → 重启后状态保持 → 删除
 *  - 桥接控制接口未授权拦截、调试台鉴权
 *  - 猎手管理员注册、一键全流程接口（空仓库清单安全返回）
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { AccountStore } from '../src/bridge/account-store.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const require = createRequire(import.meta.url)
const adapter = require(path.join(ROOT, 'src/core/services/subsonic.js'))

const PORT = 4900 + Math.floor(Math.random() * 300)
const BASE = `http://127.0.0.1:${PORT}`
const USER = 'harbor'
const PASSWORD = 'harbor-test-pass'
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-harbor-it-data-'))
const SOURCE_DIR = path.join(DATA_DIR, 'sources')
const md5 = (s) => createHash('md5').update(s).digest('hex')
const basic = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`).toString('base64')
const acct = { url: BASE, username: USER, password: PASSWORD, timeoutMs: 8000, enableAfterImport: true }
const OUTPUT_DIR = path.join(DATA_DIR, 'hunter-out') // 覆盖输出目录，避免污染项目目录
// 账号不再来自环境变量：启动前写好账号文件（等价于界面里设置过账号）
new AccountStore({ file: path.join(SOURCE_DIR, '.lxbridge-account.json') }).setCredentials({ user: USER, newPassword: PASSWORD })
let child = null
let logs = ''
let cookie = ''

const SCRIPT = `/**
 * @name Harbor Integration Source
 * @description 集成测试用音源（返回本机 mock 音频）
 * @version 2.1.0
 */
const { EVENT_NAMES, on, send } = globalThis.lx
on(EVENT_NAMES.request, ({ action }) => {
  if (action !== 'musicUrl') return Promise.reject(new Error('unsupported'))
  return Promise.resolve((globalThis.__BRIDGE_BASE__ || '${BASE}') + '/mock/audio?span=2')
})
send(EVENT_NAMES.inited, {
  status: true,
  openDevTools: false,
  sources: {
    kw: { name: 'KW', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] },
    tx: { name: 'TX', type: 'music', actions: ['musicUrl'], qualitys: ['128k', '320k'] }
  }
})
`

function startServer() {
  logs = ''
  cookie = ''
  child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      PUBLIC_HOST: '127.0.0.1',
      DATA_DIR,
      LX_SOURCE_DIR: SOURCE_DIR,
      BRIDGE_MOCK_SEARCH: '1',
      LOG_LEVEL: 'info',
      LX_SOURCE_FILE: '',
      NODE_ENV: 'test',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => (logs += d))
  child.stderr.on('data', (d) => (logs += d))
}

async function stopServer() {
  if (!child || child.killed) return
  const c = child
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        c.kill('SIGKILL')
      } catch {}
      resolve()
    }, 5000)
    c.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    c.kill('SIGTERM')
  })
  child = null
  // 等端口释放
  for (let i = 0; i < 30; i++) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (!r.ok) break
    } catch {
      break
    }
    await new Promise((r) => setTimeout(r, 100))
  }
}

async function waitHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/health`)
      if (r.ok) return await r.json()
    } catch {}
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error('lx-harbor did not start in time\n' + logs)
}

async function jsonReq(pathname, { method = 'GET', body, auth = 'cookie', headers = {} } = {}) {
  const h = { ...headers }
  if (auth === 'cookie' && cookie) h.Cookie = cookie
  if (auth === 'basic') h.Authorization = basic
  if (auth === 'custom') delete h.Authorization
  if (body !== undefined) h['Content-Type'] = 'application/json'
  const r = await fetch(BASE + pathname, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) })
  const sc = r.headers.get('set-cookie')
  if (sc && sc.startsWith('lxh_token=')) cookie = sc.split(';')[0]
  const text = await r.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  return { status: r.status, json, text, headers: r.headers }
}

async function subsonic(method, params = {}) {
  const salt = 'abcdef0123456789'
  const u = new URL(`/rest/${method}.view`, BASE)
  u.searchParams.set('u', USER)
  u.searchParams.set('t', md5(PASSWORD + salt))
  u.searchParams.set('s', salt)
  u.searchParams.set('v', '1.16.1')
  u.searchParams.set('c', 'HarborTest')
  u.searchParams.set('f', 'json')
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v))
  const r = await fetch(u)
  const j = await r.json()
  return { status: r.status, body: j['subsonic-response'] }
}

let failed = false
try {
  startServer()
  const health0 = await waitHealth()
  assert.equal(health0.ok, true)
  assert.equal(health0.name, 'lx-harbor')
  assert.equal(health0.enabledSources.length, 0)
  console.log('✓ 统一服务启动，/health 正常，初始无音源')

  // 未登录猎手 API 必须 401
  const cfgAnon = await jsonReq('/api/config', { auth: 'custom' })
  assert.equal(cfgAnon.status, 401)
  console.log('✓ 猎手 API 未登录拦截（401）')

  // 首次注册管理员
  const reg = await jsonReq('/api/auth/register', { method: 'POST', body: { name: 'admin', password: 'admin12345' }, auth: 'custom' })
  assert.equal(reg.json.ok, true)
  assert.ok(cookie.startsWith('lxh_token='))
  console.log('✓ 首位管理员注册，会话 Cookie 生效')

  const cfg = await jsonReq('/api/config')
  assert.equal(cfg.json.ok, true)
  const platforms = cfg.json.data.config.platforms
  assert.equal(platforms.length, 1)
  assert.equal(platforms[0].type, 'subsonic')
  assert.equal(platforms[0].builtin, true)
  assert.equal(platforms[0].id, 'builtin-subsonic')
  assert.equal(platforms[0].batchImport, true)
  assert.equal(cfg.json.data.config.activePlatformId, 'builtin-subsonic')
  console.log('✓ 内置 Subsonic 桥接账号自动播种并设为当前/批量灌入目标')

  // 内置账号测试连接：渲染端不会拿到内部令牌，密码为空，但 builtin=true 由服务端走回环令牌
  const st = await jsonReq('/api/service/test', { method: 'POST', body: {} })
  assert.equal(st.json.ok, true, JSON.stringify(st.json))
  assert.equal(st.json.data.ok, true)
  assert.match(st.json.data.msg, /已连接 Subsonic 桥接/)
  console.log('✓ 内置账号免密测试连接成功：' + st.json.data.msg)

  // 左侧「Subsonic设置」页接口：信息 / 工作台会话直接进调试台
  const bi = await jsonReq('/api/bridge/info')
  assert.equal(bi.json.ok, true, JSON.stringify(bi.json))
  assert.equal(bi.json.data.embedded, true)
  assert.equal(bi.json.data.account.user, USER)
  assert.equal(bi.json.data.account.defaultPassword, false)
  assert.equal(bi.json.data.endpoints.rest, '/rest')
  assert.equal(bi.json.data.endpoints.debug, '/debug')
  const dbgCookie = await fetch(`${BASE}/debug`, { headers: { Cookie: cookie }, redirect: 'manual' })
  assert.equal(dbgCookie.status, 302)
  assert.equal(dbgCookie.headers.get('location'), '/?view=subsonic-debug')
  const dbgApiCookie = await fetch(`${BASE}/debug/api/account`, { headers: { Cookie: cookie } })
  assert.equal(dbgApiCookie.status, 200)
  console.log('✓ /api/bridge/info 可读；工作台登录会话可打开调试接口，/debug 跳转到左侧栏「Subsonic调试」')

  // 调试台与 Subsonic 鉴权
  const noAuth = await fetch(`${BASE}/_lxharbor/v1/ping`)
  assert.equal(noAuth.status, 401)
  const noDebug = await fetch(`${BASE}/debug/api/account`)
  assert.equal(noDebug.status, 401)
  const dbg = await fetch(`${BASE}/debug/api/account`, { headers: { Authorization: basic } })
  assert.equal(dbg.status, 200)
  const ping = await subsonic('ping')
  assert.equal(ping.body.status, 'ok')
  console.log('✓ 控制接口/调试接口未授权 401；Subsonic Basic/令牌鉴权 ping=ok')

  // 通过适配器上传脚本（等价于外部桥接接入路径）
  const up = await adapter.upload(acct, SCRIPT, 'Harbor Integration Source')
  assert.equal(up.success, true, JSON.stringify(up))
  assert.equal(up.id, 'Harbor Integration Source.js')
  assert.deepEqual(up.platforms.sort(), ['kw', 'tx'])
  let h = await (await fetch(`${BASE}/health`)).json()
  assert.deepEqual(h.enabledSources.sort(), ['kw', 'tx'])
  let list = await adapter.list(acct)
  assert.equal(list.length, 1)
  assert.equal(list[0].name, 'Harbor Integration Source')
  assert.equal(list[0].version, '2.1.0')
  assert.equal(list[0].enabled, true)
  console.log('✓ 适配器上传成功，桥接运行时即时装载（kw/tx），列表元数据正确')

  // 同名但内容不同 → 适配器自动加内容哈希后缀，不改正文、不冲突
  const up2 = await adapter.upload(acct, SCRIPT.replace('2.1.0', '2.1.1'), 'Harbor Integration Source')
  assert.equal(up2.success, true)
  assert.notEqual(up2.id, up.id)
  assert.match(up2.id, /^Harbor Integration Source-[0-9a-f]{8}\.js$/)
  console.log('✓ 同名不同内容脚本自动按哈希后缀并存：' + up2.id)
  await adapter.remove(acct, up2.id)

  // 启停与平台级开关
  assert.equal((await adapter.toggle(acct, up.id, false)).success, true)
  h = await (await fetch(`${BASE}/health`)).json()
  assert.equal(h.enabledSources.length, 0)
  assert.equal((await adapter.toggle(acct, up.id, true)).success, true)
  assert.equal((await adapter.setPlatforms(acct, up.id, ['kw'])).success, true)
  h = await (await fetch(`${BASE}/health`)).json()
  assert.deepEqual(h.enabledSources, ['tx'])
  console.log('✓ 停用/启用、平台级停用即时反映到 Subsonic 能力面')

  // 重启持久化：脚本、启停/平台开关都要还在
  await stopServer()
  startServer()
  await waitHealth()
  h = await (await fetch(`${BASE}/health`)).json()
  assert.deepEqual(h.enabledSources, ['tx'])
  list = await adapter.list(acct)
  assert.equal(list.length, 1)
  assert.deepEqual(list[0].disabledSources, ['kw'])
  console.log('✓ 重启后脚本与平台级停用状态保持（仅 tx 可用）')

  // 清空平台限制 + 删除
  assert.equal((await adapter.setPlatforms(acct, up.id, [])).success, true)
  h = await (await fetch(`${BASE}/health`)).json()
  assert.deepEqual(h.enabledSources.sort(), ['kw', 'tx'])
  assert.equal((await adapter.remove(acct, up.id)).success, true)
  assert.equal((await adapter.remove(acct, up.id)).success, true) // 幂等
  h = await (await fetch(`${BASE}/health`)).json()
  assert.equal(h.enabledSources.length, 0)
  assert.ok(!fs.existsSync(path.join(SOURCE_DIR, up.id)))
  console.log('✓ 清除平台限制、删除脚本与幂等删除均正常')

  // 重启后会话失效：重新登录再用管理员接口
  const login = await jsonReq('/api/auth/login', { method: 'POST', body: { name: 'admin', password: 'admin12345' }, auth: 'custom' })
  assert.equal(login.json.ok, true, JSON.stringify(login.json))
  assert.ok(cookie.startsWith('lxh_token='))

  // 空仓库清单下调用一键全流程：不得 500/挂死，安全返回
  const setCfg = await jsonReq('/api/config', {
    method: 'POST',
    body: { repos: [], customRepos: [], searchEnabled: false, communityEnabled: false, externalSources: [], hubs: [] },
  })
  assert.equal(setCfg.json.ok, true, JSON.stringify(setCfg.json))
  const ap = await jsonReq('/api/auto-pipeline', { method: 'POST', body: {} })
  assert.equal(ap.json.ok, true, JSON.stringify(ap.json))
  assert.ok(ap.json.data && 'crawl' in ap.json.data)
  console.log('✓ 一键全流程接口可用（空仓库清单下安全返回）')

  // 健康检查与统一入口静态页
  const root = await fetch(`${BASE}/`)
  assert.equal(root.status, 200)
  const html = await root.text()
  assert.match(html, /音源港湾/)
  assert.match(html, /btnAutoPipeline/)
  // 左侧栏平级三页：音源猎手设置 / Subsonic设置 / Subsonic调试；调试页已原生整合（不再内嵌 /debug iframe）
  assert.ok(html.includes('音源猎手设置</button>'))
  assert.ok(html.includes('Subsonic设置</button>'))
  assert.ok(html.includes('Subsonic调试</button>'))
  assert.ok(html.includes('id="view-subsonic-debug"'))
  assert.ok(html.includes('subsonic-debug.js?v='))
  assert.ok(!html.includes('bridgeDebugFrame') && !html.includes('harborDebugLink'))
  console.log('✓ 根路径返回统一版工作台页面（含「一键全流程」入口；左侧栏含音源猎手设置 / Subsonic设置 / Subsonic调试原生页）')

  // 设置页修改内置 Subsonic 账号 / 音质 / 调试台开关（工作台管理员接口，即时生效）
  const badAcc = await jsonReq('/api/bridge/account', { method: 'POST', body: { user: 'bad name!', newPassword: '' } })
  assert.equal(badAcc.json.ok, false)
  const changed = await jsonReq('/api/bridge/account', { method: 'POST', body: { user: 'harbor2', newPassword: 'newpass-456' } })
  assert.equal(changed.json.ok, true, JSON.stringify(changed.json))
  assert.equal(changed.json.data.account.user, 'harbor2')
  assert.equal(changed.json.data.account.source, 'ui')
  assert.equal(changed.json.data.account.defaultPassword, false)
  // 旧账号凭据立即失效（error 40），新账号可 ping
  const oldPing = await subsonic('ping')
  assert.equal(oldPing.body.status, 'failed')
  assert.equal(oldPing.body.error.code, 40)
  const saltN = 'abcdef0123456789'
  const uN = new URL('/rest/ping.view', BASE)
  uN.searchParams.set('u', 'harbor2')
  uN.searchParams.set('t', md5('newpass-456' + saltN))
  uN.searchParams.set('s', saltN)
  uN.searchParams.set('v', '1.16.1')
  uN.searchParams.set('c', 'HarborTest')
  uN.searchParams.set('f', 'json')
  const newPing = await (await fetch(uN)).json()
  assert.equal(newPing['subsonic-response'].status, 'ok')

  const badSet = await jsonReq('/api/bridge/settings', { method: 'POST', body: { maxQuality: '999k' } })
  assert.equal(badSet.json.ok, false)
  const setS = await jsonReq('/api/bridge/settings', { method: 'POST', body: { maxQuality: 'flac', debugUi: true } })
  assert.equal(setS.json.ok, true, JSON.stringify(setS.json))
  assert.equal(setS.json.data.settings.maxQuality, 'flac')
  const dbgSess = await fetch(`${BASE}/debug/api/session`, { headers: { Cookie: cookie } }).then((r) => r.json())
  assert.equal(dbgSess.settings.maxQuality, 'flac')
  const offDebug = await jsonReq('/api/bridge/settings', { method: 'POST', body: { debugUi: false } })
  assert.equal(offDebug.json.ok, true)
  assert.equal((await fetch(`${BASE}/debug`)).status, 404)
  assert.equal((await jsonReq('/api/bridge/settings', { method: 'POST', body: { debugUi: true } })).json.ok, true)
  console.log('✓ 工作台可修改内置 Subsonic 账号（旧凭据立即失效）、最高音质与调试台开关')

  // 1.0.5：桥接设置项扩展（启用平台 / 超时 / 缓存 / 日志级别 / 网易云 Cookie / 清空缓存）
  // 前面的用例已把脚本删光，这里临时通过调试台接口再挂一个（kw/tx），测完删除
  const addPlatSrc = await jsonReq('/debug/api/sources/add', {
    method: 'POST',
    body: { filename: 'platform-setting-test.js', content: SCRIPT },
  })
  assert.equal(addPlatSrc.json.ok, true, JSON.stringify(addPlatSrc.json))
  const infoBefore = (await jsonReq('/api/bridge/info')).json
  assert.equal(infoBefore.ok, true, JSON.stringify(infoBefore))
  const capsNow = (infoBefore.data && infoBefore.data.health && infoBefore.data.health.capabilities) || {}
  const ALL_PLATS = ['kw', 'kg', 'tx', 'wy', 'mg']
  const supIds = ALL_PLATS.filter((id) => capsNow[id] && capsNow[id].qualitys && capsNow[id].qualitys.length)
  assert.ok(supIds.length > 0, '测试脚本应至少支持一个平台：' + JSON.stringify(capsNow))
  const onlyId = supIds[0]
  const unsupId = ALL_PLATS.find((id) => !supIds.includes(id))
  const expSet = await jsonReq('/api/bridge/settings', {
    method: 'POST',
    body: {
      enabledSources: [onlyId],
      searchTimeoutMs: 4000,
      requestTimeoutMs: 6000,
      resolveTimeoutMs: 2500,
      initTimeoutMs: 8000,
      urlCacheTtlMs: 60000,
      searchCacheTtlMs: 120000,
      logLevel: 'debug',
      neteaseCookie: 'MUSIC_U=it-cookie',
    },
  })
  assert.equal(expSet.json.ok, true, JSON.stringify(expSet.json))
  const es = expSet.json.data.settings
  assert.deepEqual(es.enabledSources, [onlyId])
  assert.equal(es.searchTimeoutMs, 4000)
  assert.equal(es.requestTimeoutMs, 6000)
  assert.equal(es.resolveTimeoutMs, 2500)
  assert.equal(es.initTimeoutMs, 8000)
  assert.equal(es.urlCacheTtlMs, 60000)
  assert.equal(es.searchCacheTtlMs, 120000)
  assert.equal(es.logLevel, 'debug')
  assert.equal(es.neteaseCookieSet, true)
  assert.equal(es.neteaseCookie, undefined)
  assert.deepEqual(expSet.json.data.health.enabledSources, [onlyId])
  const dbg2 = await fetch(`${BASE}/debug/api/session`, { headers: { Cookie: cookie } }).then((r) => r.json())
  assert.equal(dbg2.settings.searchTimeoutMs, 4000)
  assert.equal(dbg2.settings.logLevel, 'debug')
  assert.deepEqual(dbg2.enabledSources, [onlyId])
  // 非法值全部拒绝且不改动现有配置
  assert.equal((await jsonReq('/api/bridge/settings', { method: 'POST', body: { searchTimeoutMs: 10 } })).json.ok, false)
  assert.equal((await jsonReq('/api/bridge/settings', { method: 'POST', body: { logLevel: 'trace' } })).json.ok, false)
  assert.equal((await jsonReq('/api/bridge/settings', { method: 'POST', body: { enabledSources: [] } })).json.ok, false)
  if (unsupId) {
    const badPlat = await jsonReq('/api/bridge/settings', { method: 'POST', body: { enabledSources: [unsupId] } })
    assert.equal(badPlat.json.ok, false)
    const afterBad = (await jsonReq('/api/bridge/info')).json.data
    assert.deepEqual(afterBad.settings.enabledSources, [onlyId])
    assert.deepEqual(afterBad.health.enabledSources, [onlyId])
  }
  // 清空内存缓存
  const clr = await jsonReq('/api/bridge/cache/clear', { method: 'POST', body: {} })
  assert.equal(clr.json.ok, true, JSON.stringify(clr.json))
  assert.equal(typeof clr.json.data.cleared.urls, 'number')
  // 恢复默认（全部平台、默认超时、info 日志、清掉 Cookie）
  const rst = await jsonReq('/api/bridge/settings', {
    method: 'POST',
    body: {
      enabledSources: ALL_PLATS,
      searchTimeoutMs: 3500,
      requestTimeoutMs: 8000,
      resolveTimeoutMs: 3000,
      initTimeoutMs: 10000,
      urlCacheTtlMs: 120000,
      searchCacheTtlMs: 300000,
      logLevel: 'info',
      clearNeteaseCookie: true,
    },
  })
  assert.equal(rst.json.ok, true, JSON.stringify(rst.json))
  assert.equal(rst.json.data.settings.neteaseCookieSet, false)
  assert.equal(rst.json.data.settings.logLevel, 'info')
  assert.deepEqual(rst.json.data.health.enabledSources, supIds)
  const delPlatSrc = await jsonReq('/debug/api/sources/delete', {
    method: 'POST',
    body: { file: 'platform-setting-test.js' },
  })
  assert.equal(delPlatSrc.json.ok, true, JSON.stringify(delPlatSrc.json))
  console.log('✓ 桥接设置项扩展：启用平台 / 超时 / 缓存 / 日志级别 / 网易云 Cookie / 清空缓存 即时生效且非法值被拒')

  console.log('\nHARBOR INTEGRATION TESTS PASSED')
} catch (err) {
  failed = true
  console.error('\nTEST FAILED:', err)
  console.error('--- server logs ---\n' + logs)
} finally {
  await stopServer()
  try {
    fs.rmSync(DATA_DIR, { recursive: true, force: true })
  } catch {}
  if (failed) process.exitCode = 1
}
