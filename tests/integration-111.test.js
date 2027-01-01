'use strict'
/**
 * 1.1.1 回归：定时爬取 / 定时巡检升级为 cron 频率调度（UI「频率下拉+填写」，不暴露裸表达式）
 */
const assert = require('assert')
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..')
let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg) }
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8')

// ① cron 内核
const cronSrc = read('src', 'core', 'cron.js')
ok(/function parseCron/.test(cronSrc) && /function nextCronAt/.test(cronSrc) && /function describeCron/.test(cronSrc), 'cron.js 提供 parseCron / nextCronAt / describeCron')
ok(/module\.exports = \{ parseCron, parseField, nextCronAt, describeCron \}/.test(cronSrc), 'cron.js 导出齐备')
ok(!/require\(/.test(cronSrc.replace(/^const .*require\(.*$/gm, '')), 'cron.js 零依赖（不引第三方库）')

// ② 默认配置：cron 默认每天 02:00，旧字段保留
const storeSrc = read('src', 'core', 'store.js')
ok(/patrolCron: '0 2 \* \* \*'/.test(storeSrc) && /crawlCron: '0 2 \* \* \*'/.test(storeSrc), '默认配置：巡检/爬取 cron 默认每天 02:00')
ok(/patrolScheduleTime: '02:00'/.test(storeSrc) && /crawlScheduleTime: '02:00'/.test(storeSrc), '旧「开始时间」字段保留（回落路径）')

// ③ 调度接入：cron 优先、失败退避不受影响
const schedSrc = read('src', 'core', 'crawlSchedule.js')
ok(/const \{ nextCronAt \} = require\('\.\/cron'\)/.test(schedSrc), 'crawlSchedule 引入 nextCronAt')
ok(/if \(cronStr && nextCronAt\(cronStr, now\)\)/.test(schedSrc), 'planNextCrawl 成功分支：cron 有效时按下一个触发点推进')
const hunterSrc = read('src', 'core', 'hunter.js')
ok(/patrolCron/.test(hunterSrc) && /nextCronAt/.test(hunterSrc), 'patrolSchedule 支持 cron（优先于天数+时刻回落）')
ok(/dayStart\.setHours\(0, 0, 0, 0\)/.test(hunterSrc), '巡检 cron 从没跑过时用「当天 00:00」稳定锚点（不会永远追不上触发点）')
ok(/cron: cfg\.crawlCron/.test(hunterSrc), '爬取收尾把 crawlCron 传给 planNextCrawl')
ok(/parseCron\(cfg\.crawlCron\)\s*\?\s*`计划时刻（\$\{describeCron/.test(hunterSrc), '恢复文案用 cron 人话描述')

// ④ Web 定时器日志
const webSrc = read('src', 'server', 'web.js')
ok(/const \{ describeCron \} = require\('\.\.\/core\/cron'\)/.test(webSrc), 'web.js 引入 describeCron')
ok(/describeCron\(cfg\.patrolCron\)/.test(webSrc) && /describeCron\(cfg\.crawlCron\)/.test(webSrc), '巡检/爬取到期日志优先 cron 人话描述')
ok(/每 \$\{patrolDays\} 天 \$\{patrolTime\}/.test(webSrc) && /每 \$\{crawlDays\} 天 \$\{crawlTime\}/.test(webSrc), 'cron 无效时回落「每 N 天 HH:MM」旧文案')

// ⑤ UI：cron 构建器（下拉 + 填写）
const html = read('src', 'renderer', 'index.html')
ok(html.includes('id="cfgCrawlMode"') && html.includes('id="cfgPatrolMode"'), '两卡片有「频率」下拉')
for (const v of ['daily', 'weekly', 'monthly', 'hourly', 'minutely', 'custom']) {
  ok(html.includes(`value="${v}"`), `频率下拉含模式 ${v}`)
}
ok(html.includes('id="cfgCrawlDows"') && html.includes('id="cfgPatrolDows"'), '每周模式有星期几多选')
ok(html.includes('id="cfgCrawlDoms"') && html.includes('id="cfgPatrolDoms"'), '每月模式有几号填写')
ok(html.includes('id="cfgCrawlCronCustom"') && html.includes('id="cfgPatrolCronCustom"'), '自定义模式有表达式填写（高级）')
ok(html.includes('id="cfgCrawlCronExpr"') && html.includes('id="cfgPatrolCronExpr"'), '有调度预览（表达式 + 人话描述）')
ok(html.includes('cron-lite.js?v=1'), '渲染端引入 cron-lite（预览与校验，与服务端同语义）')

// ⑥ app.js：回填 / 构建 / 保存校验
const appjs = read('src', 'renderer', 'app.js')
ok(/function cronUIBuild/.test(appjs) && /function cronUILoad/.test(appjs) && /function cronPatchFromUI/.test(appjs), 'app.js 提供 cron 构建/回填/保存补丁')
ok(/cronPatchFromUI\('Crawl'\)/.test(appjs) && /patrolCronPatch\.__err/.test(appjs), '保存前校验无效配置并中断')
ok(/crawlCron: built\.cron|crawlCron'\]: built\.cron/.test(appjs) || /\[isCrawl \? 'crawlCron' : 'patrolCron'\]: built\.cron/.test(appjs), '保存把拼出的表达式写进 crawlCron/patrolCron')
ok(!appjs.includes('cfgCrawlDays') && !appjs.includes('cfgPatrolDays'), '旧的「相隔几天」控件引用已清理')

// ⑦ 版本与缓存戳
const pkg = require(path.join(ROOT, 'package.json'))
ok(pkg.version === '1.1.1', 'package.json 版本为 1.1.1')
ok(html.includes('PC 版 v1.1.1'), '页面品牌版本显示 1.1.1')
ok(html.includes('app.js?v=114') && html.includes('web-bridge.js?v=69') && html.includes('styles.css?v=28'), '缓存戳 v114 / v69 / v28')
const wf = read('.github', 'workflows', 'docker-publish.yml')
ok(wf.includes("assert d.get('version') == '1.1.1'"), '镜像冒烟断言版本 1.1.1')

console.log(`\nintegration-111: ${passed} assertions passed`)
