// 「批量升级插件」组件入口：复用宿主端的更新说明服务，同时用独立子路径
// 暴露组件元数据，让组件名与整个插件的显示名可以分别设置。
export { name, inject, apply, createHandler } from './index.js'
export { default } from './index.js'
