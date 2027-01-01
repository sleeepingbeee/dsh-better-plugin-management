// Client-side logic tests. The browser module has no build step, so it is loaded
// from the same file the browser loads, with a tiny module-loader/React shim.
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import vm from 'node:vm'

const SOURCE = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
const PLUGIN_ID = 'dsh-better-plugin-management'
const DEFAULT_DSH_VERSION = '0.4.1-alpha.1'
const PREFLIGHT_URL = '/api/dsh-better-plugin-management/preflight'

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

function loadClient({ storage = memoryStorage(), dshVersion = DEFAULT_DSH_VERSION, fetchImpl, document } = {}) {
  let definition = null
  const react = {
    createElement(type, props, ...children) {
      return { type, props: props ?? {}, children }
    },
    useCallback(fn) { return fn },
    useEffect() {},
    useRef() { return { current: null } },
    useState(value) { return [typeof value === 'function' ? value() : value, () => {}] },
    useSyncExternalStore() { return {} },
  }
  const fetch = fetchImpl ?? (async url => {
    if (String(url) === PREFLIGHT_URL) {
      return {
        ok: true,
        status: 200,
        async json() {
          return { ok: true, checkedAt: Date.now(), problems: [], unreachable: 0 }
        },
      }
    }
    throw new Error('unexpected fetch')
  })
  const sandbox = {
    window: { __ModuleLoader__: { load(value) { definition = value } } },
    __DSH_BOOT__: dshVersion === null ? undefined : { release: { version: dshVersion } },
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    document,
    fetch: (...args) => fetch(...args),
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
  return { name, version, channel: 'registry', official: false, enabled: false, installTarget: null }
}

function officialBundle(name, version, targetVersion, extra = {}) {
  return {
    name,
    version,
    installed: true,
    official: true,
    enabled: false,
    removable: true,
    availability: 'profile',
    installTarget: { spec: `${name}@${targetVersion}`, version: targetVersion },
    ...extra,
  }
}

function sampleRemote() {
  const bundles = [
    bundle('zeta', '1.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('dsh-better-plugin-management', '0.1.0'),
    bundle('@scope/official', '1.0.0', { official: true }),
    bundle('git-plugin', '1.0.0', { update: 'git' }),
    bundle('not-installed', '1.0.0', { installed: false }),
  ]
  const versions = {
    alpha: listed('2.0.0', [{ version: '2.0.1', prerelease: true }, { version: '2.1.0' }]),
    zeta: listed('1.0.0', [{ version: '1.1.0', deprecated: 'broken build' }, { version: '1.0.2' }]),
    [PLUGIN_ID]: listed('0.1.0', [{ version: '0.2.0' }]),
  }
  const calls = { listBundles: 0, listVersions: [], updates: [], removes: [], installs: [] }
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
      async removeBundle(name) {
        calls.removes.push(name)
        return { ok: true, value: { application: 'applied', stage: 'remove' } }
      },
      async installBundle(spec, options) {
        calls.installs.push({ spec, options })
        const version = spec.slice(spec.lastIndexOf('@') + 1)
        return { ok: true, value: { application: 'applied', stage: 'install', version } }
      },
    },
  }
}

function plain(value) {
  return JSON.parse(JSON.stringify(value))
}

function flush() {
  return new Promise(resolve => setTimeout(resolve, 0))
}

// Mini renderer for the exported view functions: enough to assert countdown
// text, warning copy and disabled states without a browser.
function nodeText(node) {
  if (node === null || node === undefined || node === false || node === true) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(nodeText).join('')
  if (typeof node.type === 'function') return nodeText(node.type(node.props))
  return (node.children ?? []).map(nodeText).join('')
}

function findNodes(node, predicate, output = []) {
  if (node === null || node === undefined || node === false || node === true) return output
  if (Array.isArray(node)) {
    for (const child of node) findNodes(child, predicate, output)
    return output
  }
  if (typeof node === 'string' || typeof node === 'number') return output
  if (typeof node.type === 'function') {
    findNodes(node.type(node.props), predicate, output)
    return output
  }
  if (predicate(node)) output.push(node)
  for (const child of node.children ?? []) findNodes(child, predicate, output)
  return output
}

function buttonWithText(tree, label) {
  const buttons = findNodes(tree, node => node.type === 'button' && nodeText(node).trim() === label)
  assert.equal(buttons.length, 1, `expected exactly one button labelled "${label}", found ${buttons.length}`)
  return buttons[0]
}

function remoteProblem(overrides = {}) {
  const spec = 'https://github.com/KaFuuChino2006/dsh-continuous-mode/releases/latest/download/dsh-continuous-mode.tgz'
  return {
    name: 'dsh-continuous-mode',
    spec,
    kind: 'url',
    target: spec,
    host: 'github.com',
    reachable: false,
    status: null,
    error: 'timeout',
    timeout: true,
    ...overrides,
  }
}

function preflightFetch(reportForCall) {
  let calls = 0
  const fetchImpl = async url => {
    if (String(url) !== PREFLIGHT_URL) throw new Error(`unexpected fetch: ${url}`)
    calls += 1
    const report = reportForCall(calls)
    return {
      ok: true,
      status: 200,
      async json() { return report },
    }
  }
  return { fetchImpl, callCount: () => calls }
}

function updateBundleRemote(fake, { pending = [], cancels = [], onCancel } = {}) {
  const deferred = new Map()
  fake.remote.updateBundle = (name, version, options) => {
    fake.calls.updates.push({ name, version, options })
    if (pending.includes(name)) {
      return new Promise(resolve => { deferred.set(name, resolve) })
    }
    return Promise.resolve({ ok: true, value: { step: 'install', result: { application: 'applied', version } } })
  }
  fake.remote.cancelInstall = async requestId => {
    cancels.push(requestId)
    return onCancel ? onCancel(requestId, deferred) : { ok: true, value: { status: 'cancelled' } }
  }
  return deferred
}

function failureValue(name, deferred, code = 'cancelled') {
  // Settle a hanging updateBundle call the way the host reports an
  // installation that failed (or was cancelled) before it could finish.
  deferred.get(name)({
    ok: true,
    value: { step: 'install', result: { application: 'failed', error: { code } } },
  })
}

test('client exports a browser module with the native injection contract', () => {
  const { exported } = loadClient()
  assert.equal(exported.name, PLUGIN_ID)
  assert.deepEqual([...exported.inject], ['slots', 'locale', 'remote', 'remote:pluginManager'])
  assert.equal(typeof exported.apply, 'function')
})

test('client apply returns only a valid Cordis effect and registers cleanup through ctx.effect', () => {
  const { exported } = loadClient()
  const effects = []
  const ctx = {
    effect(callback, label) {
      effects.push({ callback, label })
    },
  }
  // Cordis 0.4.1-alpha.2 起普通函数插件的返回值只能是空值或有效 effect，普通对象会报 Invalid effect。
  const returned = exported.apply(ctx)
  assert.equal(returned, undefined)
  assert.equal(effects.length, 1)
  assert.equal(effects[0].label, 'dsh-better-plugin-management UI')
  const cleanup = effects[0].callback()
  assert.equal(typeof cleanup, 'function')
  assert.doesNotThrow(() => cleanup())

  // 旧加载器没有 ctx.effect 时直接返回清理函数（函数本身是有效 effect）。
  const fallback = exported.apply({})
  assert.equal(typeof fallback, 'function')
  assert.doesNotThrow(() => fallback())

  // ctx.effect 调用失败时同样回退到返回清理函数，仍满足 Cordis 的返回值约束。
  const failing = exported.apply({ effect() { throw new Error('effect unavailable') } })
  assert.equal(typeof failing, 'function')
  assert.doesNotThrow(() => failing())
})

