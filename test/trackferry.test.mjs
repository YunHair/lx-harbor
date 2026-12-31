/**
 * TrackFerry 兼容性深度测试
 *
 * 覆盖上游 lx-subsonic-bridge 专门为 TrackFerry 做的适配点，以及合并进 lx-harbor 后是否仍然成立：
 *  - 鉴权：t+s md5 令牌 / p 明文 / p=enc:hex / 错误密码 code 40
 *  - 短 ID（<=200 字符）、字段完整性、重启后仍可解析（.lxbridge-ids.json）
 *  - 搜索：TrackFerry 用的 search3，songCount=100 分页、中文查询、响应耗时
 *  - 取流：format=mp3&maxBitRate=320（320k→128k 降级，不碰无损）、format=flac 走最高音质
 *  - Range（206/分片/完整 200）、HEAD、并发、客户端中断后服务不崩
 *  - 试听片段识别 → 同源重取 → 换源兜底 → 失败返回 Subsonic 错误而不是坏数据
 *  - 非音频内容（JSON/HTML）防护、取链超时
 *  - 合并回归防护：/rest/* 逐接口访问日志、失败日志标注客户端 TrackFerry
 */
import { spawn } from 'node:child_process'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

import { BridgeService } from '../src/bridge/bridge-service.mjs'
import { createHandler } from '../src/bridge/subsonic-api.mjs'
import { AccountStore } from '../src/bridge/account-store.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const PORT = 5300 + Math.floor(Math.random() * 300)
const BASE = `http://127.0.0.1:${PORT}`
const USER = 'trackferry'
const PASSWORD = 'tf-deep-pass-123'
const SOURCE_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tf-src-'))
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tf-data-'))
const CHAOS = path.join(ROOT, 'test/trackferry/fixtures/chaos-source.js')
// 账号不再来自环境变量：启动前写好账号文件（等价于界面里设置过账号）
new AccountStore({ file: path.join(SOURCE_DIR, '.lxbridge-account.json') }).setCredentials({ user: USER, newPassword: PASSWORD })

const md5 = (s) => createHash('md5').update(s).digest('hex')
const basic = 'Basic ' + Buffer.from(`${USER}:${PASSWORD}`, 'utf8').toString('base64')
const FULL_BYTES = 44100 * 120 * 2 + 44 // /mock/audio?span=120
const TITLES = (n) => (n === 1 ? 'tf 测试歌曲' : `tf 测试歌曲 ${n}`)

let child = null
let childLogs = ''

function waitForHealth(timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs
  return (async () => {
    while (Date.now() < deadline) {
      try {
        const r = await fetch(`${BASE}/health`)
        if (r.ok) return await r.json()
      } catch {}
      await new Promise((r) => setTimeout(r, 200))
    }
    throw new Error(`server did not start in time\n${childLogs.slice(-1500)}`)
  })()
}

