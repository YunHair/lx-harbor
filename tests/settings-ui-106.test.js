'use strict'
/**
 * 1.0.6 回归：
 *   ① GitHub 加速地址（raw 加速镜像 / 自定义基址）刷新后不再被打回「自动 / 直连」
 *      —— loadConfig 里先重建镜像池下拉、再回填选中值；populateMirrors 重建选项时保留当前选中
 *      —— 旧配置里 mirror 直接存 URL 时规范成 custom + mirrorCustom
 *      —— 选自定义但地址为空/非法时阻止保存并提示；新增「当前生效镜像」提示
 *      —— 后端 Store.saveConfig 持久化 mirror / mirrorCustom 正常
 *   ② 左侧栏顺序：Subsonic设置 / Subsonic调试 位于最底部；「音源采集设置」改名「音源灌入设置」（1.0.8 起不再出现「猎手」字样）
 *   ③ 设置页美化：分区导航 + 卡片头 + 开关样式
 *   ④ 手机端自适应：移动顶栏、抽屉侧栏、响应式表格/表单
 */
const assert = require('assert')
const fs = require('fs')
const os = require('os')
const path = require('path')

let pass = 0
const ok = (cond, label) => { assert.ok(cond, label); pass++; console.log('  PASS', label) }
const ROOT = path.join(__dirname, '..')
const html = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'index.html'), 'utf8')
const css = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'styles.css'), 'utf8')
const app = fs.readFileSync(path.join(ROOT, 'src', 'renderer', 'app.js'), 'utf8')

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

console.log('=== ① GitHub 加速地址保存 / 刷新回显 ===')
{
  const pop = bodyOf(app, 'populateMirrors')
  ok(/const keep = sel\.value/.test(pop), 'populateMirrors 重建选项前记住当前选中')
  ok(/some\(o => o\.value === keep\)\) sel\.value = keep/.test(pop), 'populateMirrors 重建后恢复当前选中')

  const lc = bodyOf(app, 'loadConfig')
  const iRender = lc.indexOf('renderMirrorPool(c.mirrorPool)')
  const iApply = lc.indexOf('applyMirrorForm(c)')
  ok(iRender >= 0 && iApply > iRender, 'loadConfig 先 renderMirrorPool 再 applyMirrorForm（避免选中值被二次重建冲掉）')
  ok(!/\$\('cfgMirror'\)\.value = c\.mirror/.test(lc), 'loadConfig 不再在镜像池二次重建前直接写 select.value')
  ok(lc.includes('populateMirrors(meta.mirrors, c.mirrorPool)'), 'loadConfig 仍先填充内置镜像清单')

  const apply = bodyOf(app, 'applyMirrorForm')
  ok(/\/\^https\?:\\\/\\\/\/i\.test\(want\)/.test(apply), 'applyMirrorForm 兼容旧配置 mirror 直接是 http(s) 地址')
  ok(/custom = custom \|\| want/.test(apply) && /want = 'custom'/.test(apply), 'URL 形式迁移为 custom + mirrorCustom')
  ok(/Array\.from\(sel\.options\)\.some\(o => o\.value === want\)/.test(apply), '不在列表里的镜像 id 安全回落到 auto')
  ok(/syncMirrorCustomRow\(\)/.test(apply) && /updateMirrorTip\(\)/.test(apply), '回填后同步自定义行显隐与生效提示')

  ok(html.includes('id="mirrorCurrentTip"'), 'HTML 存在当前生效镜像提示 #mirrorCurrentTip')
  ok(html.includes('id="rowMirrorCustom"') && html.includes('id="cfgMirrorCustom"'), 'HTML 保留自定义加速地址输入框')

  const save = bodyOf(app, 'saveAllCfg')
  ok(/mirrorSel\.value === 'custom'/.test(save) && /请先填写加速地址/.test(save), '自定义镜像为空时阻止保存并提示')
  ok(/需以 http:\/\/ 或 https:\/\/ 开头/.test(save), '自定义镜像地址格式非法时阻止保存并提示')
  ok(/applyMirrorForm\(state\.config\)/.test(save), '保存成功后按回传配置重新对齐表单')

  ok(/cfgMirrorCustom'\)\.addEventListener\('input'/.test(app), '输入自定义地址时自动切到「自定义…」')
  ok(/saved !== v/.test(bodyOf(app, 'updateMirrorTip')), '表单与已保存配置不一致时提示「有改动尚未保存」')

  // 后端持久化：mirror / mirrorCustom 写入后重新加载仍保持
  const { Store } = require('../src/core/store')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'lxh-mirror-'))
  try {
    const s1 = new Store(dir)
    ok(s1.saveConfig({ mirror: 'custom', mirrorCustom: 'https://ghfast.top' }) === true, 'Store.saveConfig 写入成功')
    ok(s1.saveConfig({ mirror: 'ghfast' }) === true, 'Store.saveConfig 写入内置镜像成功')
    const s2 = new Store(dir)
    ok(s2.config.mirror === 'ghfast', '重载后保存的内置镜像 id 仍在')
    ok(s2.config.mirrorCustom === 'https://ghfast.top', '重载后自定义地址仍保留（不因选内置镜像被清空）')
    s2.saveConfig({ mirror: 'custom' })
    const s3 = new Store(dir)
    ok(s3.config.mirror === 'custom' && s3.config.mirrorCustom === 'https://ghfast.top', '重载后 custom + 自定义地址完整保留')
  } finally {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) {}
  }
}

