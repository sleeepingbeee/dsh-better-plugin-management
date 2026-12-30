// 宿主端「更新前连通性预检」纯逻辑：扫描 profile 中需要联网解析的远程依赖并探测可达性。
// 不依赖 Cordis，网络请求与文件读取均可注入，便于离线测试；任何输出都不包含依赖 URL 中的凭据。
import path from 'node:path'
import { readFile as defaultReadFile } from 'node:fs/promises'
import http from 'node:http'
import net from 'node:net'
import tls from 'node:tls'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

// 单个依赖的默认探测超时（毫秒）。
export const PREFLIGHT_TIMEOUT_MS = 6000
// 经 HTTP 代理探测时使用更宽松的默认超时：代理首次建立隧道、TLS 握手或代理节点冷启动可能明显慢于直连。
export const PROXY_PREFLIGHT_TIMEOUT_MS = 15000
const MAX_PROXY_REDIRECTS = 10
const WINDOWS_PROXY_REGISTRY_KEY =
  'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings'
const execFileAsync = promisify(execFile)

const MAX_ERROR_LENGTH = 160
// git 协议族（统一转换为可探测的 https 地址）。
const GIT_PROTOCOLS = new Set(['git:', 'ssh:', 'git+ssh:', 'git+https:', 'git+http:'])
// 这些前缀都是本地/registry 依赖，不会触发远程解析，直接跳过。
const SKIPPED_PREFIX_RE = /^(?:file|link|portal|workspace|npm|catalog|patch|yarn|pnpm|bun):/i
const SHORTHAND_HOSTS = {
  github: 'github.com',
  gitlab: 'gitlab.com',
  bitbucket: 'bitbucket.org',
}
const GITHUB_HOSTS = new Set(['github.com', 'www.github.com'])

/**
 * 去除文本中 URL 的 userinfo（user:pass@ 或 user@），用于 spec 与错误消息的兜底脱敏。
 * 例：https://alice:secret@example.com/a.tgz -> https://example.com/a.tgz
 */
