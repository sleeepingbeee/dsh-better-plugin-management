# dsh-batch-plugin-update

[简体中文](README.zh.md) · [MIT License](LICENSE) · [Changelog](CHANGELOG.md)

A batch updater for DeepSeek Harness (DSH) plugins. It adds a **Batch Update Plugins** button to the native **Plugins → My plugins** toolbar, immediately to the left of the native Refresh button. One dialog lets you review available upgrades, choose versions, read release notes, and update several plugins at once.

![Batch update dialog](docs/screenshots/batch-update-dialog.png)

![Actual batch update result](docs/screenshots/update-result.png)

## Features

- **Native placement**: the button lives in the native installed-plugins toolbar, follows DSH theme tokens, does not hide or replace Refresh / Add plugin, and is localized in Chinese and English.
- **Ten-minute check cache**: a click reuses the last complete check when it is less than ten minutes old and the names and versions of installed third-party npm plugins are unchanged. Installing, removing or upgrading a plugin invalidates the cache when its name or version changes; merely enabling or disabling a plugin does not. Incomplete checks are never cached.
- **All reported upgrades**: each updatable plugin shows its installed version and every higher version returned by the DSH plugin manager. Badges identify prereleases, deprecated versions, versions incompatible with this DSH and non-bundle packages; a note is shown when upstream omitted older candidates.
- **Conservative defaults**: the newest stable usable version is selected by default. A plugin with only risky versions remains visible but unchecked. Non-bundle versions cannot be selected.
- **Per-plugin control**: choose a target version from a dropdown and tick individual plugins. Select all only selects currently installable entries.
- **Lazy release notes**: every plugin has a **What's new** button for its chosen target version. The dialog requests notes only when expanded, prefers the GitHub Release whose tag exactly matches that version, and falls back gracefully to npm, repository and Releases links when no match or no metadata is available.
- **Safe batching**: after explicit confirmation, selected plugins are updated sequentially. A failure does not stop other plugins. This plugin updates itself last and only after all other selected plugins. Retry one failure or only the failed items afterwards. If DSH's native manager could not even restore the previous version, the result says the plugin may now be uninstalled and directs you to reinstall it from the native Plugins page.
- **Native semantics preserved**: updates run through the DSH plugin manager remote API, without bypassing compatibility checks or version exemptions. Skipped build scripts reported by DSH are surfaced for manual approval in the native Plugins page; nothing is approved automatically.

## Requirements

- Verified on DeepSeek Harness `0.4.0-rc.1` desktop. DSH must expose the plugin manager `listBundles`, `listVersions` and `updateBundle` remote methods, plus client slots and localization.
- Node.js 22+ in the DSH host runtime. No runtime dependencies and no build step.
- Only plugins DSH classifies as installed, third-party, and updating from the npm registry are handled. Git or local plugins and official built-in components are excluded.

## Installation

1. Open **Plugins** in DSH and choose **+ Add plugin**.
2. Search for and install `dsh-batch-plugin-update`; on a development machine you can also install an `npm pack` tarball through the local-file option.
3. Enable it if it is not active.
4. Open **Plugins → My plugins**. **Batch Update Plugins** appears immediately left of Refresh.

## Usage

### Check cache and dialog

On each click the plugin reads DSH's installed plugin inventory and reuses the persisted complete check only when it is under ten minutes old and the inventory is unchanged. Otherwise it queries the npm registry for every installed third-party npm plugin whose native update source is the registry.

- A partial check with per-plugin errors is shown but not cached; retry the failed lookups to complete it.
- The dialog has two areas: updatable plugins and plugins with no reported update. Plugins whose lookup failed include the reason and a retry action.
- If there is nothing to upgrade, the dialog says so and offers a fresh check.

### Selecting and updating

1. Tick the plugins to update and pick a target version for each if needed.
2. **Select all** ticks every currently installable entry; clicking again clears the selection.
3. **Update selected** opens a confirmation list of exact package names and target versions. Nothing changes until you confirm.
4. Updates execute one at a time, with live progress. Keep DSH open. Progress and results live only in the current page state and are lost if the page reloads. Updating this plugin itself may reload the interface, so the dialog state may not survive; reopen it after a reload to verify installed versions. Some updates require a DSH restart.
5. Results distinguish success, failure and restart-required. You can retry one eligible failure or retry all eligible failures. Retries skip an item whose previous version also failed to restore and keep this plugin last. When the native result says the old version was not restored, the item explains that the plugin may now be uninstalled and asks you to check and reinstall it on the native Plugins page; no in-place retry or build-script approval prompt is offered for that item.
6. Native failure codes are mapped to specific Chinese/English explanations where known, while retaining the diagnostic and error code for troubleshooting.

