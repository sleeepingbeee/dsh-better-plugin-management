// Client-side logic tests. The browser module has no build step, so it is loaded
// from the same file the browser loads, with a tiny module-loader/React shim.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const PLUGIN_ID = 'dsh-batch-plugin-update'

function memoryStorage() {
  const data = new Map()
  return {
    data,
    getItem(key) {
      return data.has(key) ? data.get(key) : null
    },
    setItem(key, value) {
      data.set(key, String(value))
    },
    removeItem(key) {
      data.delete(key)
    },
  }
}

function loadClient({ storage = memoryStorage(), fetchImpl = async () => { throw new Error('unexpected fetch') } } = {}) {
  let definition = null
  const react = {
    createElement() { return null },
    useCallback(fn) { return fn },
    useEffect() {},
    useRef() { return { current: null } },
    useState(value) { return [value, () => {}] },
    useSyncExternalStore() { return {} },
  }
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    fetch: (...args) => fetchImpl(...args),
  }
  const context = vm.createContext(sandbox)
  vm.runInContext(SOURCE, context, { filename: 'lib/client.js' })
  assert.ok(definition, 'client registers itself with window.__ModuleLoader__')
  assert.equal(definition.id, PLUGIN_ID)
  const exported = definition.factory(id => {
    if (id === 'react') return react
    throw new Error(`unexpected require: ${id}`)
  })
  const internals = exported.__internals
  internals.runtime.storage = storage
  internals.runtime.lang = 'zh'
  return {
    exported,
    internals,
    storage,
    setFetch(next) {
      sandbox.fetch = (...args) => next(...args)
    },
  }
}

function listed(installed, versions, registry = 'https://registry.npmjs.org') {
  return { status: 'listed', installed, registry, attempts: [], versions, omitted: 0 }
}

function bundle(name, version, extra = {}) {
  return { name, version, installed: true, official: false, update: 'registry', ...extra }
}

function candidate(name, version) {
  return { name, version }
}

