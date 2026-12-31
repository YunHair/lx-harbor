const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, silent: 99 }
const MAX_ENTRIES = 400

function localFormatter(timeZone) {
  try {
    const fmt = new Intl.DateTimeFormat('sv-SE', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    })
    return (date) => fmt.format(date)
  } catch {
    return (date) => date.toLocaleString('sv-SE', { hour12: false })
  }
}

export function createLogger(level = 'info', timeZone = 'Asia/Shanghai') {
  let threshold = LEVELS[level] ?? LEVELS.info
  const entries = []
  const sinks = []
  const formatLocal = localFormatter(timeZone)

  const write = (name, args, meta) => {
    if (LEVELS[name] < threshold) return
    const message = args
      .map((v) => {
        if (typeof v === 'string') return v
        if (v instanceof Error) return v.stack || v.message
        try {
          return JSON.stringify(v)
        } catch {
          return String(v)
        }
      })
      .join(' ')
      .slice(0, 4000)
    const now = new Date()
    const stamp = formatLocal(now)
    const entry = { time: now.toISOString(), local: stamp, level: name, message }
    if (meta && meta.access) entry.access = true
    entries.push(entry)
    if (entries.length > MAX_ENTRIES) entries.splice(0, entries.length - MAX_ENTRIES)
    if (sinks.length) {
      for (const sink of sinks) {
        try {
          sink(entry)
        } catch {
          /* 单个日志汇聚出口异常不影响主流程 */
        }
      }
    }
    const out = name === 'error' || name === 'warn' ? console.error : console.log
    out(`[${stamp}] [${name}] ${message}`)
  }

  return {
    debug: (...args) => write('debug', args),
    info: (...args) => write('info', args),
    warn: (...args) => write('warn', args),
    error: (...args) => write('error', args),
    // 接口访问日志（/rest/* 逐接口记录）：与业务日志同源落盘，但在对外汇聚出口带 access 标记，
    // 工作台「日志」页据此跳过逐请求刷屏（逐请求明细仍在「Subsonic调试」页查看）。
    access: (name, ...args) => write(name, args, { access: true }),
    // 日志汇聚出口：统一版把在线音源服务的业务日志汇入工作台「日志」页，一个入口看全链路
    addSink(fn) {
      if (typeof fn !== 'function') return () => {}
      sinks.push(fn)
      return () => {
        const i = sinks.indexOf(fn)
        if (i >= 0) sinks.splice(i, 1)
      }
    },
    getEntries(limit = 200) {
      const n = Math.max(1, Math.min(Number(limit) || 200, MAX_ENTRIES))
      return entries.slice(-n)
    },
    localTime(date = new Date()) {
      return formatLocal(date)
    },
    clearEntries() {
      entries.length = 0
    },
    // 运行时切换日志级别（设置页「高级设置 → 日志级别」用）：只影响之后写入的日志
    setLevel(next) {
      if (!Object.prototype.hasOwnProperty.call(LEVELS, next)) return false
      threshold = LEVELS[next]
      return true
    },
    getLevel() {
      return Object.keys(LEVELS).find((k) => LEVELS[k] === threshold) || 'info'
    },
  }
}
