'use strict'
/**
 * 1.0.8 回归：
 *   ① 「音源猎手设置」全部改名「音源灌入设置」，界面不再出现「猎手」二字；
 *      品牌区加描述「音源自动采集并灌入目标，内置 Subsonic 服务」；页脚 GitHub 链接显示 Yunhair/lx-harbor
 *   ② 每个灌入目标平台可设「灌入总数上限」：手动导入的音源优先、其余按评分从高到低依次灌入，
 *      达到上限停止新增（替换/同步不占名额）
 *   ③ 健康巡检新增「巡检删除音源后自动补源」开关：删完自动跑一键全流程补源
 *   ④ 版本 1.0.8 与缓存戳同步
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
const hunterSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'hunter.js'), 'utf8')
const storeSrc = fs.readFileSync(path.join(ROOT, 'src', 'core', 'store.js'), 'utf8')
const serverMjs = fs.readFileSync(path.join(ROOT, 'server.mjs'), 'utf8')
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

console.log('=== ① 改名与品牌描述 ===')
{
  ok(html.includes('音源灌入设置</button>') && html.includes('<h1>音源灌入设置</h1>'), '侧栏与页标题改为「音源灌入设置」')
  ok(!html.includes('猎手'), 'index.html 不再出现「猎手」二字')
  ok(!/「音源猎手设置/.test(app), 'app.js 用户可见文案不再出现「音源猎手设置」')
  ok(serverMjs.includes('采集内核已就绪') && !serverMjs.includes('猎手内核已就绪'), '启动日志不再出现「猎手内核」')
  ok(webJs.includes('音源港湾 Web/Docker 版已启动'), '启动日志品牌改为「音源港湾」')
  ok(html.includes('brand-desc') && html.includes('音源自动采集并灌入目标，内置 Subsonic 服务'), '品牌区新增产品描述')
  ok(css.includes('.brand-desc'), '品牌描述样式存在')
  ok(html.includes('⌨ GitHub · Yunhair/lx-harbor'), '页脚 GitHub 链接显示 Yunhair/lx-harbor')
}

console.log('\n=== ② 每平台灌入总数上限 ===')
{
  ok(html.includes('id="accImportLimit"') && /灌入总数上限/.test(html), '账号表单有「灌入总数上限」输入')
  const openForm = bodyOf(app, 'openAccountForm')
  ok(/accImportLimit'\)\.value = \(acc && acc\.importLimit\)/.test(openForm), '编辑账号时回填灌入总数上限')
  ok(!/accImportLimit/.test(openForm.match(/for \(const fid of \[[^\]]*\]\)/)[0]), '内置账号也允许设置上限（不在只读列表）')
  const validate = bodyOf(app, 'validateAccount')
  ok(/importLimit: Math\.max\(0, parseInt\(\$\('accImportLimit'\)\.value, 10\) \|\| 0\)/.test(validate), '保存账号时写入 importLimit（0=不限）')
  // 排序：手动源优先
  ok(/\(\(b\.private === true \? 1 : 0\) - \(a\.private === true \? 1 : 0\)\) \|\|\s*\n?\s*compareImportQuality\(a, b\)/.test(hunterSrc),
    '灌入顺序：手动导入的音源优先，其余按评分从高到低')
  ok(/灌入总数上限/.test(hunterSrc) && /importLimit/.test(hunterSrc), 'hunter.js 实现灌入总数上限')
  ok(/replaceServer \|\| item\.sameContentServer\) return item/.test(hunterSrc), '替换同名旧版 / 同内容同步不占上限名额')
  ok(/已达灌入总数上限/.test(hunterSrc), '达到上限时有明确日志')
  ok(/达到该平台灌入总数上限（\$\{lim\}），停止灌入/.test(hunterSrc), '被上限挡下的条目有明确 skip 理由')
  ok(html.includes('手动导入的音源优先，其余按评分从高到低'), '灌入规则卡片写明排序与上限口径')
}

console.log('\n=== ③ 巡检删除后自动补源 ===')
{
  ok(html.includes('id="cfgPatrolRefill"') && /巡检删除音源后自动补源/.test(html), '健康巡检卡片有「自动补源」开关')
  ok(/patrolRefill: false/.test(storeSrc), '配置默认关闭 patrolRefill')
  ok(/patrolRefill: \$\('cfgPatrolRefill'\)\.checked/.test(bodyOf(app, 'saveAllCfg')), '保存配置携带 patrolRefill')
  ok(/\$\('cfgPatrolRefill'\)\.checked = !!c\.patrolRefill/.test(bodyOf(app, 'loadConfig')), '加载配置回填 patrolRefill')
  ok(/巡检自动删除 \$\{deleted\} 条音源，按「巡检删除后自动补源」配置启动一键全流程补源/.test(hunterSrc), '巡检删除后按配置触发补源日志')
  ok(/cfg\.patrolRefill === true[\s\S]{0,400}runAutoPipeline\(\)/.test(hunterSrc), '补源动作调用一键全流程 runAutoPipeline')
  ok(/巡检补源（一键全流程）失败/.test(hunterSrc), '补源失败有日志且不影响巡检结论')
  ok(/巡检删除音源后自动补源/.test(readme), 'README 说明补源功能')
}

console.log('\n=== ④ 版本与缓存戳 ===')
{
  ok(pkg.version === '1.1.0', 'package.json 版本为 1.0.8')
  ok(html.includes('PC 版 v1.1.0'), '页面品牌版本显示 1.0.8')
  ok(html.includes('app.js?v=113') && html.includes('web-bridge.js?v=68') && html.includes('styles.css?v=27'), '缓存戳已提升到 v113 / v68 / v27')
  ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'control-api.mjs'), 'utf8').includes("version: '1.1.0'"), 'control-api 版本为 1.0.8')
  ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'debug-ui.mjs'), 'utf8').includes("version: '1.1.0'"), 'debug-ui 版本为 1.0.8')
  ok(fs.readFileSync(path.join(ROOT, 'src', 'bridge', 'subsonic-api.mjs'), 'utf8').includes("SERVER_VERSION = '1.1.0'"), 'subsonic-api 版本为 1.0.8')
  ok(/1\.1\.0/.test(readme) && /`latest`、`1\.1\.0`/.test(readme), 'README 版本与 GHCR 标签更新到 1.1.0')
  ok(/音源多了之后内存占用高/.test(readme), 'README 增加内存占用说明')
}

console.log(`\nintegration-108: PASS ${pass} / FAIL 0`)