function sampleRemote() {
  const bundles = [
    bundle('zeta', '1.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('dsh-batch-plugin-update', '0.1.0'),
    bundle('@scope/official', '1.0.0', { official: true }),
    bundle('git-plugin', '1.0.0', { update: 'git' }),
    bundle('not-installed', '1.0.0', { installed: false }),
  ]
  const versions = {
    alpha: listed('2.0.0', [{ version: '2.0.1', prerelease: true }, { version: '2.1.0' }]),
    zeta: listed('1.0.0', [{ version: '1.1.0', deprecated: 'broken build' }, { version: '1.0.2' }]),
    [PLUGIN_ID]: listed('0.1.0', [{ version: '0.2.0' }]),
  }
  const calls = { listBundles: 0, listVersions: [], updates: [] }
  return {
    bundles,
    versions,
    calls,
    remote: {
      async listBundles() {
        calls.listBundles += 1
        return { ok: true, value: bundles }
      },
      async listVersions(name) {
        calls.listVersions.push(name)
        const value = versions[name]
        return value === undefined ? { ok: true, value: { status: 'refused', problem: 'not-found', reason: 'missing' } } : { ok: true, value }
      },
      async updateBundle(name, version, options) {
        calls.updates.push({ name, version, options })
        return { ok: true, value: { step: 'install', result: { application: 'applied', version } } }
      },
    },
  }
}

test('client exports a browser module with the native injection contract', () => {
  const { exported } = loadClient()
  assert.equal(exported.name, PLUGIN_ID)
  assert.deepEqual([...exported.inject], ['slots', 'locale', 'remote', 'remote:pluginManager'])
  assert.equal(typeof exported.apply, 'function')
})

test('inventory keeps only installed third-party npm plugins, sorted and deduplicated', () => {
  const { internals: c } = loadClient()
  const bundles = [
    bundle('zeta', '1.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('@scope/official', '1.0.0', { official: true }),
    bundle('git-plugin', '1.0.0', { update: 'git' }),
    bundle('not-installed', '1.0.0', { installed: false }),
    bundle('missing-version', ''),
    null,
  ]
  assert.deepEqual(JSON.parse(JSON.stringify(c.extractCandidates(bundles))), [
    candidate('alpha', '2.0.0'),
    candidate('zeta', '1.0.0'),
  ])
  assert.equal(c.extractCandidates(null), null)
})

test('version normalization handles listed/refused answers and risk flags', () => {
  const { internals: c } = loadClient()
  const normalized = c.normalizeVersionList(listed('2.0.0', [
    { version: '2.1.0', prerelease: true, publishedAt: '2026-01-01T00:00:00Z', tags: ['next', 5] },
    { version: '2.1.0', prerelease: false },
    { version: '2.0.1', incompatible: { reason: 'engine' }, bundle: true },
    { version: '2.0.2', bundle: false },
    { version: '2.0.3', deprecated: 'use 2.1' },
     42,
  ]))
  assert.equal(normalized.status, 'listed')
  assert.deepEqual(JSON.parse(JSON.stringify(normalized.versions.map(item => item.version))), ['2.1.0', '2.0.1', '2.0.2', '2.0.3'])
  assert.deepEqual(JSON.parse(JSON.stringify(c.risksOfVersion(normalized.versions[0]))), ['prerelease'])
  assert.deepEqual(JSON.parse(JSON.stringify(c.risksOfVersion(normalized.versions[1]))), ['incompatible'])
  assert.deepEqual(JSON.parse(JSON.stringify(c.risksOfVersion(normalized.versions[2]))), ['notBundle'])
  assert.deepEqual(JSON.parse(JSON.stringify(c.risksOfVersion(normalized.versions[3]))), ['deprecated'])
  assert.equal(normalized.versions[0].tags.length, 1)
  assert.equal(c.normalizeVersionList({ status: 'refused', problem: 'network', reason: 'down' }), null)
})

test('default target skips risky versions, marks a risky-only update unchecked, and disables non-bundles', () => {
  const { internals: c } = loadClient()
  const mixed = c.normalizeVersionList(listed('2.0.0', [
    { version: '3.0.0', bundle: false },
    { version: '2.9.0', prerelease: true },
    { version: '2.8.0', deprecated: '' },
    { version: '2.7.0', incompatible: { blocked: true } },
    { version: '2.6.0' },
  ]))
  assert.deepEqual({ ...c.defaultChoice(mixed) }, { target: '2.6.0', selected: true })

  const riskyOnly = c.normalizeVersionList(listed('2.0.0', [
    { version: '3.0.0', bundle: false },
    { version: '2.9.0', prerelease: true },
    { version: '2.8.0', bundle: false },
  ]))
  assert.deepEqual({ ...c.defaultChoice(riskyOnly) }, { target: '2.9.0', selected: false })

  const nonBundles = c.normalizeVersionList(listed('2.0.0', [{ version: '3.0.0', bundle: false }]))
  assert.deepEqual({ ...c.defaultChoice(nonBundles) }, { target: '3.0.0', selected: false })
  const row = c.applyListToRow({ name: 'alpha', installed: '2.0.0', registry: null, selected: true }, nonBundles)
  assert.equal(c.isUpgradableRow(row), true)
  assert.equal(c.isSelectableRow(row), false)
  assert.equal(c.isSelectedRow(row), false)

  const usable = c.applyListToRow({ name: 'alpha', installed: '2.0.0', registry: null, selected: false }, riskyOnly)
  assert.equal(c.isSelectableRow(usable), true)
  assert.equal(c.isSelectedRow(usable), false)
})

test('persistent cache only reuses a fresh, complete and unchanged inventory', () => {
  const { internals: c, storage } = loadClient()
  const candidates = [candidate('alpha', '1.0.0'), candidate('zeta', '2.0.0')]
  const now = 1_800_000_000_000
  const cache = {
    schema: c.CACHE_SCHEMA,
    checkedAt: now,
    fingerprint: c.fingerprintOf(candidates),
    entries: [
      { name: 'alpha', installedVersion: '1.0.0', list: listed('1.0.0', [{ version: '1.1.0' }]) },
      { name: 'zeta', installedVersion: '2.0.0', list: listed('2.0.0', []) },
    ],
  }
  assert.equal(c.writeCache(cache), true)
  const read = c.readCache()
  assert.equal(read.entries.length, 2)
  assert.equal(c.cacheMatches(read, candidates, now), true)
  assert.equal(c.cacheMatches(read, candidates, now + c.CHECK_TTL_MS - 1), true)
  assert.equal(c.cacheMatches(read, candidates, now + c.CHECK_TTL_MS), false)
  assert.equal(c.cacheMatches(read, candidates, now - 1), false)
  assert.equal(c.cacheMatches(read, [candidate('alpha', '1.0.1'), candidate('zeta', '2.0.0')], now), false)
  assert.equal(c.cacheMatches(read, [candidate('alpha', '1.0.0')], now), false)

  storage.setItem(c.CACHE_KEY, '{not json')
  assert.equal(c.readCache(), null)
  storage.setItem(c.CACHE_KEY, JSON.stringify({ ...cache, schema: 99 }))
  assert.equal(c.readCache(), null)
  storage.setItem(c.CACHE_KEY, JSON.stringify({ ...cache, checkedAt: 'yesterday' }))
  assert.equal(c.readCache(), null)
})

test('checks run once, reuse a ten-minute cache, recheck on expiry, and honor force', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  c.runtime.remote = fake.remote

  await c.runCheck({ force: false })
  assert.equal(c.getSnapshot().phase, 'ready')
  assert.equal(c.getSnapshot().fromCache, false)
  assert.equal(c.getSnapshot().cachePersisted, true)
  assert.deepEqual(JSON.parse(JSON.stringify(c.getSnapshot().rows.map(row => row.name))), ['alpha', PLUGIN_ID, 'zeta'])
  assert.deepEqual(JSON.parse(JSON.stringify(c.getSnapshot().rows.map(row => row.target))), ['2.1.0', '0.2.0', '1.0.2'])
  assert.equal(c.getSnapshot().rows.every(c.isSelectedRow), true)
  assert.equal(c.getSnapshot().rows.find(row => row.name === PLUGIN_ID).self, true)
  assert.deepEqual(fake.calls.listVersions, ['alpha', PLUGIN_ID, 'zeta'])

  await c.runCheck({ force: false })
  assert.equal(c.getSnapshot().fromCache, true)
  assert.equal(fake.calls.listVersions.length, 3, 'a fresh cache must not query listVersions again')
  assert.equal(fake.calls.listBundles, 2, 'inventory is still read to validate the cache')

  const cached = JSON.parse(storage.getItem(c.CACHE_KEY))
  cached.checkedAt -= c.CHECK_TTL_MS
  storage.setItem(c.CACHE_KEY, JSON.stringify(cached))
  await c.runCheck({ force: false })
  assert.equal(c.getSnapshot().fromCache, false)
  assert.equal(fake.calls.listVersions.length, 6, 'an expired cache triggers a full check')

  await c.runCheck({ force: true })
  assert.equal(c.getSnapshot().fromCache, false)
  assert.equal(fake.calls.listVersions.length, 9)
})

test('a partially failed check is shown but never cached; retrying only failed plugins can complete it', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const original = fake.remote.listVersions
  let failZeta = true
  fake.remote.listVersions = async name => {
    if (name === 'zeta' && failZeta) {
      fake.calls.listVersions.push(name)
      return { ok: true, value: { status: 'refused', problem: 'network', reason: 'registry timeout', attempts: [] } }
    }
    return original(name)
  }
  c.runtime.remote = fake.remote
  await c.runCheck()

  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.checkedAt, null)
  assert.equal(snap.cachePersisted, null)
  assert.equal(storage.getItem(c.CACHE_KEY), null)
  const failed = snap.rows.find(row => row.name === 'zeta')
  assert.equal(failed.status, 'failed')
  assert.equal(failed.problem, 'network')
  assert.equal(failed.error, 'registry timeout')
  assert.equal(snap.rows.filter(c.isSelectedRow).length, 2, 'successful rows stay selectable')

  failZeta = false
  const before = fake.calls.listVersions.length
  await c.retryFailedChecks()
  snap = c.getSnapshot()
  assert.deepEqual(fake.calls.listVersions.slice(before), ['zeta'])
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.rows.every(row => row.status === 'done'), true)
  assert.equal(snap.cachePersisted, true)
  assert.notEqual(storage.getItem(c.CACHE_KEY), null)
  assert.equal(snap.rows.find(row => row.name === 'zeta').target, '1.0.2')
})

