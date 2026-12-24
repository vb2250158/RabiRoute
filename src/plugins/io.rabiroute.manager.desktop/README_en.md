<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.desktop

This built-in Manager plugin reuses desktop settings and managed config-file owners through `host.manager.desktop@2`, and provides `manager.desktop@1`. Existing settings sections, hotkeys, system commands and tray entries remain plugin contributions.

`createDesktopControlOperations` registers the following public operations.

| Operation ID | HTTP endpoint | Result |
| --- | --- | --- |
| `manager.desktop.theme-packages.startup` | `GET /api/desktop/theme-packages/startup` | Read personal artwork, theme defaults and revision. |
| `manager.desktop.theme-packages.customize` | `PUT /api/desktop/theme-packages/startup` | Supply `previous` revision and `personal`. Use `null` to follow the theme. |
| `manager.desktop.theme-packages.read` | `GET /api/desktop/theme-packages` | List versions or read verified contents by sha256 or resource. |
| `manager.desktop.theme-packages.install` | `PUT /api/desktop/theme-packages` | Verify and save a version without changing the current theme. |
| `manager.desktop.theme-packages.apply` | `POST /api/desktop/theme-packages/apply` | Check the previous selection and palette, update shared settings and publish the event. |
| `manager.desktop.theme-packages.remove` | `DELETE /api/desktop/theme-packages?sha256=…` | Remove an inactive version. |
| `manager.desktop.settings.read` | `GET /api/desktop/settings` | Original settings and whether explicit autostart configuration exists |
| `manager.desktop.settings.patch` | `PATCH /api/desktop/settings` | Merge, normalize and persist settings |
| `manager.desktop.settings.put` | `PUT /api/desktop/settings` | Preserve the original PATCH-style merge semantics |
| `manager.desktop.config.open` | `POST /open-config-file` | Prepare a managed config file or directory, then invoke the original local opener |
| `manager.desktop.agent-overlay.read/write` | `GET/PUT /api/desktop/agent-overlay` | Visibility, completed task retention in seconds and clickAction (open by default, or compose). |
| `manager.desktop.agent-completion.read/write` | `GET/PUT /api/desktop/agent-completion` | Completion notifications show the computer and task by default. Set clickAction to open (default, original session) or compose (preselected recipient). |
| `manager.desktop.agent-delivery.read/write` | `GET/PUT /api/desktop/agent-delivery` | Agent-to-Agent notifications are on by default. Toggle enabled independently. Adjust privacy and reading time in the widget editor. |
| `manager.desktop.agent-questions.read/write` | `GET/PUT /api/desktop/agent-questions` | Desktop questions, on by default. Disabling hides reminders and leaves the original requests open. |

Settings writes merge `screenshot` fields recursively by one level; other fields retain the original shallow merge and shared normalization. Persistence uses the original atomic file owner and mutation audit, followed by `desktop_settings_changed` carrying the saved `webTheme`. Successful writes retain `autostartConfigured=true`, which proves saved configuration rather than operating-system startup registration or applied desktop UI state. Read-only mode rejects settings mutations before consuming their bodies. Original permissive JSON, empty-body `{}`, any Content-Type and absence of an application byte limit remain.

Opening configuration uses query parameters `type`, `gatewayId` and `roleId`; the first repeated value wins, missing values become `null`, and the body is ignored. Supported types are manager, role/persona, role-folder, role-message-config, xiaomi-recordings/xiaomi-media/camera-clips, routes and route-folder. Original role/route sanitization and file transactions remain authoritative. Preparation may create or write configuration. HTTP success proves preparation and opener dispatch returned, not that an application window became visible. Native transaction failures retain their HTTP status and stable error code.

Authenticated remote connections use the same public contracts, existing explicit user disables and native object rules, without a new local-origin requirement. There is no request-level idempotency key. Read back the original settings or file after an error or disconnect; do not assume no effect occurred or automatically replay the action. Retirement stops admission and joins accepted file preparation and opener dispatch without closing user applications.

## Desktop widgets

Under Settings → Desktop widgets, open Agent-to-Agent deliveries. When a local role records a new delivery and receipt is confirmed, the desktop shows the sender, message and recipient in sequence. Click to open the matched receiving session. [Animation, privacy and coverage](../../../desktop/tray-task-window/WIDGETS_en.md#agent-to-agent-deliveries).

In Settings, choose Desktop widgets and select Agent activity. The left navigation jumps to sections on the same page. Changes to visibility and retention save immediately. Position, size and existing history stay on this PC. Clicking a task opens its original session by default. Choose Open message composer to follow up with the session already selected. Agent activity and completion notifications save their click actions independently.

To add a widget to this plugin, choose a unique stable ID. Register its settings operations through `createDesktopControlOperations` and its Web settings section in `manager.mjs` and `web/contributions.ts`. Use slot `desktop-widgets`, placement `global.settings.sections`, matching schema and operation IDs, and a renderer root with `data-settings-anchor` equal to the widget ID, `data-label` and `data-icon`. The page builds the navigation from mounted sections.

Register a trusted Qt factory in `BUILTIN_WIDGETS` in `desktop_widgets.py`. The tray observes `data/desktop/<id>.disabled` once a second while the desktop plugin is active. Register each cleanup with the supplied ExitStack as resources are acquired. Disable, unload and shutdown release resources in reverse order. A failed start rolls back just that widget. Toggle it off and on to retry. Ship the matching tray with new native factories.

Task overlays, questions and completion notifications each serialize their own preference reads and writes. Saving one widget leaves other widgets free to read their settings.