test('inventory keeps installed third-party npm plugins and independently updatable official plugins, sorted and deduplicated', () => {
  const { internals: c } = loadClient()
  const bundles = [
    bundle('zeta', '1.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('alpha', '2.0.0'),
    bundle('enabled-third-party', '3.0.0', { enabled: true }),
    bundle('@scope/official', '1.0.0', { official: true }),
    officialBundle('@scope/official-current', '1.0.0', '1.0.0', { enabled: true }),
    officialBundle('@scope/official-prerelease', '0.3.0', '0.4.0-rc.1', { enabled: false }),
    officialBundle('@scope/builtin', '1.0.0', '2.0.0', { removable: false, availability: 'installation' }),
    officialBundle('@scope/readonly', '1.0.0', '2.0.0', { readOnlyReason: 'installed by the app' }),
    officialBundle('@scope/no-target', '1.0.0', '2.0.0', { installTarget: null }),
    officialBundle('@scope/invalid-target', '1.0.0', '2.0.0', { installTarget: { spec: '', version: '2.0.0' } }),
    officialBundle('@scope/not-removable', '1.0.0', '2.0.0', { removable: false }),
    bundle('git-plugin', '1.0.0', { update: 'git' }),
    bundle('not-installed', '1.0.0', { installed: false }),
    bundle('missing-version', ''),
    null,
  ]
  assert.deepEqual(JSON.parse(JSON.stringify(c.extractCandidates(bundles))), [
    {
      name: '@scope/official-current', version: '1.0.0', channel: 'official', official: true,
      enabled: true, installTarget: { spec: '@scope/official-current@1.0.0', version: '1.0.0' },
    },
    {
      name: '@scope/official-prerelease', version: '0.3.0', channel: 'official', official: true,
      enabled: false, installTarget: { spec: '@scope/official-prerelease@0.4.0-rc.1', version: '0.4.0-rc.1' },
    },
    { ...candidate('alpha', '2.0.0') },
    { ...candidate('enabled-third-party', '3.0.0'), enabled: true },
    { ...candidate('zeta', '1.0.0') },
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

test('official plugins use the running DSH catalog target without npm registry lookups, and enabled state invalidates the cache', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const current = officialBundle('@deepseek-ai/dsh-current', '0.4.0-rc.1', '0.4.0-rc.1', { enabled: true })
  const feishu = officialBundle('@deepseek-ai/dsh-feishu', '0.3.0', '0.4.0-rc.1', { enabled: true })
  fake.bundles.push(current, feishu)
  c.runtime.remote = fake.remote

  await c.runCheck()
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.cachePersisted, true)
  assert.deepEqual(
    JSON.parse(JSON.stringify(snap.rows.map(row => row.name))),
    ['@deepseek-ai/dsh-current', '@deepseek-ai/dsh-feishu', 'alpha', PLUGIN_ID, 'zeta'],
  )
  assert.deepEqual(JSON.parse(JSON.stringify(fake.calls.listVersions)), ['alpha', PLUGIN_ID, 'zeta'], 'official rows never query npm listVersions')
  const rowCurrent = snap.rows[0]
  const rowFeishu = snap.rows[1]
  assert.equal(rowCurrent.status, 'done')
  assert.equal(rowCurrent.list.versions.length, 0, 'a current official plugin is checked but not upgradable')
  assert.equal(c.isUpgradableRow(rowCurrent), false)
  assert.equal(rowFeishu.channel, 'official')
  assert.equal(rowFeishu.official, true)
  assert.equal(rowFeishu.enabled, true)
  assert.equal(rowFeishu.status, 'done')
  assert.equal(rowFeishu.registry ?? null, null)
  assert.deepEqual(JSON.parse(JSON.stringify(rowFeishu.list.versions.map(version => version.version))), ['0.4.0-rc.1'])
  assert.equal(rowFeishu.list.versions[0].officialTarget, true)
  assert.equal(rowFeishu.target, '0.4.0-rc.1', 'the catalog-matched prerelease is the default target')
  assert.equal(c.isSelectedRow(rowFeishu), true, 'the official matched prerelease is checked by default')
  assert.deepEqual(JSON.parse(JSON.stringify(c.risksOfVersion(rowFeishu.list.versions[0]))), [])

  await c.runCheck()
  assert.equal(c.getSnapshot().fromCache, true)
  assert.equal(fake.calls.listVersions.length, 3)

  // Changing enabled state changes the reinstall semantics, so cached rows must be re-read.
  feishu.enabled = false
  await c.runCheck()
  snap = c.getSnapshot()
  assert.equal(snap.fromCache, false)
  assert.equal(snap.rows.find(row => row.name === '@deepseek-ai/dsh-feishu').enabled, false)
  assert.equal(fake.calls.listVersions.length, 6)

  const cache = JSON.parse(storage.getItem(c.CACHE_KEY))
  assert.match(cache.fingerprint, /official:@deepseek-ai\/dsh-feishu@0\.3\.0>@deepseek-ai\/dsh-feishu@0\.4\.0-rc\.1#0\.4\.0-rc\.1#0/)
  feishu.enabled = true
  assert.equal(c.cacheMatches(cache, c.extractCandidates(fake.bundles), cache.checkedAt), false)
  assert.equal(c.fingerprintOf(c.extractCandidates(fake.bundles)) !== c.fingerprintOf([candidate('alpha', '2.0.0')]), true)
})

test('official update removes the old package and installs the exact catalog target with its enabled state', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const feishu = officialBundle('@deepseek-ai/dsh-feishu', '0.3.0', '0.4.0-rc.1', { enabled: true })
  fake.bundles.length = 0
  fake.bundles.push(feishu)
  c.runtime.remote = fake.remote

  await c.runCheck()
  assert.equal(fake.calls.listVersions.length, 0)
  c.requestConfirm()
  await c.startUpdates()

  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(storage.getItem(c.CACHE_KEY), null)
  assert.deepEqual(fake.calls.updates, [], 'official plugins never use the third-party updateBundle RPC')
  assert.deepEqual(fake.calls.removes, ['@deepseek-ai/dsh-feishu'])
  assert.equal(fake.calls.installs.length, 1)
  assert.equal(fake.calls.installs[0].spec, '@deepseek-ai/dsh-feishu@0.4.0-rc.1')
  assert.equal(fake.calls.installs[0].options.enabled, true)
  assert.equal(fake.calls.installs[0].options.saveExact, true)
  assert.equal(typeof fake.calls.installs[0].options.requestId, 'string')
  const result = JSON.parse(JSON.stringify(snap.results[0]))
  assert.equal(result.status, 'success')
  assert.equal(result.channel, 'official')
  assert.equal(result.official, true)
  assert.equal(result.enabled, true)
  assert.equal(result.registry, null)
  assert.equal(result.actualVersion, '0.4.0-rc.1')
  assert.deepEqual(result.installTarget, { spec: '@deepseek-ai/dsh-feishu@0.4.0-rc.1', version: '0.4.0-rc.1' })
})

test('official npm connectors are labelled official but use the native registry update path', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const connector = bundle('@deepseek-ai/dsh-feishu', '0.4.0-alpha.3', { official: false, enabled: false })
  fake.bundles.length = 0
  fake.bundles.push(connector)
  fake.versions[connector.name] = listed('0.4.0-alpha.3', [{ version: '0.4.0', tags: ['next'] }])
  fake.remote.updateBundle = async (name, version, options) => {
    fake.calls.updates.push({ name, version, options })
    connector.version = version
    return { ok: true, value: { step: 'install', result: { application: 'applied', version } } }
  }
  c.runtime.remote = fake.remote

  await c.runCheck()
  let row = c.getSnapshot().rows[0]
  assert.deepEqual(JSON.parse(JSON.stringify(fake.calls.listVersions)), [connector.name])
  assert.equal(row.channel, 'registry')
  assert.equal(row.official, true)
  assert.equal(row.enabled, false)
  assert.equal(row.status, 'done')
  assert.equal(row.target, '0.4.0')
  assert.equal(c.isSelectedRow(row), true)
  assert.equal(row.registry, 'https://registry.npmjs.org')

  c.requestConfirm()
  await c.startUpdates()
  const result = JSON.parse(JSON.stringify(c.getSnapshot().results[0]))
  assert.equal(result.status, 'success')
  assert.equal(result.channel, 'registry')
  assert.equal(result.official, true)
  assert.equal(result.enabled, false)
  assert.equal(result.actualVersion, '0.4.0')
  assert.deepEqual(fake.calls.updates.map(call => [call.name, call.version]), [[connector.name, '0.4.0']])
  assert.deepEqual(fake.calls.removes, [])
  assert.deepEqual(fake.calls.installs, [])
  assert.equal(storage.getItem(c.CACHE_KEY), null)
})

test('failed official install restores the old disabled version, preserves retry data, and can then be retried', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const name = '@deepseek-ai/dsh-feishu'
  const targetSpec = `${name}@0.4.0-rc.1`
  const oldSpec = `${name}@0.3.0`
  fake.bundles.length = 0
  fake.bundles.push(officialBundle(name, '0.3.0', '0.4.0-rc.1', { enabled: false }))
  let failTarget = true
  fake.remote.installBundle = async (spec, options) => {
    fake.calls.installs.push({ spec, options })
    if (spec === targetSpec && failTarget) {
      return {
        ok: true,
        value: {
          application: 'failed',
          stage: 'enable',
          error: { code: 'operation-error', diagnostic: 'activation crashed' },
          pendingBuilds: ['native-build'],
        },
      }
    }
    const version = spec === oldSpec ? '0.3.0' : '0.4.0-rc.1'
    return { ok: true, value: { application: 'applied', stage: 'install', version } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  await c.startUpdates()

  let result = JSON.parse(JSON.stringify(c.getSnapshot().results[0]))
  assert.equal(result.status, 'failed')
  assert.equal(result.restoreFailed, false)
  assert.equal(result.channel, 'official')
  assert.equal(result.enabled, false)
  assert.equal(result.installTarget.spec, targetSpec)
  assert.match(result.message, /官方插件更新失败/)
  assert.match(result.message, /activation crashed/)
  assert.match(result.message, /已自动恢复旧版本 0\.3\.0/)
  assert.deepEqual(result.pendingBuilds, [])
  assert.equal(c.isRetryableFailure(result), true)
  assert.deepEqual(fake.calls.removes, [name, name], 'failed enable step cleans the partial target before restoring the old package')
  assert.deepEqual(fake.calls.installs.map(call => call.spec), [targetSpec, oldSpec])
  assert.equal(fake.calls.installs[0].options.enabled, false)
  assert.equal(fake.calls.installs[0].options.saveExact, true)
  assert.equal(fake.calls.installs[1].options.enabled, false)
  assert.equal(fake.calls.installs[1].options.saveExact, true)
  assert.equal(typeof fake.calls.installs[1].options.requestId, 'string')

  failTarget = false
  await c.retryFailedUpdateAt(0)
  result = JSON.parse(JSON.stringify(c.getSnapshot().results[0]))
  assert.equal(result.status, 'success')
  assert.equal(result.actualVersion, '0.4.0-rc.1')
  assert.equal(result.enabled, false)
  assert.deepEqual(fake.calls.removes, [name, name, name])
  assert.deepEqual(fake.calls.installs.map(call => call.spec), [targetSpec, oldSpec, targetSpec])
})

test('a failed restore leaves the official row excluded from both retry paths', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const name = '@deepseek-ai/dsh-feishu'
  const targetSpec = `${name}@0.4.0-rc.1`
  fake.bundles.length = 0
  fake.bundles.push(officialBundle(name, '0.3.0', '0.4.0-rc.1', { enabled: true }))
  fake.remote.installBundle = async (spec, options) => {
    fake.calls.installs.push({ spec, options })
    if (spec === targetSpec) {
      return { ok: true, value: { application: 'failed', stage: 'install', error: { code: 'incompatible-version', diagnostic: 'needs newer DSH' }, pendingBuilds: ['target-script'] } }
    }
    return { ok: true, value: { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'restore disk full' } } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  await c.startUpdates()

  let result = JSON.parse(JSON.stringify(c.getSnapshot().results[0]))
  assert.equal(result.status, 'failed')
  assert.equal(result.restoreFailed, true)
  assert.match(result.message, /旧版本 0\.3\.0 也未能恢复/)
  assert.match(result.message, /不兼容当前 DSH/)
  assert.match(result.message, /restore disk full/)
  assert.deepEqual(result.pendingBuilds, [])
  assert.equal(c.isRetryableFailure(result), false)
  assert.equal(fake.calls.installs.length, 2)
  await c.retryFailedUpdateAt(0)
  await c.retryFailedUpdates()
  assert.equal(fake.calls.installs.length, 2, 'unrestored official rows are not retried automatically')
  assert.equal(c.getSnapshot().results[0].restoreFailed, true)
})

test('official remove failure is isolated, stop-profile can replace in place, and uncertain install disables retry', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const bad = officialBundle('aaa-official', '1.0.0', '1.1.0', { enabled: true })
  const stop = officialBundle('bbb-official', '1.0.0', '1.1.0', { enabled: false })
  const uncertain = officialBundle('ccc-official', '1.0.0', '1.1.0', { enabled: true })
  fake.bundles.length = 0
  fake.bundles.push(bad, stop, uncertain)
  fake.remote.removeBundle = async name => {
    fake.calls.removes.push(name)
    if (name === 'aaa-official') {
      return { ok: true, value: { application: 'failed', stage: 'remove', error: { code: 'bundle-in-use' } } }
    }
    if (name === 'bbb-official') {
      return { ok: true, value: { application: 'failed', stage: 'remove', error: { code: 'stop-profile' } } }
    }
    return { ok: true, value: { application: 'applied', stage: 'remove' } }
  }
  fake.remote.installBundle = async (spec, options) => {
    fake.calls.installs.push({ spec, options })
    if (spec === 'ccc-official@1.1.0') throw new Error('connection dropped')
    return { ok: true, value: { application: 'applied', stage: 'install', version: '1.1.0' } }
  }
  c.runtime.remote = fake.remote
  await c.runCheck()
  c.requestConfirm()
  await c.startUpdates()

  const snap = c.getSnapshot()
  const [badResult, stopResult, uncertainResult] = JSON.parse(JSON.stringify(snap.results))
  assert.equal(badResult.status, 'failed')
  assert.match(badResult.message, /未能移除官方插件旧版本/)
  assert.match(badResult.message, /正在被使用/)
  assert.equal(stopResult.status, 'success', 'stop-profile removal continues to in-place install and does not restore')
  assert.equal(stopResult.actualVersion, '1.1.0')
  assert.equal(uncertainResult.status, 'failed')
  assert.equal(uncertainResult.retryable, false)
  assert.equal(c.isRetryableFailure(uncertainResult), false)
  assert.match(uncertainResult.message, /安装结果无法确认/)
  assert.match(uncertainResult.message, /connection dropped/)
  assert.deepEqual(fake.calls.removes, ['aaa-official', 'bbb-official', 'ccc-official'])
  assert.deepEqual(fake.calls.installs.map(call => call.spec), ['bbb-official@1.1.0', 'ccc-official@1.1.0'])
  assert.equal(fake.calls.installs[0].options.enabled, false)
  assert.equal(fake.calls.updates.length, 0)
  assert.deepEqual(JSON.parse(JSON.stringify(snap.results.map(result => result.status))), ['failed', 'success', 'failed'])
})

test('persistent cache only reuses a fresh, complete and unchanged inventory', () => {
  const { internals: c, storage } = loadClient()
  const candidates = [candidate('alpha', '1.0.0'), candidate('zeta', '2.0.0')]
  const now = 1_800_000_000_000
  const cache = {
    schema: c.CACHE_SCHEMA,
    dshVersion: DEFAULT_DSH_VERSION,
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
  assert.equal(requested[0].url, '/api/dsh-better-plugin-management/release-notes?name=alpha&version=2.1.0')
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

test('native refresh bridge exposes catalog-official updates and restores remote methods on dispose', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const feishu = officialBundle('@deepseek-ai/dsh-feishu', '0.3.0', '0.4.0-rc.1', { enabled: false })
  fake.bundles.push(feishu)
  const originalBundles = fake.remote.listBundles
  const originalVersions = fake.remote.listVersions
  const originalUpdate = fake.remote.updateBundle

  const dispose = c.installNativeBridge(fake.remote)
  c.runtime.remote = fake.remote
  const rawBundles = await fake.remote.listBundles({})
  assert.equal(rawBundles.ok, true)
  const marked = rawBundles.value.find(item => item.name === feishu.name)
  assert.equal(marked.update, 'registry', 'native version checks now scan this official catalog entry')
  assert.equal(marked.official, true)
  assert.equal(feishu.update, undefined, 'the original raw inventory object is not mutated')

  const officialVersions = await fake.remote.listVersions(feishu.name, {})
  assert.equal(officialVersions.ok, true)
  assert.equal(officialVersions.value.status, 'listed')
  assert.equal(officialVersions.value.registry, 'official-catalog')
  assert.deepEqual(JSON.parse(JSON.stringify(officialVersions.value.versions.map(version => version.version))), ['0.4.0-rc.1'])
  assert.equal(officialVersions.value.versions[0].officialTarget, true)
  assert.equal(fake.calls.listVersions.includes(feishu.name), false, 'the host does not need to query npm for this official name')

  const npmVersions = await fake.remote.listVersions('alpha', {})
  assert.equal(npmVersions.ok, true)
  assert.equal(fake.calls.listVersions.includes('alpha'), true)
  assert.notEqual(storage.getItem(c.NATIVE_CACHE_KEY), null)

  const updated = await fake.remote.updateBundle(feishu.name, '0.4.0-rc.1', { registry: 'unused' })
  assert.equal(updated.ok, true)
  assert.equal(updated.value.step, 'install')
  assert.equal(updated.value.from, '0.3.0')
  assert.equal(updated.value.to, '0.4.0-rc.1')
  assert.deepEqual(fake.calls.removes, [feishu.name])
  assert.equal(fake.calls.installs.length, 1)
  assert.equal(fake.calls.installs[0].spec, `${feishu.name}@0.4.0-rc.1`)
  assert.equal(fake.calls.installs[0].options.enabled, false)
  assert.equal(fake.calls.installs[0].options.saveExact, true)
  assert.deepEqual(fake.calls.updates, [], 'official catalog rows are replaced, not asked for as npm registry updates')

  dispose()
  assert.equal(fake.remote.listBundles, originalBundles)
  assert.equal(fake.remote.listVersions, originalVersions)
  assert.equal(fake.remote.updateBundle, originalUpdate)
  assert.equal(c.runtime.rawRemote, null)
})

test('native refresh bridge can be disabled by its own component switch', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const feishu = officialBundle('@deepseek-ai/dsh-feishu', '0.3.0', '0.4.0-rc.1', { enabled: true })
  fake.bundles.push(feishu)
  fake.remote.listPlugins = async () => ({
    ok: true,
    value: [
      { moduleName: c.PLUGIN_ID, enabled: true },
      { moduleName: `${c.PLUGIN_ID}/refresh-optimization`, enabled: false },
    ],
  })
  const dispose = c.installNativeBridge(fake.remote)
  const answer = await fake.remote.listBundles({})
  assert.equal(answer.value.find(item => item.name === feishu.name).update, undefined)
  const versions = await fake.remote.listVersions('alpha', {})
  assert.equal(versions.ok, true)
  assert.equal(storage.getItem(c.NATIVE_CACHE_KEY), null, 'a disabled component does not share native scan results')
  dispose()
})

test('native bridge separates the first component row name from the plugin name without touching raw rows', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const self = bundle(PLUGIN_ID, '0.3.2', {
    update: undefined,
    meta: {
      title: { zh: '插件管理增强', en: 'Better Plugin Management' },
      description: { zh: '插件级说明', en: 'Package description' },
      icon: '/plugins/self/icon',
    },
    rows: [
      {
        rowId: 'better-plugin-management',
        entryId: 'include:better-plugin-management',
        moduleName: PLUGIN_ID,
        meta: {
          title: { zh: '插件管理增强', en: 'Better Plugin Management' },
          description: { zh: '旧组件说明', en: 'Old component description' },
          icon: '/plugins/self/icon',
        },
      },
      {
        rowId: 'better-plugin-management-refresh',
        entryId: 'include:better-plugin-management-refresh',
        moduleName: `${PLUGIN_ID}/refresh-optimization`,
        meta: {
          title: { zh: '刷新优化', en: 'Refresh Optimization' },
          description: { zh: '刷新说明', en: 'Refresh description' },
        },
      },
    ],
  })
  fake.bundles.push(self)
  fake.remote.listPlugins = async () => ({
    ok: true,
    value: [
      { moduleName: PLUGIN_ID, enabled: true },
      { moduleName: `${PLUGIN_ID}/refresh-optimization`, enabled: false },
    ],
  })
  const dispose = c.installNativeBridge(fake.remote)
  const answer = await fake.remote.listBundles({})
  assert.equal(answer.ok, true)
  const row = answer.value.filter(item => item.name === PLUGIN_ID).at(-1)
  assert.deepEqual(JSON.parse(JSON.stringify(row.meta.title)), { zh: '插件管理增强', en: 'Better Plugin Management' })
  assert.deepEqual(JSON.parse(JSON.stringify(row.rows[0].meta.title)), { zh: '批量升级插件', en: 'Batch Plugin Upgrade' })
  assert.match(row.rows[0].meta.description.zh, /批量更新插件/)
  assert.match(row.rows[0].meta.description.en, /Batch Update Plugins/)
  assert.equal(row.rows[0].meta.icon, '/plugins/self/icon')
  assert.deepEqual(JSON.parse(JSON.stringify(row.rows[1].meta.title)), { zh: '刷新优化', en: 'Refresh Optimization' })
  assert.equal(self.rows[0].meta.title.zh, '插件管理增强', 'raw bundle rows stay unchanged')
  dispose()
})

test('batch check reuses a fresh complete native scan without npm requests and honors force', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const feishu = officialBundle('@deepseek-ai/dsh-feishu', '0.3.0', '0.4.0-rc.1', { enabled: true })
  fake.bundles.push(feishu)
  const dispose = c.installNativeBridge(fake.remote)
  c.runtime.remote = fake.remote
  await fake.remote.listBundles({})
  for (const name of ['alpha', PLUGIN_ID, 'zeta']) await fake.remote.listVersions(name, {})
  assert.equal(fake.calls.listVersions.length, 3)
  const shared = JSON.parse(storage.getItem(c.NATIVE_CACHE_KEY))
  assert.deepEqual(Object.keys(shared.entries).sort(), ['alpha', PLUGIN_ID, 'zeta'].sort())

  await c.runCheck({ force: false })
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(fake.calls.listVersions.length, 3, 'the batch dialog makes no new npm queries')
  assert.deepEqual(JSON.parse(JSON.stringify(fake.calls.listVersions)), ['alpha', PLUGIN_ID, 'zeta'])
  assert.equal(snap.fromCache, true)
  assert.equal(snap.checkedByNative, true)
  assert.equal(snap.cachePersisted, true)
  assert.equal(snap.rows.find(row => row.name === 'alpha').target, '2.1.0')
  assert.equal(snap.rows.find(row => row.name === 'zeta').target, '1.0.2')
  assert.equal(snap.rows.find(row => row.name === feishu.name).target, '0.4.0-rc.1')
  assert.deepEqual(JSON.parse(JSON.stringify(snap.rows.find(row => row.name === feishu.name).list.versions.map(version => version.version))), ['0.4.0-rc.1'])
  assert.equal(fake.calls.removes.length + fake.calls.updates.length + fake.calls.installs.length, 0, 'reading shared results never updates anything')

  await c.runCheck({ force: true })
  snap = c.getSnapshot()
  assert.equal(fake.calls.listVersions.length, 6, 'a force recheck ignores the shared native cache')
  assert.equal(snap.fromCache, false)
  assert.equal(snap.checkedByNative, false)

  c.clearCache()
  const native = JSON.parse(storage.getItem(c.NATIVE_CACHE_KEY))
  for (const entry of Object.values(native.entries)) entry.checkedAt -= c.CHECK_TTL_MS
  storage.setItem(c.NATIVE_CACHE_KEY, JSON.stringify(native))
  await c.runCheck({ force: false })
  snap = c.getSnapshot()
  assert.equal(fake.calls.listVersions.length, 9, 'an expired native scan is not reused')
  assert.equal(snap.checkedByNative, false)
  dispose()
})

test('native scan reuse requires the same installed version and rejects corrupt shared entries', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const dispose = c.installNativeBridge(fake.remote)
  c.runtime.remote = fake.remote
  await fake.remote.listBundles({})
  for (const name of ['alpha', PLUGIN_ID, 'zeta']) await fake.remote.listVersions(name, {})
  const before = fake.calls.listVersions.length

  fake.bundles.find(item => item.name === 'alpha').version = '2.1.0'
  c.clearCache()
  await c.runCheck({ force: false })
  let snap = c.getSnapshot()
  assert.equal(snap.rows.find(row => row.name === 'alpha').installed, '2.1.0')
  assert.deepEqual(JSON.parse(JSON.stringify(fake.calls.listVersions.slice(before))), ['alpha'], 'only the changed package is queried again')
  assert.equal(snap.checkedByNative, false)

  c.clearCache()
  storage.setItem(c.NATIVE_CACHE_KEY, '{broken json')
  const next = fake.calls.listVersions.length
  await c.runCheck({ force: false })
  assert.equal(fake.calls.listVersions.length, next + 3, 'corrupt shared storage falls back to npm')
  assert.equal(c.getSnapshot().checkedByNative, false)
  dispose()
})