test('a forced recheck that partially fails discards the previous cached check', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const original = fake.remote.listVersions
  let failZeta = false
  fake.remote.listVersions = async name => {
    if (name === 'zeta' && failZeta) {
      fake.calls.listVersions.push(name)
      return { ok: true, value: { status: 'refused', problem: 'network', reason: 'registry timeout', attempts: [] } }
    }
    return original(name)
  }
  c.runtime.remote = fake.remote

  await c.runCheck()
  assert.notEqual(storage.getItem(c.CACHE_KEY), null)

  failZeta = true
  await c.runCheck({ force: true })
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.rows.find(row => row.name === 'zeta').status, 'failed')
  assert.equal(snap.checkedAt, null)
  assert.equal(snap.cachePersisted, null)
  assert.equal(storage.getItem(c.CACHE_KEY), null, 'the older complete snapshot must not survive a failed force recheck')

  failZeta = false
  const before = fake.calls.listVersions.length
  await c.runCheck({ force: false })
  snap = c.getSnapshot()
  assert.equal(snap.fromCache, false, 'the next open must do a complete network check')
  assert.equal(snap.cachePersisted, true)
  assert.equal(Number.isFinite(snap.checkedAt) && snap.checkedAt > 0, true)
  assert.deepEqual(JSON.parse(JSON.stringify(fake.calls.listVersions.slice(before))), ['alpha', PLUGIN_ID, 'zeta'])
})

