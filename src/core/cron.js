'use strict'
/**
 * 轻量 5 段 cron 解析 / 下次触发计算（1.1.1）
 *
 * 为什么自己写而引 node-cron：只需要「给一个时刻，算下一次触发点」这一个纯函数，
 * 依赖越少越好（镜像体积、供应链、桌面版兼容都要考虑）；标准 vixie 语义足够：
 *   支持 星号、星号/步长、单值、逗号列表、区间、区间加步长
 *   分(0-59) 时(0-23) 日(1-31) 月(1-12) 周(0-6，0=周日)
 *   日与周**同时受限**时按 vixie 语义取 OR（任一命中即触发）。
 *
 * UI 不直接暴露 `* * * * *`：前端用「频率下拉 + 填写」拼出表达式存进配置
 * （crawlCron / patrolCron），这里只负责解析与计算；「高级→自定义」才允许直填。
 *
 * 纯函数：不读时间（nextCronAt 的 after 由调用方给）、不碰网络，方便单测。
 */

const FIELD_DEFS = [
  { min: 0, max: 59 }, // minute
  { min: 0, max: 23 }, // hour
  { min: 1, max: 31 }, // dom
  { min: 1, max: 12 }, // month
  { min: 0, max: 6, parseMax: 7, dowAlias: true }, // dow（0=周日；7 是周日的别名，枚举时归一为 0）
]

/** 解析单个字段（星号、星号/步长、单值、逗号列表、区间、区间加步长）→ 命中值集合；非法返回 null */
function parseField(raw, def) {
  const s = String(raw == null ? '' : raw).trim().toLowerCase()
  if (!s) return null
  const out = new Set()
  for (const part of s.split(',')) {
    const seg = part.trim()
    if (!seg) return null
    let range = seg
    let step = 1
    const stepIdx = seg.indexOf('/')
    if (stepIdx >= 0) {
      range = seg.slice(0, stepIdx)
      step = parseInt(seg.slice(stepIdx + 1), 10)
      if (!(step >= 1)) return null
    }
    let lo = def.min
    let hi = def.max
    if (range !== '*') {
      const dash = range.indexOf('-')
      if (dash >= 0) {
        lo = parseInt(range.slice(0, dash), 10)
        hi = parseInt(range.slice(dash + 1), 10)
      } else {
        lo = parseInt(range, 10)
        if (stepIdx >= 0) hi = def.max // `a/n` = 从 a 起每 n（vixie：首值 a）
        else hi = lo
      }
      if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null
    }
    // range === '*' 时 lo/hi 保持全域默认（`*/n` 同理），直接落入下面的枚举
    if (lo < def.min || hi > (def.parseMax || def.max) || lo > hi) return null
    for (let v = lo; v <= hi; v += step) out.add(def.dowAlias && v === 7 ? 0 : v)
  }
  return out.size ? out : null
}

/**
 * 解析 5 段 cron 表达式。
 * @returns {{mins:Set, hours:Set, doms:Set, mons:Set, dows:Set,
 *            domRestricted:boolean, dowRestricted:boolean}|null} 非法表达式返回 null
 */
function parseCron(expr) {
  const parts = String(expr || '').trim().split(/\s+/)
  if (parts.length !== 5) return null
  const mins = parseField(parts[0], FIELD_DEFS[0])
  const hours = parseField(parts[1], FIELD_DEFS[1])
  const doms = parseField(parts[2], FIELD_DEFS[2])
  const mons = parseField(parts[3], FIELD_DEFS[3])
  const dows = parseField(parts[4], FIELD_DEFS[4])
  if (!mins || !hours || !doms || !mons || !dows) return null
  return {
    mins, hours, doms, mons, dows,
    domRestricted: parts[2].trim() !== '*',
    dowRestricted: parts[4].trim() !== '*',
  }
}

const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

/** 把字段集合渲染成紧凑人话片段（用于 describeCron） */
function listText(set, unit, map) {
  const arr = [...set].sort((a, b) => a - b)
  if (map) return arr.map(v => map[v] != null ? map[v] : String(v)).join('、')
  return arr.join('、') + unit
}

