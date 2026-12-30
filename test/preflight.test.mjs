// 连通性预检离线测试：所有网络请求与文件读取均可注入，不访问外网、不占用固定端口。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import path from 'node:path'
import os from 'node:os'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import {
  PREFLIGHT_TIMEOUT_MS,
  PROXY_PREFLIGHT_TIMEOUT_MS,
  scanDependencies,
  probeDependency,
  createPreflightService,
  parseProxyUrl,
  parseProxyServerSetting,
  resolveEnvironmentProxy,
  shouldBypassProxy,
  detectHostProxy,
} from '../lib/preflight.js'

// 测试用“密码”：任何返回值/错误消息序列化后都不允许出现它。
const SECRET = 's3cr3t-Preflight-Passw0rd'
const CONTINUOUS_TARBALL =
  'https://github.com/KaFuuChino2006/dsh-continuous-mode/releases/latest/download/dsh-continuous-mode.tgz'

async function withTempProfile(contents, run) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'dsh-preflight-'))
  try {
    await writeFile(path.join(dir, 'package.json'), contents, 'utf8')
    await run(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

// ---------------------------------------------------------------------------
// 1. 扫描分类
// ---------------------------------------------------------------------------

test('scanDependencies 跳过 registry/本地依赖，检出远程依赖并保持插入顺序', () => {
  const dependencies = {
    'registry-exact': '1.2.3',
    'registry-caret': '^1.2.3',
    'registry-tilde': '~1.2.3',
    'registry-range': '>=1.0.0 <2.0.0',
    'registry-tag': 'latest',
    'registry-alias': 'npm:other-package@^1.0.0',
    'local-file': 'file:../local-pkg.tgz',
    'local-link': 'link:../local-pkg',
    'local-portal': 'portal:../local-pkg',
    'local-workspace': 'workspace:*',
    'local-git-file': 'git+file:///tmp/repo.git',
    'dsh-continuous-mode': CONTINUOUS_TARBALL,
    'dsh-power-menu': 'github:xichen-62/dsh-power-menu#v0.1.23',
    'git-https': 'git+https://github.com/acme/demo.git#v1.0.0',
    'git-ssh': 'git+ssh://git@github.com/acme/demo.git',
    'git-protocol': 'git://github.com/acme/demo.git',
    'ssh-scheme': 'ssh://git@github.com/acme/demo.git',
    'scp-style': 'git@github.com:acme/demo.git',
    'gitlab-short': 'gitlab:acme/demo#v2',
    'bitbucket-short': 'bitbucket:acme/demo#main',
    'github-repo-url': 'https://github.com/acme/demo',
    'github-repo-git-url': 'https://github.com/acme/demo.git#readme',
    'github-archive': 'https://github.com/acme/demo/archive/refs/tags/v1.0.0.tar.gz',
    'plain-tarball': 'https://example.com/pkgs/demo-1.0.0.tgz',
  }

  const problems = scanDependencies(dependencies)

  assert.deepEqual(
    problems.map((problem) => problem.name),
    [
      'dsh-continuous-mode',
      'dsh-power-menu',
      'git-https',
      'git-ssh',
      'git-protocol',
      'ssh-scheme',
      'scp-style',
      'gitlab-short',
      'bitbucket-short',
      'github-repo-url',
      'github-repo-git-url',
      'github-archive',
      'plain-tarball',
    ],
  )

  const byName = Object.fromEntries(problems.map((problem) => [problem.name, problem]))

  assert.deepEqual(byName['dsh-continuous-mode'], {
    name: 'dsh-continuous-mode',
    spec: CONTINUOUS_TARBALL,
    kind: 'url',
    target: CONTINUOUS_TARBALL,
    host: 'github.com',
  })
  assert.deepEqual(byName['dsh-power-menu'], {
    name: 'dsh-power-menu',
    spec: 'github:xichen-62/dsh-power-menu#v0.1.23',
    kind: 'git',
    target: 'https://github.com/xichen-62/dsh-power-menu',
    host: 'github.com',
  })
  assert.deepEqual(byName['git-https'], {
    name: 'git-https',
    spec: 'git+https://github.com/acme/demo.git#v1.0.0',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['git-ssh'], {
    name: 'git-ssh',
    spec: 'git+ssh://github.com/acme/demo.git',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['git-protocol'], {
    name: 'git-protocol',
    spec: 'git://github.com/acme/demo.git',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['ssh-scheme'], {
    name: 'ssh-scheme',
    spec: 'ssh://github.com/acme/demo.git',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['scp-style'], {
    name: 'scp-style',
    spec: 'github.com:acme/demo.git',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['gitlab-short'], {
    name: 'gitlab-short',
    spec: 'gitlab:acme/demo#v2',
    kind: 'git',
    target: 'https://gitlab.com/acme/demo',
    host: 'gitlab.com',
  })
  assert.deepEqual(byName['bitbucket-short'], {
    name: 'bitbucket-short',
    spec: 'bitbucket:acme/demo#main',
    kind: 'git',
    target: 'https://bitbucket.org/acme/demo',
    host: 'bitbucket.org',
  })
  assert.deepEqual(byName['github-repo-url'], {
    name: 'github-repo-url',
    spec: 'https://github.com/acme/demo',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['github-repo-git-url'], {
    name: 'github-repo-git-url',
    spec: 'https://github.com/acme/demo.git#readme',
    kind: 'git',
    target: 'https://github.com/acme/demo',
    host: 'github.com',
  })
  assert.deepEqual(byName['github-archive'], {
    name: 'github-archive',
    spec: 'https://github.com/acme/demo/archive/refs/tags/v1.0.0.tar.gz',
    kind: 'url',
    target: 'https://github.com/acme/demo/archive/refs/tags/v1.0.0.tar.gz',
    host: 'github.com',
  })
  assert.deepEqual(byName['plain-tarball'], {
    name: 'plain-tarball',
    spec: 'https://example.com/pkgs/demo-1.0.0.tgz',
    kind: 'url',
    target: 'https://example.com/pkgs/demo-1.0.0.tgz',
    host: 'example.com',
  })
})

test('scanDependencies 对非对象输入返回空数组', () => {
  assert.deepEqual(scanDependencies(undefined), [])
  assert.deepEqual(scanDependencies(null), [])
  assert.deepEqual(scanDependencies([]), [])
  assert.deepEqual(scanDependencies('not-an-object'), [])
  assert.deepEqual(scanDependencies({}), [])
})

// ---------------------------------------------------------------------------
// 2. 脱敏
// ---------------------------------------------------------------------------

test('scanDependencies 去掉 URL 与 scp spec 中的用户名/密码', () => {
  const dependencies = {
    'tarball-secret': `https://alice:${SECRET}@downloads.example.com/pkg.tgz?token=public`,
    'git-https-secret': `git+https://alice:${SECRET}@github.com/acme/demo.git#v1.0.0`,
    'github-repo-secret': `https://alice:${SECRET}@github.com/acme/demo.git`,
    'git-ssh-secret': `git+ssh://alice:${SECRET}@github.com:22/acme/demo.git`,
    'scp-secret': `alice:${SECRET}@github.com:acme/demo.git`,
  }

  const problems = scanDependencies(dependencies)
  const byName = Object.fromEntries(problems.map((problem) => [problem.name, problem]))

  assert.deepEqual(byName['tarball-secret'], {
    name: 'tarball-secret',
    spec: 'https://downloads.example.com/pkg.tgz?token=public',
    kind: 'url',
    target: 'https://downloads.example.com/pkg.tgz?token=public',
    host: 'downloads.example.com',
  })
  assert.equal(byName['git-https-secret'].spec, 'git+https://github.com/acme/demo.git#v1.0.0')
  assert.equal(byName['git-https-secret'].target, 'https://github.com/acme/demo')
  assert.equal(byName['github-repo-secret'].spec, 'https://github.com/acme/demo.git')
  assert.equal(byName['github-repo-secret'].target, 'https://github.com/acme/demo')
  assert.equal(byName['github-repo-secret'].kind, 'git')
  assert.equal(byName['git-ssh-secret'].spec, 'git+ssh://github.com:22/acme/demo.git')
  assert.equal(byName['git-ssh-secret'].target, 'https://github.com/acme/demo')
  assert.equal(byName['scp-secret'].spec, 'github.com:acme/demo.git')
  assert.equal(byName['scp-secret'].target, 'https://github.com/acme/demo')

  const serialized = JSON.stringify(problems)
  assert.equal(serialized.includes(SECRET), false)
  assert.equal(serialized.includes('alice'), false)
})

// ---------------------------------------------------------------------------
// 3. 可达
// ---------------------------------------------------------------------------

test('probeDependency：HEAD 返回 2xx/3xx 视为可达', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return new Response(null, { status: 200 })
  }

  const problem = { name: 'demo', kind: 'url', target: 'https://example.com/demo.tgz' }
  const result = await probeDependency(problem, { fetchImpl })

  assert.deepEqual(result, { reachable: true, status: 200, error: null, timeout: false })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://example.com/demo.tgz')
  assert.equal(calls[0].init.method, 'HEAD')
  assert.equal(calls[0].init.redirect, 'follow')
  assert.ok(calls[0].init.signal instanceof AbortSignal)

  const redirectResult = await probeDependency(problem, {
    fetchImpl: async () => new Response(null, { status: 302 }),
  })
  assert.deepEqual(redirectResult, { reachable: true, status: 302, error: null, timeout: false })
})

// ---------------------------------------------------------------------------
// 4. 不可达
// ---------------------------------------------------------------------------

test('probeDependency：HEAD 返回 4xx/5xx 视为不可达且不回退 GET', async () => {
  let calls = 0
  const fetch503 = async () => {
    calls += 1
    return new Response(null, { status: 503 })
  }
  const result503 = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl: fetch503 },
  )
  assert.deepEqual(result503, { reachable: false, status: 503, error: 'HTTP 503', timeout: false })
  assert.equal(calls, 1)

  const result404 = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl: async () => new Response(null, { status: 404 }) },
  )
  assert.deepEqual(result404, { reachable: false, status: 404, error: 'HTTP 404', timeout: false })
})

test('probeDependency：fetch 抛错视为不可达且不抛出', async () => {
  let calls = 0
  const fetchImpl = async () => {
    calls += 1
    throw new Error('getaddrinfo ENOTFOUND example.invalid')
  }

  const result = await probeDependency(
    { target: 'https://example.invalid/demo.tgz' },
    { fetchImpl },
  )

  assert.deepEqual(result, {
    reachable: false,
    status: null,
    error: 'getaddrinfo ENOTFOUND example.invalid',
    timeout: false,
  })
  assert.equal(calls, 1)
})

test('probeDependency：异常消息中的 URL 凭据被剥离且长度受限', async () => {
  const fetchImpl = async () => {
    throw new Error(`request to https://alice:${SECRET}@example.com/demo.tgz failed`)
  }
  const result = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl },
  )

  assert.equal(result.reachable, false)
  assert.equal(result.timeout, false)
  assert.equal(result.status, null)
  assert.equal(result.error.includes(SECRET), false)
  assert.equal(result.error.includes('alice'), false)
  assert.ok(result.error.includes('https://example.com/demo.tgz'))
  assert.ok(result.error.length <= 160)
})