test('native version-row update restores the previous official catalog release when installation fails', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const name = '@deepseek-ai/dsh-feishu'
  const feishu = officialBundle(name, '0.3.0', '0.4.0-rc.1', { enabled: true })
  fake.bundles.length = 0
  fake.bundles.push(feishu)
  fake.remote.installBundle = async (spec, options) => {
    fake.calls.installs.push({ spec, options })
    if (spec === `${name}@0.4.0-rc.1`) {
      return { ok: true, value: { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: 'target install broke' } } }
    }
    return { ok: true, value: { application: 'applied', stage: 'install', version: '0.3.0' } }
  }
  const dispose = c.installNativeBridge(fake.remote)
  await fake.remote.listBundles({})
  const answer = await fake.remote.updateBundle(name, '0.4.0-rc.1', {})
  assert.equal(answer.ok, true)
  assert.equal(answer.value.step, 'install')
  assert.equal(answer.value.result.application, 'failed')
  assert.equal(answer.value.restore.application, 'applied')
  assert.equal(answer.value.restore.version, '0.3.0')
  assert.deepEqual(fake.calls.installs.map(call => call.spec), [`${name}@0.4.0-rc.1`, `${name}@0.3.0`])
  assert.equal(fake.calls.installs.every(call => call.options.enabled === true && call.options.saveExact === true), true)
  dispose()
})

