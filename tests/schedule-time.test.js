'use strict'
/**
 * 1.1.0：定时任务「相隔 N 天 + 具体开始时间（默认 02:00）」单元测试
 *
 * 语义：nextScheduledAt(last, days, 'HH:MM') = 首个 ≥（last + N 天）的 HH:MM 时刻；
 *       last=0（从没跑过）= 首个 ≥ now 的 HH:MM。失败重试节奏不受时间设定影响。
 */
const assert = require('assert')
const { planNextCrawl, nextScheduledAt } = require('../src/core/crawlSchedule')
const { patrolSchedule } = require('../src/core/hunter')

let passed = 0
function ok(cond, msg) { assert.ok(cond, msg); passed++; console.log('  ✓', msg) }

const DAY = 86400000
const HOUR = 3600000

// 取一个确定的时间：2026-06-15 09:30 本地时间
function at(h, m) { const d = new Date(); d.setHours(h, m, 0, 0); return d.getTime() }
const T0 = at(9, 30)          // 今天 09:30
const T0_2 = at(2, 0)         // 今天 02:00

// ---- nextScheduledAt ----
// 精确断言：上次今天 09:30，相隔 1 天 → 明天 02:00
const d1 = new Date(T0 + DAY); d1.setHours(2, 0, 0, 0)
ok(nextScheduledAt(T0, 1, '02:00', T0) === d1.getTime(), '上次 09:30 + 1 天 → 明天 02:00')
// 相隔 3 天 → 3 天后 02:00
const d3 = new Date(T0 + 3 * DAY); d3.setHours(2, 0, 0, 0)
ok(nextScheduledAt(T0, 3, '02:00', T0) === d3.getTime(), '相隔 3 天 → 3 天后 02:00')
// 上次就在 02:00（今天），相隔 1 天 → 明天 02:00（不是今天，因为 earliest = last+1天 恰好等于今天 02:00+1天）
const T2 = at(2, 0)
ok(nextScheduledAt(T2, 1, '02:00', T2) === T2 + DAY, '上次恰在 02:00 → 明天 02:00')
// 从没跑过（last=0）→ 今天还没到 02:00 就是今天 02:00；已过就是明天
const T5 = at(5, 0)
ok(nextScheduledAt(0, 1, '02:00', T5) === T0_2 + DAY, '从没跑过且已过 02:00 → 明天 02:00')
const T1 = at(1, 0)
ok(nextScheduledAt(0, 1, '02:00', T1) === T0_2, '从没跑过且未到 02:00 → 今天 02:00')
// 无效时间 → 回落 02:00
ok(nextScheduledAt(T0, 1, 'abc', T0) === d1.getTime(), '无效时间字符串回落 02:00')
// 天数非法 → 回落 1 天
ok(nextScheduledAt(T2, 0, '02:00', T2) === T2 + DAY, '天数非法回落 1 天')

// ---- planNextCrawl：成功节奏按计划时间，失败节奏不变 ----
// 锚点语义：上次今天 09:30、每 2 天 02:00 → 锚点（今天 02:00）≤ 上次 → +2 天 = 2 天后 02:00
const pAnchor = new Date(T0); pAnchor.setHours(2, 0, 0, 0)
while (pAnchor.getTime() <= T0) pAnchor.setTime(pAnchor.getTime() + 2 * DAY)
const p1 = planNextCrawl({ now: T0, intervalHours: 24, scheduleDays: 2, scheduleTime: '02:00', lastCrawl: T0, lastResult: { ok: true } })
ok(p1.kind === 'normal' && p1.dueAt === pAnchor.getTime(), '成功节奏：以上次执行日为锚点，2 天后的 02:00')
const pFail = planNextCrawl({ now: T0, intervalHours: 24, scheduleDays: 2, scheduleTime: '02:00', lastCrawl: T0, lastResult: { ok: false, attempts: 1 }, quota: { ok: true }, proxyHealthy: false })
ok(pFail.kind === 'backoff' && pFail.dueAt === T0 + 5 * 60000, '失败节奏：退避不受开始时间影响')
const pNoTime = planNextCrawl({ now: T0, intervalHours: 24, lastCrawl: T0, lastResult: { ok: true } })
ok(pNoTime.dueAt === T0 + 24 * HOUR, '没设开始时间 → 维持「lastCrawl + 间隔」旧行为')

// ---- patrolSchedule：成功节奏按时间，失败重试不变 ----
const cfgP = { patrolIntervalHours: 24, patrolIntervalDays: 1, patrolScheduleTime: '02:00', patrolRetryMinutes: 15 }
const M = 60000
ok(patrolSchedule(cfgP, { lastRun: T0, lastAttempt: T0 }, T0).due === false, '巡检：上次今天 09:30，未到明天 02:00 → 未到期')
ok(patrolSchedule(cfgP, { lastRun: T0, lastAttempt: T0 }, d1.getTime() + M).due === true, '巡检：到了明天 02:00 后 → 到期')
ok(patrolSchedule(cfgP, { lastRun: T0, lastAttempt: T0, lastError: 'fetch failed' }, T0 + 16 * M).due === true, '巡检：失败轮按重试间隔（15 分钟），不受开始时间限制')
ok(patrolSchedule(cfgP, { lastRun: T0, lastAttempt: T0, lastError: 'fetch failed' }, T0 + 10 * M).due === false, '巡检：失败轮重试间隔未到 → 未到期')
// 没设时间 → 旧的「距上次 ≥ 间隔」
const cfgOld = { patrolIntervalHours: 24, patrolRetryMinutes: 15 }
ok(patrolSchedule(cfgOld, { lastRun: T0, lastAttempt: T0 }, T0 + 24 * HOUR).due === true, '未设开始时间 → 维持「距上次 ≥ 间隔」旧行为')

console.log(`\nschedule-time: ${passed} assertions passed`)