// ---------------------------------------------------------------------------
// 5. HEAD 405/501 回退 GET
// ---------------------------------------------------------------------------

test('probeDependency：HEAD 405 回退到带 Range 的 GET 并释放响应体', async () => {
  const calls = []
  const bodies = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    if (init.method === 'HEAD') return new Response(null, { status: 405 })
    const body = {
      canceled: false,
      cancel() {
        this.canceled = true
        return Promise.resolve()
      },
    }
    bodies.push(body)
    return { status: 206, body }
  }

  const result = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl },
  )

  assert.deepEqual(result, { reachable: true, status: 206, error: null, timeout: false })
  assert.equal(calls.length, 2)
  assert.equal(calls[0].init.method, 'HEAD')
  assert.equal(calls[1].init.method, 'GET')
  assert.equal(calls[1].init.redirect, 'follow')
  assert.deepEqual(calls[1].init.headers, { Range: 'bytes=0-0' })
  assert.ok(calls[1].init.signal instanceof AbortSignal)
  assert.equal(bodies.length, 1)
  assert.equal(bodies[0].canceled, true)
})

test('probeDependency：HEAD 501 回退 GET，GET 非 2xx/3xx 仍不可达', async () => {
  const methods = []
  const fetchImpl = async (url, init) => {
    methods.push(init.method)
    if (init.method === 'HEAD') return new Response(null, { status: 501 })
    return new Response(null, { status: 503 })
  }

  const result = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl },
  )

  assert.deepEqual(methods, ['HEAD', 'GET'])
  assert.deepEqual(result, { reachable: false, status: 503, error: 'HTTP 503', timeout: false })
})

