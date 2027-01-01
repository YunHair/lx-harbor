'use strict'
/**
 * cron-lite（1.1.1）：渲染端 cron 表达式解析与人话描述。
 *
 * 与 src/core/cron.js 的 parseCron/describeCron 保持同一套语义（那边是调度内核，
 * 这里只做 UI 预览与保存前校验，不含 nextCronAt——下次触发时刻由服务端统一算）。
 * 挂到 window.cronLite 上，app.js 与行内脚本共用。
 */
;(function () {
  const FIELD_DEFS = [
    { min: 0, max: 59 },
    { min: 0, max: 23 },
    { min: 1, max: 31 },
    { min: 1, max: 12 },
    { min: 0, max: 6, parseMax: 7, dowAlias: true },
  ]
  const WEEK_CN = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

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
          if (stepIdx >= 0) hi = def.max
          else hi = lo
        }
        if (!Number.isInteger(lo) || !Number.isInteger(hi)) return null
      }
      if (lo < def.min || hi > (def.parseMax || def.max) || lo > hi) return null
      for (let v = lo; v <= hi; v += step) out.add(def.dowAlias && v === 7 ? 0 : v)
    }
    return out.size ? out : null
  }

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

  function describeCron(expr) {
    const c = parseCron(expr)
    if (!c) return ''
    const HHMM = (h, m) => `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}`
    const mins = [...c.mins].sort((a, b) => a - b)
    const hours = [...c.hours].sort((a, b) => a - b)
    const hhmm = hours.length === 1 && mins.length === 1 ? HHMM(hours[0], mins[0]) : null
    const list = (set) => [...set].sort((a, b) => a - b).join('、')
    if (!c.domRestricted && !c.dowRestricted && c.mons.size === 12 && hhmm) return `每天 ${hhmm}`
    if (c.domRestricted && !c.dowRestricted && c.mons.size === 12 && hhmm) return `每月 ${list(c.doms)}号 ${hhmm}`
    if (c.dowRestricted && !c.domRestricted && c.mons.size === 12 && hhmm) {
      const dows = [...c.dows].sort((a, b) => a - b).map(v => WEEK_CN[v].slice(1)).join('、')
      return `每周${dows} ${hhmm}`
    }
    const parts = String(expr || '').trim().split(/\s+/)
    const hm = /^\*\/(\d+)$/.exec(parts[1]) || /^(\d+)\/(\d+)$/.exec(parts[1])
    if (hm && c.mins.size === 1 && !c.domRestricted && !c.dowRestricted && c.mons.size === 12) {
      const step = parseInt(hm[2] || hm[1], 10)
      return step > 1 ? `每 ${step} 小时（第 ${mins[0]} 分起）` : `每小时（第 ${mins[0]} 分起）`
    }
    const mm = /^\*\/(\d+)$/.exec(parts[0])
    if (mm && c.hours.size === 24 && !c.domRestricted && !c.dowRestricted && c.mons.size === 12) {
      const step = parseInt(mm[1], 10)
      return step > 1 ? `每 ${step} 分钟` : '每分钟'
    }
    return String(expr || '').trim()
  }

  window.cronLite = { parseCron, describeCron, WEEK_CN }
})()