test('update check cache is bound to the running DSH version', async () => {
  const storage = memoryStorage()
  const { internals: c } = loadClient({ storage })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.fromCache, false)
  assert.equal(snap.cachePersisted, true)
  const first = JSON.parse(storage.getItem(c.CACHE_KEY))
  assert.equal(first.dshVersion, DEFAULT_DSH_VERSION)
  assert.equal(fake.calls.listVersions.length, 3)

  await c.runCheck({ force: false })
  snap = c.getSnapshot()
  assert.equal(snap.fromCache, true)
  assert.equal(fake.calls.listVersions.length, 3, 'the same DSH version reuses the complete cache')

  storage.setItem(c.CACHE_KEY, JSON.stringify({ ...first, dshVersion: '0.4.0-rc.1' }))
  await c.runCheck({ force: false })
  snap = c.getSnapshot()
  assert.equal(snap.fromCache, false, 'a cache from another DSH version is not reused')
  assert.equal(snap.cachePersisted, true)
  assert.equal(fake.calls.listVersions.length, 6, 'every plugin is checked again after a DSH version change')
  assert.equal(JSON.parse(storage.getItem(c.CACHE_KEY)).dshVersion, DEFAULT_DSH_VERSION)

  storage.setItem(c.CACHE_KEY, JSON.stringify({ ...first, dshVersion: undefined }))
  await c.runCheck({ force: false })
  assert.equal(c.getSnapshot().fromCache, false, 'legacy cache entries without a DSH version are ignored')
  assert.equal(fake.calls.listVersions.length, 9)
  assert.equal(JSON.parse(storage.getItem(c.CACHE_KEY)).dshVersion, DEFAULT_DSH_VERSION)
})