// ---------------------------------------------------------------------------
// 6. 超时
// ---------------------------------------------------------------------------

test('probeDependency：超时返回 reachable:false 且 timeout:true', async () => {
  const fetchImpl = (url, init) =>
    new Promise((resolve, reject) => {
      const onAbort = () => {
        const error = new Error('This operation was aborted')
        error.name = 'AbortError'
        reject(error)
      }
      if (init.signal.aborted) onAbort()
      else init.signal.addEventListener('abort', onAbort, { once: true })
    })

  const startedAt = Date.now()
  const result = await probeDependency(
    { target: 'https://example.com/demo.tgz' },
    { fetchImpl, timeoutMs: 40 },
  )
  const elapsed = Date.now() - startedAt

  assert.deepEqual(result, { reachable: false, status: null, error: 'timeout', timeout: true })
  assert.ok(elapsed >= 25, `应等待超时触发，实际耗时 ${elapsed}ms`)
})

// ---------------------------------------------------------------------------
// 7. createPreflightService
// ---------------------------------------------------------------------------

test('PREFLIGHT_TIMEOUT_MS 是合理的正数常量', () => {
  assert.equal(typeof PREFLIGHT_TIMEOUT_MS, 'number')
  assert.ok(PREFLIGHT_TIMEOUT_MS >= 1000 && PREFLIGHT_TIMEOUT_MS <= 15000)
  assert.equal(typeof PROXY_PREFLIGHT_TIMEOUT_MS, 'number')
  assert.ok(PROXY_PREFLIGHT_TIMEOUT_MS > PREFLIGHT_TIMEOUT_MS)
  assert.ok(PROXY_PREFLIGHT_TIMEOUT_MS <= 30000)
})

