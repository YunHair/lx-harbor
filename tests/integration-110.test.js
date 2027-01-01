'use strict'
/**
 * 1.1.0 回归：定时爬取 / 定时巡检支持「相隔 N 天 + 指定开始时间（默认 02:00）」
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg) }
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

// ① 默认配置
const storeSrc = read('src', 'core', 'store.js')
ok(/patrolIntervalDays: 1/.test(storeSrc) && /patrolScheduleTime: '02:00'/.test(storeSrc), '默认配置：巡检 1 天 02:00')
ok(/crawlIntervalDays: 1/.test(storeSrc) && /crawlScheduleTime: '02:00'/.test(storeSrc), '默认配置：爬取 1 天 02:00')

// ② 核心调度
const schedSrc = read('src', 'core', 'crawlSchedule.js')
ok(/function nextScheduledAt/.test(schedSrc), 'crawlSchedule 导出 nextScheduledAt（锚点 + N 天步进）')
ok(/module\.exports = \{[^}]*nextScheduledAt/.test(schedSrc), 'nextScheduledAt 已导出')
const hunterSrc = read('src', 'core', 'hunter.js')
ok(/patrolScheduleTime/.test(hunterSrc) && /nextScheduledAt\(last, cfg && cfg\.patrolIntervalDays, timeStr, t\)/.test(hunterSrc), 'patrolSchedule 成功节奏按巡检时间推进')
ok(/scheduleTime: cfg\.crawlScheduleTime/.test(hunterSrc), '爬取收尾把 crawlScheduleTime 传给 planNextCrawl')

// ③ Web 定时器
const webSrc = read('src', 'server', 'web.js')
ok(/if \(sched\.due\)/.test(webSrc), '巡检定时器统一走 sched.due（含时间判据与失败退避）')
ok(/每 \$\{patrolDays\} 天 \$\{patrolTime\}/.test(webSrc), '巡检到期日志显示「每 N 天 HH:MM」')
ok(/每 \$\{crawlDays\} 天 \$\{crawlTime\}/.test(webSrc), '爬取到期日志显示「每 N 天 HH:MM」')
ok(/crawlIntervalHours/.test(webSrc), '未设开始时间仍回落「小时间隔」旧判据（兼容契约）')

// ④ UI
const html = read('src', 'renderer', 'index.html')
ok(html.includes('id="cfgCrawlDays"') && html.includes('id="cfgCrawlTime"'), '定时爬取卡片有「相隔几天 + 开始时间」')
ok(html.includes('id="cfgPatrolDays"') && html.includes('id="cfgPatrolTime"'), '巡检卡片有「相隔几天 + 巡检开始时间」')
ok(!html.includes('id="cfgCrawlHours"') && !html.includes('id="cfgPatrolHours"'), '旧的小时间隔输入框已移除')
ok(html.includes('type="time" value="02:00"'), '开始时间用 time 控件且默认 02:00')
const appjs = read('src', 'renderer', 'app.js')
ok(appjs.includes("c.crawlScheduleTime || '02:00'") && appjs.includes("c.patrolScheduleTime || '02:00'"), '自动化总览显示「每 N 天 HH:MM」')
ok(appjs.includes('crawlIntervalHours: Math.max(1, Math.min(720, parseInt($(\'cfgCrawlDays\').value, 10) || 1) * 24)'), '保存时把 crawlIntervalHours 同步为天数×24（兼容桌面版旧路径）')
ok(appjs.includes('patrolIntervalHours: Math.max(1, Math.min(720, parseInt($(\'cfgPatrolDays\').value, 10) || 1) * 24)'), '保存时把 patrolIntervalHours 同步为天数×24')

// ⑤ 版本与缓存戳
const pkg = require(path.join(ROOT, 'package.json'))
ok(pkg.version === '1.1.0', 'package.json 版本为 1.1.0')
ok(html.includes('PC 版 v1.1.0'), '页面品牌版本显示 1.1.0')
ok(html.includes('app.js?v=113') && html.includes('web-bridge.js?v=68') && html.includes('styles.css?v=27'), '缓存戳已提升到 v113 / v68 / v27')
for (const [f, needle, label] of [
  ['src/bridge/control-api.mjs', "version: '1.1.0'", 'control-api 版本为 1.1.0'],
  ['src/bridge/debug-ui.mjs', "version: '1.1.0'", 'debug-ui 版本为 1.1.0'],
  ['src/bridge/subsonic-api.mjs', "SERVER_VERSION = '1.1.0'", 'subsonic-api 版本为 1.1.0'],
]) {
  ok(read(...f.split('/')).includes(needle), label)
}
const readme = read('README.md')
ok(/1\.1\.0/.test(readme) && /GHCR 标签：`latest`、`1\.1\.0`/.test(readme), 'README 版本与 GHCR 标签更新到 1.1.0')
ok(/相隔 N 天 \+ 指定开始时间/.test(readme), 'README 说明定时任务支持相隔天数与开始时间')

console.log(`\nintegration-110: ${passed} assertions passed`)