function stripUrlCredentials(text) {
  return String(text).replace(/([a-zA-Z][a-zA-Z0-9+.-]*:\/\/)[^/\s?#@]*@/g, '$1')
}

// 对原始 spec 脱敏：URL 清空用户名/密码并重新序列化；scp 风格去掉 @ 前的用户信息。
function sanitizeSpec(rawSpec) {
  const spec = rawSpec.trim()
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(spec)) {
    try {
      const url = new URL(spec)
      url.username = ''
      url.password = ''
      return stripUrlCredentials(url.toString())
    } catch {
      return stripUrlCredentials(spec)
    }
  }
  // scp 风格 user[:pass]@host:path：只保留 host:path。
  const scpMatch = /^([^/\\\s]+)@([^/\\\s:]+):(.+)$/.exec(spec)
  if (scpMatch) return `${scpMatch[2]}:${scpMatch[3]}`
  return stripUrlCredentials(spec)
}

// 去掉路径末尾的 / 与 .git 后缀，得到仓库网页路径。
function stripGitSuffix(pathname) {
  return pathname
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .replace(/\/+$/, '')
}

// 把 git+https / git+ssh / ssh / git 等协议地址转换为可探测的 https 地址（不含凭据、query、hash）。
function toHttpsTarget(rawSpec, keepPort) {
  let url
  try {
    url = new URL(rawSpec)
  } catch {
    return null
  }
  if (!url.hostname) return null
  const pathname = stripGitSuffix(url.pathname)
  if (!pathname || pathname === '/') return null
  // ssh/git 协议自带的端口（如 22）对 https 探测无意义，只有 http(s) 的端口保留。
  const port = keepPort && url.port ? `:${url.port}` : ''
  return `https://${url.hostname}${port}${pathname}`
}

// 识别指向 git 仓库根地址的 https://github.com/owner/repo(.git)（仅两段路径）。
function parseGitHubRepoUrl(url) {
  if (!GITHUB_HOSTS.has(url.hostname.toLowerCase())) return null
  const pathname = stripGitSuffix(url.pathname)
  if (!pathname) return null
  const segments = pathname.split('/').filter((segment) => segment.length > 0)
  if (segments.length !== 2) return null
  const [owner, repo] = segments
  if (!owner || !repo || repo === '.' || repo === '..') return null
  return `https://github.com/${owner}/${repo}`
}

// 判断一个依赖 spec 是否属于需要联网解析的远程依赖；是则返回 { kind, target }，否则返回 null。
function classifySpec(rawSpec) {
  if (typeof rawSpec !== 'string') return null
  const spec = rawSpec.trim()
  if (spec.length === 0) return null

  // 本地与 registry 依赖不联网解析，跳过。
  if (SKIPPED_PREFIX_RE.test(spec)) return null

  // 简写：github:owner/repo#ref、gitlab:...、bitbucket:...
  const shorthandMatch = /^(github|gitlab|bitbucket):(.+)$/i.exec(spec)
  if (shorthandMatch) {
    const host = SHORTHAND_HOSTS[shorthandMatch[1].toLowerCase()]
    const rest = shorthandMatch[2].split('#')[0].split('?')[0]
    const pathname = stripGitSuffix(rest.startsWith('/') ? rest : `/${rest}`)
    if (!pathname) return null
    // 简写里混入 userinfo 或嵌套协议时无法安全解析，跳过。
    if (pathname.includes('@') || pathname.includes('://')) return null
    return { kind: 'git', target: `https://${host}${pathname}` }
  }

  // 带 "://" 的协议地址。
  const schemeMatch = /^([a-zA-Z][a-zA-Z0-9+.-]*):\/\//.exec(spec)
  if (schemeMatch) {
    const protocol = `${schemeMatch[1].toLowerCase()}:`
    if (GIT_PROTOCOLS.has(protocol)) {
      const keepPort = protocol === 'git+https:' || protocol === 'git+http:'
      const target = toHttpsTarget(spec, keepPort)
      return target ? { kind: 'git', target } : null
    }
    if (protocol === 'http:' || protocol === 'https:') {
      let url
      try {
        url = new URL(spec)
      } catch {
        return null
      }
      if (!url.hostname) return null
      // 先清空凭据再输出，后续所有返回值（spec/target/host）都不含 userinfo。
      url.username = ''
      url.password = ''
      const repoTarget = parseGitHubRepoUrl(url)
      if (repoTarget) return { kind: 'git', target: repoTarget }
      return { kind: 'url', target: url.toString() }
    }
    // 其他协议（file:、ftp:、data: 等）不会因网络不可达阻塞安装，跳过。
    return null
  }

  // scp 风格：git@host:owner/repo.git（也可能写成 user:pass@host:path）。
  const scpMatch = /^([^/\\\s]+)@([^/\\\s:]+):(.+)$/.exec(spec)
  if (scpMatch) {
    const host = scpMatch[2].toLowerCase()
    const rest = scpMatch[3].split('#')[0].split('?')[0]
    const pathname = stripGitSuffix(rest.startsWith('/') ? rest : `/${rest}`)
    if (!pathname || !host || host.includes('@')) return null
    return { kind: 'git', target: `https://${host}${pathname}` }
  }

  // registry 版本/范围、tag（latest 等）及其他无法识别的 spec 不联网解析。
  return null
}

function getHost(target) {
  try {
    return new URL(target).host
  } catch {
    return ''
  }
}

/**
 * 扫描 profile package.json 的 dependencies，按插入顺序返回需要联网解析的远程依赖。
 * 每项形状：{ name, spec, kind: 'url' | 'git', target, host }，spec/target 已脱敏。
 */
export function scanDependencies(dependencies) {
  if (!dependencies || typeof dependencies !== 'object' || Array.isArray(dependencies)) return []
  const problems = []
  for (const [name, rawSpec] of Object.entries(dependencies)) {
    if (typeof name !== 'string' || name.length === 0 || typeof rawSpec !== 'string') continue
    const classified = classifySpec(rawSpec)
    if (!classified) continue
    const { kind, target } = classified
    problems.push({
      name,
      spec: sanitizeSpec(rawSpec),
      kind,
      target,
      host: getHost(target),
    })
  }
  return problems
}

function isReachableStatus(status) {
  return typeof status === 'number' && status >= 200 && status <= 399
}

// 只释放响应体，不读取内容（避免下载大文件，也避免响应体进入任何返回值）。
function cancelBody(response) {
  try {
    const body = response && response.body
    if (body && typeof body.cancel === 'function') {
      const result = body.cancel()
      if (result && typeof result.catch === 'function') result.catch(() => {})
    }
  } catch {
    // 释放失败不影响探测结论。
  }
}

// 生成简短且已脱敏的错误消息。
function describeFetchError(error, aborted) {
  if (aborted) return 'timeout'
  let message = ''
  if (error && typeof error === 'object') {
    if (typeof error.message === 'string' && error.message.length > 0) message = error.message
    else if (typeof error.name === 'string') message = error.name
  } else if (typeof error === 'string') {
    message = error
  }
  const cleaned = stripUrlCredentials(message)
    .replace(/[\r\n\t]+/g, ' ')
    .trim()
    .slice(0, MAX_ERROR_LENGTH)
  return cleaned || 'request-failed'
}

// ---------------------------------------------------------------------------
// 宿主代理探测与请求转发（只使用 Node 内置模块，不引入额外依赖）
// ---------------------------------------------------------------------------

function makeAbortError() {
  const error = new Error('This operation was aborted')
  error.name = 'AbortError'
  return error
}

function isRedirectStatus(status) {
  return (
    status === 301 ||
    status === 302 ||
    status === 303 ||
    status === 307 ||
    status === 308
  )
}

/**
 * 解析代理地址（只支持 HTTP 代理，HTTPS 请求通过 CONNECT 隧道转发）。
 * 返回对象中的 authHeader 可能含代理凭据，仅供内部请求使用；对外展示只用 display。
 */
export function parseProxyUrl(rawValue, source = 'custom') {
  if (typeof rawValue !== 'string') return null
  let text = rawValue.trim()
  if (text.length === 0) return null
  if (!/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(text)) text = `http://${text}`
  let url
  try {
    url = new URL(text)
  } catch {
    return null
  }
  if (url.protocol !== 'http:' || !url.hostname) return null
  const effectiveSource =
    source === 'environment' || source === 'windows-system' || source === 'custom'
      ? source
      : 'custom'
  const port = url.port ? Number(url.port) : 80
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return null
  let authHeader = null
  if (url.username !== '' || url.password !== '') {
    try {
      const username = decodeURIComponent(url.username)
      const password = decodeURIComponent(url.password)
      authHeader = `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
    } catch {
      authHeader = null
    }
  }
  return {
    source: effectiveSource,
    display: `http://${url.host}`,
    hostname: url.hostname.replace(/^\[|\]$/g, ''),
    port,
    authHeader,
  }
}

/**
 * 解析 Windows 的 ProxyServer 设置，例如 "127.0.0.1:31181" 或
 * "http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080"。
 * 只挑 HTTP 代理；只有 SOCKS 条目时返回 null（不支持 SOCKS）。
 */
export function parseProxyServerSetting(rawSetting, source = 'windows-system') {
  if (typeof rawSetting !== 'string') return null
  const entries = rawSetting
    .split(';')
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0)
  if (entries.length === 0) return null
  const selected =
    entries.find((entry) => /^https=/i.test(entry)) ||
    entries.find((entry) => /^http=/i.test(entry)) ||
    entries.find((entry) => !entry.includes('='))
  if (!selected) return null
  const value = selected.includes('=') ? selected.slice(selected.indexOf('=') + 1) : selected
  return parseProxyUrl(value, source)
}

/** 从宿主环境变量读取代理：优先 HTTPS/ALL，其次 HTTP（多数 HTTP 代理都支持 CONNECT）。 */
export function resolveEnvironmentProxy(env = process.env) {
  if (!env || typeof env !== 'object') return null
  const keys = ['https_proxy', 'HTTPS_PROXY', 'all_proxy', 'ALL_PROXY', 'http_proxy', 'HTTP_PROXY']
  for (const key of keys) {
    const value = env[key]
    if (typeof value !== 'string' || value.trim().length === 0) continue
    const parsed = parseProxyUrl(value, 'environment')
    if (parsed) return parsed
  }
  return null
}

function parseNoProxyEntry(rawEntry) {
  let entry = rawEntry.trim().toLowerCase()
  if (entry.length === 0) return ''
  if (entry === '*') return '*'
  entry = entry.replace(/^[a-z][a-z0-9+.-]*:\/\//, '')
  const slash = entry.indexOf('/')
  if (slash !== -1) entry = entry.slice(0, slash)
  if (entry.startsWith('[')) {
    const end = entry.indexOf(']')
    if (end !== -1) entry = entry.slice(0, end + 1)
  } else if (entry.includes(':') && entry.indexOf(':') === entry.lastIndexOf(':')) {
    entry = entry.slice(0, entry.indexOf(':'))
  }
  return entry
}

/** 按常见的 NO_PROXY 规则判断目标是否应绕过代理。 */
export function shouldBypassProxy(target, noProxyValue) {
  if (typeof target !== 'string') return false
  if (typeof noProxyValue !== 'string' || noProxyValue.trim().length === 0) return false
  let hostname
  try {
    hostname = new URL(target).hostname.toLowerCase()
  } catch {
    return false
  }
  for (const rawEntry of noProxyValue.split(/[,\s]+/)) {
    const entry = parseNoProxyEntry(rawEntry)
    if (entry.length === 0) continue
    if (entry === '*') return true
    if (entry === hostname) return true
    const bare = entry.startsWith('.') ? entry.slice(1) : entry
    if (bare.length > 0 && hostname.endsWith(`.${bare}`)) return true
  }
  return false
}

async function readWindowsSystemProxy() {
  let stdout
  try {
    const result = await execFileAsync('reg.exe', ['query', WINDOWS_PROXY_REGISTRY_KEY], {
      timeout: 2500,
      windowsHide: true,
      encoding: 'utf8',
      maxBuffer: 1024 * 1024,
    })
    stdout = result.stdout
  } catch {
    return null
  }
  let enabled = false
  let hasEnabled = false
  let server = ''
  for (const line of String(stdout).split(/\r?\n/)) {
    const enableMatch = /^\s*ProxyEnable\s+REG_DWORD\s+(0x[0-9a-f]+|\d+)\s*$/i.exec(line)
    if (enableMatch) {
      hasEnabled = true
      enabled =
        parseInt(enableMatch[1], enableMatch[1].toLowerCase().startsWith('0x') ? 16 : 10) !== 0
    }
    const serverMatch = /^\s*ProxyServer\s+REG_(?:EXPAND_)?SZ\s+(.+?)\s*$/i.exec(line)
    if (serverMatch) server = serverMatch[1]
  }
  if (!hasEnabled || !enabled || server.length === 0) return null
  return server
}

/**
 * 探测宿主代理：优先宿主环境变量（与实际更新子进程继承的代理一致），
 * 其次 Windows 系统固定代理（ProxyEnable + ProxyServer；不解析 PAC 自动配置）。
 */
export async function detectHostProxy({
  env = process.env,
  platform = process.platform,
  readWindowsProxyImpl,
} = {}) {
  const fromEnvironment = resolveEnvironmentProxy(env)
  if (fromEnvironment) {
    const noProxy =
      typeof env?.no_proxy === 'string'
        ? env.no_proxy
        : typeof env?.NO_PROXY === 'string'
          ? env.NO_PROXY
          : ''
    return { ...fromEnvironment, noProxy }
  }
  if (platform !== 'win32') return null
  let rawSetting = null
  try {
    rawSetting =
      typeof readWindowsProxyImpl === 'function'
        ? await readWindowsProxyImpl()
        : await readWindowsSystemProxy()
  } catch {
    return null
  }
  return parseProxyServerSetting(rawSetting, 'windows-system')
}

function collectRequestHeaders(initHeaders, targetUrl, proxy, includeProxyAuth) {
  const headers = {}
  if (initHeaders && typeof initHeaders === 'object') {
    for (const [key, value] of Object.entries(initHeaders)) {
      if (typeof value === 'string' || typeof value === 'number') headers[key] = String(value)
    }
  }
  headers.Host = targetUrl.host
  headers.Connection = 'close'
  if (includeProxyAuth && proxy.authHeader) headers['Proxy-Authorization'] = proxy.authHeader
  return headers
}

function requestHttpViaProxy(proxy, targetUrl, method, headers, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError())
      return
    }
    const outgoing = collectRequestHeaders(headers, targetUrl, proxy, true)
    let settled = false
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (error) reject(error)
      else resolve(value)
    }
    let req
    try {
      req = http.request(
        {
          host: proxy.hostname,
          port: proxy.port,
          method,
          path: targetUrl.toString(),
          headers: outgoing,
          agent: false,
          ...(signal ? { signal } : {}),
        },
        (res) => {
          const status = typeof res.statusCode === 'number' ? res.statusCode : null
          const responseHeaders =
            res.headers && typeof res.headers === 'object' ? res.headers : {}
          res.resume()
          res.on('error', () => {})
          finish(null, { status, headers: responseHeaders })
        },
      )
    } catch (error) {
      finish(error)
      return
    }
    req.on('error', (error) => {
      finish(signal && signal.aborted ? makeAbortError() : error)
    })
    req.end()
  })
}