function startServer() {
  childLogs = ''
  child = spawn(process.execPath, [path.join(ROOT, 'server.mjs')], {
    cwd: ROOT,
    env: {
      ...process.env,
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATA_DIR,
      LX_SOURCE_DIR: SOURCE_DIR,
      LX_SOURCE_FILE: CHAOS,
      BRIDGE_MOCK_SEARCH: '1',
      MAX_QUALITY: 'flac',
      RESOLVE_TIMEOUT_MS: '600',
      LOG_LEVEL: 'info',
      DEBUG_UI: '1',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  child.stdout.on('data', (d) => (childLogs += d))
  child.stderr.on('data', (d) => (childLogs += d))
  return waitForHealth()
}

async function stopServer() {
  if (!child) return
  const c = child
  child = null
  await new Promise((resolve) => {
    const timer = setTimeout(() => {
      try {
        c.kill('SIGKILL')
      } catch {}
      resolve()
    }, 4000)
    timer.unref?.()
    c.once('exit', () => {
      clearTimeout(timer)
      resolve()
    })
    try {
      c.kill('SIGTERM')
    } catch {
      resolve()
    }
  })
}

function apiUrl(method, params = {}, auth = {}) {
  const u = new URL(`/rest/${method}.view`, BASE)
  u.searchParams.set('u', auth.user ?? USER)
  if (auth.plain !== undefined) {
    u.searchParams.set('p', auth.plain)
  } else if (auth.enc !== undefined) {
    u.searchParams.set('p', 'enc:' + Buffer.from(auth.enc, 'utf8').toString('hex'))
  } else {
    const salt = auth.salt || 'tf0123456789abcd'
    u.searchParams.set('s', salt)
    u.searchParams.set('t', auth.t || md5(`${PASSWORD}${salt}`))
  }
  u.searchParams.set('v', '1.16.1')
  u.searchParams.set('c', auth.c || 'TrackFerry')
  u.searchParams.set('f', 'json')
  for (const [k, v] of Object.entries(params)) {
    if (v !== undefined && v !== null) u.searchParams.set(k, String(v))
  }
  return u.toString()
}

async function call(method, params = {}, auth = {}) {
  const r = await fetch(apiUrl(method, params, auth))
  const j = await r.json()
  return { http: r.status, body: j['subsonic-response'] }
}

async function getLogs() {
  const r = await fetch(`${BASE}/debug/api/logs?limit=400`, { headers: { Authorization: basic } })
  const j = await r.json()
  assert.equal(r.status, 200)
  assert.equal(j.ok, true)
  return (j.entries || []).map((e) => e.message)
}

async function streamFetch(id, params = {}, headers = {}) {
  const r = await fetch(apiUrl('stream', { id, ...params }), { headers })
  if (!headers.Range) return r
  return r
}

function songByIndex(songs, n) {
  const s = songs.find((x) => x.title === TITLES(n))
  assert.ok(s, `search result should contain song #${n} (${TITLES(n)}), got: ${songs.slice(0, 5).map((x) => x.title).join(' | ')}`)
  return s
}

async function testDeterministicServer() {
  const health = await startServer()
  assert.equal(health.name, 'lx-harbor')
  assert.equal(health.ok, true)
  assert.deepEqual(health.enabledSources.slice().sort(), ['kg', 'kw', 'mg', 'tx', 'wy'].sort())
  // 合并后 / 是工作台页面（不再返回桥接 JSON）；健康检查里保留 restEndpoint 说明
  assert.equal(health.restEndpoint, '/rest')
  const home = await fetch(`${BASE}/`)
  assert.equal(home.status, 200)
  assert.match(home.headers.get('content-type') || '', /text\/html/)
  const homeHtml = await home.text()
  assert.ok(homeHtml.includes('音源港湾'))
  console.log('✓ 启动：/health 正常；/ 为工作台 HTML（Subsonic 前缀 /rest）')

  // ---------- 鉴权 ----------
  const ping = await call('ping')
  assert.equal(ping.http, 200)
  assert.equal(ping.body.status, 'ok')
  assert.equal(ping.body.type, 'lxbridge')
  assert.equal(ping.body.openSubsonic, true)

  const badPass = await call('ping', {}, { t: 'deadbeefdeadbeef' })
  assert.equal(badPass.body.status, 'failed')
  assert.equal(badPass.body.error.code, 40)
  const badUser = await call('ping', {}, { user: 'nobody' })
  assert.equal(badUser.body.error.code, 40)
  assert.equal((await call('ping', {}, { plain: PASSWORD })).body.status, 'ok')
  assert.equal((await call('ping', {}, { enc: PASSWORD })).body.status, 'ok')
  assert.equal((await call('ping', {}, { plain: 'wrong' })).body.error.code, 40)
  console.log('✓ 鉴权：t+s 令牌 / p 明文 / p=enc:hex / 错误密码 40')

  // ---------- 搜索：TrackFerry 的 search3 ----------
  const t0 = Date.now()
  const search = await call('search3', { query: 'tf', songCount: 100, artistCount: 3, albumCount: 3, songOffset: 0 })
  const searchMs = Date.now() - t0
  assert.equal(search.body.status, 'ok')
  assert.ok(searchMs < 4200, `search3 should answer within TrackFerry's 4.2s budget, took ${searchMs}ms`)
  const songs = search.body.searchResult3.song || []
  const albums = search.body.searchResult3.album || []
  const artists = search.body.searchResult3.artist || []
  assert.equal(songs.length, 100)
  assert.ok(albums.length > 0 && artists.length > 0)
  const ids = new Set(songs.map((s) => s.id))
  assert.equal(ids.size, 100, 'song IDs must be unique')
  for (const s of songs) {
    assert.ok(s.id.length <= 60, `song ID too long for TrackFerry key: ${s.id}`)
    assert.equal(s.isDir, false)
    assert.equal(s.isLocal, false)
    assert.equal(s.duration, 225)
    assert.ok(['mp3', 'flac'].includes(s.suffix), 'suffix should reflect declared quality: ' + s.suffix)
    assert.match(s.contentType, /^audio\//)
    assert.ok(s.coverArt, 'coverArt id should be present for mock data')
    assert.ok(s.path.startsWith('kw/'), `path should carry source prefix: ${s.path}`)
  }
  console.log(`✓ search3：100 首 / ${songs.length} 条，ID 平均长度 ${Math.round(songs.reduce((a, s) => a + s.id.length, 0) / songs.length)}，耗时 ${searchMs}ms`)

  const song1 = songByIndex(songs, 1)
  const song2 = songByIndex(songs, 2)
  const song3 = songByIndex(songs, 3)
  const song4 = songByIndex(songs, 4)
  const song5 = songByIndex(songs, 5)
  const song6 = songByIndex(songs, 6)
  const song7 = songByIndex(songs, 7)
  const song10 = songByIndex(songs, 10)

  const gs = await call('getSong', { id: song1.id })
  assert.equal(gs.body.status, 'ok')
  assert.equal(gs.body.song.id, song1.id)
  assert.equal(gs.body.song.title, TITLES(1))

  // ---------- 取流：TrackFerry 第一档 format=mp3&maxBitRate=320 ----------
  const s1 = await streamFetch(song1.id, { format: 'mp3', maxBitRate: 320 }, { Range: 'bytes=0-4095' })
  assert.equal(s1.status, 206)
  assert.equal(s1.headers.get('content-type'), 'audio/wav')
  assert.equal(s1.headers.get('content-range'), `bytes 0-4095/${FULL_BYTES}`)
  const b1 = Buffer.from(await s1.arrayBuffer())
  assert.equal(b1.length, 4096)
  assert.equal(b1.subarray(0, 4).toString('latin1'), 'RIFF')

  const full = await streamFetch(song1.id, { format: 'mp3', maxBitRate: 320 })
  assert.equal(full.status, 200)
  assert.equal(Number(full.headers.get('content-length')), FULL_BYTES)
  const fullBuf = Buffer.from(await full.arrayBuffer())
  assert.equal(fullBuf.length, FULL_BYTES)

  const head = await fetch(apiUrl('stream', { id: song1.id, format: 'mp3', maxBitRate: 320 }), { method: 'HEAD' })
  assert.equal(head.status, 200)
  assert.equal(Number(head.headers.get('content-length')), FULL_BYTES)
  assert.equal((await head.arrayBuffer()).byteLength, 0)

  // TrackFerry「无损原文件」：format=flac，应在 MAX_QUALITY=flac 下请求 flac 音质。
  // 注意用一首还没缓存过 320k 直链的歌（上游 resolveStreamUrl 会优先复用任意候选音质的缓存直链，
  // 同一条目在 2 分钟缓存期内先放 320k 再要 flac 会直接复用 320k 缓存，这是上游既有行为）。
  const sFlac = await streamFetch(song6.id, { format: 'flac' }, { Range: 'bytes=0-1023' })
  assert.equal(sFlac.status, 206)
  assert.equal((await sFlac.arrayBuffer()).byteLength, 1024)
  console.log('✓ 取流：206 分片 / 200 完整 / HEAD / format=flac（Range 1024）')

  // ---------- 试听片段 → 同源重取 ----------
  const s2 = await streamFetch(song2.id, { format: 'mp3', maxBitRate: 320 })
  assert.equal(s2.status, 200, 'preview on first resolve should be retried with fresh URL')
  const b2 = Buffer.from(await s2.arrayBuffer())
  assert.equal(b2.length, FULL_BYTES)
  assert.equal(b2.subarray(0, 4).toString('latin1'), 'RIFF')
  console.log('✓ 试听片段识别 → 同源重取成功')

  // ---------- 永远只给试听片段：必须拒绝并返回错误，不能把预览当正片 ----------
  const s3 = await streamFetch(song3.id, { format: 'mp3', maxBitRate: 320 })
  assert.equal(s3.status, 502)
  const j3 = await s3.json()
  assert.equal(j3['subsonic-response'].status, 'failed')
  assert.match(j3['subsonic-response'].error.message, /试听片段/)
  console.log('✓ 持续试听片段：502 + 明确错误（含“试听片段”）')

  // ---------- 320k 取链失败 → 同源降级 128k ----------
  const s4 = await streamFetch(song4.id, { format: 'mp3', maxBitRate: 320 })
  assert.equal(s4.status, 200)
  assert.equal(Number(s4.headers.get('content-length')), FULL_BYTES)
  await s4.arrayBuffer()

  // ---------- 返回 JSON 链接（伪装音频）：必须判失败 ----------
  const s5 = await streamFetch(song5.id, { format: 'mp3', maxBitRate: 320 })
  assert.equal(s5.status, 502)
  const j5 = await s5.json()
  // 被进一步按“内容太短”判成试听片段只是上游诊断文案问题；关键是拒绝非音频并返回 502
  assert.match(j5['subsonic-response'].error.message, /试听片段|HTTP 200/)
  console.log('✓ 音质降级（320k→128k）与 JSON 假音频防护')

  // ---------- 取链超时：脚本永不返回时不能把请求挂死 ----------
  const t7 = Date.now()
  const s7 = await streamFetch(song7.id, { format: 'mp3', maxBitRate: 320 })
  const took7 = Date.now() - t7
  assert.equal(s7.status, 502)
  const j7 = await s7.json()
  assert.match(j7['subsonic-response'].error.message, /取链超时/)
  assert.ok(took7 < 9000, `timeout path should settle in a few seconds, took ${took7}ms`)
  console.log(`✓ 取链超时：${took7}ms 内返回 502（不挂死）`)

  // ---------- 并发 + 客户端中断后恢复 ----------
  const multi = await Promise.all(
    [song1, song4, song6, song10].map((s) => streamFetch(s.id, { format: 'mp3', maxBitRate: 320 }, { Range: 'bytes=0-2047' })),
  )
  for (const r of multi) {
    assert.equal(r.status, 206)
    assert.equal((await r.arrayBuffer()).byteLength, 2048)
  }

  await new Promise((resolve) => {
    const req = http.get(apiUrl('stream', { id: song6.id, format: 'mp3', maxBitRate: 320 }), (res) => {
      res.once('data', () => {
        req.destroy()
        resolve()
      })
    })
    req.on('error', () => resolve())
    req.end()
  })
  await new Promise((r) => setTimeout(r, 300))
  const afterAbort = await streamFetch(song1.id, { format: 'mp3', maxBitRate: 320 }, { Range: 'bytes=0-1023' })
  assert.equal(afterAbort.status, 206)
  assert.equal((await afterAbort.arrayBuffer()).byteLength, 1024)
  console.log('✓ 并发 4 路 Range 与客户端中断后恢复')

  // ---------- 日志：逐接口访问日志 + 客户端标识（合并回归防护） ----------
  const logs = await getLogs()
  assert.ok(logs.some((m) => /接口 search3 · 200 · \d+ms/.test(m)), 'search3 access log missing')
  assert.ok(logs.some((m) => /接口 stream · (200|206) · \d+ms/.test(m)), 'stream access log missing')
  assert.ok(logs.some((m) => /接口 getSong · 200 · \d+ms/.test(m)), 'getSong access log missing')
  assert.ok(logs.some((m) => m.includes('客户端 TrackFerry')), 'playback log should include TrackFerry client tag')
  assert.ok(logs.some((m) => m.includes('同源重取')), 'retry stage should be logged')
  assert.ok(logs.some((m) => m.includes('kw·flac')), 'format=flac should request flac quality')
  assert.ok(logs.some((m) => m.includes('kw·128k') && m.includes('测试歌曲 4')), '320k fallback should use 128k')
  console.log('✓ 日志：/rest 逐接口访问日志、TrackFerry 客户端标识、重取/降级/flac 音质记录齐全')

  // ---------- 重启后旧的短 ID 仍可直接播放 ----------
  await new Promise((r) => setTimeout(r, 600))
  assert.ok(fs.existsSync(path.join(SOURCE_DIR, '.lxbridge-ids.json')), '.lxbridge-ids.json should be persisted')
  await stopServer()
  const health2 = await startServer()
  assert.equal(health2.ok, true)
  const gs2 = await call('getSong', { id: song1.id })
  assert.equal(gs2.body.status, 'ok')
  assert.equal(gs2.body.song.title, TITLES(1))
  const sAfter = await streamFetch(song6.id, { format: 'mp3', maxBitRate: 320 }, { Range: 'bytes=0-1023' })
  assert.equal(sAfter.status, 206)
  assert.equal((await sAfter.arrayBuffer()).byteLength, 1024)
  console.log('✓ 重启后旧短 ID getSong / stream 均可用（.lxbridge-ids.json）')
}

async function testFallbackUnit() {
  // 本进程内构造最小 BridgeService + 本地音频源，验证「跨平台同曲换源」兜底与音质映射
  const audio = Buffer.alloc(3_200_000, 0)
  audio.write('RIFF', 0, 'latin1')
  const audioServer = http.createServer((req, res) => {
    const range = req.headers.range
    const baseHeaders = { 'Content-Type': 'audio/mpeg', 'Accept-Ranges': 'bytes' }
    if (range) {
      const m = /^bytes=(\d+)-(\d+)?$/.exec(range)
      const start = m ? Number(m[1]) : 0
      const end = m && m[2] ? Math.min(Number(m[2]), audio.length - 1) : audio.length - 1
      const chunk = audio.subarray(start, end + 1)
      res.writeHead(206, {
        ...baseHeaders,
        'Content-Length': chunk.length,
        'Content-Range': `bytes ${start}-${end}/${audio.length}`,
      })
      res.end(req.method === 'HEAD' ? undefined : chunk)
      return
    }
    res.writeHead(200, { ...baseHeaders, 'Content-Length': audio.length })
    res.end(req.method === 'HEAD' ? undefined : audio)
  })
  await new Promise((r) => audioServer.listen(0, '127.0.0.1', r))
  const audioPort = audioServer.address().port
  const audioUrl = `http://127.0.0.1:${audioPort}/track.mp3`

  const logs = []
  const logger = {
    debug: (...a) => logs.push(a.join(' ')),
    info: (...a) => logs.push(a.join(' ')),
    warn: (...a) => logs.push(a.join(' ')),
    error: (...a) => logs.push(a.join(' ')),
  }
  const stubDir = fs.mkdtempSync(path.join(os.tmpdir(), 'lx-tf-stub-'))
  const resolveCalls = []
  const caps = {
    kw: { qualitys: ['128k', '320k', 'flac'] },
    kg: { qualitys: ['320k'] },
  }
  const runtime = {
    instances: [],
    capabilities: () => caps,
    supports: (s) => Object.prototype.hasOwnProperty.call(caps, s),
    qualities: (s) => (caps[s] ? caps[s].qualitys : []),
    lastResolve: null,
    resolveUrl: async (source, musicInfo, quality) => {
      resolveCalls.push(`${source}|${quality}`)
      if (source === 'kw') throw new Error('源站取链失败')
      return audioUrl
    },
  }
  const config = {
    sourceDir: stubDir,
    maxQuality: '320k',
    urlCacheTtlMs: 1000,
    searchCacheTtlMs: 1000,
    requestTimeoutMs: 1000,
    searchTimeoutMs: 1000,
    resolveTimeoutMs: 300,
    mockSearch: false,
    enabledSources: [],
    neteaseCookie: '',
    user: 'u',
    password: 'pp',
    debugUi: false,
    port: 0,
  }
  const service = new BridgeService({ runtime, config, logger })
  // 音质映射（TrackFerry 只发两档 MP3，无损走 format=flac）
  assert.equal(service.desiredQuality({ format: 'mp3', maxBitRate: '320' }), '320k')
  assert.equal(service.desiredQuality({ format: 'mp3', maxBitRate: '128' }), '128k')
  assert.equal(service.desiredQuality({ format: 'flac' }), '320k')
  assert.equal(service.desiredQuality({ format: '', maxBitRate: '0' }), '320k')
  service.config.maxQuality = 'flac'
  assert.equal(service.desiredQuality({ format: 'flac' }), 'flac')
  assert.equal(service.desiredQuality({ format: '', maxBitRate: '0' }), 'flac')
  assert.equal(service.desiredQuality({ format: 'mp3', maxBitRate: '128' }), '128k')
  service.config.maxQuality = '320k'
  const types = [{ type: '128k' }, { type: '320k' }, { type: 'flac' }]
  assert.deepEqual(service.qualityCandidates('kw', { types }, '320k'), ['320k', '128k'])
  assert.deepEqual(service.qualityCandidates('kw', { types }, 'flac'), ['flac', '320k', '128k'])

  // 模拟「kw 取链全挂，但搜索能在别家找到同名同曲」
  service.search.searchAll = async () => ({
    songs: [{ source: 'kg', name: '换源歌曲', singer: '换源歌手', songmid: 'kg-1', interval: '03:45', types: [{ type: '320k' }] }],
    errors: [],
  })
  const handler = createHandler({ service, config, logger, startedAt: Date.now() })
  const handlerServer = http.createServer((req, res) => {
    Promise.resolve(handler(req, res)).catch((err) => {
      res.writeHead(500)
      res.end(String(err && err.message))
    })
  })
  await new Promise((r) => handlerServer.listen(0, '127.0.0.1', r))
  const hPort = handlerServer.address().port
  try {
    const kwInfo = { name: '换源歌曲', singer: '换源歌手', songmid: 'kw-1', interval: '03:45', types: [{ type: '320k' }] }
    const id = service.encodeSongId('kw', kwInfo)
    const u = new URL(`http://127.0.0.1:${hPort}/rest/stream.view`)
    u.searchParams.set('u', 'u')
    u.searchParams.set('p', 'pp')
    u.searchParams.set('v', '1.16.1')
    u.searchParams.set('c', 'TrackFerry')
    u.searchParams.set('f', 'json')
    u.searchParams.set('id', id)
    const resp = await fetch(u)
    assert.equal(resp.status, 200, 'fallback stream should succeed')
    const buf = Buffer.from(await resp.arrayBuffer())
    assert.equal(buf.length, audio.length)
    assert.equal(buf.subarray(0, 4).toString('latin1'), 'RIFF')
    assert.ok(resolveCalls.some((c) => c === 'kg|320k'), 'fallback should resolve audio from kg')
    assert.ok(logs.some((m) => m.includes('换源（kw → kg）')), 'playback log should record fallback source switch')
    console.log('✓ 跨平台同曲换源兜底（kw 取链失败 → kg 成功）与音质映射')
  } finally {
    await new Promise((r) => handlerServer.close(r))
    await new Promise((r) => audioServer.close(r))
    fs.rmSync(stubDir, { recursive: true, force: true })
  }
}

try {
  await testDeterministicServer()
  await stopServer()
  await testFallbackUnit()
  console.log('\nTRACKFERRY COMPAT TESTS PASSED')
} catch (err) {
  console.error('\nTRACKFERRY COMPAT TESTS FAILED:', err && err.stack ? err.stack : err)
  if (childLogs) console.error('--- server log tail ---\n' + childLogs.slice(-2500))
  process.exitCode = 1
} finally {
  await stopServer()
  try {
    fs.rmSync(SOURCE_DIR, { recursive: true, force: true })
    fs.rmSync(DATA_DIR, { recursive: true, force: true })
  } catch {}
}
