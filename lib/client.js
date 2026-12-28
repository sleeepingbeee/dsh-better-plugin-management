/* dsh-better-plugin-management — browser client (zero build step).
 * The native Plugins toolbar has no slot for a leading action, so the trigger is
 * attached to [data-plugin-toolbar] and the dialog lives in shell.overlay.
 * All DSH calls go through the native, already-registered pluginManager Remote.
 */
window.__ModuleLoader__.load({
  id: 'dsh-better-plugin-management',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useCallback, useEffect, useRef, useState, useSyncExternalStore } = React

    const PLUGIN_ID = 'dsh-better-plugin-management'
    const API_BASE = '/api/dsh-better-plugin-management'
    const CACHE_KEY = 'dsh-better-plugin-management:last-check:v2'
    const NATIVE_CACHE_KEY = 'dsh-better-plugin-management:native-results:v1'
    const NATIVE_CACHE_SCHEMA = 1
    const REFRESH_MODULE = `${PLUGIN_ID}/refresh-optimization`
    // 原生把包根客户端行与包级元数据绑定在同一份 locale 上。客户端注入时只改写
    // listBundles 返回的第一组件行标题，让插件名与组件名能够分别本地化。
    const BATCH_COMPONENT_META = {
      title: { zh: '批量升级插件', en: 'Batch Plugin Upgrade' },
      description: {
        zh: '通过“批量更新插件”按钮检查并更新第三方 npm 插件和可独立升级的官方插件。10 分钟内可复用本插件或 DSH 原生扫描的版本检查结果，支持选择版本、风险提示、更新说明与顺序批量更新。',
        en: 'Checks and updates third-party npm plugins and independently updatable official plugins through the Batch Update Plugins button. Version checks from this component or the DSH native scan can be reused for 10 minutes, with version selection, risk hints, release notes and sequential batch updates.',
      },
    }
    const CHECK_TTL_MS = 10 * 60 * 1000
    // v2 adds official catalog plugins (their matching target and enabled state).
    const CACHE_SCHEMA = 2

    const CSS = `
/* Toolbar trigger: same visual language and height as the native toolbar buttons. */
.dbpu-trigger {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  flex: none;
  height: 32px;
  padding: 0 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, border-color 120ms ease;
}
.dbpu-trigger:hover {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  border-color: var(--dsw-alias-border-l3, #afb8c1);
}
.dbpu-trigger:focus-visible,
.dbpu-btn:focus-visible,
.dbpu-select:focus-visible,
.dbpu-close:focus-visible,
.dbpu-check input:focus-visible,
.dbpu-link:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary, #4d6bfe);
  outline-offset: 2px;
}
.dbpu-trigger svg { flex: none; }

/* Dialog */
.dbpu-overlay {
  position: fixed;
  inset: 0;
  z-index: 1000;
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 24px;
  background: rgba(0, 0, 0, 0.46);
  font-family: inherit;
  color-scheme: light dark;
}
.dbpu-dialog,
.dbpu-dialog * { box-sizing: border-box; }
.dbpu-dialog {
  width: min(940px, 100%);
  max-height: min(88vh, 900px);
  display: flex;
  flex-direction: column;
  overflow: hidden;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 16px;
  background: var(--dsw-alias-bg-overlay, var(--dsw-alias-bg-layer-2, #ffffff));
  color: var(--dsw-alias-label-primary, #1f2328);
  box-shadow: 0 24px 72px rgba(0, 0, 0, 0.34);
  font-size: 13px;
  line-height: 1.5;
  outline: none;
}
.dbpu-header {
  flex: none;
  display: flex;
  align-items: flex-start;
  gap: 16px;
  padding: 20px 24px 14px;
  border-bottom: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
}
.dbpu-header-text { flex: 1 1 auto; min-width: 0; }
.dbpu-title {
  margin: 0;
  font-size: 17px;
  font-weight: 650;
  line-height: 1.4;
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dbpu-subtitle {
  margin: 3px 0 0;
  font-size: 12px;
  line-height: 1.5;
  color: var(--dsw-alias-label-secondary, #57606a);
}
.dbpu-close {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 30px;
  height: 30px;
  padding: 0;
  border: 0;
  border-radius: 8px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #57606a);
  cursor: pointer;
}
.dbpu-close:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dbpu-close:disabled { opacity: 0.35; cursor: not-allowed; }
.dbpu-body {
  flex: 1 1 auto;
  min-height: 0;
  overflow-y: auto;
  padding: 16px 24px 18px;
  background: var(--dsw-alias-bg-layer-1, var(--dsw-alias-bg-base, #ffffff));
}
.dbpu-footer {
  flex: none;
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 10px 16px;
  padding: 14px 24px;
  border-top: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
}
.dbpu-footer-right { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; margin-left: auto; }
.dbpu-footer-left { font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); min-width: 0; }

/* Buttons */
.dbpu-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 6px;
  height: 32px;
  padding: 0 14px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: var(--dsw-radius-md, 8px);
  background: var(--dsw-alias-bg-layer-1, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 13px;
  font-weight: 500;
  line-height: 20px;
  white-space: nowrap;
  cursor: pointer;
  transition: background-color 120ms ease, filter 120ms ease, border-color 120ms ease;
}
.dbpu-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover, rgba(128, 128, 128, 0.12));
  border-color: var(--dsw-alias-border-l3, #afb8c1);
}
.dbpu-btn:disabled { opacity: 0.48; cursor: not-allowed; }
.dbpu-btn-primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4d6bfe));
  color: var(--dsw-alias-label-primary-foreground, #ffffff);
}
.dbpu-btn-primary:hover:not(:disabled) {
  filter: brightness(1.06);
  background: var(--dsw-alias-button-primary-fill, var(--dsw-alias-brand-primary, #4d6bfe));
  border-color: transparent;
}
.dbpu-btn-danger {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 45%, transparent);
  color: var(--dsw-alias-state-error-primary, #cf222e);
  background: transparent;
}
.dbpu-btn-danger:hover:not(:disabled) {
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 10%, transparent);
  border-color: var(--dsw-alias-state-error-primary, #cf222e);
}
.dbpu-btn-sm { height: 28px; padding: 0 10px; font-size: 12px; }
.dbpu-link {
  color: var(--dsw-alias-link, #0969da);
  text-decoration: none;
  cursor: pointer;
}
.dbpu-link:hover { text-decoration: underline; }

/* Progress and notices */
.dbpu-progress-wrap { display: flex; flex-direction: column; gap: 10px; padding: 18px 4px 8px; }
.dbpu-progress-label { font-size: 13px; font-weight: 550; overflow-wrap: anywhere; }
.dbpu-progress-hint { font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); line-height: 1.65; }
.dbpu-progress-track {
  height: 6px;
  width: 100%;
  overflow: hidden;
  border-radius: 999px;
  background: var(--dsw-alias-border-l1, #e5e7eb);
}
.dbpu-progress-bar {
  height: 100%;
  border-radius: 999px;
  background: var(--dsw-alias-brand-primary, #4d6bfe);
  transition: width 180ms ease;
}
.dbpu-notice {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 12px;
  margin: 0 0 12px;
  padding: 10px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
  font-size: 12.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.dbpu-notice-warn {
  border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #9a6700) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #9a6700) 8%, transparent);
  color: var(--dsw-alias-label-primary, #1f2328);
}
.dbpu-notice-danger {
  border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 35%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 8%, transparent);
}
.dbpu-notice-info {
  border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 32%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 7%, transparent);
}
.dbpu-notice-success {
  border-color: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1a7f37) 32%, transparent);
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1a7f37) 8%, transparent);
}
.dbpu-meta {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 12px;
  margin-bottom: 12px;
  font-size: 12px;
  color: var(--dsw-alias-label-secondary, #57606a);
}
.dbpu-meta-text { flex: 1 1 260px; min-width: 0; overflow-wrap: anywhere; }
.dbpu-summary {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 16px;
  margin-bottom: 10px;
}
.dbpu-summary-text { font-size: 13px; font-weight: 550; }
.dbpu-check {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 12.5px;
  cursor: pointer;
  user-select: none;
}
.dbpu-check input {
  width: 15px;
  height: 15px;
  margin: 0;
  accent-color: var(--dsw-alias-brand-primary, #4d6bfe);
  cursor: pointer;
}
.dbpu-check input:disabled { cursor: not-allowed; opacity: 0.5; }
.dbpu-empty {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 8px;
  padding: 42px 16px 36px;
  text-align: center;
}
.dbpu-empty-icon {
  display: flex;
  align-items: center;
  justify-content: center;
  width: 44px;
  height: 44px;
  border-radius: 50%;
  background: color-mix(in srgb, var(--dsw-alias-state-success-primary, #1a7f37) 12%, transparent);
  color: var(--dsw-alias-state-success-primary, #1a7f37);
}
.dbpu-empty-title { font-size: 15px; font-weight: 600; }
.dbpu-empty-desc { max-width: 520px; font-size: 12.5px; color: var(--dsw-alias-label-secondary, #57606a); line-height: 1.65; }

/* Plugin rows */
.dbpu-rows { display: flex; flex-direction: column; gap: 8px; }
.dbpu-row {
  padding: 11px 13px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
  transition: border-color 120ms ease;
}
.dbpu-row-selected { border-color: color-mix(in srgb, var(--dsw-alias-brand-primary, #4d6bfe) 55%, var(--dsw-alias-border-l2, #d0d7de)); }
.dbpu-row-failed { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 42%, var(--dsw-alias-border-l2, #d0d7de)); }
.dbpu-row-main { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.dbpu-row-pick {
  flex: 1 1 220px;
  min-width: 0;
  align-items: flex-start;
}
.dbpu-row-pick > input { flex: none; margin-top: 3px; }
.dbpu-row-pick .dbpu-row-name { flex: 1 1 auto; }
.dbpu-target {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  flex: 0 1 auto;
  min-width: 0;
}
.dbpu-target-caption {
  flex: none;
  font-size: 11.5px;
  color: var(--dsw-alias-label-secondary, #57606a);
  white-space: nowrap;
}
.dbpu-row-name {
  flex: 1 1 220px;
  min-width: 0;
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 5px 7px;
  font-size: 13px;
  font-weight: 600;
  overflow-wrap: anywhere;
}
.dbpu-row-package { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 600; }
.dbpu-row-controls { display: flex; align-items: center; flex-wrap: wrap; gap: 8px 10px; }
.dbpu-select {
  box-sizing: border-box;
  height: 32px;
  min-width: 160px;
  max-width: 100%;
  padding: 0 28px 0 10px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 12.5px;
  line-height: 30px;
  cursor: pointer;
}
.dbpu-select:disabled { opacity: 0.55; cursor: not-allowed; }
.dbpu-risks { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; align-items: center; }
.dbpu-risk-note { font-size: 11.5px; line-height: 1.55; color: var(--dsw-alias-label-secondary, #57606a); }
.dbpu-row-extra { margin-top: 6px; font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #6e7781); line-height: 1.55; overflow-wrap: anywhere; }
.dbpu-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 8px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-secondary, #57606a);
  font-size: 11px;
  font-weight: 500;
  line-height: 18px;
  white-space: nowrap;
}
.dbpu-chip-warn {
  color: var(--dsw-alias-state-warn-primary, #9a6700);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.dbpu-chip-danger {
  color: var(--dsw-alias-state-error-primary, #cf222e);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.dbpu-chip-success {
  color: var(--dsw-alias-state-success-primary, #1a7f37);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  background: color-mix(in srgb, currentColor 10%, transparent);
}
.dbpu-chip-info {
  color: var(--dsw-alias-brand-primary, #4d6bfe);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.dbpu-chip-self {
  color: var(--dsw-alias-brand-primary, #4d6bfe);
  border-color: color-mix(in srgb, currentColor 32%, transparent);
  background: color-mix(in srgb, currentColor 9%, transparent);
}
.dbpu-source-hint {
  margin-top: -2px;
  font-size: 11.5px;
  line-height: 1.6;
  color: var(--dsw-alias-label-secondary, #57606a);
}

/* Release notes */
.dbpu-release {
  margin-top: 10px;
  padding: 11px 12px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-1, #ffffff);
  font-size: 12.5px;
  line-height: 1.6;
  overflow-wrap: anywhere;
}
.dbpu-release-head { display: flex; align-items: flex-start; justify-content: space-between; flex-wrap: wrap; gap: 4px 12px; }
.dbpu-release-title { font-weight: 600; font-size: 12.5px; overflow-wrap: anywhere; }
.dbpu-release-time { font-size: 11.5px; color: var(--dsw-alias-label-tertiary, #6e7781); }
.dbpu-release-body {
  max-height: 260px;
  margin: 9px 0 0;
  padding: 10px 12px;
  overflow: auto;
  border: 1px solid var(--dsw-alias-border-l1, #e5e7eb);
  border-radius: 8px;
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
  color: var(--dsw-alias-label-primary, #1f2328);
  font: inherit;
  font-size: 12.5px;
  line-height: 1.65;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}
.dbpu-release-body:empty { display: none; }
.dbpu-release-links { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 14px; margin-top: 9px; font-size: 12px; }
.dbpu-release-muted { color: var(--dsw-alias-label-secondary, #57606a); }
.dbpu-release-empty { padding: 4px 0; }
.dbpu-release-error .dbpu-release-links { margin-top: 6px; }
.dbpu-release-actions { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 8px 12px; margin-top: 8px; }
.dbpu-release-error {
  padding: 8px 10px;
  border-radius: 8px;
  color: var(--dsw-alias-state-error-primary, #cf222e);
  background: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 8%, transparent);
  overflow-wrap: anywhere;
}

/* Confirm / results */
.dbpu-confirm-desc { margin: 0 0 12px; line-height: 1.7; }
.dbpu-plan { display: flex; flex-direction: column; gap: 6px; margin-bottom: 12px; }
.dbpu-plan-item {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 10px;
  padding: 8px 11px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 10px;
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
  font-size: 12.5px;
}
.dbpu-arrow { color: var(--dsw-alias-label-tertiary, #6e7781); }
.dbpu-result {
  padding: 11px 13px;
  border: 1px solid var(--dsw-alias-border-l2, #d0d7de);
  border-radius: 12px;
  background: var(--dsw-alias-bg-layer-2, #f6f8fa);
}
.dbpu-result-failed { border-color: color-mix(in srgb, var(--dsw-alias-state-error-primary, #cf222e) 42%, var(--dsw-alias-border-l2, #d0d7de)); }
.dbpu-result-restart { border-color: color-mix(in srgb, var(--dsw-alias-state-warn-primary, #9a6700) 42%, var(--dsw-alias-border-l2, #d0d7de)); }
.dbpu-result-head { display: flex; align-items: center; flex-wrap: wrap; gap: 7px 10px; }
.dbpu-result-name { font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-weight: 600; overflow-wrap: anywhere; }
.dbpu-result-version { font-size: 12px; color: var(--dsw-alias-label-secondary, #57606a); white-space: nowrap; }
.dbpu-result-status { margin-left: auto; }
.dbpu-result-message { margin-top: 6px; font-size: 12px; line-height: 1.65; color: var(--dsw-alias-label-secondary, #57606a); overflow-wrap: anywhere; white-space: pre-wrap; }
.dbpu-result-failed .dbpu-result-message { color: var(--dsw-alias-state-error-primary, #cf222e); }
.dbpu-result-actions { margin-top: 8px; }
.dbpu-failures { margin-top: 14px; }
.dbpu-failures-title { margin: 0 0 6px; font-size: 12.5px; font-weight: 600; color: var(--dsw-alias-state-error-primary, #cf222e); }
.dbpu-sr {
  position: absolute;
  width: 1px;
  height: 1px;
  padding: 0;
  margin: -1px;
  overflow: hidden;
  clip: rect(0, 0, 0, 0);
  white-space: nowrap;
  border: 0;
}
.dbpu-spinner {
  display: inline-block;
  width: 14px;
  height: 14px;
  border: 2px solid var(--dsw-alias-border-l2, #d0d7de);
  border-top-color: var(--dsw-alias-brand-primary, #4d6bfe);
  border-radius: 50%;
  animation: dbpu-spin 700ms linear infinite;
}
.dbpu-inline-spinner {
  width: 12px;
  height: 12px;
  margin-right: 6px;
  vertical-align: -1px;
  flex: none;
}
.dbpu-progress-label { display: flex; align-items: center; flex-wrap: wrap; }
@keyframes dbpu-spin { to { transform: rotate(360deg); } }

@media (max-width: 640px) {
  .dbpu-overlay { padding: 10px; }
  .dbpu-dialog { max-height: calc(100vh - 20px); border-radius: 12px; }
  .dbpu-header { padding: 14px 15px 11px; }
  .dbpu-body { padding: 12px 15px 14px; }
  .dbpu-footer { padding: 11px 15px; }
  .dbpu-row-name { flex-basis: 100%; }
  .dbpu-select { min-width: 0; flex: 1 1 150px; }
  .dbpu-result-status { margin-left: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .dbpu-trigger, .dbpu-btn, .dbpu-progress-bar, .dbpu-row { transition: none; }
  .dbpu-spinner { animation-duration: 1600ms; }
}
`

    /* ------------------------------------------------------------------ */
    /* Dictionary                                                          */
    /* ------------------------------------------------------------------ */

    const MESSAGES = {
      zh: {
        trigger: '批量更新插件',
        title: '批量更新插件',
        subtitle: '检查并更新第三方 DSH 插件和可独立升级的官方插件',
        close: '关闭',
        backgroundContinue: '在后台继续',
        checkingInventory: '正在读取已安装插件…',
        checkingVersions: '正在检查第 {current} / {total} 个插件：{name}',
        checkingHint: '检查 npm 安装的第三方插件和可独立升级的官方插件；Git、本地及随 DSH 内置的官方插件不单独列出。关闭窗口后检查会在后台继续。',
        checkedNow: '刚刚完成检查 · 10 分钟内再次打开将直接复用结果',
        checkedFromCache: '使用 {time} 的检查结果 · 10 分钟内有效',
        checkedFromNative: '已复用 DSH 原生检查结果（{time}，10 分钟内有效）',
        checkedPartial: '检查未全部完成，本次结果不计入 10 分钟缓存',
        recheck: '重新检查',
        cacheWriteWarning: '检查已完成，但无法写入本地缓存；下次打开将重新检查。',
        summary: '{upgradable} 个插件有可更新版本，已选 {selected} 个',
        selectAll: '全选（{count}）',
        selectPlugin: '选择 {name}',
        nothingToCheck: '没有可检查的插件',
        noUpgradable: '所有插件都是最新的',
        noUpgradableDesc: '已检查 {count} 个可独立更新的插件，没有发现可更新的版本。',
        noCandidates: '没有需要检查的第三方或可独立升级的官方插件。',
        checkFailedBanner: '有 {count} 个插件检查失败。本次检查不计入 10 分钟缓存，可重试失败项或先更新已成功检查的插件。',
        retryFailedChecks: '重试失败项（{count}）',
        failedChecksHeading: '检查失败',
        checkFailedLabel: '检查失败',
        problem_not_updatable: '该包不支持从注册表更新',
        problem_not_found: '注册表中找不到该包',
        problem_network: '访问注册表失败',
        problem_unknown: '未知错误',
        installedVersion: '已安装 {version}',
        selfBadge: '本插件',
        officialBadge: '官方插件',
        officialTargetBadge: '官方配套版本',
        officialHint: '官方连接器按 npm 上高于当前版本的发布更新；目录配套的官方插件按当前 DSH 提供的目标更新。随安装包内置、不能独立升级的官方插件随 DSH 升级，不单独列出。',
        updateTo: '更新目标',
        prerelease: '预发布',
        deprecated: '已弃用',
        incompatible: '不兼容',
        notBundle: '非插件包',
        stable: '稳定版',
        riskyUnselected: '没有无风险的新版本，已默认取消勾选；请确认风险后手动勾选。',
        nonBundleNoTarget: '只有不可作为插件安装的版本，无法批量更新。',
        deprecatedDetail: '该版本已被标记为弃用。',
        incompatibleDetail: '该版本与当前 DSH 运行环境不兼容，更新可能被原生管理器拒绝。',
        notBundleDetail: '该版本不是 DSH 插件包，不能作为更新目标。',
        versionsOmitted: '另有 {count} 个更高的旧版本未在列表中显示（原生接口单次最多返回 20 个版本）。',
        releaseButton: '更新内容',
        releaseCollapse: '收起内容',
        releaseLoading: '正在获取更新说明…',
        releaseRetry: '重试',
        releaseError: '获取更新说明失败：{message}',
        releaseEmpty: '该版本没有填写更新说明。',
        releaseTruncated: '更新说明较长，上方仅显示了开头部分；完整内容请到 GitHub 查看。',
        releasePublished: '{date} 发布',
        releaseGithubLink: '在 GitHub 查看本次发布',
        releaseFallback: '未能获取 GitHub Release 更新说明（{reason}）。可前往以下页面查看该版本：',
        reason_no_repository: 'npm 包没有声明仓库',
        reason_not_github: '仓库不在 GitHub',
        reason_registry_error: '读取 npm 信息失败',
        reason_no_release: 'GitHub 上没有找到对应版本的 Release',
        reason_rate_limited: 'GitHub API 请求频率受限',
        reason_github_unauthorized: 'GitHub 访问凭证无效',
        reason_github_error: 'GitHub API 请求失败',
        reason_timeout: '请求超时',
        linkNpm: '查看 npm 版本页',
        linkRepository: '查看 GitHub 仓库',
        linkReleases: '查看全部 Releases',
        footerClose: '关闭',
        updateSelected: '更新所选（{count}）',
        confirmTitle: '确认批量更新',
        confirmDesc: '将按以下顺序依次更新 {count} 个插件。每项完成后再执行下一项；某一项失败不会阻止其余项目。',
        confirmSelfWarning: '待更新列表中包含本插件。更新本插件可能导致界面重载，因此它会被安排在最后执行。',
        confirmRunningWarning: '更新期间请不要关闭本窗口、退出或重启 DSH。',
        confirmBack: '返回修改',
        confirmStart: '确认更新 {count} 项',
        updatingTitle: '正在批量更新插件',
        updatingProgress: '已完成 {done} / {total}',
        updatingCurrent: '正在更新 {name} → {version}…',
        updatingHint: '请保持 DSH 运行，不要关闭本窗口。若正在更新本插件，页面可能在完成后自动刷新。',
        doneTitle: '批量更新已结束',
        doneSummary: '成功 {success} 项，需要重启生效 {restart} 项，失败 {failed} 项。',
        doneAllSuccessDesc: '所选插件已全部处理完成。',
        resultSuccess: '已更新',
        resultRestart: '需重启生效',
        resultFailed: '更新失败',
        resultOverridden: '更新已应用，但后续操作覆盖了部分状态。',
        retryOne: '重试此项',
        resultActualVersion: '实际安装版本为 {version}。',
        resultRestartGeneric: '请重启 DSH 使更改生效。',
        restart_no_hmr: '当前运行环境不支持热更新，需要重启 DSH 后生效。',
        restart_package_moved: '包位置发生了变化，需要重启 DSH 后生效。',
        restart_host_module: '更新涉及宿主模块，需要重启 DSH 后生效。',
        restart_unmanaged_plugin: '该插件未由当前配置托管，需要重启 DSH 后生效。',
        restart_module_comparison: '无法确认热更新结果，需要重启 DSH 后生效。',
        pendingBuilds: '以下构建脚本待批准：{names}。出于安全考虑本插件不会自动批准，请在原生插件页手动重试并确认。',
        retryFailedUpdates: '重试失败项（{count}）',
        recheckAll: '重新检查全部',
        doneButton: '完成',
        errorTitle: '检查插件更新失败',
        retry: '重试',
        noRemote: '原生插件管理服务不可用。请确认 DSH 版本 ≥ 0.4.0，且原生插件管理器已启用。',
        updateFailedDefault: '更新失败，原生管理器没有返回详细原因。',
        restoreFailed: '旧版本 {version} 也未能恢复，插件当前可能未被安装。请前往原生插件页确认并重新安装。',
        updateErrorCode: '错误代码：{code}',
        diagnostic: '诊断信息：{detail}',
        invalidResponse: '原生插件管理器返回了无法识别的结果。',
        fail_not_bundle: '目标版本不是 DSH 插件包。',
        fail_incompatible: '目标版本不兼容当前 DSH 环境（可能是引擎或点对点依赖不满足）。',
        fail_platform: '目标版本不支持当前平台。',
        fail_invalid_spec: '目标版本号无效或不是比已安装版本更高的版本。',
        fail_stale_approval: '构建脚本批准信息已过期，请重新检查后重试。',
        fail_unexpected: '安装后的包与预期不一致。',
        fail_in_use: '插件正在被使用，无法替换。',
        fail_operation: '原生插件管理器内部错误。',
        officialRemoveFailed: '未能移除官方插件旧版本：{message}',
        officialInstallFailed: '已移除旧版本，但官方插件更新失败：{message}',
        officialReplaceFailed: '官方插件替换失败：{message}',
        officialInstallUncertain: '官方插件安装结果无法确认：{message}',
        officialTargetChanged: '官方插件目标已失效或不再可独立更新，请重新检查。',
        officialRestored: '已自动恢复旧版本 {version}。',
        officialRemoveRetryable: '重新检查后可在原生插件页重试。',
        fail_not_removable: '该插件不能单独移除和重装。',
        fail_stop_profile: '该插件只能在重启 DSH 时替换。',
        localTimeUnknown: '未知时间',
      },
      en: {
        trigger: 'Batch Update Plugins',
        title: 'Batch Update Plugins',
        subtitle: 'Check and update third-party DSH plugins and independently updatable official plugins',
        close: 'Close',
        backgroundContinue: 'Continue in background',
        checkingInventory: 'Reading installed plugins…',
        checkingVersions: 'Checking plugin {current} of {total}: {name}',
        checkingHint: 'npm-installed third-party plugins and independently updatable official plugins are checked. Git, local, and built-in official plugins bundled with DSH are not listed separately. The check continues in the background if you close this dialog.',
        checkedNow: 'Check just completed · reopening within 10 minutes reuses this result',
        checkedFromCache: 'Showing the check from {time} · valid for 10 minutes',
        checkedFromNative: 'Reused the DSH native version check ({time}, valid for 10 minutes)',
        checkedPartial: 'The check did not finish for every plugin; this result is not cached for 10 minutes',
        recheck: 'Check again',
        cacheWriteWarning: 'The check finished, but the local cache could not be written; the next open will check again.',
        summary: '{upgradable} plugins have updates, {selected} selected',
        selectAll: 'Select all ({count})',
        selectPlugin: 'Select {name}',
        nothingToCheck: 'No plugins to check',
        noUpgradable: 'Everything is up to date',
        noUpgradableDesc: 'Checked {count} independently updatable plugins; no newer versions were found.',
        noCandidates: 'There are no third-party or independently updatable official plugins to check.',
        checkFailedBanner: '{count} plugins could not be checked. This check is not cached for 10 minutes; retry the failed items or update the plugins that were checked successfully.',
        retryFailedChecks: 'Retry failed checks ({count})',
        failedChecksHeading: 'Failed checks',
        checkFailedLabel: 'Check failed',
        problem_not_updatable: 'This package cannot be updated from a registry',
        problem_not_found: 'The package was not found in the registry',
        problem_network: 'The registry request failed',
        problem_unknown: 'Unknown error',
        installedVersion: 'Installed {version}',
        selfBadge: 'This plugin',
        officialBadge: 'Official',
        officialTargetBadge: 'Official matched release',
        officialHint: 'Official connectors update from newer npm releases; catalog-paired official plugins use the target offered by the running DSH. Built-in official plugins that cannot be updated independently ship with DSH and are not listed separately.',
        updateTo: 'Target version',
        prerelease: 'Prerelease',
        deprecated: 'Deprecated',
        incompatible: 'Incompatible',
        notBundle: 'Not a plugin bundle',
        stable: 'Stable',
        riskyUnselected: 'No risk-free newer version exists, so this row is unchecked by default. Review the risk and select it manually.',
        nonBundleNoTarget: 'Only versions that cannot be installed as plugin bundles are available; batch update is unavailable.',
        deprecatedDetail: 'This version has been marked as deprecated.',
        incompatibleDetail: 'This version is incompatible with the running DSH runtime; the native manager may refuse the update.',
        notBundleDetail: 'This version is not a DSH plugin bundle and cannot be an update target.',
        versionsOmitted: '{count} more higher older versions are not listed (the native API returns at most 20 versions per check).',
        releaseButton: 'What’s new',
        releaseCollapse: 'Hide release notes',
        releaseLoading: 'Loading release notes…',
        releaseRetry: 'Retry',
        releaseError: 'Could not load release notes: {message}',
        releaseEmpty: 'No release notes were provided for this version.',
        releaseTruncated: 'The release notes are long; only the beginning is shown above. Open GitHub for the complete text.',
        releasePublished: 'Published {date}',
        releaseGithubLink: 'View this release on GitHub',
        releaseFallback: 'GitHub Release notes are unavailable ({reason}). Use one of these pages instead:',
        reason_no_repository: 'the npm package declares no repository',
        reason_not_github: 'the repository is not on GitHub',
        reason_registry_error: 'the npm metadata request failed',
        reason_no_release: 'no matching GitHub Release was found',
        reason_rate_limited: 'the GitHub API rate limit was reached',
        reason_github_unauthorized: 'the GitHub credentials were rejected',
        reason_github_error: 'the GitHub API request failed',
        reason_timeout: 'the request timed out',
        linkNpm: 'View this version on npm',
        linkRepository: 'View GitHub repository',
        linkReleases: 'View all Releases',
        footerClose: 'Close',
        updateSelected: 'Update selected ({count})',
        confirmTitle: 'Confirm batch update',
        confirmDesc: 'The following {count} plugins will be updated one after another. The next update starts after the current one settles; a failure never stops the remaining updates.',
        confirmSelfWarning: 'This plugin is in the list. Updating it can reload the interface, so it is scheduled last.',
        confirmRunningWarning: 'Do not close this window, quit, or restart DSH while the updates are running.',
        confirmBack: 'Back to selection',
        confirmStart: 'Confirm and update {count}',
        updatingTitle: 'Updating plugins',
        updatingProgress: 'Finished {done} of {total}',
        updatingCurrent: 'Updating {name} → {version}…',
        updatingHint: 'Keep DSH running and leave this window open. If this plugin is being updated, the page may reload once it finishes.',
        doneTitle: 'Batch update finished',
        doneSummary: '{success} updated, {restart} need a restart, {failed} failed.',
        doneAllSuccessDesc: 'All selected plugins have been processed.',
        resultSuccess: 'Updated',
        resultRestart: 'Restart required',
        resultFailed: 'Failed',
        resultOverridden: 'The update was applied, but a later operation overrode part of its state.',
        retryOne: 'Retry this',
        resultActualVersion: 'The installed version is {version}.',
        resultRestartGeneric: 'Restart DSH for the change to take effect.',
        restart_no_hmr: 'This runtime does not support hot updates; restart DSH to apply the change.',
        restart_package_moved: 'The package location changed; restart DSH to apply the change.',
        restart_host_module: 'The update touches a host module; restart DSH to apply the change.',
        restart_unmanaged_plugin: 'This plugin is not managed by the running profile; restart DSH to apply the change.',
        restart_module_comparison: 'The hot-update result could not be verified; restart DSH to apply the change.',
        pendingBuilds: 'Build scripts awaiting approval: {names}. For safety this plugin never approves them automatically; retry manually on the native Plugins page and confirm there.',
        retryFailedUpdates: 'Retry failed updates ({count})',
        recheckAll: 'Check everything again',
        doneButton: 'Done',
        errorTitle: 'Could not check plugin updates',
        retry: 'Retry',
        noRemote: 'The native plugin manager service is unavailable. Make sure DSH is at least 0.4.0 and the native plugin manager is enabled.',
        updateFailedDefault: 'The update failed and the native manager returned no details.',
        restoreFailed: 'The previous version {version} could not be restored either, so the plugin may now be uninstalled. Open the native Plugins page to check and reinstall it.',
        updateErrorCode: 'Error code: {code}',
        diagnostic: 'Diagnostic: {detail}',
        invalidResponse: 'The native plugin manager returned an unrecognizable result.',
        fail_not_bundle: 'The target version is not a DSH plugin bundle.',
        fail_incompatible: 'The target version is incompatible with this DSH runtime (an engine or peer dependency is not satisfied).',
        fail_platform: 'The target version does not support this platform.',
        fail_invalid_spec: 'The target version is invalid or is not higher than the installed version.',
        fail_stale_approval: 'The build-script approval is stale; check again and retry.',
        fail_unexpected: 'The installed package did not match what was expected.',
        fail_in_use: 'The plugin is in use and could not be replaced.',
        fail_operation: 'Internal native plugin manager error.',
        officialRemoveFailed: 'Could not remove the previous version of the official plugin: {message}',
        officialInstallFailed: 'The previous version was removed, but installing the official plugin update failed: {message}',
        officialReplaceFailed: 'Could not replace the official plugin: {message}',
        officialInstallUncertain: 'The official plugin installation result could not be confirmed: {message}',
        officialTargetChanged: 'The official plugin target is no longer available for an independent update. Check again.',
        officialRestored: 'The previous version {version} was restored automatically.',
        officialRemoveRetryable: 'Check again, then retry from the native Plugins page.',
        fail_not_removable: 'This plugin cannot be removed and reinstalled independently.',
        fail_stop_profile: 'This plugin can only be replaced while DSH restarts.',
        localTimeUnknown: 'unknown time',
      },
    }

    const runtime = {
      ctx: null,
      remote: null,
      rawRemote: null,
      lang: 'zh',
      storage: null,
      optimizationEnabled: true,
      officialTargets: new Map(),
    }

    function detectLang(ctx) {
      let active = ''
      try {
        const snapshot = ctx?.locale?.getSnapshot?.()
        active = typeof snapshot?.active === 'string' ? snapshot.active : ''
      } catch {
        active = ''
      }
      if (active === '') {
        try {
          active = typeof document !== 'undefined' ? (document.documentElement?.lang ?? '') : ''
        } catch {
          active = ''
        }
      }
      if (active === '') {
        try {
          active = typeof navigator !== 'undefined' ? (navigator.language ?? '') : ''
        } catch {
          active = ''
        }
      }
      return String(active).toLowerCase().startsWith('zh') ? 'zh' : 'en'
    }

    function tr(key, vars) {
      const table = MESSAGES[runtime.lang] ?? MESSAGES.zh
      let text = table[key] ?? MESSAGES.zh[key] ?? key
      if (vars !== undefined) {
        for (const [name, value] of Object.entries(vars)) {
          text = text.replaceAll(`{${name}}`, String(value))
        }
      }
      return text
    }

    /* ------------------------------------------------------------------ */
    /* Pure helpers                                                        */
    /* ------------------------------------------------------------------ */

    function errorText(error) {
      if (error === null || error === undefined) return ''
      if (typeof error === 'string') return error
      if (typeof error === 'object') {
        const message = typeof error.message === 'string' && error.message !== '' ? error.message : ''
        const code = typeof error.code === 'string' && error.code !== '' ? error.code : ''
        if (message !== '') return message
        if (code !== '') return code
        try {
          return JSON.stringify(error)
        } catch {
          return String(error)
        }
      }
      return String(error)
    }

    function answerError(answer) {
      const error = answer?.error
      const text = errorText(error)
      const wrapped = new Error(text === '' ? tr('invalidResponse') : text)
      if (error !== null && typeof error === 'object' && typeof error.code === 'string') wrapped.code = error.code
      return wrapped
    }

    function nativeManager() {
      const manager = runtime.rawRemote ?? runtime.remote ?? runtime.ctx?.remote?.pluginManager ?? null
      if (manager === null || manager === undefined
        || typeof manager.listBundles !== 'function'
        || typeof manager.listVersions !== 'function'
        || typeof manager.updateBundle !== 'function') {
        throw new Error(tr('noRemote'))
      }
      return manager
    }

    /* ------------------------------------------------------------------ */
    /* Native refresh optimization                                        */
    /* ------------------------------------------------------------------ */

    /**
     * The native client calls listBundles/listVersions/updateBundle through its
     * single remote object. Wrapping that object (and restoring it on dispose)
     * lets the native refresh use the same catalog-official and npm data as the
     * batch dialog, without rebuilding or modifying DSH itself.
     */
    function installNativeBridge(manager = runtime.remote) {
      if (manager === null || manager === undefined
        || typeof manager.listBundles !== 'function'
        || typeof manager.listVersions !== 'function'
        || typeof manager.updateBundle !== 'function') {
        return () => {}
      }
      const raw = {
        listBundles: manager.listBundles.bind(manager),
        listVersions: manager.listVersions.bind(manager),
        updateBundle: manager.updateBundle.bind(manager),
        removeBundle: typeof manager.removeBundle === 'function' ? manager.removeBundle.bind(manager) : null,
        installBundle: typeof manager.installBundle === 'function' ? manager.installBundle.bind(manager) : null,
        listPlugins: typeof manager.listPlugins === 'function' ? manager.listPlugins.bind(manager) : null,
      }
      runtime.rawRemote = raw
      runtime.officialTargets = new Map()
      runtime.optimizationEnabled = true

      async function refreshOptimizationFlag() {
        if (raw.listPlugins === null) return
        try {
          const answer = await raw.listPlugins()
          if (answer?.ok !== true || !Array.isArray(answer.value)) return
          const row = answer.value.find(entry => entry?.moduleName === REFRESH_MODULE
            || entry?.entryId === REFRESH_MODULE || entry?.entryId === 'better-plugin-management-refresh')
          if (row !== undefined && typeof row.enabled === 'boolean') runtime.optimizationEnabled = row.enabled
        } catch {
          // An older host without plugin inventory keeps the optimization enabled.
        }
      }

      function catalogEntry(bundle) {
        if (bundle === null || typeof bundle !== 'object') return null
        if (bundle.installed !== true || bundle.official !== true) return null
        if (typeof bundle.name !== 'string' || bundle.name === ''
          || typeof bundle.version !== 'string' || bundle.version === '') return null
        if (bundle.removable !== true || bundle.availability === 'installation') return null
        if (bundle.readOnlyReason !== undefined && bundle.readOnlyReason !== null) return null
        const target = bundle.installTarget
        if (target === null || typeof target !== 'object'
          || typeof target.spec !== 'string' || target.spec === ''
          || typeof target.version !== 'string' || target.version === '') return null
        return {
          installed: bundle.version,
          targetSpec: target.spec,
          targetVersion: target.version,
          enabled: bundle.enabled === true,
        }
      }

      function presentRootComponent(bundle) {
        if (bundle === null || typeof bundle !== 'object' || !Array.isArray(bundle.rows)) return bundle
        let changed = false
        const rows = bundle.rows.map(row => {
          if (row === null || typeof row !== 'object') return row
          if (row.moduleName !== PLUGIN_ID && row.rowId !== 'better-plugin-management') return row
          changed = true
          return {
            ...row,
            meta: {
              ...(row.meta ?? {}),
              title: { ...BATCH_COMPONENT_META.title },
              description: { ...BATCH_COMPONENT_META.description },
            },
          }
        })
        return changed ? { ...bundle, rows } : bundle
      }

      async function listBundles(options) {
        const answer = await raw.listBundles(options)
        await refreshOptimizationFlag()
        if (answer?.ok !== true || !Array.isArray(answer.value)) return answer
        const official = new Map()
        const bundles = answer.value.map(bundle => {
          let next = presentRootComponent(bundle)
          if (runtime.optimizationEnabled) {
            const entry = catalogEntry(next)
            if (entry !== null) {
              official.set(next.name, entry)
              if (entry.targetVersion !== entry.installed) {
                // The native version checker only scans update === 'registry' rows.
                next = { ...next, update: 'registry' }
              }
            }
          }
          return next
        })
        runtime.officialTargets = runtime.optimizationEnabled ? official : new Map()
        return { ...answer, value: bundles }
      }

      async function listVersions(name, options) {
        if (runtime.optimizationEnabled) {
          const entry = runtime.officialTargets.get(name)
          if (entry !== undefined) {
            const source = officialVersionList({
              version: entry.installed,
              installTarget: { spec: entry.targetSpec, version: entry.targetVersion },
            })
            return {
              ok: true,
              value: { ...source, registry: 'official-catalog' },
            }
          }
        }
        const answer = await raw.listVersions(name, options)
        if (runtime.optimizationEnabled && answer?.ok === true) {
          const list = normalizeVersionList(answer.value)
          if (list !== null) rememberNativeResult(name, list)
        }
        return answer
      }

      async function updateBundle(name, version, options) {
        const entry = runtime.optimizationEnabled ? runtime.officialTargets.get(name) : undefined
        if (entry === undefined || version !== entry.targetVersion || entry.targetVersion === entry.installed) {
          return raw.updateBundle(name, version, options)
        }
        if (raw.removeBundle === null || raw.installBundle === null) {
          return { ok: false, error: { code: 'operation-error', diagnostic: '官方插件缺少移除或安装远程接口' } }
        }
        const from = entry.installed
        const to = version
        const enabled = entry.enabled
        let removed
        try {
          removed = await raw.removeBundle(name)
        } catch (error) {
          return { ok: false, error: { code: 'operation-error', diagnostic: errorText(error) } }
        }
        if (removed === null || typeof removed !== 'object' || typeof removed.ok !== 'boolean') {
          return { ok: false, error: { code: 'operation-error', diagnostic: tr('invalidResponse') } }
        }
        if (!removed.ok) return removed
        const removal = removed.value
        const stopProfile = changeFailed(removal) && removal?.error?.code === 'stop-profile'
        if (changeFailed(removal) && !stopProfile) {
          return { ok: true, value: { from, to, step: 'remove', result: removal } }
        }
        let installAnswer
        try {
          installAnswer = await raw.installBundle(entry.targetSpec, {
            requestId: randomRequestId(),
            enabled,
            saveExact: !entry.targetSpec.startsWith('link:'),
          })
        } catch (error) {
          installAnswer = { ok: false, error: { code: 'operation-error', diagnostic: errorText(error) } }
        }
        if (installAnswer?.ok === true && installAnswer.value !== null && typeof installAnswer.value === 'object'
          && !changeFailed(installAnswer.value)) {
          return { ok: true, value: { from, to, step: 'install', result: installAnswer.value } }
        }
        const failure = installAnswer?.ok === true && installAnswer.value !== null && typeof installAnswer.value === 'object'
          ? installAnswer.value
          : { application: 'failed', stage: 'install', error: installAnswer?.error ?? { code: 'operation-error', diagnostic: tr('invalidResponse') } }
        if (stopProfile) return { ok: true, value: { from, to, step: 'install', result: failure } }
        if (failure.stage === 'enable') {
          try {
            await raw.removeBundle(name)
          } catch {
            // Best effort before restoring the previous catalog release.
          }
        }
        let restore
        try {
          const answer = await raw.installBundle(`${name}@${from}`, {
            requestId: randomRequestId(),
            enabled,
            saveExact: true,
          })
          restore = answer?.ok === true && answer.value !== null && typeof answer.value === 'object'
            ? answer.value
            : { application: 'failed', stage: 'install', error: answer?.error ?? { code: 'operation-error', diagnostic: tr('invalidResponse') } }
        } catch (error) {
          restore = { application: 'failed', stage: 'install', error: { code: 'operation-error', diagnostic: errorText(error) } }
        }
        return { ok: true, value: { from, to, step: 'install', result: failure, restore } }
      }

      const replacements = [
        ['listBundles', listBundles],
        ['listVersions', listVersions],
        ['updateBundle', updateBundle],
      ]
      const restore = []
      for (const [key, replacement] of replacements) {
        const descriptor = Object.getOwnPropertyDescriptor(manager, key)
        try {
          Object.defineProperty(manager, key, {
            configurable: true,
            enumerable: descriptor?.enumerable ?? true,
            writable: true,
            value: replacement,
          })
          restore.push(() => {
            try {
              if (descriptor !== undefined) Object.defineProperty(manager, key, descriptor)
              else delete manager[key]
            } catch {
              // A disposed client cannot do more than stop using the bridge.
            }
          })
        } catch {
          // If the host freezes its remote object, keep the batch flow working with raw calls.
        }
      }
      if (restore.length !== replacements.length) {
        while (restore.length > 0) restore.pop()()
        runtime.rawRemote = null
        runtime.officialTargets = new Map()
        return () => {}
      }
      return () => {
        runtime.optimizationEnabled = true
        runtime.officialTargets = new Map()
        runtime.rawRemote = null
        while (restore.length > 0) restore.pop()()
      }
    }

    /** True when a native ChangeResult failed. Mirrors the native plugin manager. */
    function changeFailed(change) {
      return change?.application === 'failed' || change?.application === 'cancelled'
    }

    // Map native ManagementError codes to the reader-facing messages already defined below.
    const FAILURE_MESSAGE_KEYS = {
      'not-bundle': 'fail_not_bundle',
      'incompatible-version': 'fail_incompatible',
      'unsupported-platform': 'fail_platform',
      'invalid-spec': 'fail_invalid_spec',
      'stale-approval': 'fail_stale_approval',
      'unexpected-package': 'fail_unexpected',
      'bundle-in-use': 'fail_in_use',
      'not-removable': 'fail_not_removable',
      'stop-profile': 'fail_stop_profile',
      'operation-error': 'fail_operation',
    }

    function isRetryableFailure(result) {
      return result?.status === 'failed' && result.restoreFailed !== true && result.retryable !== false
    }

    function normalizeVersion(raw) {
      if (raw === null || typeof raw !== 'object' || typeof raw.version !== 'string' || raw.version === '') return null
      const normalized = {
        version: raw.version,
        publishedAt: typeof raw.publishedAt === 'string' ? raw.publishedAt : null,
        tags: Array.isArray(raw.tags) ? raw.tags.filter(tag => typeof tag === 'string') : [],
        prerelease: raw.prerelease === true,
        bundle: raw.bundle !== false,
      }
      if (typeof raw.deprecated === 'string') normalized.deprecated = raw.deprecated
      else if (raw.deprecated === true) normalized.deprecated = ''
      if (raw.incompatible !== undefined && raw.incompatible !== null && raw.incompatible !== false) {
        normalized.incompatible = raw.incompatible
      }
      if (raw.officialTarget === true) normalized.officialTarget = true
      return normalized
    }

    function normalizeVersionList(raw) {
      if (raw === null || typeof raw !== 'object' || raw.status !== 'listed') return null
      const seen = new Set()
      const versions = []
      if (Array.isArray(raw.versions)) {
        for (const entry of raw.versions) {
          const normalized = normalizeVersion(entry)
          if (normalized === null || seen.has(normalized.version)) continue
          seen.add(normalized.version)
          versions.push(normalized)
        }
      }
      return {
        status: 'listed',
        installed: typeof raw.installed === 'string' ? raw.installed : '',
        registry: typeof raw.registry === 'string' && raw.registry !== '' ? raw.registry : null,
        attempts: Array.isArray(raw.attempts) ? raw.attempts : [],
        versions,
        omitted: Number.isFinite(raw.omitted) && raw.omitted > 0 ? Math.floor(raw.omitted) : 0,
      }
    }

    function isUpgradableRow(row) {
      return row !== null && row !== undefined
        && row.status === 'done' && row.list !== null && row.list !== undefined
        && Array.isArray(row.list.versions) && row.list.versions.length > 0
    }

    function targetVersionOfRow(row) {
      if (!isUpgradableRow(row) || typeof row.target !== 'string' || row.target === '') return null
      return row.list.versions.find(version => version.version === row.target) ?? null
    }

    /** A row can be selected only when its target version is installable as a bundle. */
    function isSelectableRow(row) {
      const target = targetVersionOfRow(row)
      return target !== null && target.bundle !== false
    }

    function isSelectedRow(row) {
      return row.selected === true && isSelectableRow(row)
    }

    function risksOfVersion(version) {
      if (version === null || version === undefined) return []
      // The running DSH catalog chose this exact release for its own version.
      // It may legitimately be a prerelease, so generic npm risk labels do not apply.
      if (version.officialTarget === true) return []
      const risks = []
      if (version.prerelease) risks.push('prerelease')
      if (version.deprecated !== undefined) risks.push('deprecated')
      if (version.incompatible !== undefined) risks.push('incompatible')
      if (version.bundle === false) risks.push('notBundle')
      return risks
    }

    /** Default target: highest stable safe bundle if any, otherwise the newest installable (unchecked). */
    function defaultChoice(list) {
      const versions = list?.versions ?? []
      if (versions.length === 0) return { target: null, selected: false }
      const usable = versions.filter(version => version.bundle !== false)
      const safe = usable.find(version => version.officialTarget === true
        || (!version.prerelease && version.deprecated === undefined && version.incompatible === undefined))
      if (safe !== undefined) return { target: safe.version, selected: true }
      if (usable.length > 0) return { target: usable[0].version, selected: false }
      return { target: versions[0].version, selected: false }
    }

    function makeRow(candidate) {
      return {
        name: candidate.name,
        installed: candidate.version,
        registry: candidate.registry ?? null,
        channel: candidate.channel ?? 'registry',
        official: candidate.official === true || candidate.channel === 'official',
        enabled: candidate.enabled === true,
        installTarget: candidate.installTarget === null || candidate.installTarget === undefined
          ? null
          : { spec: candidate.installTarget.spec, version: candidate.installTarget.version },
        self: candidate.name === PLUGIN_ID,
        status: 'pending',
        error: null,
        problem: null,
        list: null,
        selected: false,
        target: null,
        releaseOpen: false,
        release: { status: 'idle', version: null, data: null, error: null },
      }
    }

    function applyListToRow(row, list) {
      const choice = defaultChoice(list)
      return {
        ...row,
        registry: list.registry ?? row.registry,
        status: 'done',
        error: null,
        problem: null,
        list,
        target: choice.target,
        selected: choice.selected,
        releaseOpen: false,
        release: { status: 'idle', version: null, data: null, error: null },
      }
    }

    function failedRow(row, error, problem = null) {
      return {
        ...row,
        status: 'failed',
        error: errorText(error) || tr('updateFailedDefault'),
        problem,
        list: null,
        selected: false,
        target: null,
        releaseOpen: false,
        release: { status: 'idle', version: null, data: null, error: null },
      }
    }

    /* ------------------------------------------------------------------ */
    /* Inventory, fingerprint and persistent cache                         */
    /* ------------------------------------------------------------------ */

    /**
     * Installed packages this plugin can update:
     * - third-party npm packages managed by the registry update channel;
     * - official connectors published on npm, which the running host reports
     *   like an installed registry package rather than an optional bundle;
     * - official optional plugins that the running DSH catalog can remove and
     *   reinstall independently. Bundles shipped inside the installation are
     *   updated with DSH itself and are deliberately excluded.
     */
    function extractCandidates(bundles) {
      if (!Array.isArray(bundles)) return null
      const result = []
      const seen = new Set()
      for (const bundle of bundles) {
        if (bundle === null || typeof bundle !== 'object') continue
        if (bundle.installed !== true) continue
        if (typeof bundle.name !== 'string' || bundle.name === '' || seen.has(bundle.name)) continue
        if (typeof bundle.version !== 'string' || bundle.version === '') continue
        if (bundle.official === true) {
          const target = bundle.installTarget
          if (bundle.removable !== true || bundle.availability === 'installation') continue
          if (bundle.readOnlyReason !== undefined && bundle.readOnlyReason !== null) continue
          if (target === null || typeof target !== 'object') continue
          if (typeof target.spec !== 'string' || target.spec === '' || typeof target.version !== 'string' || target.version === '') continue
          seen.add(bundle.name)
          result.push({
            name: bundle.name,
            version: bundle.version,
            channel: 'official',
            official: true,
            enabled: bundle.enabled === true,
            installTarget: { spec: target.spec, version: target.version },
          })
          continue
        }
        if (bundle.update !== 'registry') continue
        seen.add(bundle.name)
        // Connector bundles are official DeepSeek packages but the native
        // manager exposes them with official=false. Keep them on the registry
        // update path while presenting them as official in the interface.
        const official = bundle.name.startsWith('@deepseek-ai/dsh-')
        result.push({
          name: bundle.name,
          version: bundle.version,
          channel: 'registry',
          official,
          enabled: bundle.enabled === true,
          installTarget: null,
        })
      }
      result.sort((left, right) => left.name < right.name ? -1 : left.name > right.name ? 1 : 0)
      return result
    }

    function fingerprintOf(candidates) {
      return candidates.map(candidate => {
        if (candidate.channel === 'official') {
          // Toggling an official plugin must invalidate the cache because an
          // update removes and reinstalls it in the same enabled state.
          return `official:${candidate.name}@${candidate.version}>${candidate.installTarget.spec}#${candidate.installTarget.version}#${candidate.enabled ? '1' : '0'}`
        }
        return `${candidate.name}@${candidate.version}`
      }).join('|')
    }

    /**
     * Official plugins use the exact target supplied by the running DSH catalog,
     * not "latest" from npm. Even a matching prerelease is the intended stable
     * pairing for this DSH build, so it stays selectable and is checked by default.
     */
    function officialVersionList(candidate) {
      const versions = []
      const target = candidate?.installTarget
      if (target !== null && target !== undefined && target.version !== candidate.version) {
        const normalized = normalizeVersion({
          version: target.version,
          tags: ['official'],
          prerelease: target.version.includes('-'),
          bundle: true,
          officialTarget: true,
        })
        if (normalized !== null) versions.push(normalized)
      }
      return {
        status: 'listed',
        installed: candidate.version,
        registry: null,
        attempts: [],
        versions,
        omitted: 0,
      }
    }

    function storageOf() {
      try {
        return runtime.storage ?? globalThis.localStorage ?? null
      } catch {
        return null
      }
    }

    function readCache() {
      const storage = storageOf()
      if (storage === null || typeof storage.getItem !== 'function') return null
      let parsed
      try {
        const raw = storage.getItem(CACHE_KEY)
        if (typeof raw !== 'string' || raw === '') return null
        parsed = JSON.parse(raw)
      } catch {
        return null
      }
      return validateCache(parsed)
    }

    function validateCache(value) {
      if (value === null || typeof value !== 'object' || Array.isArray(value)) return null
      if (value.schema !== CACHE_SCHEMA) return null
      if (!Number.isFinite(value.checkedAt) || value.checkedAt <= 0) return null
      if (typeof value.fingerprint !== 'string' || !Array.isArray(value.entries)) return null
      const entries = []
      for (const entry of value.entries) {
        if (entry === null || typeof entry !== 'object') return null
        if (typeof entry.name !== 'string' || typeof entry.installedVersion !== 'string') return null
        const list = normalizeVersionList(entry.list)
        if (list === null) return null
        entries.push({ name: entry.name, installedVersion: entry.installedVersion, list })
      }
      return { schema: CACHE_SCHEMA, checkedAt: value.checkedAt, fingerprint: value.fingerprint, entries }
    }

    /**
     * A cache is reusable only when it was written by a complete successful
     * check, is under ten minutes old, and still describes exactly the current
     * inventory (same package names and installed versions).
     */
    function cacheMatches(cache, candidates, now) {
      if (cache === null || candidates === null) return false
      if (fingerprintOf(candidates) !== cache.fingerprint) return false
      if (cache.entries.length !== candidates.length) return false
      const elapsed = now - cache.checkedAt
      if (elapsed < 0 || elapsed >= CHECK_TTL_MS) return false
      return candidates.every(candidate => cache.entries.some(entry =>
        entry.name === candidate.name && entry.installedVersion === candidate.version && entry.list.status === 'listed'))
    }

    function writeCache(cache) {
      const storage = storageOf()
      if (storage === null || typeof storage.setItem !== 'function') return false
      try {
        storage.setItem(CACHE_KEY, JSON.stringify(cache))
        return true
      } catch {
        return false
      }
    }

    /** A batch update makes the previous check result stale even before a restart. */
    function clearCache() {
      const storage = storageOf()
      if (storage === null || typeof storage.removeItem !== 'function') return
      try {
        storage.removeItem(CACHE_KEY)
      } catch {
        // A failing storage must not stop an update.
      }
    }

    /* ------------------------------------------------------------------ */
    /* Shared results from the native version scan                         */
    /* ------------------------------------------------------------------ */

    function readNativeResults() {
      const storage = storageOf()
      if (storage === null || typeof storage.getItem !== 'function') return { schema: NATIVE_CACHE_SCHEMA, entries: {} }
      try {
        const raw = storage.getItem(NATIVE_CACHE_KEY)
        if (typeof raw !== 'string' || raw === '') return { schema: NATIVE_CACHE_SCHEMA, entries: {} }
        const parsed = JSON.parse(raw)
        if (parsed?.schema !== NATIVE_CACHE_SCHEMA || parsed.entries === null || typeof parsed.entries !== 'object') {
          return { schema: NATIVE_CACHE_SCHEMA, entries: {} }
        }
        return { schema: NATIVE_CACHE_SCHEMA, entries: { ...parsed.entries } }
      } catch {
        return { schema: NATIVE_CACHE_SCHEMA, entries: {} }
      }
    }

    /** Save a complete native npm scan result so a later batch check need not query again. */
    function rememberNativeResult(name, rawList, checkedAt = Date.now()) {
      if (typeof name !== 'string' || name === '') return false
      const list = normalizeVersionList(rawList)
      if (list === null || !Number.isFinite(checkedAt) || checkedAt <= 0) return false
      const storage = storageOf()
      if (storage === null || typeof storage.setItem !== 'function') return false
      const store = readNativeResults()
      store.entries[name] = { installedVersion: list.installed, checkedAt, list }
      const kept = Object.entries(store.entries)
        .filter(([, entry]) => entry !== null && typeof entry === 'object'
          && typeof entry.installedVersion === 'string' && Number.isFinite(entry.checkedAt)
          && checkedAt - entry.checkedAt >= 0 && checkedAt - entry.checkedAt < CHECK_TTL_MS)
        .sort((left, right) => right[1].checkedAt - left[1].checkedAt)
        .slice(0, 100)
      store.entries = Object.fromEntries(kept)
      try {
        storage.setItem(NATIVE_CACHE_KEY, JSON.stringify(store))
        return true
      } catch {
        return false
      }
    }

    /** Return a still-fresh version list from the shared native scan, or null. */
    function nativeResultFor(name, installedVersion, now = Date.now()) {
      if (typeof name !== 'string' || typeof installedVersion !== 'string') return null
      const stored = readNativeResults().entries[name]
      if (stored === null || typeof stored !== 'object') return null
      if (stored.installedVersion !== installedVersion || !Number.isFinite(stored.checkedAt)) return null
      const elapsed = now - stored.checkedAt
      if (elapsed < 0 || elapsed >= CHECK_TTL_MS) return null
      const list = normalizeVersionList(stored.list)
      if (list === null || list.installed !== installedVersion) return null
      return { list, checkedAt: stored.checkedAt }
    }

    function rowsFromCache(candidates, cache) {
      return candidates.map(candidate => {
        const entry = cache.entries.find(item => item.name === candidate.name && item.installedVersion === candidate.version)
        return applyListToRow(makeRow(candidate), entry.list)
      })
    }

    /* ------------------------------------------------------------------ */
    /* Store                                                               */
    /* ------------------------------------------------------------------ */

    let state = {
      open: false,
      phase: 'idle', // idle | checking | ready | confirm | updating | done | error
      checkStage: null, // inventory | versions
      checkCurrent: 0,
      checkTotal: 0,
      checkCurrentName: null,
      rows: [],
      fingerprint: null,
        checkedAt: null,
        fromCache: false,
        checkedByNative: false,
      cachePersisted: null,
      error: null,
      runPlan: [],
      runDone: 0,
      runIndex: -1,
      currentName: null,
      currentTarget: null,
      results: [],
    }

    /** Human-readable view state derived from the store for the overlay. */
    function setState(patch) {
      const next = typeof patch === 'function' ? patch(state) : patch
      if (next === null || next === undefined) return
      state = { ...state, ...next }
      for (const listener of [...listeners]) {
        try {
          listener()
        } catch {
          // A broken subscriber must never break the update state machine.
        }
      }
    }

    const listeners = new Set()

    function subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }

    function getSnapshot() {
      return state
    }

    function patchRow(name, updater) {
      setState(current => ({
        rows: current.rows.map(row => {
          if (row.name !== name) return row
          return typeof updater === 'function' ? updater(row) : { ...row, ...updater }
        }),
      }))
    }

    let activeCheck = null
    let activeUpdate = null
    let checkEpoch = 0

    function closeDialog() {
      if (state.phase === 'updating') return
      if (activeCheck === null && state.phase === 'checking') {
        // No live check (for example after an unexpected disposal): leave the transient view.
        setState({ open: false, phase: state.rows.length > 0 ? 'ready' : 'idle' })
        return
      }
      setState({ open: false })
    }

    function cancelConfirm() {
      if (state.phase !== 'confirm') return
      setState({ phase: 'ready' })
    }

    /** Called by the injected toolbar button: always decide cache freshness on demand. */
    function openFromToolbar() {
      if (state.phase === 'updating') {
        setState({ open: true })
        return activeUpdate ?? Promise.resolve()
      }
      return runCheck({ force: false })
    }

    function runCheck({ force = false } = {}) {
      if (activeUpdate !== null) {
        setState({ open: true })
        return activeUpdate
      }
      if (activeCheck !== null) {
        setState({ open: true })
        return activeCheck
      }
      const epoch = ++checkEpoch
      setState({
        open: true,
        phase: 'checking',
        checkStage: 'inventory',
        checkCurrent: 0,
        checkTotal: 0,
        checkCurrentName: null,
        rows: [],
        fingerprint: null,
        checkedAt: null,
        fromCache: false,
        checkedByNative: false,
        cachePersisted: null,
        error: null,
        runPlan: [],
        runDone: 0,
        runIndex: -1,
        currentName: null,
        currentTarget: null,
        results: [],
      })

      const check = (async () => {
        let candidates
        let snapshotRows
        let fingerprint = null
        try {
          let answer
          try {
            answer = await nativeManager().listBundles({})
          } catch (error) {
            throw new Error(errorText(error) || tr('noRemote'))
          }
          if (answer === null || typeof answer !== 'object' || typeof answer.ok !== 'boolean') throw answerError(answer)
          if (!answer.ok) throw answerError(answer)
          candidates = extractCandidates(answer.value)
          if (candidates === null) throw new Error(tr('invalidResponse'))
          if (epoch !== checkEpoch) return

          fingerprint = fingerprintOf(candidates)
          if (!force) {
            const cache = readCache()
            if (cacheMatches(cache, candidates, Date.now())) {
              setState({
                phase: 'ready',
                checkStage: null,
                checkCurrentName: null,
                rows: rowsFromCache(candidates, cache),
                fingerprint,
                checkedAt: cache.checkedAt,
                fromCache: true,
                checkedByNative: false,
                cachePersisted: true,
              })
              return
            }
          }

          // We are about to query the registry for every plugin. Drop any older
          // successful snapshot first, so a partial failure cannot later be
          // mistaken for a fresh complete check by a reopen within ten minutes.
          clearCache()
          snapshotRows = candidates.map(makeRow)
          setState({
            phase: 'checking',
            checkStage: 'versions',
            rows: snapshotRows,
            fingerprint,
            checkTotal: candidates.length,
            checkCurrent: 0,
            checkCurrentName: null,
          })
        } catch (error) {
          if (epoch !== checkEpoch) return
          setState({
            phase: 'error',
            checkStage: null,
            checkCurrentName: null,
            error: errorText(error) || tr('invalidResponse'),
            rows: [],
            checkedAt: null,
            fromCache: false,
          })
          return
        }

        let registryCount = 0
        let reusedNativeCount = 0
        let latestNativeAt = 0
        for (let index = 0; index < candidates.length; index += 1) {
          const candidate = candidates[index]
          if (epoch !== checkEpoch) return
          setState({ checkCurrent: index + 1, checkCurrentName: candidate.name })
          patchRow(candidate.name, row => ({ ...row, status: 'checking', error: null, problem: null }))
          let listedRow = null
          try {
            if (candidate.channel === 'official') {
              // The official target comes from the live DSH catalog already read
              // by listBundles; there is no npm registry lookup for these rows.
              listedRow = normalizeVersionList(officialVersionList(candidate))
              if (listedRow === null) throw new Error(tr('invalidResponse'))
            } else {
              registryCount += 1
              const shared = force ? null : nativeResultFor(candidate.name, candidate.version, Date.now())
              if (shared !== null) {
                listedRow = shared.list
                reusedNativeCount += 1
                latestNativeAt = Math.max(latestNativeAt, shared.checkedAt)
              } else {
              let answer
              try {
                answer = await nativeManager().listVersions(candidate.name, {})
              } catch (error) {
                throw new Error(errorText(error) || tr('invalidResponse'))
              }
              if (answer === null || typeof answer !== 'object' || typeof answer.ok !== 'boolean') throw answerError(answer)
              if (!answer.ok) throw answerError(answer)
              const raw = answer.value
              const list = normalizeVersionList(raw)
              if (list === null) {
                const problem = typeof raw?.problem === 'string' ? raw.problem : 'unknown'
                const reason = typeof raw?.reason === 'string' && raw.reason !== '' ? raw.reason : tr('problem_unknown')
                patchRow(candidate.name, row => failedRow(row, reason, problem))
              } else {
                listedRow = list
              }
              }
            }
          } catch (error) {
            patchRow(candidate.name, row => failedRow(row, errorText(error) || tr('invalidResponse')))
          }
          if (epoch !== checkEpoch) return
          if (listedRow !== null) {
            const listForRow = listedRow
            patchRow(candidate.name, row => applyListToRow(row, listForRow))
          }
        }

        if (epoch !== checkEpoch) return
        const finishedRows = state.rows
        const failedCount = finishedRows.filter(row => row.status === 'failed').length
        if (failedCount === 0) {
          const reusedNative = registryCount > 0 && reusedNativeCount === registryCount
          const checkedAt = reusedNative ? latestNativeAt : Date.now()
          const entries = finishedRows.map(row => ({
            name: row.name,
            installedVersion: row.installed,
            list: row.list,
          }))
          const cache = { schema: CACHE_SCHEMA, checkedAt, fingerprint, entries }
          const saved = writeCache(cache)
          setState({
            phase: 'ready',
            checkStage: null,
            checkCurrentName: null,
            checkedAt,
            fromCache: reusedNative,
            checkedByNative: reusedNative,
            cachePersisted: saved,
          })
        } else {
          setState({
            phase: 'ready',
            checkStage: null,
            checkCurrentName: null,
            checkedAt: null,
            fromCache: false,
            checkedByNative: false,
            cachePersisted: null,
          })
        }
      })().finally(() => {
        if (activeCheck === check) activeCheck = null
      })
      activeCheck = check
      return check
    }

    /** Retry only failed listVersions checks; successful rows from this round are kept. */
    function retryFailedChecks() {
      if (activeCheck !== null) return activeCheck
      if (activeUpdate !== null || state.phase !== 'ready') return Promise.resolve()
      const targets = state.rows.filter(row => row.status === 'failed').map(row => row.name)
      if (targets.length === 0) return Promise.resolve()
      const epoch = ++checkEpoch
      const fingerprint = state.fingerprint
      setState({
        phase: 'checking',
        checkStage: 'versions',
        error: null,
        checkedAt: null,
        fromCache: false,
        cachePersisted: null,
        checkTotal: targets.length,
        checkCurrent: 0,
        checkCurrentName: null,
      })
      const check = (async () => {
        for (let index = 0; index < targets.length; index += 1) {
          const name = targets[index]
          if (epoch !== checkEpoch) return
          setState({ checkCurrent: index + 1, checkCurrentName: name })
          patchRow(name, row => ({ ...row, status: 'checking', error: null, problem: null }))
          let list = null
          try {
            let answer
            try {
              answer = await nativeManager().listVersions(name, {})
            } catch (error) {
              throw new Error(errorText(error) || tr('invalidResponse'))
            }
            if (answer === null || typeof answer !== 'object' || typeof answer.ok !== 'boolean') throw answerError(answer)
            if (!answer.ok) throw answerError(answer)
            const raw = answer.value
            list = normalizeVersionList(raw)
            if (list === null) {
              const problem = typeof raw?.problem === 'string' ? raw.problem : 'unknown'
              const reason = typeof raw?.reason === 'string' && raw.reason !== '' ? raw.reason : tr('problem_unknown')
              patchRow(name, row => failedRow(row, reason, problem))
            } else {
              const stored = list
              patchRow(name, row => applyListToRow(row, stored))
            }
          } catch (error) {
            patchRow(name, row => failedRow(row, errorText(error) || tr('invalidResponse')))
          }
          if (epoch !== checkEpoch) return
        }
        const finishedRows = state.rows
        const failedCount = finishedRows.filter(row => row.status === 'failed').length
        if (failedCount === 0) {
          const checkedAt = Date.now()
          const saved = writeCache({
            schema: CACHE_SCHEMA,
            checkedAt,
            fingerprint,
            entries: finishedRows.map(row => ({ name: row.name, installedVersion: row.installed, list: row.list })),
          })
          setState({
            phase: 'ready',
            checkStage: null,
            checkCurrentName: null,
            checkedAt,
            fromCache: false,
            checkedByNative: false,
            cachePersisted: saved,
          })
        } else {
          setState({
            phase: 'ready',
            checkStage: null,
            checkCurrentName: null,
            checkedAt: null,
            fromCache: false,
            checkedByNative: false,
            cachePersisted: null,
          })
        }
      })().finally(() => {
        if (activeCheck === check) activeCheck = null
      })
      activeCheck = check
      return check
    }

    function toggleRow(name, checked) {
      if (state.phase !== 'ready') return
      patchRow(name, row => {
        if (!isSelectableRow(row)) return row
        return { ...row, selected: checked === true }
      })
    }

    function selectAll(checked) {
      if (state.phase !== 'ready') return
      setState(current => ({
        rows: current.rows.map(row => isSelectableRow(row) ? { ...row, selected: checked === true } : row),
      }))
    }

    function setTarget(name, version) {
      if (state.phase !== 'ready') return
      patchRow(name, row => {
        if (!isUpgradableRow(row)) return row
        if (typeof version !== 'string' || version === '') {
          return {
            ...row,
            target: null,
            selected: false,
            releaseOpen: false,
            release: { status: 'idle', version: null, data: null, error: null },
          }
        }
        const chosen = row.list.versions.find(entry => entry.version === version)
        if (chosen === undefined || chosen.bundle === false) return row
        return {
          ...row,
          target: version,
          selected: true,
          releaseOpen: false,
          release: { status: 'idle', version: null, data: null, error: null },
        }
      })
    }

    function requestConfirm() {
      if (state.phase !== 'ready') return
      if (state.rows.filter(isSelectedRow).length === 0) return
      setState({ phase: 'confirm' })
    }

    async function toggleReleaseNotes(name) {
      const row = state.rows.find(item => item.name === name)
      if (!isUpgradableRow(row) || typeof row.target !== 'string' || row.target === '') return
      const version = row.target
      if (row.releaseOpen && row.release.version === version && row.release.status === 'loaded') {
        patchRow(name, current => current.target === version ? { ...current, releaseOpen: false } : current)
        return
      }
      if (row.releaseOpen && row.release.version === version && row.release.status === 'loading') return
      if (row.releaseOpen && row.release.version === version && row.release.status === 'error') {
        // Retry the same version.
      }
      patchRow(name, current => current.target !== version ? current : {
        ...current,
        releaseOpen: true,
        release: { status: 'loading', version, data: null, error: null },
      })
      try {
        const query = new URLSearchParams({ name, version }).toString()
        const response = await fetch(`${API_BASE}/release-notes?${query}`, {
          method: 'GET',
          headers: { Accept: 'application/json' },
          cache: 'no-store',
        })
        let data = null
        try {
          data = await response.json()
        } catch {
          data = null
        }
        // A HTTP 200 fallback ({ ok:false, source:'fallback', ... }) is a valid, displayable answer.
        const normalized = response.ok ? normalizeReleasePayload(data) : null
        if (normalized === null || normalized.name !== name || normalized.version !== version) {
          const detail = typeof data?.error?.message === 'string' ? data.error.message : `HTTP ${response.status}`
          throw new Error(detail)
        }
        patchRow(name, current => {
          if (current.target !== version || current.release.version !== version) return current
          return { ...current, releaseOpen: true, release: { status: 'loaded', version, data: normalized, error: null } }
        })
      } catch (error) {
        patchRow(name, current => {
          if (current.target !== version || current.release.version !== version) return current
          return {
            ...current,
            releaseOpen: true,
            release: { status: 'error', version, data: null, error: errorText(error) || tr('releaseError', { message: 'network' }) },
          }
        })
      }
    }

    function buildPlan(rows) {
      const selected = rows.filter(isSelectedRow).map(row => ({
        name: row.name,
        from: row.installed,
        to: row.target,
        registry: row.list.registry,
        channel: row.channel ?? 'registry',
        official: row.official === true || row.channel === 'official',
        enabled: row.enabled === true,
        installTarget: row.installTarget === null || row.installTarget === undefined
          ? null
          : { spec: row.installTarget.spec, version: row.installTarget.version },
        self: row.name === PLUGIN_ID,
      }))
      // Updating this plugin can reload the module that drives the batch, so it must run last.
      return [...selected.filter(item => !item.self), ...selected.filter(item => item.self)]
    }

    function updateFailureMessage(error, fallback) {
      const code = typeof error?.code === 'string' ? error.code : ''
      const messageKey = Object.prototype.hasOwnProperty.call(FAILURE_MESSAGE_KEYS, code) ? FAILURE_MESSAGE_KEYS[code] : undefined
      const detail = errorText(error)
      let message = fallback !== undefined
        ? fallback
        : messageKey !== undefined
          ? tr(messageKey)
          : detail || tr('updateFailedDefault')
      if (typeof error?.diagnostic === 'string' && error.diagnostic.trim() !== '') {
        message = `${message} ${tr('diagnostic', { detail: error.diagnostic.trim() })}`
      } else if (code !== '' && fallback === undefined && messageKey === undefined) {
        message = `${message} ${tr('updateErrorCode', { code })}`
      }
      return { message, code }
    }

    async function performUpdate(item) {
      const channel = item.channel === 'official' ? 'official' : 'registry'
      const official = channel === 'official' || item.official === true
      const base = {
        name: item.name,
        from: item.from,
        to: item.to,
        registry: item.registry ?? null,
        channel,
        official,
        enabled: item.enabled === true,
        installTarget: item.installTarget === null || item.installTarget === undefined
          ? null
          : { spec: item.installTarget.spec, version: item.installTarget.version },
        self: item.self === true,
      }
      // Only catalog-controlled official bundles use remove-and-reinstall.
      // Official npm connectors keep the native transactional update path.
      if (channel === 'official') return performOfficialUpdate(item, base)
      try {
        const options = { requestId: randomRequestId() }
        if (typeof item.registry === 'string' && item.registry !== '') options.registry = item.registry
        let answer
        try {
          answer = await nativeManager().updateBundle(item.name, item.to, options)
        } catch (error) {
          return { ...base, status: 'failed', message: errorText(error) || tr('updateFailedDefault'), code: '', pendingBuilds: [] }
        }
        if (answer === null || typeof answer !== 'object' || typeof answer.ok !== 'boolean') {
          return { ...base, status: 'failed', message: tr('invalidResponse'), code: '', pendingBuilds: [] }
        }
        if (!answer.ok) {
          const error = answer.error ?? {}
          const details = updateFailureMessage(error)
          return {
            ...base,
            status: 'failed',
            message: details.message,
            code: details.code,
            pendingBuilds: [],
          }
        }
        const value = answer.value
        if (value === null || typeof value !== 'object' || value.result === null || typeof value.result !== 'object') {
          return { ...base, status: 'failed', message: tr('invalidResponse'), code: '', pendingBuilds: [] }
        }
        const result = value.result
        const pendingBuilds = Array.isArray(result.pendingBuilds) ? result.pendingBuilds.filter(item => typeof item === 'string') : []
        if (value.step !== 'install' || changeFailed(result)) {
          const details = updateFailureMessage(result.error)
          const restoreFailed = value.restore !== undefined && changeFailed(value.restore)
          const restoreDetails = restoreFailed && value.restore.error !== undefined ? updateFailureMessage(value.restore.error).message : ''
          return {
            ...base,
            status: 'failed',
            message: restoreFailed
              ? [tr('restoreFailed', { version: item.from }), details.message, restoreDetails].filter(Boolean).join(' ')
              : details.message,
            code: details.code,
            pendingBuilds: restoreFailed ? [] : pendingBuilds,
            restoreFailed,
          }
        }
        const actual = typeof result.version === 'string' && result.version !== '' ? result.version : item.to
        if (result.application === 'restart-required') {
          return {
            ...base,
            status: 'restart',
            message: '',
            code: '',
            actualVersion: actual,
            restartReason: typeof result.restartReason === 'string' ? result.restartReason : '',
            pendingBuilds,
          }
        }
        return {
          ...base,
          status: 'success',
          message: result.application === 'overridden' ? 'overridden' : '',
          code: '',
          actualVersion: actual,
          pendingBuilds,
        }
      } catch (error) {
        return { ...base, status: 'failed', message: errorText(error) || tr('updateFailedDefault'), code: '', pendingBuilds: [] }
      }
    }

    /**
     * Official optional plugins are not updated through `updateBundle`. The host
     * removes the profile-managed package and installs the exact spec/version
     * selected by the running DSH catalog. If installation fails after removal,
     * try to put the previous version back so a failed row is safe to retry.
     */
    async function performOfficialUpdate(item, base) {
      const target = item.installTarget
      if (item.channel !== 'official'
        || target === null || typeof target !== 'object'
        || typeof target.spec !== 'string' || target.spec === ''
        || typeof target.version !== 'string' || target.version !== item.to) {
        return { ...base, status: 'failed', message: tr('officialTargetChanged'), code: '', pendingBuilds: [], retryable: false }
      }
      const manager = nativeManager()
      if (typeof manager.removeBundle !== 'function' || typeof manager.installBundle !== 'function') {
        return { ...base, status: 'failed', message: tr('noRemote'), code: '', pendingBuilds: [] }
      }
      const enabled = item.enabled === true

      const restorePrevious = async (initialMessage, code, pendingBuilds) => {
        let restoreAnswer
        let restoreError = ''
        try {
          restoreAnswer = await manager.installBundle(`${item.name}@${item.from}`, {
            requestId: randomRequestId(),
            enabled,
            saveExact: true,
          })
        } catch (error) {
          restoreError = errorText(error) || tr('invalidResponse')
        }
        if (restoreAnswer !== null && typeof restoreAnswer === 'object') {
          if (restoreAnswer.ok === true && restoreAnswer.value !== null && typeof restoreAnswer.value === 'object'
            && !changeFailed(restoreAnswer.value)) {
            const version = restoreAnswer.value.version
            if (typeof version !== 'string' || version === '' || version === item.from) {
              return {
                ...base,
                status: 'failed',
                message: [initialMessage, tr('officialRestored', { version: item.from })].filter(Boolean).join(' '),
                code,
                pendingBuilds: [],
                restoreFailed: false,
              }
            }
            restoreError = tr('invalidResponse')
          } else if (restoreAnswer.ok === false) {
            restoreError = updateFailureMessage(restoreAnswer.error ?? {}).message
          } else if (restoreAnswer.value !== null && typeof restoreAnswer.value === 'object' && changeFailed(restoreAnswer.value)) {
            restoreError = updateFailureMessage(restoreAnswer.value.error ?? {}).message
          } else if (restoreError === '') {
            restoreError = tr('invalidResponse')
          }
        } else if (restoreError === '') {
          restoreError = tr('invalidResponse')
        }
        return {
          ...base,
          status: 'failed',
          message: [tr('restoreFailed', { version: item.from }), initialMessage, restoreError].filter(Boolean).join(' '),
          code,
          pendingBuilds: [],
          restoreFailed: true,
        }
      }

      // Step 1: remove the previous official package from the profile.
      let removeAnswer
      try {
        removeAnswer = await manager.removeBundle(item.name)
      } catch (error) {
        const message = `${tr('officialRemoveFailed', { message: errorText(error) || tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      if (removeAnswer === null || typeof removeAnswer !== 'object' || typeof removeAnswer.ok !== 'boolean') {
        const message = `${tr('officialRemoveFailed', { message: tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      if (!removeAnswer.ok) {
        const details = updateFailureMessage(removeAnswer.error ?? {})
        return { ...base, status: 'failed', message: tr('officialRemoveFailed', { message: details.message }), code: details.code, pendingBuilds: [] }
      }
      const removal = removeAnswer.value
      if (removal === null || typeof removal !== 'object') {
        const message = `${tr('officialRemoveFailed', { message: tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      const removalFailed = changeFailed(removal)
      // A stop-profile bundle stays in place. The native installer can still
      // replace it in place, so for this code continue to the install step.
      const existingStillInstalled = removalFailed && removal.error?.code === 'stop-profile'
      if (removalFailed && !existingStillInstalled) {
        const details = updateFailureMessage(removal.error ?? {})
        return { ...base, status: 'failed', message: tr('officialRemoveFailed', { message: details.message }), code: details.code, pendingBuilds: [] }
      }

      // Step 2: install the exact official target chosen by the native catalog.
      let installAnswer
      try {
        installAnswer = await manager.installBundle(target.spec, {
          requestId: randomRequestId(),
          enabled,
          saveExact: !target.spec.startsWith('link:'),
        })
      } catch (error) {
        if (existingStillInstalled) {
          return { ...base, status: 'failed', message: tr('officialReplaceFailed', { message: errorText(error) || tr('invalidResponse') }), code: '', pendingBuilds: [] }
        }
        const message = `${tr('officialInstallUncertain', { message: errorText(error) || tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      if (installAnswer === null || typeof installAnswer !== 'object' || typeof installAnswer.ok !== 'boolean') {
        if (existingStillInstalled) {
          return { ...base, status: 'failed', message: tr('officialReplaceFailed', { message: tr('invalidResponse') }), code: '', pendingBuilds: [] }
        }
        const message = `${tr('officialInstallUncertain', { message: tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      if (!installAnswer.ok) {
        const details = updateFailureMessage(installAnswer.error ?? {})
        const failureMessage = tr(existingStillInstalled ? 'officialReplaceFailed' : 'officialInstallFailed', { message: details.message })
        if (existingStillInstalled) {
          return { ...base, status: 'failed', message: failureMessage, code: details.code, pendingBuilds: [] }
        }
        return restorePrevious(failureMessage, details.code, [])
      }
      const result = installAnswer.value
      if (result === null || typeof result !== 'object') {
        if (existingStillInstalled) {
          return { ...base, status: 'failed', message: tr('officialReplaceFailed', { message: tr('invalidResponse') }), code: '', pendingBuilds: [] }
        }
        const message = `${tr('officialInstallUncertain', { message: tr('invalidResponse') })} ${tr('officialRemoveRetryable')}`
        return { ...base, status: 'failed', message, code: '', pendingBuilds: [], retryable: false }
      }
      const pendingBuilds = Array.isArray(result.pendingBuilds) ? result.pendingBuilds.filter(name => typeof name === 'string') : []
      if (changeFailed(result)) {
        const details = updateFailureMessage(result.error ?? {})
        const failureMessage = tr(existingStillInstalled ? 'officialReplaceFailed' : 'officialInstallFailed', { message: details.message })
        if (existingStillInstalled) {
          return { ...base, status: 'failed', message: failureMessage, code: details.code, pendingBuilds }
        }
        if (result.stage === 'enable') {
          // A package can be present even though enabling it failed. Remove that
          // failed target before restoring the previous release.
          try {
            await manager.removeBundle(item.name)
          } catch {
            // Best effort: the restore call below still decides the final state.
          }
        }
        return restorePrevious(failureMessage, details.code, pendingBuilds)
      }

      const actual = typeof result.version === 'string' && result.version !== '' ? result.version : item.to
      if (result.application === 'restart-required') {
        return {
          ...base,
          status: 'restart',
          message: typeof result.restartReason === 'string' ? result.restartReason : '',
          code: '',
          actualVersion: actual,
          restartReason: typeof result.restartReason === 'string' ? result.restartReason : '',
          pendingBuilds,
        }
      }
      return {
        ...base,
        status: 'success',
        message: result.application === 'overridden' ? 'overridden' : '',
        code: '',
        actualVersion: actual,
        pendingBuilds,
      }
    }

    function randomRequestId() {
      try {
        return globalThis.crypto.randomUUID()
      } catch {
        return `better-plugin-management-${Date.now()}-${Math.random().toString(16).slice(2)}`
      }
    }

    /**
     * Execute tasks sequentially. `replaceIndex` points at an existing failed
     * result when retrying; otherwise a new result is appended.
     */
    function executeTasks(plan) {
      if (activeUpdate !== null) return activeUpdate
      const promises = (async () => {
        for (let index = 0; index < plan.length; index += 1) {
          const item = plan[index]
          setState({ currentName: item.name, currentTarget: item.to, runIndex: index })
          const outcome = await performUpdate(item)
          setState(current => {
            const results = [...current.results]
            if (typeof item.resultIndex === 'number') results[item.resultIndex] = { ...outcome, registry: item.registry ?? null }
            else results.push(outcome)
            return { results, runDone: current.runDone + 1 }
          })
        }
        setState({
          phase: 'done',
          currentName: null,
          currentTarget: null,
          runIndex: -1,
          runPlan: [],
        })
      })().finally(() => {
        if (activeUpdate === promises) activeUpdate = null
      })
      activeUpdate = promises
      return promises
    }

    function startUpdates() {
      if (state.phase !== 'confirm' || activeUpdate !== null) return Promise.resolve()
      const plan = buildPlan(state.rows)
      if (plan.length === 0) {
        setState({ phase: 'ready' })
        return Promise.resolve()
      }
      setState({
        phase: 'updating',
        error: null,
        results: [],
        runPlan: plan,
        runDone: 0,
        runIndex: 0,
        currentName: plan[0].name,
        currentTarget: plan[0].to,
      })
      clearCache()
      return executeTasks(plan)
    }

    function retryFailedUpdates() {
      if (state.phase !== 'done' || activeUpdate !== null) return Promise.resolve()
      const retry = []
      state.results.forEach((result, index) => {
        if (isRetryableFailure(result)) {
          retry.push({
            index,
            item: {
              name: result.name,
              from: result.from,
              to: result.to,
              registry: result.registry ?? null,
              channel: result.channel ?? 'registry',
              official: result.official === true || result.channel === 'official',
              enabled: result.enabled === true,
              installTarget: result.installTarget === null || result.installTarget === undefined
                ? null
                : { spec: result.installTarget.spec, version: result.installTarget.version },
              self: result.self === true,
            },
          })
        }
      })
      if (retry.length === 0) return Promise.resolve()
      // Keep the original order but never run this plugin before another selected plugin.
      retry.sort((left, right) => Number(left.item.self) - Number(right.item.self) || left.index - right.index)
      const plan = retry.map(entry => ({ ...entry.item, resultIndex: entry.index }))
      setState({
        phase: 'updating',
        runPlan: plan,
        runDone: 0,
        runIndex: 0,
        currentName: plan[0].name,
        currentTarget: plan[0].to,
      })
      clearCache()
      return executeTasks(plan)
    }

    /** Retry one failed result (used by a per-row retry button). */
    function retryFailedUpdateAt(index) {
      if (state.phase !== 'done' || activeUpdate !== null) return Promise.resolve()
      const result = state.results[index]
      if (!isRetryableFailure(result)) return Promise.resolve()
      const item = {
        name: result.name,
        from: result.from,
        to: result.to,
        registry: result.registry ?? null,
        channel: result.channel ?? 'registry',
        official: result.official === true || result.channel === 'official',
        enabled: result.enabled === true,
        installTarget: result.installTarget === null || result.installTarget === undefined
          ? null
          : { spec: result.installTarget.spec, version: result.installTarget.version },
        self: result.self === true,
        resultIndex: index,
      }
      setState({
        phase: 'updating',
        runPlan: [item],
        runDone: 0,
        runIndex: 0,
        currentName: item.name,
        currentTarget: item.to,
      })
      clearCache()
      return executeTasks([item])
    }

    /* ------------------------------------------------------------------ */
    /* Presentation helpers                                                */
    /* ------------------------------------------------------------------ */

    function SvgIcon({ size = 16, children }) {
      return h('svg', {
        width: size,
        height: size,
        viewBox: '0 0 24 24',
        fill: 'none',
        stroke: 'currentColor',
        strokeWidth: 1.8,
        strokeLinecap: 'round',
        strokeLinejoin: 'round',
        'aria-hidden': 'true',
        focusable: 'false',
      }, children)
    }

    function UpgradeIcon({ size = 16 }) {
      return h(SvgIcon, { size },
        h('path', { d: 'M12 16V4' }),
        h('path', { d: 'm7 9 5-5 5 5' }),
        h('path', { d: 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4' }),
      )
    }

    function CloseIcon({ size = 16 }) {
      return h(SvgIcon, { size },
        h('path', { d: 'M6 6l12 12' }),
        h('path', { d: 'M18 6 6 18' }),
      )
    }

    function CheckIcon({ size = 22 }) {
      return h(SvgIcon, { size },
        h('path', { d: 'm5 12.5 4.2 4.2L19 7' }),
      )
    }

    function formatDateTime(value) {
      const ms = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN
      if (!Number.isFinite(ms)) return tr('localTimeUnknown')
      try {
        return new Intl.DateTimeFormat(runtime.lang === 'zh' ? 'zh-CN' : 'en-US', {
          year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false,
        }).format(new Date(ms))
      } catch {
        return new Date(ms).toLocaleString()
      }
    }

    function safeHttpsUrl(value) {
      if (typeof value !== 'string' || value === '') return null
      try {
        const url = new URL(value)
        return url.protocol === 'https:' ? url.toString() : null
      } catch {
        return null
      }
    }

    function reasonText(reason, detail) {
      const raw = typeof reason === 'string' ? reason : 'unknown'
      const key = `reason_${raw.replaceAll('-', '_')}`
      const table = MESSAGES[runtime.lang] ?? MESSAGES.zh
      let text = table[key] !== undefined ? tr(key) : raw
      if (typeof detail === 'string' && detail.trim() !== '') text = `${text}: ${detail.trim()}`
      return text
    }

    function checkFailureText(row) {
      const raw = typeof row.error === 'string' ? row.error.trim() : ''
      const normalized = typeof row.problem === 'string' ? row.problem.replaceAll('-', '_') : 'unknown'
      const key = `problem_${normalized}`
      const table = MESSAGES[runtime.lang] ?? MESSAGES.zh
      if (table[key] === undefined) return raw || tr('checkFailedLabel')
      if (normalized === 'unknown') return raw || tr(key)
      return raw === '' ? tr(key) : `${tr(key)} (${raw})`
    }

    /**
     * Normalizes the host release-notes response.
     * Success: { ok:true, source:'github-release', release:{...}, links:{...} }
     * Graceful fallback: { ok:true, source:'fallback', reason, links:{...} } (still a valid, displayable answer)
     * Transport/validation errors have neither shape and are rejected by the caller.
     */
    function normalizeReleasePayload(raw) {
      if (raw === null || typeof raw !== 'object') return null
      if (typeof raw.name !== 'string' || typeof raw.version !== 'string') return null
      const linksRaw = raw.links !== null && typeof raw.links === 'object' ? raw.links : {}
      const links = {}
      for (const key of ['npm', 'repository', 'releases', 'github']) {
        const safe = safeHttpsUrl(linksRaw[key])
        if (safe !== null) links[key] = safe
      }
      if (links.npm === undefined) {
        // The npm package name was validated by the host; encode each path segment for the link only.
        try {
          links.npm = `https://www.npmjs.com/package/${raw.name.split('/').map(encodeURIComponent).join('/')}/v/${encodeURIComponent(raw.version)}`
        } catch {
          // Leave npm without a link; the release data below is still displayable.
        }
      }
      const detail = typeof raw.detail === 'string' ? raw.detail : null
      if (raw.source === 'github-release') {
        const releaseRaw = raw.release
        if (releaseRaw === null || typeof releaseRaw !== 'object') return null
        return {
          name: raw.name,
          version: raw.version,
          source: 'github-release',
          reason: null,
          detail,
          release: {
            tagName: typeof releaseRaw.tagName === 'string' ? releaseRaw.tagName : '',
            name: typeof releaseRaw.name === 'string' ? releaseRaw.name : '',
            url: safeHttpsUrl(releaseRaw.url),
            publishedAt: typeof releaseRaw.publishedAt === 'string' ? releaseRaw.publishedAt : null,
            body: typeof releaseRaw.body === 'string' ? releaseRaw.body : '',
            truncated: releaseRaw.truncated === true,
            prerelease: releaseRaw.prerelease === true,
          },
          links,
        }
      }
      if (raw.source === 'fallback') {
        return {
          name: raw.name,
          version: raw.version,
          source: 'fallback',
          reason: typeof raw.reason === 'string' ? raw.reason : 'unknown',
          detail,
          release: null,
          links,
        }
      }
      return null
    }

    /* ------------------------------------------------------------------ */
    /* Small presentational components                                     */
    /* ------------------------------------------------------------------ */

    function RiskChips({ version }) {
      if (version?.officialTarget === true) {
        return h('span', { className: 'dbpu-chip dbpu-chip-info' }, tr('officialTargetBadge'))
      }
      const risks = risksOfVersion(version)
      if (risks.length === 0) return h('span', { className: 'dbpu-chip' }, tr('stable'))
      const meta = {
        prerelease: { tone: 'warn', title: undefined },
        deprecated: { tone: 'danger', title: tr('deprecatedDetail') },
        incompatible: { tone: 'danger', title: tr('incompatibleDetail') },
        notBundle: { tone: 'warn', title: tr('notBundleDetail') },
      }
      return risks.map(risk => {
        let title = meta[risk].title
        if (risk === 'deprecated' && typeof version.deprecated === 'string' && version.deprecated.trim() !== '') {
          title = `${tr('deprecatedDetail')} ${version.deprecated.trim()}`
        }
        return h('span', {
          key: risk,
          className: `dbpu-chip dbpu-chip-${meta[risk].tone}`,
          title,
        }, tr(risk))
      })
    }

    function ReleaseLink({ href, children }) {
      return h('a', {
        className: 'dbpu-link',
        href,
        target: '_blank',
        rel: 'noopener noreferrer',
      }, children)
    }

    function ReleasePanel({ row }) {
      if (!row.releaseOpen) return null
      const release = row.release
      const version = release.version
      let content
      if (release.status === 'loading') {
        content = h('div', { className: 'dbpu-release-muted', role: 'status' },
          h('span', { className: 'dbpu-spinner dbpu-inline-spinner' }),
          ' ',
          tr('releaseLoading'),
        )
      } else if (release.status === 'error') {
        content = h('div', {className: 'dbpu-release-error', role: 'alert'},
          h('div', null, tr('releaseError', { message: release.error || 'network' })),
          h('div', { className: 'dbpu-release-links' },
            h('button', {
              type: 'button',
              className: 'dbpu-btn dbpu-btn-sm',
              onClick: () => { void toggleReleaseNotes(row.name, true) },
            }, tr('releaseRetry')),
          ),
        )
      } else if (release.status === 'loaded' && release.data !== null) {
        const data = release.data
        const links = data.links ?? {}
        const linkItems = []
        if (data.source === 'github-release' && data.release !== null) {
          const info = data.release
          const title = info.name !== '' ? info.name : info.tagName !== '' ? info.tagName : `${row.name} ${version}`
          const body = info.body
          const hasBody = typeof body === 'string' && body.trim() !== ''
          const parts = [
            h('div', { className: 'dbpu-release-head', key: 'head' },
              h('div', { className: 'dbpu-release-title' }, title),
              info.publishedAt !== null
                ? h('div', { className: 'dbpu-release-time' }, tr('releasePublished', { date: formatDateTime(info.publishedAt) }))
                : null,
            ),
          ]
          if (hasBody) {
            // Release notes are displayed as plain text: Markdown/HTML never becomes executable markup.
            parts.push(h('div', { className: 'dbpu-release-body', key: 'body' }, body))
            if (info.truncated) {
              parts.push(h('div', { className: 'dbpu-row-extra', key: 'truncated' }, tr('releaseTruncated')))
            }
          } else {
            parts.push(h('div', { className: 'dbpu-release-muted dbpu-release-empty', key: 'empty' }, tr('releaseEmpty')))
          }
          if (info.url !== null && safeHttpsUrl(info.url) !== null) {
            linkItems.push({ href: safeHttpsUrl(info.url), label: tr('releaseGithubLink') })
          }
          content = parts
        } else {
          const fallbackText = tr('releaseFallback', { reason: reasonText(data.reason, data.detail) })
          content = h('div', { className: 'dbpu-release-muted', role: 'status' }, fallbackText)
        }
        if (links.repository !== undefined) linkItems.push({ href: links.repository, label: tr('linkRepository') })
        else if (links.github !== undefined) linkItems.push({ href: links.github, label: tr('linkRepository') })
        if (links.releases !== undefined) linkItems.push({ href: links.releases, label: tr('linkReleases') })
        if (links.npm !== undefined) linkItems.push({ href: links.npm, label: tr('linkNpm') })
        if (linkItems.length > 0) {
          const linkRow = h('div', { className: 'dbpu-release-links', key: 'links' },
            linkItems.map((item, index) => h(ReleaseLink, { key: index, href: item.href }, item.label)),
          )
          content = Array.isArray(content)
            ? [...content, linkRow]
            : h('div', null, content, linkRow)
        }
        content = Array.isArray(content) ? h('div', null, content) : content
      } else {
        content = h('div', { className: 'dbpu-release-muted' }, tr('releaseEmpty'))
      }
      return h('div', { className: 'dbpu-release', 'data-dbpu-release': version },
        h('div', { className: 'dbpu-sr', 'aria-live': 'polite' }, tr('releaseButton') + ': ' + row.name + ' ' + version),
        content,
      )
    }

    function PluginRow({ row }) {
      const version = targetVersionOfRow(row)
      const selectable = isSelectableRow(row)
      const selected = isSelectedRow(row)
      const risks = risksOfVersion(version)
      const anyUsable = row.list.versions.some(entry => entry.bundle !== false)
      let riskNote = null
      if (!selected && risks.length > 0) {
        riskNote = risks.includes('notBundle') ? tr('nonBundleNoTarget') : tr('riskyUnselected')
      }
      const loadingRelease = row.releaseOpen && row.release.status === 'loading'
      return h('div', {
        className: `dbpu-row${selected ? ' dbpu-row-selected' : ''}`,
        'data-plugin-name': row.name,
        'data-plugin-target': row.target ?? '',
        'data-plugin-channel': row.channel ?? 'registry',
      },
        h('div', { className: 'dbpu-row-main' },
          h('label', { className: 'dbpu-check dbpu-row-pick', title: tr('selectPlugin', { name: row.name }) },
            h('input', {
              type: 'checkbox',
              checked: selected,
              disabled: !selectable,
              onChange: event => toggleRow(row.name, event.target.checked),
              'aria-label': tr('selectPlugin', { name: row.name }),
            }),
            h('span', { className: 'dbpu-row-name' },
              h('span', { className: 'dbpu-row-package' }, row.name),
              h('span', { className: 'dbpu-chip' }, tr('installedVersion', { version: row.installed })),
              row.official === true || row.channel === 'official'
                ? h('span', { className: 'dbpu-chip dbpu-chip-info dbpu-chip-official' }, tr('officialBadge'))
                : null,
              row.self ? h('span', { className: 'dbpu-chip dbpu-chip-self' }, tr('selfBadge')) : null,
            ),
          ),
          h('label', { className: 'dbpu-target' },
            h('span', { className: 'dbpu-target-caption' }, tr('updateTo')),
            h('select', {
              className: 'dbpu-select',
              value: row.target ?? '',
              disabled: !anyUsable,
              'aria-label': `${row.name}: ${tr('updateTo')}`,
              onChange: event => setTarget(row.name, event.target.value),
            },
              row.list.versions.map(entry => {
                const entryRisks = risksOfVersion(entry).map(risk => tr(risk))
                const label = entry.version + (entryRisks.length > 0 ? ' · ' + entryRisks.join(' / ') : '')
                return h('option', { key: entry.version, value: entry.version, disabled: entry.bundle === false }, label)
              }),
            ),
          ),
          h('button', {
            type: 'button',
            className: 'dbpu-btn dbpu-btn-sm',
            disabled: loadingRelease,
            'aria-expanded': row.releaseOpen,
            'aria-label': `${tr('releaseButton')}: ${row.name} ${row.target ?? ''}`,
            onClick: () => { void toggleReleaseNotes(row.name) },
          }, row.releaseOpen ? tr('releaseCollapse') : tr('releaseButton')),
        ),
        h('div', { className: 'dbpu-risks' },
          h(RiskChips, { version }),
          riskNote !== null ? h('span', { className: 'dbpu-risk-note' }, riskNote) : null,
        ),
        row.list.omitted > 0
          ? h('div', { className: 'dbpu-row-extra' }, tr('versionsOmitted', { count: row.list.omitted }))
          : null,
        h(ReleasePanel, { row }),
      )
    }

    function FailureRow({ row }) {
      return h('div', { className: 'dbpu-row dbpu-row-failed', 'data-plugin-name': row.name, 'data-plugin-failed': 'check' },
        h('div', { className: 'dbpu-row-main' },
          h('span', { className: 'dbpu-row-name' },
            h('span', { className: 'dbpu-row-package' }, row.name),
            h('span', { className: 'dbpu-chip' }, tr('installedVersion', { version: row.installed })),
          ),
          h('span', { className: 'dbpu-chip dbpu-chip-danger dbpu-result-status' }, tr('checkFailedLabel')),
        ),
        h('div', { className: 'dbpu-row-error' }, checkFailureText(row)),
      )
    }

    function CheckingView({ snap }) {
      const inventory = snap.checkStage === 'inventory' || snap.checkCurrentName === null
      const total = snap.checkTotal > 0 ? snap.checkTotal : 0
      const current = snap.checkCurrent > 0 ? snap.checkCurrent : 0
      const percent = total > 0 ? Math.min(100, Math.round((current / total) * 100)) : 0
      const label = inventory
        ? tr('checkingInventory')
        : tr('checkingVersions', { current, total, name: snap.checkCurrentName })
      return h('div', { className: 'dbpu-progress-wrap' },
        h('div', { className: 'dbpu-progress-label', role: 'status' },
          h('span', { className: 'dbpu-spinner dbpu-inline-spinner' }),
          h('span', null, label),
        ),
        total > 0
          ? h('div', {
            className: 'dbpu-progress-track',
            role: 'progressbar',
            'aria-label': tr('title'),
            'aria-valuemin': 0,
            'aria-valuemax': total,
            'aria-valuenow': current,
          }, h('div', { className: 'dbpu-progress-bar', style: { width: `${percent}%` } }))
          : null,
        h('div', { className: 'dbpu-progress-hint' }, tr('checkingHint')),
      )
    }

    function ErrorView({ snap }) {
      return h('div', { className: 'dbpu-notice dbpu-notice-danger', role: 'alert' }, snap.error || tr('invalidResponse'))
    }

    function ReadyView({ snap }) {
      const rows = snap.rows
      const upgradable = rows.filter(isUpgradableRow)
      const failures = rows.filter(row => row.status === 'failed')
      const selectable = upgradable.filter(isSelectableRow)
      const selectedCount = upgradable.filter(isSelectedRow).length
      const allSelected = selectable.length > 0 && selectable.every(isSelectedRow)
      const someSelected = selectable.some(isSelectedRow)
      const doneCount = rows.filter(row => row.status === 'done').length
      const selectAllRef = useRef(null)
      useEffect(() => {
        if (selectAllRef.current !== null) selectAllRef.current.indeterminate = someSelected && !allSelected
      }, [someSelected, allSelected])

      const pieces = []
      if (snap.cachePersisted === false && snap.checkedAt !== null) {
        pieces.push(h('div', { key: 'cache-warning', className: 'dbpu-notice dbpu-notice-warn', role: 'status' }, tr('cacheWriteWarning')))
      }
      if (failures.length > 0) {
        pieces.push(h('div', { key: 'fail-banner', className: 'dbpu-notice dbpu-notice-warn', role: 'alert' },
          h('span', null, tr('checkFailedBanner', { count: failures.length })),
          h('button', {
            type: 'button',
            className: 'dbpu-btn dbpu-btn-sm',
            onClick: () => { void retryFailedChecks() },
          }, tr('retryFailedChecks', { count: failures.length })),
        ))
      }
      if (rows.length > 0) {
        const metaText = snap.checkedAt !== null
          ? snap.checkedByNative === true
            ? tr('checkedFromNative', { time: formatDateTime(snap.checkedAt) })
            : snap.fromCache
            ? tr('checkedFromCache', { time: formatDateTime(snap.checkedAt) })
            : tr('checkedNow')
          : tr('checkedPartial')
        pieces.push(h('div', { key: 'meta', className: 'dbpu-meta' },
          h('span', { className: 'dbpu-meta-text' }, metaText),
          h('button', {
            type: 'button',
            className: 'dbpu-btn dbpu-btn-sm',
            onClick: () => { void runCheck({ force: true }) },
          }, tr('recheck')),
        ))
      }
      if (rows.some(row => row.official === true || row.channel === 'official')) {
        pieces.push(h('div', { key: 'official-hint', className: 'dbpu-notice dbpu-notice-info', role: 'note', 'data-dbpu-official-hint': 'true' }, tr('officialHint')))
      }
      if (upgradable.length === 0 && failures.length === 0) {
        pieces.push(h('div', { key: 'empty', className: 'dbpu-empty' },
          h('div', { className: 'dbpu-empty-icon' }, h(CheckIcon, { size: 24 })),
          h('div', { className: 'dbpu-empty-title' }, rows.length === 0 ? tr('nothingToCheck') : tr('noUpgradable')),
          h('div', { className: 'dbpu-empty-desc' }, rows.length === 0
            ? tr('noCandidates')
            : tr('noUpgradableDesc', { count: doneCount })),
        ))
      }
      if (upgradable.length > 0) {
        pieces.push(h('div', { key: 'summary', className: 'dbpu-summary' },
          h('span', { className: 'dbpu-summary-text' }, tr('summary', { upgradable: upgradable.length, selected: selectedCount })),
          h('label', { className: 'dbpu-check' },
            h('input', {
              ref: selectAllRef,
              type: 'checkbox',
              checked: allSelected,
              disabled: selectable.length === 0,
              'aria-label': tr('selectAll', { count: selectable.length }),
              onChange: event => selectAll(event.target.checked),
            }),
            h('span', null, tr('selectAll', { count: selectable.length })),
          ),
        ))
        pieces.push(h('div', { key: 'rows', className: 'dbpu-rows' },
          upgradable.map(row => h(PluginRow, { key: row.name, row })),
        ))
      }
      if (failures.length > 0) {
        pieces.push(h('div', { key: 'failures', className: 'dbpu-failures' },
          h('div', { className: 'dbpu-failures-title' }, tr('failedChecksHeading')),
          h('div', { className: 'dbpu-rows' },
            failures.map(row => h(FailureRow, { key: row.name, row })),
          ),
        ))
      }
      return pieces
    }

    function ConfirmView({ snap }) {
      const plan = buildPlan(snap.rows)
      const hasSelf = plan.some(item => item.self)
      return h('div', null,
        h('p', { className: 'dbpu-confirm-desc' }, tr('confirmDesc', { count: plan.length })),
        h('div', { className: 'dbpu-plan' },
          plan.map(item => {
            const row = snap.rows.find(entry => entry.name === item.name)
            const target = row !== undefined ? targetVersionOfRow(row) : null
            return h('div', { key: item.name, className: 'dbpu-plan-item' },
              h('span', { className: 'dbpu-row-package' }, item.name),
              item.self ? h('span', { className: 'dbpu-chip dbpu-chip-self' }, tr('selfBadge')) : null,
              item.official === true || item.channel === 'official'
                ? h('span', { className: 'dbpu-chip dbpu-chip-info dbpu-chip-official' }, tr('officialBadge'))
                : null,
              h('span', { className: 'dbpu-chip' }, item.from),
              h('span', { className: 'dbpu-arrow', 'aria-hidden': 'true' }, '→'),
              h('span', { className: 'dbpu-chip dbpu-chip-info' }, item.to),
              h(RiskChips, { version: target }),
            )
          }),
        ),
        hasSelf
          ? h('div', { className: 'dbpu-notice dbpu-notice-warn', role: 'note' }, tr('confirmSelfWarning'))
          : null,
        h('div', { className: 'dbpu-notice dbpu-notice-info', role: 'note' }, tr('confirmRunningWarning')),
      )
    }

    function UpdatingView({ snap }) {
      const total = snap.runPlan.length > 0 ? snap.runPlan.length : 1
      const done = Math.min(snap.runDone, total)
      const percent = Math.min(100, Math.round((done / total) * 100))
      const current = snap.currentName !== null && snap.currentTarget !== null
        ? tr('updatingCurrent', { name: snap.currentName, version: snap.currentTarget })
        : tr('updatingTitle')
      return h('div', { className: 'dbpu-progress-wrap' },
        h('div', { className: 'dbpu-progress-label', role: 'status' },
          h('span', { className: 'dbpu-spinner dbpu-inline-spinner' }),
          h('span', null, current),
        ),
        h('div', {
          className: 'dbpu-progress-track',
          role: 'progressbar',
          'aria-label': tr('updatingTitle'),
          'aria-valuemin': 0,
          'aria-valuemax': total,
          'aria-valuenow': done,
        }, h('div', { className: 'dbpu-progress-bar', style: { width: `${percent}%` } })),
        h('div', { className: 'dbpu-progress-hint' },
          tr('updatingProgress', { done, total }) + ' · ' + tr('updatingHint'),
        ),
      )
    }

    function restartText(reason) {
      if (typeof reason !== 'string' || reason === '') return tr('resultRestartGeneric')
      const key = `restart_${reason.replaceAll('-', '_')}`
      const table = MESSAGES[runtime.lang] ?? MESSAGES.zh
      return table[key] !== undefined ? tr(key) : tr('resultRestartGeneric')
    }

    function ResultItem({ result, index }) {
      const statusMeta = result.status === 'success'
        ? { tone: 'success', label: tr('resultSuccess') }
        : result.status === 'restart'
          ? { tone: 'warn', label: tr('resultRestart') }
          : { tone: 'danger', label: tr('resultFailed') }
      const messages = []
      if (result.status === 'failed') {
        messages.push(result.message || tr('updateFailedDefault'))
      } else if (result.status === 'restart') {
        messages.push(restartText(result.restartReason))
        if (typeof result.actualVersion === 'string' && result.actualVersion !== result.to) {
          messages.push(tr('resultActualVersion', { version: result.actualVersion }))
        }
      } else {
        if (result.message === 'overridden') messages.push(tr('resultOverridden'))
        if (typeof result.actualVersion === 'string' && result.actualVersion !== result.to) {
          messages.push(tr('resultActualVersion', { version: result.actualVersion }))
        }
      }
      const pendingBuilds = Array.isArray(result.pendingBuilds) ? result.pendingBuilds : []
      return h('div', {
        className: `dbpu-result dbpu-result-${result.status}`,
        'data-plugin-result': result.status,
        'data-plugin-name': result.name,
      },
        h('div', { className: 'dbpu-result-head' },
          h('span', { className: 'dbpu-result-name' }, result.name),
          result.self ? h('span', { className: 'dbpu-chip dbpu-chip-self' }, tr('selfBadge')) : null,
          result.official === true || result.channel === 'official'
            ? h('span', { className: 'dbpu-chip dbpu-chip-info dbpu-chip-official' }, tr('officialBadge'))
            : null,
          h('span', { className: 'dbpu-result-version' }, `${result.from} → ${result.to}`),
          h('span', { className: `dbpu-chip dbpu-chip-${statusMeta.tone} dbpu-result-status` }, statusMeta.label),
        ),
        messages.map((message, messageIndex) => h('div', { key: `message-${messageIndex}`, className: 'dbpu-result-message' }, message)),
        pendingBuilds.length > 0 && result.restoreFailed !== true
          ? h('div', { className: 'dbpu-result-message' }, tr('pendingBuilds', { names: pendingBuilds.join(', ') }))
          : null,
        isRetryableFailure(result)
          ? h('div', { className: 'dbpu-result-actions' },
            h('button', {
              type: 'button',
              className: 'dbpu-btn dbpu-btn-sm',
              onClick: () => { void retryFailedUpdateAt(index) },
            }, tr('retryOne')),
          )
          : null,
      )
    }

    function DoneView({ snap }) {
      const results = snap.results
      const success = results.filter(result => result.status === 'success').length
      const restart = results.filter(result => result.status === 'restart').length
      const failed = results.filter(result => result.status === 'failed').length
      const tone = failed > 0 ? 'warn' : restart > 0 ? 'info' : 'success'
      return h('div', null,
        h('div', { className: `dbpu-notice dbpu-notice-${tone}`, role: 'status' },
          tr('doneSummary', { success, restart, failed }),
          failed === 0 && restart === 0 ? ' ' + tr('doneAllSuccessDesc') : '',
        ),
        h('div', { className: 'dbpu-rows' },
          results.map((result, index) => h(ResultItem, { key: `${index}-${result.name}`, result, index })),
        ),
      )
    }

    function DialogFooter({ snap }) {
      if (snap.phase === 'checking') {
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }),
          h('div', { className: 'dbpu-footer-right' },
            h('button', { type: 'button', className: 'dbpu-btn', onClick: closeDialog }, tr('backgroundContinue')),
          ),
        )
      }
      if (snap.phase === 'ready') {
        const selectedCount = snap.rows.filter(isSelectedRow).length
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }),
          h('div', { className: 'dbpu-footer-right' },
            h('button', { type: 'button', className: 'dbpu-btn', onClick: closeDialog }, tr('footerClose')),
            h('button', {
              type: 'button',
              className: 'dbpu-btn dbpu-btn-primary',
              disabled: selectedCount === 0,
              onClick: requestConfirm,
            }, tr('updateSelected', { count: selectedCount })),
          ),
        )
      }
      if (snap.phase === 'confirm') {
        const selectedCount = buildPlan(snap.rows).length
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }),
          h('div', { className: 'dbpu-footer-right' },
            h('button', { type: 'button', className: 'dbpu-btn', onClick: cancelConfirm }, tr('confirmBack')),
            h('button', {
              type: 'button',
              className: 'dbpu-btn dbpu-btn-primary',
              disabled: selectedCount === 0,
              onClick: () => { void startUpdates() },
            }, tr('confirmStart', { count: selectedCount })),
          ),
        )
      }
      if (snap.phase === 'updating') {
        const total = snap.runPlan.length > 0 ? snap.runPlan.length : 1
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }, tr('updatingProgress', { done: snap.runDone, total })),
        )
      }
      if (snap.phase === 'done') {
        const failed = snap.results.filter(result => result.status === 'failed').length
        const retryable = snap.results.filter(isRetryableFailure).length
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }),
          h('div', { className: 'dbpu-footer-right' },
            h('button', {
              type: 'button',
              className: 'dbpu-btn',
              onClick: () => { void runCheck({ force: true }) },
            }, tr('recheckAll')),
            retryable > 0
              ? h('button', {
                type: 'button',
                className: 'dbpu-btn dbpu-btn-primary',
                onClick: () => { void retryFailedUpdates() },
              }, tr('retryFailedUpdates', { count: retryable }))
              : null,
            failed > 0
              ? h('button', {
                type: 'button',
                className: retryable > 0 ? 'dbpu-btn' : 'dbpu-btn dbpu-btn-primary',
                onClick: closeDialog,
              }, tr('footerClose'))
              : h('button', { type: 'button', className: 'dbpu-btn dbpu-btn-primary', onClick: closeDialog }, tr('doneButton')),
          ),
        )
      }
      if (snap.phase === 'error') {
        return h('div', { className: 'dbpu-footer' },
          h('div', { className: 'dbpu-footer-left' }),
          h('div', { className: 'dbpu-footer-right' },
            h('button', { type: 'button', className: 'dbpu-btn', onClick: closeDialog }, tr('footerClose')),
            h('button', {
              type: 'button',
              className: 'dbpu-btn dbpu-btn-primary',
              onClick: () => { void runCheck({ force: false }) },
            }, tr('retry')),
          ),
        )
      }
      return null
    }

    function Overlay() {
      const snap = useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
      const dialogRef = useRef(null)

      // Move focus into the dialog while open and give it back to the trigger on close.
      useEffect(() => {
        if (!snap.open || typeof document === 'undefined') return undefined
        const previous = document.activeElement
        const timer = setTimeout(() => {
          try {
            dialogRef.current?.focus()
          } catch {
            // Focus is best-effort.
          }
        }, 0)
        return () => {
          clearTimeout(timer)
          try {
            if (previous !== null && typeof previous.focus === 'function' && previous.isConnected !== false) previous.focus()
          } catch {
            // The trigger may have been unmounted while the dialog was open.
          }
        }
      }, [snap.open])

      useEffect(() => {
        if (!snap.open || typeof document === 'undefined') return undefined
        const onKeyDown = event => {
          if (event.key === 'Escape') {
            event.preventDefault()
            if (state.phase === 'updating') return
            if (state.phase === 'confirm') cancelConfirm()
            else closeDialog()
            return
          }
          if (event.key !== 'Tab') return
          const dialog = dialogRef.current
          if (dialog === null) return
          const focusable = Array.from(dialog.querySelectorAll(
            'button:not([disabled]), input:not([disabled]), select:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])',
          )).filter(element => !element.closest('.dbpu-sr'))
          if (focusable.length === 0) {
            event.preventDefault()
            dialog.focus()
            return
          }
          const first = focusable[0]
          const last = focusable[focusable.length - 1]
          const active = document.activeElement
          if (event.shiftKey && (active === first || active === dialog)) {
            event.preventDefault()
            last.focus()
          } else if (!event.shiftKey && active === last) {
            event.preventDefault()
            first.focus()
          }
        }
        document.addEventListener('keydown', onKeyDown)
        return () => document.removeEventListener('keydown', onKeyDown)
      }, [snap.open, snap.phase])

      if (!snap.open || snap.phase === 'idle') return null

      const heading = snap.phase === 'confirm'
        ? tr('confirmTitle')
        : snap.phase === 'updating'
          ? tr('updatingTitle')
          : snap.phase === 'done'
            ? tr('doneTitle')
            : snap.phase === 'error'
              ? tr('errorTitle')
              : tr('title')
      let body = null
      let liveText = ''
      if (snap.phase === 'checking') {
        body = h(CheckingView, { snap })
        liveText = snap.checkStage === 'versions' && snap.checkCurrentName !== null
          ? tr('checkingVersions', { current: snap.checkCurrent, total: snap.checkTotal, name: snap.checkCurrentName })
          : tr('checkingInventory')
      } else if (snap.phase === 'ready') {
        body = h(ReadyView, { snap })
        liveText = tr('summary', {
          upgradable: snap.rows.filter(isUpgradableRow).length,
          selected: snap.rows.filter(isSelectedRow).length,
        })
      } else if (snap.phase === 'confirm') {
        body = h(ConfirmView, { snap })
        liveText = tr('confirmTitle')
      } else if (snap.phase === 'updating') {
        body = h(UpdatingView, { snap })
        liveText = snap.currentName !== null
          ? tr('updatingCurrent', { name: snap.currentName, version: snap.currentTarget ?? '' })
          : tr('updatingTitle')
      } else if (snap.phase === 'done') {
        body = h(DoneView, { snap })
        liveText = tr('doneTitle')
      } else if (snap.phase === 'error') {
        body = h(ErrorView, { snap })
        liveText = tr('errorTitle')
      }

      const onBackdropDown = event => {
        if (event.target !== event.currentTarget) return
        if (state.phase === 'updating') return
        if (state.phase === 'confirm') cancelConfirm()
        else closeDialog()
      }

      return h('div', { className: 'dbpu-overlay', onMouseDown: onBackdropDown },
        h('div', {
          ref: dialogRef,
          className: 'dbpu-dialog',
          role: 'dialog',
          'aria-modal': 'true',
          'aria-labelledby': 'dbpu-dialog-title',
          tabIndex: -1,
          'data-dbpu-dialog': snap.phase,
        },
          h('div', { className: 'dbpu-header' },
            h('div', { className: 'dbpu-header-text' },
              h('h2', { id: 'dbpu-dialog-title', className: 'dbpu-title' }, heading),
              h('p', { className: 'dbpu-subtitle' }, tr('subtitle')),
            ),
            h('button', {
              type: 'button',
              className: 'dbpu-close',
              disabled: snap.phase === 'updating',
              'aria-label': tr('close'),
              title: tr('close'),
              onClick: closeDialog,
            }, h(CloseIcon, { size: 17 })),
          ),
          h('div', { className: 'dbpu-body' }, body),
          h(DialogFooter, { snap }),
          h('div', { className: 'dbpu-sr', role: 'status', 'aria-live': 'polite' }, liveText),
        ),
      )
    }

    /* ------------------------------------------------------------------ */
    /* Trigger in the native Plugins toolbar                               */
    /* ------------------------------------------------------------------ */

    function ensureCss() {
      if (typeof document === 'undefined') return
      if (document.querySelector(`style[data-plugin-css="${PLUGIN_ID}"]`) !== null) return
      const style = document.createElement('style')
      style.setAttribute('data-plugin-css', PLUGIN_ID)
      style.textContent = CSS
      ;(document.head ?? document.documentElement).appendChild(style)
    }

    function mountToolbar() {
      if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') {
        return { refresh() {}, dispose() {} }
      }
      const button = document.createElement('button')
      button.type = 'button'
      button.className = 'dbpu-trigger'
      button.setAttribute('data-plugin-toolbar-part', 'batch-update')
      button.setAttribute('data-dbpu-trigger', '')
      const svgNs = 'http://www.w3.org/2000/svg'
      const svg = document.createElementNS(svgNs, 'svg')
      svg.setAttribute('width', '16')
      svg.setAttribute('height', '16')
      svg.setAttribute('viewBox', '0 0 24 24')
      svg.setAttribute('fill', 'none')
      svg.setAttribute('stroke', 'currentColor')
      svg.setAttribute('stroke-width', '1.8')
      svg.setAttribute('stroke-linecap', 'round')
      svg.setAttribute('stroke-linejoin', 'round')
      svg.setAttribute('aria-hidden', 'true')
      svg.setAttribute('focusable', 'false')
      for (const d of ['M12 16V4', 'm7 9 5-5 5 5', 'M4 15v4a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-4']) {
        const path = document.createElementNS(svgNs, 'path')
        path.setAttribute('d', d)
        svg.appendChild(path)
      }
      const label = document.createElement('span')
      button.appendChild(svg)
      button.appendChild(label)

      const refresh = () => {
        const text = tr('trigger')
        label.textContent = text
        button.title = text
        button.setAttribute('aria-label', text)
      }
      const onClick = event => {
        event.preventDefault()
        event.stopPropagation()
        runtime.lang = detectLang(runtime.ctx)
        refresh()
        void openFromToolbar()
      }
      button.addEventListener('click', onClick)

      let scheduled = false
      let disposed = false
      const findToolbar = () => {
        const toolbars = Array.from(document.querySelectorAll('[data-plugin-toolbar]'))
        return toolbars.find(element => !element.hidden && element.getAttribute('aria-hidden') !== 'true') ?? null
      }
      const place = () => {
        scheduled = false
        if (disposed) return
        const toolbar = findToolbar()
        if (toolbar === null) {
          if (button.parentNode !== null) button.parentNode.removeChild(button)
          return
        }
        if (button.parentNode !== toolbar || toolbar.firstElementChild !== button) {
          toolbar.insertBefore(button, toolbar.firstChild)
        }
      }
      const schedule = () => {
        if (scheduled || disposed) return
        scheduled = true
        const defer = typeof requestAnimationFrame === 'function' ? requestAnimationFrame : callback => setTimeout(callback, 16)
        defer(place)
      }
      const observer = new MutationObserver(schedule)
      observer.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['hidden', 'aria-hidden'],
      })
      refresh()
      place()
      return {
        refresh,
        place,
        dispose() {
          disposed = true
          try {
            observer.disconnect()
          } catch {
            // Ignore an already disconnected observer.
          }
          button.removeEventListener('click', onClick)
          if (button.parentNode !== null) button.parentNode.removeChild(button)
        },
      }
    }

    /* ------------------------------------------------------------------ */
    /* Client entry                                                        */
    /* ------------------------------------------------------------------ */

    function apply(ctx) {
      runtime.ctx = ctx
      runtime.remote = ctx?.remote?.pluginManager ?? null
      runtime.rawRemote = null
      runtime.officialTargets = new Map()
      runtime.optimizationEnabled = true
      runtime.storage = null
      runtime.lang = detectLang(ctx)
      const disposeBridge = installNativeBridge(runtime.remote)
      ensureCss()
      let toolbar = { refresh() {}, dispose() {} }
      try {
        toolbar = mountToolbar()
      } catch (error) {
        console.warn('[dsh-better-plugin-management] toolbar mount failed', error)
      }
      try {
        ctx.slots.inject('shell.overlay', () => ctx.slots.register(
          { name: 'shell.overlay', id: `${PLUGIN_ID}.overlay` },
          Overlay,
        ))
      } catch (error) {
        console.warn('[dsh-better-plugin-management] overlay slot registration failed', error)
      }
      let stopLocale = null
      if (typeof ctx?.locale?.subscribe === 'function') {
        try {
          stopLocale = ctx.locale.subscribe(() => {
            runtime.lang = detectLang(ctx)
            toolbar.refresh()
            setState({})
          })
        } catch {
          stopLocale = null
        }
      }
      const cleanup = () => {
        try {
          disposeBridge()
        } catch {
          // Remote bridge already restored.
        }
        try {
          if (typeof stopLocale === 'function') stopLocale()
        } catch {
          // Locale subscription already gone.
        }
        try {
          toolbar.dispose()
        } catch {
          // Toolbar already disposed.
        }
      }
      if (typeof ctx?.effect === 'function') {
        try {
          ctx.effect(() => cleanup, 'dsh-better-plugin-management UI')
        } catch {
          // Lifecycle hook is optional; the module loader still disposes on unload.
        }
      }
      return { cleanup }
    }

    const internals = {
      PLUGIN_ID,
      CACHE_KEY,
      NATIVE_CACHE_KEY,
      CHECK_TTL_MS,
      CACHE_SCHEMA,
      MESSAGES,
      runtime,
      subscribe,
      getSnapshot,
      setState,
      openFromToolbar,
      runCheck,
      retryFailedChecks,
      closeDialog,
      cancelConfirm,
      toggleRow,
      selectAll,
      setTarget,
      requestConfirm,
      toggleReleaseNotes,
      normalizeReleasePayload,
      normalizeVersionList,
      officialVersionList,
      rememberNativeResult,
      nativeResultFor,
      readNativeResults,
      installNativeBridge,
      applyListToRow,
      extractCandidates,
      fingerprintOf,
      defaultChoice,
      isUpgradableRow,
      isSelectableRow,
      isSelectedRow,
      risksOfVersion,
      readCache,
      writeCache,
      clearCache,
      cacheMatches,
      validateCache,
      rowsFromCache,
      buildPlan,
      performUpdate,
      startUpdates,
      retryFailedUpdates,
      retryFailedUpdateAt,
      changeFailed,
      isRetryableFailure,
      Overlay,
      apply,
      mountToolbar,
      ensureCss,
    }

    const mod = { exports: {} }
    mod.exports.name = PLUGIN_ID
    mod.exports.inject = ['slots', 'locale', 'remote', 'remote:pluginManager']
    mod.exports.apply = apply
    Object.defineProperty(mod.exports, '__internals', { value: internals, enumerable: false })
    return mod.exports
  },
})