function requestHttpsViaProxy(proxy, targetUrl, method, headers, signal) {
  return new Promise((resolve, reject) => {
    if (signal && signal.aborted) {
      reject(makeAbortError())
      return
    }
    const targetHost = targetUrl.hostname.replace(/^\[|\]$/g, '')
    const targetPort = targetUrl.port ? Number(targetUrl.port) : 443
    const connectHeaders = { Host: `${targetHost}:${targetPort}` }
    if (proxy.authHeader) connectHeaders['Proxy-Authorization'] = proxy.authHeader
    let settled = false
    let connectReq = null
    let tunnelSocket = null
    let tlsSocket = null
    let innerReq = null

    const cleanup = () => {
      if (signal) signal.removeEventListener('abort', onAbort)
    }
    const finish = (error, value) => {
      if (settled) return
      settled = true
      cleanup()
      if (error) reject(error)
      else resolve(value)
    }
    const onAbort = () => {
      const error = makeAbortError()
      try {
        innerReq?.destroy(error)
      } catch {}
      try {
        tlsSocket?.destroy()
      } catch {}
      try {
        tunnelSocket?.destroy()
      } catch {}
      try {
        connectReq?.destroy(error)
      } catch {}
      finish(error)
    }
    if (signal) signal.addEventListener('abort', onAbort, { once: true })
    try {
      connectReq = http.request({
        host: proxy.hostname,
        port: proxy.port,
        method: 'CONNECT',
        path: `${targetHost}:${targetPort}`,
        headers: connectHeaders,
        agent: false,
        ...(signal ? { signal } : {}),
      })
    } catch (error) {
      finish(error)
      return
    }
    connectReq.on('error', (error) => {
      finish(signal && signal.aborted ? makeAbortError() : error)
    })
    connectReq.on('connect', (res, socket, head) => {
      tunnelSocket = socket
      const connectStatus = res.statusCode
      if (connectStatus !== 200) {
        try {
          socket.destroy()
        } catch {}
        finish(new Error(`proxy CONNECT failed: HTTP ${connectStatus}`))
        return
      }
      socket.on('error', (error) => {
        finish(signal && signal.aborted ? makeAbortError() : error)
      })
      socket.on('close', () => {
        finish(new Error('proxy tunnel closed'))
      })
      if (head && head.length > 0) socket.unshift(head)
      try {
        // 本地代理（如 dev-sidecar）通常对 HTTPS 做中间人解密；探测请求只包含 HEAD 或首字节 GET、
        // 不携带任何凭据，因此这里不校验证书；实际更新下载的 TLS 校验不受影响。
        tlsSocket = tls.connect({
          socket,
          servername: net.isIP(targetHost) ? undefined : targetHost,
          rejectUnauthorized: false,
        })
      } catch (error) {
        finish(error)
        return
      }
      tlsSocket.on('error', (error) => {
        finish(signal && signal.aborted ? makeAbortError() : error)
      })
      const outgoing = collectRequestHeaders(headers, targetUrl, proxy, false)
      try {
        innerReq = http.request(
          {
            host: targetHost,
            port: targetPort,
            method,
            path: `${targetUrl.pathname}${targetUrl.search}`,
            headers: outgoing,
            // 不能同时传 agent: false，否则 Node 会忽略 createConnection 并绕过隧道直连目标。
            createConnection: () => tlsSocket,
            ...(signal ? { signal } : {}),
          },
          (innerRes) => {
            const status = typeof innerRes.statusCode === 'number' ? innerRes.statusCode : null
            const responseHeaders =
              innerRes.headers && typeof innerRes.headers === 'object' ? innerRes.headers : {}
            innerRes.resume()
            innerRes.on('error', () => {})
            finish(null, { status, headers: responseHeaders })
          },
        )
      } catch (error) {
        finish(error)
        return
      }
      innerReq.on('error', (error) => {
        finish(signal && signal.aborted ? makeAbortError() : error)
      })
      innerReq.end()
    })
    connectReq.end()
  })
}