test('createPreflightService：读取临时 profile 的 package.json 并合并探测结果', async () => {
  const packageJson = {
    name: 'demo-profile',
    dependencies: {
      'registry-only': '^1.0.0',
      'continuous-mode': CONTINUOUS_TARBALL,
      'power-menu': 'github:xichen-62/dsh-power-menu#v0.1.23',
      'secret-dep': `https://alice:${SECRET}@example.com/secret.tgz`,
    },
  }

  await withTempProfile(JSON.stringify(packageJson), async (profileDir) => {
    const seen = []
    const fetchImpl = async (url, init) => {
      seen.push({ url, method: init.method })
      if (url === CONTINUOUS_TARBALL) return new Response(null, { status: 200 })
      if (url === 'https://github.com/xichen-62/dsh-power-menu') {
        throw new Error('getaddrinfo ENOTFOUND github.com')
      }
      return new Response(null, { status: 503 })
    }

    const service = createPreflightService({ profileDir, fetchImpl, timeoutMs: 1000 })
    const result = await service.check()

    assert.equal(result.ok, true)
    assert.equal(typeof result.checkedAt, 'number')
    assert.equal(result.profileDir, profileDir)
    assert.equal(result.problems.length, 3)
    assert.equal(result.unreachable, 2)

    const byName = Object.fromEntries(result.problems.map((problem) => [problem.name, problem]))
    assert.deepEqual(byName['continuous-mode'], {
      name: 'continuous-mode',
      spec: CONTINUOUS_TARBALL,
      kind: 'url',
      target: CONTINUOUS_TARBALL,
      host: 'github.com',
      reachable: true,
      status: 200,
      error: null,
      timeout: false,
    })
    assert.deepEqual(byName['power-menu'], {
      name: 'power-menu',
      spec: 'github:xichen-62/dsh-power-menu#v0.1.23',
      kind: 'git',
      target: 'https://github.com/xichen-62/dsh-power-menu',
      host: 'github.com',
      reachable: false,
      status: null,
      error: 'getaddrinfo ENOTFOUND github.com',
      timeout: false,
    })
    assert.deepEqual(byName['secret-dep'], {
      name: 'secret-dep',
      spec: 'https://example.com/secret.tgz',
      kind: 'url',
      target: 'https://example.com/secret.tgz',
      host: 'example.com',
      reachable: false,
      status: 503,
      error: 'HTTP 503',
      timeout: false,
    })

    assert.equal(seen.length, 3)
    assert.equal(
      seen.some((call) => call.url.includes(SECRET) || call.url.includes('alice')),
      false,
    )
    assert.equal(JSON.stringify(result).includes(SECRET), false)
    assert.equal(JSON.stringify(result).includes('alice'), false)
  })
})

test('createPreflightService：没有远程依赖时 ok:true、problems 为空、unreachable 为 0', async () => {
  await withTempProfile(
    JSON.stringify({ dependencies: { 'registry-only': '1.2.3', 'local-only': 'file:../local' } }),
    async (profileDir) => {
      let fetchCalls = 0
      const fetchImpl = async () => {
        fetchCalls += 1
        return new Response(null, { status: 200 })
      }
      const service = createPreflightService({ profileDir, fetchImpl })
      const result = await service.check()

      assert.equal(result.ok, true)
      assert.equal(typeof result.checkedAt, 'number')
      assert.equal(result.profileDir, profileDir)
      assert.deepEqual(result.problems, [])
      assert.equal(result.unreachable, 0)
      assert.equal(fetchCalls, 0)
    },
  )
})

test('createPreflightService：支持注入 readFileImpl 并兼容非对象 dependencies', async () => {
  const seenPaths = []
  const readFileImpl = async (filePath) => {
    seenPaths.push(filePath)
    return JSON.stringify({ name: 'demo', dependencies: 'not-an-object' })
  }
  const service = createPreflightService({
    profileDir: '/virtual/profile',
    readFileImpl,
    fetchImpl: async () => new Response(null, { status: 200 }),
  })
  const result = await service.check()

  assert.equal(seenPaths.length, 1)
  assert.equal(seenPaths[0], path.join('/virtual/profile', 'package.json'))
  assert.equal(result.ok, true)
  assert.deepEqual(result.problems, [])
  assert.equal(result.unreachable, 0)
})