test('a failed inventory request surfaces a readable error and caches nothing', async () => {
  const { internals: c, storage } = loadClient()
  c.runtime.remote = {
    async listBundles() { return { ok: false, error: { code: 'E_BACKEND', message: 'native service unavailable' } } },
    async listVersions() { throw new Error('must not be called') },
    async updateBundle() { throw new Error('must not be called') },
  }
  await c.runCheck()
  assert.equal(c.getSnapshot().phase, 'error')
  assert.equal(c.getSnapshot().error, 'native service unavailable')
  assert.equal(storage.getItem(c.CACHE_KEY), null)
})

test('updates run sequentially, this plugin goes last, failures are isolated, and retry is per item', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  let zetaAttempts = 0
  fake.remote.updateBundle = async (name, version, options) => {
    fake.calls.updates.push({ name, version, options })
    if (name === 'zeta') {
      zetaAttempts += 1
      if (zetaAttempts === 1) {
        return {
          ok: true,
          value: {
            step: 'install',
            result: { application: 'failed', error: { code: 'operation-error', diagnostic: 'disk full' }, pendingBuilds: ['esbuild'] },
          },
        }
      }
      return { ok: true, value: { step: 'install', result: { application: 'applied', version } } }
    }
    if (name === PLUGIN_ID) {
      return { ok: true, value: { step: 'install', result: { application: 'restart-required', version, restartReason: 'host-module' } } }
    }
    return { ok: true, value: { step: 'install', result: { application: 'applied', version, pendingBuilds: ['sharp'] } } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  assert.equal(c.getSnapshot().phase, 'confirm')
  await c.startUpdates()

  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(storage.getItem(c.CACHE_KEY), null, 'starting an update invalidates the cached check')
  assert.deepEqual(fake.calls.updates.map(call => call.name), ['alpha', 'zeta', PLUGIN_ID])
  assert.deepEqual(fake.calls.updates.map(call => call.version), ['2.1.0', '1.0.2', '0.2.0'])
  assert.equal(fake.calls.updates[0].options.registry, 'https://registry.npmjs.org')
  assert.equal(typeof fake.calls.updates[0].options.requestId, 'string')
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results.map(result => result.status))), ['success', 'failed', 'restart'])
  assert.match(snap.results[1].message, /disk full/)
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results[1].pendingBuilds)), ['esbuild'])
  assert.equal(snap.results[2].restartReason, 'host-module')
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results[0].pendingBuilds)), ['sharp'], 'successful updates must still surface skipped build scripts')
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results[2].pendingBuilds)), [])

  await c.retryFailedUpdateAt(1)
  snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.deepEqual(fake.calls.updates.map(call => call.name), ['alpha', 'zeta', PLUGIN_ID, 'zeta'])
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results.map(result => result.status))), ['success', 'success', 'restart'])
})