// 使用最小 fetch 语义（method/headers/redirect/signal）经 HTTP 代理请求目标 URL，并跟随重定向。
async function fetchThroughProxy(target, init = {}, proxy) {
  const method = typeof init.method === 'string' ? init.method.toUpperCase() : 'GET'
  const signal = init.signal
  let targetUrl
  try {
    targetUrl = new URL(target)
  } catch {
    throw new Error('invalid-target')
  }
  for (let hop = 0; hop <= MAX_PROXY_REDIRECTS; hop += 1) {
    if (targetUrl.protocol !== 'http:' && targetUrl.protocol !== 'https:') {
      throw new Error(`unsupported protocol: ${targetUrl.protocol}`)
    }
    if (signal && signal.aborted) throw makeAbortError()
    const headers = collectRequestHeaders(init.headers, targetUrl, proxy, false)
    const response =
      targetUrl.protocol === 'https:'
        ? await requestHttpsViaProxy(proxy, targetUrl, method, headers, signal)
        : await requestHttpViaProxy(proxy, targetUrl, method, headers, signal)
    const location =
      response.headers && typeof response.headers.location === 'string'
        ? response.headers.location
        : null
    if (isRedirectStatus(response.status) && location !== null) {
      if (hop >= MAX_PROXY_REDIRECTS) throw new Error('too many redirects')
      let nextUrl
      try {
        nextUrl = new URL(location, targetUrl)
      } catch {
        throw new Error('invalid redirect location')
      }
      targetUrl = nextUrl
      continue
    }
    return { status: response.status }
  }
  throw new Error('too many redirects')
}

