<!-- docs-language-switch -->
<div align="center">
English | <a href="./update-center.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Update Center

On Windows x64, open **Plugins → Update**, or use the shortcut on Home or in the tray menu. If your current installation predates Update Center, install the [latest official release](https://github.com/vb2250158/RabiRoute/releases/latest) once. After that, the local application checks, selects, installs and verifies updates without invoking an Agent or consuming model credits.

## Choose an action

| Your goal | Action | Result |
| --- | --- | --- |
| Keep the whole installation up to date | Update all | Find the latest compatible Host and plugin combination. Restart once if the Host changes. |
| Keep this Host | Plugins only | Choose compatible plugin versions from signed history and activate them when idle. |
| Keep current plugin versions | Host only | Upgrade only when the enabled plugins can run on the new Host. The page explains any conflict. |

For example, suppose plugin 2.1.0 needs Host 1.5.0 and plugin 2.0.3 still works on your current Host 1.4.0. **Plugins only** chooses 2.0.3. **Update all** can select Host 1.5.0 with plugin 2.1.0 if the other dependencies allow it.

Use **Compare** to review all three plans. Open a plugin to see its versions, requirements and optional integrations. Pin its current version to keep it during manual and automatic updates. Disabled plugins stay disabled. Removed plugins are never reinstalled automatically.

- **Requirements** can include a Host version, components, plugins or capability providers. Review additional installations and new permissions before proceeding. If you try to remove or disable a required provider, the page identifies the affected plugin.
- **Optional integrations** add features. For instance, the desktop companion works without speech and can read replies aloud when speech is available. Optional integrations never trigger extra installations.

## Automate updates

Open **Auto-update** to select a channel and a policy. The default is to check GitHub Stable about every six hours and notify you. You can also check manually, update compatible plugins automatically, or update everything automatically. The preview channel requires a signed preview release.

RabiRoute downloads and verifies the files, then waits for active tasks to finish. You can cancel while downloading or waiting. Let installation finish once the switch begins. The page tries to reconnect after a Host restart. If the plan needs additional components or permissions, automatic installation waits for your review.

## Troubleshooting

- **GitHub is unreachable.** Check your network or proxy and check again. An invalid signature, expired catalog or mismatched file digest stops installation.
- **Partial success.** Open History to see what changed. If a plugin group fails verification, RabiRoute attempts to restore that group. Independent groups can stay updated.
- **Undo an update.** Open History and choose the restore action for the last successful update. If plugin settings or installed versions changed later, or a trusted recovery package is missing, check the current installation before proceeding.
- **No Host upgrade offered.** Older installations absent from signed history, custom source environments and private upgrade channels may require [installation checks](../INSTALL_en.md). Update Center respects declared compatibility and never downgrades automatically.

## For plugin authors

Open the publisher view in plugin details. Set the Host range, add required or optional components and plugins, and describe the feature each integration adds. The preview evaluates these rules on this computer. Export `update.json` to `plugins/updates/<plugin-id>/update.json`. Exporting a file leaves the running plugin and GitHub unchanged.

For a native plugin, run `node scripts/bump-plugin-version.mjs <plugin-id> <version>` from the source root. If an update declaration exists, the script checks its identity and version against the current manifest, updates its version and preserves the Host range and capability requirements. If the declaration is missing, export it from the publisher view before a standalone release.

```json
{
  "schemaVersion": 1,
  "pluginId": "example.calendar",
  "version": "2.1.0",
  "host": ">=1.5.0 <2.0.0",
  "components": [{ "id": "node", "range": ">=22.0.0" }],
  "plugins": [
    { "id": "example.storage", "range": ">=1.0.0 <2.0.0" },
    { "id": "example.speech", "range": ">=1.1.0", "optional": true, "feature": "Read today’s events aloud" }
  ]
}
```

Use three numeric version parts. Set an exact version or combine `>`, `>=`, `<`, `<=` and `=` comparisons with spaces. The ID and version must match the runtime manifest. Keep capability declarations in `requires` and `optional` in `rabi.plugin.json`. Use `providers` to constrain a provider and its version and `features` to describe optional capabilities. See the [desktop companion example](../plugins/updates/io.rabiroute.manager.desktop-pet/update.json) and [plugin collaboration](host-plugin-boundaries_en.md).

Without an explicit range, a standalone package supports only the Host releases that tested those exact files. If the plugin source, manifest and compatibility rules stay unchanged, a shared SDK update can still produce a different build bundled with a new Host. The catalog records its digest separately and preserves the original standalone archive. Bump the plugin version when changing its source or dependency rules.

If your local files differ from a signed build of the same version, use **Review local packages** to check the list before you approve the switch. The new Host uses its bundled build and preserves your files and settings. Restoring the previous Host restores its package selections. A pinned local build with unconfirmed compatibility postpones the Host upgrade.

## Switch between installed builds of the same version

When a managed plugin and the current Windows release contain different builds of the same version, use the local plugin management API to choose one. This action requires the installed release’s default profile and an active, idle instance. Its version, permissions and runtime manifest must match. The operation rejects packages shared by several instances of the same version. Disabled instances, version pins, settings and grants stay unchanged.

1. Over loopback, read `GET /api/plugins/instances`. Record `revision` and the instance's `version`, `pinned` and `runningPackageHash`. Check `releaseId` and `payloadSha256` in the running release manifest. Use `hashPluginPackage` to verify the bundled package.
2. Send `expectedRevision` and `installedSource` to `PATCH /api/plugins/instances/{instanceId}`. The latter contains only `target` (use `bundled`), `expectedVersion`, `expectedPinned`, `releaseId`, `payloadSha256`, `runningPackageHash` and `targetPackageHash`. Retain the receipt and both digests.
3. Check `packagePreference`, `approvedPackageHash`, `runningPackageHash`, `runningVersion`, `status`, active Gateways and Web resources. On timeout check the original operation. To restore the managed package, use the latest revision, set `target` to `restore` and supply the current and previous hashes in that order.

The update service records a receipt before writing the selection. It checks installed files against the release manifest and any matching signed catalog entry. Both selection and restoration bind the exact directory and digest and advance the revision. If files change or disappear, the loader rejects other sources.

After an interrupted shutdown, the next start recovers the original selection before verifying activation. If a previously confirmed bundle fails a cold start and no operation remains pending, use its `approvedPackageHash` as `runningPackageHash` for restoration only. The target must match the original managed digest. Check `GET /api/updates/summary` and `GET /api/updates/history` before any further action. Never replay an unconfirmed change.

## Publishing and verification

A stable Windows release starts the [signing workflow](../.github/workflows/publish-updates.yml). It checks the source commit, release digests and previous signed catalog, packs the actual plugins from the portable archive, uploads immutable packages for that commit, then publishes and reads back `updates-stable/catalog.json`. To recover from a failure, rerun with the same release tag. To publish plugins independently from main, leave `tag` blank and enter comma-separated plugin IDs in `plugins`. The `plugin_channel` input defaults to preview. Choose `stable` to release official plugins without republishing the Host. Explicit Host ranges are required.

The signing step reads a Base64-encoded Ed25519 PKCS#8 private key from the GitHub Actions secret `RABIROUTE_UPDATE_SIGNING_KEY`. Installations contain only trusted public keys. To rotate keys, ship a version that trusts both public keys before switching the signer. Keep private keys out of source, release files and logs. See [Windows launcher and packaging](windows-launcher-and-packaging_en.md).
