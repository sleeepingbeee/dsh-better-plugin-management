// 刷新优化组件：浏览器端桥接由同包的客户端模块安装；此宿主条目让该功能
// 作为独立组件出现在 DSH 的「我的」与组件管理中，可以单独启用或停用。
export const name = 'better-plugin-management-refresh'
export const inject = []

export function apply(ctx) {
  if (typeof ctx?.effect === 'function') {
    ctx.effect(() => () => {}, 'better-plugin-management refresh optimization')
  }
}

export default { name, inject, apply }