/**
 * 探测单个问题依赖是否可达。
 * HEAD 返回 2xx/3xx 视为可达；HEAD 返回 405/501 时回退到带 Range 的 GET；其余状态或网络错误视为不可达。
 * 传入了 fetchImpl 时直接使用它；否则传入 proxy 时经代理探测，未传入时使用宿主全局 fetch 直连。
 * 返回 { reachable, status, error, timeout }，不抛出、不打印日志。
 */
export async function probeDependency(problem, options = {}) {
  const { fetchImpl, proxy, timeoutMs = PREFLIGHT_TIMEOUT_MS } =
    options && typeof options === 'object' ? options : {}
  const requestFetch =
    typeof fetchImpl === 'function'
      ? fetchImpl
      : proxy && typeof proxy === 'object' && typeof proxy.hostname === 'string'
        ? (target, init) => fetchThroughProxy(target, init, proxy)
        : globalThis.fetch
  const target = problem && typeof problem === 'object' ? problem.target : undefined
  if (typeof target !== 'string' || target.length === 0) {
    return { reachable: false, status: null, error: 'invalid-target', timeout: false }
  }
  if (typeof requestFetch !== 'function') {
    return { reachable: false, status: null, error: 'fetch-unavailable', timeout: false }
  }

  const effectiveTimeout =
    typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
      ? timeoutMs
      : PREFLIGHT_TIMEOUT_MS
  const controller = new AbortController()
  const signal = controller.signal
  // 计时器覆盖 HEAD 与可能的 GET 回退，在 finally 中清理。
  const timer = setTimeout(() => controller.abort(), effectiveTimeout)

  const unreachableHttp = (status) => ({
    reachable: false,
    status: typeof status === 'number' ? status : null,
    error: typeof status === 'number' ? `HTTP ${status}` : 'invalid-response',
    timeout: false,
  })

  try {
    let headResponse
    try {
      headResponse = await requestFetch(target, { method: 'HEAD', redirect: 'follow', signal })
    } catch (error) {
      return {
        reachable: false,
        status: null,
        error: describeFetchError(error, signal.aborted),
        timeout: signal.aborted,
      }
    }
    const headStatus =
      headResponse && typeof headResponse.status === 'number' ? headResponse.status : null
    if (isReachableStatus(headStatus)) {
      cancelBody(headResponse)
      return { reachable: true, status: headStatus, error: null, timeout: false }
    }
    if (headStatus !== 405 && headStatus !== 501) {
      cancelBody(headResponse)
      return unreachableHttp(headStatus)
    }

    // HEAD 被拒绝（405/501）：回退 GET，只请求首字节并立即释放响应体。
    cancelBody(headResponse)
    let getResponse
    try {
      getResponse = await requestFetch(target, {
        method: 'GET',
        redirect: 'follow',
        headers: { Range: 'bytes=0-0' },
        signal,
      })
    } catch (error) {
      return {
        reachable: false,
        status: null,
        error: describeFetchError(error, signal.aborted),
        timeout: signal.aborted,
      }
    }
    const getStatus =
      getResponse && typeof getResponse.status === 'number' ? getResponse.status : null
    cancelBody(getResponse)
    if (isReachableStatus(getStatus)) {
      return { reachable: true, status: getStatus, error: null, timeout: false }
    }
    return unreachableHttp(getStatus)
  } finally {
    clearTimeout(timer)
  }
}

