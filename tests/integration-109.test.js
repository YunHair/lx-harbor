'use strict'
/**
 * 1.0.9 回归：内置在线音源「自动认证」修复
 *
 * 背景（1.0.7~1.0.8 的 bug）：
 *   账号表单把内置在线音源的地址回填为 location.origin（如 http://192.168.3.2:7970），
 *   保存/测试连接时该地址被写进账号；而内部令牌（X-LxHarbor-Internal）在 control-api
 *   里只允许回环来源 → 从局域网地址进来的请求 401「请填写 Subsonic 用户名与密码」，
 *   但内置账号的用户名/密码框是只读的 → 无法手动填 → 死循环。
 *
 * 修复：
 *   ① 服务端 baseUrl()：builtin 账号强制走 LXHARBOR_BRIDGE_URL（统一入口注入的回环地址）
 *   ② 前端 validateAccount()：builtin 账号保留原地址，不再把 location.origin 写进账号
 *   ③ verify()：builtin 账号 401 时给出明确的「内部令牌自动认证」提示
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg) }

// ① 服务端：builtin 强制回环（导出的 baseUrl 带 /rest 后缀）
process.env.LXHARBOR_BRIDGE_URL = 'http://127.0.0.1:7970'
const sub = require(path.join(ROOT, 'src', 'core', 'services', 'subsonic.js'))
const strip = (u) => String(u || '').replace(/\/rest$/, '')
ok(strip(sub.baseUrl({ builtin: true, url: 'http://192.168.3.2:7970' })) === 'http://127.0.0.1:7970',
  '内置账号无论存什么地址，服务端都走 LXHARBOR_BRIDGE_URL 回环')
ok(strip(sub.baseUrl({ builtin: false, url: 'http://192.168.3.2:7970/' })) === 'http://192.168.3.2:7970',
  '外部账号保留原地址（去尾斜杠）')
delete process.env.LXHARBOR_BRIDGE_URL
ok(strip(sub.baseUrl({ builtin: true, url: 'http://192.168.3.2:7970' })) === 'http://192.168.3.2:7970',
  '无 LXHARBOR_BRIDGE_URL（非统一入口启动）时退回账号地址')
// ② 前端：builtin 保留原地址
const appjs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8')
ok(appjs.includes('const effectiveUrl = (editing && editing.builtin && type === \'subsonic\') ? (editing.url || url) : url'),
  'validateAccount 对内置账号保留原地址，不写 location.origin')
ok(appjs.includes('url: effectiveUrl'), '账号对象使用 effectiveUrl')

// ③ 内部令牌与 401 文案（按源码断言）
const subjs = fs.readFileSync(path.join(ROOT, 'src', 'core', 'services', 'subsonic.js'), 'utf8')
ok(subjs.includes("headers['X-LxHarbor-Internal'] = token"), '内置账号带内部令牌、不走 Basic')
ok(subjs.includes('内置在线音源走内部令牌自动认证，无需用户名密码'), 'verify 对内置账号的 401 给出明确提示')

// ④ 版本与缓存戳
const pkg = require(path.join(ROOT, 'package.json'))
const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8')
ok(pkg.version === '1.1.0', 'package.json 版本为 1.0.9')
ok(html.includes('PC 版 v1.1.0'), '页面品牌版本显示 1.0.9')
ok(html.includes('app.js?v=113') && html.includes('web-bridge.js?v=68') && html.includes('styles.css?v=27'),
  '缓存戳已提升到 v113 / v68 / v27')
for (const [f, needle, label] of [
  ['src/bridge/control-api.mjs', "version: '1.1.0'", 'control-api 版本为 1.0.9'],
  ['src/bridge/debug-ui.mjs', "version: '1.1.0'", 'debug-ui 版本为 1.0.9'],
  ['src/bridge/subsonic-api.mjs', "SERVER_VERSION = '1.1.0'", 'subsonic-api 版本为 1.0.9'],
]) {
  ok(fs.readFileSync(path.join(ROOT, ...f.split('/')), 'utf8').includes(needle), label)
}

console.log(`\nintegration-109: ${passed} assertions passed`)