/**
 * 人话描述（日志 / 面板 / UI 预览共用）。解析失败返回空串。
 * 例：每天 02:00 / 每周一、周五 02:00 / 每月 1、15 号 02:00 / 每 6 小时 / 每 30 分钟
 * 表达不了的字段组合直接回落原始表达式，不硬凑。
 */
function describeCron(expr) {
  const c = parseCron(expr)
  if (!c) return ''
  const HHMM = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
  const mins = [...c.mins].sort((a, b) => a - b)
  const hours = [...c.hours].sort((a, b) => a - b)
  const hhmm = hours.length === 1 && mins.length === 1 ? HHMM(hours[0], mins[0]) : null

  // 每天（日/周均不限）
  if (!c.domRestricted && !c.dowRestricted && c.mons.size === 12 && hhmm) {
    return `每天 ${hhmm}`
  }
  // 每月几号
  if (c.domRestricted && !c.dowRestricted && c.mons.size === 12 && hhmm) {
    return `每月 ${listText(c.doms, '号')} ${hhmm}`
  }
  // 每周几
  if (c.dowRestricted && !c.domRestricted && c.mons.size === 12 && hhmm) {
    const dows = [...c.dows].sort((a, b) => a - b).map(v => WEEK_CN[v].slice(1)).join('、')
    return `每周${dows} ${hhmm}`
  }
  // 每 N 小时（hour = */n 或 a/n，分钟固定）
  const hourRaw = String(expr || '').trim().split(/\s+/)[1]
  const hm = /^\*\/(\d+)$/.exec(hourRaw) || /^(\d+)\/(\d+)$/.exec(hourRaw)
  if (hm && c.mins.size === 1 && !c.domRestricted && !c.dowRestricted && c.mons.size === 12) {
    const step = parseInt(hm[2] || hm[1], 10)
    if (step > 1) return `每 ${step} 小时（第 ${mins[0]} 分起）`
    return `每小时（第 ${mins[0]} 分起）`
  }
  // 每 N 分钟（分钟 = */n）
  const minRaw = String(expr || '').trim().split(/\s+/)[0]
  const mm = /^\*\/(\d+)$/.exec(minRaw)
  if (mm && c.hours.size === 24 && !c.domRestricted && !c.dowRestricted && c.mons.size === 12) {
    const step = parseInt(mm[1], 10)
    if (step > 1) return `每 ${step} 分钟`
    return `每分钟`
  }
  return String(expr || '').trim()
}

/**
 * 「after 之后（严格大于）的下一次触发时刻」（本地时区，毫秒时间戳）。
 * after 传 0/undefined 时以当前时间起算。
 * 逐天扫描（最多 5 年）+ 当天逐时逐分，量级极小且不依赖任何第三方库。
 * 找不到（表达式 5 年内无命中，理论上不可能）返回 0。
 */
function nextCronAt(expr, after) {
  const c = parseCron(expr)
  if (!c) return 0
  const base = Number(after) > 0 ? Number(after) : Date.now()
  const start = new Date(base + 60000) // 严格大于 after 的那一分钟起
  start.setSeconds(0, 0)
  const dayLimit = 366 * 5
  for (let dOff = 0; dOff < dayLimit; dOff++) {
    const day = new Date(start.getTime())
    day.setDate(day.getDate() + dOff)
    if (!c.mons.has(day.getMonth() + 1)) continue
    const domOk = c.doms.has(day.getDate())
    const dowOk = c.dows.has(day.getDay())
    const dayMatch = (c.domRestricted && c.dowRestricted) ? (domOk || dowOk) : (domOk && dowOk)
    if (!dayMatch) continue
    const hours = [...c.hours].sort((a, b) => a - b)
    for (const h of hours) {
      if (dOff === 0 && h < day.getHours()) continue
      for (const m of [...c.mins].sort((a, b) => a - b)) {
        if (dOff === 0 && h === day.getHours() && m < day.getMinutes()) continue
        const hit = new Date(day.getTime())
        hit.setHours(h, m, 0, 0)
        return hit.getTime()
      }
    }
  }
  return 0
}

module.exports = { parseCron, parseField, nextCronAt, describeCron }
