'use strict'
/**
 * 1.1.1：cron 内核单元测试（src/core/cron.js）
 * 覆盖 parseCron（字段语法与非法值）、describeCron（人话描述）、nextCronAt（下次触发），
 * 以及 planNextCrawl / patrolSchedule 的 cron 优先与回落路径。
 */
const assert = require('assert')
const { parseCron, describeCron, nextCronAt } = require('../src/core/cron')
const { planNextCrawl } = require('../src/core/crawlSchedule')
const { patrolSchedule } = require('../src/core/hunter')

let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg) }
function eq(actual, expected, msg) { assert.strictEqual(actual, expected, msg); passed++; console.log('  ✓', msg) }

const DAY = 86400000
const M = 60000
const fmt = (t) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}` }
function at(y, mo, d, h, mi) { return new Date(y, mo - 1, d, h, mi, 0, 0).getTime() }

// ---- parseCron ----
ok(parseCron('0 2 * * *'), 'parseCron：标准表达式可解析')
ok(!parseCron('bad'), 'parseCron：段数不对 → null')
ok(!parseCron('60 2 * * *'), 'parseCron：分钟越界 → null')
ok(!parseCron('0 24 * * *'), 'parseCron：小时越界 → null')
ok(!parseCron('0 2 0 * *'), 'parseCron：日号越界（0 号）→ null')
ok(!parseCron('0 2 * 13 *'), 'parseCron：月份越界 → null')
ok(!parseCron('0 2 * * 8'), 'parseCron：周越界（8）→ null')
ok(!parseCron('*/0 * * * *'), 'parseCron：步长为 0 → null')
const c15 = parseCron('*/15 * * * *')
ok(c15 && c15.mins.size === 4 && [0, 15, 30, 45].every(v => c15.mins.has(v)), 'parseCron：*/15 枚举正确')
const cRange = parseCron('10-20/5 2 * * *')
ok(cRange && [...cRange.mins].sort().join(',') === '10,15,20', 'parseCron：区间+步长 10-20/5 枚举正确')
const c7 = parseCron('0 2 * * 7')
ok(c7 && c7.dows.has(0), 'parseCron：周 7 归一为周日（0）')

// ---- describeCron ----
eq(describeCron('0 2 * * *'), '每天 02:00', 'describeCron：每天')
eq(describeCron('5 3 * * *'), '每天 03:05', 'describeCron：每天（非整点）')
eq(describeCron('30 2 * * 1,5'), '每周一、五 02:30', 'describeCron：每周')
eq(describeCron('0 2 * * 7'), '每周日 02:00', 'describeCron：每周日（7 别名）')
eq(describeCron('0 3 1,15 * *'), '每月 1、15号 03:00', 'describeCron：每月')
eq(describeCron('0 */6 * * *'), '每 6 小时（第 0 分起）', 'describeCron：每 N 小时')
eq(describeCron('*/15 * * * *'), '每 15 分钟', 'describeCron：每 N 分钟')
eq(describeCron('bad expr'), '', 'describeCron：非法表达式 → 空串（回落原始文案）')
eq(describeCron('60 2 * * *'), '', 'describeCron：越界表达式 → 空串')

// ---- nextCronAt ----
// 每天 02:00：从 09:30 起 → 明天 02:00
eq(fmt(nextCronAt('0 2 * * *', at(2026, 1, 10, 9, 30))), '2026-01-11 02:00', 'nextCronAt：当天已过 02:00 → 明天 02:00')
// 从当天 01:00 起 → 今天 02:00（严格大于 after：01:00 后的下一个触发）
eq(fmt(nextCronAt('0 2 * * *', at(2026, 1, 10, 1, 0))), '2026-01-10 02:00', 'nextCronAt：当天未到 02:00 → 今天 02:00')
// 严格大于：after 恰好等于触发点 → 下一个触发点
eq(fmt(nextCronAt('0 2 * * *', at(2026, 1, 10, 2, 0))), '2026-01-11 02:00', 'nextCronAt：after 恰在触发点 → 明天（严格大于）')
// 每周一：周六起 → 下周一
eq(fmt(nextCronAt('30 2 * * 1', at(2026, 1, 10, 9, 0))), '2026-01-12 02:30', 'nextCronAt：每周一')
// 每月 1、15 号：10 号起 → 15 号
eq(fmt(nextCronAt('0 3 1,15 * *', at(2026, 1, 10, 9, 0))), '2026-01-15 03:00', 'nextCronAt：每月 1、15 号')
// 每 6 小时：09:30 起 → 12:00
eq(fmt(nextCronAt('0 */6 * * *', at(2026, 1, 10, 9, 30))), '2026-01-10 12:00', 'nextCronAt：每 6 小时')
// 每 15 分钟：09:31 起 → 09:45
eq(fmt(nextCronAt('*/15 * * * *', at(2026, 1, 10, 9, 31))), '2026-01-10 09:45', 'nextCronAt：每 15 分钟')
// 日+周同时受限 → OR（vixie）：1 号或周日，1 月 2 日（周五）起 → 1 月 4 日（周日）
eq(fmt(nextCronAt('0 2 1 * 0', at(2026, 1, 2, 9, 0))), '2026-01-04 02:00', 'nextCronAt：日与周同时受限取 OR')
// after=0（从没跑过）→ 以当前时间起算（返回未来时刻即可）
ok(nextCronAt('0 2 * * *', 0) > Date.now(), 'nextCronAt：after=0 → 以当前时间起算的未来触发点')
eq(nextCronAt('bad', at(2026, 1, 10, 9, 0)), 0, 'nextCronAt：非法表达式 → 0')

// ---- planNextCrawl：cron 优先，回落路径不变 ----
const T0 = at(2026, 1, 10, 9, 30)
// 有 cron → 纯日历推进（不看 lastCrawl 锚点）
const pCron = planNextCrawl({ now: T0, intervalHours: 24, cron: '0 2 * * *', lastCrawl: T0, lastResult: { ok: true } })
eq(fmt(pCron.dueAt), '2026-01-11 02:00', 'planNextCrawl：有 cron → 下一个 cron 触发点')
// 无 cron → 回落「相隔 N 天 + HH:MM」
const pAnchor = new Date(T0); pAnchor.setHours(2, 0, 0, 0)
while (pAnchor.getTime() <= T0) pAnchor.setTime(pAnchor.getTime() + 2 * DAY)
const pFallback = planNextCrawl({ now: T0, intervalHours: 24, cron: '', scheduleDays: 2, scheduleTime: '02:00', lastCrawl: T0, lastResult: { ok: true } })
eq(pFallback.dueAt, pAnchor.getTime(), 'planNextCrawl：cron 空 → 回落「相隔 N 天 + 开始时间」')
// cron 非法 → 同样回落
const pBad = planNextCrawl({ now: T0, intervalHours: 24, cron: 'oops', scheduleDays: 2, scheduleTime: '02:00', lastCrawl: T0, lastResult: { ok: true } })
eq(pBad.dueAt, pAnchor.getTime(), 'planNextCrawl：cron 非法 → 回落「相隔 N 天 + 开始时间」')
// 都没有 → 旧小时间隔
const pHourly = planNextCrawl({ now: T0, intervalHours: 24, lastCrawl: T0, lastResult: { ok: true } })
eq(pHourly.dueAt, T0 + 24 * 3600000, 'planNextCrawl：无 cron 无时刻 → lastCrawl + 小时间隔')
// 失败节奏：cron 不影响退避
const pFail = planNextCrawl({ now: T0, intervalHours: 24, cron: '0 2 * * *', lastCrawl: T0, lastResult: { ok: false, attempts: 1 }, quota: { ok: true }, proxyHealthy: false })
eq(pFail.kind, 'backoff', 'planNextCrawl：失败轮仍走退避（cron 不影响）')
eq(pFail.dueAt, T0 + 5 * M, 'planNextCrawl：失败退避 5 分钟')

// ---- patrolSchedule：cron 优先，失败重试不变 ----
const cfgCron = { patrolIntervalHours: 24, patrolCron: '0 2 * * *', patrolRetryMinutes: 15 }
ok(patrolSchedule(cfgCron, { lastRun: T0, lastAttempt: T0 }, T0).due === false, '巡检：有 cron，上次 09:30，未到明天 02:00 → 未到期')
ok(patrolSchedule(cfgCron, { lastRun: T0, lastAttempt: T0 }, at(2026, 1, 11, 2, 1)).due === true, '巡检：有 cron，过了次日 02:00 → 到期')
// 从没跑过（last=0）→ 锚点为「当天 00:00」：今天的触发点已过就先跑一轮，未到则等今天首个触发点
ok(patrolSchedule(cfgCron, { lastRun: 0, lastAttempt: 0 }, at(2026, 1, 10, 1, 0)).due === false, '巡检：有 cron，从没跑过且未到今天 02:00 → 不提前跑')
ok(patrolSchedule(cfgCron, { lastRun: 0, lastAttempt: 0 }, at(2026, 1, 10, 2, 1)).due === true, '巡检：有 cron，从没跑过，过了今天 02:00 → 到期')
ok(patrolSchedule(cfgCron, { lastRun: 0, lastAttempt: 0 }, at(2026, 1, 10, 9, 30)).due === true, '巡检：有 cron，从没跑过且当天触发点已过 → 到期（当天补跑一轮）')
ok(patrolSchedule(cfgCron, { lastRun: T0, lastAttempt: T0, lastError: 'fetch failed' }, T0 + 16 * M).due === true, '巡检：失败轮按重试间隔（15 分钟），cron 不限制失败重试')
// cron 非法 → 回落「相隔 N 天 + HH:MM」
const cfgCronBad = { patrolIntervalHours: 24, patrolCron: 'oops', patrolIntervalDays: 1, patrolScheduleTime: '02:00', patrolRetryMinutes: 15 }
ok(patrolSchedule(cfgCronBad, { lastRun: T0, lastAttempt: T0 }, T0).due === false, '巡检：cron 非法 → 回落天数+时刻判据')
// 无 cron → 回落小时判据
const cfgOld = { patrolIntervalHours: 24, patrolRetryMinutes: 15 }
ok(patrolSchedule(cfgOld, { lastRun: T0, lastAttempt: T0 }, T0 + 24 * 3600000).due === true, '巡检：无 cron → 「距上次 ≥ 间隔」旧行为')

console.log(`\ncron: ${passed} assertions passed`)
