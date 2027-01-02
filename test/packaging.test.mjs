// 包级展示契约：整个插件与三个内置组件必须保留各自独立的显示名称与启停入口。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ROOT = new URL('../', import.meta.url)
const readText = (path) => readFileSync(new URL(path, ROOT), 'utf8')
const readJson = (path) => JSON.parse(readText(path))

const pkg = readJson('package.json')

test('插件整体名称与三个组件名称分别本地化', () => {
  assert.equal(pkg.name, 'dsh-better-plugin-management')
  assert.equal(readJson('locale/zh.json').meta.title, '插件管理增强')
  assert.equal(readJson('locale/en.json').meta.title, 'Better Plugin Management')
  assert.equal(readJson('locale-refresh/zh.json').meta.title, '刷新优化')
  assert.equal(readJson('locale-refresh/en.json').meta.title, 'Refresh Optimization')
  assert.equal(readJson('locale-switch/zh.json').meta.title, '侧栏插件开关')
  assert.equal(readJson('locale-switch/en.json').meta.title, 'Sidebar Plugin Switches')
  assert.match(readJson('locale-switch/zh.json').meta.description, /自动电脑操作/)
  assert.match(readJson('locale-switch/zh.json').meta.description, /实验性插件/)
})

test('第一组件保留包根入口，原生浏览器客户端才能挂载', () => {
  assert.equal(pkg.exports['.'], './lib/index.js')
  assert.equal(pkg.exports['./client'], './lib/client.js')
  assert.equal(pkg.main, 'lib/index.js')
  assert.equal(pkg.dsh.client.platform, 'web')
  assert.equal(pkg.exports['./batch-plugin-upgrade'], undefined)
  assert.ok(pkg.files.includes('lib'))
  assert.ok(pkg.files.includes('locale'))
  assert.ok(!pkg.files.includes('locale-batch-upgrade'))
  assert.equal(pkg.exports['./refresh-optimization'], './lib/refresh-optimization.js')
  assert.equal(pkg.exports['./sidebar-switch'], './lib/sidebar-switch.js')
  assert.equal(pkg.exports['./sidebar-switch/locale/*.json'], './locale-switch/*.json')
  assert.equal(pkg.exports['./sidebar-switch/icon'], './icon.svg')
  assert.ok(pkg.files.includes('locale-refresh'))
  assert.ok(pkg.files.includes('locale-switch'))
})

test('Cordis 行保留稳定 id，第一组件留在包根而第二、第三组件使用独立子路径', () => {
  const patch = readText('cordis.patch.yml')
  assert.match(
    patch,
    /- id: better-plugin-management\s+name: 'dsh-better-plugin-management'/,
  )
  assert.match(
    patch,
    /- id: better-plugin-management-refresh\s+name: 'dsh-better-plugin-management\/refresh-optimization'/,
  )
  assert.match(
    patch,
    /- id: better-plugin-management-sidebar-switch\s+name: 'dsh-better-plugin-management\/sidebar-switch'/,
  )
  assert.doesNotMatch(patch, /batch-plugin-upgrade/)
  assert.equal((patch.match(/^\s*- id: better-plugin-management/gm) ?? []).length, 3)
})

test('浏览器客户端自带第一组件的双语名称与说明', () => {
  const source = readText('lib/client.js')
  assert.match(source, /title: \{ zh: '批量升级插件', en: 'Batch Plugin Upgrade' \}/)
  assert.match(source, /function presentRootComponent\(bundle\)/)
  assert.match(source, /row\.moduleName !== PLUGIN_ID && row\.rowId !== 'better-plugin-management'/)
})

test('侧栏插件开关拥有独立宿主组件，可作为有效 Cordis effect 安装和卸载', async () => {
  const component = await import('../lib/sidebar-switch.js')
  assert.equal(component.name, 'better-plugin-management-sidebar-switch')
  assert.deepEqual([...component.inject], [])
  assert.equal(typeof component.apply, 'function')
  assert.equal(component.default.name, component.name)
  assert.equal(component.default.apply, component.apply)
  assert.equal(component.apply({}), undefined, '没有 ctx.effect 时也必须只返回空值')

  const effects = []
  const ctx = {
    effect(callback, label) {
      effects.push({ callback, label })
    },
  }
  assert.equal(component.apply(ctx), undefined)
  assert.equal(effects.length, 1)
  assert.equal(typeof effects[0].callback, 'function')
  const cleanup = effects[0].callback()
  assert.equal(typeof cleanup, 'function')
  assert.doesNotThrow(() => cleanup())
  assert.equal(readText('lib/sidebar-switch.js').includes('sidebar-switch'), true)
})
