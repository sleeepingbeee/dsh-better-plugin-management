// 包级展示契约：整个插件与两个内置组件必须保留各自独立的显示名称。
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

const ROOT = new URL('../', import.meta.url)
const readText = (path) => readFileSync(new URL(path, ROOT), 'utf8')
const readJson = (path) => JSON.parse(readText(path))

const pkg = readJson('package.json')

test('插件整体名称与第一个组件名称分别本地化', () => {
  assert.equal(pkg.name, 'dsh-better-plugin-management')
  assert.equal(readJson('locale/zh.json').meta.title, '插件管理增强')
  assert.equal(readJson('locale/en.json').meta.title, 'Better Plugin Management')
  assert.equal(readJson('locale-batch-upgrade/zh.json').meta.title, '批量升级插件')
  assert.equal(readJson('locale-batch-upgrade/en.json').meta.title, 'Batch Plugin Upgrade')
  assert.equal(readJson('locale-refresh/zh.json').meta.title, '刷新优化')
  assert.equal(readJson('locale-refresh/en.json').meta.title, 'Refresh Optimization')
})

test('第一组件使用独立子路径，包导出与发布文件清单均包含其元数据', () => {
  assert.equal(pkg.exports['./batch-plugin-upgrade'], './lib/batch-upgrade.js')
  assert.equal(
    pkg.exports['./batch-plugin-upgrade/locale/*.json'],
    './locale-batch-upgrade/*.json',
  )
  assert.equal(pkg.exports['./batch-plugin-upgrade/icon'], './icon.svg')
  assert.ok(pkg.files.includes('lib'))
  assert.ok(pkg.files.includes('locale'))
  assert.ok(pkg.files.includes('locale-batch-upgrade'))
})

test('Cordis 行保留稳定 id，第一组件改从独立子路径挂载', () => {
  const patch = readText('cordis.patch.yml')
  assert.match(
    patch,
    /- id: better-plugin-management\s+name: 'dsh-better-plugin-management\/batch-plugin-upgrade'/,
  )
  assert.match(
    patch,
    /- id: better-plugin-management-refresh\s+name: 'dsh-better-plugin-management\/refresh-optimization'/,
  )
  assert.doesNotMatch(patch, /name: 'dsh-better-plugin-management'\s/)
})

test('第一组件子路径入口继续提供宿主更新说明服务', async () => {
  const [rootEntry, batchEntry] = await Promise.all([
    import('../lib/index.js'),
    import('../lib/batch-upgrade.js'),
  ])
  assert.equal(typeof batchEntry.apply, 'function')
  assert.equal(typeof batchEntry.createHandler, 'function')
  assert.deepEqual(batchEntry.inject, ['webServer'])
  assert.equal(batchEntry.default.apply, rootEntry.default.apply)
  assert.equal(batchEntry.default.name, rootEntry.name)
})