### Risk badges

| Badge | Meaning |
| --- | --- |
| Prerelease | The version carries a prerelease identifier and might be unstable. |
| Deprecated | npm marks that version deprecated; hover for the message. |
| Incompatible | DSH considers it incompatible with the running host; an explicit attempt may still be refused by the native check. |
| Not a bundle | The package version does not ship a DSH plugin bundle and cannot be selected. |

### Release notes

The dialog calls the local `GET /api/dsh-batch-plugin-update/release-notes?name=<package>&version=<version>` route only for a version you expand. The host reads that exact version's npm manifest, requires a GitHub repository URL, and searches GitHub Releases for an exact tag match (so `1.2.30` never matches `1.2.3`). Drafts are skipped.

A match shows the release title, publish time, plain-text body, GitHub Release, npm, repository and Releases links. The body is truncated at 60,000 characters with a visible notice. It is rendered as inert text, never parsed as HTML or executed as Markdown.

A graceful fallback still shows links and explains whether the repository metadata is missing, not on GitHub, the registry lookup failed, no release matched, GitHub was rate-limited or unauthorized, or the request timed out. Only a transport failure reaching this plugin's own local route displays a retry button.

The host caches successful notes for 10 minutes, fallbacks for 30 seconds, and keeps at most 200 entries. Expanding a different target version fetches notes for that version.

## GitHub token

Unauthenticated GitHub API limits are low. To raise them, set one of the following environment variables in the environment that starts DSH. The first non-empty value is used:

1. `DSH_BATCH_UPDATE_GITHUB_TOKEN`
2. `DSH_GITHUB_TOKEN`
3. `GITHUB_TOKEN`
4. `GH_TOKEN`

The token is sent only to `https://api.github.com`, never to npm, never written to responses, logs, browser storage or UI errors. The plugin does not read `gh` CLI credentials. A token is optional; without one, rate-limited lookups fall back to links.

## Privacy and network

- No telemetry, remote scripts, remote fonts or remote styles. The entire UI ships inside the package.
- Version checks and installations are performed by DSH's native plugin manager through its remote API. The host contacts npm and GitHub directly only for release notes you request; the health route makes no external requests.
- Browser `localStorage` stores only the last complete check: installed plugin names and versions, candidate version and risk metadata, the check time and the plugin-inventory fingerprint. It stores no tokens or release-note bodies.
- The release-notes host route accepts only loopback requests with a valid Host, non-cross-site fetch metadata and, when present, a same-host Origin. It does not proxy arbitrary URLs; it contacts only fixed npm registry and GitHub API origins.

## Limitations

- Candidate versions come entirely from native `listVersions`; the plugin cannot show versions omitted upstream and only reports the omitted count.
- GitHub release lookup depends on npm repository metadata and tag conventions. Private repositories, missing Releases or repository fields, non-GitHub hosts or non-matching tags produce fallback links.
- Updates are sequential. DSH controls module hot replacement and restart behavior; this plugin never restarts DSH automatically.
- No downgrade, automatic rollback, automatic build-script approval or npm configuration management is provided; use native DSH for those operations.
- The release-notes route accepts loopback requests only. If the DSH Web GUI is opened from another machine on the LAN or through a non-loopback address, expanding release notes returns 403; open the GUI on the host running DSH.
- Do not run batch updates from multiple browser tabs or windows at once. The check cache is designed for a single-page flow; an older dialog in another window is not synchronized, and the native version check rejects a duplicate update, but stale status text may remain in that window.

## Development

Tested with Node.js 24.22.3 and npm 11.19.1. The product requires Node.js 22+ and has no third-party install dependencies.

```powershell
npm run check
npm test
npm pack --dry-run
```

- `lib/index.js`: Cordis host plugin registering the loopback release-notes route.
- `lib/release-notes.js`: npm → GitHub Release lookup, graceful fallback, cache, timeouts and token handling.
- `lib/client.js`: browser module with toolbar injection, dialog, state machine, native remote calls and Chinese/English text.
- `test/client.test.mjs`, `test/host.test.mjs`: offline logic and route tests.
- `locale/zh.json`, `locale/en.json`, `icon.svg`: plugin listing metadata.

Local package smoke test:

```powershell
npm pack
# DSH → Plugins → + Add plugin → install from local file → select the generated .tgz
```

## Publishing

See [docs/PUBLISHING.md](docs/PUBLISHING.md). The repository includes GitHub Actions CI and a tag-triggered npm Trusted Publishing (OIDC) workflow. The maintainer must create the GitHub repository, perform the first npm publication and configure the Trusted Publisher; later `v*` tags publish automatically.

## License

[MIT](LICENSE) © 2026 sleeepingbeee
