// 侧栏插件开关组件：浏览器端开关的挂载受本组件条目启用状态控制；此宿主占位
// 入口让该功能作为独立组件出现在 DSH 的「我的」与组件管理中，可以单独启停。
export const name = 'better-plugin-management-sidebar-switch'
export const inject = []

export function apply(ctx) {
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {}, 'better-plugin-management sidebar switches')
  }
}

export default { name, inject, apply }