test('without a known running DSH version the check neither reuses nor persists a cache', async () => {
  const storage = memoryStorage()
  const seeded = loadClient({ storage })
  const fake = sampleRemote()
  seeded.internals.runtime.remote = fake.remote
  await seeded.internals.runCheck({ force: false })
  assert.ok(storage.getItem(seeded.internals.CACHE_KEY))
  assert.equal(fake.calls.listVersions.length, 3)

  const { internals: c } = loadClient({ storage, dshVersion: null })
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'ready')
  assert.equal(snap.fromCache, false)
  assert.equal(snap.cachePersisted, false)
  assert.equal(snap.rows.filter(row => row.status === 'done' && row.list?.status === 'listed').length, 3)
  assert.equal(fake.calls.listVersions.length, 6)
  assert.equal(storage.getItem(c.CACHE_KEY), null, 'a scan without a DSH version is never written as reusable cache')
})

test('native scan results are only shared with the same running DSH version', async () => {
  const { internals: c, storage } = loadClient()
  const fake = sampleRemote()
  const dispose = c.installNativeBridge(fake.remote)
  c.runtime.remote = fake.remote
  await fake.remote.listBundles({})
  await fake.remote.listVersions('alpha', {})
  await fake.remote.listVersions(PLUGIN_ID, {})
  await fake.remote.listVersions('zeta', {})
  assert.ok(c.nativeResultFor('alpha', '2.0.0'))
  assert.equal(c.nativeResultFor('alpha', '2.0.0', Date.now(), '0.4.0-rc.1'), null, 'another DSH version cannot reuse the native scan')
  const stored = JSON.parse(storage.getItem(c.NATIVE_CACHE_KEY))
  assert.equal(stored.entries.alpha.dshVersion, DEFAULT_DSH_VERSION)
  for (const entry of Object.values(stored.entries)) entry.dshVersion = '0.4.0-rc.1'
  storage.setItem(c.NATIVE_CACHE_KEY, JSON.stringify(stored))

  c.clearCache()
  await c.runCheck({ force: false })
  const snap = c.getSnapshot()
  assert.equal(snap.checkedByNative, false)
  assert.equal(fake.calls.listVersions.length, 6, 'stale-DSH native results fall back to fresh npm queries')
  assert.equal(snap.cachePersisted, true)
  dispose()
})