test('createPreflightService：profile 缺失/不可读/JSON 非法时 ok:false 且不抛异常', async () => {
  const fetchImpl = async () => new Response(null, { status: 200 })

  const noDir = await createPreflightService({ fetchImpl }).check()
  assert.equal(noDir.ok, false)
  assert.equal(typeof noDir.checkedAt, 'number')
  assert.equal(noDir.error.code, 'profile-unavailable')
  assert.deepEqual(noDir.problems, [])

  const missingDir = path.join(
    os.tmpdir(),
    `dsh-preflight-missing-${process.pid}-${Date.now()}`,
  )
  const missing = await createPreflightService({ profileDir: missingDir, fetchImpl }).check()
  assert.equal(missing.ok, false)
  assert.equal(missing.error.code, 'profile-unavailable')
  assert.deepEqual(missing.problems, [])

  const unreadable = await createPreflightService({
    profileDir: '/virtual/profile',
    fetchImpl,
    readFileImpl: async () => {
      const error = new Error(`EACCES: permission denied ${SECRET}`)
      error.code = 'EACCES'
      throw error
    },
  }).check()
  assert.equal(unreadable.ok, false)
  assert.equal(unreadable.error.code, 'profile-unreadable')
  assert.deepEqual(unreadable.problems, [])
  assert.equal(JSON.stringify(unreadable).includes(SECRET), false)

  await withTempProfile(`{ "dependencies": { "secret": "https://alice:${SECRET}@example.com/x.tgz" `, async (profileDir) => {
    const invalid = await createPreflightService({ profileDir, fetchImpl }).check()
    assert.equal(invalid.ok, false)
    assert.equal(invalid.error.code, 'invalid-package-json')
    assert.deepEqual(invalid.problems, [])
    const serialized = JSON.stringify(invalid)
    assert.equal(serialized.includes(SECRET), false)
    assert.equal(serialized.includes('alice'), false)
  })
})

// ---------------------------------------------------------------------------
// 8. 全结果脱敏
// ---------------------------------------------------------------------------

test('check() 结果序列化后不含测试用密码（含网络异常回显场景）', async () => {
  await withTempProfile(
    JSON.stringify({
      dependencies: {
        'tarball-secret': `https://alice:${SECRET}@example.com/pkg.tgz`,
        'git-secret': `git+https://alice:${SECRET}@github.com/acme/demo.git#v1.0.0`,
        'scp-secret': `alice:${SECRET}@github.com:acme/demo.git`,
      },
    }),
    async (profileDir) => {
      const fetchImpl = async (url) => {
        throw new Error(`connect failed for https://alice:${SECRET}@example.com/pkg.tgz (${url})`)
      }
      const result = await createPreflightService({ profileDir, fetchImpl, timeoutMs: 500 }).check()

      assert.equal(result.ok, true)
      assert.equal(result.problems.length, 3)
      assert.equal(result.unreachable, 3)
      const serialized = JSON.stringify(result)
      assert.equal(serialized.includes(SECRET), false)
      assert.equal(serialized.includes('alice'), false)
      for (const problem of result.problems) {
        assert.equal(problem.reachable, false)
        assert.equal(problem.status, null)
        assert.equal(problem.timeout, false)
        assert.equal(typeof problem.error, 'string')
        assert.equal(problem.error.includes(SECRET), false)
        assert.equal(problem.target.includes(SECRET), false)
        assert.equal(problem.spec.includes(SECRET), false)
      }
    },
  )
})

// ---------------------------------------------------------------------------
// 9. 宿主代理探测与经代理连通性检查
// ---------------------------------------------------------------------------

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => resolve(server.address().port))
  })
}

function closeServer(server) {
  return new Promise((resolve) => {
    server.closeAllConnections?.()
    server.close(() => resolve())
  })
}

function basicAuth(username, password) {
  return `Basic ${Buffer.from(`${username}:${password}`).toString('base64')}`
}

// 测试用本地 HTTP 转发代理：接收绝对 URL 请求并转发给目标服务器。
async function startForwardProxy() {
  const hits = []
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    hits.push({ kind: 'http', method: req.method, url: req.url, headers: { ...req.headers } })
    let target
    try {
      target = new URL(req.url)
    } catch {
      res.writeHead(400)
      res.end()
      return
    }
    const headers = { ...req.headers, host: target.host, connection: 'close' }
    delete headers['proxy-authorization']
    delete headers['proxy-connection']
    const upstream = http.request(
      {
        host: target.hostname,
        port: Number(target.port || 80),
        method: req.method,
        path: `${target.pathname}${target.search}`,
        headers,
      },
      (upstreamRes) => {
        res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
        upstreamRes.pipe(res)
      },
    )
    upstream.on('error', () => {
      if (!res.headersSent) res.writeHead(502)
      res.end()
    })
    upstream.end()
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  const port = await listen(server)
  return {
    port,
    hits,
    display: `http://127.0.0.1:${port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await closeServer(server)
    },
  }
}

async function startTargetServer(handler) {
  const hits = []
  const sockets = new Set()
  const server = http.createServer((req, res) => {
    hits.push({ method: req.method, url: req.url, headers: { ...req.headers } })
    handler(req, res)
  })
  server.on('connection', (socket) => {
    sockets.add(socket)
    socket.on('close', () => sockets.delete(socket))
  })
  const port = await listen(server)
  return {
    port,
    hits,
    display: `http://127.0.0.1:${port}`,
    close: async () => {
      for (const socket of sockets) socket.destroy()
      await closeServer(server)
    },
  }
}

