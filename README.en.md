# dsh-better-plugin-management

[简体中文](README.md) · [MIT License](LICENSE) · [Changelog](CHANGELOG.md)

A plugin management enhancement tool for DeepSeek Harness (DSH), displayed as **Better Plugin Management**, with its first batch-upgrade component named **Batch Plugin Upgrade**. It adds a **Batch Update Plugins** button to the native **Plugins → My plugins** toolbar, immediately to the left of the native Refresh button. One dialog lets you review available upgrades for third-party npm plugins and official plugins (including official connectors and independently updatable plugins offered by the running DSH catalog), choose versions, read release notes, and update several plugins at once. The package also includes an independently switchable **Refresh Optimization** component that augments native Refresh and shares version-check results.

![Batch update dialog](docs/screenshots/batch-update-dialog.png)

![Actual batch update result](docs/screenshots/update-result.png)

![Native refresh results reused by the batch dialog](docs/screenshots/native-cache-reuse.png)

## Features

- **Native placement**: the button lives in the native installed-plugins toolbar, follows DSH theme tokens, does not hide or replace Refresh / Add plugin, and is localized in Chinese and English.
- **DSH-version-bound ten-minute cache with native result sharing**: a click first reuses this plugin's own complete check when it is less than ten minutes old, the inventory is unchanged and it was recorded under the same running DSH version. When no complete result is available, it reads the version results that DSH's native Refresh obtained within the last ten minutes, again only when they were recorded under the same running DSH version. A shared entry is reused only for the same installed version and a fresh, valid native result; expired or corrupt entries, entries for another version and entries from another DSH version are ignored and rechecked. If the running DSH version cannot be read, neither cache is reused and no new cache is written. If every queried entry comes from that native scan, the dialog says **Reused DSH native check result** and makes no npm requests; this plugin only fills gaps that the native result does not cover. The inventory fingerprint includes installed third-party and official-connector names/versions plus catalog official targets, install sources and enabled states. Incomplete checks are never saved as this plugin's complete cache.
- **Refresh Optimization component**: `cordis.patch.yml` registers two independently switchable components, **Batch Plugin Upgrade** and **Refresh Optimization**. With Refresh Optimization enabled, native DSH Refresh also includes installed, independently updatable official plugins whose version lags the running catalog target. It keeps the native version source, update buttons and compatibility safeguards; official connectors already use the native npm version check. Native version results, together with the running DSH version, are shared with Batch Plugin Upgrade's ten-minute reuse. Disabling Refresh Optimization restores native default behavior, including stopping the official-catalog additions and result sharing; Batch Plugin Upgrade can still perform and cache its own queries.
- **Reported upgrade choices**: each third-party plugin and official connector shows its installed version and every higher version returned by the DSH plugin manager. Badges identify prereleases, deprecated versions, versions incompatible with this DSH and non-bundle packages; a note is shown when upstream omitted older candidates. Each official plugin paired with the running DSH catalog shows its installed version and the single official target supplied by that catalog, marked **Official** and **Official matched release**. Official connectors carry the **Official** badge, while their version list follows npm releases.
- **Defaults that follow the source**: third-party plugins and official connectors default to the newest stable usable version; a plugin with only risky versions remains visible but unchecked, and non-bundle versions cannot be selected. A catalog-paired official target is checked by default even when its version has a prerelease tag. Built-in official plugins shipped with DSH are not listed and update with DSH itself.
- **Per-plugin control**: choose a target version from a dropdown and tick individual plugins. Select all only selects currently installable entries.
- **Lazy release notes**: every plugin has a **What's new** button for its chosen target version. The dialog requests notes only when expanded, prefers the GitHub Release whose tag exactly matches that version, and falls back gracefully to npm, repository and Releases links when no match or no metadata is available.
- **Safe batching**: after explicit confirmation, selected plugins are updated sequentially. A failure does not stop other plugins. Third-party plugins and official connectors use native `updateBundle`. Only catalog-paired official plugins for which the running DSH provides `installTarget` use native `removeBundle` and `installBundle` to reinstall the matched version with their enabled state; a failed install attempts to restore the old version. This plugin updates itself last and only after all other selected plugins. Retry one failure or only the failed items afterwards; items whose old version could not be restored, or whose install outcome is uncertain, are clearly reported and excluded from in-place retry.
- **Pre-update dependency connectivity check**: when the confirmation screen opens, before any update starts, the host reads the current profile's `package.json` and finds plugin dependencies installed from remote URL or Git specs, such as the `dsh-continuous-mode` GitHub `releases/latest` link that can stall DSH's whole-profile `pnpm install`. It probes each found remote address in parallel (HEAD, falling back to a Range GET when HEAD is rejected). Probes use an HTTP proxy configured in the host environment when available (`HTTPS_PROXY`, `HTTP_PROXY`, `ALL_PROXY` and their lowercase forms, honoring `NO_PROXY`), and fall back on Windows to the system HTTP proxy setting; a dependency reachable through the proxy counts as reachable and does not block updating, and the dialog notes which proxy was used. If any is unreachable, the dialog explains that updating any plugin makes DSH resolve every dependency in the profile again, so these unreachable remote dependencies may make this update hang or fail, lists the affected dependencies and pauses updating. Fix your network and click **Check again**, or tick **I understand the risk and still want to update the selected plugins (ignoring unreachable remote dependencies)** to update the selected plugins anyway. Check results are never cached; if the check service itself is unavailable, the dialog only warns and updating stays possible.
- **Per-plugin update timeout with live countdown**: each plugin has a three-minute default deadline, shown as a countdown for the current plugin in the updating dialog. When it passes, the plugin asks DSH to cancel that install request and waits up to 15 seconds more for a verdict, then reports a timeout failure for that plugin and continues with the next one. If the host actually finished the update by then, the real success or restart-required result is shown with a note that the deadline had elapsed. If cancellation is not confirmed within the grace period, the dialog warns that the plugin may still finish in the background.
- **Skip or stop while updating**: during an update you can choose **Skip current plugin** or **Stop all updates**. Both ask for confirmation and warn that the host may not be able to interrupt a plugin that is being removed, restored or finishing installation (it can still complete in the background). Skipping records the current plugin as skipped and starts the next; stopping records it as stopped and never starts the remaining plugins. Skipped and stopped entries appear in the final summary and are excluded from failure retries.
- **Native semantics preserved**: updates run through the DSH plugin manager remote API, without bypassing compatibility checks or version exemptions. Skipped build scripts reported by DSH are surfaced for manual approval in the native Plugins page; nothing is approved automatically.