test('the pre-update check blocks unreachable plugins until the user force-authorises the update', async () => {
  const { fetchImpl } = preflightFetch(() => ({
    ok: true,
    checkedAt: Date.now(),
    problems: [remoteProblem()],
    unreachable: 1,
  }))
  const { internals: c } = loadClient({ fetchImpl })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  const beforeStart = c.getSnapshot()
  assert.equal(beforeStart.phase, 'confirm')
  assert.equal(beforeStart.preflight.status, 'loading')
  const pendingStart = findNodes(c.DialogFooter({ snap: beforeStart }), node => node.type === 'button' && nodeText(node).startsWith('确认更新'))
  assert.equal(pendingStart.length, 1)
  assert.equal(pendingStart[0].props.disabled, true, 'start is disabled while the pre-update check is still running')

  await c.startUpdates()
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'confirm', 'starting waits for the check and stays blocked')
  assert.equal(snap.preflight.status, 'ready')
  assert.equal(snap.preflight.report.unreachable, 1)
  assert.equal(fake.calls.updates.length, 0, 'no plugin is updated while an unreachable plugin is present')

  c.setForceAuthorized(true)
  assert.equal(c.getSnapshot().forceAuthorized, true)
  await c.startUpdates()
  snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(fake.calls.updates.length, 3, 'force authorisation lets the update proceed')
  assert.equal(snap.results.every(result => result.status === 'success'), true)
  c.clearCache()
})

test('the pre-update check can be re-run manually and clears the block once the plugin is reachable', async () => {
  const probe = preflightFetch(call => ({
    ok: true,
    checkedAt: Date.now(),
    problems: [call === 1 ? remoteProblem() : remoteProblem({ reachable: true, status: 200, error: null, timeout: false })],
    unreachable: call === 1 ? 1 : 0,
  }))
  const { internals: c } = loadClient({ fetchImpl: probe.fetchImpl })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  assert.equal(probe.callCount(), 1)
  assert.equal(c.getSnapshot().preflight.report.unreachable, 1)
  await c.startUpdates()
  assert.equal(c.getSnapshot().phase, 'confirm')
  assert.equal(fake.calls.updates.length, 0)

  const rechecked = c.recheckPreflight()
  assert.equal(c.getSnapshot().preflight.status, 'loading', 'the manual recheck enters the loading state right away')
  await rechecked
  const snap = c.getSnapshot()
  assert.equal(probe.callCount(), 2, 'the manual recheck probes the host again')
  assert.equal(snap.preflight.status, 'ready')
  assert.equal(snap.preflight.report.unreachable, 0)
  assert.equal(snap.preflight.report.problems[0].reachable, true)
  await c.startUpdates()
  assert.equal(c.getSnapshot().phase, 'done')
  assert.equal(fake.calls.updates.length, 3)
  c.clearCache()
})

test('an unavailable pre-update check degrades to a warning and does not block updates', async () => {
  const { internals: c } = loadClient({ fetchImpl: async () => { throw new Error('host offline') } })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await c.startUpdates()
  const snap = c.getSnapshot()
  assert.equal(snap.preflight.status, 'unavailable')
  assert.match(snap.preflight.error, /host offline/)
  assert.equal(snap.phase, 'done')
  assert.equal(fake.calls.updates.length, 3)
  c.clearCache()
})

test('a per-plugin timeout cancels the stuck update, reports an error and continues with the next plugin', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const cancels = []
  const deferred = updateBundleRemote(fake, {
    pending: ['alpha'],
    cancels,
    onCancel: (requestId, pending) => {
      failureValue('alpha', pending, 'cancelled')
      return { ok: true, value: { status: 'cancelled' } }
    },
  })
  c.runtime.remote = fake.remote
  c.runtime.updateTimeoutMs = 30
  c.runtime.cancelGraceMs = 200
  await c.runCheck({ force: false })
  c.requestConfirm()
  await c.startUpdates()
  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.deepEqual(plain(fake.calls.updates.map(call => call.name)), ['alpha', 'zeta', PLUGIN_ID])
  assert.deepEqual(plain(snap.results.map(result => result.status)), ['failed', 'success', 'success'])
  const alpha = snap.results[0]
  assert.equal(alpha.code, 'timeout')
  assert.equal(alpha.timedOut, true)
  assert.match(alpha.message, /更新超时/)
  assert.equal(cancels.length, 1)
  assert.equal(cancels[0], fake.calls.updates[0].options.requestId, 'the cancel request uses the id of the in-flight attempt')
  assert.deepEqual(plain(alpha.pendingBuilds), [])
  assert.equal(c.isRetryableFailure(alpha), true)
  assert.equal(deferred.has('alpha'), true)
  c.clearCache()
})

test('a plugin that ignores cancellation is abandoned after the grace period and the next plugin still runs', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const cancels = []
  updateBundleRemote(fake, {
    pending: ['alpha'],
    cancels,
    onCancel: () => ({ ok: true, value: { status: 'too-late' } }),
  })
  c.runtime.remote = fake.remote
  c.runtime.updateTimeoutMs = 20
  c.runtime.cancelGraceMs = 25
  await c.runCheck({ force: false })
  c.requestConfirm()
  await c.startUpdates()
  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.deepEqual(plain(fake.calls.updates.map(call => call.name)), ['alpha', 'zeta', PLUGIN_ID])
  assert.equal(cancels.length, 1)
  const alpha = snap.results[0]
  assert.equal(alpha.status, 'failed')
  assert.equal(alpha.code, 'timeout')
  assert.equal(alpha.detached, true)
  assert.match(alpha.message, /更新超时/)
  assert.match(alpha.message, /后台完成/)
  assert.deepEqual(plain(snap.results.slice(1).map(result => result.status)), ['success', 'success'])
  c.clearCache()
})

test('a plugin that finishes after the timeout is reported with its real outcome and a note', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const cancels = []
  updateBundleRemote(fake, {
    pending: ['alpha'],
    cancels,
    onCancel: (requestId, pending) => {
      pending.get('alpha')({ ok: true, value: { step: 'install', result: { application: 'applied', version: '2.1.0' } } })
      return { ok: true, value: { status: 'too-late' } }
    },
  })
  c.runtime.remote = fake.remote
  c.runtime.updateTimeoutMs = 25
  c.runtime.cancelGraceMs = 200
  await c.runCheck({ force: false })
  c.requestConfirm()
  await c.startUpdates()
  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(fake.calls.updates.length, 3)
  assert.equal(snap.results[0].status, 'success')
  assert.equal(snap.results[0].message, '宿主在取消请求后仍完成了该插件的更新。')
  assert.deepEqual(plain(snap.results.map(result => result.status)), ['success', 'success', 'success'])
  assert.equal(cancels.length, 1)
  c.clearCache()
})

