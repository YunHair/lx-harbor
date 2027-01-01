'use strict'
/**
 * 1.0.8 回归：深度整合（一体化，而非两个项目拼合）
 *   ① 设置项去重与交叉收敛：
 *      - Subsonic设置 三个保存按钮合并为页头「保存并生效」（btnBridgeSaveAll），前端范围校验与后端一致
 *      - 追更只保留一个总开关 cfgAutoFollowUpdate，追更范围 select 去掉「关闭」选项（旧 off 配置折算为未勾选）
 *      - 灌入后自动启用：全局默认 cfgEnableAfter + 账号级 accEnableAfter 覆盖，文案写明
 *      - 采集/检测超时 与 在线音源超时 口径区分说明；检测始终五平台、不受启用平台影响
 *   ② 自动化总览：三处定时任务（定时爬取 / 健康巡检 / AI 自动复检）只读汇总 + 直达
 *   ③ 跨页联动：data-goto / data-anchor 全局委托，设置页之间互链
 *   ④ 日志一体化：桥接业务日志（非 access）汇入工作台日志页「在线音源」模块
 *   ⑤ 品牌与文案去割裂：无「Subsonic 桥接版」「原 lx-subsonic-bridge」；内置在线音源在账号页只读并标注「内置」
 *   ⑥ 版本 1.0.8 与缓存戳同步
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

let pass = 0
const ok = (cond, label) => { assert.ok(cond, label); pass++; console.log('  PASS', label) }
const ROOT = path.join(__dirname, '..')
const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8')
const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8')
const app = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8')
const bridgeJs = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'web-bridge.js'), 'utf8')
const serverMjs = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
const loggerMjs = fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'logger.mjs'), 'utf8')
const webJs = fs.readFileSync(path.join(ROOT, 'src', 'server', 'web.js'), 'utf8')
const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8')
const pkg = require('../package.json')

function bodyOf(src, name) {
  const i = src.search(new RegExp('(?:async\\s+)?function\\s+' + name + '\\s*\\('))
  if (i < 0) return ''
  const start = src.indexOf('{', i)
  let d = 0
  for (let j = start; j < src.length; j++) {
    if (src[j] === '{') d++
    else if (src[j] === '}') { d--; if (d === 0) return src.slice(start, j + 1) }
  }
  return ''
}

;(async () => {
  console.log('=== ① 设置项去重与交叉收敛 ===')
  {
    ok(!html.includes('id="btnBridgeSaveAccount"') && !html.includes('id="btnBridgeSaveSettings"') && !html.includes('id="btnBridgeSaveAdvanced"'),
      'Subsonic设置不再有三个分散的保存按钮')
    ok(html.includes('id="btnBridgeSaveAll"') && /保存并生效/.test(html), 'Subsonic设置页头统一为「保存并生效」')
    const iHead = html.indexOf('id="btnBridgeSaveAll"')
    const iCard = html.indexOf('id="bridgeCard"')
    ok(iHead > 0 && iHead < iCard, '统一保存按钮位于页头（设置内容之前）')
    ok(!/btnBridgeSaveAccount|btnBridgeSaveSettings|btnBridgeSaveAdvanced/.test(app), 'app.js 已移除旧保存按钮绑定')
    ok(app.includes('BRIDGE_MS_RANGES') && app.includes('function readBridgeSettingsForm()'), '统一保存前端做范围校验')
    const readForm = bodyOf(app, 'readBridgeSettingsForm')
    ok(readForm.includes('enabledSources') && readForm.includes('patch.maxQuality') === false && /patch\s*=\s*\{[^}]*maxQuality/.test(readForm),
      '统一提交内容包含最高音质与启用平台')
    ok(readForm.includes('Number.isInteger') && readForm.includes('searchCacheTtlMs') && readForm.includes('urlCacheTtlMs'),
      '超时与缓存秒数逐项整数校验')
    const saveAll = app.slice(app.indexOf("$('btnBridgeSaveAll').addEventListener('click'"))
    ok(/api\.bridgeSetAccount\(user, newPassword\)/.test(saveAll.slice(0, 1200)), '账号有改动时随统一保存一并提交')
    ok(/api\.bridgeSetSettings\(form\.patch\)/.test(saveAll.slice(0, 1600)), '音质/平台/高级设置一次提交')

    // 追更只保留一个开关
    const selM = html.match(/<select[^>]*id="cfgAutoFollowPolicy"[\s\S]*?<\/select>/)
    ok(!!selM, '存在追更范围下拉 #cfgAutoFollowPolicy')
    const sel = selM ? selM[0] : ''
    ok(!/value="off"/.test(sel), '追更范围下拉不再有「关闭」选项（避免与总开关重复）')
    ok(/value="all"/.test(sel) && /value="substantive"/.test(sel), '追更范围只保留 全部 / 仅实质')
    ok(/追更范围/.test(html) && /总开关/.test(html), '总开关与追更范围职责写明')
    const lc = bodyOf(app, 'loadConfig')
    ok(/cfgAutoFollowUpdate'\)\.checked = c\.autoFollowScriptUpdate !== false && c\.autoFollowPolicy !== 'off'/.test(lc),
      '旧配置 autoFollowPolicy=off 折算为总开关未勾选')
    ok(/cfgAutoFollowPolicy'\)\.value = c\.autoFollowPolicy === 'substantive' \? 'substantive' : 'all'/.test(lc),
      '追更范围回填只认 all / substantive')
    const saveCfg = bodyOf(app, 'saveAllCfg')
    ok(/autoFollowPolicy: \$\('cfgAutoFollowPolicy'\)\.value === 'substantive' \? 'substantive' : 'all'/.test(saveCfg),
      '保存时不再写入 off')

    // 全局默认 vs 账号级覆盖
    ok(/默认值：新账号与未单独设置的账号跟随它/.test(html) && /单个账号可在「服务平台账号 → 编辑」里单独勾选覆盖/.test(html),
      '灌入后自动启用：写明全局默认与账号级覆盖')
    ok(html.includes('id="cfgEnableAfter"') && html.includes('id="accEnableAfter"'), '全局与账号级开关都保留')
    ok(html.indexOf('id="cfgEnableAfter"') > html.indexOf('灌入规则（同名音源怎么处理）'), 'cfgEnableAfter 仍在灌入规则卡片内（既有断言）')

    // 超时口径
    ok(/检测取链超时/.test(html) && /播放取链超时/.test(html) && /搜索总预算/.test(html), '采集检测超时与在线音源超时名称可区分')
    ok(/检测始终按酷我 \/ 酷狗 \/ QQ 音乐 \/ 网易云 \/ 咪咕五平台实测，不受在线音源「启用平台」的影响/.test(html), '说明检测五平台不受启用平台影响')
    ok(/启用平台只影响在线搜索 \/ 播放/.test(html), '说明启用平台只影响在线搜索/播放')

    // 内置账号种子字段仍在
    const { Store } = require('../src/core/store')
    ok(/builtin:\s*true/.test(fs.readFileSync(path.join(ROOT, 'src', 'core', 'store.js'), 'utf8')), '内置在线音源账号种子保留')
    ok(typeof Store === 'function', 'Store 可加载')
  }

  console.log('\n=== ② 自动化总览 ===')
  {
    ok(html.includes('id="set-automation"') && html.includes('id="autoGrid"'), '设置页存在「自动化总览」卡片与容器')
    ok(/自动化总览/.test(html) && /定时爬取 \/ 健康巡检 \/ AI 自动复检/.test(html), '总览说明列出三类定时任务')
    ok(html.includes('href="#set-automation"') && /自动化总览<\/a>/.test(html), '分区导航包含自动化总览')
    ok(app.includes('function renderAutomationOverview()') && app.includes('function refreshAutomationAi()'), '总览渲染与 AI 配置刷新函数存在')
    const ov = bodyOf(app, 'renderAutomationOverview')
    for (const k of ['crawl', 'patrol', 'ai']) ok(ov.includes(`key: '${k}'`), `总览包含 ${k} 行`)
    ok(ov.includes("goto: 'collections'") && ov.includes("anchor: 'col-schedule'"), '定时爬取可直达「采集源 → 定时爬取」')
    ok(ov.includes("goto: 'settings'") && ov.includes("anchor: 'set-patrol'"), '健康巡检可直达「健康巡检」卡片')
    ok(ov.includes("goto: 'ai-review'"), 'AI 自动复检可直达「AI 复检」页')
    ok(app.includes('renderAutomationOverview()\n  testConn()') || /loadConfig[\s\S]{0,4000}renderAutomationOverview\(\)/.test(app), '加载配置后渲染总览')
    ok(/saveAllCfg[\s\S]{0,6000}renderAutomationOverview\(\)/.test(app), '保存配置后刷新总览')
    ok(app.includes("btn.dataset.view === 'settings') { renderAutomationOverview(); refreshAutomationAi() }"), '切到设置页时刷新总览')
    ok(app.includes('refreshAutomationAi') && /r\.data\.config/.test(bodyOf(app, 'refreshAutomationAi')), 'AI 自动挡从 /api/ai-review/config 的 config 读取')
    ok(html.includes('id="col-schedule"') && html.includes('id="set-patrol"'), '总览直达标锚点存在')
  }

  console.log('\n=== ③ 跨页联动 ===')
  {
    ok(app.includes("closest('[data-goto]')") && /data-anchor/.test(app), '全局 data-goto / data-anchor 委托存在')
    ok(app.includes("nav.classList.contains('active')") || app.includes('if (!nav.classList.contains'), '目标视图已激活时直接滚动')
    for (const target of ['library', 'installed', 'subsonic', 'subsonic-debug', 'logs']) {
      ok(html.includes(`data-goto="${target}"`), `页面存在指向 ${target} 的直达按钮`)
    }
    ok(html.includes('id="accBuiltinNote"') && html.includes('accBuiltinNote'), '内置账号详情含说明与直达 Subsonic设置按钮')
    ok(css.includes('.link-btn') && css.includes('.set-links') && css.includes('.auto-row'), 'CSS 配套链接按钮 / 关联链接 / 总览行样式')
    const openForm = bodyOf(app, 'openAccountForm')
    ok(/builtin/.test(openForm) && /readOnly = builtin/.test(openForm) && /accBuiltinNote/.test(openForm), '内置在线音源在账号表单中只读并显示说明')
    ok(app.includes('内置在线音源 · 自动认证 · 对外账号见「Subsonic设置」'), '账号列表不再暴露内置回环地址文案')
  }

  console.log('\n=== ④ 日志一体化 ===')
  {
    ok(loggerMjs.includes('addSink') && loggerMjs.includes('access:') && loggerMjs.includes('entry.access = true'), 'logger 支持 addSink 与 access 标记')
    ok(webJs.includes('pushLog') && /module\.exports\s*=\s*\{[^}]*pushLog/.test(webJs), '猎手 web.js 导出 pushLog')
    ok(/logger\.addSink\(\(entry\)/.test(serverMjs) && /!entry \|\| entry\.access/.test(serverMjs), 'server.mjs 把非 access 业务日志接入猎手日志')
    ok(/module:\s*'在线音源'/.test(serverMjs), '汇聚日志模块名为「在线音源」')
    ok(/logger\.access\(/.test(serverMjs), '访问日志走 logger.access 不刷进工作台日志页')
    ok(/业务日志以「在线音源」模块汇入左侧「日志」页/.test(html) || /业务日志会以「在线音源」模块汇入工作台日志页/.test(html), '界面说明日志汇聚口径')

    // 运行时验证 sink 语义
    const { createLogger } = await import('../src/bridge/logger.mjs')
    const log = createLogger('info', 'Asia/Shanghai')
    const got = []
    const off = log.addSink((e) => got.push(e))
    log.info('hello-sink')
    log.access('info', 'GET /rest/ping')
    off()
    log.warn('after-off')
    ok(got.length === 2, 'sink 收到业务日志与访问日志，解绑后不再收到')
    ok(got[0] && got[0].message === 'hello-sink' && !got[0].access, '业务日志不带 access 标记')
    ok(got[1] && got[1].access === true, '访问日志带 access 标记（汇聚出口据此跳过）')
    const noop = log.addSink('not-a-function')
    ok(typeof noop === 'function', 'addSink 非函数入参安全忽略')
  }

  console.log('\n=== ⑤ 品牌与文案去割裂 ===')
  {
    ok(!/Subsonic 桥接版/.test(html) && !/Subsonic 桥接版/.test(bridgeJs), '不再出现「Subsonic 桥接版」')
    ok(!/原 lx-subsonic-bridge/.test(html) && !/原 lx-subsonic-bridge/.test(app), '界面不再出现「原 lx-subsonic-bridge」')
    ok(!/灌入 LX MUSIC 服务/.test(html), '灌入页标题不再以 LX MUSIC 为中心')
    ok(html.includes('<h1>灌入音源</h1>'), '灌入页标题为「灌入音源」')
    ok(html.includes('lx-harbor · 统一版'), '品牌副标题为「lx-harbor · 统一版」')
    ok(bridgeJs.includes("brand.textContent = 'lx-harbor v' + v"), '加载版本后品牌统一为 lx-harbor vX.Y.Z')
    ok(html.includes('在线音源服务（TrackFerry 等客户端）') && /内置 · 随本服务启动/.test(html), 'Subsonic设置卡片以在线音源服务为主语并标注内置')
    ok(html.includes('id="sd-scripts"') && /在线音源脚本/.test(html), '调试页脚本卡片定位为在线音源脚本并可锚点')
    ok(/到「已灌入」页管理/.test(html) && /到「音源库」/.test(html) && /在「日志」页看全部/.test(html), '调试页与已灌入/音源库/日志互链')
    ok(!/合二为一/.test(readme) && /一体化音源服务/.test(readme), 'README 以一体化产品口径描述')
    ok(/1\.1\.0/.test(readme) && /GHCR 标签：`latest`、`1\.1\.0`/.test(readme), 'README 版本与 GHCR 标签更新到 1.0.8')
  }

  console.log('\n=== ⑥ 版本与缓存戳 ===')
  {
    ok(pkg.version === '1.1.0', 'package.json 版本为 1.0.8')
    ok(html.includes('PC 版 v1.1.0'), '页面品牌版本显示 1.0.8')
    ok(html.includes('app.js?v=113') && html.includes('web-bridge.js?v=68') && html.includes('styles.css?v=27'), 'app.js / web-bridge.js / styles.css 缓存戳已提升')
    ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'control-api.mjs'), 'utf8').includes("version: '1.1.0'"), 'control-api 版本为 1.0.8')
    ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'debug-ui.mjs'), 'utf8').includes("version: '1.1.0'"), 'debug-ui 版本为 1.0.8')
    ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'subsonic-api.mjs'), 'utf8').includes("SERVER_VERSION = '1.1.0'"), 'subsonic-api 版本为 1.0.8')
  }

  console.log(`\nintegration-107: PASS ${pass} / FAIL 0`)
})().catch((e) => {
  console.error(e && e.stack || e)
  process.exit(1)
})