test('parseProxyUrl 解析代理地址、补全协议、脱敏展示并拒绝非 HTTP 代理', () => {
  assert.deepEqual(parseProxyUrl('127.0.0.1:31181'), {
    source: 'custom',
    display: 'http://127.0.0.1:31181',
    hostname: '127.0.0.1',
    port: 31181,
    authHeader: null,
  })
  const withAuth = parseProxyUrl('http://alice:s3cr3t@127.0.0.1:8080', 'environment')
  assert.equal(withAuth.source, 'environment')
  assert.equal(withAuth.display, 'http://127.0.0.1:8080')
  assert.equal(withAuth.port, 8080)
  assert.equal(withAuth.authHeader, basicAuth('alice', 's3cr3t'))
  assert.equal(withAuth.display.includes('alice'), false)
  assert.equal(withAuth.display.includes('s3cr3t'), false)
  for (const invalid of [
    '',
    '   ',
    null,
    undefined,
    42,
    'socks5://127.0.0.1:1080',
    'https://127.0.0.1:8443',
    'http://',
    'not a proxy',
  ]) {
    assert.equal(parseProxyUrl(invalid), null)
  }
})

test('parseProxyServerSetting 支持 Windows 常见格式并忽略仅 SOCKS 配置', () => {
  const single = parseProxyServerSetting('127.0.0.1:31181')
  assert.equal(single.source, 'windows-system')
  assert.equal(single.port, 31181)
  assert.equal(
    parseProxyServerSetting('http=127.0.0.1:8080;https=127.0.0.1:8443;socks=127.0.0.1:1080').port,
    8443,
  )
  assert.equal(parseProxyServerSetting('http=127.0.0.1:8080;socks=127.0.0.1:1080').port, 8080)
  assert.equal(parseProxyServerSetting('socks=127.0.0.1:1080'), null)
  assert.equal(parseProxyServerSetting(''), null)
  assert.equal(parseProxyServerSetting(undefined), null)
})

test('resolveEnvironmentProxy 与 shouldBypassProxy 遵循常见变量优先级和 NO_PROXY 规则', () => {
  assert.equal(
    resolveEnvironmentProxy({
      https_proxy: 'http://127.0.0.1:1',
      http_proxy: 'http://127.0.0.1:2',
    }).port,
    1,
  )
  assert.equal(
    resolveEnvironmentProxy({
      HTTPS_PROXY: 'http://127.0.0.1:1',
      http_proxy: 'http://127.0.0.1:2',
    }).port,
    1,
  )
  assert.equal(resolveEnvironmentProxy({ http_proxy: 'http://127.0.0.1:3' }).port, 3)
  assert.equal(resolveEnvironmentProxy({ HTTP_PROXY: 'http://127.0.0.1:4' }).port, 4)
  assert.equal(
    resolveEnvironmentProxy({
      https_proxy: 'socks5://127.0.0.1:9',
      http_proxy: 'http://127.0.0.1:5',
    }).port,
    5,
  )
  assert.equal(resolveEnvironmentProxy({}), null)
  assert.equal(shouldBypassProxy('https://github.com/acme/demo', 'github.com'), true)
  assert.equal(shouldBypassProxy('https://api.github.com/acme', '.github.com'), true)
  assert.equal(shouldBypassProxy('https://example.com/pkg', 'example.com:443, localhost'), true)
  assert.equal(shouldBypassProxy('https://example.com/pkg', 'https://example.com/path'), true)
  assert.equal(shouldBypassProxy('https://example.com/pkg', '*'), true)
  assert.equal(shouldBypassProxy('https://example.com/pkg', 'github.com'), false)
  assert.equal(shouldBypassProxy('https://notexample.com/pkg', 'example.com'), false)
})

test('detectHostProxy 优先环境变量，其次 Windows 系统代理，非 Windows 不探测', async () => {
  let windowsReads = 0
  const fromEnv = await detectHostProxy({
    env: { HTTPS_PROXY: 'http://127.0.0.1:31181', NO_PROXY: 'localhost' },
    platform: 'win32',
    readWindowsProxyImpl: async () => {
      windowsReads += 1
      return '127.0.0.1:9'
    },
  })
  assert.equal(fromEnv.source, 'environment')
  assert.equal(fromEnv.port, 31181)
  assert.equal(fromEnv.noProxy, 'localhost')
  assert.equal(windowsReads, 0)

  const fromWindows = await detectHostProxy({
    env: {},
    platform: 'win32',
    readWindowsProxyImpl: async () => '127.0.0.1:31181',
  })
  assert.equal(fromWindows.source, 'windows-system')
  assert.equal(fromWindows.display, 'http://127.0.0.1:31181')
  assert.equal(fromWindows.port, 31181)

  assert.equal(
    await detectHostProxy({
      env: {},
      platform: 'win32',
      readWindowsProxyImpl: async () => null,
    }),
    null,
  )
  assert.equal(await detectHostProxy({ env: {}, platform: 'linux' }), null)
})