test('retrying all failed updates touches only failures and keeps this plugin last', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  let mode = 'fail'
  fake.remote.updateBundle = async (name, version, options) => {
    fake.calls.updates.push({ name, version, options })
    if (mode === 'fail') {
      return { ok: true, value: { step: 'install', result: { application: 'failed', error: { code: 'bundle-in-use' }, version } } }
    }
    return { ok: true, value: { step: 'install', result: { application: 'applied', version } } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  await c.startUpdates()
  assert.deepEqual(JSON.parse(JSON.stringify(c.getSnapshot().results.map(result => result.status))), ['failed', 'failed', 'failed'])

  mode = 'ok'
  const before = fake.calls.updates.length
  await c.retryFailedUpdates()
  assert.deepEqual(fake.calls.updates.slice(before).map(call => call.name), ['alpha', 'zeta', PLUGIN_ID])
  assert.deepEqual(JSON.parse(JSON.stringify(c.getSnapshot().results.map(result => result.status))), ['success', 'success', 'success'])
})

test('a failed rollback is surfaced as uninstalled and excluded from both retry paths', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  let zetaAttempts = 0
  fake.remote.updateBundle = async (name, version, options) => {
    fake.calls.updates.push({ name, version, options })
    if (name === 'alpha') {
      return {
        ok: true,
        value: {
          from: '2.0.0',
          to: '2.1.0',
          step: 'install',
          result: { application: 'failed', error: { code: 'incompatible-version', diagnostic: 'needs DSH 9.0.0' }, pendingBuilds: ['target-script'] },
          restore: { application: 'failed', error: { code: 'operation-error', diagnostic: 'rollback interrupted' }, pendingBuilds: ['old-script'] },
        },
      }
    }
    if (name === 'zeta') {
      zetaAttempts += 1
      if (zetaAttempts === 1) {
        return {
          ok: true,
          value: {
            from: '0.2.0',
            to: '1.0.2',
            step: 'install',
            result: { application: 'failed', error: { code: 'bundle-in-use' } },
            restore: { application: 'applied' },
          },
        }
      }
    }
    return { ok: true, value: { from: '0.1.0', to: version, step: 'install', result: { application: 'applied', version } } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  await c.startUpdates()

  let snap = c.getSnapshot()
  const broken = JSON.parse(JSON.stringify(snap.results[0]))
  const restored = JSON.parse(JSON.stringify(snap.results[1]))
  assert.equal(broken.status, 'failed')
  assert.equal(broken.restoreFailed, true)
  assert.deepEqual(broken.pendingBuilds, [], 'target and rollback pending builds must not be offered for an uninstalled plugin')
  assert.match(broken.message, /旧版本 2\.0\.0 也未能恢复/)
  assert.match(broken.message, /当前可能未被安装/)
  assert.match(broken.message, /不兼容当前 DSH/)
  assert.match(broken.message, /needs DSH 9\.0\.0/)
  assert.match(broken.message, /rollback interrupted/)
  assert.equal(restored.status, 'failed')
  assert.equal(restored.restoreFailed, false)
  assert.match(restored.message, /正在被使用/)

  const afterRun = fake.calls.updates.length
  await c.retryFailedUpdateAt(0)
  assert.equal(fake.calls.updates.length, afterRun, 'an uninstalled row cannot be retried in place')
  await c.retryFailedUpdates()
  const retried = fake.calls.updates.slice(afterRun)
  assert.deepEqual(retried.map(call => call.name), ['zeta'], 'batch retry skips the failed rollback and retries the usable failure')
  snap = c.getSnapshot()
  assert.equal(snap.results[0].status, 'failed')
  assert.equal(snap.results[0].restoreFailed, true)
  assert.equal(snap.results[1].status, 'success')
})

test('release-note payloads distinguish GitHub success, graceful fallback and real errors', () => {
  const { internals: c } = loadClient()
  const release = { tagName: 'v2.1.0', name: '2.1.0', url: 'https://github.com/acme/alpha/releases/tag/v2.1.0', publishedAt: '2026-01-02T03:04:05Z', body: '## Changes\n- fixed', truncated: false, prerelease: false }
  const links = { npm: 'https://www.npmjs.com/package/alpha/v/2.1.0', repository: 'https://github.com/acme/alpha', releases: 'https://github.com/acme/alpha/releases' }
  const ok = c.normalizeReleasePayload({ ok: true, name: 'alpha', version: '2.1.0', source: 'github-release', release, links })
  assert.equal(ok.source, 'github-release')
  assert.equal(ok.release.body, '## Changes\n- fixed')

  const fallback = c.normalizeReleasePayload({ ok: true, name: 'alpha', version: '2.1.0', source: 'fallback', reason: 'no-release', detail: null, release: null, links })
  assert.equal(fallback.source, 'fallback')
  assert.equal(fallback.reason, 'no-release')
  assert.equal(fallback.release, null)

  assert.equal(c.normalizeReleasePayload(null), null)
  assert.equal(c.normalizeReleasePayload({ ok: false, error: { code: 'internal', message: 'boom' } }), null)
  assert.equal(c.normalizeReleasePayload({ ok: true, name: 'alpha', version: '2.1.0', source: 'github-release', release: null }), null)

  const untrusted = c.normalizeReleasePayload({
    ok: true, name: 'alpha', version: '2.1.0', source: 'github-release',
    release: { ...release, url: 'javascript:alert(1)', body: '<img src=x onerror=alert(1)>' },
    links: { npm: 'javascript:alert(2)', repository: 'http://insecure.example/repo', releases: 'https://github.com/acme/alpha/releases' },
  })
  assert.equal(untrusted.release.url, null)
  assert.equal(untrusted.links.repository, undefined)
  assert.equal(untrusted.links.releases, 'https://github.com/acme/alpha/releases')
  assert.equal(untrusted.links.npm, 'https://www.npmjs.com/package/alpha/v/2.1.0')
  assert.equal(untrusted.release.body, '<img src=x onerror=alert(1)>', 'notes stay inert text for the plain-text renderer')
})

test('release-note toggle loads, collapses, shows graceful fallback, and reports transport errors', async () => {
  const fake = sampleRemote()
  let requested = []
  let responder = async () => { throw new Error('responder not configured') }
  const env = loadClient({ fetchImpl: async (url, init) => { requested.push({ url, init }); return responder(url, init) } })
  const { internals: c } = env
  c.runtime.remote = fake.remote
  await c.runCheck()
  const links = { npm: 'https://www.npmjs.com/package/alpha/v/2.1.0', repository: 'https://github.com/acme/alpha', releases: 'https://github.com/acme/alpha/releases' }

  responder = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { ok: true, name: 'alpha', version: '2.1.0', source: 'github-release', release: { tagName: 'v2.1.0', name: '2.1.0', url: 'https://github.com/acme/alpha/releases/tag/v2.1.0', publishedAt: '2026-01-02T03:04:05Z', body: 'notes body', truncated: true, prerelease: false }, links }
    },
  })
  await c.toggleReleaseNotes('alpha')
  let row = c.getSnapshot().rows.find(item => item.name === 'alpha')
  assert.equal(row.releaseOpen, true)
  assert.equal(row.release.status, 'loaded')
  assert.equal(row.release.data.source, 'github-release')
  assert.equal(row.release.data.release.truncated, true)
  assert.equal(requested.length, 1)
  assert.equal(requested[0].url, '/api/dsh-batch-plugin-update/release-notes?name=alpha&version=2.1.0')
  assert.equal(requested[0].init.cache, 'no-store')

  await c.toggleReleaseNotes('alpha')
  row = c.getSnapshot().rows.find(item => item.name === 'alpha')
  assert.equal(row.releaseOpen, false)
  assert.equal(requested.length, 1, 'collapsing must not fetch again')

  responder = async () => ({
    ok: true,
    status: 200,
    async json() {
      return { ok: true, name: 'zeta', version: '1.0.2', source: 'fallback', reason: 'no-release', detail: 'HTTP 404', release: null, links: { npm: 'https://www.npmjs.com/package/zeta/v/1.0.2', repository: 'https://github.com/acme/zeta', releases: 'https://github.com/acme/zeta/releases' } }
    },
  })
  await c.toggleReleaseNotes('zeta')
  row = c.getSnapshot().rows.find(item => item.name === 'zeta')
  assert.equal(row.release.status, 'loaded', 'a graceful fallback is displayed, not treated as an error')
  assert.equal(row.release.data.source, 'fallback')
  assert.equal(row.release.data.reason, 'no-release')

  responder = async () => ({ ok: false, status: 500, async json() { return { ok: false, error: { code: 'internal', message: '更新说明服务内部错误' } } } })
  await c.toggleReleaseNotes('alpha')
  row = c.getSnapshot().rows.find(item => item.name === 'alpha')
  assert.equal(row.release.status, 'error')
  assert.equal(row.release.error, '更新说明服务内部错误')

  let attempts = 0
  env.setFetch(async () => {
    attempts += 1
    if (attempts === 1) throw new TypeError('network down')
    return {
      ok: true,
      status: 200,
      async json() { return { ok: true, name: 'alpha', version: '2.1.0', source: 'github-release', release: { tagName: 'v2.1.0', name: '2.1.0', url: 'https://github.com/acme/alpha/releases/tag/v2.1.0', publishedAt: null, body: '', truncated: false, prerelease: false }, links } }
    }
  })
  await c.toggleReleaseNotes('alpha')
  row = c.getSnapshot().rows.find(item => item.name === 'alpha')
  assert.equal(row.release.status, 'error')
  assert.match(row.release.error, /network down/)
  await c.toggleReleaseNotes('alpha')
  row = c.getSnapshot().rows.find(item => item.name === 'alpha')
  assert.equal(row.release.status, 'loaded')
  assert.equal(attempts, 2)
})