console.log('\n=== ② 左侧栏顺序与命名 ===')
{
  const navStart = html.indexOf('<nav class="nav">')
  const navEnd = html.indexOf('</nav>', navStart)
  const nav = html.slice(navStart, navEnd)
  ok(html.includes('音源灌入设置</button>'), '侧栏按钮已改名「音源灌入设置」')
  ok(!html.includes('音源采集设置') && !html.includes('音源猎手设置'), '页面不再出现「音源采集设置」旧名')
  const iLogs = nav.indexOf('data-view="logs"')
  const iSub = nav.indexOf('data-view="subsonic"')
  const iDbg = nav.indexOf('data-view="subsonic-debug"')
  ok(iLogs > 0 && iSub > iLogs && iDbg > iSub, 'Subsonic设置 / Subsonic调试排在日志之后（最底部）')
  const views = [...nav.matchAll(/class="nav-item[^"]*"[^>]*data-view="([a-z-]+)"/g)].map(m => m[1])
  ok(views[views.length - 2] === 'subsonic' && views[views.length - 1] === 'subsonic-debug', 'Subsonic设置 / Subsonic调试是最后两个导航项')
  ok(html.includes('<h1>音源灌入设置</h1>'), '设置页标题同步改名')
}

console.log('\n=== ③ 设置页美化 ===')
{
  ok(html.includes('class="set-nav"'), '设置页存在分区快捷导航')
  ok((html.match(/class="card set-card"/g) || []).length >= 10, '设置 / 采集源卡片套用 set-card 样式')
  ok((html.match(/class="set-head"/g) || []).length >= 8, '卡片头套用 set-head 图标 + 说明结构')
  ok(css.includes('.set-nav a') && css.includes('.set-ico') && css.includes('.set-sec'), 'CSS 包含分区导航 / 卡片图标 / 小节标题样式')
  ok(css.includes('.chk > input[type="checkbox"]') && css.includes('appearance: none'), '设置页复选框改为开关样式')
  ok(app.includes("querySelectorAll('.set-nav a[href^=\"#\"]')"), '分区导航支持平滑滚动与展开折叠面板')
}

console.log('\n=== ④ 手机端自适应 ===')
{
  ok(html.includes('class="mobile-bar"') && html.includes('id="navToggle"') && html.includes('id="navBackdrop"'), 'HTML 增加手机顶栏、菜单按钮与抽屉遮罩')
  ok(html.includes('id="mobileTitle"') && html.includes('id="mobileThemeBtn"'), '手机顶栏包含页面标题与主题按钮')
  ok(css.includes('@media (max-width: 960px)'), 'CSS 包含 ≤960px 断点')
  ok(css.includes('.mobile-bar {') && css.includes('display: flex; align-items: center; gap: 10px;'), '手机顶栏样式存在')
  ok(css.includes('body.nav-open .sidebar { transform: translateX(0); }'), '侧栏在手机端以抽屉形式滑出')
  ok(css.includes('.table-wrap { overflow-x: auto;') && css.includes('.table { min-width: 640px; }'), '小屏表格支持横向滚动')
  ok(css.includes('.grid-form { grid-template-columns: 1fr;'), '小屏表单单列显示')
  ok(css.includes('.cards { grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 8px; }'), '小屏统计卡自动重排')
  ok(css.includes('@media (max-width: 600px)'), 'CSS 包含 ≤600px 手机细调断点')
  const js = bodyOf(app, 'setMobileNav') + bodyOf(app, 'closeMobileNav') + bodyOf(app, 'updateMobileTitle')
  ok(/nav-open/.test(js) && /navBackdrop/.test(bodyOf(app, 'setMobileNav')), 'JS 控制抽屉开合与遮罩')
  ok(app.includes("$('navToggle')") && app.includes("$('navBackdrop')"), 'JS 绑定菜单按钮与遮罩点击')
  ok(/closeMobileNav\(\)\s*\n\s*updateMobileTitle\(\)/.test(app), '切换视图时收起抽屉并同步标题')
}

console.log('\n=== ⑤ 版本与缓存戳 ===')
{
  const pkg = require('../package.json')
  ok(pkg.version === '1.0.8', 'package.json 版本为 1.0.8')
  ok(html.includes('app.js?v=111') && html.includes('styles.css?v=25'), 'app.js / styles.css 缓存戳已提升')
  ok(html.includes('v1.0.8'), '页面品牌版本显示 1.0.8')
}

console.log(`\nsettings-ui-106: PASS ${pass} / FAIL 0`)