test('skipping the current plugin asks for confirmation, cancels it and continues with the next plugin', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const cancels = []
  const deferred = updateBundleRemote(fake, {
    pending: ['alpha'],
    cancels,
    onCancel: (requestId, pending) => {
      failureValue('alpha', pending, 'cancelled')
      return { ok: true, value: { status: 'cancelled' } }
    },
  })
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  const running = c.startUpdates()
  await flush()
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'updating')
  assert.equal(snap.currentName, 'alpha')
  assert.equal(fake.calls.updates.length, 1)

  c.requestSkipCurrent()
  snap = c.getSnapshot()
  assert.equal(snap.confirmControl, 'skip')
  assert.equal(fake.calls.updates.length, 1, 'nothing is cancelled before the user confirms the warning')
  assert.equal(cancels.length, 0)
  c.dismissControlWarning()
  assert.equal(c.getSnapshot().confirmControl, null)
  assert.equal(cancels.length, 0)

  c.requestSkipCurrent()
  c.confirmSkipCurrent()
  await running
  snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(cancels.length, 1)
  assert.equal(cancels[0], fake.calls.updates[0].options.requestId)
  assert.deepEqual(plain(fake.calls.updates.map(call => call.name)), ['alpha', 'zeta', PLUGIN_ID], 'the next plugin still runs after a skip')
  assert.deepEqual(plain(snap.results.map(result => result.status)), ['skipped', 'success', 'success'])
  assert.equal(snap.results[0].detached, false)
  assert.equal(snap.skippedCount, 1)
  assert.equal(c.isRetryableFailure(snap.results[0]), false, 'a skipped plugin is not offered as a failed retry')
  const tree = c.DoneView({ snap })
  assert.match(nodeText(tree), /成功 2 项，需要重启生效 0 项，失败 0 项，跳过或未执行 1 项/)
  assert.equal(findNodes(tree, node => node.props?.['data-plugin-result'] === 'skipped').length, 1)
  assert.equal(deferred.has('alpha'), true)
  c.clearCache()
})

test('stopping all updates asks for confirmation and does not start the remaining plugins', async () => {
  const { internals: c } = loadClient()
  const fake = sampleRemote()
  const cancels = []
  updateBundleRemote(fake, {
    pending: ['alpha'],
    cancels,
    onCancel: (requestId, pending) => {
      failureValue('alpha', pending, 'cancelled')
      return { ok: true, value: { status: 'cancelled' } }
    },
  })
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  const running = c.startUpdates()
  await flush()
  assert.equal(c.getSnapshot().currentName, 'alpha')
  c.requestStopAll()
  let snap = c.getSnapshot()
  assert.equal(snap.confirmControl, 'stop')
  assert.equal(fake.calls.updates.length, 1)
  assert.equal(cancels.length, 0)
  c.confirmStopAll()
  await running
  snap = c.getSnapshot()
  assert.equal(snap.phase, 'done')
  assert.equal(fake.calls.updates.length, 1, 'no further plugin is updated after stopping all')
  assert.equal(cancels.length, 1)
  assert.equal(cancels[0], fake.calls.updates[0].options.requestId)
  assert.deepEqual(plain(snap.results.map(result => result.status)), ['stopped'])
  assert.equal(snap.results[0].detached, false)
  assert.equal(snap.runDone, 1)
  assert.equal(snap.skippedCount, 3, 'the stopped plugin and the two remaining plugins are counted as not updated')
  const tree = c.DoneView({ snap })
  assert.match(nodeText(tree), /成功 0 项，需要重启生效 0 项，失败 0 项，跳过或未执行 3 项/)
  assert.equal(findNodes(tree, node => node.props?.['data-plugin-result'] === 'stopped').length, 1)
  c.clearCache()
})

test('the updating view shows a timeout countdown, skip/stop controls and their warnings', () => {
  const { internals: c } = loadClient()
  const base = {
    ...c.getSnapshot(),
    phase: 'updating',
    currentName: 'alpha',
    currentTarget: '2.1.0',
    runPlan: [{ name: 'alpha' }, { name: 'zeta' }],
    runDone: 0,
    currentStartedAt: Date.now(),
    runTimeoutMs: 180000,
    controlBusy: false,
    confirmControl: null,
  }
  const counting = c.UpdatingView({ snap: base })
  const timer = findNodes(counting, node => node.props?.role === 'timer')[0]
  assert.ok(timer)
  assert.equal(timer.props['data-timeout-state'], 'counting')
  assert.match(nodeText(timer), /单插件超时倒计时 03:00/)
  assert.equal(buttonWithText(counting, '跳过当前插件').props.disabled, false)
  assert.equal(buttonWithText(counting, '停止全部更新').props.disabled, false)

  const skipWarning = c.UpdatingView({ snap: { ...base, confirmControl: 'skip' } })
  const skipBox = findNodes(skipWarning, node => node.props?.['data-control-warning'] === 'skip')[0]
  assert.ok(skipBox)
  assert.match(nodeText(skipBox), /跳过当前插件？/)
  assert.match(nodeText(skipBox), /仍可能在后台完成/)
  assert.ok(buttonWithText(skipWarning, '确认跳过当前插件'))
  assert.ok(buttonWithText(skipWarning, '继续更新'))
  assert.equal(buttonWithText(skipWarning, '跳过当前插件').props.disabled, true, 'the controls lock while a warning is open')

  const stopWarning = c.UpdatingView({ snap: { ...base, confirmControl: 'stop' } })
  const stopBox = findNodes(stopWarning, node => node.props?.['data-control-warning'] === 'stop')[0]
  assert.ok(stopBox)
  assert.match(nodeText(stopBox), /停止全部更新？/)
  assert.match(nodeText(stopBox), /请稍后到插件列表确认它的状态/)
  assert.ok(buttonWithText(stopWarning, '确认停止全部更新'))
  assert.equal(buttonWithText(stopWarning, '停止全部更新').props.disabled, true)

  const expiring = c.UpdatingView({ snap: { ...base, currentStartedAt: Date.now() - 170000 } })
  const lowTimer = findNodes(expiring, node => node.props?.role === 'timer')[0]
  assert.equal(lowTimer.props['data-timeout-state'], 'counting')
  assert.equal(lowTimer.props.className.includes('dbpu-timeout-low'), true)

  const expired = c.UpdatingView({ snap: { ...base, currentStartedAt: Date.now() - 181000 } })
  const expiredTimer = findNodes(expired, node => node.props?.role === 'timer')[0]
  assert.equal(expiredTimer.props['data-timeout-state'], 'expired')
  assert.match(nodeText(expiredTimer), /已超过单插件更新时限/)

  const cancelling = c.UpdatingView({ snap: { ...base, controlBusy: true } })
  const busyTimer = findNodes(cancelling, node => node.props?.role === 'timer')[0]
  assert.equal(busyTimer.props['data-timeout-state'], 'cancelling')
  assert.match(nodeText(busyTimer), /正在请求宿主取消当前插件/)
  assert.equal(buttonWithText(cancelling, '跳过当前插件').props.disabled, true)

  assert.equal(c.formatCountdown(0), '00:00')
  assert.equal(c.formatCountdown(61000), '01:01')
  assert.equal(c.formatCountdown(180000), '03:00')
})