test('probeDependency 经 HTTP 代理探测 http 目标，代理认证只发给代理不转发给目标站', async () => {
  const target = await startTargetServer((req, res) => {
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Content-Length': '0' })
    res.end()
  })
  const proxy = await startForwardProxy()
  try {
    const targetUrl = `${target.display}/pkg/demo.tgz`
    const proxyUrl = parseProxyUrl(`http://alice:${SECRET}@127.0.0.1:${proxy.port}`)
    const result = await probeDependency({ target: targetUrl }, { proxy: proxyUrl, timeoutMs: 2000 })
    assert.equal(result.reachable, true)
    assert.equal(result.status, 200)
    assert.equal(result.timeout, false)
    assert.equal(result.error, null)
    assert.equal(proxy.hits.length, 1)
    assert.equal(proxy.hits[0].method, 'HEAD')
    assert.equal(proxy.hits[0].url, targetUrl)
    assert.equal(proxy.hits[0].headers['proxy-authorization'], basicAuth('alice', SECRET))
    assert.equal(target.hits.length, 1)
    assert.equal(target.hits[0].method, 'HEAD')
    assert.equal(target.hits[0].url, '/pkg/demo.tgz')
    assert.equal(target.hits[0].headers['proxy-authorization'], undefined)
    assert.equal(target.hits[0].headers.host, `127.0.0.1:${target.port}`)
    assert.equal(String(result.error ?? '').includes(SECRET), false)
  } finally {
    await proxy.close()
    await target.close()
  }
})

test('probeDependency 经代理时跟随重定向，并在 HEAD 405 时回退带 Range 的 GET', async () => {
  const target = await startTargetServer((req, res) => {
    if (req.url === '/start') {
      res.writeHead(302, { Location: '/final' })
      res.end()
      return
    }
    if (req.method === 'HEAD') {
      res.writeHead(405, { Allow: 'GET' })
      res.end()
      return
    }
    res.writeHead(206, { 'Content-Length': '1' })
    res.end('x')
  })
  const proxy = await startForwardProxy()
  try {
    const result = await probeDependency(
      { target: `${target.display}/start` },
      { proxy: parseProxyUrl(proxy.display), timeoutMs: 2000 },
    )
    assert.equal(result.reachable, true)
    assert.equal(result.status, 206)
    assert.equal(result.timeout, false)
    assert.deepEqual(
      target.hits.map((hit) => [hit.method, hit.url, hit.headers.range]),
      [
        ['HEAD', '/start', undefined],
        ['HEAD', '/final', undefined],
        ['GET', '/start', 'bytes=0-0'],
        ['GET', '/final', 'bytes=0-0'],
      ],
    )
    assert.deepEqual(
      proxy.hits.map((hit) => hit.url),
      [
        `${target.display}/start`,
        `${target.display}/final`,
        `${target.display}/start`,
        `${target.display}/final`,
      ],
    )
  } finally {
    await proxy.close()
    await target.close()
  }
})

test('probeDependency 在代理 CONNECT 拒绝、挂起超时或代理不可达时判定为不可达', async () => {
  const refused = http.createServer()
  const refusedSockets = new Set()
  const refusedHits = []
  refused.on('connection', (socket) => {
    refusedSockets.add(socket)
    socket.on('close', () => refusedSockets.delete(socket))
  })
  refused.on('connect', (req, socket) => {
    refusedHits.push(req.url)
    socket.end(
      'HTTP/1.1 407 Proxy Authentication Required\r\nContent-Length: 0\r\nConnection: close\r\n\r\n',
    )
  })
  const refusedPort = await listen(refused)
  try {
    const result = await probeDependency(
      { target: 'https://example.test/pkg.tgz' },
      { proxy: parseProxyUrl(`http://127.0.0.1:${refusedPort}`), timeoutMs: 2000 },
    )
    assert.equal(result.reachable, false)
    assert.equal(result.status, null)
    assert.equal(result.timeout, false)
    assert.match(result.error, /CONNECT/i)
    assert.deepEqual(refusedHits, ['example.test:443'])
  } finally {
    for (const socket of refusedSockets) socket.destroy()
    await closeServer(refused)
  }

  const hanging = http.createServer()
  const hangingSockets = new Set()
  hanging.on('connection', (socket) => {
    hangingSockets.add(socket)
    socket.on('close', () => hangingSockets.delete(socket))
  })
  hanging.on('connect', (req, socket) => {
    // 刻意不回应 CONNECT，保持挂起直到客户端超时。
    socket.on('error', () => {})
  })
  const hangingPort = await listen(hanging)
  try {
    const startedAt = Date.now()
    const result = await probeDependency(
      { target: 'https://example.test/pkg.tgz' },
      { proxy: parseProxyUrl(`http://127.0.0.1:${hangingPort}`), timeoutMs: 120 },
    )
    assert.equal(result.reachable, false)
    assert.equal(result.timeout, true)
    assert.equal(result.status, null)
    assert.ok(Date.now() - startedAt < 2000)
  } finally {
    for (const socket of hangingSockets) socket.destroy()
    await closeServer(hanging)
  }

  // 找一个当前没有监听的端口。
  const closed = http.createServer()
  const closedPort = await listen(closed)
  await closeServer(closed)
  const result = await probeDependency(
    { target: 'https://example.test/pkg.tgz' },
    { proxy: parseProxyUrl(`http://127.0.0.1:${closedPort}`), timeoutMs: 1000 },
  )
  assert.equal(result.reachable, false)
  assert.equal(result.status, null)
  assert.equal(result.timeout, false)
  assert.equal(typeof result.error, 'string')
  assert.ok(result.error.length > 0)
})

