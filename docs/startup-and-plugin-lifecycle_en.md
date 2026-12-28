# Startup window and plugin lifecycle

[简体中文](startup-and-plugin-lifecycle.md)

Double-clicking RabiRoute opens a centered, borderless splash screen. Light fills the logo as startup progresses, with a short message for the current stage. Once the running Host's tray is ready, the light finishes filling the logo and the splash closes automatically. The launcher controls when the splash closes during startup. If an error appears, you can dismiss it. Command queries, background autostart and elevated scheduled tasks keep their windowless launch paths.

Window creation and its first paint are presentation work and do not gate Host startup, including launches explicitly hidden by the caller.

## Core availability and background initialization

The critical path retains release selection, original Host control and process ownership, Manager identity and listener, and the actual dependency closure of the profile's `readyRequires`. Host-owned plugin management and diagnostics remain available when a business plugin fails.

Other plugins initialize in the background. Consumers wait for actual published dependencies; a slow or failed independent plugin does not hold unrelated plugins or management. Source-patch watching starts after Manager READY, while its compiler and entered publication work retain their original shutdown owner. Reading dependency declarations is distinct from executing plugin initialization.

The UI distinguishes desired configuration from runtime facts:

- **Initializing**: initialization is incomplete; an update can retain the previous running version.
- **Active**: the activation is published; an additional initialization marker still reports unfinished post-publication startup.
- **Stopping**: configuration is disabled or removed while actual resources are retiring.
- **Retirement unconfirmed**: the original owner's diagnostic remains visible without disabling unrelated functionality.

Confirmed retirement clears the current stopping state. Historical diagnostics do not permanently classify a stopped plugin as unconfirmed.

The Manager skips requests whose connection closed before dispatch. After the drain deadline it closes outstanding connections and continues to track accepted operations and their child tasks. The replacement waits until cleanup completes. A cleanup failure keeps retirement unconfirmed.

When configuration or dependencies change during initialization, the Kernel cancels the superseded initialization. The replacement waits while the original activation still owns resources, then initialization continues with the currently requested version after retirement is confirmed. A late retirement cannot restart a disabled or removed instance. Cleanup failure still prevents the replacement from taking ownership.

## Install, disable and uninstall

Use the Plugins page to select an available package version, or import an SDK-built runtime directory **on the computer running the RabiRoute Host**. It must contain `rabi.plugin.json` and its declared entries and resources. This is directory import, not ZIP upload.

Release directories stay immutable. Imported packages live under `data/plugins/packages/<pluginId>/<version>`. Explicitly installed versions are retained there so Host updates do not discard independent plugin selections. Different bytes cannot overwrite an existing plugin/version; publish a new plugin version instead.

The original per-instance `PluginProfileSettings` owns enabled state and installation membership, retaining revision checks. Uninstall removes effective membership and uses the original Kernel to cancel initialization, withdraw registrations and release resources. Stored configuration and business data are preserved. Reinstalling a removed version reuses its original instance identity. Already installed packages can add another instance; actual declarations and the Kernel report capability conflicts.

Accepting a settings write does not prove resource exit. The page follows lifecycle events and readback for initialization, retirement and failures. Uncertain results are read back without automatically repeating installation. A malformed instance remains local; installing never overwrites a broken or foreign target settings file.

## Authoring asynchronous initialization

All executable plugins keep the same `activate(context): void | Promise<void>` contract. Declarative plugins require no extra executable glue. Async work belongs to the original activation and `EffectScope`:

```ts
export async function activate(context) {
  const resource = await openResource({ signal: context.lifecycle.signal });
  context.effects.adopt(() => resource.close(), "resource connection");
  context.services.provide("example.resource@1", resource);
}
```

Do not register services after cancellation. Late resources still belong to the original scope, and disposal promises must represent actual exit. Use the original Worker execution path for CPU-heavy work: adding `async` does not move synchronous computation off the main thread. Dependencies come from manifests rather than a hardcoded startup list.

Kernel `.switch()` retains its default completion semantics. Manager uses `initialization: "background"` for optional initialization. `settle(instanceId?)` joins existing work and `pendingRetirements()` reports actual resource owners. Initialization and cleanup run outside the global mutation queue; publication and rollback retain the original transaction.

Plugin package loading, Kernel activation and initialization steps default to 60 seconds. To register an API batch, Manager captures the definitions, compiles each operation while yielding to the event loop, then validates the new routes and publishes the batch atomically. Cancellation or failed validation preserves the existing API catalog.

A busy system can time out before an API compilation callback begins. Only in this case can the Manager schedule one more attempt per batch with the original snapshot and deadline duration. It never reruns a callback that started.

On a cache hit, Manager still verifies the source package and runtime files. It skips creating and removing a staging directory. A digest mismatch still prevents the package from loading.

## Independent Web module initialization and retirement

The Web shell explicitly submits catalog intent with `refreshWebPluginModules({ initialization: "background" })`; the default call still awaits its module work. Each module initializes or retires independently. A pending activation, rejection or slow cleanup does not hold unrelated modules or later catalog reads. Registered healthy pages remain navigable, while a target still missing its renderer shows its actual initialization state.

Revocation immediately withdraws registrations and cancels initialization. Late registrations cannot reappear, while cleanup returned by the original activation must still finish. Replacing the same ID waits for its old owner to exit; unrelated IDs can continue. The Promise returned by `disposeWebPluginModules()` joins only the original owners captured by that call. Modules restored by a later catalog have their own owners. Failures retain local diagnostics and may retry on a later explicit refresh, without an automatic retry timer.

Synchronous infinite loops in the same process are outside these asynchronous lifecycle isolation boundaries.

## Replacing the startup animation

Startup follows the existing `desktop settings.webTheme` selection. A theme adds `value.startup` to its existing static `theme` contribution:

```json
{
  "kind": "theme",
  "id": "example.theme",
  "value": {
    "surface": "shared.themes",
    "hosts": ["web", "desktop"],
    "themeId": "example",
    "webResourceId": "example.web-theme.v1",
    "startup": {
      "schemaVersion": 1,
      "light": {"background": "#F5F8FC", "foreground": "#17242C", "accent": "#22BEC5"},
      "dark": {"background": "#111B21", "foreground": "#F0F6FA", "accent": "#6CE8E6"},
      "motion": "orbit",
      "logo": "./assets/logo.ico",
      "frames": [
        {"logo": "./assets/frame-1.ico", "durationMs": 160},
        {"logo": "./assets/frame-2.ico", "durationMs": 160}
      ]
    }
  }
}
```

Use the existing `{"contributions": [...]}` resource wrapper. Both `entries.manager` and `entries.desktop` can declare `execution: "declarative"` and reference this file. A theme selectable in the Web UI also registers matching `themeId` and `webResourceId` through the original Web `api.registerTheme`. The launcher does not execute that Web code.

Themes can supply ICO logos and frame durations. The light follows the shape of the current logo. Existing `orbit` and `breathe` settings both use the fill effect, with a slower and faster pulse respectively. Choose `none` or turn off system animations to show each stage as a still image. The launcher shows the brand logo first, preloads theme frames asynchronously and releases them when the window closes or the theme changes.

After settings, membership or package changes, Manager rebuilds `data/desktop/startup-theme.json` and the current SHA icon cache. Cold startup reads only this local presentation. Disabled, removed or unavailable themes use the brand without delaying Host startup. Unreferenced derived icons are cleaned; authoritative configuration and original plugin resources are retained.