test('the confirmation view shows the preflight report and only enables starting after force authorisation', async () => {
  const { fetchImpl } = preflightFetch(() => ({
    ok: true,
    checkedAt: Date.now(),
    problems: [remoteProblem()],
    unreachable: 1,
  }))
  const { internals: c } = loadClient({ fetchImpl })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'confirm')
  assert.equal(snap.preflight.status, 'ready')
  const planCount = c.buildPlan(snap.rows).length
  assert.equal(planCount, 3)
  assert.equal(buttonWithText(c.DialogFooter({ snap }), `确认更新 ${planCount} 项`).props.disabled, true, 'starting is disabled while an unreachable plugin blocks')

  const confirm = c.ConfirmView({ snap })
  const panel = findNodes(confirm, node => node.props?.['data-preflight-state'] === 'blocked')[0]
  assert.ok(panel)
  assert.match(nodeText(panel), /检测到 1 个插件依赖使用远程下载地址（GitHub 或 URL），其中 1 个当前无法访问/)
  const item = findNodes(panel, node => node.props?.['data-preflight-plugin'] === 'dsh-continuous-mode')[0]
  assert.ok(item)
  assert.equal(item.props['data-preflight-reachable'], 'false')
  assert.match(nodeText(item), /无法访问/)
  assert.match(nodeText(panel), /因此已暂停更新/)
  assert.doesNotMatch(nodeText(panel), /问题插件|强制授权/)
  assert.ok(buttonWithText(panel, '重新检查'))
  const checkbox = findNodes(panel, node => node.type === 'input' && node.props.type === 'checkbox')[0]
  assert.equal(checkbox.props.checked, false)

  c.setForceAuthorized(true)
  snap = c.getSnapshot()
  assert.equal(snap.forceAuthorized, true)
  const authorised = c.ConfirmView({ snap })
  const checkboxAfter = findNodes(authorised, node => node.type === 'input' && node.props.type === 'checkbox')[0]
  assert.equal(checkboxAfter.props.checked, true)
  assert.match(nodeText(authorised), /无法访问的依赖不在本次更新列表中/)
  assert.match(nodeText(authorised), /仍要继续更新已选中的插件/)
  assert.doesNotMatch(nodeText(authorised), /问题插件|强制授权/)
  assert.equal(buttonWithText(c.DialogFooter({ snap }), `确认更新 ${planCount} 项`).props.disabled, false, 'explicit risk confirmation enables the start button')
})

test('ensureCss refreshes an existing stylesheet after an in-place plugin upgrade', () => {
  const existing = {
    textContent: '/* old 0.3.2 styles */',
    setAttribute() { throw new Error('an existing style element must not be recreated') },
  }
  const appended = []
  const created = []
  const document = {
    querySelector(selector) {
      return selector === `style[data-plugin-css="${PLUGIN_ID}"]` ? existing : null
    },
    createElement(tag) {
      created.push(tag)
      return { textContent: '', setAttribute() {} }
    },
    head: { appendChild(node) { appended.push(node) } },
  }
  const { internals: c } = loadClient({ document })
  c.ensureCss()
  assert.match(existing.textContent, /\.dbpu-preflight-item/)
  assert.match(existing.textContent, /\.dbpu-update-controls/)
  assert.match(existing.textContent, /\.dbpu-timeout/)
  assert.equal(appended.length, 0)
  assert.equal(created.length, 0)
})

test('preflight marks dependencies checked via proxy and lets proxy-reachable dependencies proceed', async () => {
  const viaProxyReachable = remoteProblem({ reachable: true, status: 200, error: null, timeout: false, via: 'proxy' })
  const viaProxyUnreachable = remoteProblem({
    name: 'dsh-power-menu',
    spec: 'github:xichen-62/dsh-power-menu#v0.1.23',
    target: 'https://github.com/xichen-62/dsh-power-menu',
    host: 'github.com',
    via: 'proxy',
  })
  let report = {
    ok: true,
    checkedAt: Date.now(),
    problems: [viaProxyReachable, viaProxyUnreachable],
    unreachable: 1,
    // 宿主本应脱敏；客户端再做一次防御，绝不展示代理凭据。
    proxy: { source: 'windows-system', url: 'http://alice:proxysecret@127.0.0.1:31181' },
  }
  const { fetchImpl } = preflightFetch(() => report)
  const { internals: c } = loadClient({ fetchImpl })
  const fake = sampleRemote()
  c.runtime.remote = fake.remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  let snap = c.getSnapshot()
  assert.equal(snap.phase, 'confirm')
  assert.equal(snap.preflight.status, 'ready')
  assert.deepEqual(plain(snap.preflight.report.proxy), {
    source: 'windows-system',
    url: 'http://127.0.0.1:31181',
  })
  assert.equal(snap.preflight.report.problems[0].reachable, true)
  assert.equal(snap.preflight.report.problems[0].via, 'proxy')
  assert.equal(snap.preflight.report.unreachable, 1)

  const blockedPanel = c.ConfirmView({ snap })
  const blocked = findNodes(blockedPanel, node => node.props?.['data-preflight-state'] === 'blocked')[0]
  assert.ok(blocked)
  const proxyNote = findNodes(blocked, node => node.props?.['data-preflight-proxy'] !== undefined)[0]
  assert.ok(proxyNote)
  assert.equal(proxyNote.props['data-preflight-proxy'], 'http://127.0.0.1:31181')
  assert.match(nodeText(proxyNote), /连通性经 Windows 系统代理 http:\/\/127\.0\.0\.1:31181 检测。/)
  const blockedText = nodeText(blocked)
  assert.equal(blockedText.includes('alice'), false)
  assert.equal(blockedText.includes('proxysecret'), false)
  assert.match(blockedText, /检测到 2 个插件依赖使用远程下载地址（GitHub 或 URL），其中 1 个当前无法访问/)
  assert.match(blockedText, /经代理访问正常/)
  assert.match(blockedText, /经代理无法访问/)

  // 所有远程依赖都经代理可达时不需要风险确认，也不会阻断更新。
  report = {
    ok: true,
    checkedAt: Date.now(),
    problems: [viaProxyReachable],
    unreachable: 0,
    proxy: { source: 'environment', url: 'http://127.0.0.1:31181' },
  }
  c.recheckPreflight()
  await flush()
  snap = c.getSnapshot()
  assert.equal(snap.phase, 'confirm')
  assert.equal(snap.preflight.status, 'ready')
  assert.equal(snap.preflight.report.unreachable, 0)
  const okPanel = c.ConfirmView({ snap })
  const ok = findNodes(okPanel, node => node.props?.['data-preflight-state'] === 'ok')[0]
  assert.ok(ok)
  const okText = nodeText(ok)
  assert.match(okText, /经代理访问正常/)
  assert.match(okText, /检测到 1 个插件依赖使用远程下载地址（GitHub 或 URL），当前全部可以访问，可以开始更新。/)
  assert.match(okText, /为什么要做这项检查/)
  assert.match(okText, /即使当前检查通过，也建议先确认这些远程依赖可访问。/)
  assert.match(okText, /连通性经宿主环境变量代理 http:\/\/127\.0\.0\.1:31181 检测。/)
  assert.doesNotMatch(okText, /因此已暂停更新/)
  assert.equal(findNodes(ok, node => node.type === 'input' && node.props.type === 'checkbox').length, 0)
  const planCount = c.buildPlan(snap.rows).length
  assert.equal(buttonWithText(c.DialogFooter({ snap }), `确认更新 ${planCount} 项`).props.disabled, false)
})

test('a passing preflight check with no remote dependencies still explains why the check is done', async () => {
  const { fetchImpl } = preflightFetch(() => ({
    ok: true,
    checkedAt: Date.now(),
    problems: [],
    unreachable: 0,
  }))
  const { internals: c } = loadClient({ fetchImpl })
  c.runtime.remote = sampleRemote().remote
  await c.runCheck({ force: false })
  c.requestConfirm()
  await flush()
  const snap = c.getSnapshot()
  assert.equal(snap.phase, 'confirm')
  assert.equal(snap.preflight.status, 'ready')
  const panel = c.ConfirmView({ snap })
  const clean = findNodes(panel, node => node.props?.['data-preflight-state'] === 'clean')[0]
  assert.ok(clean)
  const text = nodeText(clean)
  assert.match(text, /未发现需要从远程地址下载的插件依赖，可以开始更新。/)
  assert.match(text, /为什么要做这项检查/)
  assert.match(text, /即使当前检查通过，也建议先确认这些远程依赖可访问。/)
  assert.equal(findNodes(clean, node => node.props?.['data-preflight-plugin'] !== undefined).length, 0)
})
