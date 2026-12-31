import fs from 'node:fs'
import path from 'node:path'

export const MAX_SOURCE_BYTES = 2 * 1024 * 1024
const STATE_FILE = '.lxhb-control.json'
const VALID_SOURCES = new Set(['kw', 'kg', 'tx', 'wy', 'mg'])

export class SourceManagerError extends Error {
  constructor(status, code, message) {
    super(message)
    this.status = status
    this.code = code
  }
}

export function safeEqualString(a, b) {
  return String(a) === String(b)
}

export function httpError(status, code, message) {
  return new SourceManagerError(status, code, message)
}

export function sanitizeScriptName(name, fallback = 'source.js') {
  let base = path.basename(String(name || '').trim() || fallback)
  base = base
    .replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
  if (!base) base = fallback
  if (!/\.js$/i.test(base)) base += '.js'
  if (base.length > 120) base = base.slice(0, 117) + '.js'
  return base
}

export function isInside(parent, file) {
  const rel = path.relative(path.resolve(parent), path.resolve(file))
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel)
}

async function fetchScriptFromUrl(rawUrl) {
  let u
  try {
    u = new URL(String(rawUrl || '').trim())
  } catch {
    throw httpError(400, 'bad_request', '链接格式不正确')
  }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') {
    throw httpError(400, 'bad_request', '只支持 http:// 或 https:// 链接')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 20000)
  try {
    const resp = await fetch(u, {
      headers: { 'User-Agent': 'lx-harbor/1.0' },
      redirect: 'follow',
      signal: controller.signal,
    })
    if (!resp.ok) throw httpError(400, 'download_failed', `下载脚本失败：HTTP ${resp.status}`)
    const len = Number(resp.headers.get('content-length') || 0)
    if (len && len > MAX_SOURCE_BYTES) throw httpError(400, 'too_large', '脚本超过 2MB 限制')
    const text = await resp.text()
    if (Buffer.byteLength(text, 'utf8') > MAX_SOURCE_BYTES) {
      throw httpError(400, 'too_large', '脚本超过 2MB 限制')
    }
    const trimmed = text.trim()
    if (!trimmed) throw httpError(400, 'empty', '链接返回空内容')
    if (/^<(!doctype|html|\?xml)/i.test(trimmed)) {
      throw httpError(400, 'not_js', '链接返回的不是 JavaScript 脚本')
    }
    return { content: text, filename: path.basename(u.pathname) || '' }
  } catch (err) {
    if (err instanceof SourceManagerError) throw err
    throw httpError(400, 'download_failed', `下载脚本失败：${err.name === 'AbortError' ? '超时' : err.message}`)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 音源脚本管理：桥接调试台与猎手灌入共用这一份实现，避免两套增删/启停逻辑漂移。
 * id 统一为 sourceDir 下的文件名（baseFile），因为桥接以文件为加载单位、@name 不要求唯一。
 */
export function createSourceManager({ config, service, logger }) {
  const runtime = service.runtime
  const statePath = path.join(config.sourceDir, STATE_FILE)

  function leafName(inst) {
    return path.basename(inst.file)
  }

  function findInstance(id) {
    const fileName = path.basename(String(id || '').trim())
    if (!fileName || !/\.js$/i.test(fileName)) {
      throw httpError(400, 'bad_request', '脚本 id 不合法（应为 .js 文件名）')
    }
    const inst = runtime.instances.find((i) => leafName(i) === fileName)
    if (!inst) throw httpError(404, 'not_found', `音源脚本不存在：${fileName}`)
    return inst
  }

  function readState() {
    try {
      const raw = JSON.parse(fs.readFileSync(statePath, 'utf8'))
      if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw
    } catch {}
    return {}
  }

  function writeState(state) {
    try {
      fs.mkdirSync(config.sourceDir, { recursive: true })
      const tmp = `${statePath}.${process.pid}.tmp`
      fs.writeFileSync(tmp, JSON.stringify(state, null, 2), 'utf8')
      fs.renameSync(tmp, statePath)
    } catch (err) {
      logger.warn(`保存音源控制状态失败：${err.message}`)
    }
  }

  function persistInstance(inst) {
    const state = readState()
    const name = leafName(inst)
    const entry = {
      enabled: inst.enabled !== false,
      disabledSources: validSources(inst.disabledSources),
    }
    // 只记录非默认状态，配置文件保持干净；默认状态就是启用、不加平台限制
    if (entry.enabled === true && entry.disabledSources.length === 0) delete state[name]
    else state[name] = entry
    writeState(state)
  }

  function validSources(list) {
    const out = []
    for (const raw of Array.isArray(list) ? list : []) {
      const id = String(raw || '').trim().toLowerCase()
      if (VALID_SOURCES.has(id) && !out.includes(id)) out.push(id)
    }
    return out
  }

  function describeScripts() {
    const managedRoot = path.resolve(config.sourceDir)
    return runtime.instances.map((i) => {
      let size = 0
      let mtime = null
      try {
        const st = fs.statSync(i.file)
        size = st.size
        mtime = st.mtimeMs
      } catch {}
      const base = leafName(i)
      const managed = isInside(managedRoot, i.file)
      const enabled = i.enabled !== false
      const disabledSources = validSources(i.disabledSources)
      const activeSources = enabled
        ? Object.keys(i.sources).filter((id) => !disabledSources.includes(id))
        : []
      return {
        id: base,
        name: i.label,
        version: i.meta.version,
        file: managed ? base : `${path.basename(path.dirname(i.file))}/${base}`,
        baseFile: base,
        managed,
        enabled,
        disabledSources,
        inited: i.inited,
        error: i.initError,
        sources: Object.keys(i.sources),
        activeSources,
        qualities: Object.fromEntries(
          Object.entries(i.sources).map(([id, src]) => [id, src.qualitys]),
        ),
        size,
        mtime,
      }
    })
  }

  function snapshot() {
    return {
      scripts: describeScripts(),
      enabledSources: service.enabledSources,
      capabilities: runtime.capabilities(),
    }
  }

  /** 启动时把持久化的启停/平台开关套回刚加载的实例 */
  function applyPersistedState() {
    const state = readState()
    let touched = false
    for (const inst of runtime.instances) {
      const s = state[leafName(inst)]
      inst.enabled = !s || s.enabled !== false
      inst.disabledSources = s ? validSources(s.disabledSources) : []
      touched = true
    }
    if (touched) {
      runtime.rebuildCapabilities()
      service.refreshSources()
    }
  }

  async function add(body = {}) {
    const overwrite = body.overwrite === true
    let content = ''
    let rawName = ''
    let sourceKind = 'content'
    if (typeof body.content === 'string' && body.content.trim()) {
      content = body.content
      rawName = typeof body.filename === 'string' ? body.filename : ''
    } else if (typeof body.url === 'string' && body.url.trim()) {
      const fetched = await fetchScriptFromUrl(body.url)
      content = fetched.content
      rawName = (typeof body.filename === 'string' && body.filename.trim()) || fetched.filename
      sourceKind = 'url'
    } else {
      throw httpError(400, 'bad_request', '请提供 JS 内容或脚本链接')
    }
    if (Buffer.byteLength(content, 'utf8') > MAX_SOURCE_BYTES) {
      throw httpError(400, 'too_large', '脚本超过 2MB 限制')
    }
    if (!rawName) rawName = `${sourceKind === 'url' ? 'url' : 'pasted'}-${Date.now()}.js`
    const fileName = sanitizeScriptName(rawName, `${sourceKind === 'url' ? 'url' : 'pasted'}-${Date.now()}.js`)
    try {
      fs.mkdirSync(config.sourceDir, { recursive: true })
    } catch (err) {
      throw httpError(500, 'dir_error', `无法创建音源目录：${err.message}`)
    }
    const target = path.join(config.sourceDir, fileName)
    if (!isInside(config.sourceDir, target)) throw httpError(400, 'bad_request', '文件名不合法')

    let backup = null
    if (fs.existsSync(target) && runtime.instances.some((i) => path.resolve(i.file) === path.resolve(target))) {
      if (!overwrite) {
        throw httpError(409, 'exists', `同名脚本 ${fileName} 已存在，请勾选“同名覆盖”或换一个文件名`)
      }
      backup = fs.readFileSync(target, 'utf8')
      runtime.removeFile(target)
    } else if (fs.existsSync(target) && !overwrite) {
      throw httpError(409, 'exists', `同名脚本 ${fileName} 已存在，请勾选“同名覆盖”或换一个文件名`)
    }

    fs.writeFileSync(target, content, 'utf8')
    const inst = await runtime.loadFile(target)
    runtime.rebuildCapabilities()
    if (!inst.inited || inst.initError || Object.keys(inst.sources).length === 0) {
      const reason = inst.initError || '脚本没有声明任何可用的音乐平台'
      runtime.removeFile(target)
      if (backup !== null) {
        fs.writeFileSync(target, backup, 'utf8')
        const oldInst = await runtime.loadFile(target)
        runtime.rebuildCapabilities()
        if (oldInst.inited && !oldInst.initError) service.refreshSources()
      } else {
        try {
          fs.unlinkSync(target)
        } catch {}
      }
      throw httpError(400, 'init_failed', `音源脚本初始化失败：${reason}`)
    }
    inst.enabled = true
    inst.disabledSources = []
    const st = readState()
    if (st[fileName]) {
      delete st[fileName]
      writeState(st)
    }
    runtime.rebuildCapabilities()
    service.refreshSources()
    logger.info(`添加音源 ${fileName}（${Object.keys(inst.sources).join(', ')}）`)
    const script = describeScripts().find((s) => s.id === fileName) || null
    return { ...snapshot(), script }
  }

  async function remove(id) {
    const inst = findInstance(id)
    const fileName = leafName(inst)
    const target = inst.file
    runtime.removeFile(target)
    try {
      if (fs.existsSync(target)) fs.unlinkSync(target)
    } catch (err) {
      throw httpError(500, 'delete_failed', `删除脚本文件失败：${err.message}`)
    }
    const st = readState()
    if (st[fileName]) {
      delete st[fileName]
      writeState(st)
    }
    service.refreshSources()
    logger.info(`删除音源 ${fileName}`)
    return { ...snapshot(), deleted: fileName }
  }

  function setEnabled(id, enabled) {
    const inst = findInstance(id)
    inst.enabled = enabled !== false
    runtime.rebuildCapabilities()
    service.refreshSources()
    persistInstance(inst)
    logger.info(`${inst.enabled ? '启用' : '停用'}音源 ${leafName(inst)}`)
    return { ...snapshot(), script: describeScripts().find((s) => s.id === leafName(inst)) || null }
  }

  function setPlatforms(id, disabledSources) {
    const inst = findInstance(id)
    const next = validSources(disabledSources)
    // 脚本自身未声明的平台不接受写入，避免把拼写错误存成“永久禁用”
    inst.disabledSources = next.filter((s) => Object.prototype.hasOwnProperty.call(inst.sources, s))
    runtime.rebuildCapabilities()
    service.refreshSources()
    persistInstance(inst)
    logger.info(`设置音源平台开关 ${leafName(inst)}: 禁用 [${inst.disabledSources.join(', ') || '无'}]`)
    return { ...snapshot(), script: describeScripts().find((s) => s.id === leafName(inst)) || null }
  }

  return { statePath, describeScripts, snapshot, applyPersistedState, add, remove, setEnabled, setPlatforms, findInstance }
}