/**
 * 创建预检服务：读取 profile 的 package.json，并行探测其中所有远程依赖。
 * check() 永不抛出；失败时返回 { ok: false, checkedAt, problems: [], error: { code, message } }。
 */
export function createPreflightService({
  profileDir,
  fetchImpl,
  timeoutMs,
  readFileImpl,
  proxy,
  detectProxyImpl,
  env = process.env,
  platform = process.platform,
} = {}) {
  const readText =
    typeof readFileImpl === 'function'
      ? readFileImpl
      : (filePath) => defaultReadFile(filePath, 'utf8')

  const failure = (checkedAt, code, message) => ({
    ok: false,
    checkedAt,
    problems: [],
    error: { code, message },
  })

  async function check() {
    const checkedAt = Date.now()
    if (typeof profileDir !== 'string' || profileDir.trim().length === 0) {
      return failure(checkedAt, 'profile-unavailable', 'profile 目录不可用')
    }

    let raw
    try {
      raw = await readText(path.join(profileDir, 'package.json'))
    } catch (error) {
      // 文件缺失归为 profile 不可用；权限等其他读取错误归为不可读，不回显底层错误内容。
      const missing = Boolean(error && (error.code === 'ENOENT' || error.code === 'ENOTDIR'))
      return failure(
        checkedAt,
        missing ? 'profile-unavailable' : 'profile-unreadable',
        missing ? 'profile 目录或 package.json 不存在' : '无法读取 profile 的 package.json',
      )
    }

    let parsed
    try {
      const text =
        typeof raw === 'string'
          ? raw
          : Buffer.isBuffer(raw)
            ? raw.toString('utf8')
            : raw === undefined || raw === null
              ? ''
              : String(raw)
      // 兼容带 UTF-8 BOM 的 package.json。
      parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
    } catch {
      return failure(checkedAt, 'invalid-package-json', 'profile 的 package.json 不是有效 JSON')
    }

    const root = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null
    const dependencies =
      root &&
      root.dependencies &&
      typeof root.dependencies === 'object' &&
      !Array.isArray(root.dependencies)
        ? root.dependencies
        : {}

    const problems = scanDependencies(dependencies)
    const customFetch = typeof fetchImpl === 'function' ? fetchImpl : null
    let activeProxy = null
    if (customFetch === null && proxy !== null) {
      try {
        if (proxy !== undefined) {
          if (typeof proxy === 'string') {
            activeProxy = parseProxyUrl(proxy, 'custom')
          } else if (proxy && typeof proxy === 'object') {
            if (typeof proxy.hostname === 'string' && Number.isInteger(proxy.port)) {
              activeProxy = {
                source:
                  proxy.source === 'environment' || proxy.source === 'windows-system'
                    ? proxy.source
                    : 'custom',
                display:
                  typeof proxy.display === 'string'
                    ? proxy.display
                    : `http://${proxy.hostname}:${proxy.port}`,
                hostname: proxy.hostname,
                port: proxy.port,
                authHeader: typeof proxy.authHeader === 'string' ? proxy.authHeader : null,
                noProxy: typeof proxy.noProxy === 'string' ? proxy.noProxy : '',
              }
            } else if (typeof proxy.url === 'string') {
              activeProxy = parseProxyUrl(proxy.url, proxy.source)
            }
          }
        } else {
          const detector = typeof detectProxyImpl === 'function' ? detectProxyImpl : detectHostProxy
          activeProxy = await detector({ env, platform })
        }
      } catch {
        activeProxy = null
      }
    }
    const noProxy = activeProxy
      ? typeof activeProxy.noProxy === 'string'
        ? activeProxy.noProxy
        : typeof env?.no_proxy === 'string'
          ? env.no_proxy
          : typeof env?.NO_PROXY === 'string'
            ? env.NO_PROXY
            : ''
      : ''
    const effectiveTimeoutMs =
      typeof timeoutMs === 'number' && Number.isFinite(timeoutMs) && timeoutMs >= 0
        ? timeoutMs
        : activeProxy !== null
          ? PROXY_PREFLIGHT_TIMEOUT_MS
          : PREFLIGHT_TIMEOUT_MS
    const probed = await Promise.all(
      problems.map(async (problem) => {
        const problemProxy =
          activeProxy !== null && !shouldBypassProxy(problem.target, noProxy)
            ? activeProxy
            : null
        let result
        try {
          result = await probeDependency(problem, {
            ...(customFetch !== null ? { fetchImpl: customFetch } : { proxy: problemProxy }),
            timeoutMs: effectiveTimeoutMs,
          })
        } catch {
          // 兜底：探测过程任何未预期错误都按不可达处理，且不带出内部信息。
          result = { reachable: false, status: null, error: 'probe-failed', timeout: false }
        }
        const item = {
          ...problem,
          reachable: result.reachable === true,
          status: typeof result.status === 'number' ? result.status : null,
          error: typeof result.error === 'string' ? result.error : null,
          timeout: result.timeout === true,
        }
        if (problemProxy) item.via = 'proxy'
        return item
      }),
    )
    const unreachable = probed.filter((item) => item.reachable === false).length
    const report = { ok: true, checkedAt, profileDir, problems: probed, unreachable }
    if (activeProxy) report.proxy = { source: activeProxy.source, url: activeProxy.display }
    return report
  }

  return { check }
}