test('createPreflightService：自动检测宿主代理、NO_PROXY 绕过、显式 fetchImpl 跳过代理且结果脱敏', async () => {
  const target = await startTargetServer((req, res) => {
    res.writeHead(200, { 'Content-Length': '0' })
    res.end()
  })
  const proxy = await startForwardProxy()
  try {
    const profileDir = await mkdtemp(path.join(os.tmpdir(), 'dsh-preflight-proxy-'))
    try {
      await writeFile(
        path.join(profileDir, 'package.json'),
        JSON.stringify({
          dependencies: {
            'http-dep': `${target.display}/pkg/demo-1.0.0.tgz`,
            'registry-dep': '^1.0.0',
            'local-dep': 'file:../local.tgz',
          },
        }),
        'utf8',
      )

      // 1) 宿主环境变量里的代理（含凭据）被自动检测并使用。
      const envProxy = `http://alice:${SECRET}@127.0.0.1:${proxy.port}`
      const viaProxy = await createPreflightService({
        profileDir,
        env: { HTTPS_PROXY: envProxy },
        platform: 'linux',
        timeoutMs: 2000,
      }).check()
      assert.equal(viaProxy.ok, true)
      assert.equal(viaProxy.problems.length, 1)
      assert.equal(viaProxy.problems[0].name, 'http-dep')
      assert.equal(viaProxy.problems[0].reachable, true)
      assert.equal(viaProxy.problems[0].via, 'proxy')
      assert.equal(viaProxy.unreachable, 0)
      assert.deepEqual(viaProxy.proxy, {
        source: 'environment',
        url: `http://127.0.0.1:${proxy.port}`,
      })
      const serialized = JSON.stringify(viaProxy)
      assert.equal(serialized.includes(SECRET), false)
      assert.equal(serialized.includes('alice'), false)
      assert.equal(serialized.includes('proxy-authorization'), false)
      assert.equal(proxy.hits.length, 1)
      assert.equal(target.hits.length, 1)

      // 2) NO_PROXY 命中的目标绕过代理直连。
      const bypassed = await createPreflightService({
        profileDir,
        env: { HTTPS_PROXY: envProxy, NO_PROXY: '127.0.0.1' },
        platform: 'linux',
        timeoutMs: 2000,
      }).check()
      assert.equal(bypassed.problems[0].reachable, true)
      assert.equal('via' in bypassed.problems[0], false)
      assert.deepEqual(bypassed.proxy, {
        source: 'environment',
        url: `http://127.0.0.1:${proxy.port}`,
      })
      assert.equal(proxy.hits.length, 1)
      assert.equal(target.hits.length, 2)

      // 3) 注入 fetchImpl 的旧调用方式不探测代理、不请求代理。
      const injected = await createPreflightService({
        profileDir,
        env: { HTTPS_PROXY: envProxy },
        platform: 'linux',
        fetchImpl: async () => ({ status: 200 }),
      }).check()
      assert.equal(injected.problems[0].reachable, true)
      assert.equal('via' in injected.problems[0], false)
      assert.equal('proxy' in injected, false)
      assert.equal(proxy.hits.length, 1)
      assert.equal(target.hits.length, 2)

      // 4) 显式指定代理时来源为 custom；自定义检测器返回 Windows 系统代理时如实标注。
      const custom = await createPreflightService({
        profileDir,
        proxy: `http://127.0.0.1:${proxy.port}`,
        timeoutMs: 2000,
      }).check()
      assert.deepEqual(custom.proxy, { source: 'custom', url: `http://127.0.0.1:${proxy.port}` })
      assert.equal(proxy.hits.length, 2)

      const system = await createPreflightService({
        profileDir,
        env: {},
        platform: 'win32',
        detectProxyImpl: async () => parseProxyServerSetting(`127.0.0.1:${proxy.port}`),
        timeoutMs: 2000,
      }).check()
      assert.deepEqual(system.proxy, {
        source: 'windows-system',
        url: `http://127.0.0.1:${proxy.port}`,
      })
      assert.equal(system.problems[0].via, 'proxy')
      assert.equal(proxy.hits.length, 3)

      // 5) proxy: null 显式禁用代理探测，直连目标。
      const direct = await createPreflightService({
        profileDir,
        env: { HTTPS_PROXY: envProxy },
        platform: 'linux',
        proxy: null,
        timeoutMs: 2000,
      }).check()
      assert.equal(direct.problems[0].reachable, true)
      assert.equal('via' in direct.problems[0], false)
      assert.equal('proxy' in direct, false)
      assert.equal(proxy.hits.length, 3)
      assert.equal(target.hits.length, 5)
    } finally {
      await rm(profileDir, { recursive: true, force: true })
    }
  } finally {
    await proxy.close()
    await target.close()
  }
})