## Requirements

- Verified on DeepSeek Harness `0.4.0-rc.1` and `0.4.1-alpha.1` desktop; `0.4.2` adapts to the Cordis lifecycle change in `0.4.1-alpha.2` (a function plugin's `apply()` may only return nothing or a valid effect). DSH must expose the plugin manager `listBundles`, `listVersions` and `updateBundle` remote methods; updating catalog-paired official plugins also requires `removeBundle` and `installBundle`, and interrupting a running update tries the native `cancelInstall` method. Client slots, localization and the native Refresh version-check flow are required as well. Refresh Optimization wraps the client's current plugin-manager remote object, restores it when the plugin is disabled or disposed, and targets the verified DSH versions; compatibility with future DSH releases that change those internals is not guaranteed. Cache version binding reads the running version from the Web boot manifest (`window.__DSH_BOOT__.release.version`) and falls back to fresh checks when it is absent. The pre-update dependency connectivity check gets the profile directory from DSH's `profileContext`; when it is missing the dialog reports the check as unavailable without blocking updates. Connectivity probes can go through an HTTP proxy: the host environment's `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY` (including lowercase forms) are checked first, honoring `NO_PROXY`; on Windows the system HTTP proxy setting is used when no environment proxy is configured. SOCKS proxies and PAC scripts are not supported. Proxy credentials may be embedded in the proxy URL; they are never shown in the report and are not forwarded to the target site.
- Node.js 22+ in the DSH host runtime. No runtime dependencies and no build step.
- Third-party plugins and official connectors are selected from entries DSH classifies as installed and updating from the npm registry. Connectors whose names start with `@deepseek-ai/dsh-` are labelled official in the interface but keep the native npm update path. Catalog-paired official plugins are handled only when DSH classifies them as installed, removable, not built into the installation (independently updatable), not read-only, and provides a valid `installTarget`. Git or local plugins and built-in official components are excluded.

## Installation

1. Open **Plugins** in DSH and choose **+ Add plugin**.
2. Search for and install `dsh-better-plugin-management`; on a development machine you can also install an `npm pack` tarball through the local-file option.
3. Enable it if it is not active. Its details list two components, **Batch Plugin Upgrade** and **Refresh Optimization**. Keep both enabled to augment native Refresh; disable Refresh Optimization if you only want the standalone batch dialog.
4. Open **Plugins → My plugins**. **Batch Update Plugins** appears immediately left of Refresh.

## Usage

### Check cache and dialog

On each click the plugin reads DSH's installed plugin inventory and the running DSH version, then checks its own persisted complete result first. If that result is under ten minutes old, the inventory is unchanged and it was recorded under the same running DSH version, the dialog opens immediately. Otherwise it consults the native version results recorded by Refresh Optimization when that component is enabled, the entry is under ten minutes old, the installed version matches and the entry was recorded under the same running DSH version. Entries without a fresh matching native result are queried from the npm registry. If the running DSH version cannot be read, neither cache is reused and no new cache is written. Catalog-paired official plugins are not looked up on npm: the running DSH catalog's `installTarget` is compared with the installed version. **Recheck** bypasses both caches and performs fresh queries. Changing DSH versions therefore always triggers fresh checks for both caches.

- A partial check with per-plugin errors is shown but not cached; retry the failed lookups to complete it.
- When upgrades exist, the dialog shows the updatable and selected counts followed by the plugin rows. Plugins whose lookup failed are listed separately with the reason and a retry action, while successfully checked rows remain available.
- If there is nothing to upgrade and no check failed, the dialog says so, shows how many independently updatable plugins were checked, and offers a fresh check. When official entries are present, it also explains that built-in official plugins are not listed separately.

### Selecting and updating

1. Tick the plugins to update and pick a target version for each if needed.
2. **Select all** ticks every currently installable entry; clicking again clears the selection.
3. **Update selected** opens a confirmation list of exact package names and target versions; official entries carry an **Official** badge. Opening it also runs the pre-update connectivity check described below. Nothing changes until you confirm.
4. Updates execute one at a time, with live progress, a per-plugin timeout countdown and controls to skip the current plugin or stop all updates. Keep DSH open. Progress and results live only in the current page state and are lost if the page reloads. Updating this plugin itself may reload the interface, so the dialog state may not survive; reopen it after a reload to verify installed versions. Some updates require a DSH restart.
5. Results distinguish success, failure, restart-required, skipped and stopped. You can retry one eligible failure or retry all eligible failures. Retries skip ineligible items, skipped or stopped entries and keep this plugin last.
6. For third-party plugins and official connectors, the native update flow handles restoring the previous version. If that restore also fails, the item explains that the plugin may now be uninstalled and asks you to check and reinstall it on the native Plugins page; no in-place retry or build-script approval prompt is offered for it. For catalog-paired official plugins, a failed install attempts to restore the old version with its enabled state. A successful restore is reported and the row can be retried; a failed restore or uncertain install outcome is reported as possibly incomplete, is not retried automatically, and should be checked and handled on the native Plugins page after a fresh check.
7. Native failure codes are mapped to specific Chinese/English explanations where known, while retaining the diagnostic and error code for troubleshooting.

### Pre-update dependency connectivity check

When you open the confirmation list, the host reads the current profile's `package.json` and finds dependencies installed from remote addresses: HTTP/HTTPS URLs, `git+https://`, `git://`, `git+ssh://`, `ssh://`, `github:owner/repo`, `gitlab:`/`bitbucket:` shortcuts and similar Git specs. Registry versions, `file:`, `link:`, `portal:`, `workspace:`, `npm:`, `catalog:`, `patch:`, `yarn:`, `pnpm:` and `bun:` specs are ignored. This is the same class of dependency as the `dsh-continuous-mode` GitHub `releases/latest` link behind the plugin-install stall: every DSH plugin install runs a profile-wide `pnpm install`, so a remote URL that cannot be reached can block unrelated plugin installs and updates, even when that dependency is not one of the selected updates.

Each found dependency is probed in parallel with a HEAD request, falling back to a GET with `Range: bytes=0-0` when the server rejects HEAD. A 2xx or 3xx response counts as reachable. The preflight runs through this plugin's local read-only route `GET /api/dsh-better-plugin-management/preflight`, is never cached and writes no logs; URL credentials are stripped from the report.

Probes prefer an HTTP proxy configured for the host: `HTTPS_PROXY`/`https_proxy`, `ALL_PROXY`/`all_proxy` and `HTTP_PROXY`/`http_proxy` environment variables are checked first (honoring `NO_PROXY`/`no_proxy`); on Windows, when no environment proxy is configured, the system proxy setting is read from `Internet Settings` (`ProxyEnable`/`ProxyServer`). Only HTTP proxy addresses are supported (the `http://` prefix may be omitted, and proxy credentials may be embedded in the URL); SOCKS proxies and PAC scripts are not supported. A dependency reached through the proxy counts as reachable and does not block updating; the dialog and report note which proxy was used, without credentials. Direct probes time out after 6 seconds by default; proxied probes allow 15 seconds because the first proxy tunnel or cold start can be slow. Timed-out or failed items can be re-probed with **Check again** once the network is ready.

- If there are no remote dependencies, or all are reachable (including through a proxy), the dialog reports that the check passed. Even when the check passes, it explains why the check is needed: every plugin install makes DSH re-resolve all profile dependencies, and a GitHub or remote-URL dependency that cannot be reached can stall, slow down or time out the update even when the plugins being updated are unrelated.
- If any is unreachable, the dialog lists each one with **Unreachable** (or **Unreachable via proxy** when a proxy was used) and pauses updating until you tick **I understand the risk and still want to update the selected plugins (ignoring unreachable remote dependencies)**. The warning explains that the unreachable dependencies are not part of this update list, but DSH still resolves them while installing: continuing does not fix the network, and the selected plugins may still time out or fail to update. **Check again** reruns the probes manually after you fix the network or proxy. Dependencies reachable through the proxy are marked **Reachable via proxy** and are not counted as unreachable.
- If the dependency connectivity check is unavailable or fails, the dialog warns that it could not be verified but does not block updating.

### Per-plugin timeout, skipping and stopping

Each plugin update has a three-minute deadline, and the updating dialog shows the remaining countdown for the current plugin. When it passes, the plugin asks DSH to cancel that install request and waits up to 15 seconds for a verdict, then reports a timeout failure for the current plugin and continues with the next. If DSH finishes the update after the deadline, the real success or restart-required result is shown with a note that the timeout had elapsed. If DSH does not confirm cancellation within the grace period, the dialog reports the timeout and warns that the plugin may still finish in the background.

While an update is running, **Skip current plugin** and **Stop all updates** are available. Both open a confirmation warning that the host may not be able to interrupt a plugin that is being removed, restored or finishing installation, so it may still complete in the background.

- Skipping records the current plugin as **Skipped** and moves on to the next plugin.
- Stopping records the current plugin as **Stopped** and never starts the remaining plugins; the final summary counts them as skipped or not run.
- Skipped and stopped entries are never retried by the failure-retry actions.

### Risk badges

| Badge | Meaning |
| --- | --- |
| Prerelease | The version carries a prerelease identifier and might be unstable. |
| Deprecated | npm marks that version deprecated; hover for the message. |
| Incompatible | DSH considers it incompatible with the running host; an explicit attempt may still be refused by the native check. |
| Not a bundle | The package version does not ship a DSH plugin bundle and cannot be selected. |

A catalog-paired official target displays an **Official matched release** badge instead of the generic stable/prerelease risk badges: the running DSH catalog selected that release, so a prerelease version can still be the correct matched target. Official connectors choose versions from npm releases and keep the generic stable and prerelease badges and default-selection rules used for third-party plugins.

### Release notes

The dialog calls the local `GET /api/dsh-better-plugin-management/release-notes?name=<package>&version=<version>` route only for a version you expand. The host reads that exact version's npm manifest, requires a GitHub repository URL, and searches GitHub Releases for an exact tag match (so `1.2.30` never matches `1.2.3`). Drafts are skipped.

A match shows the release title, publish time, plain-text body, GitHub Release, npm, repository and Releases links. The body is truncated at 60,000 characters with a visible notice. It is rendered as inert text, never parsed as HTML or executed as Markdown.

A graceful fallback still shows links and explains whether the repository metadata is missing, not on GitHub, the registry lookup failed, no release matched, GitHub was rate-limited or unauthorized, or the request timed out. Only a transport failure reaching this plugin's own local route displays a retry button.

The host caches successful notes for 10 minutes, fallbacks for 30 seconds, and keeps at most 200 entries. Expanding a different target version fetches notes for that version.

## GitHub token

Unauthenticated GitHub API limits are low. To raise them, set one of the following environment variables in the environment that starts DSH. The first non-empty value is used:

1. `DSH_BETTER_PLUGIN_MANAGEMENT_GITHUB_TOKEN`
2. `DSH_GITHUB_TOKEN`
3. `GITHUB_TOKEN`
4. `GH_TOKEN`

The token is sent only to `https://api.github.com`, never to npm, never written to responses, logs, browser storage or UI errors. The plugin does not read `gh` CLI credentials. A token is optional; without one, rate-limited lookups fall back to links.

## Privacy and network

- No telemetry, remote scripts, remote fonts or remote styles. The entire UI ships inside the package.
- Version checks and installations are performed by DSH's native plugin manager through its remote API, including the native remove/install methods for catalog-paired official plugins, the native update method for official connectors and the native cancel method for stopping a current update. The host contacts npm and GitHub directly only for release notes you request. The preflight route reads only the current profile's `package.json` and sends HEAD (or Range GET) probes to the remote dependency addresses found there; when an HTTP proxy is configured for the host, probe requests go through that proxy, and proxy credentials are used only to authenticate to the proxy, never forwarded to the target site and never written to the report, UI or logs. The health route makes no external requests.
- With Refresh Optimization enabled, this plugin only wraps DSH plugin-manager remote calls in the browser and shares the native refresh version results with the batch dialog. It does not rewrite DSH installation files or relax native compatibility checks. Browser `localStorage` stores this plugin's last complete check (installed names and versions, the DSH version that produced it, catalog official targets and install sources, enabled states, candidate version and risk metadata, check time and inventory fingerprint) and the native version results (including their DSH version) and scan time. Neither cache contains tokens or release-note bodies.
- The release-notes and preflight host routes accept only loopback requests with a valid Host, non-cross-site fetch metadata and, when present, a same-host Origin. They do not proxy arbitrary URLs; release notes contact only fixed npm registry and GitHub API origins, and preflight contacts only the remote dependency addresses found in the profile manifest.

## Limitations

- Candidate versions for third-party plugins and official connectors come entirely from native `listVersions`; the plugin cannot show versions omitted upstream and only reports the omitted count. Catalog-paired official plugins can only target the single official version supplied by the running DSH catalog, not choose other higher versions as npm packages can.
- Refresh Optimization relies on DSH `0.4.0-rc.1` native refresh and desktop remote-call behavior. If a DSH upgrade changes those internals or the version-result format, the native augmentation may stop working and this plugin will need an update; compatibility with future DSH releases is subject to verification.
- GitHub release lookup depends on npm repository metadata and tag conventions. Private repositories, missing Releases or repository fields, non-GitHub hosts or non-matching tags produce fallback links.
- Updates are sequential. DSH controls module hot replacement and restart behavior; this plugin never restarts DSH automatically.
- No user-requested downgrade, manual rollback, automatic build-script approval or npm configuration management is provided. The only rollback attempt is the restore of the previous official version after a failed install described above; use native DSH for other operations.
- The release-notes route accepts loopback requests only. If the DSH Web GUI is opened from another machine on the LAN or through a non-loopback address, expanding release notes returns 403; open the GUI on the host running DSH.
- Do not run batch updates from multiple browser tabs or windows at once. The check cache is designed for a single-page flow; an older dialog in another window is not synchronized, and the native version check rejects a duplicate update, but stale status text may remain in that window.
- The pre-update dependency connectivity check covers only remote URL and Git dependencies declared in the current profile's `package.json`; it cannot see registry packages, private registries that need credentials, or transitive dependencies. Probes use HEAD with a Range GET fallback, so a host that rejects both can be reported unreachable even though pnpm might download from it; the explicit risk confirmation for updating the selected plugins remains available. Credentials embedded in a dependency URL are stripped and not used for probing. Proxy detection supports HTTP proxy addresses only, not SOCKS proxies or PAC scripts; on Windows only the static proxy registry values are read (not the `ProxyOverride` bypass list or per-connection settings). Proxied HTTPS probes do not verify the target certificate because they carry no plugin credentials or authentication data; a misconfigured or unavailable host proxy can make an otherwise reachable dependency appear unreachable, so adjust the host environment variables or `NO_PROXY`, or tick the risk confirmation to continue updating.
- Per-plugin timeout and cancellation depend on DSH's host behavior: an install that has already entered removing, restoring or finalising phases may not be interruptible. After a skip, stop or timeout the plugin can still finish in the background; check its state on the native Plugins page. The defaults are three minutes per plugin plus up to 15 seconds of cancellation grace.
- Cache reuse depends on the running DSH version from the Web boot manifest (`window.__DSH_BOOT__.release.version`). A DSH build that publishes no version gets no cache reuse or persistence and checks again on every click.

## Development

Tested with Node.js 24.22.3 and npm 11.19.1. The product requires Node.js 22+ and has no third-party install dependencies.

```powershell
npm run check
npm test
npm pack --dry-run
```

- `lib/index.js`: Cordis host plugin registering the loopback release-notes and dependency-check routes.
- `lib/release-notes.js`: npm → GitHub Release lookup, graceful fallback, cache, timeouts and token handling.
- `lib/preflight.js`: profile dependency scanner, host HTTP proxy detection (environment and Windows system proxy), credential-redacting connectivity probes and the dependency connectivity check service.
- `lib/client.js`: browser module with toolbar injection, dialog, state machine, native remote calls, the native-refresh bridge and shared cache.
- `lib/refresh-optimization.js`: entry point for the independent Refresh Optimization Cordis host component.
- `test/client.test.mjs`, `test/host.test.mjs`, `test/preflight.test.mjs`, `test/packaging.test.mjs`: 107 offline logic and route tests (43 client, 36 host, 24 dependency-check, 4 packaging contracts).
- `locale/zh.json`, `locale/en.json`, `locale-refresh/zh.json`, `locale-refresh/en.json`, `icon.svg`: listing metadata for both components.

Local package smoke test:

```powershell
npm pack
# DSH → Plugins → + Add plugin → install from local file → select the generated .tgz
```

## Publishing

See [docs/PUBLISHING.md](docs/PUBLISHING.md). The repository includes GitHub Actions CI and a tag-triggered npm Trusted Publishing (OIDC) workflow. The maintainer must create the GitHub repository, perform the first npm publication and configure the Trusted Publisher; later `v*` tags publish automatically.

## License

[MIT](LICENSE) © 2026 sleeepingbeee
