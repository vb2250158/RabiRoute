<!-- docs-language-switch -->
<div align="center">
English | <a href="./版本更新日志.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Version update


## Unreleased

- Core 0.1.252 shows the quota period, remaining percentage, progress bar and reset countdown consistently in model services, account quotas and CLI details. Voice Assistant 1.1.151 distinguishes AutoDL wallet authorization failures from a missing developer token and reports the workflow configuration separately.

- Core 0.1.250, Voice Assistant 1.1.150 and Antigravity CLI 0.1.12 show remaining quota by CLI model group. Local peer proxies such as MiniMax can read the default route’s OpenCode Go quota and report recorded calls separately. Configure the AutoDL wallet and Volcengine balance and speech package queries on the model host.

- Core 0.1.249 and Voice Assistant 1.1.149 show MiniMax image, video and speech models separately from the models listed by a local MiniMax proxy. The reference catalog adds H3 Highspeed, Lite and Max. Reference models cannot be invoked.

- io.rabiroute.manager.core 0.1.247 and io.rabiroute.manager.video 0.2.239 update Model services and Workbench navigation. The service list now displays names without the API suffix and shows model counts by type. AutoDL counts workflows. Select **Supports API** or **Supports CLI** to open details directly. Antigravity appears in the service list with the other CLIs, replacing the separate **Local CLI** overview.

- io.rabiroute.manager.voice-assistant 1.1.147 Local applications can now use gpt-image-2 to generate images or edit up to three reference images. The endpoint uses the configured Codex subscription and proxy and accepts direct loopback requests only.

- Core 0.1.246 and Voice Assistant 1.1.145 recover batch pelican previews after proxy or stream interruptions. If a complete drawing is unavailable, only the affected account retries once. Retries may use additional quota and can be turned off before starting.

- Connector 0.4.73 fixes a case where launching a detached command could leave a node marked as busy and prevent updates. It also updates the connector’s ws dependency to 8.23.4.

- Model services plugin `io.rabiroute.manager.voice-assistant` 1.1.144 fixes multiple Codex accounts falling back to saved quotas after a brief proxy interruption. Quota checks retry once if the TLS handshake resets or times out, using the same proxy and deadline.

- Model services plugin `io.rabiroute.manager.voice-assistant` 1.1.143 keeps the Apple relay confirmation visible above other windows. Reopen a missed prompt before the original sign-in expires or add another account manually while waiting.

- Model services plugin `io.rabiroute.manager.voice-assistant` 1.1.142 lets an agent start an interactive Codex sign-in with Apple using just an email address. Complete authorization in the browser and confirm any Apple relay address locally. Saved sign-ins and the active desktop account stay unchanged.

- Core plugin `io.rabiroute.manager.core` 0.1.242 previews complete HTML/CSS animations in batch pelican tests. Reopen saved CSS animations previously marked **No SVG found** to play them without another model call.

- Agent sessions now opens directly without asking you to choose or create a role. Existing links that include a role still work.

- Core plugin `io.rabiroute.manager.core` 0.1.241 keeps Codex account actions visible while sign-in checks are pending and shows when notes are still loading. You can reload individual notes. Transient failures on the initial sign-in check trigger one retry. Switching accounts still requires confirmation.

- Fixed a tray crash that could occur when a background task returned a result as its window closed.
- Fixed a persistent page outage when the plugin catalog worker exits before publication. During an upgrade, a verified catalog can resume read-only access while the original publication remains unresolved.
- WebGUI prioritizes resources for the requested plugin page and retries temporary catalog or module-list outages. Recovery keeps the original link. Access denial removes the previous pages and commands.
- Device Link no longer preloads the role list. Legacy bookmarks open only their bound role. Connector edits preserve account templates and activation settings. If an older Manager could change another account or reset rules, WebGUI retains the draft and explains how to proceed.
- Web updates exclude local reference caches and preserve assets used by open pages and rollback versions.
- Windows login startup now keeps valid shortcuts and verifies new ones before placing them in the Startup folder. It warns once per incident when storage is full or a shortcut is unrecognized.
- The tray interrupts idle desktop event subscriptions during shutdown so it can exit without waiting for the next server heartbeat.
- Windows releases and incremental updates include both installation guides so Agent skills can resolve their documentation links during sync.
- Plugin update checks report missing scripts and styles referenced by local HTML files before installation.
- The update audit compares plugin versions, running files and pinning policies across computers. It reports different files under the same version and preserves disabled plugins and optional component choices.
- The Windows submission check reads Git paths and files as UTF-8, preventing false reports for Chinese manifests and checking new and staged files with Chinese names.
- Voice Assistant 1.1.139 keeps existing Codex accounts and notes when a DSH profile changes hands. Adding a different member creates a separate account. The native voice canvas now includes its missing script.
- Core 0.1.240 gives role chat messages and multiline drafts more room. On short screens the back button shares a row with the role name, and attachments scroll horizontally.
- Voice Assistant 1.1.138 keeps existing model access if a desktop switch fails or rolls back. If a computer returns incomplete sync counts, the page asks you to check the results.
- Voice Assistant 1.1.137 shares one asynchronous Windows proxy lookup across concurrent requests, with a three-second timeout. Cancelling a request leaves other accounts unaffected.
- Core 0.1.239 and Voice Assistant 1.1.136 add **Include desktop sign-ins**. Select it on both computers to fill missing or invalid sign-ins while keeping independent sessions and current accounts.
- Core 0.1.238 groups pelican results into 100-second bands and shows accounts with more quota first within each band. Choose **Authorize and switch** to sign in locally and confirm the desktop restart.
- Voice Assistant 1.1.134 syncs both Codex account lists, notes, tested models and pelican results in one exchange, even when access cannot be verified. Only verified access is shared for model calls.
- Core 0.1.237 sorts pelican test accounts and completed batches by generation time, fastest first, and keeps the selected account in view.
- Voice Assistant 1.1.133 lets you view and edit Codex account notes directly on the same computer using its own LAN IPv4 address. Access from other devices and forwarded connections stays blocked.
- Voice Assistant 1.1.132 checks Codex access and quota before comparing grant age. Verified access at zero quota can restore a matching account with rejected credentials on another computer.

- Model services (Core 0.1.236 and Voice Assistant 1.1.131) can sync verified Codex access, account notes, tested models and the latest pelican results between two trusted computers. Each side confirms the exchange and keeps its own refresh credentials and desktop sign-in.

- `io.rabiroute.manager.core` 0.1.235 adds **Sign in** to the batch pelican account list. You can switch accounts before testing without changing your selection.
- `io.rabiroute.manager.voice-assistant` 1.1.130 and `io.rabiroute.manager.core` 0.1.234 require a proxy for Codex subscription APIs and Pelican tests. Missing, bypassed or unreachable proxies stop the request and prompt a proxy check while preserving account authorization.
- When you view sessions from another computer, `io.rabiroute.manager.agent-thread-control` 0.1.29 combines refresh requests during slow scans and pauses before the next scan. Cached sessions stay visible and activity updates still arrive in real time.
- CodeBuddy `io.rabiroute.agent.codebuddy` 0.1.5 and Copilot CLI `io.rabiroute.agent.copilot-cli` 0.1.11 read local sessions asynchronously. Cline `io.rabiroute.agent.cline` 0.1.3 reads history on a separate thread. These changes reduce connection timeouts on other computers when disk access is slow.

- `io.rabiroute.manager.core` 0.1.233 shows the selected Codex account and its local note above the sign-in instructions. Switching to a device code keeps the same account. Adding a different account clears the previous details.
- `io.rabiroute.manager.core` 0.1.233, `io.rabiroute.manager.route-control` 0.1.36 and `io.rabiroute.manager.agent-communication` 0.1.20 show screen viewing, control, terminal and file transfer activity on the computer list. Users can reopen output and progress, select a terminal mode and filter API parameters by action and target type.
- `io.rabiroute.agent.codex` 0.1.81 gives desktop quota reads a separate 60-second default timeout to avoid reporting an unavailable account during a slow startup.
- `io.rabiroute.manager.video` 0.2.236 logs the HTTP method, error type and known error code for unexpected video request failures. It omits raw messages and stack traces.

- `io.rabiroute.manager.core` 0.1.232 and `io.rabiroute.manager.voice-assistant` 1.1.129 keep Codex account notes visible. Pelican tests continue when you close the page. Reopen to see progress or completed results. After viewing the finished batch, reopen to select accounts and see the latest result for each one.

- Core `io.rabiroute.manager.core` 0.1.231 updates only the affected rows when a message arrives. The conversation keeps your reading position and expanded messages and progress. Dates refresh at local midnight, with English and Japanese labels in the corresponding languages.

- `io.rabiroute.manager.core` 0.1.230 and `io.rabiroute.manager.voice-assistant` 1.1.128 add a remaining quota threshold from 0% to 99% to automatic account switching. After two readings at or below that threshold, the first selected account above it takes over. Existing rules keep their 0% threshold.

- Global search retries incomplete session, shared workspace and device lists separately. Switching accounts clears the previous results. Holding Enter after a retry no longer opens a conversation, and the selection stays visible on narrow screens when a notice appears. Interrupted lists reload on reconnect, even if you switched roles while offline, and a denied preview stays cleared.

- Select and reorder fallback accounts in the Codex quota dialog. After two live checks confirm an exhausted main quota, Codex switches once. Optional recovery checks interrupted tasks in their original conversations. A repair action appears when Desktop is disconnected. Updated `io.rabiroute.manager.core` 0.1.229, `io.rabiroute.manager.voice-assistant` 1.1.127 and `io.rabiroute.agent.codex` 0.1.80.

- Codex switching in `io.rabiroute.manager.core` 0.1.228, `io.rabiroute.manager.voice-assistant` 1.1.126 and `io.rabiroute.agent.codex` 0.1.79 preserves the previous native login. Confirmation checks login changes and main quota risks and survives routine refreshes. After restart the page distinguishes local login, connection, model response and previous session activity.

- Model services `io.rabiroute.manager.core` 0.1.227 adds **Remove account** to Codex API account quotas, including accounts that need to sign in again. After confirmation, RabiRoute updates the local account list and counts while keeping notes and the desktop sign-in.
- Model services `io.rabiroute.manager.voice-assistant` 1.1.125 renews saved Codex sign-ins every 24 hours and catches up after startup or wake. Quota and model requests can retry once after a 401. Network errors, rate limits and access restrictions now appear separately from sign-in failures.
- Codex accounts now show plan badges and support local Markdown notes. Batch pelican tests keep compatible selections when switching models, support manual trials of unlisted models, show live output and tool events per account, and cache the latest results.
- In `io.rabiroute.manager.core` 0.1.226, batch pelican tests show each account’s remaining quota by time window. Refresh quotas directly from the results. Choose **Sign in** on a completed card or in its details, including cached results. Confirm **Switch and restart** to change the local Codex sign-in. **In use** marks the current account. Choose **Check again** to refresh the status after a failed switch.

- Home shows three steps for the first delivery once the local service is ready and no roles, routes, conversations or saved layout are present. Existing conversations and custom layouts keep their usual place.
- Role services `io.rabiroute.manager.persona` 0.1.214 hides invalid companion history, matches desktop input heights and removes the black line under the empty player. On narrow screens, previous and next events share a row below the date and live controls.
- The post editor in `io.rabiroute.manager.social-media` 0.1.33 grows with the text and returns to the first line when focus leaves the field.
- RabiLink Android 186/44 and iOS build 38 put device names on a separate line for roles with the same name on narrow screens. The end of a long device name stays visible.
- The Chinese and English READMEs now show the current Workbench and Voice assistant screens with matching instructions.

- The new Starlight courier home illustration follows the light or dark theme. New and reset home cards use it by default. Existing selections stay in place. The menu browser shows a search result count and a clear action. Model services distinguish low, depleted and last-known quotas. The installed plugin list shows issues inline. Node management separates execution instances from recent tasks.
- Persona `io.rabiroute.manager.persona` 0.1.213 and the core UI `io.rabiroute.manager.core` 0.1.219 show the role and its device in lists, settings and chat. Updated messaging, companion activity, language style, pet previews, skills, shortcuts, automation, plans and the daily timeline. Session and message previews use separate rows with keyboard navigation. Device filters and the scope of RabiLink settings are easier to see.
- Desktop settings `io.rabiroute.manager.desktop` 0.1.29 preview the collapsed sidebar. The text selection menu preview follows the read-aloud switch. Voice Assistant `io.rabiroute.manager.voice-assistant` 1.1.119 flags missing settings before a call. Speech `io.rabiroute.manager.speech` 0.1.28 groups audio streams, playback queues and engine status.
- Diagnostics `io.rabiroute.manager.diagnostics` 0.1.29 places delivery endpoints side by side for checking times, receipt IDs and original log entries. Usage `io.rabiroute.manager.agent-usage` 0.1.12 and Performance `io.rabiroute.manager.performance` 0.1.15 keep key fields visible on narrow screens with expandable row details. Performance charts can be filtered by load or latency.
- Workbench `io.rabiroute.manager.video` 0.2.235 shows complete project covers and pin status. Social publishing `io.rabiroute.manager.social-media` 0.1.32 lets authors review the destination, account, text and filenames alongside the draft without reading local files.
- RabiLink Android 185/43 and iOS build 37 update the home portrait, landscape shortcuts, conversation labels, read state, composer and task list. Existing cover preferences are preserved.

- Workbench `io.rabiroute.manager.video` 0.2.234 reads run records in batches and avoids repeated reads at startup. Read-only sessions and cancelled startup preserve existing tasks and reservations so waiting tasks keep their status. A cancellation during media submission and a subsequent shutdown share the same request. You can retry after the response. Saving a run skips two redundant file operations and preserves temporary files owned by other writers.

- Aligned the update-center compatibility declarations with the shipped versions: io.rabiroute.manager.core 0.1.218, io.rabiroute.manager.desktop 0.1.28, io.rabiroute.manager.persona 0.1.212, io.rabiroute.manager.video 0.2.233 and io.rabiroute.manager.voice-assistant 1.1.118 `plugins/updates` declarations now match, fixing the signed update catalog failure caused by mismatched declaration versions.

- Host and Core `io.rabiroute.manager.core` 0.1.218 keep the Manager responsive while verifying large updates for individual nodes. Before saving, the Manager checks the original connection, authorization and selection again. If the selection was saved but notification is unconfirmed, check the node’s current status before retrying.

- QQ endpoint `io.rabiroute.endpoint.napcat` 0.1.50 keeps the original group video delivery unconfirmed when sender IDs disagree or the video segment has neither a file reference nor a URL.

- Role chat `io.rabiroute.manager.core` 0.1.217 shortens long filenames on narrow screens. Scroll the attachment list to reach any file. The Remove and Send buttons stay in view and files retain their full names when sent.
- Workbench `io.rabiroute.manager.video` 0.2.233 fixes an update that could stall while the previous version waited for an unresponsive Codex default model check.

- QQ endpoint `io.rabiroute.endpoint.napcat` 0.1.49 adds `napcat.video` for native QQ group videos. It reads back the message to verify the group, sender and video segment. Group file uploads retain their existing behavior.

- Persona `io.rabiroute.manager.persona` 0.1.211 improves search and switching in Agent sessions. Older messages load as you scroll up, and the down arrow takes you back to the latest message. Refresh indicators stay in the relevant pane. Codex questions appear alongside their answers.

- `io.rabiroute.manager.core` 0.1.215 pins and marks the current desktop login under **Model Services → Codex API → Account quotas**. After confirmation, `io.rabiroute.agent.codex` 0.1.78 waits for Codex for Windows to exit, lets `io.rabiroute.manager.voice-assistant` 1.1.118 switch the sign-in, then reopens Codex with the configured launcher. Older grants can be renewed from the same list.

- RabiLink Android 183 and iOS 35 share five navigation tabs, Home shortcuts and the settings catalog. iOS adds on-device Agent sessions, message history, persona settings, foreground voice, recording, location tracks and health readings. Glasses widgets and phone screen sharing remain Android-only. Home and sign-in use the same brand icon. The phone now recognizes bundled glasses app 0.3.14 as current.
- Workbench io.rabiroute.manager.video 0.2.232 groups workflow titles with their cards, highlights Run and keeps ports visible. Fit to canvas leaves room for the minimap and toolbar without changing saved views.
- Refresh the day and night homepage art, character sheets, README banner and community poster. The night animation overlays the still image and respects reduced motion. Align desktop, web, phone and glasses icons. Rabi Agent 0.4.70, RabiLink Android 182/41 and glasses 25, legacy Android 102/20 and glasses 11, iOS 34.
- Core Management io.rabiroute.manager.core 0.1.214 shows full account names in Codex quota details. **Sign in again** shows the selected account in the dialog title. **Add account** leaves it out.
- RabiLink Android 181 and iOS 33 share a sign-in layout, tagline and collapsible server settings. The official relay is preselected and can be changed or restored. iOS now requires a verified login before showing Home, supports sign-out and fixes a startup crash on systems missing the Swift WebKit library.
- Rabi MCP 0.2.11 updates the process launcher, WebSocket and HTTP server dependencies. Computer cards still support opening or copying the link manually.
- Rabi MCP 0.2.10 keeps a copyable device link on the computer card and explains how to continue if the app declines or does not respond. Start Remote control manually after signing in.
- Persona io.rabiroute.manager.persona 0.1.210 shows larger single images and equal-height thumbnail rows in WebGUI. The on-screen arrows and keyboard keep working after zooming or changing images.

- Mobile Android 0.3.177-dev (180) and iOS 0.1.9 (32) size conversation thumbnails to the images, remove white bars and tighten spacing under progress captions. Swipe to switch images on Android.

- Agent Sessions in io.rabiroute.manager.persona 0.1.208 updates the heading immediately and shows recent messages while checking for updates. It loads earlier messages to fill a short pane and when you scroll to the top. Both sides keep their avatars, names and grouped bubbles. Role chat can show progress without an image loader.

- RabiLink mobile for Android 0.3.176-dev (179) and iOS 0.1.9 (31) shows pasted screenshots and progress images in PC Codex sessions. Tap a thumbnail to enlarge it or retry an individual failed image.

- Usage statistics io.rabiroute.manager.agent-usage 0.1.11 deduplicates Antigravity logs by session and step and counts MiniMax Code requests from conversations and subtasks. Desktop and IDE usage share a row. CLI usage appears separately.
- io.rabiroute.agent.antigravity 0.1.19, io.rabiroute.agent.antigravity-cli 0.1.11 and io.rabiroute.agent.minimax-code 0.1.13 now advertise usage statistics in Agent services.

- Codex plugin io.rabiroute.agent.codex 0.1.77 loads pasted images and images viewed during progress on demand. Chat history keeps the message text and image order.

- Persona (io.rabiroute.manager.persona 0.1.207) moves the Agent Services tabs into the page header and shows the destination and status alongside the conversation title. Tighter spacing fits more messages, conversations and subagents on screen. You can also preview, zoom and download images in Codex conversations and progress updates.

## 0.15.275 - 2027-01-02

- Fixed a hang during connection plugin updates after a peer disconnected. The Host closes unread HTTP responses so the previous plugin instance can exit without replaying accepted requests.
- Fixed a catalog outage after a failed receipt write during the first catalog update. Restarting on the same baseline keeps the original catalog readable while the unresolved operation blocks further updates.

## 0.15.274 - 2027-01-01

- Core 0.1.246 and Voice Assistant 1.1.146 recover a complete preview when the last message contains a drawing but the final acknowledgement is lost. The batch pelican test skips the second generation and saves quota.

- Host 0.15.274, Voice Assistant 1.1.146, Desktop Voice Service 0.3.3 and Rabi MCP 0.2.12 now use ws 8.23.4 for WebSocket connections.

- Plugin updates can now cancel desktop video while it waits for the first frame. If a client stops reading, the Host disconnects the stalled response at the drain deadline and waits for accepted work to finish.

## 0.15.273 - 2026-12-30

- Windows now reads the machine identifier in the Rabi process so slow command exits no longer block startup. Existing device identities and pairings are preserved.

- Voice Assistant 1.1.142 accepts Ark specialty model submissions and task queries only on the local computer. An authenticated LAN session can still list shared models. Chat access does not authorize specialty requests.

- Use Agent services and Message services for standalone sessions and messaging accounts. With their plugins enabled, you can open authorized sessions and account history while Roles and personas is off. Role history bookmarks retain the specified role and source computer. Older account links can open the standalone accounts page.
- Message connections follow the current automation rules. Cleared and disabled rules stay off. A task reply checks the original session and recipients. Switching accounts discards pending results from the previous account. Accounts with matching rule IDs keep their own templates and on/off settings after upgrade. Saving an independent account keeps its wake words. Detaching a role no longer creates a default recipient. Disabled legacy settings cannot turn on live forwarding.
- After a temporary plugin directory outage, reopen the original page. Loading and unavailable pages have separate status messages. Revoked access clears affected account and role lists. Desktop settings and message account lookup have separate timeouts.
- Voice Assistant, control history and message endpoint settings work independently of roles. Control history loads missing titles for visible sessions on demand. Role pickers reuse the current list. Translation updates process only changed plugins. Remote task replies require matching updates to the originating Host and Remote Agent plugin.
- Older device bookmarks open Device link directly. Overlapping identity reads share one request, and stale responses cannot replace settings after a Manager change. Role preferences and endpoint edits preserve paused rules, filters and QQ account state.
- On compatible versions, Message services loads connection and sign-in status with the account list. Updating status keeps the current conversation open. Late refreshes cannot overwrite saved settings. If confirmation is pending, Save checks the original receipt before submitting a change. A connection recovery keeps unsaved edits and checks the settings revision before reusing cached data.
- Sign-in and settings recheck the selected account. Removing an account no longer opens another account’s form. Pending reconnects stop when the Manager changes. Muted automations stay off when an endpoint is added later or old rules are cleared.
- Connected devices shows computers as soon as the list arrives. In System settings, folder paths and LAN access load and retry separately. Message account lists and chat history combine frequent updates and let you keep browsing older messages.
- Role chat and plans can load independently of connection settings. Archived plans and memories appear separately, with totals based on the records returned. Switching access credentials clears previous plan previews.
- The models, plugins, speech, usage and log views report read failures. When account or device status is temporarily unavailable, any retained information is read-only. Revoking access removes the affected content.
- At startup or during plugin recovery, long local operation histories are read in batches. Narrow screens show more device control history. Runtime logs and settings can load together. A temporary refresh failure keeps the last logs visible.
- The batch pelican test shows accounts and known quotas first. Notes and controls load once the current test and available models are confirmed. Reopening an empty Workbench canvas restores its saved position and zoom.
- Speech diagnostics shows microphone, device and playback data as each result arrives. Delivery status uses host receipts. The identity panel subscribes to speech record changes only when you view voiceprints.
- Usage checks this computer first and clears all date ranges from its preview cache if access to the computer directory is revoked. The publishing page shows platforms as soon as they arrive. Sign-in and publishing stay disabled until the capability check completes.
- RabiLink stops waiting for a reverse LAN address lookup when the connection deadline expires or the Relay plugin starts shutting down. Switching plugins does not resubmit accepted device selection requests.
- When a role gets its first configuration file, scheduled actions keep their chosen session or recipient. Disabled rules stay off.
- Saving an Agent binding updates only its connection. If the save fails, the original settings are restored without rewriting other connections.
- Repeated requests to stop a peer connection or delivery service now share the same result. Live updates keep the previous code available until pending operations and iterators finish cleanup.
- Core 0.1.245 keeps CSS animation playback in Pelican tests. Selecting accounts checks both the batch and available models. Leaving the page cancels the lookup without stopping or resending a test.
- Full builds now include compiled plugin pages in the remote Agent package. This fixes missing page assets after a clean build.

## 0.15.272 - 2026-12-30

- Volcengine accounts label each model by capability. A local API now supports Ark translation, embeddings, images, audio, video and 3D models. Use the original receipt to check video and 3D jobs. Chat and voice assistant pickers only offer models that support conversation.
- Long text requests can now use the available generation window beyond 60 seconds. Core `io.rabiroute.manager.core` 0.1.244, voice assistant `io.rabiroute.manager.voice-assistant` 1.1.141 and standalone desktop assistant 0.2.14.

## 0.15.271 - 2026-12-30

- Manage speech recognition, speech synthesis and Ark models under one Volcengine account. Keep existing speech settings and usage, with an optional separate Ark key if the speech key fails authentication. The assistant and workbench can select Ark text models by account. The catalog distinguishes models without an invocation adapter. This updates `io.rabiroute.manager.core` to 0.1.243, `io.rabiroute.manager.voice-assistant` to 1.1.140, `io.rabiroute.manager.video` to 0.2.237, the desktop assistant to 0.2.13 and the shared runtime to 0.15.271.

## 0.15.270 - 2026-12-30

- Fixed cross-computer Agent delivery and receipt lookup when a Rabi account and an existing application connection use different credentials. The receiver checks the source device and ledger owner against the authenticated connection. Existing application connections and deduplication rules are unchanged.

## 0.15.269 - 2026-12-30

- Windows Host builds now keep NuGet intermediates beside the selected output directory. This fixes restore failures when the default build cache is a directory junction to another drive.
- Updated the transitive dependencies Axios to 1.23.0 and Hono to 4.13.28 to address two npm audit findings.
- Updated the WeCom plugin (`io.rabiroute.endpoint.wecom`) to 0.1.13. Its receive and send modules now use the updated Axios dependency.

## 0.15.268 - 2026-12-29

- Configuration monitoring reports a timed-out file check and keeps the last confirmed state for that file. Other edits still take effect while the check recovers.
- The local update API can switch between bundled and approved managed packages of the same version. Version pins, disabled instances and permissions stay in place.
- If the previous heartbeat scheduler blocks its replacement, the Manager waits for both instances to retire, checks package selections and permissions again, and attempts one startup. It checks existing delivery receipts without resending accepted requests.
- Relay 0.1.18 cancels read-only device and model catalog probes on shutdown. Accepted writes keep their original requests, and failed connection closes remain visible.
- Computer connector 0.4.72 updates plugin loading and Voice Assistant. Windows workers extract the recorder faster on first start and still check its size and hash. Existing work stays in place while each node’s running version is checked separately.
- Managed Windows installers can use the target computer’s PowerShell execution policy. Developer releases refresh the setup scripts and rebuild and verify the Web archive against the final backend and pages.

## 0.15.267 - 2026-12-28

- Voice Assistant 1.1.135 reads the Windows proxy settings without starting an extra process. Concurrent checks share the lookup. A cancelled check leaves the others running, and Codex requests still require a proxy.
- If a connection closes before a request finishes, the Manager waits for cleanup and handles late errors without replaying the request.
- Closed connections no longer hold up a plugin switch. After a request times out, the Manager tracks its original work until cleanup completes before allowing a replacement. On busy computers, API registration yields and tries once more if the timeout occurs before compilation starts.
- Cursor CLI 0.1.4 restores skill checks and syncing on computers where only the label was visible. Cursor CLI, AstrBot 0.1.12, Grok Bot 0.1.9 and Trae 0.1.4 now declare status reporting in their packages. Device Agent 0.1.11 declares that the device manages its own runtime. Persona 0.1.215 shows capabilities for the installed versions and restores skill checks for Copilot CLI and Roo Code. Message Adapter Control 0.1.56 uses the updated RabiLink icon in the route selector.
- Active requests can finish when a device latency probe times out. Repeated probes cannot extend the wait indefinitely or replay a request.
- Windows connector 0.4.71 includes the matching Hook launchers for Codex, Antigravity and WorkBuddy. Existing settings and approvals are preserved.
- The tray saves feedback receipts in the background. If cleanup fails after confirmation, retrying only clears the local receipt. Older submissions without a saved route are checked against the original plan before the tray clears them.
- An upgrade rechecks source patch receipts in order before changing the baseline. When you quit without pending work, the Manager completes its current batch of reads and stops scanning.
- Developer builds skip copying directories that the new build replaces in full. They include the Agent lockfile, CLI and recovery entry point when present.
- The role panel loads plans, memory and the avatar together. A delayed result stays with the original route and role. When a plan or approval step changes, refresh before submitting. Reopening the panel in the same tray session restores an unconfirmed suggestion on its original route.
- Plugin cache hits skip temporary directory writes. Startup reads source patch receipts in small batches and applies them in order. WebGUI and speech queues recover independently. A new notification can shorten the wait after a network failure. Rate limits and unconfirmed receipts retain the full retry delay.
- Hidden desktop pets stay hidden through connection and companion updates. Obsolete actions stop retrying. A delayed bubble style save no longer switches back to a previous pack. The tray worker continues sending pending edits in order during shutdown. Animation changes, resizing and flight after release no longer query the pointer position.
- The tray sends exit requests to the Host on a separate worker even if other tasks are still loading. It keeps the original shutdown timeout.
- If the tray is busy when the previous frame should disappear, the desktop pet clears it as soon as the window responds again. The desktop pet loads upcoming frames in small batches. Repeated images in the same action use one download. Closing a window while a task finishes no longer leaves a callback waiting on a deleted receiver.
- If a route read times out, the Manager waits for the original process to exit before reading again. Saves run one at a time. A failed apply checks the original receipt, and a retry cannot move a save to another directory.
- When you open the package list or refresh it after an import, the Manager reads up to four directories or manifests at a time. Cancelling the request stops new reads. Plugin scans continue when one file is slow. Directory listings and file reads share a limit of 32 requests, including those still running after a timeout. If all slots stall, the Manager keeps the last published package list.
- Plugin startup phases keep their configured time while waiting for a turn on the event loop. Cancellation still prevents queued work from starting.
- An unrelated request update can no longer postpone a scheduled retry. The Manager checks the latest retry time before attempting delivery.
- The native plugin version tool updates existing publisher declarations and checks for conflicting edits before writing.
- The Manager skips absent default settings files when a local directory snapshot is stable. Loading the Web entry avoids opening the same file twice.
- After a write timeout, the Manager checks the original acknowledgement before accepting more changes. A confirmed binding failure releases its reservation. A slow read that delays cancellation no longer causes a phone request cancelled before dispatch to run on restart.
- The plugin list picks up manifests published during startup. When the request is cancelled or access changes, the Manager stops scheduling reads and waits for outstanding reads to finish.
- JavaScript and CSS files can supply two 64 KiB frames in one disk read. When a client falls behind, the Manager returns to single-frame reads and still checks access and file identity before each frame.

## 0.15.266 - 2026-12-26

- The desktop reloads the shared directory on account changes. Members with access to the same conversation see only their own drafts and pending messages.
- Windows relay updates verify and back up existing scheduled tasks. Runtime-only updates keep the original relay and Caddy tasks.
- Added Shared workspaces to Agent services. Agent thread control `io.rabiroute.manager.agent-thread-control` 0.1.28 and Persona `io.rabiroute.manager.persona` 0.1.212 support multiple source workspaces, individual sessions, single-use invitations, membership controls and per-source permissions. Messages continue the original conversation with receipt-based attribution.
- Shared sessions appear in Agent sessions and desktop global search. Android mobile 0.3.181-dev (184), full Android 0.3.39 (42) and iOS 0.1.10 (36) use the shared mobile interface.
- Self-hosted installations should update the RabiLink relay first, then source PCs and clients. The relay creates `agent-workspaces.json` in its data directory for membership, grants, invitation digests and delivery verification records. It stores no chat bodies. Existing personal sessions remain private by default.

## 0.15.265 - 2026-12-26

- Developer builds retain the installed component list during a switch and package the matching built-in MCP and tracked plugin files.
- The node release store reuses verified archive manifests and checks each file’s size and digest when read. It rechecks the selected version before committing a switch.
- In role chat, `io.rabiroute.manager.core` 0.1.216 updates only the composer as you type. Switching between roles preserves unsent text and attachments on the page. Removing an attachment keeps the next one visible.
- Role chat shows a loading placeholder and offers a retry after a load failure. Ctrl+Enter and Command+Enter no longer send a message while an input method is composing text.
- Desktop settings `io.rabiroute.manager.desktop` 0.1.28 centralizes the screenshot text preview palette. The light, dark and busy sample backgrounds stay consistent across app themes.
- Global search keeps your keyboard selection as conversations and devices load. If the selected result disappears, Enter no longer opens a different destination.
- Node heartbeats update the last seen time in memory, avoiding repeated synchronous writes of the task file. The Manager saves the time on disconnection, normal shutdown or the next durable change.
- The QQ endpoint `io.rabiroute.endpoint.napcat` 0.1.48 skips redundant writes of process ownership records when rechecking the same bindings.
- The Manager keeps a ten-minute startup profile and summarizes it on a stall or at the end of the window, avoiding periodic pauses from restarting the CPU profiler.
- Google Antigravity `io.rabiroute.agent.antigravity` 0.1.20 reads the conversation directory in a scan worker, keeping slow index queries off the Manager thread.

## 0.15.264 - 2026-12-25

- Email (io.rabiroute.endpoint.email 0.1.8) checks QQ Mail sign-in on demand and releases the session when its window closes. Pending sign-ins still expire after ten minutes.

- Cross-device connections (io.rabiroute.manager.rabilink-relay 0.1.17) cancel stale probes during updates and wait only once for cleanup. Accepted selections and writes still drain before another instance can take over.

- Desktop settings 0.1.27 and the Windows tray add Agent-to-Agent delivery notifications. A message folds into an envelope and travels between the sending and receiving tasks. Each end shows the computer and task name. Desktop widgets lets you turn off the notification, hide details or adjust reading time. Completion notifications also show the computer name. The two notifications take turns.

- Android mobile slim 0.3.175-dev (178) adds **Show progress** to the role chat header. All roles share the switch independently of Agent conversations. Tap the count to expand a turn. Updates pause when you leave the chat.

- Core 0.1.213 (`io.rabiroute.manager.core`) adds a separate **Show progress** switch to the role chat header. All role chats share it independently of Agent conversations. Each turn expands separately, keeping replies and attachments visible.
- Persona 0.1.206 (`io.rabiroute.manager.persona`) identifies the primary conversation for the current role. Role chats and Agent conversations share the same progress control. Role chats display only public updates linked to their messages.

- iOS 0.1.9 (29) opens PC Agent conversations, the Agent list and usage in native screens that request data on demand. Messages and expandable progress support Markdown. While waiting for a reply, the app checks the latest messages first. If delivery is uncertain, check the original receipt. Open the advanced web view explicitly for plugin management or configuration across PCs.

- Persona 0.1.205 (`io.rabiroute.manager.persona`) shares **Show progress** across supported Agent conversations on the same site in this browser. The switch stays in the conversation header. Each turn expands independently. Toggling keeps loaded messages and your reading position, and unchanged progress triggers fewer refreshes.

- Android 177 renders Markdown natively in Agent conversations, progress updates and PC chat history. Scroll code and wide tables sideways and copy code separately. Mobile role chats support expanding long replies and copying the original text. Pending and failed messages stand alone. On-device Agent questions and call handoffs retain their formatting.

- Core management 0.1.212 (`io.rabiroute.manager.core`) shows plain text previews on role cards. Expand or collapse long messages in role chats and copy the original Markdown. Attachments remain visible and loading older messages keeps your place.

- Android 176 (0.3.173-dev) opens installed Agents, usage and eight persona settings sections as native screens. Avatars load as you scroll. Skill content and call details load when opened. On a slow connection you can keep reading visible content, go back or retry. Advanced web settings remain available on request.

- Android 175 opens PC Agent conversations natively with grouped bubbles, avatars, progress details and earlier messages. Check the original receipt when delivery is uncertain. Confirmed unsent messages remain available for manual retry.

- Persona 0.1.203 (`io.rabiroute.manager.persona`) groups progress updates by turn in Agent conversations. With **Show progress** on, select the update count to expand or collapse a turn. A collapsed turn shows the latest update while work is in progress, then the count and final reply. Turns you expand stay open when the reply arrives.

- Update Center can migrate earlier Persona versions, including 0.1.201, to 0.1.202 while preserving manual pins.

- Email 0.1.7 includes previously verified mail matches in cross-source search even when the matched body or address is absent from the preview. Cross-source queries stay on the computer.

- Email 0.1.6 opens a dedicated QQ Mail window for QR sign-in, browsing, previews and search. Search individual folders or select Email alone in Rabi search to check mailbox history with coverage reporting. Web sign-in leaves sending and inbound rules off.

- The standalone Windows viewer refreshes the picture when the display layout changes or video coordinates expire. It prefers the primary screen if the selected display disconnects and discards queued input until the new picture is drawn. The taskbar uses the Rabi icon and device-first titles. Tooltips explain preview mode, pointer confinement and disconnection.

- Social publishing (io.rabiroute.manager.social-media 0.1.31) lets you delete a Bilibili video from its submission receipt. Rabi checks the account, title, AV ID and BV ID before deletion and checks the full inventory afterward. If Bilibili requests verification, open Creator Center and return to Rabi to check again.

- **Model services (Core 0.1.211, Voice Assistant 1.1.117)** Open ChatGPT sign-in from the Codex row to add an account automatically after approval. Use a device code on other devices. Search platforms and accounts in the panel, with separate views on small screens.

- Email (io.rabiroute.endpoint.email 0.1.5) adds multiple accounts, read-only shared inboxes, folder browsing, message previews, inbox rules and mail search. Agents can browse and send from a selected account. Message services (io.rabiroute.manager.persona 0.1.202) refreshes account cards after removal.

- Message services (io.rabiroute.manager.persona 0.1.201) groups social accounts by platform. Search for Hupu, Zhihu or YouTube, manage an inbox or start a post. Each messaging account keeps its own settings.

- Social publishing (io.rabiroute.manager.social-media 0.1.30) lists messaging, publishing and data features for 17 platforms. Search for “油管” to find YouTube and select saved publishing aliases. The directory includes Bilibili and Facebook inboxes. The form now includes the Zhihu originality declaration and Bilibili cover field.

- Email (io.rabiroute.endpoint.email 0.1.4) opens Tencent’s web sign-in for QQ numbers. Choose App code to sync mail with Rabi. The plugin now keeps saved mail server settings on startup and updates.

- Agent sessions (io.rabiroute.manager.persona 0.1.200 and io.rabiroute.agent.codex 0.1.76) add a **Show progress** switch for supported Codex and DSH sessions. It shows earlier updates and receives new ones automatically. Each session remembers its own setting, which defaults to off.

- Email (io.rabiroute.endpoint.email 0.1.3) selects a password, client code or provider sign-in based on the address. QQ numbers expand to mail addresses with instructions for getting a code. Only matching, configured providers offer sign-in buttons.

- Message services (io.rabiroute.manager.persona 0.1.199) opens sign-in for the selected QQ account within the conversation and checks status again on close. The role history link now identifies its purpose and keeps the selected device.
- Add message endpoint on the role list (io.rabiroute.manager.core 0.1.209) opens the picker in Message services. The Web app redirects old message service and QQ sign-in links there. The connector (io.rabiroute.manager.message-adapter-control 0.1.55) no longer handles sign-in links. Update Center compatibility declarations now match these versions of Message services and the role list.

## 0.15.263 - 2026-12-23

- Desktop (io.rabiroute.manager.desktop 0.1.26) adds screenshot text preferences. The tray supports consecutive annotations, multiline editing and moving text.
- Persona (io.rabiroute.manager.persona 0.1.198) matches NapCat account names by instance and route. Codex (io.rabiroute.agent.codex 0.1.75) corrects session status after desktop restarts and archiving.
- RabiLink bounds relay waits and prevents stale requests from blocking recovery. Mobile endpoint checks cover more cases. Windows node 0.4.69 adds a UTF-8 marker to the tray script.

- Aligned the update-center compatibility declarations with the shipped versions: io.rabiroute.manager.core 0.1.208, io.rabiroute.manager.desktop 0.1.25, io.rabiroute.manager.diagnostics 0.1.28, io.rabiroute.manager.persona 0.1.197 and io.rabiroute.manager.voice-assistant 1.1.116 `plugins/updates` declarations now match, fixing the signed update catalog failure caused by mismatched declaration versions.

- DSH (`io.rabiroute.agent.dsh` 0.1.43) verifies the original session on the new local port before delivery. WorkBuddy (`io.rabiroute.agent.workbuddy` 0.1.37) keeps the task binding while the desktop app publishes its new port and skips stale listeners.
- Android 0.3.170-dev (173) reads fewer files repeatedly at startup so audio capture can resume sooner. It still repairs unfinished recordings, isolates damaged entries and checks the remaining files after repairs.
- Android fixes a startup crash when connecting to multiple PCs at once. If a PC lacks the session directory API, network changes and short disconnects no longer trigger repeated requests. Refresh manually or let the phone retry when the PC announces a new capability.
- Model Services detects WorkBuddy desktop accounts and matches existing grants by account and enterprise. Connect a detected China account directly or switch to pin a saved account. International sign-ins are shown for reference. Rejected grants prompt a new sign-in. (Core 0.1.207, Voice Assistant 1.1.116)

- On Android 0.3.168-dev (171), the call Agent can send your request and its suggestions to the current task. The phone Agent resumes that task with its own permissions. The chat shows which messages the call Agent relayed.
- On Android 0.3.167-dev (170), start a phone Agent task without selecting a persona. Choose its model, working directory, skills, MCP service and permissions. Tap the phone icon to continue the same chat. Calls only use Rabi interfaces. Tools and their invocation records stay separate.

- Model Services supports direct sign-in for multiple Codex accounts, detects WorkBuddy desktop sign-ins and supports browser authorization and switching accounts for WorkBuddy China. No DSH installation is required. (Core 0.1.206, Voice Assistant 1.1.115)

- Agent chats show “Not delivered” when the destination confirms that the message was never sent. Once the connection is restored, choose “Retry original message” to reuse the message and its ID. If the outcome is unknown, check the receipt. The page never resends automatically. (`io.rabiroute.manager.persona` 0.1.194)

- Windows desktop control stays connected when a screenshot expires and the node confirms no input was applied and all keys and buttons were released. Wait for the new picture to continue. If an input result is unknown, reconnect in the same window once the old session ends.
- Model Services shows available services while subscriptions load, restores slow results automatically, and groups account quotas by status. Codex reads use Windows proxy settings and both Codex and WorkBuddy can renew a rejected login. (Core 0.1.205, Voice Assistant 1.1.114)

- Agent sessions now show running tasks first, keeping pins and recent activity in order within each group. Recent conversations on the phone home screen also show running tasks first. (`io.rabiroute.manager.persona` 0.1.193, RabiLink Android 0.3.164-dev / 167)

- RabiLink Android 0.3.165-dev (168) and Rabi Glass 0.3.13 (24) support custom glasses widgets. Preview and install a package from a computer Agent reply or paste it into Custom. The phone updates content from time and battery rules. Widget upgrades preserve placement.

- Android Home, Agent and glasses widgets share session updates. Saved sessions appear first and each PC updates independently. If one PC is unreachable, other results stay visible and Devices keeps the saved name with an unverified status. Navigation and refresh preserve search filters, drafts and reading positions.

- Windows checkouts now use LF for the plugin catalog and its type dependencies so that line endings alone no longer trigger a source patch migration error.
- Session refresh discovers goose asynchronously without repeated PATH scans. (`io.rabiroute.agent.goose` 0.1.3)
- Gemini CLI session and history lookups read local files in batches and stop scanning on cancellation. (`io.rabiroute.agent.gemini-cli` 0.1.3)
- Windows parallel QA can cap the combined CPU use of a test run. See [Parallel QA](docs/parallel-qa_en.md) to check nodes, skills and role settings together.
- Reopening full API help reuses the completed response until the catalog changes. Filtering, paging and cancellation remain available. (`io.rabiroute.manager.agent-communication` 0.1.19)
- Wearable syncing pauses when the local service is busy and resumes after verifying the same service has recovered. Brief outages no longer consume the process restart budget. (`io.rabiroute.manager.wearable-companion` 0.1.6)
- The Windows remote desktop viewer now processes incoming packets in small batches so mouse and keyboard acknowledgements spend less time waiting behind video data.
- Node 0.4.67 reconnects sooner after a brief network outage. Existing terminals stay open and input is never replayed.
- Node 0.4.66 waits for terminals, uploads, remote control and recording to finish before switching versions. Existing sessions and uploads stay usable while it waits. A timeout keeps the current version running.
- Node 0.4.65 detects an unresponsive host even when the connection stays open. It reconnects and keeps running terminals open.
- The Windows remote viewer now requests 60, 120 or 240 FPS on Auto when the display reports 59, 119 or 239 Hz respectively. Manual frame rate limits stay unchanged.
- The standalone Windows remote viewer now handles theme changes separately from frame submission so mouse acknowledgments can be processed while the window is drawing.
- Node 0.4.64 retries when the host does not confirm authentication or registration after the connection opens. Running terminals stay open.
- In Agent sessions, `io.rabiroute.manager.persona` 0.1.189 shows your message immediately and lets you keep typing. The message stays in place while you wait for a receipt or if it returns to the queue. You can check progress and retry a confirmed delivery failure.
- WebGUI now opens the speech benchmark report from the active web release so the link stays up to date after an upgrade.
- Home brings recent conversations, replies and device status together. The sidebar groups everyday work, services and system tools. Account menus, sliders and language controls respect the theme and reduced motion settings.
- Device Link in `io.rabiroute.manager.core` 0.1.202 adds card and list views, pinned devices, search by name, tag or system, and direct access to files and remote control. Recording sensitivity, the speech benchmark report and project documentation follow the current theme.
- Role services in `io.rabiroute.manager.persona` 0.1.188 improve the flat conversation list, pinned filters, account switching and the narrow layout in Messaging. Plan details, member badges and recording timelines respect the theme. Pet bubbles can use the theme text color again.
- Desktop settings in `io.rabiroute.manager.desktop` 0.1.24 improve the theme workshop, wallpaper editor and light and dark previews for individual widgets. Log diagnostics in `io.rabiroute.manager.diagnostics` 0.1.26 improve filtering, status colors and readability on narrow screens.
- The Workbench audio editor in `io.rabiroute.manager.video` 0.2.231, the timeline in `io.rabiroute.manager.performance` 0.1.14 and chats in `io.rabiroute.manager.voice-assistant` 1.1.112 retain selections and input when the theme changes. Device and map controls in `io.rabiroute.manager.xiaomi-home` 0.1.21 use the current palette.
- Benchmark reports generated by RabiSpeech `rabi-speech` 0.1.13 can follow the WebGUI theme and use the system color scheme when opened offline.
- The Windows remote viewer updates toolbar colors, permission help, status indicators and menus while connected. Remote content, input mode and the active connection stay intact.
- Desktop Assistant 0.2.12 and the standalone voice client on Windows now update their windows when the local theme changes, keeping connection settings and unfinished input.
- On Windows nodes 0.4.63, control and recording bars update their colors without tinting the captured image. Tray menus and logs follow Windows light, dark and high contrast settings while keeping check marks, selections and scroll position.
- RabiLink 0.3.160-dev (163) adds icons for background transcription, live chat and shared services. Switching sensitivity presets moves the preview thresholds. Recording feedback follows each actual segment and respects reduced motion.

- Windows remote control now skips stale frames when decoding falls behind, so the picture catches up to the pointer sooner. Fixed cases where the viewer kept decoding old frames or waited indefinitely for the network connection to close after you closed the window.
- Switching the Windows tray theme preserves approval drafts and selections. Menu indicators, pet bubbles, capture tools and pinned frames update in place. Closing pet and capture windows releases their controls. Light widgets now keep readable titles on a dark desktop. The activity list and notices respect reduced motion.
- On slow connections, the Windows question widget gives Codex more time to receive answers. If delivery never started, you can retry with the original answer and delivery ID.

- Speech `io.rabiroute.manager.speech` 0.1.26 and Core `io.rabiroute.manager.core` 0.1.201 add recording sensitivity and a threshold preview to PC speech diagnostics. The waveform and recording panels follow the theme. Remote control settings buttons adapt to the available width.

- RabiLink 0.3.159-dev (162) separates background transcription, live conversation and shared services. Try a preset or adjust the thresholds against recent or sample levels to see the estimated segment count before saving.

- Android 0.3.158-dev (161) separates recording sensitivity from the transcription threshold. Android now uses the same noise-adjusted silence rule as PC. The glasses microphone follows each segment.

- The shared voice panel and canvas in the desktop and voice assistants now follow the selected theme.

- Updating the Persona plugin, including a reload after a Codex adapter change, keeps RabiLink Relay and HTML sharing running.
- RabiLink now checks for new requests again when a notification arrives during a pending check. A slow receipt for a completed read no longer holds up the next Agent directory request through every retry. The PC preserves the original response when retrying delivery.

- The Windows tray’s Agent activity panel counts only sessions confirmed to be running. Offline or unconfirmed entries keep their last known status and show a clock icon until sync resumes.

- The Codex 0.1.75 plugin checks the original turn after a desktop restart. It clears a stale running status only when that turn has ended and no newer activity has been reported.

- RabiLink 0.3.157-dev (160) restores a waiting session to the glasses’ running count when the computer confirms it has resumed. Stale records no longer reappear while the connection is recovering.

- RabiLink 0.3.156-dev (159) and Rabi Glass 0.3.12 (23) prioritize new sessions and remove confirmed idle or waiting sessions from the running list. A plus sign marks a partial count. The phone updates older page entries when it receives a newer state.

- Social publishing plugin `io.rabiroute.manager.social-media` 0.1.29 reuses the open YouTube Chrome window on Windows. After cancelling sign-in or restarting Rabi, start sign-in again. Rabi verifies the channel once all dedicated windows for that account have closed.

- The Windows remote viewer now shows which Mac permission is missing and lets you copy the app’s full path. You can reconnect in the same window once the previous attempt is confirmed inactive.

- Rabi Agent 0.4.62 reduces redundant encoding in Windows native remote desktop sessions. With the local cursor enabled, the sender reuses the last frame when only the system pointer moves. It still sends screen changes and recovery frames.

- Social publishing plugin `io.rabiroute.manager.social-media` 0.1.28 opens a dedicated Chrome profile for each YouTube alias. Sign in, choose a channel and close the window. Rabi verifies and displays the channel ID and stops submission if the channel changes.

- The Windows remote viewer tries to restore the original frame rate target and fast input after a stream interruption. Fixed a timeout that could end a session when video froze during a drag. The viewer shows a pause notice, releases held keys and buttons and resumes without replaying earlier input.

- Rabi Agent 0.4.61 fixes a Windows remote desktop freeze that could occur after a bitrate drop. The controlled computer now reserves space and time for a large keyframe and still drops stale frames when congestion persists.

- RabiLink Android 0.3.155-dev (158) distinguishes pending recognition, timeouts and retries on Home and in Voice. Background transcription is shown as active only after the phone saves a result. If an interruption leaves a recording partly acknowledged, the phone verifies the saved result and original audio, then finishes the remaining acknowledgements so later recordings can proceed.

- Remote control settings (`io.rabiroute.manager.core` 0.1.199) distinguish an unavailable desktop renderer from a failed check or a permission issue. Temporary failures trigger one more check, and you can retry manually. Leaving the page or switching devices cancels a pending check. If a launch remains unconfirmed, you’ll be prompted to check the taskbar before opening another window. On narrow screens, all three rendering modes stack vertically with their icons and labels visible.

- Windows remote control now shows the latest frame on the GPU when connecting or returning from Mini. When the stream is faster than the display, the window draws at the current monitor’s refresh rate to reduce pointer lag. A slow decoder start under load is also less likely to trigger a premature switch to 60 FPS.

- Persona 0.1.187 keeps all three Agent tabs visible on narrow screens. Drafts, attachments and pending receipts stay with each conversation when you switch tabs. Use the checklist button to search by Agent name, type or integration.
- The Update Center signing workflow now reads the Windows portable ZIP with UTF-8 support and checks the selected files against the release manifest. Chinese changelog filenames no longer block catalog publication. No Host reinstall is needed.
- RabiLink Android 0.3.154-dev (157) fixes a crash when opening On-device capture with a large recording history. Home and Voice show microphone and transcription status separately. You can return to the session menu after setting up a model. The Agent list keeps session titles and distinguishes the last change from the last sync. Home no longer lists stale requests for replies. iOS build 22 includes the shared Agent list changes.

- The website adds daylight and night themes and a searchable directory of agents and message sources. Look up a name or host to check session support and release inclusion. The first delivery guide uses an existing Codex task and links to a full-size Message Services screenshot in each language. Reloading the website restores the selected theme.

- RabiLink Android 0.3.152-dev (155) separates continuous transcription from message playback settings. Home controls have larger touch targets and the Agent list keeps your place on refresh. Jump to new messages in chat and set up recognition, playback or duplex voice separately. Recording recovery uses fewer file scans and preserves integrity checks and recovery order. iOS build 21 includes the updated Home and Model services views.

- Rabi Glass 0.3.11 (22) adds task completion notices. Agent questions show the prompt and options, with answers on the phone. Voice assistant shows the microphone and live input level during capture, uses the desktop and phone pen animation during transcription, then types out the result.

- Home now refreshes its time labels when the greeting or date changes. Reordering the home page or sidebar shows the drop target and keeps keyboard focus on the moved item.
- io.rabiroute.manager.desktop 0.1.23 refreshes only visible clocks and calendar countdowns. Pinning, toggling or saving a widget highlights the affected card on success.
- Windows question cards retain the editing position when the theme changes. Retry a failed reply in place and see confirmation once the delivery receipt arrives.

- RabiLink Android 0.3.151-dev (154) updates Home, Messages, chat, Settings and device navigation. Agent services lists phone and computer sessions with status filters, usage and new chats. Delivery, Agent and Duplex modes share one persona selector. Choose phone services separately for recognition, playback and live duplex audio. Phone Agent provides an app workspace, phone controls and glasses layout changes with confirmation. Background transcription uses a configurable wake context independent of the persona. iOS build 20 updates Home and persona chat shortcuts.

- RabiLink Android 0.3.151-dev (154) bundles Rabi Glass 0.3.10 (21). Running sessions refresh independently per PC. The glasses distinguish idle from waiting for sync. A failed pet refresh keeps the last successful list for that PC. Each device icon shows a vertical battery that fills from the bottom, a percentage on the right and a moving lightning bolt when charging.

- io.rabiroute.manager.desktop 0.1.22 fixes the event-driven architecture check failure during builds: the widget library clock now documents its local display clock exception, and the Home time display uses a one-shot timer rearmed on demand without changing business state or user behavior.

- RabiSpeech (`rabi-speech` 0.1.12) now sends local synthesis requests and status checks directly to the speech worker, so an unavailable environment proxy no longer interrupts read-aloud.

- Fixed a Windows packaging failure caused by the stale migration target for io.rabiroute.manager.persona. Version 0.1.184 is now a migration source and the target matches the bundled version, 0.1.185.

- Home now offers separate resets for the card, section layout and sidebar menu. Resetting one keeps the others intact. The last visible Home section stays on.

- io.rabiroute.manager.core 0.1.198 / io.rabiroute.manager.desktop 0.1.21 / io.rabiroute.manager.persona 0.1.186 update the WebGUI and desktop windows. Home resumes existing Agent conversations, shows pending replies and opens remote control for supported computers. The grouped sidebar supports search, ordering and hidden links. Customize the Home card and filter a flat list of Agent conversations. Role settings, plans and memory are now in Role services. Existing conversation and role links still work.

- Themes now cover WebGUI, plugin controls and Windows desktop windows. In the desktop widget library, edit built-in notifications, add clocks, notes, countdowns or photos, filter by type, pin, switch to a compact list and share through files or GitHub. [Setup and sharing](docs/user-guide/interface-theme_en.md) · [Widget format](widgets/README_en.md)

- io.rabiroute.manager.persona 0.1.185 / io.rabiroute.endpoint.douyin-personal 0.1.2 / io.rabiroute.endpoint.xiaohongshu-personal 0.1.2 — Show the account form when adding a Douyin or Xiaohongshu personal endpoint. Save the alias and optional inbox settings for that endpoint.

- io.rabiroute.endpoint.bilibili 0.1.5 and io.rabiroute.manager.social-media 0.1.27 now support Agent Send submissions with Route-bound account and archive checks, separate 16:9 and 4:3 covers, AI disclosure and a BV receipt. Fixed the SDK dropping the 4:3 cover.
- io.rabiroute.agent.codex 0.1.73 fixes an asynchronous file inspection incompatibility. If the original executable is missing, discovery continues with the desktop owner. io.rabiroute.manager.persona 0.1.184 fixes type checks for the session count and restored selection.

- Desktop settings plugin `io.rabiroute.manager.desktop` 0.1.19 and the Windows tray (Host 0.15.248) update screenshot annotations. With the F1 text tool, click another position to continue, press Enter for a line break, Tab for a new note below, or Esc to keep the text and finish editing. Drag the left handle to move text and the right handle to wrap it. Settings → System screenshots → Text annotations controls size, color, bold, contrast outline and shadow. New notes default to bold red 20 px text with a thin white outline. Existing annotations retain their saved appearance.

- RabiLink for Android 0.3.149-dev (152) shares a pending assistant refresh with the background service. A selected recognition model stays on its original PC. Longer recordings can travel through the speech relay as binary audio. The assistant distinguishes an offline PC, denied access and a timeout. The message list pauses rendering behind the assistant to reduce memory use. After restart the assistant shows when the recording queue is recovering until the microphone resumes.

- Desktop settings plugin `io.rabiroute.manager.desktop` 0.1.18 adds Theme Workshop with GitHub discovery, shared links and local imports. Preview, install and apply separately, or roll back to a previous version. Create themes from images, animated images and sandboxed HTML, sample colors and verify GitHub share links.

- RabiLink for Android 0.3.148-dev (151) and iOS 0.1.9 (19) separates API connections from the model library. One service can provide multiple model types. MiniMax supports regional catalogs and trials for text, speech synthesis, images and video tasks. Import a local Codex or DSH login file and reimport at expiry.

- RabiLink Android 0.3.148-dev (151) bundles Rabi Glass 0.3.9 (20). Review widget sizes, keep each running session’s source visible and set global and per-widget display rules. Clocks can appear on the minute or hour.

- RabiLink for Android 0.3.146-dev (149) and iOS 0.1.8 (18) adds Settings → Model services. Add, edit, remove and try text APIs directly on the phone or import settings manually from a computer. Android can import keys over a supported paired encrypted connection. On iOS, enter the key on the phone.

- The **Model services** tab now comes first. **Model library** lists individual models and links to quota and connection details. Text models no longer show CLI entries. Use **Add service** to add an API or import a service once from another PC on the same account. The destination stores its own encrypted credentials. Updated io.rabiroute.manager.core 0.1.196 and io.rabiroute.manager.voice-assistant 1.1.108.

- Model services now lists each API once. The library separates text, images, video and speech by model. Compatible APIs support catalog discovery, manual entries and importing the connection with those entries from another PC. MiniMax reference models show their access status. Updated io.rabiroute.manager.core 0.1.197, io.rabiroute.manager.voice-assistant 1.1.109 and Desktop Assistant 0.2.10.

- Fixed a connection that could stay busy and keep sending video after a viewer crash or network outage. Windows Agent 0.4.59 and the local host now extend the session on video delivery confirmed by the receiver.

- The Windows remote control window now appears on the taskbar and in Alt+Tab. Closing it disconnects. Each device remembers its window position, size and full-size state across Mini, bubble mode and reconnects.
- With Windows Agent 0.4.60, the viewer can use the local pointer without a second cursor in the video. Motion skips outdated positions while preserving presses, drag endpoints and releases in order. Motion and keepalives no longer wait for the first recording frame.
- When the local service restarts and its address cache stays stale, the desktop viewer checks the active Host and verifies the Manager instance before connecting.

## 0.15.262 - 2026-12-22

- Search Agent capabilities by feature. Continue existing Claude Code, CodeBuddy Code and OpenCode sessions directly. For Windsurf, Warp and Zed, copy a draft from the session and send it in the original app. WorkBuddy reports delivery status. Check the original app for the result. (`io.rabiroute.manager.persona` 0.1.197, `io.rabiroute.agent.opencode` 0.1.7, `io.rabiroute.agent.claude-code` 0.1.4, `io.rabiroute.agent.codebuddy` 0.1.4, `io.rabiroute.agent.windsurf` 0.1.4, `io.rabiroute.agent.workbuddy` 0.1.36)
- Usage now includes Gemini CLI, Qwen Code and OpenClaw when the original app has saved usage records. (`io.rabiroute.manager.agent-usage` 0.1.10, `io.rabiroute.agent.gemini-cli` 0.1.4, `io.rabiroute.agent.qwen-code` 0.1.3, `io.rabiroute.agent.openclaw` 0.1.3)
- The WorkBuddy accounts dialog refreshes desktop accounts when you return. It no longer checks every 10 seconds. (`io.rabiroute.manager.core` 0.1.208)

## 0.15.261 - 2026-12-22

- Storage workers load modules per task during Manager startup. Parallel QA shows separate progress for plugins and the role catalog, then checks the personas once the catalog is ready.
- Host 0.15.261 writes call records and indexes existing device activity in the background. Existing records remain searchable while the index is built. A restart resumes the work. New records keep their order and clients receive confirmation after commit.
- Host 0.15.261 precompiles more validators for Agent message delivery, built-in personas and the QQ APIs so concurrent Managers repeat less work at startup. Parallel QA measures when the page shell appears and when the target control becomes usable. It also checks for server errors in background requests.
- Manager shares one metadata process across up to eight new packages during startup. Gateway checks are split into smaller groups when a worker fails. Parallel QA reports the failing startup stage and timeout when the host provides them.
- Speech Manager plugin `io.rabiroute.manager.speech` 0.1.27 reports a locally managed runtime as offline until it publishes its endpoint. Checking status does not start the engine or try a default port.

## 0.15.260 - 2026-12-22

- Host 0.15.260 precompiles request and response validators for the bundled computer and device control APIs to reduce startup failures under CPU contention. Parallel QA verifies the generated file and reports the contract compilation timeout when it occurs.
- Host 0.15.260 avoids reloading an unchanged plugin when Windows reports a file read. Notifications with missing paths now use a batched content check. Real edits and recovery after a failed update still take effect. Run `npm run test:gateway-watch` to check the Gateway in isolation.
- Windows QA instances share a CPU budget. Reports include commands for rerunning the suite or one scenario.

## 0.15.259 - 2026-12-22

- Packaging inspects local dependencies in one npm call when the CLI supports direct arguments. Missing or duplicate results and timeouts stop the build before files are copied.
- Windows packaging checks file attributes directly for each path component to reduce preparation time. It still verifies paths, directory links and file contents before each copy.
- Run three QA instances together with `npm run qa:parallel -- --jobs 3`. The new `draft` case checks that edits survive a delayed refresh and a pending save.
- Searching device control history now runs in a separate process so the rest of Manager stays responsive during long scans.
- Conversation situation searches now let other pages respond while files load. Searches skip empty chat indexes and stop queued work at the deadline while keeping results from other sources.
- Up to six background processes now keep plan catalogs for up to 18 roles, reducing repeated loading when switching between roles.
- Gateways buffer recent performance samples during startup and upload them when Manager is ready. Retries back off after a connection failure.

## 0.15.258 - 2026-12-21

- Concurrent requests to stop a reader pool now share one shutdown and wait for the same exit confirmation.
- Parallel QA now checks the backend module catalog too. If a rebuild changes the fingerprint or removes an output at the final check, QA preserves the scenario evidence and fails the run.
- Fixed speech event streams disconnecting after about 15 seconds of inactivity on Windows. RabiSpeech now keeps the connection open on Python 3.10 so playback changes reach the same subscriber.
- Switching between roles keeps up to six plan catalogs available on demand. Opening the same new role concurrently replaces only one idle catalog, reducing repeated waits.
- Backend and Web build metadata now share one source snapshot to reduce repeated reads on busy machines.
- On busy Windows computers, role directory and gateway status queries load only what they need. The catalog reader still runs in a single process and can get CPU time sooner, reducing restarts caused by timeouts.
- During startup and plugin checks, RabiRoute reuses a verified runtime copy when its contents match the source. Plugins with many API operations prepare them in small batches to reduce scheduling delays.

## 0.15.257 - 2026-12-21

- The gateway continues receiving WeChat messages when the status file is busy. Stopping the endpoint cancels pending status retries.
- Node refresh checks the peer directory. A fresh read can start after the configured deadline. The skill catalog distinguishes sign-out, missing permission and temporary service errors.
- Parallel QA supports `--repeat 3` with a fresh browser each round and a dedicated running Manager per scenario.
- QQ Bot loads its route configuration with the channel management setting intact.
- Empty node lists read just the release version and signer. The core management plugin updates with the device page so refresh feedback follows the request. WorkBuddy includes the built web entry and keeps existing account and session bindings.
- Independent API contracts compile in short batches with cancellation, deadlines and atomic registration. Diagnostics keeps its running instance when other services start. Unconfirmed shutdowns keep their original cause across plugin changes. The request type distinguishes live call events from a record with the same name.
- Developers can run `npm run qa:parallel` to exercise nodes and skills in isolated instances with step screenshots. Use `-DistributionOnly` to prepare a local Windows candidate without building the installer or portable archive.
- Updated plugins follow.
  - io.rabiroute.manager.core 0.1.203
  - io.rabiroute.manager.diagnostics 0.1.27
  - io.rabiroute.agent.workbuddy 0.1.35
  - io.rabiroute.endpoint.qqbot 0.1.12
  - io.rabiroute.manager.persona 0.1.191
  - io.rabiroute.endpoint.weixin 0.1.14

## 0.15.256 - 2026-12-21

- Host-only updates can keep the current signed common node release and skip automatic update notices on reconnect. The Manager reuses verified metadata while both the manifest and signing identity remain unchanged. [See the setting](docs/lan-rabi-agent-bootstrap_en.md).
- Session scans release timers and cancellation signals as each read ends. Each routing decision reads the worker lists once and looks up only the relevant message records. Device authorization reuses parsed settings while the file is unchanged and checks for replacement, revocation and deletion on each read.
- The Manager watches the selected and retained package versions. Gateways coalesce file notifications and prepare changed packages. Plugin and desktop overlay settings wait for file replacement asynchronously. Standalone message accounts skip implicit persona plan lookups. Connection observers retry transient status read failures.
- Role edits survive background refreshes. Skills remain visible during temporary refresh failures and disappear when access is revoked. Node refresh waits for the actual result. Leaving an uncached page skips the document scan. Page timing includes content mounting, and slower starts show a placeholder.
- The Windows viewer drops unsent input when video stalls, releases held controls, combines adjacent wheel movements in the same direction and drains complete frames as soon as missing packets arrive.
- Repeated QQ quotes return the original delivery ID. Concurrent message-processing requests that share one send each get a durable receipt. An asynchronous temporary index supports receipt lookup. Scheduled tasks back off while checking unresolved receipts. Telegram retries when connectivity fails at startup. Existing data needs no conversion.
- Web builds use Vite 6.4.6. This release updates the following plugins.
  - io.rabiroute.agent.dsh 0.1.42
  - io.rabiroute.endpoint.heartbeat 0.1.12
  - io.rabiroute.endpoint.napcat 0.1.47
  - io.rabiroute.endpoint.weixin 0.1.13
  - io.rabiroute.endpoint.telegram 0.1.2
  - io.rabiroute.manager.agent-communication 0.1.18
  - io.rabiroute.manager.agent-thread-control 0.1.27
  - io.rabiroute.manager.persona 0.1.190
  - io.rabiroute.manager.desktop 0.1.25

## 0.15.255 - 2026-12-18

- RabiLink now checks for new requests again when a notification arrives during a pending check. A slow receipt for a completed read no longer holds up the next Agent directory request through every retry. The PC preserves the original response when retrying delivery.
- Updating the Persona plugin, including a reload after a Codex adapter change, keeps RabiLink Relay and HTML sharing running.
- The shared voice panel and canvas now follow theme changes in the desktop assistant and voice assistant.
- After a Windows node update, the recovery script checks the recording API using the current task identity. It can restore terminals without an identity and retry the check later with the same receipt. Nodes left untouched by a targeted update are skipped.

## 0.15.254 - 2026-12-16

- Windows x64 now includes [Update Center](docs/update-center_en.md). Open it from Home, Plugins or the tray to update everything, compatible plugins only or the Host only, without using an Agent.
- Pin plugin versions, compare the three plans and see Host ranges, required components, plugin dependencies and optional integrations. Publishers can preview and export compatibility rules.
- By default RabiRoute checks GitHub Stable every six hours and sends a notification. Automatic installation verifies signatures and files, waits for idle time and asks before adding dependencies or permissions. Failed verification triggers a recovery attempt. Check History for the result.
- Releases now generate a signed catalog and individual plugin packages from the matching portable archive. Maintainers can also publish tested plugins independently.
- If another program briefly locks the Manager endpoint file, the Host retries on its next health check so hooks and Update Center can reconnect to the current instance.

## 0.15.253 - 2026-12-16

- io.rabiroute.agent.codex 0.1.74 selects persistent rabi-codex-context 0.4.5 MCP hooks on supported desktops and rabi-codex-context 0.4.4 command hooks on older CLIs. io.rabiroute.agent.workbuddy 0.1.34 recognizes rabi-workbuddy-context 0.4.5. rabi-antigravity-context 0.1.4 excludes system-injected prompts. rabi-dsh-context 0.1.11 verifies the local endpoint and instance before dispatch. The shared transport isolates concurrent events, shares overlapping identity reads and never replays a timed-out request.

## 0.15.252 - 2026-12-16

- Voice Assistant 1.1.111 (io.rabiroute.manager.voice-assistant) adds Delivery, Agent and Duplex modes on desktop. Delivery uses the existing persona chat. Agent has its own text model and tools. Duplex connects to a realtime voice model. All modes share the main persona selector and preserve existing chats.

## 0.15.251 - 2026-12-16

- Windows upgrades that preserve autostart now accept case-only changes to the install path in the task description. The ownership marker and user SID must still match exactly.

## 0.15.250 - 2026-12-16

- Voice Assistant (io.rabiroute.manager.voice-assistant 1.1.110) shares its switch and wake context limit across the web and updated phones using the same assistant computer. Turning the switch off stops capture as each device syncs. Enabling voice from a phone leaves an inactive computer microphone off. The first utterance after a wake word includes up to 6 previous entries by default, adjustable from 0 to 32. The assistant can look up older mobile transcripts on demand.

## 0.15.249 - 2026-12-16

- Customize the Windows startup screen and desktop remote connection in Settings → Interface theme → Theme Workshop → Startup screen. Choose an image and preview Orbit, Aurora, Pulse or Still. A local save takes effect on the next launch or connection.
- Desktop settings plugin `io.rabiroute.manager.desktop` 0.1.20 also lets theme creators include an icon and effect in an exported theme. Personal settings stay on this PC. Select Use theme settings and save to restore the theme defaults.

## 0.15.247 - 2026-12-16

- The Windows startup window and desktop remote viewer share an animated star field that follows the light or dark theme. The viewer shows the device name while connecting and stops the animation on the first frame. Both windows show a still image when Windows animations are off.

## 0.15.246 - 2026-12-15

- Remote control now defaults to automatic frame rate and width. Windows viewer 1.1.0 adds GPU presentation, monitor selection and video recovery. rabi-agent 0.4.58 adds adaptive hardware streaming for individual displays. Device settings ship in io.rabiroute.manager.core 0.1.194.

## 0.15.245 - 2026-12-15

- The persona plugin (io.rabiroute.manager.persona 0.1.183) restores Agent logos in the session list, headings, messages and sub-agent list. Plugin SDK 1.6.1 keeps the Web shell’s plugin catalog shared when builds use linked source directories.

## 0.15.243 - 2026-12-15

- RabiLink Android 0.3.145-dev / Rabi Glass 0.3.8 · Agent session pages keep their header and brightness steady. The status icon moves once on activity changes. Widget labels and pet speech no longer fade in and out.
- RabiLink Android 0.3.144-dev · Tap the question mark in a glasses widget’s settings to see when it appears and how to adjust it. Close the dialog to continue editing the same widget.
- RabiLink Android 0.3.143-dev / Rabi Glass 0.3.7 · Glasses widgets support multiple pets, independent avatar sizing, simple or desktop-style bubbles, five widget sizes and drag snapping. Pin the first page of Agent sessions or rotate pages of 1–5 entries. Show widgets while the phone screen is off, or require both a dark phone screen and a selected event. Brightness can follow the phone. Animation speed is capped at 15, 30 or 60 FPS, transitions follow nine anchor positions and pet messages pause before scrolling. The editor includes a glasses app update shortcut and smaller battery indicators.
- RabiLink Android 0.3.142-dev · Voice assistant lists every PC in the current application. A status light shows connectivity and a waveform indicates shared ASR models. The list refreshes independently and stays visible when the paired PC is offline. Search PCs and models, and reorder only ASR providers.
- Remote control can open a Windows desktop widget and request up to 240 FPS from compatible nodes. Auto keeps browser rendering when the widget is unavailable. (`io.rabiroute.manager.core` 0.1.193, `rabi-agent` 0.4.57)
- Four adapters reuse installed Hooks across delivery rule changes. Codex checks trust and enablement for five events, WorkBuddy prevents duplicate registrations, Antigravity writes changed files only, and DSH reuses its registered plugin. (`io.rabiroute.agent.codex` 0.1.72, `io.rabiroute.agent.workbuddy` 0.1.33, `io.rabiroute.agent.antigravity` 0.1.18, `io.rabiroute.agent.dsh` 0.1.41)

## 0.15.242 - 2026-12-15

- The role list and route settings now open the confirmation dialog when you select Delete. Cancel keeps the route. Confirm removes only the selected route configuration and retains message history and logs. (`io.rabiroute.manager.core` 0.1.192, `io.rabiroute.manager.message-adapter-control` 0.1.54)

## 0.15.241 - 2026-12-15

- The computer executor (`rabi-agent` 0.4.56) recognizes device card thumbnails. List previews keep permission checks and activity records without a live viewing notice. Normal screenshots and remote control retain their notices.
- Device cards (`io.rabiroute.manager.core` 0.1.191) request one thumbnail on a cache miss on supported computers. Refresh Status updates the image on demand. Closing remote control still saves the last frame, with no periodic screenshots.
- Windows nodes (`rabi-agent` 0.4.55) now open from the Start menu. Opening a running node shows its status. CMD and PowerShell sessions share one terminal host per node, which exits with the last shell. The enrollment prompt stays the same. Commands default to background execution. Agents can also request managed resident or detached launches. The updater reuses verified local files and recognizes idle prompts that wrap across lines.

## 0.15.240 - 2026-12-15

- Drag desktop widgets across displays. Each remembers its nearest anchor and offset. Configure session clicks independently for Agent activity and completion notifications.
- RabiLink Android 0.3.141-dev and Rabi Glass 0.3.6 show percentages within battery outlines. A failed PC lookup no longer hides running sessions from other computers.
- RabiLink Android 0.3.140-dev and Rabi Glass 0.3.5 update only changed widgets after saving. Agent activity rotates through running sessions. Both batteries indicate charging, long pet lines scroll and Voice assistant now follows phone recognition.
- RabiLink Android 0.3.139-dev and Rabi Glass 0.3.4 add optional live placement. Drag widgets through the center or beyond the display, retrieve hidden widgets from Added, and save when ready.
- Codex (`io.rabiroute.agent.codex` 0.1.70) shows the running Windows process, backend, repair directory and affected state files before restarting. The desktop dialog reports progress after confirmation. Ambiguous or changed targets stop the repair. Background delivery never restarts Codex.
- **Remote control settings** next to the device list (`io.rabiroute.manager.core` 0.1.190) lets you set rendering mode, target frame rate, maximum width and exit shortcut for every computer before connecting. Auto uses an available local desktop renderer and otherwise keeps browser playback.
- Fixed long stalls when submitting Agent answers from the desktop. Replies go directly to the original session. You can switch questions while waiting and retry after a confirmed failure.
- Task completion notifications appear at the top for 3 seconds each. Choose whether a click opens the original session or a message composer with that session selected.
- The device list (`io.rabiroute.manager.core` 0.1.189) uses the last displayed frame when remote control ends. Browsing the list and refreshing status no longer request screenshots or trigger viewing notifications.
- Usage statistics (`io.rabiroute.manager.agent-usage` 0.1.9) shows cached totals for the selected dates while checking logs in the background. Codex and DSH reuse daily totals. Plain Codex, Claude Code and Buddy logs resume from verified offsets. Fixed missing usage in some compressed sessions.
- Agent rule cards show the destination QQ group or friend’s avatar, name and trigger events. Other destinations use channel icons, with distinct icons for replies to the original chat and automatic follow-ups (`io.rabiroute.manager.persona` 0.1.181).
- Added a [glasses widget troubleshooting guide](docs/rokid-glass-widgets_en.md) covering version checks in Rokid, repeated update prompts and layout acknowledgements.
- Agent rules in role settings show each Agent’s logo in the list, heading and rule editor (`io.rabiroute.manager.persona` 0.1.180).
- Agent sessions (`io.rabiroute.manager.persona` 0.1.179) displays the local preview first and refreshes on directory changes. Temporary failures keep the list visible while the page retries. The page and Windows tray activity count use the same Manager session cache as MCP, HTTP API and CLI.
- Agent questions and Agent activity share a frosted finish on individual cards with clear gaps. Reply to local Codex async questions or configured OpenCode and Kilo Code servers, snooze or dismiss. The Agent capability table shows supported modes.
- In the desktop Agent activity window, new sessions slide in at the top. Removed rows fade out and the remaining rows close the gap. A thin line at the bottom of each completed card shows the time remaining. Scrolling down keeps the current view in place as sessions arrive.
- Settings now groups options under Desktop, Desktop widgets, Interaction and System. The side navigation follows scrolling and jumps to sections on the same page. Agent activity moved to Desktop widgets and keeps its previous visibility, retention and layout. Turning it off releases the window and subscriptions. Updated `io.rabiroute.manager.core` 0.1.188, `io.rabiroute.manager.desktop` 0.1.14 and the Windows tray.
- Persona (`io.rabiroute.manager.persona` 0.1.177) fixes premature timeouts on the Agent sessions page for responses over 450 ms. Local and directly connected devices appear first. Temporary failures keep the list visible and the notice clears after a successful refresh.
- Computer actions sample the screen automatically. A static screen returns only the latest view. When the screen changes, up to two earlier thumbnails appear below it. The main image fits within 1600 × 1440 by default and keeps its own coordinate space.

## 0.15.239 - 2026-12-15

- RabiLink Android 0.3.138-dev adds setup actions beside transcription errors in Voice assistant. Retry loading the PC list, open connection settings, or switch recognition models directly from a model error.

- Mail now offers account and provider sign-in. QQ, Gmail and other common providers get automatic server settings. Google and Microsoft sign-in require registered apps. SMTP on port 587 requires STARTTLS. (Email 0.1.2, Persona 0.1.176)
- Computer control now groups prompts, actions and recording references by Agent session. Each batch returns a frame by default. Each Agent exits after 60 idle seconds. Dismissing one Agent pauses its automatic entry for 30 seconds.

## 0.15.238 - 2026-12-14

- MiniMax Code lists conversations from the local index when available. Activity changes update the overlay without waiting for the CLI to start. (io.rabiroute.agent.minimax-code 0.1.12, io.rabiroute.manager.agent-thread-control 0.1.26)

- Codex 0.4.3, WorkBuddy 0.4.4 and Antigravity 0.1.3 reuse a Windows Hook worker. Review the five updated Codex commands in `/hooks`. The native DSH plugin 0.14.10 and rabi-dsh-context 0.1.10 share progress detection and send each lifecycle event once per connection.
- RabiLink Android 0.3.137-dev limits memory use when reading recent transcripts from large recording histories. It adds an independently scrolling four-column grid and a computer picker for pets. It bundles the 0.3.3 glasses app. When the Rokid service is unavailable, foreground RabiLink opens the matching companion and reconnects. Drag widgets from the library into the preview, arrange them side by side and undo edits. The preview selects green or full color for recognized models. Brief icon animations indicate state changes. Preview, add and arrange ten widgets, including separate phone and glasses batteries, with search in both tabs in Settings → Glasses widgets. Once enabled, the glasses app launches with RabiLink. Agent updates, questions and replies appear at the edges, keeping the center clear. Drag in a pet, select a configured persona, and play cached animations on work events. Idle bubbles use desktop dialogue and duration with independent timing.
- The Agent directory adds five local session sources and retains execution states from WorkBuddy, OpenHands, Antigravity, Kilo Code and Roo Code. Local session events update the cache when a turn starts, waits for input or ends. (io.rabiroute.manager.agent-thread-control 0.1.25, io.rabiroute.manager.agent-communication 0.1.17, io.rabiroute.agent.claude-code 0.1.3, io.rabiroute.agent.codebuddy 0.1.3, io.rabiroute.agent.workbuddy 0.1.32, io.rabiroute.agent.openhands 0.1.3, io.rabiroute.agent.kilo-code 0.1.3, io.rabiroute.agent.roo-code 0.1.3)

- Drag the bottom-right corner of the expanded Agent overlay to set its width and maximum row count. The overlay remembers both settings. A ring around each check shows how much time remains before the row disappears.

- The Agent overlay now flags sync issues only while the directory is loading or displayed tasks are affected. Hover over the device count to see how many sources are offline, unavailable or reporting incomplete activity.

- Fixed stale running counts in the Agent overlay after a cache update. The overlay now retires obsolete rows when a source reports a complete activity list and preserves the last state during an outage or partial sync.

- Bilibili can finally sign in by QR through the unified social entry: `login` used to delegate to the uninstalled biliup interactive terminal and failed with 400 "needs a local interactive terminal" — not even a QR flow. The entry now drives Bilibili's own passport QR API (session state is still read from `login/status` and stopped with `login/cancel`), and after confirmation writes the session into the `bilibili-inventory/credential.json` that duplicate check and submission read, keeping a same-account `buvid3`. `io.rabiroute.manager.social-media` 0.1.24

- The social publishing page now shows and submits only the fields the current platform + kind accepts: the capability catalog publishes a per-kind allowed-field list, and the page disables inputs that do not apply (for example Zhihu articles no longer offer a description or category ID, Douyin video no longer offers unavailable fields). Switching platforms no longer carries stale fields over and gets the whole submission refused. `io.rabiroute.manager.social-media` 0.1.23

- Douyin video no longer accepts `bgm` (that is a Douyin note argument; the video subcommand does not have it and would reject it as an unrecognized argument). A missing video file or article content file is now refused at argument validation with a clear message instead of waiting until a browser session starts for the CLI to complain. `io.rabiroute.manager.social-media` 0.1.22

- Fixed Zhihu and Dayu article publishing being impossible: the video subcommand's required fields (Zhihu's originality declaration, Dayu's category and cover) were applied to the article form too, so omitting them said "required" and supplying them said "not supported" — no input could pass. Article forms now use only their own required fields and title limits (Zhihu article 100 characters, Dayu article 5–50). `io.rabiroute.manager.social-media` 0.1.21

- Device card previews now go through the same-origin device-control entry (`io.rabiroute.manager.core` 0.1.186). The direct peer path dropped the browser's Origin header during the hop, so the owning Manager could not tell it apart from an Agent and rejected the read; the same-origin entry re-attaches the WebGUI provenance. Reading the display list for a remote desktop now allows a 12-second budget for a cold peer and retries once, so the multi-display switcher is not silently lost.

- Fixed the previous browser sign-in change that stopped Xiaohongshu and Douyin message endpoints from saving their session: those two platforms have the endpoint card hand the captured cookies to that Route's own account store, while X is saved by the login plugin itself. The response is now per platform: message-endpoint platforms still receive their credentials, and X's stays server-side. `io.rabiroute.manager.login-browser` 0.1.5

- Browser sign-in can now actually detect "signed in": all three platforms' session cookies are httpOnly, invisible to page scripts, so the old `document.cookie` check meant a successful login was never detected. Reading the cookie jar directly makes it work — verified in real Chrome against an httpOnly session cookie. `io.rabiroute.manager.login-browser` 0.1.4

- Fixed browser sign-in failing to read cookies in real Chrome: the cookie read and write commands only exist on the page session, but were being sent to the browser connection, so success detection never saw a login and X posting could not inject its session. Now called on the page session, and just verified to write and read back a cookie. `io.rabiroute.manager.login-browser` 0.1.3

- Browser sign-in is now both steadier and quieter: the credential is saved the moment login succeeds instead of waiting for someone to poll, and state/subscription responses no longer return cookies — only state and hints. `io.rabiroute.manager.login-browser` 0.1.2

- One Bilibili scan now feeds the duplicate check and submission too: after a QR scan or a manual authorization, the same session is mirrored into the credential file those read, so no second copy has to be saved by hand and the two halves cannot drift apart. `io.rabiroute.endpoint.bilibili` 0.1.4

- The social publishing page's kind list now shows only the kinds this entry can actually submit: Bilibili articles go through an official API with different fields, so they are noted as "also via official API" instead of being selectable and then refused. `io.rabiroute.manager.social-media` 0.1.20

- The social publishing page now switches to a kind the selected platform supports when the platform changes: WeChat and Xueqiu publish articles only, X posts notes only, so an invalid kind can no longer be left behind. `io.rabiroute.manager.social-media` 0.1.19

- Bilibili video through the unified publish entry now really works: it routes to the SDK submission (two covers, AI declaration, originality/source, no-reprint and scheduling all take effect) instead of a CLI path that depends on biliup. `io.rabiroute.manager.social-media` 0.1.18

- Social sign-in sessions now release their child process when the plugin reloads or unloads, so a sign-in still waiting for a scan is not left behind. `io.rabiroute.manager.social-media` 0.1.17

- Bilibili's video publishing entry now points at the SDK submission that actually works (two covers, AI declaration and originality/source all go through it), instead of a CLI entry that depends on biliup. `io.rabiroute.manager.social-media` 0.1.16

- Fixed the social publishing manager's upgrade path: older social publishing versions (0.1.9 through 0.1.14) now migrate to the current version through the package migration map instead of stopping at 0.1.12. `io.rabiroute.manager.social-media` 0.1.15

- The social publishing page now labels X's fields correctly: the text field says "Body (X post text)" and the media field notes the four-item limit, instead of a title hint that only holds for Bilibili. `io.rabiroute.manager.social-media` 0.1.14

- Social sign-in on Zhihu, WeChat Official Accounts, Dayu, Xueqiu and YouTube now runs as a queryable session too: it returns a session id as soon as the browser window opens, instead of holding one HTTP request open until the whole wait times out. `io.rabiroute.manager.social-media` 0.1.13

- The plugin source index now links to the Bilibili endpoint and browser sign-in plugin.

- The social account check now tells a missing login apart from an expired session: the first asks you to sign in once, the second asks you to sign in again, instead of returning a bare `invalid`. `io.rabiroute.manager.social-media` 0.1.12

- Upgrades now carry existing unpinned selections forward to Social Media 0.1.12, Bilibili 0.1.3 and Xiaohongshu Mini Program 0.1.2. Explicit version pins stay in place.

- Social publishing is now one manager: 15 platforms including X share a single capability catalog, sign-in entry and submission path instead of a private copy per platform. `io.rabiroute.manager.social-media` 0.1.11

- New browser sign-in subsystem `io.rabiroute.manager.login-browser` 0.1.1 lets Rabi own the scan window's lifetime: start, wait, detect success and release. A new platform only declares a login recipe.

- X submission now has a browser driver: text and media are filled into the compose page, and the session lives in the login subsystem's encrypted store. X sign-in is visible in the unified entry and does not pretend to offer a QR code.

- Bilibili duplicate checks and full-field submission are complete: two-ratio covers, AI declaration, originality/source exclusivity, no-reprint and scheduling; a read-only duplicate check runs before publishing. `io.rabiroute.endpoint.bilibili` 0.1.3

- The Xiaohongshu message endpoint card now includes the browser sign-in panel and saves the local credential after login. `io.rabiroute.endpoint.xiaohongshu-miniapp` 0.1.2

- io.rabiroute.manager.core 0.1.185 / Rabi Agent 0.4.52 · Use `recording.export` to turn a window or desktop recording into an MP4, WebP or GIF. Select a range and add playback speed changes, captions, zoom, highlights and click cues. Requires a compatible Host and Windows node.

- One Bilibili endpoint now handles inbox activity and live chat. Verify the creator account, check the video, upload it and confirm submission on the same card.

- The Add Agent dialog shows what each Agent does below its name. Search by description or instance alias.

- Hook details separate automatic context from user settings at each stage. Open the current role’s agent rules directly from the guide.

- Agent Hook details now show matching inputs, model context and supported automation rules for each lifecycle event and adapter.

- The larger Add message endpoint and Add Agent dialogs keep their size while you search. Select a category or device to jump to its section, or scroll the full list to update the navigation highlight.

- The always-on-top Agent window now shows icons without circular backgrounds. Completed tasks stay for 180 seconds by default. Set the duration in seconds under Settings → Desktop features, or use 0 to keep them until cleared. Fixed a spinner overflow after extended system uptime. io.rabiroute.manager.desktop 0.1.13

- QQ startup and background recovery now preserve incomplete connection files before repairing the bound account. Recovery resumes after disk space becomes available. `io.rabiroute.endpoint.napcat` 0.1.46

- Identify message endpoints by their brand icons. Bilibili Inbox receives new direct messages, likes, replies and mentions. Bilibili Live receives danmaku, gifts, likes and stream state. The creator API supports authorized video submission, draft queries and statistics.

- io.rabiroute.agent.codex 0.1.68 uses the recency index, io.rabiroute.agent.antigravity 0.1.17 reads its local database directly, and io.rabiroute.agent.dsh 0.1.40 reuses validated credentials on active connections to reduce stalls during session updates.

- Select integration tags in Agent capabilities to inspect registered hooks, injected context and automation settings.

- Codex 0.4.2 and WorkBuddy 0.4.3, Antigravity 0.1.2, DSH companion 0.1.9 and Rabi Agent 0.4.51 share Hook deadlines. WorkBuddy on Windows reuses a local process with a 520 ms foreground limit. Embedded foreground waits are capped at 800 ms. Oversized tool replies keep failure markers. Codex completion reminders now accept different thread and plan directories. WorkBuddy adapter 0.1.31 checks the shared script.

## 0.15.237 - 2026-12-14

- Recover empty QQ connection files from the same account and replace settings atomically on Windows. Rabi checks the saved account again if the launch reply times out and keeps other sessions intact. `io.rabiroute.endpoint.napcat` 0.1.45

- io.rabiroute.manager.persona 0.1.169 · Agent capabilities now shows plugin declarations only. Device checks stay in the Agent directory.

- Agent session lists, WebGUI and the Windows overlay use cached observations. Desktop events update individual tasks. Disconnects preserve the last state and only confirmed completions trigger the animation. io.rabiroute.manager.agent-thread-control 0.1.23 · io.rabiroute.agent.codex 0.1.66 · io.rabiroute.agent.qoder 0.1.3 · io.rabiroute.agent.dsh 0.1.39 · io.rabiroute.manager.persona 0.1.168 · Rabi MCP 0.2.9

- io.rabiroute.manager.persona 0.1.166 · The capability filter reuses the installation cache. Previous skill states stay visible during refresh, with installation available only after verification.

- io.rabiroute.agent.minimax-code 0.1.11 · Check, install and update MiniMax Code skills from the Agent directory.

- Voice Assistant 1.1.105 The Web assistant shows recent transcripts on return, distinguishes configuration, PC, model and service problems, and restores background capture using the selected PC and model while enabled.

- io.rabiroute.agent.opencode 0.1.5, io.rabiroute.agent.minimax-code 0.1.10, io.rabiroute.agent.workbuddy 0.1.30, io.rabiroute.agent.codex 0.1.64, io.rabiroute.agent.antigravity 0.1.16, io.rabiroute.manager.agent-adapter-catalog 0.1.15, io.rabiroute.manager.persona 0.1.164 · The Agent directory opens from cache and refreshes in the background. Install or update Hooks and Skills directly. It detects MiniMax Code Desktop and npm installations. Filter capabilities to installed local agents and see reporting, delivery and integration support. Setup distinguishes unavailable checks, missing configuration and script mismatches. WorkBuddy Hook updates preserve unrelated commands in shared groups.

- Rabi Agent 0.4.50 · Mac nodes running macOS 14 or later support remote desktop viewing and foreground keyboard and mouse control. The RabiRoute 远程控制 app shows permission status and lets you disconnect from the menu bar.

- io.rabiroute.manager.core 0.1.182, io.rabiroute.manager.message-adapter-control 0.1.50 · Role cards show message inputs and the Agent in one row. Multiple inputs show icons and a total. Click the list icon to search and inspect all inputs. A single input shows its name. Local Routes without inputs link to endpoint setup. Chat previews stay on one line.

- Android 0.3.130-dev keeps the voice assistant connected while enabled and shows the last known state on return. Background transcription uses the selected recognition PC and model, retries after disconnects and distinguishes missing setup, offline PCs, service failures and unavailable models. The phone streams a recording in one request and falls back to the speech relay for legacy connections. Encrypted relay transfers pause for slow readers and resume as they catch up.

- Web Agent sessions, workbench chats, role chat, endpoint history and mobile conversations use grouped bubbles, avatars, names and Markdown. Available images, GIFs and files appear inline. Metadata-only attachments keep their names. Role chat keeps its header and composer visible and bounds connection notices. Updated `io.rabiroute.manager.core` 0.1.180, `io.rabiroute.manager.persona` 0.1.163 and `io.rabiroute.manager.video` 0.2.230.

- io.rabiroute.manager.core 0.1.179 · Device Connectivity now has one Device list for computers, phones, and glasses. Select the information icon to see services or edit aliases and tags. Former Connected devices links keep the selected device.

- Windows shows a transparent, always-on-top Agent display by default (io.rabiroute.manager.desktop 0.1.12). Expand it to see running sessions across devices. A check animates when a turn ends. The eraser clears completed entries only. Disable it in Settings → Desktop features. Hover over a status icon for details. The display reads cached activity only. io.rabiroute.agent.codex 0.1.63 · io.rabiroute.manager.agent-thread-control 0.1.21
- Message endpoint settings in Message services shows independent account cards side by side in a fixed-size dialog with horizontal scrolling. QQ offers QR, quick and password sign-in, then displays your avatar and nickname. Rabi manages local ports and connections. Updated `io.rabiroute.manager.persona` 0.1.162, `io.rabiroute.endpoint.napcat` 0.1.43, `io.rabiroute.endpoint.weixin` 0.1.12 and `io.rabiroute.endpoint.qqbot` 0.1.11.

- RabiLink mobile now has a layout contract (Android 0.3.126-dev, iOS 0.1.7 build 16). All three surfaces share the radii, spacing, text sizes and touch targets in `apps/rabi-mobile/shared/layout/layout.json`, and the tests fail when any surface uses a value outside that contract or renders text below 12px. The account block fits one 48px row; two stacked 44px buttons used to push the title bar to 88px, hiding about half a conversation row above the fold. The avatar, the two text lines and the time column in a conversation row share one centre line. Conversation source tags moved from 10px to 12px, and no surface renders text below 12px. The Android shell reads radii, text sizes and spacing from `RabiLayoutTokens` instead of per-call literals.

## 0.15.236 - 2026-12-14

- RabiLink mobile now has a motion system (Android 0.3.125-dev, iOS 0.1.6 build 15). Android, iOS and the shared web surfaces all read the durations, easing, distances, scales and haptic tiers in `apps/rabi-mobile/shared/motion/motion.json`, and the tests fail when any surface uses a value outside that contract. Screen changes, list rows, chat bubbles, delivery states, the chat tool panel and the "new messages" pill all transition directionally, and delivery states step through instead of being replaced. A pending first read of the conversation list shows a skeleton, and reading the computer list uses inline progress. Sending, delivery, computer switches and tab changes use three haptic tiers. With the system "remove animations" setting on, every translation and scale stops. The voice assistant waveform only scales instead of changing height per frame, and icon stroke width is unified at 1.8.

## Unreleased

- io.rabiroute.endpoint.douyin-personal 0.1.1 / io.rabiroute.endpoint.xiaohongshu-personal 0.1.1 / io.rabiroute.manager.social-media 0.1.26 — Add Douyin and Xiaohongshu personal accounts separately from business and mini program support. Open note or video publishing for the selected account. Forward selected private messages through the local bridge and confirm replies in the original conversation.

- RabiLink Android 0.3.136-dev (139) no longer pins one computer’s connection status at the top of Settings. Expand Connections and computers to see sign-in status and connection guidance.

- The Windows tray fixes unreadable text in the desktop pet's right-click menu and the pinned image window menu. When Windows uses a dark color scheme while Rabi uses the light theme, a native menu drew white labels over the already-light application palette. Every owned menu now follows the same theme as the tray and the task panel, so light, dark and custom themes all paint labels and surfaces from one palette.

- Thread control plugin `io.rabiroute.manager.agent-thread-control` 0.1.20 refreshes local Codex independently. A slow session index no longer hides confirmed running tasks, and an activity timeout keeps the session list available.

- Thread control plugin `io.rabiroute.manager.agent-thread-control` 0.1.19 publishes each source as it becomes ready after startup. MCP and WebGUI share the Agent API cache. Persona plugin `io.rabiroute.manager.persona` 0.1.160 reads local pages alongside computer discovery and restores older selections in the background. Codex plugin `io.rabiroute.agent.codex` 0.1.62 marks root sessions while keeping workers discoverable.

- The Windows tray prepares screenshot controls while idle to reduce the wait after a shortcut. Ctrl+A and window snapping stay on the monitor under the pointer. Manual selections can still span monitors. A failed desktop capture no longer substitutes a single monitor.

- Message services includes a Social platforms group. Douyin Enterprise, WeChat Official Accounts, Xiaohongshu Mini Program Support, Facebook Page and TikTok Business use their platform grants to receive authorized private or support messages and reply through the same channel. Douyin also provides authorized video metrics, comment reads, and comment replies.

- Social media publishing and data 0.1.10 lists publication types, data methods, and inbox readiness per platform. The 16 `social-auto-upload` destinations and the self-hosted Douyin and TikTok link collector remain available. Official APIs now read YouTube videos, channels, and published comments and the authorized TikTok account's public profile and videos. See the [integration guide](docs/social-media-integration-assessment_en.md) for account requirements. Publishing timeouts continue to report unknown outcomes.

- Bilibili Open Platform supports authorized account reads and plain-text article submission. The official Weibo CLI supports reading the account's posts and received public comments.

- Message Adapter Control (`io.rabiroute.manager.message-adapter-control` 0.1.49): new role bindings require both a verified client and an active adapter on the same computer. Device sessions do not prove installation. Saved bindings, sessions and working directories stay intact.
- Persona (`io.rabiroute.manager.persona` 0.1.158): the Agent directory lists verified endpoints by computer with separate Hook, MCP and quota status. One-click setup is offered only when the local provider supports safe creation. After setup the directory rechecks presence and status, hiding endpoints that can no longer be verified. Agent capabilities remains accessible from every tab.

- Desktop pet (`io.rabiroute.manager.desktop-pet` 0.1.14) now uses one animation library per role: assets live in `desktop-pet/animations/` and `desktop-pet/animations.json` describes the slots and playback rules. Legacy pack directories are read only when merging, never modified or deleted; once a role owns a library, legacy pack import and cache writes are refused so two datasets cannot coexist. Persona (`io.rabiroute.manager.persona` 0.1.158) adds a motion studio to edit slots, preview frame by frame, drag to reorder, set random timing and try playback directly.
- The WebGUI sidebar footer is now one status card: connection state, language, User Guide, GitHub and a More menu (Open configuration directory) share one row above the Rabi account entry. State changes, hover and menu opening animate and follow the reduced-motion setting. **Create role** no longer occupies the sidebar footer and moved to the top right of **Role services → Role list**.
- MiniMax Code adapter (`io.rabiroute.agent.minimax-code` 0.1.9): declares the `agentThreads` capability, so the RabiRoute Agent thread bridge can list, read and deliver to MiniMax Code sessions by their complete session ID. A running target session is treated as not sent: the original delivery ID is kept and the delivery becomes `queued`, and the recovery timer retries it after the current turn ends. Steering (`deliveryMode=steer`) belongs to the desktop process that owns the session, so a separate RabiRoute process returns an explicit error instead of pretending success. Explicit per-message delivery modes arrive with the next Manager rebuild.
- Workbench (`io.rabiroute.manager.video` 0.2.229): the canvas shows runtime feedback directly. Cards distinguish queued, running, waiting, succeeded, failed, reused, blocked and interrupted states; failed, blocked, interrupted and stopped cards show the reason; running cards show the latest output line and a real progress bar; the toolbar shows the latest run's finished count, failures, waits, suspected stalls and elapsed time. A running node is only marked as suspected stalled after 10 minutes without new output (30 minutes for Agent nodes); waiting for a person, confirmation or an Agent, and queueing, are normal. A node reports progress by printing `RABI-PROGRESS {"current":3,"total":8,"unit":"segments"}` on stdout or stderr. The run progress endpoint now returns a real `updatedAt`.
- Workbench (`io.rabiroute.manager.video` 0.2.227): the run panel shows the original scope, successes and reused results. Filter to issues and jump to the affected card. Resume preserves the original parameters and scope and cannot queue while the original execution is unsettled. Recorded file digests are no longer presented as live verification.
- Persona (`io.rabiroute.manager.persona` 0.1.155): the role configuration Profile tab is now a role overview. A hero card shows the avatar, role name and primary actions, and six status tiles read real data (message connectors, expression & voice, virtual avatar, skills, shortcuts, automation) and open the matching tab. The left column adds a Chat log card with the role's three latest chat records; selecting one opens the chat interface. Core (`io.rabiroute.manager.core` 0.1.178): the chat interface accepts `?tab=archive` to open the recorded history directly.

## 0.15.235 - 2026-12-14

- Plugins report startup and retirement independently. Ready and failed plugins report their status while others in the same batch are still starting. Initialization notifications that arrive together share a dependency graph pass.
- Plugin management can return explicitly pinned instances to the release's declared package migrations. Instance IDs, configuration, and enabled state carry forward. Read the installed instance catalog to verify the running version.

## 0.15.234 - 2026-12-14

- Rabi Agent 0.4.49 negotiates presence checks with the host. Periodic reports carry verified endpoint IDs and types only. Legacy, disconnected, expired and mismatched reports provide no proof. Authorized hosts can recover read-only catalog and status requests over the existing relay, never after an explicit denial.
- The connector now locks its WebSocket dependency to ws 8.23.0, matching the host. Existing settings, sessions, working directories and permissions are preserved.
- Agent Adapter Catalog (`io.rabiroute.manager.agent-adapter-catalog` 0.1.13) checks presence per provider. WorkBuddy (`io.rabiroute.agent.workbuddy` 0.1.28) and DSH (`io.rabiroute.agent.dsh` 0.1.38) report Hook status. Codex (`io.rabiroute.agent.codex` 0.1.61) only reuses recent quota checks; Copilot CLI (`io.rabiroute.agent.copilot-cli` 0.1.10) creates missing MCP settings on explicit local request without overwriting files.

## 0.15.233 - 2026-12-13

- Align the Codex adapter contract check: role sections and message-endpoint settings no longer start an Agent scan, and entering Route settings uses the shared scan entry so message-only configuration does not rescan.

## 0.15.232 - 2026-12-13

- Settings (`io.rabiroute.manager.core` 0.1.177) now uses a left-hand feature list with the matching panel on the right: desktop and appearance, selection and read-aloud, chat and input, storage and directories, LAN access, and timeouts. The desktop plugin (`io.rabiroute.manager.desktop` 0.1.11) moves its selection settings out of the desktop card into the dedicated category together with the read-aloud model. The style baseline registers the new Settings, selection reader and Agent directory components.
- Selection read-aloud accepts per-model TTS parameters. The UI reads the capabilities a model declares and only shows the voice, language, speed, emotion, and style controls it supports; fixed-speaker models such as ONNX-VITS offer their built-in voice list. Parameters are saved with the selection reader settings and sent with the Windows read-aloud synthesis request. Voice Service (`io.rabiroute.manager.speech` 0.1.25) and RabiSpeech (`rabi-speech` 0.1.11) supply them.
- Agent Services adds a searchable Agent directory grouped by computer. Opening settings automatically checks endpoints that support scanning. Adding an Agent to a role only binds an existing endpoint; disabling or removing the binding leaves endpoint settings unchanged. Message Adapter Control updates to `io.rabiroute.manager.message-adapter-control` 0.1.46.
- Persona (`io.rabiroute.manager.persona` 0.1.150) opens Add message input in a centered dialog grouped by purpose with search. Choosing a type continues the existing connection setup and role association.
- Voice Assistant (`io.rabiroute.manager.voice-assistant` 1.1.103) uses the same machine proxy settings for Codex search and text generation as for quota checks when an account has no proxy. Search now waits for the full answer before returning the summary, citations and usage.
- The desktop screenshot toolbar now anchors to the available area of the screen that owns the selection: near the bottom edge it moves above the selection instead of the taskbar or off-screen, and it re-anchors when the overlay resizes or monitor scaling changes. The text properties bar follows the same bounds.


## 0.15.231 - 2026-12-13

- The WebGUI shell gains one elevation and feedback system: cards, menus and toasts share layered shadows and a top highlight, cards show a soft glow that follows the pointer, buttons gain a sheen and press feedback, and status badges pair their tone with an icon. Empty states gain eight theme-aware line illustrations that draw themselves in, notifications become stacked toasts, and icon-only buttons use one `v-rr-tip` tooltip.
- The desktop assistant and shared voice panel gain a glow and gradient on the voice state: a halo while listening, gradient level bars while speaking, a soft outer glow on the live input and a top highlight on the primary button.
- RabiLink Mobile (Android 0.3.124-dev) keeps the light and dark voice assistant themes and follows the system setting.
- Workbench (`io.rabiroute.manager.video` 0.2.226) uses the main-interface tokens (`--rr-*`) in the canvas, run panel, Agent chat, media bindings, node fields and audio preview, so the light theme no longer forces a dark surface. Canvas and per-run parameters gain date-time pickers; pick a day and time to the second or clear the value, and edits retain the displayed UTC offset. Date-only parameters still select a calendar day.
- Persona (`io.rabiroute.manager.persona` 0.1.148) unifies the template tags of the unidentified-account list in the identity card; Speech (`io.rabiroute.manager.speech` 0.1.24) keeps the searchable audio picker and the shared badge import.
- Desktop profile and package migrations target the current plugin versions (Workbench 0.2.226, Persona 0.1.148), so older installations migrate to the new versions.
- NapCat (`io.rabiroute.endpoint.napcat` 0.1.42) lists every account bound to the connection and highlights the account used to open settings. Guided sign-in remains focused on the selected account.

## 0.15.230 - 2026-12-13

- Android 0.3.124-dev carries the voice assistant light and dark themes into the unified mobile project and retains the timestamp layout for background transcripts.
- Repair the audio-stream picker and status component import in Voice Service (`io.rabiroute.manager.speech` 0.1.24) and the identity card in Persona (`io.rabiroute.manager.persona` 0.1.146) while preserving the searchable picker. Update Desktop plugin migrations to select versions supplied by this installer.
- Include the updated desktop theme and plugin styles, and select the seven corresponding plugin releases in the Desktop profile.
- The Voice Assistant catalog can list all models from OpenAI-compatible providers and use the machine’s existing OpenCode login for its model catalog.

## 0.15.229 - 2026-12-13

- Align seven Desktop profile pins with the plugin versions supplied by the source tree so the Windows package can build. The NapCat account pool remains on 0.1.41.

## 0.15.228 - 2026-12-13

- NapCat (`io.rabiroute.endpoint.napcat` 0.1.41) moves QQ accounts into a Manager-wide pool at `data/endpoints/napcat/instances.json`. Each account keeps its OneBot/WebUI origins, credentials, launcher, working directory and bound QQ in one authoritative place, so it can sign in before any Route binds it, independent of endpoint bindings and personas. Accounts still written inside a Route are adopted during startup without overwriting entries already edited in the pool.
- Routes keep a full mirror of each account plus the fields they own (enable, auto-login, WS port), so process records, port recovery and older readers never depend on the pool; reads resolve through the pool, one edited account applies to every Route that binds it, and a signed-in account is never rewritten. A new read-only `GET /api/message/napcat-pool` lists pooled accounts without credentials, and the endpoint card shows that summary.

## 0.15.227 - 2026-12-13

- Daily Windows releases build from a pinned commit, verify artifact checksums, and check the remote again before publishing. Existing drafts are preserved.

## 0.15.226 - 2026-12-13

- Android reads the route and chat caches in the background, retains the visible conversation when returning, and discards stale reads after the connection changes.
- Add iOS Agent Services using the active connection and PC instance. Closing the page or switching connections clears that page's session credential.
- Add an Android Agent Services entry that verifies the original connection and PC instance before opening. Repeated taps open one view.

## 0.15.225 - 2026-12-13

- RabiLink Relay can verify the selected device ID and instance GUID when a phone opens a Web session, and rejects a changed target.
- Add Rabi character reference sheets and turnarounds for the standard and chibi designs.
- Android catches up on role chat for the original account, computer, and conversation. Progress advances only after a complete page is validated for the active connection.
- Android keeps the existing route catalog cache when its contents are unchanged, avoiding rewrites when runtime diagnostics change.
- iOS restores local messages in the background while Settings are available. A failed read can be retried in place while preserving the connection's drafts and outbox.
- Android PC history opens with recent conversation titles cached for the same account and refreshes the device and history lists in the background. Revoked access clears the relevant preview.
- Android chat reuses the local message index by conversation when the file identity can be verified. Reads reflect restored or replaced ledgers.
- Update the Japanese overview, documentation indexes, and guides for Web caching, device maps, glasses recording, and iOS delivery receipts.
- Message batches show the original receipt time and its time zone. QQ history uses the shared chat time format.
- Update node enrollment navigation and remove the obsolete message-history timer exception from the architecture check.

## 0.15.224 - 2026-12-13

- Add regression coverage for Web asset caching, compression fallback, and message-history event isolation. Update the Message Services and Codex Desktop guides.
- Regression checks cover plugin translations, connected accounts, role message previews, and device video events.
- Role status prefers the role connection and falls back to the message route for the same source when needed. Web regression checks cover navigation and the model-call history entry.
- Android Voice Assistant orders background transcripts by time and preserves the reading position. Opening glasses settings during recording hands off the existing connection between the foreground and the recording service, and discards callbacks from retired connections.
- Regression coverage for Plans and Memory now checks that hidden views pause requests, reopening resumes the first interrupted page, and failed pagination retains visible content.
- Workbench (`io.rabiroute.manager.video` 0.2.221) shows the saved preview when opening run or node history and refreshes it in the background. Closing history stops reads, refreshing preserves expanded pages, and access denial clears the affected preview.
- Diagnostics use the shared gateway lifecycle state. Live status overrides stale snapshots while retaining process details and diagnostic records.

## 0.15.223 - 2026-12-13

- The local Web GUI can serve verified gzip assets. The original file remains available when a sidecar is corrupted, differs from its source, or the browser does not accept gzip.

## 0.15.222 - 2026-12-13

- Persona (`io.rabiroute.manager.persona` 0.1.145) can read an individual role chat message by its original ID. Android confirms delivery after storing the original message, deduplicates replies by a stable ID, and retains the original transport ID for call binding.
- Workbench (`io.rabiroute.manager.video` 0.2.220) resolves pending receipts by project, canvas and run ID. An event received during submission triggers a read of the original run once submission finishes. Events from other canvases do not trigger receipt reads.
- The capability map links to the unified Android source directory.
- Relay reuses compressed remote Web GUI assets and lets browsers validate existing copies. Protected assets still require authorization on each request.
- iOS reads the original message receipt after the matching phone receives a status notification. The online client also checks pending receipts when using an older Relay or waiting for a task submitted before the upgrade.
- Android refreshes the visible PC chat history for the matching account and device, coalescing multiple changes into a single follow-up read. Manager continues to forward its existing events if an older Relay rejects the history notice or leaves its response open.

## 0.15.221 - 2026-12-13

- Route Control (`io.rabiroute.manager.route-control` 0.1.33) resumes phone screen notifications for the original device. Relay replays only the latest changed notice, and the web client reads the current status after receiving it.
- The Web GUI loads the common MDI glyphs first and other font subsets on demand. It uses the original complete font if the upstream font version changes.

## 0.15.220 - 2026-12-13

- RabiLink waits for the local listener before starting its relay worker. Reconnection resumes queued work, and late responses from the prior connection cannot overwrite current status. Device discovery keeps valid entries when individual records are malformed.

## 0.15.219 - 2026-12-13

- Core management (`io.rabiroute.manager.core` 0.1.176) discards stale pointer coordinates after a desktop layout change and uses the original receipt to track held keys. LAN enrollment keeps an already verified identity and shows updates as pending while an older connector is busy.
- Rabi Agent SDK 0.4.47 restricts desktop coordinate leases to pointer input. Closing an Android virtual display fences new input and waits for the original requests and bridge process to settle, while other virtual displays stay available.


## 0.15.218 - 2026-12-13

- A configured primary Agent session can recover after archiving in its original workspace. Concurrent recovery requests share the same reserved session and preserve a newer saved role binding.


## 0.15.217 - 2026-12-13

- Message search no longer polls idle indexes. Queries catch up on writes from other processes, and late results from a stopped search owner are discarded after reconnecting.
- The WebGUI reads the plugin catalog and its modules in parallel on startup. It reuses prefetched modules from the same catalog revision and fetches the current modules after a publication change.
- Rabi Agent SDK 0.4.46 reads the connection operation directly. If an older Manager rejects the filter, the SDK verifies its identity before reading the general catalog.


## 0.15.216 - 2026-12-13

- Phone requests can briefly wait for an in-progress role-context index refresh. The original authorization is checked after the wait, and a timeout remains retryable.
- Core management (`io.rabiroute.manager.core` 0.1.175) organizes the guides by task in all three languages and adds a Message services entry. The overview follows the Route lifecycle when enabling restart.
- ADB bridges notify Device Control when the original APK installation settles. The panel checks the same receipt on an event or reconnect (`io.rabiroute.manager.route-control` 0.1.32).

## 0.15.215 - 2026-12-13

- When a Route has several QQ accounts, message pagination cursors stay with the selected account. Switching accounts starts a fresh page.
- Background Agent session-title refreshes use the published adapter and release their native invocation when finished.
- Agent deliveries include the local UTC offset. New messages show the previous confirmed delivery from the same source to the same session. Retries keep the stored message.
- When a local Agent adapter is unavailable, Manager retains the phone message if it can prove the prompt was never sent. Delivery resumes with the original ID and target once the adapter is available.

## 0.15.214 - 2026-12-13

- Bundled skills can sync to each Agent after installation. References to source-only resources link to the project repository, while local links still resolve inside the package.

- NapCat / OneBot (`io.rabiroute.endpoint.napcat` 0.1.40) lets one Route bind several QQ instances, so multiple accounts can stay signed in under the same endpoint policy, logs and Agent. Each instance keeps its own identity, OneBot HTTP origin, RabiRoute WS port, NapCat working directory and login state. Duplicate instance ids are rejected on save, as is two instances sharing one NapCat directory.

- The endpoint card now shows status and sign-in controls per account and adds an "Add QQ" action. Adding an account appends an instance instead of replacing the signed-in one, and a second QQ no longer needs a new Route. Each instance keeps its own enable and auto-login settings, so a disabled account stays configured and can be re-enabled without another sign-in.

- Chat-history reads now require an explicit instance when a Route has several, instead of guessing. Configuration normalization keeps every instance; duplicate ids collapse to one entry rather than failing the whole Route.

- NapCat group files and diagnostics keep accepting older requests for a single enabled QQ account. Requests can specify the instance when several accounts are enabled. For duplicate historical IDs, the previously enabled account stays active.

- Voice Assistant (`io.rabiroute.manager.voice-assistant` 1.1.97) reads the system proxy asynchronously for Codex quota when the account has no proxy of its own. It shares a short cache and checks proxy exclusions against the actual quota URL.

## 0.15.213 - 2026-12-13

- The Plugins page shows installed instances while the available packages load in the background.

- Project documentation (Core 0.1.174) loads the bundled guide text, image previews, and links to full-size images.

- Agent endpoints sync skills in the background so file I/O stays off the Manager thread. A legacy lock grants ownership only where the recorded file digests verify it, and other local files are preserved.

## 0.15.212 - 2026-12-13

- DSH (io.rabiroute.agent.dsh 0.1.35) and WorkBuddy (io.rabiroute.agent.workbuddy 0.1.26) schedule skill sync after publication. Candidate preparation and rollback before publication leave the skill directories unchanged.

- Workbench (`io.rabiroute.manager.video` 0.2.221) audio cards synthesize upstream text or segmented files locally, reuse valid clips and pass a WAV and measured segment timeline downstream. Workflow audio only loads local models and shows the bound voice. Empty text cards display their configured API, CLI or session mode.

- Agent endpoint plugins project Rabi skills into their own skill directory during startup, so installing or upgrading needs no manual sync. Codex (`io.rabiroute.agent.codex` 0.1.60), DSH (`io.rabiroute.agent.dsh` 0.1.34) and WorkBuddy (`io.rabiroute.agent.workbuddy` 0.1.25) trigger it themselves, exposed through the adapter catalog (`io.rabiroute.manager.agent-adapter-catalog` 0.1.8) as `skills.sync` and `skills.inspect`. A failed install records the error and startup continues; `RABI_AGENT_SKILLS=off` disables automatic sync.

- The submission rules fix the closing order: verify, commit this change set item by item, and only then align with the upstream. Aligning the baseline never replaces delivery; removing uncommitted local work through `reset --hard`, `restore`, `checkout -- <path>` or `clean` counts as deletion, so it happens only when the user explicitly asks to discard that work, after exporting a recoverable copy outside the repository and reporting its path. Unpushed local commits get a backup ref before any upstream alignment.

- When several Agents share one development line, handle each intersection in order: merge directly when it merges, verify the affected behavior, and keep going; when the other side has already changed the architecture and merging would only splice the old structure back in, re-implement the goal on the new architecture and leave the old implementation untouched; delete the superseded implementation only after the new one is verified working. Never revert the whole worktree.

- The WebGUI gains a shared motion foundation and UI primitives: transitions read the theme duration and easing tokens, and the system reduced-motion setting zeroes them globally; new status badge, empty state, danger zone, skeleton, data table and in-app confirmation dialog.

- Role services and Settings (io.rabiroute.manager.core 0.1.172) use the in-app confirmation dialog for deleting a Route, rotating the access key and leaving unsaved role changes; role cards gain enter, leave and reflow transitions, first load shows a skeleton, and Settings panels cross-fade.

- Log Diagnostics (io.rabiroute.manager.diagnostics 0.1.24) uses the shared skeleton and empty state for loading, no filter match and no logs.

- The plugin page uses the shared badge and empty state for status markers and empty lists; the sidebar Route selector is searchable and the role source picker gains a search box.

- Agent endpoint plugins gain a skill-distribution extension point: `skills.sync` copies Rabi skills into that endpoint's own skill directory as real files, and `skills.inspect` reports installed, missing and stale skills without writing. Codex (`io.rabiroute.agent.codex` 0.1.60), DSH (`io.rabiroute.agent.dsh` 0.1.34) and WorkBuddy (`io.rabiroute.agent.workbuddy` 0.1.25) each implement it, exposed through the adapter catalog (`io.rabiroute.manager.agent-adapter-catalog` 0.1.9); a new Agent endpoint only implements these two operations and leaves Manager and the sync script unchanged.

- Skill installation always uses real copies instead of junctions or symbolic links, and a linked target fails outright. The installer writes only catalogued skills, removes only the files its own lock file records, and preserves files added locally.

- `scripts/sync-agent-skills.mjs` no longer crashes on a lockfile from the earlier layout: the previous installer recorded the same digests under `hashes`, so it now reads both that key and `installedHashes`. An installed copy keeps syncing without deleting its lockfile by hand.

- Cross-Skill and documentation links in installed copies are rewritten to absolute source-checkout paths, and `SKILL.md` records the authoritative source; relative links inside a Skill stay unchanged.

- Skill sync preserves unmanaged files and local edits and reports conflicts. Skill inspection ignores supplementary user files, and the adapter catalog (`io.rabiroute.manager.agent-adapter-catalog` 0.1.9) returns the actual receipt.

- The Role services role list now orders every computer by the same last-activity rule (`io.rabiroute.manager.core` 0.1.173). Previously activity only applied inside each computer because cards were grouped local first and then by peer, so a role used moments ago on another computer landed at the end; the saved last conversation time now decides the order of all cards, route-only cards without a persona follow, and equal activity keeps the original device order.

## 0.15.211 - 2026-12-13

- Persona memory (io.rabiroute.manager.persona 0.1.144) cancels reads when leaving. It clears text when the role, computer, or read permission changes and retains loaded entries when returning to the same role.

- The local speech catalog (io.rabiroute.manager.core 0.1.171) merges overlapping refreshes, cancels reads when leaving the page, and keeps the latest installation result.

- The local WebGUI gives the LAN redirect check one second. The current page opens after a timeout, and late responses leave it in place.

- Model Services (io.rabiroute.manager.core 0.1.170) shows the cached remote model catalog after verifying the computer and connection, then refreshes in the background. Older nodes keep using live reads.

## Workbench 0.2.220 - 2026-12-13

- Audio cards can run as local speech steps from upstream text or segmented files. Valid clips can be reused, and downstream nodes receive a WAV and a measured timeline. Reference cards remain manual. Saving cards preserves web search content links.

## 0.15.210 - 2026-12-12

- In Persona (io.rabiroute.manager.persona 0.1.143), the Agent capabilities table scrolls while the dialog title and table header stay visible.

- Role Services has separate tabs for Roles, Chat, and Voice Assistant.

- Official QQ Bot (io.rabiroute.endpoint.qqbot 0.1.10) streams the QR code, expiry, and authorization outcome from the current sign-in session. Reconnecting restores the same session’s state.

- NapCat (io.rabiroute.endpoint.napcat 0.1.38) refreshes the visible sign-in card when its Route connection changes. After scanning on a new device, check the existing verification attempt.

- Xiaomi Home (io.rabiroute.manager.xiaomi-home 0.1.19) shows the loaded map while fetching cloud records in the background and releases the vacuum video connection when you leave the page.

- Persona shortcuts (io.rabiroute.manager.persona 0.1.142) accept run requests without the optional revision and return the original result on retries with the same execution ID.

- The redesigned website adds a hero routing graphic, an interactive compatibility map, and a setup walkthrough. Existing demo and compatibility links still work.

- Model Services (io.rabiroute.manager.core 0.1.169) shows each remote CLI catalog as soon as it arrives. Closing the dialog cancels pending reads, changes to the selected computer or account load the current list, and older computers continue to use the general catalog.

- Persona (io.rabiroute.manager.persona 0.1.141) supports a default message template for each role and updates the matching shortcut run when its state changes.

- Route saves, lifecycle changes, and readiness now update through events. The page keeps the loaded state visible, refreshes after reconnecting, and retains the compatibility query for older hosts.

## 0.15.209 - 2026-12-12

- Workbench (io.rabiroute.manager.video 0.2.219) keeps the cached empty canvas list visible during background refresh. The first read still shows a loading indicator.

- Persona 0.1.140 restores Rabi integrations in the Agent capabilities table. It shows tags declared by active plugins, with additional tags available from the same row.

- The Weixin connector (io.rabiroute.endpoint.weixin 0.1.11) streams QR, verification, authorization and sign-out changes for the current Route. Closing the card stops the subscription, and reopening reads the current state.

- Model Services (io.rabiroute.manager.core 0.1.168) caches speech events and Antigravity CLI models, keeping content visible during temporary refresh failures. io.rabiroute.manager.speech 0.1.21 includes the speech event cache sources and documentation. io.rabiroute.manager.performance 0.1.12 cancels hidden reads and resumes without losing unsaved settings.

- Agent Usage Statistics (io.rabiroute.manager.agent-usage 0.1.7) shows cached totals on entry and updates each computer as collection completes. Revoked access clears the affected preview. Older computers retain their existing query path.

- Log Diagnostics 0.1.23 immediately displays the last first page of delivery records for the selected computer and status, then refreshes it in the background. Reconnecting preserves expanded history, and details and action receipts are still read live.

- Message Services lists local endpoints independently of the selected role. Link existing endpoints in role settings and browse history by QQ account. History reads request a refresh if an endpoint is removed or its storage ownership changes. Existing endpoint configurations are preserved. Updates Persona to 0.1.139, Message Connectors to 0.1.43, and NapCat to 0.1.37.

- Workbench 0.2.218 shows cached Agent conversations immediately and reads new replies when the original run emits an update. Access changes clear the session cache, while temporary read failures preserve visible history.

- The version log moves backlogged released entries into 0.15.203–0.15.206, and the public host contract export list is synchronized so a build no longer leaves unrelated file differences.

## 0.15.208 - 2026-12-12

- Workbench (`io.rabiroute.manager.video` 0.2.217) and Model Services (`io.rabiroute.manager.core` 0.1.167) show the cached local CLI catalog while refreshing in the background. Access denial clears the relevant preview and preserves the saved Workbench selection.

- Role chat supports text and file attachments, with earlier messages available on the same page. Role cards show the latest earlier message while the new conversation is empty.

- Collaboration rule: delivery counts only when the running release, the pushed commit, and the remote head agree; align the remote before building, and keep deploying when the running release lags instead of reporting the gap as delivery context.

- The global and project entries require a pre-delivery self-check that rereads artifacts, effective versions, remaining gaps, and cleanup items; the execution skill states four closing checks.

## 0.15.207 - 2026-12-12

- Data upgrades now inspect only the plugins this installation actually ships. Optional components omitted by the installer are no longer reported as failed plugin-storage upgrade checks, so the upgrade entrance no longer fails as a whole because of uninstalled Agent adapters.

- When nothing needs upgrading, the data-upgrade entrance reports that no data requires an upgrade instead of replaying the previous operation's failed progress.

## 0.15.206 - 2026-12-12

- The originating Manager queues new cross-host Agent deliveries durably and follows the original receipt through restart. Agent Thread Control 0.1.18 reports queued, received, and failed deliveries.

- Workbench (`io.rabiroute.manager.video` 0.2.216) can preview text from the original run when the archive is missing and the original bytes can still be verified. Previewing leaves the current text and downstream nodes unchanged.

- Workbench (`io.rabiroute.manager.video` 0.2.215) shows cached project folders while refreshing in the background. When access is revoked, it clears the cached listings and selections for the affected folder and its descendants.

## 0.15.205 - 2026-12-12

- The node directory validates release selections per device. A malformed selection leaves healthy devices and their release digests visible and reports the reason for the affected device.

- Workbench (io.rabiroute.manager.video 0.2.214) exposes the single-node and multi-node independent-reviewer settings, shows only the selected mutually exclusive field, synchronizes the node definition with the fallback field table, and adds a drift test so configuration does not silently disappear from the editor.

- Workbench (`io.rabiroute.manager.video` 0.2.213) shows cached thumbnails when the canvas list reopens and refreshes visible thumbnails in the background.

- Message Connectors `io.rabiroute.manager.message-adapter-control` 0.1.42 opens with cached remote primary Agent names and refreshes the visible view when the device directory changes. Permission loss clears the affected names, and temporary connection failures keep the last names.

- Core 0.1.165 synchronizes the verified role-card latest-message previews and timestamps, the role chat entry, and the remote-control page sources. Persona 0.1.137 supports configurable list, search, and count labels while retaining the details visibility event.

## 0.15.204 - 2026-12-12

- Voice Assistant (`io.rabiroute.manager.voice-assistant` 1.1.93) shows background transcripts in chronological order with time markers across dates and longer gaps. The list follows new entries at the bottom and preserves your position while you read earlier entries.

- Workbench (`io.rabiroute.manager.video` 0.2.212) waits for Play before requesting audio. It uses native playback controls, generates waveforms for short audio on demand, and reuses them when previews reopen.

- Workbench (`io.rabiroute.manager.video` 0.2.211) precomputes the running-node wave paths when the viewport changes size, reducing per-frame rendering work.

- Codex (`io.rabiroute.agent.codex` 0.1.59) loads the original task in Desktop before direct delivery and checks configured session recovery against the native owner. Its connection card lists Hook and MCP Apps.

- DSH (`io.rabiroute.agent.dsh` 0.1.33) checks configured session recovery against the original owner and follows the same reserved ID while replacement creation is pending. Its connection card lists DS Bot, Hook, and Agent mode.

- Workbench (`io.rabiroute.manager.video` 0.2.210) remembers the canvas view position and zoom: leaving the canvas, switching canvases, or refreshing the page returns to where the user left off. The archive is written when the canvas opens and when zooming or dragging ends, so the same world point stays at the viewport centre after a window size change.

- Collaborative saves treat the canvas view as an ordinary canvas edit: a commit that only renames the canvas does not overwrite the archived view, two different views still raise the existing field-level conflict, and a legacy canvas without a view accepts its first archive.

- Fix the Windows package build and type checks: restore the Agent adapter contract clauses required by the build check, correct the Doubao CLI card, workbench run-variable and attachment-reference typing, move the core and workbench package migration targets to the versions shipped in the current release, and update the Agent adapter contract check for the rescan that runs after gateway or capability changes.

## 0.15.203 - 2026-12-12

- AstrBot migrates existing 0.1.9 and 0.1.10 installations to 0.1.11.

- Agent Sessions now lists native sessions and reads history for 24 providers. Twenty-one providers can send into the original session. Crush, Qoder, Warp, and Zed expose native read-only subagents. Session read errors are shown by provider, and delivery retains the native receipt identifier when available. Updated `io.rabiroute.manager.persona 0.1.136` and `io.rabiroute.manager.agent-thread-control 0.1.17`.

- Selecting an Agent in a role's Message Connectors adds it immediately. Only an attempted switch to a primary Agent with missing required settings opens configuration. MiniMax Code's session and working directory are set there. Updated `io.rabiroute.manager.message-adapter-control 0.1.41` and `io.rabiroute.agent.minimax-code 0.1.8`.
- The message grouping queue and board preserve partially accepted and unconfirmed deliveries. The queue keeps the original group and error while its receipt is checked. Explicit failures remain retryable. Updated `io.rabiroute.manager.message-processing-control 0.1.7`.
- The Codex Desktop integration guide now matches Route saving behavior. Ordinary saves persist the binding fields. Explicit initialization and real delivery resolve or create the task.
- Agent delivery resumes by native session ID and distinguishes host acceptance, unconfirmed receipts, explicit failures, and manual handoffs. A missing configured target preserves the original target and failure stage for diagnosis.
- Qwen Code uses its native approval defaults. GitHub Copilot CLI saves the native session ID and supports exact matches for existing name bindings. OpenHands traces conversation creation by delivery ID, and OpenClaw resolves and sends to the original session through the configured Gateway.
- Updated Agent plugins `io.rabiroute.agent.amp 0.1.2`, `io.rabiroute.agent.antigravity 0.1.15`, `io.rabiroute.agent.antigravity-cli 0.1.10`, `io.rabiroute.agent.astrbot 0.1.11`, `io.rabiroute.agent.cline 0.1.2`, `io.rabiroute.agent.copilot-cli 0.1.8`, `io.rabiroute.agent.crush 0.1.1`, `io.rabiroute.agent.cursor-cli 0.1.3`, `io.rabiroute.agent.doubao-cli 0.1.5`, `io.rabiroute.agent.gemini-cli 0.1.2`, `io.rabiroute.agent.goose 0.1.2`, `io.rabiroute.agent.iflow 0.1.2`, `io.rabiroute.agent.kilo-code 0.1.2`, `io.rabiroute.agent.kimi-cli 0.1.2`, `io.rabiroute.agent.kiro 0.1.2`, `io.rabiroute.agent.marvis 0.1.6`, `io.rabiroute.agent.minimax-code 0.1.8`, `io.rabiroute.agent.openclaw 0.1.2`, `io.rabiroute.agent.opencode 0.1.4`, `io.rabiroute.agent.openhands 0.1.2`, `io.rabiroute.agent.qoder 0.1.2`, `io.rabiroute.agent.qwen-code 0.1.2`, `io.rabiroute.agent.roo-code 0.1.2`, `io.rabiroute.agent.trae 0.1.3`, `io.rabiroute.agent.warp 0.1.1`, `io.rabiroute.agent.windsurf 0.1.2`, `io.rabiroute.agent.zed 0.1.1`.
- Rabi Agent Node 0.4.44 loads the requested native adapter and its dependencies for the first targeted operation. The full discovery path remains available.
- Selecting a session loads native subagents when the details pane is visible. Narrow layouts load them when the pane opens.

- Returning from a child Agent to its original session keeps the history request active.

- RabiLink Relay management (`io.rabiroute.manager.rabilink-relay` 0.1.15) drains accepted operations before closing the old Peer connections and proxy streams together during replacement. Existing selections migrate to the bundled version.

## 0.15.202 - 2026-12-12

- Added 15 third-party message endpoints: Telegram, Discord, Slack, DingTalk, Microsoft Teams, Google Chat, Matrix, Mattermost, Zulip, WhatsApp, LINE, Signal, IRC, Email, and SMS. The host gained one generic route kind, `endpoint_message`, which carries the platform identity in the message record's `adapterType`, so a new endpoint no longer extends the host route enumeration; inbound traffic uses the shared record, context and identity lookup, and proactive sending is declared per endpoint through `sendVariants`. All plugins start at `0.1.1`: `io.rabiroute.endpoint.telegram`, `io.rabiroute.endpoint.discord`, `io.rabiroute.endpoint.slack`, `io.rabiroute.endpoint.dingtalk`, `io.rabiroute.endpoint.teams`, `io.rabiroute.endpoint.googlechat`, `io.rabiroute.endpoint.matrix`, `io.rabiroute.endpoint.mattermost`, `io.rabiroute.endpoint.zulip`, `io.rabiroute.endpoint.whatsapp`, `io.rabiroute.endpoint.line`, `io.rabiroute.endpoint.signal`, `io.rabiroute.endpoint.irc`, `io.rabiroute.endpoint.email`, and `io.rabiroute.endpoint.sms`.

## 0.15.198 - 2026-12-11

- Voice Assistant on PC (`io.rabiroute.manager.voice-assistant` 1.1.92 and `io.rabiroute.manager.speech` 0.1.20) and Android 0.3.112-dev adds a compact background transcription control with a writing animation and recent completed transcripts. Common actions use icons, and Android model and transcription options sit under Settings. The start screen offers persona selection, and the text composer appears in the chat.

- The WebGUI browser tab now shows “Rabi连接我们的一切！” (“Rabi connects everything we use!”).

- WebGUI buttons and tabs preserve label capitalization, including the primary Agent configuration button.

- Role services now appears directly above Message services in the WebGUI sidebar.

- RabiLink Mobile (Android 0.3.111-dev and iOS 0.1.2 build 11) opens the chat toolbox with a 20-pixel paperclip icon.

- The Agent sessions tab and Agent capabilities button preserve their original capitalization in WebGUI.

- RabiLink Mobile (Android 0.3.110-dev and iOS 0.1.2 build 10) adds a chat text size slider with a live preview and a device-local preference. Long bubbles wrap at the opposite bubble edge.

- RabiLink Mobile (Android 0.3.108-dev and iOS 0.1.2 build 8) shows icons for pictures, files, and recordings in the chat toolbox.

- Agent Capabilities shows session history and the Rabi Hook integration for Google Antigravity. (`io.rabiroute.agent.antigravity` 0.1.14)

- RabiLink Mobile (Android 0.3.107-dev) gives conversation bubbles more room and uses 17px message text. Bottom navigation uses a sliding rounded highlight and press feedback.

- The website compatibility section now lists chat, voice, device and automation inputs. The compatibility data and download links use the latest stable release.

- Agent Capabilities shows the existing Rabi Hook integration for WorkBuddy. (`io.rabiroute.agent.workbuddy` 0.1.24)

- RabiLink Mobile (Android 0.3.106-dev and iOS 0.1.2) has a slightly smaller Send button and a plus button to the left of the text field for pictures, files, and other available chat tools.

- RabiLink Mobile (Android 0.3.105-dev) orders conversations by the latest message and keeps pinned conversations at the top with a subtle background tint.

- RabiLink Mobile (Android 0.3.104-dev) uses the same timestamp format in the conversation list and inside chats. Touch and hold a conversation to access the actions previously shown under the three-dot button.

- Persona (`io.rabiroute.manager.persona` 0.1.132) shows each adapter's icon and compares support for browsing sessions, reading message history, sending messages, viewing subagents, and reporting usage. The Agent adapters publish their declarations in the active plugin catalog (`io.rabiroute.agent.antigravity` 0.1.13, `io.rabiroute.agent.claude-code` 0.1.2, `io.rabiroute.agent.codebuddy` 0.1.2, `io.rabiroute.agent.codex` 0.1.54, `io.rabiroute.agent.device-agent` 0.1.10, `io.rabiroute.agent.dsh` 0.1.29, `io.rabiroute.agent.grok-bot` 0.1.8, `io.rabiroute.agent.opencode` 0.1.3, `io.rabiroute.agent.workbuddy` 0.1.23, `io.rabiroute.manager.voice-assistant` 1.1.91).

- Adds the Doubao CLI Agent (`io.rabiroute.agent.doubao-cli` 0.1.2). After signing in, select a Doubao work task and a local working directory under Add Agent to send text to the existing session.

- Core Management (`io.rabiroute.manager.core` 0.1.161) brings device controls and connectivity settings together under **Device Connectivity**. It opens the device list by default, and existing links still open the relevant tab.

- Persona (`io.rabiroute.manager.persona` 0.1.129) adds an Agent Capabilities button to the top right of Agent Sessions. Its dialog compares the declared capabilities of adapters enabled on the current service.

- Workbench (`io.rabiroute.manager.video` 0.2.209) shows the text, number, toggle, or calendar icon before the selected canvas parameter type, matching the dropdown.

- Core management (`io.rabiroute.manager.core` 0.1.159) standardizes Agent terminology in the Chinese, English, and Japanese WebGUI and user guides. Node management and upload settings use consistent labels, and setup instructions match the current Message connectors and Add Agent controls.

- Message Connectors (`io.rabiroute.manager.message-adapter-control` 0.1.38 and `io.rabiroute.manager.persona` 0.1.127) opens centered dialogs to add Agents and message endpoints. Both support search, with Agents organized by device and message endpoints grouped by purpose.

- Workbench (`io.rabiroute.manager.video` 0.2.208) uses a 54-pixel canvas dot grid with softer dots.

- Workbench (`io.rabiroute.manager.video` 0.2.206) accepts per-run parameters in the Run dialog. Direct runs queue on the current canvas and display progress there. Independent runs create dated private copies that can execute in parallel. Agents use the same entry point, and sub-canvas nodes run independently by default.

- The website adds a community section with the existing QQ group QR code and a searchable group ID. All three READMEs now link directly to the official homepage.

- Workbench (`io.rabiroute.manager.video` 0.2.205) restores the attachment thumbnail layout in text nodes and uses a 46-pixel square add button. The `@` hint appears in the prompt placeholder, and inline references remain clickable.

- Workbench (`io.rabiroute.manager.video` 0.2.203) opens resource and CLI previews on double-click. Filename tabs switch between text, image, video, and audio outputs. The history pane includes archived text, and read-only versions open directly in the preview.

- Workbench (`io.rabiroute.manager.video` 0.2.202) adds `@` suggestions for canvas parameters and attachments in text nodes. Selecting a parameter attaches it and uses its value for the current run. Resolved mentions are colored inline, media mentions show a type icon, and clicking a mention opens its preview. Use **+ Attachment** below the prompt to pick project files or attach multiple parameters.

- Workbench (`io.rabiroute.manager.video` 0.2.201) and Voice Assistant (`io.rabiroute.manager.voice-assistant` 1.1.90) list each Codex model as one web search service. When an account hits a rate or quota limit or needs to sign in again, the request tries another authorized account for the same model.

- MiniMax Code (`io.rabiroute.agent.minimax-code` 0.1.6) shows workspace, session selection, sign-in status, and discovery errors in the role’s Message Connectors, and fixes slow CLI startup during Windows background discovery.

- Android 0.3.102-dev uses the current sign-in to access conversations, Agent status and persona settings on the original PC through the Relay when the legacy handshake is rejected, preserving runtime checks and operation IDs for writes.

- The first website chat demo loops while visible and holds the complete replies before the next round.

- The message endpoint development guide now covers plugin registration, account authorization, inbound source identity, send receipts, and acceptance checks. Repository guidance and the function map link to the updated guide.

- The Agent adapter requirements now match plugin registration, native session binding, and delivery receipts. Acceptance follows each adapter's declared capabilities, and the binding test covers every Agent in the current catalog.

- Persona 0.1.126 extends adjacent message grouping to task history, QQ, other message channels, and Agent sessions. Consecutive messages share a sender header and remain individually viewable.

- Message Adapter Discovery (`io.rabiroute.manager.message-adapter-control` 0.1.37) ranks Add Agent options by public adoption signals. Widely used Agents appear first for each device and in filtered results.

- Workbench `io.rabiroute.manager.video` 0.2.199 moves loading and error notices from below the canvas toolbar to the bottom-right corner, with their existing retry, dismiss, and recovery actions.

- Workbench `io.rabiroute.manager.video` 0.2.197 restores the full-viewport canvas. Opening a canvas hides the Workbench page header so the editor and its controls fill the viewport. Exiting returns to the project's canvas list.

- The first-install prompt explains message connectors, Agents, sessions, Routes and RabiLink. After checking prerequisites, the Agent guides and verifies local sessions, chat platforms, phone messaging, schedules, cross-computer sessions or computer control.

- Clarified Agent connector setup and primary session binding requirements and acceptance checks.

- Selecting an Agent in Message Connectors adds it immediately. Primary configuration opens when required binding settings are missing. Set the MiniMax Code session and working directory there. Updates `io.rabiroute.manager.message-adapter-control 0.1.39` and `io.rabiroute.agent.minimax-code 0.1.7`.

- Selecting Doubao CLI as the primary Agent opens configuration when its work task or working directory is missing. Message Connectors updates to `io.rabiroute.manager.message-adapter-control 0.1.40`, and the bilingual setup guide ships with `io.rabiroute.agent.doubao-cli 0.1.3`.

## 0.15.197 - 2026-12-11

- RabiLink Android `0.3.103-dev` reads Agent activity once when entering a chat, resuming, or reconnecting, then updates from Relay events.
- DSH Agent plugin `0.1.30` uses the native session stream for turn activity. A completed turn attributed to one phone input returns its final text to that phone with a stable receipt. Cancellation and errors clear activity. Mixed-input turns retain explicit sending.

## 0.15.195 - 2026-12-11

- Workbench 0.2.200 reconciles interrupted executions at startup and before a new submission. When Windows confirms the original Host job is gone, Workbench can release resources held by local commands and CLI runs even if the process lease never made it to disk. Startup clears incomplete lock writes, and external execution still uses its original receipt.

## 0.15.194 - 2026-12-11

- Added the MiniMax Code adapter (`io.rabiroute.agent.minimax-code` 0.1.1). Discover and bind an existing official `mcode` session in Message Connectors, then deliver into its full session ID.

## 0.15.193 - 2026-12-11

- Add Agent in Message Connectors uses a searchable two-level picker. Choose a device on the left and an Agent on the right (`io.rabiroute.manager.message-adapter-control` 0.1.36).

- Agent labels use the official product names. OpenCode (`io.rabiroute.agent.opencode` 0.1.1), GitHub Copilot CLI (`io.rabiroute.agent.copilot-cli` 0.1.6), Cursor Agent CLI (`io.rabiroute.agent.cursor-cli` 0.1.1), CodeBuddy Code (`io.rabiroute.agent.codebuddy` 0.1.1), Claude Code (`io.rabiroute.agent.claude-code` 0.1.1), TRAE (`io.rabiroute.agent.trae` 0.1.1), and Windsurf (`io.rabiroute.agent.windsurf` 0.1.1).

- Persona (`io.rabiroute.manager.persona` 0.1.125) updates the shared two-level Agent picker and groups consecutive Agent-to-Agent messages sent by the same task less than five minutes apart. The first message shows the avatar and task name, and each message keeps its own details.

## 0.15.192 - 2026-12-10

- Log Diagnostics 0.1.22 moves Message history to its own tab under Log Diagnostics. Existing message history links still work.

- The website now shows messages reaching agents on multiple computers, continuing an existing session from another computer, and agents handing work to each other.

- The website maintenance guide now covers the current demos, compatibility-data generation, and the download and deployment workflow.

- Repository tests now exercise the unified Android project for SDK connectivity and wearable lifecycle, and run the shared mobile timeline, composer, and delivery checks.

- Workbench 0.2.196 records dispatch before starting a local tool. After a restart on the same machine, cancelled runs that provably never started release their resources. Runs with unconfirmed dispatch retain their original execution records and resource locks.

- The website demos now show three complete examples with concrete actions and results. Visitors choose when to switch or play a demo, and all steps remain visible on phones.

- The website builds its hero and share images from the same artwork and preserves the compatibility list button state when switching languages.

- The website deploys in a separate job after the build finishes uploading its Pages artifact.

- The website Agent compatibility generator retains the previously generated release tag when GitHub is unreachable. The existing data stays in place if the required tag or profile is unavailable.

- The website uses an animated WebP made from the H3 clip and honors reduced-motion preferences.

- RabiLink Android 0.3.99-dev keeps the loaded conversations and restores the scroll position when returning to Messages. Background sync updates the conversations that changed.

- The website selects the browser language automatically and bundles the translations with its main script.

- The website now plays a short H3 animation over the original hero artwork, with a static fallback. The agent session demo walks through four message steps, and the download section includes the Android APK.

- Plugin selection and rollback reuse the verified installed version when the bundle carries a copy with the same version. Package imports still reject replacing a version with different bytes.

- Voice Assistant (`io.rabiroute.manager.voice-assistant`) 1.1.89 records the input, output, and cached usage that subscription models report, including Codex web search. Failed calls retain their original errors.

## 0.15.191 - 2026-12-10

- Core Manager (`io.rabiroute.manager.core`) 0.1.156 formats queued, running, and completed model calls consistently with hours, minutes, and seconds, retaining seconds for long calls.

- Windows Setup recognizes a Host started with `--command activate` and shuts down the matching generation before upgrading.

- Message Connectors (`io.rabiroute.manager.message-adapter-control`) 0.1.35 reads the last observed card statuses from disk and updates each card as background checks finish. On a first visit without cached data, Agent cards show “No status yet”.

- The English, Simplified Chinese and Japanese READMEs now put Windows downloads, first delivery and common use cases up front, with screenshots in an expandable WebGUI tour.

- Persona 0.1.124 remembers the last selected Agent session for each role and expands its computer and project when you return. The page heading is Agent sessions. Expanded nodes show whether no sessions are available, no Agent can be read, or loading was incomplete.

- The website now animates light along the hero illustration and shows messages traveling in the interactive demo. Motion pauses outside the viewport and honors reduced-motion preferences.

- Persona (`io.rabiroute.manager.persona`) 0.1.123 and Usage Statistics (`io.rabiroute.manager.agent-usage`) 0.1.6 place Agent sessions and usage statistics in two tabs under Agent services. Existing usage links still open.

- The website restores the original RabiRoute slogan with new Rabi artwork. The Agent compatibility list shows product marks and release filters, and three interactive demos can be switched, paused or replayed.

- The Workbench canvas guide explains how to check the running plugin version in Plugins or through the Manager API. It lists the first versions with resource nodes, command artifact collection and per-node search selection.

- Core Manager (`io.rabiroute.manager.core`) 0.1.155 adds a shared footer to role cards for message flows, disabled routes, unconfigured routes and unavailable remote route status.

- Workbench (`io.rabiroute.manager.video`) 0.2.195 adds a searchable list of authorized services to web search nodes. Each node can save its own service or use automatic selection.

- WebGUI, Persona 0.1.122, Codex 0.1.53, DeepSeek Harness 0.1.27, WorkBuddy 0.1.22, and Google Antigravity 0.1.11 use consistent Agent display names. Message Connectors, Quick Setup, and automation pickers use the product names.

## 0.15.190 - 2026-12-10

- Core Manager (`io.rabiroute.manager.core`) 0.1.154 aligns the heights and headings of role cards across enabled, disabled and unconfigured routes.

- Voice Assistant 1.1.88 handles temporary Speech service unavailability during plugin switches so the Manager remains running. Workbench can still read the authorized web search service catalog.

- Core Manager (`io.rabiroute.manager.core`) 0.1.153 makes the route summary on role cards more compact and moves the disabled status beside the role name. Hover to see full Agent names and automation rules.

- Core Manager (`io.rabiroute.manager.core`) 0.1.152 replaces the connection line for disabled routes with a Route disabled status.

- Codex 0.1.52 restores the Web assets that display the Codex logo in Agent-to-agent delivery history. Persona 0.1.121 shows brand logos for recorded Agent providers and uses a generic icon for explicitly unknown sources.

- Core Manager (`io.rabiroute.manager.core`) 0.1.151 shows remote message inputs and automation that delivers to the primary Agent on role cards. Hover to see rule names. The Manager keeps a local file cache of remote route summaries and refreshes it in the background.

- The RabiRoute website follows the browser's language preferences for Simplified Chinese, English, and Japanese and offers Windows downloads. The site provides project information and downloads. PC Web has refreshed sign-in and registration screens.

- Usage Statistics (`io.rabiroute.manager.agent-usage`) 0.1.5 reuses the historical index after restarts, caches Model Services usage by computer and day, and checks recent activity and newly discovered sources in the background.
- Usage Statistics (`io.rabiroute.manager.agent-usage`) 0.1.4 includes Model Services tokens, deduplicates calls by their IDs, and shows missing usage and cache measurements.

- Usage Statistics (`io.rabiroute.manager.agent-usage`) 0.1.3 adds a sidebar page with daily line charts, collection coverage, and CSV export. Filter locally recorded token and request counts by computer, agent, model, and date.

- Core Manager (`io.rabiroute.manager.core`) 0.1.148 shows automation rules that deliver to the primary Agent as an input on role cards. The input icon is dimmed when all matching rules for the route are paused.

- Core Manager (`io.rabiroute.manager.core`) 0.1.150 gives Model services top-level tabs icons and a dedicated Settings tab. Codex accounts and Add model now appear to the right of the model categories.

- WebGUI combines Roles and Voice assistant as tabs under Role services. Role services and Workbench move to Connected services, and existing page links still work.

- Persona 0.1.120 adds Agent services under Connected services for direct access to Agent sessions. Message history now opens on the Agent-to-agent delivery tab.

- Workbench 0.2.193 gives command nodes Auto, Custom only, and Automatic and custom artifact collection. Auto uses custom checks when configured and collects files added or modified by a successful run otherwise. Combined mode deduplicates files. Existing nodes default to Custom only.

- Workbench 0.2.192 uses outline and filled icons to distinguish empty folders from folders with resources. Uploading into an empty folder updates its icon and reveals the expansion arrow.

- Workbench 0.2.191 marks folders without visible resources in the project tree. Empty folders accept dropped files, and the label updates after upload.

- Workbench 0.2.190 moves Project resources to the upper-right corner of the canvas. Canvas parameters stays in the upper-left corner.

- Workbench 0.2.189 uses a single-column file tree for the project resources panel and the attachment picker. Expand folders in place, select multiple file rows, and drop files into the list or onto a specific folder.

- Workbench 0.2.188 adds the Project resources panel and Resource nodes that reference multiple project-relative paths. Text nodes pick attachments from the project. The panel and picker support click-to-upload and dropping files into the list or onto a folder. Canvas parameters retains a horizontal header when collapsed. Command, CLI, and Agent session nodes default to the current project directory and respect explicitly configured working directories.

- Workbench 0.2.187 reuses verified upstream artifacts when running a single node and automatically runs prerequisites with missing artifacts. Clearing prerequisite run state reruns all prerequisites on the next run. Downstream nodes can read the archived successful version after a failed upstream run overwrites the working file. Node cards show the actual failure reason.

- RabiSpeech (`rabi-speech`) 0.1.10 fixes the Windows launcher self-check when building from clean source. The check uses the bundled sample configuration, supports builds before runtime dependencies are installed, and validates dependency directories explicitly supplied by installers.

- Apply joint Android and iOS version checks to the unified mobile shared resource directory. Other code in the shared directory keeps its existing ownership checks.

- Add the unified RabiLink mobile source candidate. Android 0.3.97-dev shares the conversation, chat, and Agent question pages, including verified retries of the original answer. iOS uses the same pages, with recording and attachments awaiting device acceptance.

- RabiLink Android 0.3.98-dev restores the compact message layout with an account and status header, icon shortcuts, and a source computer badge next to each conversation name. The message list, last open chat, and their scroll positions stay available when switching screens while updates run in the background. The shared layout is included in the iOS 0.1.1 source.

- rabi-dsh-context 0.1.7 fills in the model and working directory for native events from the same turn, while preserving values provided by the event.

- rabi-dsh-context 0.1.8 fixes a service lookup that could stop a Bot’s first turn. The Hook retains the model for that turn and uses the session directory when the working-directory service is unavailable.

- Workbench 0.2.186 shows linked artifact filenames and previews in the attachments area. Run preparation stays outside receipt creation, so other submissions can proceed and a preparation timeout gives a clear error.

- Document recovery after failed plugin activation or retirement timeouts, including checks of the running instance, service routes, and loaded resources.

- Update the model call history, video API, and Workbench guides with caller attribution, cross-computer caching, queue progress, canvas links, and original-run receipt lookup.

- Rabi Agent 0.4.43 retries Windows remote desktop encoders that fail before the first frame, offers JPEG previews on request, and refreshes the original region when input refers to a stale frame. Queued uploads recheck authorization, terminal input acknowledges a sequence after writing, and deliveries resume in order per target.

- Unified search includes enabled semantic knowledge results and preserves exact matches. Codex sessions can discover cross-computer Agent queries at startup.

## 0.15.189 - 2026-12-10

- Document the cross-computer Agent directory and optional semantic search, and cover model selection, Workbench draft recovery, and mobile voice attachment retries.

- The plugin package watcher reads file metadata in bounded parallel batches to scan large stores faster while retaining per-path diagnostics.

## 0.15.188 - 2026-12-10

- RabiLink Relay plugin io.rabiroute.manager.rabilink-relay 0.1.13 stages AutoDL model inputs. Model input links expire after 24 hours, and ordinary device attachments use their existing authorization.
- Workbench io.rabiroute.manager.video 0.2.185 and Voice Assistant io.rabiroute.manager.voice-assistant 1.1.86 share a searchable model picker with cached service grouping. The Voice Assistant source includes the media quota module already used by the installed package.
- The installed Rabi search skill documents the thread tools and explains how to check coverage across computers.
- Voice Assistant io.rabiroute.manager.voice-assistant 1.1.85 supports AutoDL ComfyUI and Volcengine quota previews, reads quota for linked Codex subscriptions, and resolves configured search providers for Workbench.
- Rabi MCP rabi-knowledge-mcp 0.2.8 adds read-only thread listing and exact thread details. Each call uses one Manager request and retains the original source and thread identity.
- Optional Semantic Knowledge Search `io.rabiroute.manager.semantic-knowledge` 0.1.1 adds local Embedding retrieval for recent and consolidated persona memories. Unified search keeps returning its text results when the configured model or index is unavailable.
- Agent Communication 0.1.16 reads up to 32 original send receipts in one call and retains each lookup status.
- Agent Thread Control 0.1.16 provides a cross-computer session directory and activity coverage. History reads retain the exact source and session identity and stop when connection authority expires.
- Workbench 0.2.184 records caller IP from the signed Relay hop. Relayed calls with unavailable source metadata leave the field unset, and lists continue to omit IP addresses.

## 0.15.187 - 2026-12-10

- Workbench 0.2.182 brings the tested canvas execution and queue, Agent conversations, cached file previews, model selection, and API text output to the main source tree. The upgrade uses existing Workbench installations and run records.
- Shared AutoDL input validation accepts uploaded asset references and supported PNG images. Direct provider submissions retain the existing URL validation contract.

## 0.15.186 - 2026-12-10

- Delivery recovery checks stored state and receipts for each original attempt. Batch recovery preserves the original session, order, and individual results. Delivered and unconfirmed attempts are not sent again.
- Mobile replies use the source device recorded on the original message and retain the existing route authorization.

## 0.15.185 - 2026-12-10

- Added 23 Agent-side adapters: Claude Code, OpenClaw, Qoder, opencode, CodeBuddy, Cursor CLI, Gemini CLI, Trae, Aider, OpenHands, Cline, Qwen Code, iFlow CLI, Windsurf, Kimi CLI, Goose, Crush, Amp, Roo Code, Kilo Code, Kiro, Zed and Warp. Each is a self-contained plugin package with install and login probing, project and session scanning, a Route configuration card, real message delivery and failure diagnosis, and each is registered in the Windows release component list. opencode completed the full scan -> save binding -> two messages in one session -> read the result -> provoke a failure and verify the diagnosis, so it is marked verified; the others are explicitly experimental because this machine lacks their CLI, has an expired login, has no official platform build, or is waiting for device pairing approval. Windsurf, Warp and Zed were verified against their full official documentation to have no programmable delivery surface (Windsurf has no agent CLI, Warp's CLI is an interactive TUI and its `warp://` links do not execute prompts, and Zed is an ACP client that only dials out), so they are marked as manual handoff instead of pretending to inject. Roo Code and Kilo Code belong to the Cline family but have different contracts: Roo Code publishes CLI assets only for macOS and Linux, and Kilo Code's headless mode auto-rejects permission prompts by default.
- Shared layers gained the Agent scan and configuration types: `GatewayDefinition` gained the Route fields for all 23 adapters, `GatewayDefinitionLike` gained each adapter's session identity fields, and scan results gained executable paths, state directories, distribution variants and path-trust flags.
- Fixed unbounded directory reading in the shared scan helper: when a state root's parent holds more than 200 sibling directories it is no longer treated as a project container, so a system temp directory cannot expand into tens of thousands of candidates (one scan on a machine with 150,000 entries went from 47 seconds to 1 millisecond).
- Raised the Web patch traversal ceiling from 8192 to 32768 so the new adapters' Web assets cannot overflow packaging; the real payload stays far below it, so the guard against an accidental sweep is preserved.


## Unreleased

- Workbench 0.2.183 records the network peer address for direct model API calls. Relayed calls remain without a caller IP when the external source has not been verified.

- Core Manager (`io.rabiroute.manager.core`) 0.1.147 refreshes call history on job events and checks progress only while jobs are active. Quota and run clocks update locally.

- Core Manager (`io.rabiroute.manager.core`) 0.1.146 shows model calls across all computers by default, displays cached records and media previews first, and refreshes elapsed time, queue status, and reported steps independently. The model library shows ComfyUI and AutoDL workflows and quota reset times. Pending generation notices appear in generation service settings.

- Persona 0.1.118 reads local session catalogs directly when opening Message History, using the native Codex and DSH endpoints. Previously read sessions stay visible during background refresh.

- Persona 0.1.116 restores the saved computer directory and local session list when reopening Agent Sessions, then updates activity in the background. Codex adapter 0.1.51 reads the newest page directly from the native transcript and provides a cursor for older messages.

- Core 0.1.135 visualizes remaining quota and reset times within the existing model library row heights and abbreviates subscription account names.

- Persona Manager 0.1.115 labels automatic device preview refreshes in the device control history. WebGUI requests without a recorded source device show their web origin and device attribution status.

- Core Manager 0.1.133 adds separate service and provider switches to the API key dialog. Pausing a branch preserves its model selections. The service row’s bulk buttons change model selections, and saving includes only active permissions.

- Core Manager 0.1.132 organizes API key permissions in a vertical collapsible tree. Enable or disable all models from each service row, or expand it to adjust provider and individual model switches. Search expands matching branches.

- Core Manager 0.1.131 groups API key permissions into service tabs. Allow all available models, choose specific models, or disable a service. Search across services and use collapsible provider groups to switch models on or off in bulk or individually.

- Workbench 0.2.161 serves model call details and an optional storage limit for API images and videos, with indefinite media retention by default.

- Workbench 0.2.159 uses the model host's invocation metadata and video workflow definitions to list supported models, including newly registered providers and workflows.

- Voice Assistant 1.1.83 shares the subscription catalog cache on the model host across the model library, Workbench, and remote APIs. The host restores the catalog from disk after restart and coalesces concurrent refreshes in the background. OpenCode connection and Codex account changes invalidate the applicable catalog entries.

- Desktop Assistant 0.2.8 supplies an internal credential revision so the model catalog cache detects API key changes.

- Workbench 0.2.158 removes selected canvas nodes immediately and saves deletions in order in the background. Node deletion remains available during a media draft conflict. A failed deletion restores the affected nodes and prompts you to retry.

- Core 0.1.130 and Voice Assistant 1.1.82 show usernames next to Codex API quotas and add an account manager. Add accounts signed in through DSH on the model computer. Confirming removal updates the model catalog and quota.

- Core 0.1.129 redesigns model call filters, usage and media previews, and aligns success and failure colors across both history pages. Persona source 0.1.114 includes the device history component that Core bundles into the live Device Control page.

- Voice Assistant 1.1.81 records the key name, provider, and model connection for external model calls.

- Core Manager 0.1.127 keeps the Local option available when the remote model host directory is unavailable. The dropdown reports the remote directory issue.

- Voice Assistant 1.1.80 reports invocation methods in both local and shared model catalogs and includes the input definition for video workflows.

- Workbench 0.2.157 restores project, canvas, and default model previews when reopened and refreshes them in the background. Model lists are scoped by computer and type, and refresh preserves saved defaults.

- Voice Assistant 1.1.79 stores the last quota by subscription account or API connection and exposes a read-only preview. Temporary lookup failures preserve the applicable snapshot. Changes to the account or key require a read for the current configuration.

- Core Manager 0.1.124 and Voice Assistant 1.1.78 show remaining OpenCode Go, WorkBuddy, Codex, and Grok quota in the model library’s Size / Quota column. WorkBuddy displays credits. Other subscriptions show the remaining percentage and reset times supplied by the provider.

- Core Manager 0.1.123 aligns the sharing list in Interconnection Settings with Model Services. It shows downloaded local models, models from installed CLIs, and configured API models.

- Workbench 0.2.156 adds Projects and Workbench Settings tabs. Set the default model for new text, Agent, image, video, and audio nodes.

- The Workbench 0.2.156 text model picker uses the names shown in Model Services. OpenCode uses its registered connection name, such as “OpenCode API.” Icons appear before provider and model names.

- Document page caching and cover PNG and JPEG remote desktop responses in contract tests.

- Core Manager 0.1.121 adds downloadable enrollment scripts with one-time tickets, keeps device and model lists visible during refresh, and recognizes JPEG captures when supported by the node.

- The plugin list keeps its last loaded entries visible during a background refresh and explains refresh failures.

- WebGUI restores the last plugin list and local role directory when reopened, then refreshes them in the background. Previews are scoped to the access entry, and token-protected sessions use tab storage.

- Core Manager 0.1.126 restores previews for the model library, API management, call history, settings, and the computer directory. The quota column reads saved data locally and refreshes all four providers in the background. Current service checks still control authorization and live actions.

- Message Connector 0.1.34 shows recent connection status when refreshing or reopening in the same tab, then updates it after the live check.

- Workbench 0.2.155 lets a generation node generate images from a list, track results, retry individual items, and release downstream nodes after a specified prefix succeeds. A validator can send its actual error back to the draft node for a bounded number of repair rounds.

- Core Manager `io.rabiroute.manager.core` 0.1.118 shows remaining usage and reset times for each Codex API subscription account and links to WorkBuddy API and Grok API usage. It drops the Runtime and Official source columns. OpenCode API models are grouped by connection.

- Workbench 0.2.152 makes the canvas node definition discoverable in Rabi search and explains when to use Agent sessions, Agent CLI, direct API models and command nodes. The definition includes Agent configuration examples.

- Voice Assistant 1.1.75 supports OpenCode Go connections in Model Services and sends the required session identifier. Version 1.1.76 loads eligible chat models from Go and groups them by connection in the model library.

- Desktop pets retry temporary animation catalog failures and resume playback from the selected pack when the catalog is available.

- Core Manager 0.1.115 adds the Call History tab in Model Services. Workbench 0.2.151 joins external API and canvas calls, and Voice Assistant 1.1.74 records chat, speech recognition, speech synthesis, and search. View the caller, model, execution computer, status, duration, and usage reported by the provider.

- Core Manager 0.1.114 keeps the existing device card size, with information and controls on the left and a preview on the right. The device list reuses thumbnail files stored by the browser and staggers updates once per minute while visible. Online devices sort by name and offline devices by most recent activity.

- Workbench plugin 0.2.149 uses Workbench names for its page and API while keeping existing addresses and runs usable. Configure published canvas files and look them up by run ID. Agents can read files on the execution computer or stream authorized downloads for any file type.

- Workbench plugin 0.2.148 loads the full archived text when previewing a linked upstream attachment. Text nodes support editing, saving, and viewing version history in the content window.

- Workbench plugin 0.2.147 shows the current CLI default model in the text node toolbar and menu. Selecting the default option continues to follow the CLI setting.

- Workbench plugin 0.2.146 fixes CLI Agent cards that opened the parameters panel when double-clicked. Double-click the card body or select View full text to read the full text archived for that run.

- Workbench exposes canvas progress by run ID. Agents, automations, and external programs can read remaining node counts, running nodes and groups, and nodes waiting for input.

- Rabi Agent 0.4.39 fixes an intermittent black rectangle where the Windows remote-control bar appears in the captured desktop. The bar remains visible on the controlled PC, where the local user can end the session.

- Core Manager 0.1.111 and video plugin 0.2.144 add an API management tab under Model services. Issue and revoke keys for MiniMax H3 and AutoDL video models, set their validity in days, and view LAN and RabiLink relay addresses. External clients can upload references, submit jobs, and download videos directly.

- Core Manager (io.rabiroute.manager.core) 0.1.110 sends keyboard and pointer input over the existing WebRTC desktop session on supported Agent nodes after confirming a round trip on the input channel. Agent 0.4.38 adds a GPU-resident D3D11 scaling candidate for single-display NVENC on Windows and retains the previous encoder fallbacks.

- Rabi Agent 0.4.38 reads recording cache receipts and file sizes in parallel before starting a recording. An Agent sharing browser control can now wait for a screen change and capture it once its batch has released input.

- Core Manager (io.rabiroute.manager.core) 0.1.108 batches mouse-down with the first drag movement and the queued final position with mouse-up. If the final batch fails, the client still attempts mouse-up separately.

- Core Manager (io.rabiroute.manager.core) 0.1.107 reduces remote desktop playback buffering, sends the first pointer movement immediately, coalesces pending pointer positions, and shortens the wait before sending a mouse press.

- Logs & diagnostics plugin `io.rabiroute.manager.diagnostics` 0.1.21 adds searchable multi-select plugin filters that work alongside the module filter.

- Logs & diagnostics plugin `io.rabiroute.manager.diagnostics` 0.1.19 adds searchable module filters with multiple selection, separates timestamps, modules, and messages, and lets users expand long entries individually.

- QQ group delivery rules can exclude progress and completion messages from sessions currently bound as primary Agents.

- Windows Setup now lets users select Agent and message endpoints individually. Roles 0.1.110 offers independent Memory, Plans, and Desktop Pet submodules. The RabiLink message endpoint includes relay 0.1.11 and can run with Roles omitted.

- Codex plugin 0.1.49 confirms that Desktop starts before verifying the repaired connection. If launch or verification fails, it restores the Codex window through the Windows app entry.

- Agents can show the target computer name, connection status and remote-control link in the current chat. Rabi MCP provides an interactive card and the public API returns the same computer's WebGUI deep link.

- Node management lets users copy setup commands directly. Ticket issuance and redemption use the existing credential checks.

- Windows connector 0.4.36 includes FFmpeg in its signed update for H.264 remote desktop and recording. The setup prompt directs the target Agent to prepare dependencies, reuse the node identity, and verify the running release.

- Remote desktop has one target frame rate under Picture quality for both streaming and screenshot fallback. Set the recording frame rate in device settings.

- Mobile messages retain their verified RabiLink origin, conversation, and sender in Agent chats. Codex 0.1.48 also reads conversation status through the recovered Desktop connection so the mobile header can clear stale connection errors.

- Core Management (io.rabiroute.manager.core) 0.1.103 shows the running version of remote nodes in Device list and the last reported version for offline nodes. A device link locates its row once. Refreshing status leaves the browsing position alone.

- The device list shows the remote control version for both hosts and remote nodes. Matching the current host's general release turns the badge green. A different version appears yellow, and missing version information appears gray.

- The Windows tray captures the desktop in the background and saves history only after confirming a copy, pin, or send. Reopen a screenshot to adjust its last confirmed region and annotations.

- Codex plugin 0.1.47 and DSH plugin 0.1.25 recreate a deleted or archived local primary session using the configured name. After Codex Desktop restarts, Rabi reads the latest active turn in the original conversation. Phone delivery triggers local Codex recovery for eligible failures, and Manager resumes messages known to be unsent.

- Codex plugin 0.1.48 reads conversation activity from the recovered Desktop connection so the chat header clears the outdated connection error.

- Background recovery opens its own connection to the Agent adapter, so confirmed-unsent phone messages can still be delivered after the original send request ends.

- Core Management (io.rabiroute.manager.core) 0.1.101 and Media Generation (io.rabiroute.manager.video) 0.2.102 update the model library. The main list shows saved API models and downloaded local models. Use **Add model** to configure an API connection or download a local model.

- Core Management (io.rabiroute.manager.core) 0.1.100 reduces node setup to copy and paste. The setup program detects the OS, verifies the release, reuses the existing node, and confirms it is online. The address override is under Connection settings.

- Codex plugin (io.rabiroute.agent.codex) 0.1.45 fixes a 403 that blocked automatic repair during local screenshot delivery by validating the Manager lifecycle IDs.

- RabiLink endpoint 0.1.14 uses Relay to check the original receipt. Android updates the message and clears the notice when acceptance is confirmed. Tap the exclamation icon for instructions when a message requires action.

- RabiLink Android 0.3.96-dev / 0.3.15 adds Devices to the left of Message history. The native glasses interface opens after connection, with first-time installation confirmed on the glasses. The slim phone APK includes Rabi Glass 0.2.2.

- When the local screenshot composer cannot reach Codex Desktop, the tray and Codex plugin (io.rabiroute.agent.codex) 0.1.44 automatically install the repair, restart Desktop, verify the connection, and send the original draft and attachments.

- NapCat (io.rabiroute.endpoint.napcat) 0.1.33 checks the bound account for a saved quick sign-in when QQ disconnects and verifies the message connection against the current Gateway listener.
- Persona (io.rabiroute.manager.persona) 0.1.108 shows the confirmed “QQ is signed out” state in message history.
- Message Connections (io.rabiroute.manager.message-adapter-control) 0.1.33 opens the matching route’s sign-in panel from the notice.

- Core Management (io.rabiroute.manager.core) 0.1.99 forwards shortcuts such as Alt+D in full-screen browsers that support Keyboard Lock. Press Ctrl+Alt+Enter to disconnect immediately, or change the shortcut in the remote desktop toolbar.

- Core Management (io.rabiroute.manager.core) 0.1.98 groups AutoDL workflows under one provider. Search by capability and inspect each workflow’s reference inputs and settings. The Size / Quota column shows local model sizes and links to the AutoDL balance page.

- When desktop pets switch actions, the new action plays immediately. The previous action's last frame fades out as a translucent overlay, so the transition is visible where the poses overlap.
- Fixed seams in Windows desktop pet cat-paw bubbles at fractional display scales.
- Windows desktop pet bubbles preserve the original proportions of their rounded corners and paw prints as the text area grows.

- Local WebGUI tabs share live event connections. Workbench releases idle connections when there are no remote devices to monitor, keeping canvas lists and details responsive across tabs.

- Model Services lists installed local CLIs. It retries temporary connection failures and keeps the last successfully loaded models available.

- Workbench (io.rabiroute.manager.video) 0.2.101 publishes an update after each Agent canvas write commits. Other nodes and connections refresh while a node is being dragged. Conflicting layout edits keep the local position and show a conflict.

- Workbench (io.rabiroute.manager.video) 0.2.100 returns editor links in the canvas list API. After plugin updates, runs whose cancellation is still unconfirmed stay in Cancelling and retain their resource locks.

- Workbench (io.rabiroute.manager.video) 0.2.99 moves canvas parameters into a collapsible panel in the upper-left corner. Edit text, number, toggle, and date parameters directly, with automatic saving.

- Workbench (io.rabiroute.manager.video) 0.2.98 lets users and Agents edit the same canvas. Open canvases refresh after saves, independent workflow changes merge, and conflicting local drafts are kept. Clicking outside Run and History dismisses the dialog while tasks continue. Middle-button panning also works over groups, ports, and the minimap.

- Workbench (io.rabiroute.manager.video) 0.2.97 reads the latest canvas revision and retries safe saves when workflow edits and media drafts contend. Competing media edits keep their save status near the toolbar and leave the canvas usable.

- Workbench (io.rabiroute.manager.video) 0.2.95 shows WorkBuddy API, Codex API, and Grok API in the text model picker. Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.67 saves the API model catalog locally so the picker can display cached results. Codex API lists authorizations that can call the model endpoint.

- Workbench 0.2.94 ends overflowing card text with an ellipsis and snaps connections dropped along the target card's left edge to its input port.

- Persona (io.rabiroute.manager.persona) 0.1.103 shows original messages, deliveries, and saved records while capture is off. Recent records stay available when an older volume needs index repair.

- Codex (io.rabiroute.agent.codex) 0.1.43 reads and resumes unloaded conversations through the repaired Desktop connection using the original conversation ID. Delivery stops before sending if resume fails or returns another conversation.

- New deliveries from RabiLink, the role panel, QQ, other message adapters, and Bots show the session name and ID on one line. Duplicate sender and route names collapse into the same ID. Historical receipts retain their original format for reconciliation.

- Route Control (io.rabiroute.manager.route-control) 0.1.29 lets DS Bot persona linking create a missing role route, enable DSH, and set the Bot as the primary Agent. The primary Agent can still be changed in role settings.

- RabiLink Android 0.3.95-dev (98) shows Delivery unconfirmed when host processing ends without a receipt from the Primary Agent.

- The RabiLink endpoint (io.rabiroute.endpoint.rabilink) 0.1.13 closes the original Relay task and keeps the host receipt when delivery fails after host admission.

- WebGUI shows route save progress, confirmations, and action failures in bottom-right toasts. The toolbar offers a reload action after a route conflict.

- When saving a route detects a Manager change, WebGUI reloads the selected role's avatar and name while keeping the existing preview visible.

- Desktop-pet work mode observes locally. Consecutive quiet replies slow video and game reviews, and questions keep their reply coordinates across window changes in the same activity.

- After the first valid companion reply, later observations carry current content and reply coordinates. The memory reminder is sent once per activity, and a mode change brings its own guidance.

- Windows desktop-pet bubbles fade in at the pet's current position and follow it immediately when it moves.

- Core Manager (io.rabiroute.manager.core) 0.1.96 makes the model tags dialog interactive with mouse and keyboard. Tags open capability descriptions or select the corresponding API model details.
- Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.60 reads final message text from Grok and Codex subscription streams, including streams that also carry incremental text.

- Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.59 connects to the signed-in WorkBuddy account and imports authorized Codex and Grok accounts from DSH. Workbench (io.rabiroute.manager.video) 0.2.90 can generate text with these services. Core Manager (io.rabiroute.manager.core) 0.1.95 groups each API service in one row and lists its discovered models in Details.

- Persona Manager (io.rabiroute.manager.persona) 0.1.99 marks running Agent sessions with a small green dot and a gently pulsing glow.

- Persona Manager (io.rabiroute.manager.persona) 0.1.100 accepts shortcut run parameters from the web dialog or Agent API. Device actions and scripts can use the values supplied for each run.

- Agent Communication (io.rabiroute.manager.agent-communication) 0.1.14 and Persona Manager (io.rabiroute.manager.persona) 0.1.101 guide agents from the shared API catalog to find and reuse shortcuts, save verified workflows to the owning role, and read them back.

- Core Manager (io.rabiroute.manager.core) 0.1.93 groups timeout settings by module, supports search across modules, and keeps draft edits when switching modules or pages.

- WebGUI shows route save results in a toast that dismisses itself and leaves the role settings layout in place.

- Core Manager (io.rabiroute.manager.core) 0.1.92 and Route Control (io.rabiroute.manager.route-control) 0.1.26 show registered hosts from a local file cache while their current status loads. Expanding a host resolves its controls independently, and a full directory timeout keeps the available rows visible.

- Core Manager 0.1.87 starts negotiating a direct desktop video stream with the first capture request. The web client resumes screenshot mode if an older node rejects video negotiation.

- Core Manager 0.1.86 shows the transport, actual and target frame rates, receive bitrate, round-trip time, frame processing time, packet loss, and resolution in the remote desktop toolbar. Frame rate updates every second, including while the image is still.

- Windows connector 0.4.33 reduces repeated encoding and transfer on still desktops. Supported encoders refresh an unchanged desktop about twice per second and resume immediately on change, with periodic keyframes available for recovery.

- Host 0.15.148 checks direct addresses discovered during relay setup before releasing the connection to callers. The first request uses the established relay if the new direct route also fails.

- Host 0.15.147 tries LAN addresses and reverse-connect capability discovered during a failed public P2P handshake before starting a server relay.

- Windows Developer candidates omit runtime-generated Python bytecode caches when reusing an installed tray runtime. Remote updates can reuse release files without depending on the local cache contents.

- Host 0.15.146 resumes direct connection attempts when an idle relayed peer is selected and lets existing relayed requests finish. Windows bundles connector 0.4.32.

- Core Manager io.rabiroute.manager.core 0.1.85 consolidates the route, frame rate, bitrate, latency, decode time, packet loss, and resolution into a compact status strip. Video stats refresh independently of screenshot and coordinate requests, and late samples cannot override newer readings.

- Core Manager io.rabiroute.manager.core 0.1.83 shows the active route, delivered frame rate, video bitrate and resolution in the desktop toolbar. WebRTC adds round-trip time, average frame decode time and packet loss. PNG mode shows screenshot request time.
- Rabi Agent 0.4.32 limits duplicate frames to about 3 FPS on supported Windows encoding paths and processes changed frames immediately. Browser PNG mode refreshes coordinates and frame identity without resending identical image data.

- Rabi Agent 0.4.31 refreshes coordinates without encoding or transferring extra screenshots during live browser desktop video. Video stays available through brief control request delays and stops when the session ends.

- Core Manager io.rabiroute.manager.core 0.1.79 and Codex adapter io.rabiroute.agent.codex 0.1.41 show the signed-in account's remaining percentage and next reset for each window under Codex CLI Details → Quota. The model library keeps file sizes for local models.

- Model capability tags use up to three lines. Open the ellipsis to see all tags for a row.

- Core Manager io.rabiroute.manager.core 0.1.78 adds a remote-control entry for online phones. The window captures the first frame after consent and supports taps, swipes, and long presses in the preview.

- Persona Manager io.rabiroute.manager.persona 0.1.96 identifies running Agent sessions with a pulsing green dot and a Running label. Device loading continues to use a spinner.

- Route Control io.rabiroute.manager.route-control 0.1.23 supports the linked phone's market name as its default device name. A user-defined alias takes precedence.

- Route Control io.rabiroute.manager.route-control 0.1.22 and Core Manager io.rabiroute.manager.core 0.1.75 show linked RabiLink and ADB connections as one phone, with ADB debugging in the phone details.

- Route Control io.rabiroute.manager.route-control 0.1.21 fits APK chunks into the public RabiLink request envelope and waits for the previous device control API and ADB resources to retire during upgrades.

- Core Management io.rabiroute.manager.core 0.1.74 places model search below the category tabs and Call history immediately to the left of Settings.

- Codex plugin io.rabiroute.agent.codex 0.1.40 batches Windows process identity checks and verifies the Desktop listener faster on a cold connection.

- Codex plugin io.rabiroute.agent.codex 0.1.39 skips task-title restoration when attaching a screenshot to an active turn and records timings for slow Desktop calls.

- Route Control io.rabiroute.manager.route-control 0.1.19 and Core Manager io.rabiroute.manager.core 0.1.73 add remote ADB debugging to Device Control. Upload and install APKs, verify the installed version, launch apps, and read per-app logs.

- Codex plugin io.rabiroute.agent.codex 0.1.38 uses the confirmed first-turn ID to accept a follow-up screenshot before the conversation is written to disk.

- Core Management io.rabiroute.manager.core 0.1.72 adds Call history to Model Services, showing recent speech and media API calls recorded by this host, with status and duration.

- Message Adapter Discovery 0.1.32 shows brand icons in the primary Agent picker's selected value and options. Android 0.3.91-dev (94) also shows the current primary Agent's brand icon on the persona settings home.

- io.rabiroute.agent.dsh 0.1.22 simplifies primary session selection and inherits session model, reasoning, and mode settings by default. io.rabiroute.manager.persona 0.1.95 uses the configured connection for automation DSBot targets. io.rabiroute.manager.message-adapter-control 0.1.32 includes the searchable Primary Agent selector.

- Codex plugin io.rabiroute.agent.codex 0.1.36 launches the Desktop repair through the current Windows user's shell so the launch settings are preserved. The screenshot composer reads the original delivery receipt to show queue status and its reason.
- Codex plugin io.rabiroute.agent.codex 0.1.37 prepares a verified Desktop connection on startup and reuses it for deliveries. A closed connection or a change in the owner record triggers a fresh verification.

- Message connectors io.rabiroute.manager.message-adapter-control 0.1.31 and DSH io.rabiroute.agent.dsh 0.1.21 place the DSH address and authorization under Message connectors. Primary Agent settings use the existing connection and retain the workspace, session, and model controls.

- Codex plugin io.rabiroute.agent.codex 0.1.35 checks Desktop connectivity before creating a session with an initial message, and can create and deliver through the repaired Desktop connection. Screenshot delivery checks the first-message receipt, continues slow requests in the background, and restores the draft on failure.

- Agent catalog io.rabiroute.manager.agent-adapter-catalog 0.1.7 submits full scans one adapter at a time to avoid misreporting running Agents as uninstalled. AstrBot io.rabiroute.agent.astrbot 0.1.9 suggests creating a session after confirming an empty WebChat catalog. WorkBuddy io.rabiroute.agent.workbuddy 0.1.21 reports task database read failures. Antigravity io.rabiroute.agent.antigravity 0.1.10 preserves connection status when a keyword or workspace filter has no matches.

- Codex plugin io.rabiroute.agent.codex 0.1.33 fixes a permission error when confirming a Desktop connection repair through the computer's own LAN address.

- Android 0.3.90-dev (93) adds a native persona settings home from the chat header. Change the avatar, open the primary Agent settings, or jump into one of seven sections on the persona's PC.

- DSH plugin io.rabiroute.agent.dsh 0.1.20 rechecks the discovered local service once after a failed probe and reports the address that failed to respond. It suggests creating a session only after reading an empty catalog.

- io.rabiroute.manager.message-adapter-control 0.1.30 and io.rabiroute.agent.dsh 0.1.19 use the Primary Agent settings title and show connection and session settings first. Hover over or focus a question mark for parameter help.

- Windows Send to Agent keeps the send arrow in the lower right and shows the Ctrl+Enter shortcut on hover.

- Android 0.3.88-dev (91) opens persona settings from the avatar or name in the chat header. Edit wake words and the persona document on the phone and save them to the PC that owns the persona.

- Windows Send to Agent shows hover feedback for closing and removing attachments. It scrolls to the latest attachment, returns focus to the message field after a capture, and shows when delivery is in progress.

- Press Ctrl+Enter after selecting a Windows screenshot region to open Send to Agent. Press Enter to append another capture to an open draft. Ctrl+Enter sends from the message field, and the top-right × closes the window.

- The Windows screenshot picker shows conversation and project names, with full working directories on hover. Open the project column to filter by name or path.

- The Windows Send to Agent composer is frameless, previews images as square thumbnails, and accepts local files by drag and drop.

- Workbench io.rabiroute.manager.video 0.2.86 simplifies media guidance and progress, moves image and audio reference actions into the toolbar, and consolidates repeated asset fields and parameter notes.

- Windows screenshot delivery uses a single composer. Attach multiple captures as removable thumbnails, and choose the recipient, dictate, cancel, or send from the bottom row.

- The Windows screenshot picker shows working directories from the selected Agent’s recent conversations first, then fills in its project list in the background. Conversations load in pages, and the picker remains available for searching or switching Agents.

- Unified search can look up the current Rabi foreground control session by computer. Device history exposes recorded caller, agent and task identity.

- Workbench io.rabiroute.manager.video 0.2.84 combines the video node's prompt guidance into one sentence in the input area.

- Workbench io.rabiroute.manager.video 0.2.85 starts loading Agent options when the canvas opens. Local CLIs, connected Agents, remote computers, and text models become usable as their results arrive.

- Core Manager io.rabiroute.manager.core 0.1.71 shows the actual pixel dimensions of the current desktop video or screenshot in the toolbar.

- Core Manager io.rabiroute.manager.core 0.1.70 sends short browser clicks as complete actions and preserves queued clicks in order. Dragging and holding still send distinct press, move and release events.

- Workbench io.rabiroute.manager.video 0.2.83 lets text nodes use Codex CLI or WorkBuddy CLI with node parameters, text and image attachments, and saves the final answer into the node. Static image uploads support standalone validation.

- Workbench io.rabiroute.manager.video 0.2.80 adds single-node execution and multi-selection grouping alongside the existing copy, clone, export and delete actions.

- Workbench io.rabiroute.manager.video 0.2.79 runs a group or selection with dependency-driven parallel execution and existing inputs from outside the selection.

- Core Manager io.rabiroute.manager.core 0.1.69 remembers the browser video frame rate per computer and defaults to 60 FPS. The remote desktop toolbar shows actual and target FPS, the media connection, and its network round-trip time. Screenshot mode reports frame request latency.
- Rabi Agent 0.4.29 adds Desktop Duplication capture with Media Foundation hardware encoding on compatible Windows devices. It limits H.264 bitrate spikes, paces outgoing RTP packets, bounds the number of queued video bytes and resumes from a complete keyframe after loss.

- Workbench 0.2.78 groups node settings and send actions in one row, simplifies inspectors and makes the entire Upload materials menu item clickable.

- Clarify target selection, installer waits, peer connectivity checks and timing for updates to existing installations.

- Workbench 0.2.77 restores the dotted canvas and centers node controls on the card. A short click opens parameters. Holding or dragging a node keeps a closed panel closed.

- Codex Agent io.rabiroute.agent.codex 0.1.32 verifies the restarted Codex Desktop against the approved launch before reporting a successful repair.

- Add a stable, one-line install and update entry for new agent sessions, covering channel selection and verification of the running installation.

- Codex Agent io.rabiroute.agent.codex 0.1.31 adds an open-source Windows Codex Desktop connection repair. The verified original Desktop backend receives repaired connections. Installation and restart require user confirmation.
- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.29 offers the repair guide when Windows Codex Desktop is running without a direct connection.

- RabiLink Android 0.3.87-dev (version code 90) and 0.3.8 (version code 11) align the single-line composer with Send, retain touch targets at least 48dp high, and expand longer drafts to five lines.

- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.28 guides Home Assistant verification when adding or enabling Xiaomi Home and resumes activation after the connection is ready. Xiaomi Home io.rabiroute.manager.xiaomi-home 0.1.16 reuses the verified local address for the same managed VM and links to Xiaomi recording authorization from Events and Recordings.

- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.27 keeps the enable switch for detected Codex installations and explains delivery limits in connection details when direct access is unavailable.

- Document Windows release responsibilities and acceptance criteria for clean installation, upgrades with existing settings, and recovery after failure.

- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.27 keeps the enable switch for detected Codex installations and explains delivery limits in connection details when direct access is unavailable.

- Core Manager io.rabiroute.manager.core 0.1.66 updates Windows enrollment instructions to use the workspace the node creates in the user cache.

- io.rabiroute.manager.core 0.1.65 shows the purpose, input parameters, and return fields in control action details. Expand array items or try a command to inspect its actual response.

- Windows Rabi Agent 0.4.26 creates a workspace in the current user’s local RabiRoute cache for each node. Enrollment needs no workspace settings. A removed project directory no longer prevents the node from starting.

- Message Connectors 0.1.26 reuses scan results for 30 seconds on return visits and distinguishes loading status from connecting, restoring, starting and stopping.

- Core Manager io.rabiroute.manager.core 0.1.64 and Windows Rabi Agent 0.4.25 add direct H.264 video to the browser remote desktop, show the presented frame rate, and resume screenshots if video stops.

- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.25 shows Codex Desktop direct connection status and explains how queued delivery and event hooks are tracked.

- Antigravity CLI io.rabiroute.agent.antigravity-cli 0.1.6 saves the last successful model catalog to a local file so it can be reused across restarts, with background and manual refresh.

- Web remote desktop shows the Manager’s connection to the frame source alongside frame latency and FPS. Frames without connection information show **Unknown**.

- Codex Agent io.rabiroute.agent.codex 0.1.30 uses the Windows Desktop queue only for deliveries configured to queue. Steering reports not sent when Desktop IPC is unavailable.

- io.rabiroute.manager.core 0.1.60 lets WebGUI share desktop input through short batches on older executors, allowing agents to use the desktop while WebGUI streams frames. WebGUI recovers from brief disconnects and keeps the original input receipts.
- RabiRoute rollout now covers the local install, relay server, and remote nodes by default, with verification for every target. Full remote hosts are updated on explicit request.

## 0.15.184 - 2026-12-09

- Desktop pets can follow sessions bound to the persona, all connected sessions, or custom groups. Filter task animations and bubbles by working directory, Agent adapter, and model.

## 0.15.183 - 2026-12-08

- The model API adds endpoints for text, speech synthesis, transcription, image generation and web search. Each API key can grant access to individual services on the current computer.

- Core 0.1.120 lets you select key validity from a dropdown in Model Services API Management. Workbench 0.2.154 and Voice Assistant 1.1.77 expose callable text, speech, speaker recognition, image, video and search services on this computer. Existing model grants remain in effect. CLI agents keep their existing entry points.

## 0.15.182 - 2026-12-08

- Windows desktop-pet bubbles are now compact: text insets shrink to 12 px horizontally and 8 px vertically, the bottom-right paw becomes a corner decal instead of a reserved band below the copy, and the pointer shrinks from 14 px to 10 px. A single-line cat-paw bubble drops from 96 px to 62 px tall, the plain skin from 66 px to 46 px, and the minimum width from 132 px to 88 px. Wrapped text still stays clear of the texture.

- Compile large self-contained API schemas faster so the device control contract can start within the existing one-second limit.

- Android virtual displays and ADB operations use the same caller-bound control session. Start and end events remain visible, while the action filter focuses on input and observation. Core 0.1.117, Route Control 0.1.31, Persona 0.1.112.

- The host dispatches device operations through the registered plugin contract. Core serves a versioned LAN enrollment script and its SHA-256 digest.

## 0.15.181 - 2026-12-08

- Core 0.1.111 and Video 0.2.144 add model API key management with day-based expiry and revocation. Older nodes retain H.264 and HTTP input compatibility.
- Workbench combines template triggers and run recovery with read-only progress for running nodes, groups, and pending steps.

## 0.15.180 - 2026-12-08

- Windows developer candidates include the Home Assistant install and authorization scripts from their Host directory. Build tests verify the current component includes and startup recovery behavior.

## 0.15.179 - 2026-12-08

- Custom upgrades always show the installation directory page, then ask for confirmation before replacing RabiRoute program files in an existing folder.

## 0.15.178 - 2026-12-08

- Windows Setup offers Recommended and Custom installation. Custom lets users choose the location and modules, with confirmation for an existing folder. Setup preserves sign-in settings on upgrade, includes module dependencies, retries component acquisition, and records diagnostic details in its log.

## 0.15.177 - 2026-12-08

- Workbench 0.2.143 can trigger an edition from a specified template revision, apply per-run variable overrides, and recover the receipt from the original durable run.
- Resources with unconfirmed prior execution refuse new runs. Unreadable history entries no longer block valid entries or legacy text pagination.
- Independent review checks separation across multiple native Agent sessions before execution.
- Configured AutoDL workflows can be submitted based on their own parameters, without requiring the local prompt field.

## 0.15.176 - 2026-12-08

- Windows Setup offers Remote Controller as an optional component for desktop control, screenshots, recording, and annotations on this PC. Setup detects an existing desktop worker on upgrade. Rabi Agent 0.4.37 reports desktop capabilities based on the installed worker.

## 0.15.175 - 2026-12-08

- NapCat 0.1.35 validates the current gateway start time. Role message history refreshes the QQ directory when that gateway publishes a connection change.

- Windows startup and installation preserve existing startup settings and package the desktop connector video runtime with matching tests.

- Core Manager 0.1.106 adds the Agent chat computer entry, exact computer targeting, device settings, and video controls. Persona 0.1.111 adds separate desktop pet walking and running speeds and automation workflow selection.

- Workbench 0.2.142 lets schedules run a saved canvas and reconcile that same run while retaining existing runs and artifacts.

- Codex, DSH, message connectors, and Relay include the current session and connection recovery changes. Android updates recording and Rokid glasses connectivity, and the Xiaomi plugin covers Home Assistant OS installation and authorization.

## 0.15.174 - 2026-12-07

- Core Manager (io.rabiroute.manager.core) 0.1.105 shows each route's message inputs and handling Agent on role cards, with labels for paused inputs, paused delivery, and disabled routes.
- The Relay console always offers sign-in and registration while signed out. After sign-in, it shows the current account's app and computer counts.

## 0.15.173 - 2026-12-07
- Video Manager 0.2.141 keeps the lock until the original command exits when lease persistence fails, and validates generation, lease, and timestamp evidence before retirement.

- RabiRoute 0.15.173 adds shared CLI text model discovery, Workbench run history, cached subscription models, and configurable desktop pet dialogue.
- The Workbench (io.rabiroute.manager.video) 0.2.139 text model picker displays standard models by name on one line. Subscription models show the full account username on a second line, supplied by Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.74.
- Roles and Personas (io.rabiroute.manager.persona) 0.1.109 adds missing Chinese labels for companion, lift, throw, and airborne actions and uses consistent task-linked animation labels in the library and playback rules.
- Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.72 shows cached subscription API models on the Model Services page while refreshing the catalog in the background.
- Workbench reuses the open canvas when showing node settings, reducing delays from repeated requests.
- Desktop pet bubble settings let each persona customize work statuses, companion greetings, operation notices, and idle remarks. Cues can choose from several lines. Status bubbles omit the arrow and still open the bound session when clicked.
- Workbench 0.2.140 discovers CLI plugins that declare text model protocol v1. Antigravity CLI 0.1.9 supplies the shared catalog; refreshes expose new models, reasoning levels, and catalog failure details.

## 0.15.172 - 2026-12-07

- RabiRoute 0.15.172 enables LAN access by default and generates an access key for each host.

## 0.15.171 - 2026-12-07

- Node setup uses the newer stable release from the installed package and the saved common release. Explicit per-node selections retain priority.
- The installer generates a valid ID for new nodes and retries when Windows briefly locks the staged release.

## 0.15.170 - 2026-12-07

- Windows upgrade verification starts a checksummed previous portable release, applies the new Setup, and verifies the new Host generation and retained data. An existing build can rerun the same upgrade check and upload verified artifacts to a release draft once clean Setup also passes.

## 0.15.169 - 2026-12-06

- The Windows splash waits for the tray to become ready. A tray startup failure shows a dismissible message.

- Workbench and other plugins resume initialization automatically after a superseded activation has confirmed retirement.

## 0.15.168 - 2026-12-06

- RabiLink recovers device, file, and terminal state reads through the account Relay when a native tunnel is stalled. It can choose the Relay before dispatching a write, while dispatched writes retain their original outcome and receipt.

## 0.15.167 - 2026-12-06

- Windows release tests verify voice-assistant canvas, wake, exit, and read-only behavior without a preinstalled DSH runtime.

## 0.15.166 - 2026-12-06

- Windows setup and upgrades support component archives and installation directories with Unicode characters and spaces.

## 0.15.165 - 2026-12-06

- Message history verifies archive lookup hints and cached records against the file contents, so same-size replacements with unchanged timestamps are detected. Existing archives and indexes continue to work.

- Persona (io.rabiroute.manager.persona) 0.1.107 rechecks the selected skill directory entries before returning its ZIP and reports conflicts on concurrent changes.

## 0.15.164 - 2026-12-06

- Windows Setup retries atomic file replacement when a file is briefly held open. Transaction evidence is kept until the active journal is cleared.

- DSH (io.rabiroute.agent.dsh) 0.1.24 discovers Bots at saved local endpoints when automatic discovery has no endpoint. Xiaomi Home (io.rabiroute.manager.xiaomi-home) 0.1.17 safely closes the camera probe when FFmpeg fails to start.

- Role knowledge reloads changed content when a filesystem notification has no filename, including edits that preserve file size and timestamps.

## 0.15.163 - 2026-12-06

- When a RabiLink file chunk stalls in the native tunnel, retrieve it through the account relay with the original file version and offset. Closed incoming tunnels release their connection slots immediately.

- Persona (io.rabiroute.manager.persona) 0.1.105 audits successful and failed shortcut attachment writes and verifies stored content when reusing an attachment.

- Update the Vue type checker's minimatch dependency to 11.0.10 to resolve the development dependency advisories.

- Antigravity CLI (io.rabiroute.agent.antigravity-cli) 0.1.8 adds English and Japanese interface labels. The Japanese guides now cover device control, message history, and screen annotations.

## 0.15.162 - 2026-12-06

- RabiLink uses separate deadlines for forward dialing, reverse dialing, and invitation delivery. Device status and executor discovery can use the existing account relay when native setup stalls. Handshake failures record their stage. Full operation ledgers accept new operations while keeping the original receipts.

- Update the Web rich-text DOMPurify dependency to address known security issues.

## 0.15.161 - 2026-12-06

- Character settings have separate Text expression, Voice, and Companion mode tabs. Companion mode records the foreground window and its playback audio without requiring an avatar. Raw fragments remain readable during transcription, and expired ranges are recorded before reading resumes.

- Companion mode sends observations to either the regular agent or the linked voice assistant. Linked mode keeps the preset schedule and adds a fresh view to PC speech turns. Wake words select an idle persona, active personas retain ownership, and playback can finish before the farewell closes the session.

- Computer control supports static highlights, template tracking, and an independent canvas. Refresh the capture when the target moves to a different view or is obscured. Use a static highlight when tracking is unavailable.

- Each desktop pet can default to spoken replies or text bubbles. Voice-assistant bubbles reuse playback. Long bubbles wrap, and older bubbles lose their decorations.

- Workbench streams text onto cards, separates provider and model selection, and saves canvas settings automatically. Cancelling a node verifies and freezes the original delivery when it is proven unsent.

- WorkBuddy text generation uses /v2/chat/completions with existing model selections and streaming previews. Codex and Grok retain their existing connections.

## 0.15.160 - 2026-12-04

- Compact RabiLink phone deliveries to the primary DS Bot. Route, device, and source-message identifiers appear once, with Markdown reply instructions. Include up to three prior messages from the same chat within five minutes.

## 0.15.159 - 2026-12-04

- New deliveries from RabiLink, the role panel, QQ, other message adapters, and Bots show the session name and ID on one line. Duplicate sender and route names collapse into the same ID. Historical receipts retain their original format for reconciliation.

## 0.15.158 - 2026-12-04

- Route saves read role profile and avatar metadata once when switching the primary Agent. In-place updates back up only the configuration files they can change.

## 0.15.157 - 2026-12-04

- Host  Improve Agent session title caching, session metadata and delivery receipts. Improve call history filters and indexing, message search, device connections, and desktop-pet companionship.
- io.rabiroute.manager.persona 0.1.102  Update grouped device control history rendering.
- io.rabiroute.manager.route-control 0.1.28  Update connection behavior for device control tasks.
- io.rabiroute.manager.voice-assistant 1.1.63  Update streaming recognition, mobile transcription, and desktop recording.
- Rabi Agent 0.4.35 / Android 0.3.94-dev (97)  Improve node delivery recovery, desktop video and screen recording, and the phone recording list.
- Desktop pet and model services  Open the original session from legacy work bubbles and update companionship prompts, triggers, and model service options.

## 0.15.156 - 2026-12-04

- Voice Assistant (io.rabiroute.manager.voice-assistant) 1.1.61 and Workbench (io.rabiroute.manager.video) 0.2.92 support the versioned WorkBuddy installation layout. API and CLI discovery follow the active version recorded by the installer after a desktop update.

## 0.15.155 - 2026-12-04

- Mobile chats routed to a primary DS Bot show Delivered after the Bot accepts the message. Text replies return to the originating phone and reference the original message.

## 0.15.154 - 2026-12-04

- Core Manager (io.rabiroute.manager.core) 0.1.94, Route Control (io.rabiroute.manager.route-control) 0.1.27, the Relay, and RabiLink Android 0.3.93-dev support requesting the screen sharing guide from the web. RabiLink opens the guide when visible and posts a tappable notification when in the background.

## 0.15.153 - 2026-12-04

- Fix device control history and its controller and action filters after adding remote desktop video operations.

## 0.15.152 - 2026-12-04

- Integrate device controls and model services, the message timeline, workbench draft saves, model selection and the voice assistant. Core 0.1.89, Persona 0.1.98, Workbench 0.2.89, Route Control 0.1.25, Desktop 0.1.9, Antigravity CLI 0.1.7 and Voice Assistant 1.1.54 ship their matching pages and operations.

## 0.15.151 - 2026-12-04

- Core Manager 0.1.88, Route Control 0.1.24, and connector 0.4.34 can reuse a verified direct host connection to play H.264. The web client tries native WebRTC first and resumes screenshots if direct video is unavailable. Encoders with change detection send fewer frames while the desktop is still.

## 0.15.150 - 2026-12-04

- RabiLink relay lets a signed-in account issue a device-bound upgrade code for an online legacy PC in the same account. The CLI enrollment download includes its required dependencies.

## 0.15.149 - 2026-12-04

- Core Manager 0.1.86 shows the actual transport, route, frame rate, bitrate, round-trip time, frame processing time, packet loss, and resolution. Screenshot fallback reports the confirmed capture route.
- Frame rate uses presented frames and updates each second during an idle desktop. Unchanged screenshots reuse image data while the original capture service continues to update geometry.

## 0.15.148 - 2026-12-04

- Host connections try the local network and then WebRTC P2P before starting relay. A LAN address discovered during relay setup is checked before the connection is released to callers.
- Reselecting a relayed device can retry direct connectivity while in-flight requests finish. Account hosts can use a reverse LAN connection when they discover each other during the handshake.
- Legacy connections migrate automatically to account devices. Old and new device IDs resolve through the same trusted record, and the original connection owner retries transient migration failures.

## 0.15.143 - 2026-12-03

- Primary Agent settings support DSH sessions and local DSBots. Role-panel messages, voice transcripts, and automation addressed to the primary Agent follow the selected destination. DSH adapter 0.1.23 adds the picker, Persona Manager 0.1.97 supports search by Bot name or ID, and scheduling plugin 0.1.10 carries the original occurrence time.

## 0.15.142 - 2026-12-03

- Android 0.3.92-dev (95) reuses the signed-in app connection for persona settings. Primary Agent, message connectors, and other persona settings open without a separate RabiLink web sign-in.

## 0.15.141 - 2026-12-03

- Host 0.15.141 supports migrating large Agent delivery ledgers to SQLite so each delivery commits only the changed records. The original backup, delivery IDs, and receipts remain available, and rollback exports the latest ledger in JSON.

## 0.15.140 - 2026-12-02

- The Windows download entry resolves the public installer. A helper compares versions, verifies the download and opens Setup. Release automation checks all components and gates publication on clean-install and upgrade tests.

## 0.15.139 - 2026-12-02

- Search the model library by name and save any of the 28 AutoDL ComfyUI workflows. The video workbench offers 27 workflows; the speech workbench offers IndexTTS2. Each shows its own parameters and media requirements. Existing CUDA models remain available.
- Video and speech jobs retain the provider task ID. An uncertain submission is not automatically repeated or rerouted to local compute.
- Components: io.rabiroute.manager.core 0.1.68, io.rabiroute.manager.video 0.2.76, io.rabiroute.manager.speech 0.1.19, io.rabiroute.manager.voice-assistant 1.1.51, and Desktop Assistant 0.2.7.

## 0.15.138 - 2026-12-02

- io.rabiroute.manager.core 0.1.67 and Windows Rabi Agent 0.4.27 add `windows.inspect` to find controls by name and role and read field values, combo box selections and toggle states.

## 0.15.137 - 2026-12-02

- The persona plugin io.rabiroute.manager.persona 0.1.94 supports random actions after a range of seconds or completed idle loops. Set the trigger and its range on one row per mode.

## 0.15.136 - 2026-12-02

- io.rabiroute.manager.persona 0.1.93 shows shortcut steps as they run and lets users reopen the original receipt and see who started it.
- io.rabiroute.manager.core 0.1.63 keeps the control history filter on one line so the history Details button stays in place when focus changes.
- io.rabiroute.manager.core 0.1.61 adds the Control action list. Persona 0.1.90 saves, runs, and stops groups that combine foreground and background input, OCR, template matching, and scripts. Diagnostics 0.1.16 queries control history by group and action type. Windows executor 0.4.24 adds group replay and records input timestamps.

## 0.15.135 - 2026-12-02

- Agent deliveries use a common message header and fill the local sender session title, ID and workspace from the existing connection.

## 0.15.134 - 2026-12-02

- WebGUI uses consistent body type, line height, block spacing, and list spacing for Agent, channel, and QQ messages, memories, plan attachments, role documents, and the user guide. Messages use 15 px type with 22.5 px line height. Standalone documents use 16 px type with 24 px line height.
- Core 0.1.57 keeps the standard system cursor over the remote desktop, including while browser input is paused or resumed.
- Message connectors plugin io.rabiroute.manager.message-adapter-control 0.1.23 shows four two-line cards per row on wide screens. The gear opens connection settings. Open session, working directory, model, and reasoning settings from Profile → Settings details.
- Core 0.1.56 fixes the first remote desktop frame. The browser requests the virtual desktop until a display is chosen, avoiding HTTP 400 after connecting.
- DSH plugin io.rabiroute.agent.dsh 0.1.18 skips internal subagent sessions in role settings and shows a single notice for top-level sessions that cannot be bound. Available sessions remain selectable.
- Device Control shows the local PC and directly connected nodes first, then merges other computers into the list. Core 0.1.55 preserves descending activity order and keeps visible rows while refreshing.

## 0.15.133 - 2026-12-02

- Device lists sort by last activity. Core 0.1.54 and Route Control 0.1.16 provide device activity timestamps.
- Persona 0.1.85 finds original receipts by delivery, caller, or legacy connection ID and can broaden a search to all roles.
- Open a remote desktop from the device list and use the browser keyboard, mouse, and display selector. Shared Agent batches continue to run while the browser stays connected.
- Restore device history filters and table column widths. Captures and recordings use thumbnails, and narrow screens scroll within the table.
- Update Core to 0.1.54 and the Windows executor to 0.4.21.

## 0.15.132 - 2026-12-02

- io.rabiroute.manager.message-adapter-control 0.1.20 checks enabled Agents in order, retries temporary connection checks, and shows separate states for setup, sign-in, and temporary outages.
- io.rabiroute.agent.dsh 0.1.17 verifies sign-in against the selected DSH instance's session interface and uses the existing credential recovery flow.

## 0.15.131 - 2026-12-02

- Set the Agent-to-Agent delivery default in RabiLink settings. The initial choice is steering. Agents can override it per message with `deliveryMode`. Explicit Codex steering reports a not-sent result if Desktop IPC is unavailable.
- Updated plugins include `io.rabiroute.agent.codex` 0.1.27, `io.rabiroute.agent.workbuddy` 0.1.20, `io.rabiroute.manager.agent-thread-control` 0.1.14, `io.rabiroute.manager.route-control` 0.1.15, `io.rabiroute.manager.core` 0.1.52.

## 0.15.130 - 2026-12-02

- The persona plugin io.rabiroute.manager.persona 0.1.81 lets users edit the shortest and longest random-playback waits per desktop pet mode or restore pack defaults. The tray uses the saved range for its next timer.

## 0.15.129 - 2026-12-02

- Manager retries an enabled message Gateway after an unexpected exit with a bounded backoff. Stopping or disabling its Route cancels recovery.
- io.rabiroute.manager.message-adapter-control 0.1.19 checks enabled Agents in order, retries temporary connection checks, and shows separate states for setup, sign-in, and temporary outages.
- io.rabiroute.agent.dsh 0.1.17 verifies sign-in against the selected DSH instance's session interface and uses the existing credential recovery flow.

## Unreleased

- Core 0.1.59 fixes remote desktop disconnection and shows frame rate and capture latency in the toolbar. Rabi Agent 0.4.23 applies the shared device picture width and target frame rate to new recordings.

- Codex Agent io.rabiroute.agent.codex 0.1.28 discovers the bundled CLI and reports Desktop IPC readiness separately. Hook updates reuse an existing source checkout, and packaged Hook updates use a stable marketplace directory across releases.
- Message Connectors io.rabiroute.manager.message-adapter-control 0.1.24 distinguishes Codex CLI installation from Desktop connectivity. Channel checks reflect the latest connection scan, and Hook feedback stays with the Agent that received it.

- RabiLink Relay records Peer forwarding IDs, target request IDs, and both HTTP statuses. Event logs rotate by size, and account logs commit in atomic batches.

- Desktop pets squash toward the bottom of the frame and spring back from the first frame of the click action as it crossfades from idle.

- The persona plugin io.rabiroute.manager.persona 0.1.86 renders Markdown headings, lists, and code when you expand Injected instructions under Message history → Agent sessions.

- Persona plugin io.rabiroute.manager.persona 0.1.84 prioritizes running Agent sessions and their projects, with newest activity first within each priority. The sorting controls were removed.
- RabiRoute development now defaults to adopting features, fixes, and UI changes in the local installation. Choose the adoption path up front and verify the active version and changed behavior before closing the task.


- Persona plugin io.rabiroute.manager.persona 0.1.82 adds Active and Time ordering to Message history → Agent sessions. Time remains the default. Active prioritizes running sessions and their projects. Switching preserves the current search and open session.
- Device control history uses slightly taller rows. The Details column shows available screenshot and recording thumbnails. Each opens the same dialog, with operation information and input batches below the media.

- **Remote control** in the device list opens a browser desktop for direct user input, with live screen refresh, display selection, keyboard and mouse, full screen, and shortcuts. Updated Windows executors support held keys and live dragging and release input after a browser disconnect.

- Persona 0.1.83 and Message Adapter Control 0.1.21 move the Primary Agent selector to Role settings → Profile. The profile shows the session and model, opens the settings dialog, and can open a bound Codex or DSH session directly.

- Device Control sorts devices by most recent activity and places devices without an activity timestamp at the end.

- Core plugin io.rabiroute.manager.core 0.1.51 shows matching operation icons in the device control history filter and details column. Persona plugin io.rabiroute.manager.persona 0.1.79 versions the component source.
- Desktop pets can play PNG animations while loading at startup. Playback holds on the current frame if the buffer runs out and resumes as more frames arrive.
- io.rabiroute.manager.persona 0.1.77 makes Agent sessions the first tab and the default view in Message history.
- io.rabiroute.manager.message-adapter-control 0.1.18 shows “Initializing” on message and Agent connector cards during startup and health checks. Login, connection, and health-check failures can be retried from the affected card.
- io.rabiroute.endpoint.qqbot 0.1.9 reports initial WebSocket setup, established connections, authorization problems, and disconnections separately.

## 0.15.128 - 2026-12-01

- Markdown image and diagram rendering now discovers the page on the browser's own local port and waits for readiness within the configured browser timeout.

## 0.15.127 - 2026-12-01

- Update the Windows process-launch dependency cross-spawn used by the MCP SDK to address CVE-2026-137199.

## 0.15.126 - 2026-12-01

- Integrate Antigravity CLI sessions and model discovery, device control history, persona knowledge relations and automation history, and speech model sharing. Android acceptance builds use distinct app labels.

- Device control history localizes actions in Chinese, English and Japanese and distinguishes WebGUI from Agent sessions. Agent reads and writes require both an adapter type and session ID.

- Desktop pet task bubbles can follow checklist steps, show phases, or hide progress. Each persona has its own result duration and click-to-open preference for local sessions.

- The three READMEs now cover all 12 sidebar pages in four groups, with a visible sample screenshot, localized diagram and detailed guide for every page. The first-delivery guide covers both connector layouts.

## 0.15.125 - 2026-12-01

- Verify that legacy Workbench text cards retain their content and links through migration and media edits, and can be deleted through the workflow graph.

## 0.15.124 - 2026-12-01

- Fix message connector upgrades blocked by legacy Agent delivery rules. The migration moves only the confirmed connector settings and preserves the runtime ID, session bindings, and logs.

## 0.15.123 - 2026-12-01

- io.rabiroute.endpoint.napcat 0.1.31 gives QQNT a windowless console on Windows so background startup keeps logs off the desktop.

- io.rabiroute.agent.codex 0.1.26 — Skip PowerShell startup and the connection timeout when the Windows Desktop pipe is absent. Check the receiver on the next connection as soon as the pipe appears.
- io.rabiroute.agent.codex 0.1.25 — Recognize both standard and extended-length Windows paths for the original desktop chat while preserving user and directory checks.
- io.rabiroute.agent.codex 0.1.24 — Windows Codex delivery verifies the connected Desktop pipe and its chat receiver before sending. VS Code pipes are excluded. Desktop queue discovery supports the running app’s cached CLI.

- Workbench `io.rabiroute.manager.video` 0.2.74 applies the canvas theme to the language model picker and its placeholder.

- Workbench (`io.rabiroute.manager.video` 0.2.73) groups canvas creation into eight node types. Edit text directly or use a language model with attachments. Media composers float beside their cards. Image and video settings can become workflow steps. Model Services (`io.rabiroute.manager.voice-assistant` 1.1.50) accepts media attachments alongside prompts.

## 0.15.122 - 2026-12-01

- io.rabiroute.manager.persona 0.1.75 shows a source icon, title and snippet for each search result in Message history. Select the title to read details or use the source menu to copy call information.

- When a candidate is behind the running component, merge the already deployed changes, rebuild and verify, then continue local adoption.
- Rejected assistant canvas input now identifies the field and reason while preserving the current canvas. The assistant can correct the input and complete the turn.

## 0.15.121 - 2026-12-01

- Workbench 0.2.72 restores the parameter panel when selecting legacy text cards and empty video cards. Double-clicking another empty video card selects it and opens its file picker.

- Workbench 0.2.71 supports dragging nodes by their bodies. Double-click text to edit it or an empty video card to upload a video.

- Settings now has Desktop & chat, Storage & folders, LAN access, and Timeouts tabs. Switching tabs keeps form drafts in the current page.

- The WebGUI sidebar entry and page title now read Connectivity Settings.

- Connectivity Settings → Configuration → Model services uses the model library's categories, names, and aliases. Sharing can be switched off by category or for an individual remotely available model.

- Starting NapCat Shell in the background on Windows keeps the QQNT startup console off the desktop.

- Reapplying the same running Windows candidate preserves the active application generation. Saving after restoring the source workspace to the installed baseline resumes automatic hot-update checks.

- The top-right refresh button in Model Services → Language models rechecks local CLIs and their model lists. WorkBuddy's CLI startup list is labeled in the model library.

- Manager detects supported local CLIs at startup and saves the results. On Windows it finds existing authorization for the signed-in WorkBuddy desktop account and allows its model catalog time to load.

- Agents include a purpose with every computer call. Device control history filters by controller, target and action type, with video previews and ordered input details.

- Message history adds an Automation message history group with Message rules, Scheduled tasks, Agent rules and Task replies in the same row. Select the leftmost label to return to the main tabs.

- The plugin catalog recovers from worker failures in the background and reopens the page when the user is still waiting.

## 0.15.123 - 2026-12-01

- Workbench (`io.rabiroute.manager.video` 0.2.73) groups canvas creation into eight node types. Edit text directly or use a language model with attachments. Media composers float beside their cards. Image and video settings can become workflow steps. Model Services (`io.rabiroute.manager.voice-assistant` 1.1.50) accepts media attachments alongside prompts.

## 0.15.121 - 2026-12-01

- Clarify delivery for agent implementation tasks. After relevant tests pass, apply and verify the local change, then commit the task diff, push to the configured Git upstream, and verify the remote commit.
- Inline rename focuses the active node input and selects its name on canvases with multiple nodes.
- Include the verified Workbench 0.2.68 package selection and migration path, and export the role language-style type through the Host API.

## 0.15.120 - 2026-12-01

- Updated io.rabiroute.manager.core (Core) to 0.1.47 so the merged model-service contract changes use a distinct version instead of conflicting with installed 0.1.46 packages.

- The voice assistant reads the primary display, uses the bound persona for desktop pet movement, and checks the original motion receipt.
- Regular Agent work uses the shared task delivery and its original receipt. Voice replies hide additional internal WorkBuddy tool markers.

## 0.15.119 - 2026-12-01

- Compact Voice Assistant message bubbles while keeping speech highlighting aligned. Hide internal WorkBuddy tool markup from streaming replies.
- Keep the original request identity for desktop pet actions, distinguish unconfirmed agent delivery, and provide repair details for invalid tool arguments.
- Wake the original Codex Desktop task after queueing a message and report verified activity from Desktop and task records.

## 0.15.118 - 2026-11-30

- Workbench text-only nodes can use chat APIs saved in Model Services. Each run checks the selected connection revision before sending its request.

- Workbench, Voice Assistant, and Model Services show the same authorized WorkBuddy catalog. Existing canvases retain their saved selections.

## 0.15.117 - 2026-11-30

- Fix incomplete WorkBuddy model lists during CLI initialization. Model Services, Voice Assistant, and Workbench share the authorized WorkBuddy catalog.
- Workbench audio nodes can use speech synthesis connections saved in Model Services.

## 0.15.116 - 2026-11-30

- Expression and voice shows the role's writing guidance and outbound checks. Open the full role Skill or expand a check to see the phrases it matches.

- Model Services caches the local CLI and model lists across Manager restarts. A CLI file change notification triggers a recheck and updates open Model Services pages.

- Windows control notices show the Agent name and icon with a visible Stop button. Control requests require an Agent type and session ID. Unresolved identities appear as Unknown Agent with a question mark.

- Browse desktop pet actions in a filterable card grid with names for preset actions. PNG animations show the duration of one playthrough and use a middle-frame cover. Click a card to play or stop its animation in place.

- Turning on Voice assistant on Rabi PC or Android also enables keyword standby. Android adds controls to stop current playback, send text, load older messages, and clear the shared conversation.

- NapCat initializes OneBot and WebUI APIs in stages. Manager reduces repeated compilation and route conflict checks. Plugin loading and initialization steps default to 60 seconds.

- Configure message endpoints and Agents directly under a role's Message connectors. The route picker, add and delete actions, and name field are gone. The Data upgrade dialog migrates roles with a single legacy route online and preserves their runtime IDs, session bindings, and logs. Confirmation also works over LAN HTTP.

- Unified search ranks results by topic and query intent. Relevant guidance comes first for procedure queries, and relevant records and receipts come first for history and status queries.

- Android persona chats show Sending, Received by host, and Delivered. The Primary Agent confirms receipt before Delivered appears, and reconnects check the original message receipt.

- The Android voice assistant can display and enlarge diagrams and charts in chat using the same canvas format as desktop and glasses.

- The Agent sessions list shows a spinner for running Codex sessions and restores the timestamp when the turn ends.

- The Role panel tab in Message history is now Plan approvals and feedback. It shows approval responses and other feedback sent to tasks.

- RabiLink phones can answer Agent questions. Tap an option to submit it immediately. Skip question and Send appear below the field for written answers. Answers and skips go back to the original session.

- Web shell updates can proceed after release metadata changes such as a version bump, and plugin pages can ship independently. Full Windows and Developer packages verify that they include the targets of older plugin configuration migrations.
- Manager and Peer LAN close and log failed upgraded HTTP connections while other connections continue serving.

- Adding a message endpoint or Agent opens its connection or setup dialog. Added connector cards have a single on/off switch. Turning it off preserves settings and session bindings.

- Android persona chats show online status, computer name, and work status below the persona name.

- Android conversation rows show the persona name and source computer on the first line and the latest message preview on the second.

- RabiLink mobile chat is built into each Route. Once the Primary Agent is configured, phone messages go directly to it without enabling a separate RabiLink endpoint.

- Deliveries to a bound DSH session look up its ID directly, reducing the wait before mobile messages are sent.

- Deliveries to bound Codex, WorkBuddy, DeviceAgent, Grok Bot, and peer sessions perform fewer metadata reads. Antigravity reads session metadata by ID. AstrBot reports acceptance from its session response, and committed delivery receipts remain readable while the owner is offline.

- The Rabi Desktop startup notification uses the Rabi icon and shows where to find the tray menu.
- The Windows tray tooltip shows active task sessions in local Codex Desktop and refreshes their current status on startup and reconnect.
- Windows startup uses a borderless splash. Light fills the RabiRoute logo as startup progresses, finishing when the Host is ready. The splash then closes automatically. Startup errors can be dismissed.

- Clarify the Windows installer download, Start menu shortcut, and tray steps in Getting Started. Document Windows source and Linux prerequisites separately, and align the Chinese, English, and Japanese entry points.

- Agent screen recordings can preserve original frames. Windows control notices and stop controls follow the active Agent session.
- Android slim 0.3.85-dev (88) and connector SDK 0.4.19. Added the iOS phone project.
- Plugin versions `io.rabiroute.agent.antigravity` 0.1.9, `io.rabiroute.agent.astrbot` 0.1.8, `io.rabiroute.agent.codex` 0.1.22, `io.rabiroute.agent.device-agent` 0.1.8, `io.rabiroute.agent.dsh` 0.1.16, `io.rabiroute.agent.grok-bot` 0.1.7, `io.rabiroute.agent.workbuddy` 0.1.19, `io.rabiroute.endpoint.napcat` 0.1.30, `io.rabiroute.endpoint.rabilink` 0.1.12, `io.rabiroute.manager.core` 0.1.46, `io.rabiroute.manager.diagnostics` 0.1.14, `io.rabiroute.manager.message-adapter-control` 0.1.15, `io.rabiroute.manager.persona` 0.1.74, `io.rabiroute.manager.route-control` 0.1.13, `io.rabiroute.manager.video` 0.2.63, `io.rabiroute.manager.voice-assistant` 1.1.43.

## 0.15.115 - 2026-11-30

- Workbench lists the models available to the local WorkBuddy account. Text-only nodes that explicitly select a model from the local catalog can use that account. File, shell, custom connection, and image tasks keep their existing authorization.

## 0.15.114 - 2026-11-30

- Voice Assistant can explicitly enable local WorkBuddy domestic conversation authorization. It checks the desktop account against the configured local authorization and uses the bundled WorkBuddy CLI with the account's available models.

## 0.15.113 - 2026-11-30

- Workbench nodes can declare `acceptExitCodes`. Some tools use a non-zero exit as "nothing more to do" — the revision-round scheduler returns 2 after queueing the next round. Those codes were always treated as failures; now a node can accept them, and anything undeclared stays strict.
- A workbench run can override canvas variables for that run alone. Sub-canvas nodes no longer rewrite the target canvas, so two editions can run in parallel and a canvas keeps its declared defaults.

## 0.15.112 - 2026-11-30

- When a local Codex is the primary Agent, model and reasoning effort now update with the session binding. Submitted deliveries keep the session, workspace and execution options they were accepted with, and later messages use the new settings without restarting the whole Gateway.
- Delivery replay reads the ledger line by line: the list keeps only the newest matches within the requested limit and reports damaged rows, and batch replay reads every original id from the same ledger. Long ledgers are no longer loaded whole into memory.
- Workbench image nodes can use text-to-image models provided by a local CLI (WorkBuddy, Codex) and draw the result straight onto the canvas. The model library lists each CLI's abilities and image models.
- Fixed an unhandled rejection left by the search budget timer when a lane won the race, which could take down the whole Manager process.
- A delivery now records the transport it selected and reuses that record when reconciling receipts instead of re-inferring from the current environment.
- The Web role catalog and Android conversation list sort roles by most recent activity. Android also counts messages saved on the phone and keeps pinned conversations first.
- Message history is next to Voice Assistant in the Android conversation list. All-day recording opens the selected persona's timeline of messages and screen captures. On-device capture opens capture controls and replay.
- Mobile Message history uses the PC's channel and conversation structure with task search, transcripts, and related tasks. Agent sessions groups Codex conversations by project and includes child agents.
- Channel tabs are grouped by Agent, persona, and endpoint. Narrow-screen transcripts hide the scope and channel controls to give messages more room. Conversation rows also use smaller avatars and tighter spacing.
- The Android bottom navigation uses smaller icons, labels, and spacing while keeping each tab at least 52dp tall.

- RabiLink for Android uses soft theme colors for incoming and outgoing bubbles. Consecutive bubbles from the same sender sit closer together with joined corners. Queued, sending, and failed messages display their own status apart from the group. Timestamps normally sit at the end of the group and follow the system clock format. Date separators mark day changes, and time separators mark same-day pauses of at least 30 minutes.
- Chat timestamps and time separators include the date for messages two or more calendar days old, with the year shown for dates outside the current year.
- Voice replies in chat show the message text and one control that reflects the playback state.

## 0.15.111 - 2026-11-30

- When WorkBuddy CLI reports missing conversation authorization, Voice Assistant identifies the CLI authorization failure without inferring that the desktop account has signed out.

## 0.15.110 - 2026-11-29

- Voice Assistant distinguishes required WorkBuddy sign-in, rejected authorization, and model catalog failures, with guidance to check the account in WorkBuddy. Live voice briefly retries from the same audio cursor when the microphone reader is busy and explains when the recording has expired.

## 0.15.109 - 2026-11-29

- Local CLI model catalog unified: the workbench and the voice assistant share one catalog and one usage store. The model library page gains a local CLI service group listing locally installed CLIs and their models; the workbench drops its standalone CLI settings page and the model service page now carries CLI and API catalogs together. The voice assistant reads Codex CLI models and reuses the same catalog cache at runtime; desktop-voice-service's WorkBuddy CLI supports catalog reads and declares Volcano voice types.
- Device control rows rebuilt: capability switches are grouped by operating system with a per-group enabled ratio and system icon; the settings panel distinguishes saving, readback pending, unsaved and confirmed states; unavailable features such as the gamepad or screen annotation are labelled instead of silently hidden.
- The WorkBuddy login hint now says to sign in to the official CodeBuddy on the machine running the model service.
- Unified search has a new `sessions` source: DSH Agent session titles, session IDs, workspaces and session modes are searchable. The source did not exist before. The DSH session listing operation only registered itself as a "list" action — it declared no `searchable` metadata and implemented no `searchLanes`, so searching "新闻池每小时增量采集" matched message history and memories but could never find the identically named scheduled-run session. A hit carries the native `sessionId` as its stable identity and points `handle.operationId` at `agent.providers.dsh.sessions.read`, so the session metadata can be read back directly.
- The DSH session catalog is cached stale-while-revalidate: a cached snapshot answers immediately and refreshes in the background, and only the first read or a snapshot older than five minutes waits on the owner. Measured here, one `session/list` round trip jitters between 0.8 s and 5.5 s; with the cache, consecutive searches settle around 15 ms, and even the read past the 10-second TTL dropped from 3 s to 152 ms.
- Fixed unscoped searches reporting the whole message source as `busy`. A default search issues one lane per role, and 25 roles filled the message-search pool (2 concurrent reads, 16 queued); reads beyond that were rejected outright, so "many roles" surfaced as "the message source is unavailable". The host now runs at most eight lanes concurrently and queues the rest inside the search; `budgetMs` still covers every lane.
- The persona Message history → Search API test dialog gained an Agent sessions source and a session kind, with Chinese, English and Japanese labels.

## 0.15.108 - 2026-11-28

- The parameter overlay left the canvas coordinate system and became a sibling of the workspace: it no longer inherits `pointer-events:none` (previously every input inside the panel was unclickable, so nothing could be typed) and no longer changes its font size or width when the canvas zooms.
- The overlay is positioned in screen coordinates: it prefers the space under the card, flips above it when that does not fit, and otherwise sits inside the viewport edge with its own scroll; it is clamped horizontally and always stays inside the workspace.
- The canvas dot texture is now fixed at a 78px pitch with 2px dots in screen space, so zooming no longer turns the dots into blocks; colours still come from the `--rr-grid-line` theme token.
- Card default size now matches the interaction prototype: 206×128 (was 380×144), with a 140×80 minimum.
- Double-clicking a card title renames it in place (Enter saves, Esc cancels, blur saves); double-clicking the card body still opens the content window. The whole card is draggable, so the redundant title-row drag handle is gone.
- Artifact and input badges show real type glyphs (text / image / video / audio) instead of one neutral dot. A declared-but-unrun node infers the type from its requirement path, and a material edge looks the type up on the producing node's declaration.
- Importing a workflow now keeps each node's operator note, visible as the first line when hovering a card.

## 0.15.106 - 2026-11-28

- Workbench keeps the full-screen canvas and the exit button. Cards show material types from declared paths, and the parameter panel adjusts when the canvas changes size.

## 0.15.105 - 2026-11-28

- The canvas fills the browser viewport and exits to the project's canvas list. Project and canvas lists align with the centered header. Canvases can be renamed in place, and the parameter panel uses its measured height to stay within the viewport.

## 0.15.103 - 2026-11-28

- Model Services centralizes API model connections. The voice assistant uses one searchable, two-level picker to choose a model. Existing provider settings and credentials remain available.

## 0.15.104 - 2026-11-28

- Model details in Model Services show usage for each connection or device. Token, cache, and credit figures come from provider reports, and speech duration is based on the serving device's records.

## 0.15.102 - 2026-11-28

- Canvas card size now matches the interaction prototype: 206×128 by default (was 380×144), 140×80 minimum, still draggable and saved with the canvas.
- Ports are 12px dots (were 22px labelled buttons) with a matching edge offset, so dense graphs no longer overlap.
- Double-clicking a card title opens the content window, the same entry as the toolbar's Edit button; the prototype treats this as the primary path and only the button existed before.
- Hovering a card shows the first line of its note plus type and gate, following the pointer.
- Import now keeps each source node's operator note: it used to stay inside `legacy`, where no canvas surface reads it, so it was effectively lost on import. The note is review context only and does not change what the node executes.

## 0.15.101 - 2026-11-28

- Fix window-list response validation in unified device control. The API passes through client-area dimensions from current connectors and accepts window lists from older connectors. Update the connector SDK to 0.4.18.
- Windows device control supports foreground activation, background capture and input, gamepads, capture on change, and screen recording. Observation and input indicators show the session name and clear at the end of the corresponding activity.
- Android adds direct screen viewing, touch input, one-shot location with optional Amap place names, and virtual displays on local or remote ADB bridges. Android 15 or later supports an independent controller when the system confirms the display association.
- Connector SDK 0.4.17, Android slim client 0.3.76-dev (79), full variant 0.3.6 (9).
- Plugin versions `io.rabiroute.agent.antigravity` 0.1.7, `io.rabiroute.agent.codex` 0.1.19, `io.rabiroute.agent.workbuddy` 0.1.17, `io.rabiroute.manager.core` 0.1.37, `io.rabiroute.manager.persona` 0.1.70, `io.rabiroute.manager.route-control` 0.1.12, `rabi-speech` 0.1.8.

- Add a dedicated Windows screen recorder to remote control. Agents can select the device, windows and schedule. The target displays the initiator and a stop button. Computer screenshots and new screen images in the message timeline preserve native resolution. Remove the legacy standalone recording page and startup capture restoration.

- The screenshot window now carries the RabiRoute brand icon, and “Send to” gains a three-stage Agent picker: choose the Agent, then the first row of its task list is “New session”, and picking it shows that Agent’s projects on the right so the session is created in that project with the screenshot as its first message. A new session has no ID yet, so an uncertain result only reports that the original delivery needs checking without resending.
- A role target now shows the persona name and avatar instead of the Route name and a generic folder icon; the first character of the name stands in when no avatar can be read.
- A new session's first message can now carry the screenshot: Codex and DSH use native image input, while WorkBuddy follows its existing convention of writing readable local image paths into the body for that session's Read tool. A missing image fails loudly instead of being dropped.

- Core plugin `io.rabiroute.manager.core` 0.1.36 and Rabi Agent 0.4.16 add `screen.wait`. The target Windows computer waits for a change in the previous screenshot area and returns a new image when it changes. The user retains mouse and keyboard access while it waits.

- RabiLink Recent tasks supports Simplified Chinese, English, and Japanese. Recognized task statuses and system messages in existing records follow the interface language.

## 0.15.100 - 2026-11-27

- Reworked workbench canvas interaction: every card exposes exactly one input and one output port (the former content / input / step pairs of six buttons are gone); a drop resolves to a control edge or a material edge from whether the source node declares artifacts. Control edges are solid grey, material edges dashed green, and a selected node highlights each kind separately. Each control edge shows a condition badge at its midpoint that toggles between "completed" and "success".
- The parameter panel left the card and became an independent canvas overlay (320px wide, at most 76vh tall, scrolling inside), so selecting a card no longer changes any card size. A floating toolbar appears above the selected card (text nodes also get font-size controls), and double-clicking opens a content window that edits the full text and writes it back to the node.
- Cards gained corner badges: input material at the lower left, artifacts at the lower right, each showing a count and type glyphs. The first artifact previews inside the card body (text with a fade, first frame for image and video, audio player); text is read through the run-scoped artifact endpoint, which re-checks ownership and hash.
- Node type and state are separated: `enabled: false` is expressed as a dashed border, reduced opacity and a struck-through title; a new `approval` attribute pauses a node at "waiting for confirmation" and continues from the next node once confirmed. The title row shows the "hard gate / needs confirmation / disabled" state badges. Human nodes support "mark done and continue", recording who confirmed, when, and which artifacts it relied on.
- Run feedback: log lines are typed per node (commands show the command, model nodes show the received materials and the generation call, completion names the artifacts), each line jumps back to its node, the list filters by all / failed / warning and scrolls to the first error. The first line states the topology size and how many nodes will be skipped as disabled, and lists the nodes that will stop for confirmation.
- The canvas list filters the current page as you type and only asks the server on Enter; draft and conflict notices collapse into one line; double-clicking empty canvas opens the add-node menu (text, image, video, audio, Agent, rehearsal stage, then fit to screen, paste, upload).
- Run records are traceable: the detail view expands the agentAdapter and threadId bound by that run's frozen graph, the node-level differences against the previous graph (added / removed / modified and the changed fields), and the artifact hash verification result; mismatched, missing or unrecorded files are listed separately.
- Concurrent writes on a network share: measured on SMB, an atomic replace never exposes a torn file, but concurrent renames return EPERM and read-modify-write loses updates. Atomic writes now retry EPERM/EACCES/EBUSY with backoff and then fail loudly instead of reporting success.

## 0.15.99 - 2026-11-27

- Consolidate installed plugin lifecycle and computer-control guidance: CAS selection of imported versions, preservation on failure, and restoration of original uninstalled instances and data. Computer-control search prioritizes execution and explains observation, batches, readback and human takeover.
- Synchronize Core 0.1.35 and SDK 0.4.15; Android source is unchanged and retains the verified 0.3.75-dev (78) installation.

- Release compact screenshot references and capture of the original observed region (Core 0.1.34, SDK 0.4.14). Android retains the verified 0.3.75-dev (78) build.
- Allow a transport-only host reconnect while terminals or tasks are busy, preserving the worker, native terminals and input sequence. Stopping, draining, updates and candidate transitions still prevent reconnection. Existing older launchers gain this behavior only after adoption through their normal lifecycle.

- Computer control with `input.perform` can reference the observed screenshot, map preview coordinates, and capture the same area at the end of the batch. The CLI, MCP and agent plugins share this contract.

## 0.15.98 - 2026-11-26

- Publish the unified device control and remote Agent session updates with Core 0.1.33, Persona 0.1.54, SDK 0.4.13 and the Android slim app 0.3.75-dev (78).
- Show the actual session name in screenshot notices, clear them automatically and decode Qt input as UTF-8 while keeping observation separate from mouse and keyboard control.

- RabiLink **Device control** no longer splits computers and phones behind two tabs: both share one list, and each row leads with a Windows, Mac, Linux, Android or iOS icon based on the reported system, keeping a generic computer or phone icon when nothing is reported. Search, type and online-state filters apply to both kinds, and a Home phone card now expands that phone's row directly.
- Message history **Agent sessions** now reads per node instead of the selected role: this PC, RabiLink remote PCs and remote Agent instances are all selectable with the same session list, search, project grouping, pagination, history, sub-Agents and sending. Remote reads and writes go through the owning computer's Manager; an offline node or failed read keeps local content and the real error (io.rabiroute.manager.persona 0.1.70).
- The Agent session list now puts devices in a top bar, keeps collapsible projects with session counts and latest times, shows only a title and time per session, marks the selected row with a leading accent bar, and adds empty states, loading skeletons, clear-search and tighter row heights.
- Remote persona reads now follow the real response for older PCs (io.rabiroute.manager.persona 0.1.70, io.rabiroute.manager.core 0.1.31): a source reachable through the account Relay is no longer marked "update required" just because its capability advert is old. The role list and source selector read first and report an upgrade only when the endpoint is genuinely missing (404/426).
- A structured Relay failure keeps its original `code` with one explanation line instead of a self-invented status table or a generic `Remote response unavailable.`
- Reads require the source Manager to be `live` with `healthy` / `degraded` state; `requiredReady` only reports whether declared capabilities are present and no longer blocks the read.

## 0.15.95 - 2026-11-26

- Message sources gain a `bot` type: when Grok Bot is itself the source, its name, Bot ID and session ID are shown while structured fields stay `grokBot`.
- Every message source can carry attribution: which persona it speaks for (name and ID), the authorizer (kind, name, ID) and the source configuration (automation rule, schedule, route, plan, Grok routine or manual, with config ID and schedule name/ID). Attribution is display and traceability only and never grants authority.
- Legacy envelope stripping now also recognizes the new Bot, persona, authorizer and source-configuration labels so source headers are not mistaken for content.
- Fix the plugin build order: plugin output regenerated by `build:plugins` never re-ran the Host API import rewrite, so NapCat and other packages kept `@rabiroute/host-api/*` specifiers into runtime and failed with `Package subpath './manager/...' is not defined by "exports"`. Plugin builds now rewrite to relative paths afterwards (283 imports in this pass).

## 0.15.94 - 2026-11-26

- Workbench canvas completes node capability definitions: asset, command, agent, human check and generate nodes carry icons, groups and fields. Node copy/paste keeps relative layout and either steps overlapping nodes aside or aligns them to the pointer.
- Agent node targets group by local CLI, connected local agents and other computers. Selecting a target binds the exact conversation, shows its real dialogue in the node panel and allows direct sending. Multi-turn iteration folds the node's own latest 20 turns into the brief; conversation targets keep their context with the original session.
- Groups can be arranged from the canvas: selecting a group offers grid, row and column layouts, clicking empty space clears the selection, and layout changes can be undone.
- Fix canvas draft pagination and node field display. CLI settings now use the shared agent picker and the old standalone CLI picker is removed; workbench canvas docs updated.

## 0.15.93 - 2026-11-25

- Keep shared computer-control and terminal dependencies in the core installation while the standalone Agent CLI stays optional. Match component files by exact path and verify startup and rollback with core and desktop only.

## 0.15.92 - 2026-11-25

- Preserve existing desktop settings, startup shortcuts and owned scheduled-task state on upgrades. Explicit changes retain their permission checks and transactional rollback.
- Integrate on-demand Hook context, shared role directories and batch persistence while preserving optional companion prompts and task identities.
- Include shared computer input, input settings and human takeover release in independently delivered connector 0.4.12; existing remote nodes are not changed automatically.
- Android 0.3.74-dev (77) combines real-time model selection, caches and shared PCM. Assistant background transcription preserves other recording tasks; keyword listening remains foreground-only.

## 0.15.91 - 2026-11-25

- Integrate expanded search, scroll pagination, QQ avatars, device controls and labels, page toolbars, model services and caches while retaining the adopted workbench performance and branding.
- Preserve cross-computer clock compatibility and legacy device labels; localize Agent connection messages in Chinese, English and Japanese.
- Android 0.3.73-dev (76) combines sign-in, legacy account recovery, chat and status, phone file operations and directory caching. Connector 0.4.11 receives the branding assets without automatically changing existing remote nodes.

## 0.15.90 - 2026-11-25

- io.rabiroute.agent.codex 0.1.18 and rabi-agent 0.4.10: select the existing Windows Desktop thread queue from verified official CLI capabilities when legacy IPC is unavailable. Persist one transport before enqueue; queue success or timeout stays unconfirmed until the original user input matches the exact delivery ID and body hash. Preserve legacy IPC, permissions and workspace checks without requeueing or starting another runtime.

## 0.15.89 - 2026-11-25

- Fix a voice timer error when starting or stopping recognition on Rokid glasses so the assistant returns to wake standby after 60 seconds of inactivity.

## 0.15.88 - 2026-11-25

- Preserve the quiet start of the first Android command when keyword wake falls back to local transcription. Retain up to four seconds of pre-roll and restore the usual short window after the first valid result.

## 0.15.87 - 2026-11-25

- Give plan history its own finite budget, verify shards and retain complete snapshots so history growth does not consume the ordinary plan and attachment budget; preserve original archive recovery and strict revision checks.
- Retain actual storage execution identity and settlement evidence, reject precommit capacity failures explicitly, and keep legacy receipts without proof uncertain without replaying the operation.

## 0.15.86 - 2026-11-25

- Retain the last 950 ms of wake audio and allow brief quiet pauses in Windows and Android keyword detection so a quiet wake word can hand off the beginning of the following command.

## 0.15.85 - 2026-11-25

- Keep admitted mobile speech streams on their declared request deadline so the ordinary 30-second body timer cannot disconnect them early.

## 0.15.84 - 2026-11-25

- Persona 0.1.47 adds source and receiving device selection to Agent rules and session delivery, preserving legacy device scopes and existing local settings and correcting project conditions, remote plan identity and original receipt reconciliation.

## 0.15.83 - 2026-11-25

- Forward the end of mobile streaming recognition so the assistant can return to standby after the final transcript and the existing idle timeout.

## 0.15.82 - 2026-11-25

- Fix Rokid voice standby after a native recognition no-match while preserving long utterances and manual stop.

## 0.15.81 - 2026-11-25

- The Rabi mobile voice assistant can play replies on the phone using the paired PC’s configured custom speech provider.

## 0.15.80 - 2026-11-24

- Unify TTS, ASR and workbench service scopes; default to enabled, preserve explicit opt-outs, apply scope changes on the same Relay connection and retain accepted-task readback and cleanup.

## 0.15.79 - 2026-11-24

- Windows Host switches independent tray packages, verifies generation and READY, and restores the previous tray on failure while Manager stays online.

## 0.15.98 - 2026-11-26

- Publish the unified device control and remote Agent session updates with Core 0.1.33, Persona 0.1.54, SDK 0.4.13 and the Android slim app 0.3.75-dev (78).
- Show the actual session name in screenshot notices, clear them automatically and decode Qt input as UTF-8 while keeping observation separate from mouse and keyboard control.

- Unified search (`GET /api/search`) keeps its defaults and parameter bounds in one declaration read by the manager parser, the `capabilities.defaults` response, the operation descriptions, the Message history → Search API test form and `scripts/lib/query-rabi-search.mjs`. The search test now rejects a numeric page size outside 1–200 before sending while leaving unparsable values to the server's real 400, and an explicit `budgetMs` in the script is no longer silently lowered below the budget this call can still afford.

- Message adapters (io.rabiroute.manager.message-adapter-control) 0.1.13 and Core (io.rabiroute.manager.core) 0.1.30 remove the Route enable switch: the message page header collapses into one row where the configuration name sits beside Channel check, Open route configuration and Delete, and the configuration-name label is removed. Routes no longer carry a disabled restriction, and legacy disabled values normalize to enabled on load and save.

- Persona (io.rabiroute.manager.persona) 0.1.49 restructures Expression and voice: voice profile status and delivery notes, the language-style guard Skill and speech wake keywords now share one main card and rule cards. The search API test reuses the shared search contract, rejecting a numeric page size outside the shared 1–200 bound before sending, and treats an expired cursor (409) as retryable with an error banner.

- Persona (io.rabiroute.manager.persona) 0.1.46 updates live position from new messages, capture events and Return to live, removing idle periodic refresh.

- Core (io.rabiroute.manager.core) 0.1.21 displays authorized devices as responsive cards and opens the exact computer control target by source.

- Persona (io.rabiroute.manager.persona) 0.1.45 adds recording preview, event list and multitrack timeline with date paging, source filters, zoom and return to live; retains the 0.1.44 tab toolbars.

- Route Control (io.rabiroute.manager.route-control) 0.1.8 declares toolbar page scopes; the Web shell renders plugin actions and preserves legacy packages.

- Persona (`io.rabiroute.manager.persona`) 0.1.44 places archive and role actions, skills, search and refresh alongside their tabs, with wrapping on narrow screens.

- Validate release versions by Host, plugin, Web and Android ownership; independent Web builds reuse packaged plugin assets and full builds finalize the complete bundle.

## 0.15.78 - 2026-11-24

- Group roles by computer and show the local computer first. Load remote summaries incrementally without blocking on slow or offline computers.
- Preserve source filters and pagination in the chat timeline, including redirects from existing recording links.
- Support single-character and duplicate account nicknames, with login-name fallback when cleared, while preserving account identity and matching the updated public Relay.

- Roles groups cards by computer. The local PC appears first, and remote role catalogs load independently in the background.

## 0.15.77 - 2026-11-24

- Adopt the role list, underline tabs and role timeline; improve speech status refresh, page loading, HTML share thumbnails, connector icons, pet frame caching and screenshot target selection.
- endpoint.rabilink 0.1.10; manager.core 0.1.18; manager.desktop 0.1.6; manager.html-shares 0.1.7; manager.message-adapter-control 0.1.12; manager.performance 0.1.11; manager.persona 0.1.70; manager.speech 0.1.14; manager.xiaomi-home 0.1.15.

- Roles displays unarchived roles from the selected PC, three cards per row on desktop. Linked routes show their message connectors as icons.

- QQ HTML shares include a thumbnail between the filename and link in one message.
- WebGUI loads and reuses route data where needed. Each tab shares one Manager event stream to reduce request queues when several pages are open.
- Desktop pets reuse artwork shared by multiple actions and mirror frames during painting, reducing repeated decoding and per-frame bitmap allocations.
- Type directly in the screenshot destination field to search. Hover over an Agent channel to open its chat list, then click a chat to select it.
- WebGUI settings save in the background. Automation and Agent rules update when confirmed in the editor. Cancelling discards those edits.
- Restore message triggers targeting DS Bot. Edit rules under Automation and open the role folder from Profile.
- Role panel message rules can be disabled or deleted. Reloads preserve the saved settings.

## 0.15.76 - 2026-11-24

- Preserve the first utterance on Android while live recognition connects. Audio is sent in order once the recognizer is ready, and unfinished speech can fall back to local PC transcription if streaming disconnects.

## 0.15.75 - 2026-11-24

- Accept WAV uploads for mobile transcription fallback. The endpoint reads the audio within its existing size limit before passing it to the PC recognizer.
- Keep the higher-energy channel from stereo microphones so wake detection and recognition can hear a transmitter assigned to the right channel.

## 0.15.74 - 2026-11-24

- Restore detection of local speech recognition on the PC for the Android assistant. Once the recognizer is ready, Android can send speech after the wake word to the PC for local transcription.

## 0.15.73 - 2026-11-23

- Use the existing local settings access check for Workbench CLI discovery. Preserve authenticated read-only access and verify that the original connection remains valid before returning the catalog.

## 0.15.72 - 2026-11-23

- Buffer Android wake audio by elapsed sample time. While local transcription checks the wake word, keep up to 35 seconds so a 48 kHz microphone does not truncate a longer first utterance.

## 0.15.71 - 2026-11-23

- Keep the speech buffered after the wake word for local transcription when Android capture runs at 48 kHz or another rate unsupported by 16 kHz streaming.
- Share a one-minute idle timer across desktop voice, Android and Rokid. Wait for capture, replies and playback to settle before returning to wake standby.

## 0.15.70 - 2026-11-23

- Persona 0.1.39 recovers original native receipts after unconfirmed WorkBuddy sends and manual status checks without resending uncertain messages. The selected package remains compatible with running Host 0.15.69.

## 0.15.69 - 2026-11-23

- Core 0.1.17 and Persona provide browser-local chat shortcut settings: Enter sends and Alt+Enter inserts a newline by default, preserving IME and repeated-key handling.
- Use cross-process role locks and isolated Hook read workers; verify 96 managed Hook sessions while preserving transactions and identity checks.
- Persona 0.1.38 fixes newest-page ordering and loads earlier messages at the top across chat histories. Agent Communication 0.1.12 updates the Hook read contract.

## 0.15.68 - 2026-11-23

- Retry timed-out role configuration reads once and reject capture and wake requests that select a retired companion device.
- Update recognition, wake and caption handling for the standalone web assistant, Android and Rokid.
- Let workbench nodes select an agent CLI and model. Only release cancelled workbench runs when the original delivery is proven unsent.
- Prompt sessions bound to a local persona to review relevant memories on ordinary turns.

## 0.15.67 - 2026-11-23

- NapCat 0.1.28 fixes the first sign-in response being discarded during settings initialization and stale reads after switching Routes. The card loads with the plugin entry, bounds status reads and retains an existing QR code. Native QQ sign-in errors are displayed without repeating sign-in actions or messages.


## 0.15.66 - 2026-11-23

- NapCat 0.1.27 distinguishes verified login expiry on the same instance, QQ permissions, OneBot authentication, and connection errors using stable diagnostic codes and recovery actions. Unknown login state remains a connection error. Timeouts retain an unknown delivery outcome.
- Preserve safe delivery diagnostics in Outbox historical receipts and the original delivery trace when Route output policy denies a send. Keep original IDs and idempotency state.

## 0.15.65 - 2026-11-23

- Restore mobile state, streaming and utterance recognition, and dictionary settings in io.rabiroute.manager.voice-assistant 1.1.23. Bump the desktop assistant to 0.2.4.
- Publish io.rabiroute.manager.speech 0.1.12 with the local wake keyword profile endpoint.

## 0.15.64 - 2026-11-21

- Local speech adds wake fallback, playback echo filtering, and a transcription dictionary. Desktop pets can display a separate transcription bubble.

## 0.15.63 - 2026-11-21

- Desktop pet size uses a 512-pixel canvas height in both the desktop menu and role settings. Existing sizes display as percentages of that reference.
- Decode desktop pet animations in the background, limit cached action frames, reuse sprite bounds, and support transparent WebP in animation packs.
- Plugin recovery reloads both the catalog and modules and offers a retry after a timeout.

## 0.15.62 - 2026-11-21

- Desktop pets rotate idle actions in normal mode. Persona-bound Codex sessions can trigger work animations and status bubbles, and the appearance settings expose click actions and work-state action pools.

## 0.15.61 - 2026-11-21

- Add mobile voice submission and late-loading local voice support, with updated phone and glasses interactions and tests.

## 0.15.60 - 2026-11-21

- Recover stale Windows persistence locks after PID reuse while preserving live and uncertain owners.

## 0.15.59 - 2026-11-21

- Recover voice conversation locks safely when Windows reuses a process ID, preserving history and the single-owner guarantee.

## 0.15.58 - 2026-11-21

- Improve workbench canvas pagination, thumbnails and large-project loading while preserving committed-canvas recovery.

## 0.15.57 - 2026-11-20

- Keep the role HTTP test runnable when the system reserves its default fixture port.
- Add a persistent voice-assistant switch and manual start; disabling it stops capture and keyword wake while glasses retain native voice entry.
- Retain workbench canvas interaction improvements and observe late receipts for timed-out Codex steer deliveries without resending.

## 0.15.56 - 2026-11-20

- WorkBuddy (io.rabiroute.agent.workbuddy) 0.1.16 unwraps native system reminders and the original user-query envelope before exact receipt recovery. Original delivery and task identities remain unchanged; reconciliation does not resend messages.
- Agent rules consume visible process messages from local Codex Desktop and DSH while retaining task-completion events. Original session, turn and message identities deduplicate delivery without replaying history or hidden reasoning.
- The DSH Hook accepts a live configurable Host path, discovers and verifies the same Manager on each call, and preserves the existing process, sessions and other plugins.
- Full Windows packages include the standard Web manifest and archive bound to the final backend. Short archive paths retain the complete Web and documentation snapshot for installation and rollback verification.
- Completion notifications can return to the original chat using the admitted delivery as proof of its Route, account, conversation and message. Local, LAN and matching-protocol Peer paths reject endpoint/account changes and turns without proven origins.
- Update the independent Persona, Codex, Agent Communication, Thread Control, Weixin and DSH Hook packages. Increment node SDK source to 0.4.9 so new native adapters and Hooks do not overwrite 0.4.8 assets; node adoption retains its separate publication flow.

## 0.15.55 - 2026-11-20

- Switch an existing Agent rule from the sidebar while retaining its name, destination and common conditions. Saving moves the rule; session restrictions must be selected for the new Agent. Persona 0.1.33 updates independently on the 0.15.54 full-application baseline.

## 0.15.54 - 2026-11-20

- Rename AgentHoot to Agent rules, with per-adapter previews, persistent names, selectable events, existing message destinations, and agent-type/task-name formatting controls. Message rules gain parameter help and local match previews.
- Unify direct and queued delivery for existing Codex, DSH and WorkBuddy chats while retaining frozen execution options and original receipts.
- Add account profile editing and in-window sign-in and registration, improve failure feedback and connection display, and show connector icons with existing message bindings.
- Install Manager, Persona and affected Agent plugins together while retaining roles, plans, accounts and node versions.

- Agent rules use a trigger checklist and reuse existing delivery targets for the role. The Agent type and task name can be included or hidden independently.

- The Agent rule preview lists supported Agents and shows their configuration status. Saved rule names appear on rule cards.

## 0.15.53 - 2026-11-20

- WorkBuddy (io.rabiroute.agent.workbuddy) 0.1.14 separates a prompt-free preflight timeout from a timeout after message dispatch. Preflight failure is definitively unsent and can resume under the original ID; errors after dispatch stay uncertain without automatic resend. The isolated build, 149 regressions and packaged connector acceptance passed. Production Rabi remains closed at the user's request; this version has not been formally adopted.

## 0.15.52 - 2026-11-20

- WorkBuddy (io.rabiroute.agent.workbuddy) 0.1.13 allows more time for desktop startup and reuses the original starting connector. Local users may explicitly opt into restarting their separately opened client; the default preserves it. Scheduled runs without a receiving session explain where to follow up, while original delivery IDs and uncertain receipts remain intact. Adopted independently on Host 0.15.50; no new full Host package is claimed.

## 0.15.51 - 2026-11-20

- WebGUI account login, registration, logout and avatar actions use the existing configurable 30-second response deadline, including response body reads. Errors or timeouts end loading and refresh account status without resending the submission. Delivered as a Web hot patch; the full Host package remains 0.15.50.

## 0.15.50 - 2026-11-20

- Refresh the complete runtime closures for Core 0.1.15, Xiaomi Home 0.1.14, Weixin 0.1.9, QQ Bot 0.1.8, and the RabiLink endpoint 0.1.9.

- Merge Workbench, speech and desktop pet updates on the same main branch. Persona 0.1.31 combines Agent rules and message endpoint settings; message adapter control 0.1.9 updates the rule entry. NapCat 0.1.26 retains published QR pairing and incorporates media read error classification fixes.

- Agent rules use the same cards and editor dialogs as message rules. Each Agent can have multiple event delivery, TTS announcement, and automatic follow-up rules.

- Message and Agent endpoints share the same card layout. Connected endpoints can be disconnected from their cards, and a dropped message connection shows an issue. Agent settings open from the gear, and the primary Agent is selected separately.

- Show cards for added message endpoints and list the others under Add message endpoint. Connect opens sign-in or setup, and the gear opens automation settings. Official QQ Bot supports choosing a bot after scanning with mobile QQ and also supports manual credentials.

- Start with QR pairing for NapCat QQ, QQ Bot, WeCom, Feishu, and Xiaomi Home. NapCat QQ has tabs for saved accounts and password sign-in. QQ Bot, WeCom, and Feishu have a manual credentials tab. Feishu authorization is followed by HTTPS event callback setup.

## 0.15.49 - 2026-11-20

- Clear stale workbench waiting states and fail invalid agent results instead of holding a run indefinitely.

## 0.15.48 - 2026-11-20

- Open workbench artifacts from their run nodes and report missing DSH sessions accurately while preserving unconfirmed deliveries.

## 0.15.47 - 2026-11-20

- Summarize workbench run warnings, preserve canvas and run evidence, and fix downloads with non-ASCII filenames and Markdown previews.

## 0.15.46 - 2026-11-20

- RabiSpeech discovers FireRed ASR from the managed installation record and actual weights while preserving the default model and manual configuration.

- Add Workbench canvas previews, input links, node resizing and run feedback while preserving existing canvases and history.

- Desktop pets have separate switches for random idle actions and automatic rest. Right-click to rest or wake the pet immediately. Dragging wakes the pet, and regular animations hold their first frame during the fade.

## 0.15.45 - 2026-11-20

- Preserve route-change and cancellation errors during NapCat media and protected resource reads.

- Integrate Workbench 0.2.12 canvas and list improvements, and upgrade voice assistant and speech management plugins for wake detection, streaming handoff, and failure fallback.

## 0.15.44 - 2026-11-19

- Merge the official QQ Bot Route configuration fix so the account, callback port, transport and intents reach the existing Gateway configuration entry, retaining the 0.15.43 public Relay migration fix.

## 0.15.43 - 2026-11-19

- Fix migration order for multiple public Relay Caddy routes on Windows PowerShell 5.1 by replacing offsets from last to first, preserving custom routes; add a regression using the actual PowerShell runtime.

## 0.15.42 - 2026-11-19

- `io.rabiroute.manager.performance 0.1.10` updates the Host WebGUI authorization export closure while retaining performance collection behavior.

- Authorized LAN WebGUI pages can open account login and registration using existing browser authentication and same-origin validation. The sidebar account entry and RabiLink list refresh preserve the current device display.
- Core `io.rabiroute.manager.core 0.1.14` provides the updated RabiLink page. Host and Relay avatar endpoints are published separately, with server support reflected by actual responses.

## 0.15.41 - 2026-11-19

- `io.rabiroute.agent.workbuddy 0.1.12` waits for the original native conversation after a cold start, then continues it with exact session and workspace checks while preserving delivery IDs, receipts and steering semantics.

- NapCat 0.1.20 extends fixed native actions, source-bound file streams and WebUI management operations. Send variants retain the original Outbox and receipts. A local protector seals request-event flags and internal file provenance, while public resources contain reviewed content.
- Host API 1.17.0 and plugin SDK 1.6.0 expose existing upload/plan attachment leases and protected resources. Native acknowledgement-only actions return acknowledged with platform visibility recorded separately.
- WorkBuddy 0.1.11 resolves its connector from the actual plugin entry, accepts the packaged Runtime executable and decodes native guidance receipt content blocks. Original intent IDs and uncertain receipts remain intact.
- Windows installation verifies normal fenced shutdown using the original generation process IDs, creation times and Host lineage. Retain the pre-quit generation recheck and skip identical rollback writes. Local plugin versions advance with their shared SDK closure; remote nodes retain their original maintenance owners.

## 0.15.40 - 2026-11-19

- Verify fenced Host shutdown using retained generation process handles and avoid redundant writes when rollback files already match their backups.

## 0.15.39 - 2026-11-19

- Observe the compiled WebRTC channel-open timeout immediately while preserving caller errors and joining accepted signaling work. Core 0.1.12 restores existing terminal read views after Manager generation changes while retaining the original process, input sequence and output-gap evidence. Plugin instance reads expose the active package hash and activation ID for adoption verification.

## 0.15.38 - 2026-11-19

- Desktop Assistant 0.2.3 includes the updated execution detail presentation.
- Integrate remote voice, workbench, desktop and Codex updates with the frozen local features on the same main branch. Codex 0.1.12, Video 0.2.8 and Voice Assistant 1.1.15.

## 0.15.37 - 2026-11-19

- New plan-history writes include shard size and digest verification. Resume incomplete feedback through its original transaction, isolate damaged plans, and retain legacy data and cache-refresh compatibility.

- WorkBuddy 0.1.10 adds ordinary-chat guidance, connector cold start and original-ID continuation. WebChat input, attachments and prompt injection retain original tasks and receipts. Markdown and code wrap within narrow layouts.
- Validate installer components against built-in release rules and required files, with multiple archives supported on Windows PowerShell 5.1. Gateway readback includes the executing process, generation, package digest and activation identity.
- Keep missing send records uncertain to prevent automatic replay of possibly delivered content.
- Update Host API to 1.16.0 and plugin SDK to 1.5.0. Locally repackaged SDK consumers receive independent version increments. Remote node SDKs remain with their original maintenance tasks.

| Plugin | Version |
| --- | --- |
| `io.rabiroute.manager.video` | 0.2.6 |
| `io.rabiroute.manager.core` | 0.1.11 |
| `io.rabiroute.manager.persona` | 0.1.26 |
| `io.rabiroute.manager.speech` | 0.1.8 |
| `io.rabiroute.manager.performance` | 0.1.8 |
| `io.rabiroute.manager.bilibili-history` | 0.1.4 |
| `io.rabiroute.manager.route-control` | 0.1.6 |
| `io.rabiroute.manager.agent-state-control` | 0.1.5 |
| `io.rabiroute.manager.gateway-runtime` | 0.1.5 |
| `io.rabiroute.manager.rabilink-relay` | 0.1.5 |
| `io.rabiroute.manager.html-shares` | 0.1.4 |
| `io.rabiroute.manager.wearable-companion` | 0.1.4 |
| `io.rabiroute.manager.memory-consolidation` | 0.1.4 |
| `io.rabiroute.manager.message-processing-control` | 0.1.5 |
| `io.rabiroute.manager.message-processing-automation` | 0.1.4 |
| `io.rabiroute.manager.plan-feedback-delivery` | 0.1.4 |
| `io.rabiroute.manager.message-adapter-control` | 0.1.4 |
| `io.rabiroute.manager.agent-adapter-catalog` | 0.1.5 |
| `io.rabiroute.manager.agent-communication` | 0.1.8 |
| `io.rabiroute.manager.agent-thread-control` | 0.1.9 |
| `io.rabiroute.manager.remote-agent` | 0.1.5 |
| `io.rabiroute.manager.diagnostics` | 0.1.12 |
| `io.rabiroute.manager.desktop` | 0.1.4 |
| `io.rabiroute.manager.desktop-pet` | 0.1.4 |
| `io.rabiroute.manager.yeyu-gamer` | 0.1.4 |
| `io.rabiroute.manager.xiaomi-home` | 0.1.10 |
| `io.rabiroute.endpoint.napcat` | 0.1.19 |
| `io.rabiroute.endpoint.heartbeat` | 0.1.6 |
| `io.rabiroute.endpoint.wecom` | 0.1.5 |
| `io.rabiroute.endpoint.weixin` | 0.1.6 |
| `io.rabiroute.endpoint.feishu` | 0.1.6 |
| `io.rabiroute.endpoint.qqbot` | 0.1.1 |
| `io.rabiroute.endpoint.webhook` | 0.1.4 |
| `io.rabiroute.endpoint.speech` | 0.1.4 |
| `io.rabiroute.endpoint.rabilink` | 0.1.6 |
| `io.rabiroute.agent.codex` | 0.1.11 |
| `io.rabiroute.agent.copilot-cli` | 0.1.4 |
| `io.rabiroute.agent.marvis` | 0.1.4 |
| `io.rabiroute.agent.astrbot` | 0.1.5 |
| `io.rabiroute.agent.dsh` | 0.1.8 |
| `io.rabiroute.agent.workbuddy` | 0.1.10 |
| `io.rabiroute.agent.antigravity` | 0.1.4 |
| `io.rabiroute.agent.device-agent` | 0.1.5 |
| `io.rabiroute.agent.grok-bot` | 0.1.4 |
| `io.rabiroute.manager.voice-assistant` | 1.1.14 |

- Message endpoint plugins can register formats with the unified send API. NapCat text forwards and Official QQ Bot source replies use the existing policies and receipts. DSH message-processing bindings can hand over within the current Gateway. When shared Route fields require a process switch, the activation receipt names them.

- RabiLink hosts can register and sign in. Hosts on the same server and account appear under **My devices** automatically. Older hosts owned by the account remain reachable over the relay, and device-bound credentials support migration. Existing application connections remain compatible.

- WeChat Bot uses Tencent iLink for owner and invitation binding, verification PINs, sign-out, inbound voice, video and files, native MP4 output, and typing status.

- Rabi Node 0.4.8 supports connecting one computer to multiple hosts. Each instance has independent configuration, credentials, and login startup. Windows shows one tray icon per instance. The Remote Agent tab is now Node management.

- Add the experimental Official QQ Bot endpoint with Webhook and WebSocket transport, direct messages, group and channel messages, channel DMs and platform events. Its operation catalog covers proactive messages, rich media, streaming and administration.

- Selecting the primary persona as an automation destination shows the Agent type and bound session task name for each applicable route.

- Add all-day recording items by type. Recording and automation share an event catalog: recordings can include message sources, and message rules can trigger on capture events.

- Message rules use editable lists for trigger scenarios and restrictions, including existing selections and saved restrictions.

- Adding a message rule or scheduled task offers template or manual creation. Choose Create to add the previewed rule to the list. Choose Notify Agent, Run script, or a delivery template under Type, and save the message text and trigger type as a custom template for the role.

## 0.15.37 - 2026-11-18

- Fix a possible unhandled error when a Volcano speech stream closes and avoid mistaking a brief audio burst for sustained backlog; allow one model decision-format correction while retaining completed tool receipts.
- Improve desktop-pet bubbles and assistant message motion, and fix random-port compatibility in message endpoint and HTTP regression tests.
- Update Workbench to 0.2.7 with draggable node bodies and let local Windows Codex tasks resolve the selected workspace through Desktop in its original sign-in context.
- Resolve host API aliases from frozen source inputs when building Agent workers in an independent directory.

## 0.15.36 - 2026-11-18

- NapCat plugin `io.rabiroute.endpoint.napcat` 0.1.18 sets or clears the complete mirror prefix through a fixed contract, retaining selected-instance/account checks and original-ID receipts. Sensitive path, query and user information stays in configuration request memory; audit and results retain digests and limited metadata. The preference affects native process memory only.

- WorkBuddy 0.1.9 supports guidance for the ordinary conversation active at dispatch, with frozen execution options and original-ID recovery boundaries; thread-control 0.1.8 exposes the matching contract. File-delivery verification now aligns the later message-length annotation with its original historical result. Host updates retain independently installed package bytes, while imports validate same-version conflicts across every source root.

## 0.15.35 - 2026-11-18

- NapCat 0.1.17 reads files from exact messages or native group-file references, repairs native UUID resolution in the existing attachment entry, and adds cancellable, bounded streaming SHA-256 verification. Source-bound byte views retain their distinct contract and original send receipts remain intact.

## 0.15.34 - 2026-11-18

- NapCat 0.1.16 adds four restricted Ark card read views with handler-based action classification, plus WebUI queries for native/current-account configuration, font availability and mirror metadata.

## 0.15.33 - 2026-11-18

- Add 19 explicitly limited NapCat query views, separating handler metadata, example profiles, diagnostics and credential summaries while keeping secret values in request memory and declaring unverified full-result boundaries. Also add 16 protected WebUI management operations (14 reads and 2 preference writes) and original receipt queries, preserving initialization and native-account boundaries.

## 0.15.32 - 2026-11-18

- Add versioned NapCat operation and event contracts, 87 fixed actions, 17 protected WebUI reads, exact-account checks and original-ledger idempotency receipts, with per-item compatibility and outstanding execution boundaries.

## 0.15.31 - 2026-11-18

- Upgrade WorkBuddy to 0.1.8 and create ordinary desktop chats through the managed thread API, reconciling repeated requests with the original intent and native receipt.
- Verify the complete workspace path before entering the first message and recheck selection at intent persistence and submission to prevent delivery to a same-named directory.

## 0.15.30 - 2026-11-18

- Redact multiline environment references and match longer credentials first to prevent line and prefix fragments from leaking into logs.
- Update the Workbench plugin to 0.2.5 with port connections, cycle checks, stage groups, automatic layout, typed parameters and paginated canvas lists while preserving drafts across conflicts and navigation. Migrate recognized older instances without changing saved settings, grants or disabled state; leave unrecognized versions unchanged.
- Preserve task briefs, input producers, soft and hard gates, and parameters during workflow import, validate material paths and hashes, and support dated local roots and controlled threshold updates.
- Trigger independent edition canvases with durable idempotent receipts and bounded execution. Agent completion uses original request receipts and Manager events, with independent artifact validation.
- Preserve legacy routes and media APIs. Private workflows, execution bindings and artifacts remain outside source publication; formal imports, scheduling handoff and real-edition acceptance are separate steps.

## 0.15.29 - 2026-11-17

- Allow voice-assistant initialization in isolated read-only environments while still blocking business writes, deliveries and audio device startup; preserve normal-mode authorization and invocation contracts.
- Update the voice-assistant plugin to 1.1.13 while preserving existing instance settings and grants.
- Use browser-safe temporary ports for identity-reset and role-management tests without changing their assertions.


## 0.15.28 - 2026-11-17

- Migrate saved voice-assistant instances to 1.1.12 while preserving identity, enabled state, configuration and grants.
- Add a Xiaomi account tab that reuses the existing protected cloud session and update the plugin to 0.1.9.
- Audit NapCat reply-image writes without private content and update the plugin to 0.1.13.
- Use browser-safe local ports for stream and LAN-agent tests, cover blocked-port retry and cleanup, and align AgentPacket tests with the upstream conditional-read contract.

## 0.15.27 - 2026-11-17

- New elevated Host tasks explicitly use Windows task priority `4`, avoiding the default low I/O and memory priorities intended for background work. Existing tasks are repaired through their Windows permission boundary and verified at startup.
- `io.rabiroute.endpoint.napcat 0.1.12` validates quoted file messages through the current exact platform source, retains image-description review, and rechecks source bindings at every send boundary after asynchronous preparation.
- `io.rabiroute.agent.codex 0.1.10` separates root chats and working child agents using native relationships, reads latest visible-message previews and retains exact child-session queries.
- `io.rabiroute.agent.workbuddy 0.1.6` is formally adopted; a new original-task message and formal reply pass. Delivery now uses the exact-ID native reply entry, retaining native queue and permission handling and retiring generic runs sending/polling. HTTP 200 acknowledges admission or queueing only. Automatic authentication, queries and native history remain; old unknown receipts are unchanged and never automatically resent. Actual approvals, image reading, desktop live rendering, other-target integration and creation/initialization/task migration remain unverified.
- `io.rabiroute.manager.persona 0.1.70` renders task lists before DSH and WorkBuddy previews, fills previews progressively with four bounded workers, cancels stale requests and continues preview reads when loading more fails.
- Unify plugin operation/data-source discovery, expose role Skills and real handles, retain message continuations across appends, and bind catalog subscriptions before publication. Independently versioned plugins: `io.rabiroute.agent.device-agent 0.1.4`、`io.rabiroute.manager.agent-adapter-catalog 0.1.4`、`io.rabiroute.manager.agent-communication 0.1.7`、`io.rabiroute.manager.agent-state-control 0.1.4`、`io.rabiroute.manager.agent-thread-control 0.1.7`、`io.rabiroute.manager.core 0.1.10`、`io.rabiroute.manager.gateway-runtime 0.1.4`、`io.rabiroute.manager.performance 0.1.7`、`io.rabiroute.manager.rabilink-relay 0.1.4`、`io.rabiroute.manager.remote-agent 0.1.4`、`io.rabiroute.manager.speech 0.1.7`、`io.rabiroute.manager.video 0.2.4`、`io.rabiroute.manager.xiaomi-home 0.1.8`.


## 0.15.26 - 2026-11-17

- Remove the push-tag trigger from the Windows release workflow; publication now requires an explicit dispatch. GitHub still emits a push event for the tag created by `gh release create --target`, so a duplicate build started after the release was published and would have overwritten the verified uploaded assets with CI output once its test gate passed.

## 0.15.25 - 2026-11-17

- Read Host control requests before collecting caller metadata for mutations. Timeouts, access failures and invalid protocol responses report an unknown state while mutation authorization and auditing stay intact.
- `io.rabiroute.agent.codex 0.1.9` filters internal Guardian approval children before pagination while retaining exact-ID reads.
- `io.rabiroute.manager.persona 0.1.70` aligns channel actions with the tabs and adds collapsible project groups with a persistent flat-view preference.
- `io.rabiroute.manager.persona 0.1.70` adds a fixed search form with results, source-status and request/response tabs, caller and scope selection, advanced JSON, detail and copy actions, cursor pagination, expandable text and retained results after failed searches.
- `io.rabiroute.manager.performance 0.1.6`, `io.rabiroute.manager.video 0.2.3` and `io.rabiroute.manager.voice-assistant 1.1.12` share theme colors and measured page-header layout.


- Unify the WebGUI sidebar and in-content page header: move role/computer selection to the sidebar, group navigation and remove the fixed top bar while preserving plugin actions and page controls.
- Share typography, weights, geometry and interaction motion; add local save feedback, loading skeletons and reduced-motion support. Message history and the voice assistant use the measured page-header height.
- Make the media workbench and performance pages follow light, dark and custom semantic palettes, removing forced dark mode and unrelated decorative headings.

- Pass configuration snapshots to Agent scan workers, fixing structured-clone failures caused by live process handles and callbacks.

## 0.15.24 - 2026-11-17

- Add a shared 16:9 assistant canvas for charts, text and diagrams, with temporary and persistent lifecycles.
- Integrate the canvas with Web, desktop captions and AIUI glasses while preserving conversation snapshots and role isolation.
- Generate desktop canvas resources during plugin builds and use isolated local HTTP clients for device API regression fixtures.
- Wait for both Job-tree completion and child close in the Windows process regression to avoid an exit-status race.

## 0.15.23 - 2026-11-17

- Run speech playback alongside tool execution, show tool steps and results, and explain unresolved work naturally when a turn reaches its limits.
- Display configurable desktop-pet bubbles for spoken sentences and prevent normal recognition batches from being mistaken for a backlog.
- Fix standalone desktop assistant builds for import-only voice packages and UNC paths.
- Align speech authority coverage with the separate computer-control and connection-revocation contracts, retaining in-flight fencing for global closure and re-enrollment.
- Use the unpooled local test client for unified-search HTTP fixtures while retaining the original behavior assertions.

## 0.15.22 - 2026-11-17

- Advance the plugin SDK to `1.4.2`. Native packages retain the public workbench definition required at runtime, restoring workbench activation in complete releases and adding a packaged import regression outside the source tree.

## 0.15.21 - 2026-11-17

- Advance `io.rabiroute.manager.video` to `0.2.2`, merging workbench response discovery and the project serial-queue fix while retaining cancellation, draft and log-pagination fixes.
- Describe workbench response contracts and verify the real queue and connection revocation behavior.

## 0.15.20 - 2026-11-17

- Add independent workbench canvases, execution and artifacts with migration recovery and existing Agent session bridging.
- Advance `io.rabiroute.manager.video` to `0.2.1`. Cancellation stops prepared nodes before dispatch while retaining original receipts and resource locks for submitted external work. New runs recheck request access before durable acceptance.
- Workbench saves, exports and node changes retain parameter drafts, variables and layout. Canvas and run-history pagination retain loaded entries, and logs provide controls to continue reading or return to the beginning.

## 0.15.19 - 2026-11-17

- Merge Agent call history and search updates while retaining candidate verification dependencies and the NapCat test fixture.

## 0.15.18 - 2026-11-17

- Advance the plugin SDK to `1.4.1`. Windows Web builds retry temporary directory-sharing failures within a fixed budget and restore the previous complete output if publication still fails.
- Declare the existing local voice packages as development-test dependencies. Advance `io.rabiroute.manager.voice-assistant` to `1.1.11` and the shared voice library to `0.3.2`, pinning ws to `8.23.0` for the disclosed memory-exhaustion fixes.
- Advance `io.rabiroute.manager.persona` to `0.1.21`. Message history runs from oldest to newest with the latest messages at the bottom. Session lists, messages and details use separate thin internal scrollbars.
- Shared chat scroll state preserves the reading anchor when loading older messages and follows the bottom for initial reads and new messages. A disposable ResizeObserver handles virtual-row size changes while preserving the view when reading earlier messages.
- Align QQ, task, Agent, role-panel and system-message entry points while retaining native cursors, cancellation and session bindings.
- Provide a synthetic launch command for NapCat discovery tests while retaining owner and asynchronous-read assertions.

## 0.15.17 - 2026-11-17

- Fix incomplete frozen module dependencies in developer Web candidate verification and verify their hashes.

- Isolated publication verification copies the built owner and its relative dependency closure, fingerprints every included module, and fixes missing-module failures for Web candidates.
- Persona pages wrap within the available narrow-screen width. Terminal admission failures remove newly created empty sessions. Backend regression runs resolve shared Web aliases and update historical protocol and explicit-setting fixtures while retaining real credential-revocation and in-flight result protection.
- Agent call history persists CLI, MCP, HTTP and SDK observations with original call identities, deduplication and pending-write state. Diagnostics separates runtime logs, calls and performance, loading bodies on demand. Submitted filters remain stable during event refresh and pagination.
- Search API testing supports the persona and its bound primary Agent, editable parameters, coverage and raw responses. Session history retains native pagination and cancels read-only work when the client disconnects. Sends and uncertain receipts retain their original IDs.
- Plugin versions are `io.rabiroute.agent.codex` `0.1.8`, `io.rabiroute.agent.dsh` `0.1.7`, `io.rabiroute.manager.agent-thread-control` `0.1.6`, `io.rabiroute.manager.diagnostics` `0.1.11`, `io.rabiroute.manager.performance` `0.1.5` and `io.rabiroute.manager.persona` `0.1.19`.
- Advance the standalone Agent package to `0.4.7` and the MCP package to `0.2.6`, synchronizing their lockfiles. CLI/MCP observation outboxes clear entries after durable acknowledgement.
- Consolidate Agent search, call history, message assembly, delivery envelope and session terminology documents, preserving their implementation-stage statements and generic public example workspaces.

- Persona message history gains an Agent sessions tab with second-level tabs for configured local and remote Agents, session search, pagination and native history reads. Codex and DSH retain their original cursors. The conversation displays user inputs and final replies.

## Workflow update - 2026-11-16

- Task retrieval in Rabi-connected workspaces completes at least one `/api/search`, reads contents, coverage and real entries, then chooses detail queries, keyword changes or local search. Known files, previous standards and direct collaboration follow the same sequence. When Rabi is unavailable, record the actual error before falling back.
- The search Skill summary and invocation prompt use the unified entry and explicitly read `label`, `excerpt` and `handle`, querying all roles and sources by default.
## 0.15.16 - 2026-11-17

- Cover Xiaomi latest-recording discovery and distinguish work switches from credential revocation in native read tests.

## 0.15.15 - 2026-11-16

- Update lifecycle test fixtures for current persona and core services while preserving cleanup error and drain checks.

## 0.15.14 - 2026-11-16

- Update the MCP Hono transitive dependencies to resolve production audit findings; align Xiaomi authority and delivery receipt tests with connection revocation and no-replay contracts.

## 0.15.13 - 2026-11-16

- Fix isolated Host acceptance when the install root has a trailing separator, so Manager and Tray use the same candidate scope, and migrate existing published NapCat package selections.

## 0.15.12 - 2026-11-16

- Advance `@rabilink/desktop-assistant` to `0.2.2` to version the merged diagnostic-sample and runtime changes as an independent application.

- Read speech message delivery receipts asynchronously in one batch per request, preserving latest historical receipts and existing authorization without repeated scans blocking the Manager, and migrate previously published voice assistant package selections.

## 0.15.11 - 2026-11-16

- Align YeYu and QQ test fixtures with explicit synthetic endpoints, independent authenticated connections across the computer-work switch, the current NapCat host capability and attachment metadata path, and bounded readiness of asynchronously loaded required plugins.

## 0.15.10 - 2026-11-16

- Upgrade the voice assistant plugin to 1.1.10: unify conversation avatars, names, bubbles and timestamps while preserving message and speech state, and scope resource credentials to Manager URLs.

## 0.15.9 - 2026-11-16

- Add an isolated temporary Host acceptance entry with separate control pipes, a read-only Manager lock and sanitized child environments while retaining the formal singleton and data; normalize a machine-specific user path in the workbench design document.

## 0.15.8 - 2026-11-16

- Correct native-listener test fixture identities and ports, cover matching local identities across Gateway owners, and align listener-name documentation.

## 0.15.7 - 2026-11-16

- Advance the voice assistant plugin to 1.1.9: bundle a licensed public Mandarin recognition sample without system speech; keep model and TTS checks independent when recognition fails and mark the voice chain untested.

## 0.15.6 - 2026-11-16

- `io.rabiroute.endpoint.napcat` advances to `0.1.11`. When an expired short-ID history anchor returns retcode 200, one bounded recent page in the same conversation can recover the exact message. Original ID/target checks and deadlines remain, with no added recovery read after transport failure or cancellation.

- Persona message history adds Search API test beside Refresh channels. The dialog uses the persona or its configured primary Agent session, accepts editable parameters and shows the actual request, full response, coverage gaps and call handles. Persona advances to 0.1.17.

- Reserve response delivery and body-reading time in the unified-search helper so a slow source exhausting its budget preserves results from other sources.
- Ranked unified-message search evaluates the full-text candidate set once, eliminating repeated per-document full-text lookups for common terms while preserving write-order queries for ordinary timelines.
- Include the version metadata required to start the MCP server in Windows runtime packages.
- Capture requests, responses and final results from the unified CLI entry alongside the existing CLI entry.
- Local MCP and CLI share asynchronous discovery and verified Manager metadata, avoiding connection failures caused by empty synchronous Windows Host output.

- The Runtime logs tab shows current Route logs and refresh. Connection/status cards, manual triggers and Route controls are removed from this tab with their page logic. Diagnostics advances to 0.1.10.

- Performance monitor is available as a Logs & diagnostics tab with one sidebar entry. Existing `/performance` bookmarks share the original performance page, and tab changes preserve settings drafts. Diagnostics advances to 0.1.9 and performance to 0.1.5.

- Synchronize the generated Agent capability catalog with the desktop voice assistant so clean builds match tracked source.

## 0.15.5 - 2026-11-16

- Integrate single-pass Markdown browser-profile cleanup with the desktop voice assistant and test-fixture changes; wait for the owned browser to exit before cleanup and retain ownership checks, original errors, and both version records.

## 0.15.4 - 2026-11-16

- Updated io.rabiroute.manager.persona to 0.1.16. Initial history, pagination and automatic updates use saved names and summaries, with live task metadata on manual refresh. The first event connection reuses the initial read to reduce duplicate requests.


- Logs & diagnostics adds Runtime diagnostics and Call history tabs. Manager HTTP, Rabi MCP and CLI capture requests, responses and final tool results, with session/source/operation/status/time filters, stage downloads, live updates and capture settings. Payloads are redacted before persistence, with target-scoped client outboxes for offline observations. Diagnostics plugin advances to 0.1.8.

- Generate the desktop assistant recognition-check sample using system speech; keep public test fixtures and the shared PCM generator in test directories while private runtime data remains ignored.
- Add React dependencies required by the Web build; retain reads and receipt reconciliation when an MCP write outcome is uncertain to avoid repeated dispatch.
- Cover Xiaomi Home recording operations and QQ merged-forward registrations against their existing contracts and connection permissions.
- Clean temporary Markdown browser profiles in one pass. Locked files retain their original error, avoiding recursive retry amplification that can starve Manager page and asset reads. Existing temporary-directory ownership checks remain enforced.

## 0.15.3 - 2026-11-15

- Advance io.rabiroute.manager.voice-assistant to 1.0.2 with owned English and Japanese translation registration and disposal. Complete translations for computer-control settings and new phone recording status messages.
- Integrate upstream dynamic listener ports, the desktop voice assistant and recording-page changes. Explicit configured ports retain their values. New listeners without a configured port use system allocation and publish the actual address through their existing owner.
- Windows Host advances a generation after the original Manager, Tray and Job have actually exited. Unconfirmed exits retain the original cleanup owner and request record. The Host version advances to 0.15.3.
- Give changed existing packages distinct versions and synchronize the desktop profile. The affected versions are io.rabiroute.agent.astrbot 0.1.4, io.rabiroute.agent.dsh 0.1.6, io.rabiroute.endpoint.feishu 0.1.5, io.rabiroute.endpoint.napcat 0.1.9, io.rabiroute.endpoint.rabilink 0.1.5, io.rabiroute.manager.core 0.1.9, io.rabiroute.manager.diagnostics 0.1.7, io.rabiroute.manager.persona 0.1.70, io.rabiroute.manager.route-control 0.1.5 and io.rabiroute.manager.speech 0.1.5.
- Advance Host API to 1.15.0 and Plugin SDK to 1.4.0 for the added listener-access contracts and synchronize dependency metadata. Rabi Agent advances to 0.4.6 for the owner-lease and endpoint-session changes. Adoption by remote nodes is verified in their own normal maintenance windows.

## Unreleased

## 0.15.98 - 2026-11-26

- Publish the unified device control and remote Agent session updates with Core 0.1.33, Persona 0.1.54, SDK 0.4.13 and the Android slim app 0.3.75-dev (78).
- Show the actual session name in screenshot notices, clear them automatically and decode Qt input as UTF-8 while keeping observation separate from mouse and keyboard control. - 2026-11-05

- 2026-11-16: Restore playback highlighting across tool waits. Shared voice responses can seal opening audio before a tool executes and resume with a new segment afterwards. Actual subtitle cues receive the segment text offset; late events from an older playback cannot end the new segment. The same reply, model/tool work and first-accepted-text interruption remain intact. All 250 regression tests pass; real WorkBuddy search, Volcano TTS and Windows playback verify advancing answer highlights and frozen highlights after interruption.

- 2026-11-16: Add standalone web search, following the selected WorkBuddy model through official WebSearch and existing login by default, with explicit official OpenAI and independent Tavily adapters. Search settings, live tests, progress/errors and persisted clickable sources are available; DSH retains native host tool configuration. Prevent voice-control headers leaking after tool narration. Bind and normalize observed WorkBuddy native search actions to the current request and discard invented trailing observations from model history. All 248 regression tests pass; real WorkBuddy search receipts and answer continuation pass. OpenAI/Tavily have protocol tests only, without live quota acceptance.

- 2026-11-16: Actual ASR emotion, age/gender, language, speaker, rate/volume and confidence values now enter hidden Agent context with their utterance and persist encrypted with successful model turns. Chat bubbles retain the transcript. Keep model estimates distinct from user-stated facts, do not fill missing values, and exclude requests, credentials and logs. All 237 tests passed; real fixed audio and WorkBuddy verified reading the previous utterance’s original estimates after restart.

- 2026-11-16: ASR settings separate recognition capabilities, tool-owned inputs and user preferences. Emotion, gender, age, speaker, language, rate and volume metadata default on; sensitive filtering defaults off. Supply the latest assistant reply from the current conversation automatically instead of exposing context payloads or wire result modes as manual inputs. New profiles use second-pass correction, with individual switches and enable-all. All 234 tests and real Volcano fixed-audio recognition passed, including returned metadata.

- 2026-11-16: Isolate malformed Xiaomi Home data, bound delivery and camera capture concurrency, and distinguish proven unsent from unconfirmed delivery. Device listings expose partial coverage; video lookup isolates attributable damaged records by role.

- 2026-11-16: The standalone assistant binds a complete official WorkBuddy CLI from private host-options.json for conversation and model catalogs. Validate package metadata before launch, distinguish installation failures from account issues, and terminate the owned text-only CLI on cancellation while awaiting observed exit. All 227 tests passed; real WorkBuddy, Volcano TTS, Windows playback and caption following passed.

- 2026-11-16: Shared voice captions now highlight consumed PCM in chat and the desktop overlay. Volcano Chinese/English uses word timing; OpenAI PCM follows sentences. Interruption freezes highlighting while retaining remaining text. All 223 tests passed. Fixed-reply acceptance exercised real Volcano TTS and Windows playback/captions, without a model call or human microphone.

- November 15: shared voice interruption now requires the first accepted nonempty ASR text. Raw onset/VAD and empty or rejected transcripts neither cancel playback nor suppress later spoken chunks; scheduling inputPending is separate from the audio gate. Final input still submits automatically while original text and background work continue. All 217 regressions and a real Volcano ASR/TTS plus Windows-player fixed-sample check passed; human microphone and echo remain separate acceptance.

- November 15: clickable TTS capabilities explain purpose, conditions, current limitations and official sources, separating provider ranges from actual Agent constraints. TTS uses two aligned equal-width voice/expression cards, available capabilities come first, and secondary controls use consistent disclosures. Equal-width ASR columns give model names more space. All 215 regressions passed; this static frontend update does not restart the backend or modify settings/conversations.

- November 15: assistant settings use wide columns and 16px form controls with duplicate title bars removed. Model/identity, ASR connection/options and TTS voice/expression sit side by side; voice search/favorites, playback preferences and the complete capability inventory expand on demand. In-app browser checks at 1920×1080, 1366×768 and 1280×720 show the three common settings pages without vertical scrolling; 390px uses one column without horizontal overflow. Search/disclosure checks and all 215 tests passed. Static frontend assets were updated without restarting the backend on 10099. The fullscreen control shows a maximize-window hint if the browser denies it.

- November 15: standalone web encrypts and persists complete conversation history, speech details and provider context, restoring the same session after refresh or restart. Paged display history is independent of the 24-message / 64,000-character model window. Explicit clearing, busy/stale guards, save-failure feedback and interrupted-message recovery avoid automatic replay. All 215 tests passed; real WorkBuddy recalled test content after a different backend process restored history, and browser refresh retained messages. DSH uses native sessions and separate isolated acceptance.

- November 15: standalone assistant settings use a full page. Per-message details show actual ASR detections and TTS payloads, expression and playback state on demand. Bounded process-memory details exclude credentials/audio and never enter model context. All 209 tests and fixed-PCM real Volcano/WorkBuddy/Windows playback and interruption acceptance passed. Detection remains default-off: a small emotion benchmark measured approximately 46 ms higher median final latency; equal billing and zero overhead are unconfirmed. Human microphone acceptance and DSH integration remain separate.

- November 15: standalone desktop captions are independent of capture and appear when enabled and saved. Stopping voice retains enabled captions; exiting clears them. Caption areas outside buttons can be dragged; locking disables movement and resizing and hides the frame, background and controls. Unlock from the web settings or tray; a three-second caption test is available. All 199 combined tests passed; mouse-drag and final visual acceptance remain pending.

- November 15: speech settings separate user recognition options, playback preferences, per-reply Agent expression and tool integration. The shared SDK extracts optional expression in the same generation and validates model/voice capabilities without persisting overrides. Added Volcano dynamic style/speed and official OpenAI sentence-based PCM streaming; retained local Whisper ASR without adding local TTS. 195 tests passed, plus real WorkBuddy/Volcano/Windows expression, auto-submit and interruption acceptance. The original OpenAI credential returned 401; live OpenAI acceptance remains incomplete.

- November 15: the screenshot composer selects a role or a local Agent declaring image support, with conversation search, pagination and saved target selection. Voice input defaults off and remembers its state, checks RabiSpeech/ASR before enabling, and opens setup for local models or an API when unavailable. Prepared delivery binds image digests; Codex/DSH receive image input and WorkBuddy uses official attachment references. Uncertain results only reconcile the original receipt. Source tests and local builds pass; installed acceptance remains separate.
- Shared development coordinates actual file, interface and semantic intersections. Independent work proceeds separately; overlapping work contacts its original Agent for changes and closure. Avoidance does not create extra branches, worktrees or duplicate records. Updated project, pull, submission, build and hot-patch guidance.

- Desktop voice plugin `1.0.1` and AIUI use shared loop `0.10.3`: hiding or pausing stops capture/output while retaining admitted work and text. Showing does not reopen the microphone or replay old replies, and manual mute persists. The glasses session renews its existing lease and validates the original ownerEpoch before resuming receipt reconciliation or claims. AIUI 51, device-owner 31 and desktop lifecycle 3 regressions pass; physical audio and installation acceptance are recorded separately.

- November 7: rechecked npm and pinned AIUI AIX/AIX CLI to `0.12.0`; Ink `0.19.1` and the official Skill commit are unchanged. All 48 source/actual-AIX contracts, the complete Agent check and archive audit pass; the official CLI reports no errors and retains the existing `AIX033` documentation warning. The original Studio editor is readable, but keyboard input times out and raw input is unsupported. No cloud files changed or projects were created; ADB still lists no device.

- Added AIUI `rabi_task_follow`: saves original read-only task queries, polls terminal status while visible, serializes and saves summaries on the same assistant, then updates the HUD and speech queue when idle. Hiding stops polling; reopening the same binding restores it, and stopping follow-up does not cancel backend work. Thirteen focused tests, 48 source and 48 supplied-AIX Page contracts, the complete Agent check and archive audit pass. Shared SDK 0.9.0 and main backend are unchanged. The candidate is not imported/installed; event push, hidden-app execution and physical audio remain unverified.

- Reviewed AIUI delivery and loop documentation, separating global prompts, API discovery, interjections, delivery recovery and unintegrated generic background notifications. Marked 0.5.3/0.6.0/0.7.0 statements as historical and updated the reported DSH receipt-query boundary. The in-app browser reads Studio, but AIX import still fails on a missing file-input node and ADB lists no device. Cloud projects and the formal Host were not modified.

- AIUI discovery now uses server pagination: 32 compact index entries by default, then the complete contract for an exact operation, avoiding oversized full-catalog model observations. Three real-registry/isolated-HTTP tests, 29 loop/transport tests, 47 source and 47 supplied-AIX Page contracts, the complete Agent check and archive audit pass. Recovery distinguishes operationId, deliveryId and requestId. Main backend and shared SDK are unchanged; the candidate is not imported into Studio or installed on glasses.

- AIUI tool observations preserve original request identity after a lost response or failed receipt save, allowing readback using the original operation and PC. Duplicate digests explicitly lack the original result and cannot trigger replay. Two regressions failed before and pass after the fix; 45 loop/transport integrations, 46 source and 46 supplied-AIX contracts, the complete Agent check and archive audit pass. The existing Studio project's detached file chooser blocked import; cloud remains at 1.0.2. Physical audio and end-to-end PC calls remain unverified.

- The in-app browser imported the candidate into existing “拉比连续对话联调” and saved cloud debug version `1.0.2`, without a new draft. Official simulation completed two real-model passphrase turns through simulated transcripts and resumed recognition. TTS reports unconfigured Web-host `speech.synthesize`. The cloud package is shown debug-ready at 99.80 KB, but download returned no file path; its contents are not independently verified, and glasses installation/audio remain unverified.

- AIUI restores scope-owned operation journals across model recreation/page reopen and verifies legacy migration. Write-ahead readback and owner checks prevent dispatch after storage failure or runtime release. Separate write/read limits preserve original-receipt queries when write history is full. All 28 transport/persona/phone-bridge tests, 45 source and 45 supplied-AIX contracts, the complete Agent check and archive audit pass. Each scope currently retains 128 operation digests without a user-facing archive workflow. Physical persistence and audio remain unverified; no import or installation occurred.

- AIUI tools now persist read/write request fingerprints and verify restored call IDs against the original request; legacy rows without fingerprints cannot attest completion. Full ledgers still recognize existing operations without replay. Three new regressions fail before and pass after the fix; 17 transport/persona integrations, 44 source and 44 supplied-AIX contracts, the complete Agent check and archive audit pass. Page recreation still clears the tool ledger, recorded as a separate gap. The candidate is not imported or installed.

- RabiLink's Web simulator no longer blocks audio writes on ASR requests or loses trailing audio on graceful stop. Transcription is serialized with bounded backlog, and cancellation ignores late callbacks. Seven host/server tests pass; the in-app browser confirms the Ink 0.19.1 page loads. The preview has no API configuration, so real conversation and audio remain unverified. AIX, cloud projects and production runtimes are unchanged.

- RabiLink AIUI updates AIX/AIX CLI to current npm stable `0.11.0`, retaining Ink `0.19.1`. The official Skill commit is unchanged; project/global copies were rechecked. Supplying the isolated build snapshot with contract sources and locked dependencies enables the complete Agent check, including two actual HTTP/PC receipt-recovery tests. Source/supplied-AIX contracts each pass 44 cases and the package audit passes; the same VERSION retains its artifact hash. Official static checking reports zero errors and one documented `INTERNET` permission discrepancy. Studio/glasses runtime and production services were not updated or restarted.

- RabiLink AIUI removes fixed tool-callback speech so the same assistant answers from actual receipts without a status message occupying the speech queue first. Tool status and uncertainty remain visible. All 44 compiled-Page/supplied-AIX contracts, five persona/API integrations and 15 turn-loop checks pass, covering confirmed/uncertain outcomes and interrupted speech with preserved text/tool settlement. Voice and networking are fixtures; Studio import and device acceptance remain blocked. Documentation now reflects SDK 0.9.0 listening/playback ownership and outstanding background notification integration; the shared package is unchanged.

- Reviewing the Studio conversation exposed chunk-ending dots incorrectly splitting decimals, domains and versions. AIUI now preserves them and recognizes Arabic, Urdu and Devanagari terminators. Two compiled-page regressions reproduced the failures before passing; source and supplied-AIX checks each pass 43 cases, plus nine guidance and six model-lifecycle tests. Bilingual status docs retain the strict-JSON validation latency limitation. In-place import remains unsuccessful; no draft or device installation was created.

- Shared assistant `0.9.0` owns independent playback queues, synthesis/playback deadlines, readiness, cues and cancellation; Rabi replaces and removes its duplicated implementation. All 90 shared tests and typing pass, including isolated evidence that audio cleanup preserves model work and ASR. Studio's 18 duplicate test drafts were removed; future updates reuse the existing main project. DSH playback migration and device audio remain pending.

- Shared assistant `0.8.0` adds foreground listening lifecycle. Rabi now uses it for startup, restart, empty-round protection and deadlines, removing duplicated timer state. Late ASR callbacks after hide cannot interrupt playback or submit text; model scheduling and current-input validity are separate. All 82 shared regressions, strict typing, 41 source/supplied-AIX Page contracts and 20 real Ink mode round trips pass. The full Agent entry remains incomplete because the local build snapshot lacks WebGUI/Android sources and dependencies. Shared playback queues, DSH migration and device audio remain pending.

- AIUI PC enrollment/authentication no longer overwrites standalone conversation or listening intent. Unrelated keyboard navigation no longer interrupts speech. Shared assistant `0.7.3` clarifies global formatting inside final JSON; a real OpenAI read-only tool rerun passes with strict parsing unchanged. A local source-snapshot build passes 72 shared tests, 41 source/actual-AIX Page contracts and runtime logic checks. Rendered keyboard-fix and glasses voice acceptance remain pending.

- AIUI device-task recovery can resubmit an already saved original result after reading its PC receipt, using only the same live claim identity and stable key. Committed results are compared; unknown/conflicting outcomes never rerun inference or tools. All 29 page regressions, two real HTTP/PC persistence integrations, 39 supplied-AIX page contracts and Agent regressions pass. The candidate is not imported or installed. The page-contract runner now accepts explicit `--aix` and prints the tested VERSION to distinguish archive verification from source rebuilding.

- Shared assistant `0.7.2` accepts bounded defer explanations without treating them as answers/completion, and adds closed interjection failure codes. An isolated official real-model probe passed tool wait → answered interjection → deferred tool input → original completion → independent task execution, preserving global prefixes and one call per tool. Backends/transcripts/storage are fixtures. All 72 shared tests, 39 production-AIX page contracts and Agent regressions pass. The production candidate excludes the probe and awaits cloud/device acceptance.

- Shared assistant `0.7.1` fixes the real Rokid model returning an interjection for an ordinary first turn: interjection schemas are scoped to independent requests, with closed failure diagnostics containing no raw content. All 71 shared tests, 39 actual-package page contracts and Agent regressions pass. Official simulation restores two-turn context and local close-tool dispatch; actual exit/audio remain unverified and the package is only locally imported into Studio.

- AIUI adds a per-input record viewer with complete text/answer pagination and processing status. Read-only browsing neither replays input nor interrupts inference/capture. Fixed clipped right-side controls on compact surfaces by using the actual viewport width. Device voice and official-model acceptance of the new protocol remain pending.

- Rabi AIUI now consumes 0.7.0 per-input interjection receipts with a local input ledger. Deferred tasks keep original IDs/bindings and receive fresh decisions; answers do not enter original task history. Storage failure prevents submission; unknown outcomes never replay. All 13 page/ledger tests, 37 compiled-page contracts and Agent checks pass; not uploaded or installed.

- Shared assistant `0.7.0` returns interjection outcomes by original input ID/task scope. Proposed actions defer for a fresh decision; submitted but unconfirmed inputs retain their reservation. Independent answers do not enter original task text or tool receipts. All 70 shared tests and strict types pass. Per-input Rabi/DSH adapters remain pending; this does not authorize enabling production entry points or certify presentation/audio.

- Shared assistant `0.6.0` adds opt-in replies while a dispatched tool awaits its receipt, enabled by the Rabi page. The original tool continues and the same model handles interjections serially before consuming actual receipts. Interjections cannot dispatch tools or fabricate completion. Shared source/archive regressions (54 each), strict types and 35 page voice contracts passed. A snapshot was handed to DSH for isolated integration; real-model/device acceptance remains pending.

- AIUI device tasks reconcile original receipts after registration and renewal, continuing claims only after confirmed terminal states. One mailbox runs per owner. Receipt validation includes delivery, session and epoch; unknown outcomes remain retained without replay. All 24 device-page regressions, Agent checks and 34 packaged voice contracts passed; the local recovery candidate is not uploaded or installed.

- Fix AIUI device Agent startup ownership and concurrent storage: obsolete context results cannot create a model or overwrite a new connection; registration/unregistration settle before replacement registration. Async completions update only their own records instead of erasing deliveries created during awaits. All 18 page regressions and `check:agent` passed; shared SDK is unchanged and hardware acceptance remains pending.

- Shared assistant `0.5.3` preserves foreground input priority between speech end and final transcription. The Rabi mailbox consumes the same state and releases obsolete owner waiters. Shared source/archive tests (48), device Agent tests (12), packaged-page voice contracts (34) and strict types passed. A development snapshot was handed to DSH; physical device and production installation acceptance remain pending.

- Fix AIUI device Agent renewal reading the retired `chatModel` field and incorrectly reporting unloaded after 15 seconds. Use current shared assistant readiness and fence obsolete timers/request completions from unregistering or rescheduling a replacement. All ten device Agent regressions passed; live device connection acceptance remains pending.

- Extract `@rabilink/assistant-runtime` model protocol and serial tool loop, retaining Rabi operation classification and receipts in its adapter. Profiles supply prompts/tools. Fix empty or malformed receipts being treated as completed and permitting further writes. Add non-Rabi adapter and failure regressions; DSH consumption, independent background tasks and notifications remain pending.

- Shared assistant `0.2.2` adds global prompt/tool discovery/host model session ownership, deferred configuration, initialization timeout/cancellation cleanup and TypeScript contracts. Validate tools before narration and prevent dispatch after cancellation from callbacks; all 15 shared tests passed. Pending main-repository tool changes are outside this iteration.

- Shared Rokid voice package `0.1.1` forwards `speechstart` to interrupt playback before transcripts while preserving reasoning and capture. Add actual Ink onset/resume regression and a simulator control. All 25 page voice contracts passed; hardware echo and concurrent capture remain unverified.

- Extract `@rabilink/rokid-voice` as the single Rokid ASR/TTS adapter and transcript-policy implementation for RabiLink and future DSH consumption, without an OpenAI voice dependency. Fix the false connected-phone label on tokenless startup, configuration coverage and temporary ESM/lifecycle fixtures. Task aggregation, DSH bridging and hardware duplex behavior remain unverified.

- Synchronize project and installed `aiui-dev` skills to all 58 official files at `00c6ec71`, remove the old layout from active loading paths and retain recovery backups outside the project. Add exact file-set/Git-blob validation to Agent checks; the global RabiLink skill now points to current rules instead of stale forwarding prompts.

- Pin AIUI to Ink `0.19.1`, AIX `0.10.0`, AIX CLI `0.10.1`; update CXR-L to `1.1.2`, bridge to `1.8`, Phone/Glass3 SDKs to `2.6.2-P` and adapt Context constructors. Add microphone permission, ASR capability negotiation/startup timeout and native playback callbacks. Add an official-Ink local simulator with user API middleware and bilingual docs. Glasses conversation and audible playback still require device acceptance.
## 0.15.2 - 2026-11-14

- Allow a later call to initialize request persistence again after a confirmed startup-process exit, while preserving the original ledger and uncertain-commit fence.
- Agent SDK/CLI `0.4.5` preserves terminal session events received before dispatch returns, preventing late progress from replacing completion or failure. Remote node adoption remains independently managed.
- Correct maintenance ownership discovery. Keep unresolved historical plan pointers and continue through the original maintenance conversation explicitly assigned by the user.

## 0.15.1 - 2026-11-13

- Compact the desktop control indicator into a rounded capsule with transparent window corners, a 46-pixel standard height and bounded long labels. Retain large text, themes, centered placement and stop actions, verified across two displays and 1×/2× hit testing.

- `rabi-agent` SDK/CLI `0.4.4` retains native control admission when Qt confirmation fails, reports the presentation warning separately, preserves an earlier exit across late acknowledgements, and passes the original requestId to native feedback.
- Merge Agent search, role configuration and automation operations from the earlier workspace while retaining the current plugin architecture, concurrency controls and receipts.
- Correct message reference and Codex session recovery identity handling, preserving actionable error logs and native control receipts.
- Update MCP 0.2.5, Host API 1.14.0 and affected plugin versions; Agent SDK/CLI 0.4.4 installation and node updates remain independently managed.

- Affected plugins: `io.rabiroute.agent.codex` 0.1.7; `io.rabiroute.endpoint.feishu` 0.1.4; `io.rabiroute.endpoint.heartbeat` 0.1.5; `io.rabiroute.endpoint.napcat` 0.1.8; `io.rabiroute.endpoint.rabilink` 0.1.4; `io.rabiroute.endpoint.wecom` 0.1.4; `io.rabiroute.manager.agent-communication` 0.1.6; `io.rabiroute.manager.persona` 0.1.14; `io.rabiroute.manager.xiaomi-home` 0.1.4.

## 0.15.0 - 2026-11-13

- Host API `1.13.0` records the registered-response media extension. The generic Host response owner consumes registered schema media declarations and publishes image metadata. Computer captures and attached result images use the same client contract.
- `io.rabiroute.manager.core` `0.1.8` adds display discovery, display／region capture and layout identity. WebGUI presents actual images and observation, operation and return phases. The desktop bar follows the current display at top-center or bottom-center using the existing theme.
- Agent SDK／CLI `0.4.3` and MCP `0.2.4` return validated images as media while text retains original request and business receipts. `source.imageView` maps host preview coordinates automatically.
- Native whole-batch input releases its owned resources and returns the cursor and foreground after the logical batch. Cancellation and physical takeover preserve actual outcomes. Legacy individual actions retain continuous focus, and ordinary legacy capture uses its original protocol.
- Fixed attached control captures losing region, window, layout revision and output width. Added mixed-native-version and selector regressions.

## 0.14.2 - 2026-11-12

- Preserve recorded start times when focus moves between plan steps, while honoring explicit clears. Continuing a plan retains its history and leaves unfinished steps without an invented completion time.
- Host API 1.12 defines plan-update executor package references and version leases. Persona 0.1.13 supplies independently versioned plan preparation and history projection, while the original storage service owns queues, CAS, WAL and shared publication.
- Carry the original schedule occurrence through Heartbeat, Agent requests and the native DSH channel. `io.rabiroute.endpoint.heartbeat` 0.1.4 and `io.rabiroute.manager.agent-thread-control` 0.1.5 support optional original UTC scheduledAt.
- Migrate the remaining 25 cataloged Web plugins to complete independent resource packages. The shared shell owns the existing Vue, state and UI-registration services. Selected and full builds use one producer, retiring global multi-entry wrapper generation.
- Repair task-title search interruption from a damaged projection and false empty results after synchronous memory-directory read failures. Preserve raw ledgers and memory files, using the original query cursor and same-source snapshots for local failures.
- Compare execution dependencies against pinned automatic-update inputs, allowing equivalent root versions, descriptions and configuration formatting. Actual module compatibility remains decisive. Remove the unused inner computer-settings patch implementation.
- The Manager payload is 0.14.2. Host API 1.12 and plugin SDK 1.3.1 preserves the contracts and fixes shared-instance identity for Windows absolute imports. Migrated plugin versions follow.

- `io.rabiroute.agent.antigravity` 0.1.3.
- `io.rabiroute.agent.astrbot` 0.1.3.
- `io.rabiroute.agent.codex` 0.1.6.
- `io.rabiroute.agent.copilot-cli` 0.1.3.
- `io.rabiroute.agent.device-agent` 0.1.3.
- `io.rabiroute.agent.dsh` 0.1.5.
- `io.rabiroute.agent.grok-bot` 0.1.3.
- `io.rabiroute.agent.marvis` 0.1.3.
- `io.rabiroute.agent.workbuddy` 0.1.3.
- `io.rabiroute.endpoint.feishu` 0.1.3.
- `io.rabiroute.endpoint.napcat` 0.1.7.
- `io.rabiroute.endpoint.rabilink` 0.1.3.
- `io.rabiroute.endpoint.speech` 0.1.3.
- `io.rabiroute.endpoint.webhook` 0.1.3.
- `io.rabiroute.endpoint.wecom` 0.1.3.
- `io.rabiroute.endpoint.weixin` 0.1.3.
- `io.rabiroute.manager.core` 0.1.7.
- `io.rabiroute.manager.desktop` 0.1.3.
- `io.rabiroute.manager.message-adapter-control` 0.1.3.
- `io.rabiroute.manager.performance` 0.1.4.
- `io.rabiroute.manager.persona` 0.1.13.
- `io.rabiroute.manager.route-control` 0.1.4.
- `io.rabiroute.manager.speech` 0.1.4.
- `io.rabiroute.manager.video` 0.1.4.
- `io.rabiroute.manager.xiaomi-home` 0.1.3.

## 0.14.1 - 2026-11-12

- Add independent reconciliation for existing plan-mutation receipts. Verify commit evidence under the original requestId, payload digest, plan lease and receipt CAS, then record the proven committed or not-committed outcome.
- Keep prepared WAL and insufficient evidence pending for that request. Preserve the original plan, attachments, history and staged candidates. Receipt reconciliation updates only its receipt while other plans and requests continue.
- Storage-child protocol 3 explicitly separates ordinary execution from receipt-only work. Older protocols reject the new command. Proven precommit failures return typed `aborted_before_commit` / `not_committed` results and same-key reads retain the terminal outcome.
- `io.rabiroute.manager.persona` 0.1.12 registers the public operation for category discovery, search and describe. Host API 1.11 supplies the result types. Remote SDK, CLI/MCP and native Host programs reuse their existing implementations.

## 0.14.0 - 2026-11-11

- Add stable boundaries for independent plugin definitions, complete Web resources and desktop execution resources. Host API 1.10, plugin SDK 1.3 and lightweight Windows SDK 0.4.2 supply the corresponding extensions. Existing connectors retain their supported execution paths.
- Fix connection revocation after unrelated configuration save failures, advanced settings blocking files/terminals/original receipts, and failures spreading from a single directory, package root, memory record or derived history descriptor. Failed pagination retains loaded same-source roles and reports the affected items.
- Derive Core computer schemas, action metadata and defaults from one plugin-owned definition. Separate raw overrides from effective settings, add explicit per-field default restoration, dynamic providers, request snapshots and live feature disabling. Native execution consumes actual request snapshots and supports scoped settings updates.
- Official selected-plugin Web builds include complete resources, lazy chunks, CSS and MIME metadata while sharing the page runtime. Preserve mounted pages across versions, restore retained resources and expose the SDK Web builder.
- Desktop Native/Qt resources use imported package Pins, scoped selection CAS, persistent restoration and rollback. Replacement retires the target desktop worker while files, terminals, uploads and original receipts retain their owners. Fix late Qt startup and duplicate candidate cleanup.
- CLI/MCP share actual operation effects and data contracts. Fix read-only POST classification, skill downloads and generic sessionless calls. Modern Manager response identity facts and metadata revisions allow clients to reuse endpoint discovery results.
- Automation supports multiple daily times and explicit DSH DSBot targets. Roles without Routes use the existing scheduler, request deduplication and exact target references. Invalid rules report local diagnostics and incomplete target drafts remain editable until corrected for saving.
- Release `io.rabiroute.agent.dsh` 0.1.4, `io.rabiroute.endpoint.heartbeat` 0.1.3, `io.rabiroute.manager.agent-thread-control` 0.1.4, `io.rabiroute.manager.core` 0.1.6, `io.rabiroute.manager.persona` 0.1.11 `io.rabiroute.manager.route-control` 0.1.3 and `io.rabiroute.manager.diagnostics` 0.1.6. Standalone MCP 0.2.3 shares the CLI client contract.

## 0.13.1 - 2026-11-11

- Fix KCF tracking pausing after first enablement because its default memory budget was below the stable executor footprint. Raise the default from 256 MiB to 512 MiB while preserving explicit user budgets and scoped pausing; dynamic tracking remains disabled by default.
- Align shared settings, Native and KCF defaults; release `io.rabiroute.manager.core` 0.1.5 and Windows lightweight SDK 0.4.1. Host API 1.9 contracts and standalone CLI/MCP behavior remain unchanged.

## 0.13.0 - 2026-11-11

- `io.rabiroute.manager.core` `0.1.4` adds a separate Computer control tab with local PCs, full hosts and nodes in one flat directory. Target settings retain their original owner, strong ETag and local failure scope. Storage confirmation and unconfirmed executor application remain distinct.
- Host API `1.9.0` and `rabi-agent` `0.4.0` extend the shared computer protocol with a visible master switch and six features, persistent mouse/keyboard control, ordered Unicode input, original request-status queries and cancellation. Preserve connection authentication, accepted receipts and cleanup/status after disabling new work.
- Six annotation shapes use the existing Qt engine on a full Host and native drawing on Windows lightweight nodes. Dynamic tracking defaults to off and loads the pinned CPU KCF/template library only when explicitly started. Source frames, lost targets, effective resource budgets and cleanup have separate evidence. Official builds, signed assets and notices include the runtime closure.
- CLI and independent MCP `0.2.2` share request-effect declarations for reads and mutations within mixed POST operations. No-replay policy remains separate from write uncertainty. The UI uses small state-invalidation events without capture polling; real plan termination cleans tracking for its exact bound source.
- The shared persona picker displays avatars, source PCs and selection, improves long-name and narrow layouts, and uses the original source for remote avatars and the existing pagination contract.

## 0.12.1 - 2026-11-10

- `io.rabiroute.manager.agent-communication` `0.1.5` fixes shared capability search: remove category-wide keyword pollution, rank actual titles/keywords/full phrases, supply navigation and parameter sources for existing computer/host/execution-node directories, and map Chinese query terms to their corresponding English capability tokens. Responses distinguish API counts from actual resources. Clients share these results without a Host or execution-owner update.
- Pin the independent MCP artifact to protocol SDK `1.32.2` and refresh the identified transitive dependency fixes; both production and complete dependency audits report no known vulnerabilities.
- Independent clients `rabi-agent` `0.3.3` and `rabi-knowledge-mcp` `0.2.1` route local generic Agent sends to the original Manager ledger while enrolled remote clients retain their durable delivery owner. Ship CLI and MCP from the same SDK, include WebSocket/discovery dependencies, and validate independent application versions from existing manifests without a Host bump.
- Read cached data-upgrade status once after the event stream reconnects, recovering completion missed while the page was offline. Initial connection reuses the first read; older responses and errors cannot replace newer state. Preserve the original upgrade request identity and background execution.

## 0.12.0 - 2026-11-10

- Share one operation SDK across CLI and MCP for categories, compact lists, keyword search, individual contracts and structured calls. Capability IDs and per-request idempotency identities remain explicit while HTTP, SSE, WebSocket, downloads and receipts reuse their original owners.
- Publish seven business categories, plugin-defined categories, Chinese keywords, parameter sources and related operations from the active catalog. Discovery revisions and executable contract digests are distinct. Snapshot caches and cooperative preparation reduce context size and CPU work.
- `io.rabiroute.manager.agent-communication` `0.1.4` adds progressive discovery. `io.rabiroute.agent.codex` `0.1.5` exposes paginated native conversation history. `io.rabiroute.agent.dsh` `0.1.3` bridges native history and plugin listing, installation, update and removal.
- `io.rabiroute.manager.persona` `0.1.10` adds role Skill creation, update, deletion, complete source reads and original command receipts. Automation creation offers six editable presets, including memory consolidation with Skill maintenance, and plugin-provided templates through the existing scheduler.
- `io.rabiroute.endpoint.napcat` `0.1.6` and `io.rabiroute.manager.diagnostics` `0.1.5` describe actual message-history, contact and connection-directory parameter sources for Agent discovery.
- Advance Host API to `1.8.0`, Plugin SDK to `1.2.0`, and standard MCP to `0.2.0`. Update public declarations and CLI/MCP guides, and include the unified command and MCP entry in portable packages.
- Separate application startup and old-data format upgrades at their owners. After readiness, WebGUI displays a cached upgrade overview. Confirmation uses a durable operation and the formal Host lifecycle. Ordinary transaction recovery remains independent. Add original filesystem-await stage diagnostics.

## 0.11.4 - 2026-11-10

- Prepare Gateway and Agent-command executable plugin copies under the local Host state root, separated by Route and entrance. Shared Route and role data paths, original accounts, connection authentication and bindings remain unchanged.
- Cover both entrances with real Kernel activation while the business-data runtime subtree cannot be written.

## 0.11.3 - 2026-11-10

- Use the same built-in, native installed and additional plugin package roots in Manager, Gateway, Agent-command and message-command startup. Newly installed endpoints and Agent adapters remain discoverable after worker restart without changing connection authentication or Route bindings.
- Add a real Kernel regression that activates a Gateway plugin available only in the native installed package store and preserves built-in/custom package discovery.

## 0.11.2 - 2026-11-08

### Plugin package identity compatibility - 2026-11-10

- Report staged paths from the Git index during staged preflight; retain the existing privacy, security, whitespace and independent version gates without scanning unrelated working files.
- Preserve distinct identities for different published package bytes: advance NapCat to `0.1.5` and Diagnostics to `0.1.4`; adopt Persona `0.1.9` and retain Host `0.11.2`. Update through the native package import and lifecycle owners without overwriting an existing version or user configuration.
- Retain upstream original-message-scoped merged forwards, image reads and navigation changes. Connection authentication, account, Route and storage identities remain unchanged, with no Host API or SDK interface change.

### NapCat image reading update - 2026-11-09

- Independently advance `io.rabiroute.endpoint.napcat` to `0.1.4`. Prefer the image URL supplied by the authorized original message or forward node; use `get_image` when absent and retain `get_file` for other media. Prevent a redundant lookup from blocking a readable forward image while preserving scope, cancellation, credential isolation and byte quotas without new retries or longer timeouts.
- Only NapCat and its profile version selection change. Host `0.11.2`, Host API `1.7.0`, SDK `1.1.1`, Persona `0.1.9`, Diagnostics `0.1.3` and compiled Web resources remain unchanged.
- Development checks: correct the image quota fixture's request-header type. Submission tooling bases version changes on product changes; test-only edits require no Host or plugin release, while mixed submissions still validate the production owner's version.

### Plugin updates - 2026-11-09

- NapCat `io.rabiroute.endpoint.napcat` `0.1.3`: add original-message-scoped merged-forward pages, nested nodes and attachments, preserving authentication, cancellation and media quotas. Individual unreadable nodes retain page continuation.
- Persona `io.rabiroute.manager.persona` `0.1.9`: show clickable QQ forward cards with sender avatars, times, text and images, nested navigation and paging. Keep the shared label/storage protocol unchanged.
- Diagnostics `io.rabiroute.manager.diagnostics` `0.1.3`: remove the duplicate Delivery records sidebar entry; retain message history, delivery data, details and direct diagnostics.
- Upgrade these three plugins and their profile selections together. Host remains `0.11.2`; Host API, SDK and shared message protocols remain unchanged.
- Development submission checks follow the actual production owner: test-only files and fixtures no longer imply a Host architecture change, while real Host source changes still require a Host version advance.

- Independently advance `io.rabiroute.manager.persona` to 0.1.8. Plan-detail GET calls the original asynchronous workflow reader inside the existing read child through its query owner, removing the extra main-process filesystem read without new caches, retries, permissions or timeouts.
- Permanent configuration parsing, validation and original file failures retain their original 500 and specific reason. Only an actual workflow task exception carries the internal failure origin; other query routes, including the status catalog, keep their public error format. Queue pressure, deadlines, cancellation and process failure retain their respective handling.
- Normal GET, 304, 404, ETag, view revision and original plan/configuration bytes retain their contracts. Cancellation still joins actual worker close; local failure does not disable unrelated reads.
- The upstream plan-read patch is based on Host API 1.7.0 and SDK 1.1.1; the local integration upgrades below are tracked separately. Adopt its matching shared code and plugin together according to the actual runtime support matrix.

- Allocate default local listeners through the operating system and publish actual addresses through their original owners. Update Webhook, NapCat, Feishu, RabiLink, speech and client configuration, readiness and retirement paths while preserving explicit deployment ports and external URLs.
- Recover external NapCat port conflicts only after confirming original-process exit and replacement-listener ownership, before authentication and address publication. Bound retries never terminate another program. Mobile video receivers publish only after both original listeners are ready.
- Wait for original process and Job exit before replacing a Host generation. Retain cleanup ownership and original command receipts when exit is unconfirmed. Include imported local packages in cold-start storage preparation so an updated Xiaomi plugin survives restart.
- Update the public SDK to 1.2.0 and Host API to 1.8.0, advancing bundled package versions for actual shared-dependency changes without overwriting published bytes.

- Rabi Agent 0.4.0 uses stable-inode kernel file leases on POSIX and a dynamically allocated control channel. Owned children retain the same lease until actual exit; legacy online ownership adoption is explicitly rejected.
- The existing Windows Relay tasks publish the actual internal address from the current child READY record, and Caddy updates its upstream through the original owner lifecycle. Migration verifies the actual task entry point and requires explicit migration for unknown legacy upstreams.
- Remove implicit fixed destinations from example tools, first-run Route templates and external-service clients. AstrBot credentials are bound to URL and account, legacy DSH session cleanup requires its original Route address, and unconfigured YeYu Gamer makes no request.

## 0.11.1 - 2026-11-07

- Fix asynchronous plugin recovery: join only the failed instance's original owner before retrying, without blocking independent instances. Honor the resolved optional-dependency order so a skipped cycle cannot block required capabilities. Preserve cleanup diagnostics and retain unchanged rollback snapshots.
- Align integration fixtures with the published CPU-profile and resource-owner contracts: include the new performance route, distinguish transport and resource download errors, and verify the video proxy's original encoded path. Retain the original cleanup, recovery, authentication and rollback assertions.

- Audit committed plugin-package imports and startup-presentation publication/removal through the existing mutation owner; record identity and digest without package contents or configuration bodies.

## 0.11.0 - 2026-11-07

- Project plugin contributions and catalog entries individually. A failed getter, unserializable value or malformed entry leaves healthy entries available with local diagnostics, without adding API eligibility restrictions.
- Initialize and retire Web plugins independently. A pending plugin no longer occupies other plugins' loading queue; replacement of the same ID still joins its original resources. Ready pages remain available. Temporary refresh failures retain the last valid catalog; actual authentication failure clears its registrations.
- Plan collection reads exclude damaged rows and entire duplicate-identity groups, returning partial results and attributable diagnostics. Original files and strict target reads, mutations and receipts remain intact. Healthy records remain readable and editable; invalid explicit targets never become local targets.
- Authenticated LAN calls retain the operation and resource owners' path decoding contracts, removing a redundant encoded-tail restriction. Nested paths and literal encoded filenames remain distinct.
- Host API advances to 1.7.0 and `io.rabiroute.manager.persona` independently advances to 0.1.7. SDK 1.1.1, Codex 0.1.4, Performance 0.1.3, Agent Communication 0.1.3 and other plugin versions remain unchanged. Existing archives require no migration or additional configuration switches.

## 0.10.2 - 2026-11-07

- Independently advance `io.rabiroute.manager.performance` to 0.1.3 with an on-demand, approximately ten-second Manager CPU profile download. Historical recording and a debug listener are unnecessary; concurrent callers share one capture and retirement cancels and joins only its own Session.
- Check original identity and receipt digest before recovering committed plan-feedback transactions, avoiding redundant write leases and heartbeat Workers. Pending transactions retain their original lease, recheck and local error handling.
- Independently advance `io.rabiroute.manager.agent-communication` to 0.1.3 with precise upload-format fields. Received content inconsistent with length or digest points to the body while preserving original receipts, HTTP status and frozen content.
- Advance Host API to 1.6.0 for the optional public upload-error field. SDK 1.1.1, persona 0.1.70 and other plugins remain unchanged. Other deep API error classification continues in the original task.

## 0.10.1 - 2026-11-07

- Give explicit knowledge search/reload errors a field, stable code and same-role summary/status/help. Expired cursors retain the original query; warming stays 503 without automatic refresh or request changes.
- Keep healthy index data available alongside corrupt rows. Isolate conflicting plan identities as a group without choosing a copy. Reuse cached text, terms and summaries; existing rescheduling rereads only failed or changed files. Explicit full refresh invalidates once and a clean read prunes stale references, preserving raw failures, concurrent commits and the old index on whole-read failure.
- Advance the persona plugin to 0.1.6 and Host API to 1.5.0 for the additive public completeRefresh method. SDK 1.1.1 and other plugins remain unchanged. Remaining deep error classification continues in the original task.

## 0.10.0 - 2026-11-07

- Add actionable fields and exact same-target discovery for ambiguous/unsupported Agent actions, terminal cursors, roles, plans, memory and plugin settings. Preserve existing HTTP status, CAS/ETag, original target and unknown receipt semantics. Non-Codex binding help explicitly retains the original adapter and full Peer binding.
- Add a read-only creation-intent projection to the existing caller receipt; absent prompt delivery no longer implies no frozen creation. Host API 1.4.0 exports the shared lookup; SDK 1.1.1 remains unchanged.
- Extend package import and instance install/remove diagnostics for existing explicit 400/404/409 failures. GET packages supplies versions; GET instances supplies current IDs and settings revision. Keep asynchronous lifecycle, data retention and possible pre-CAS import effects.
- Distinguish local speech parameter errors, workflow-not-ready 503 and upstream video network/integrity 502. Keep point-read/cache performance and isolate damaged records. Registered-operation inventories do not imply complete deep-semantic coverage; remaining cases are listed in docs/api-error-recovery_en.md.
- Independently advance the changed plugins:
  - `io.rabiroute.manager.agent-thread-control` 0.1.3
  - `io.rabiroute.manager.core` 0.1.3
  - `io.rabiroute.manager.message-processing-control` 0.1.3
  - `io.rabiroute.manager.persona` 0.1.5
  - `io.rabiroute.manager.speech` 0.1.3
  - `io.rabiroute.manager.video` 0.1.3

## 0.9.1 - 2026-11-07

- Decouple the first startup-window frame from Host startup. Hidden installer launches now enter the Host without waiting for an invisible paint; foreground animation remains available, and fast completion or early dismissal still releases original resources.

## 0.9.0 - 2026-11-07

- Show a native brand window on interactive launch with actual Host stages, background continuation and no artificial display delay. Theme plugins can replace local appearance and frame animation; icons preload asynchronously, reuse memory and retire with the window. No extra Qt/Python or Host process is launched.
- Retain the required-capability startup closure while optional plugins initialize through the original Kernel in the background. Initialization and cleanup no longer occupy the global mutation queue; publication, dependencies, rollback and retirement evidence remain owned by the original transaction.
- Add directory import, package installation, additional instances, disable and uninstall to the Plugins page. Immutable packages, instance settings and business data remain separate; uninstall retains original configuration and identity, and runtime status reports actual initialization and retirement. Explicit versions survive Host updates.
- Start source watching after READY and join the actual compiler and entered publication on shutdown. Historical diagnostics no longer keep a confirmed stopped instance in an unconfirmed state. Independently advance Host API declarations to 1.3.0; retain SDK and unchanged plugin versions.

## 0.8.5 - 2026-11-07

- Record native mutation metadata after attachment snapshots and HTML share intents commit, excluding content, share keys and tokens; independently advance HTML sharing to `0.1.2`. Align package/release fixtures with selected versions, required resources and the Windows PowerShell module environment.
- Bind test candidates to each plugin manifest version instead of retired 0.1.1 paths; retain activation, failure isolation, identity, unload and real CLI verification assertions.
- Validate the per-plan isolation shipped in 0.7.2: valid idempotent creation and reads remain available while background role recovery hangs, with READY ordering, health and normal shutdown still checked.
- Check the existing WebSocket upgrade order from HTML sharing to the computer-connection fallback without changing runtime permissions, connection configuration or user data.

## 0.8.4 - 2026-11-07

- Ordinary point reads can reuse physical membership from an already loaded plan catalog, avoiding repeated enumeration and per-file stat calls. Actual plans, receipts, feedback and attachments stay on the original read worker. Busy, changed or unavailable catalogs retain normal asynchronous reads, without initialization waits, new query admission conditions or background polling.
- Post-write projections stay fresh. Noncanonical file names retain original source-ID checks rather than treating page-derived IDs as stored identities. Slow plan reads remain separate from page execution, and optional index failure does not block normal reads.
- Advance `io.rabiroute.manager.persona` to `0.1.4` and HostAPI declarations to `1.2.0`; the SDK implementation remains `1.1.1`. Existing calls remain compatible. Other plugins are handled independently only when their actual package bytes change.
- Existing failed, slow and mutating request logs gain optional direct-peer address and port for high-frequency caller diagnosis. Headers, queries, bodies and credentials are not collected, and older logs remain readable.
- Related plan-read regressions pass 181 tests; one existing case skips because this host cannot create its required link. Missing-plan savings apply only with an available complete catalog, without implying that every failing request or production CPU issue is resolved.

## 0.8.3 - 2026-11-07

- The host updates its performance-shard byte index from successful writes and deletions, rebuilding it at startup, configuration updates and hourly cleanup. Remove full-directory recounts from every record batch while retaining sampling frequency, records and error reporting. No configuration or stored-data migration is needed.
- Advance `io.rabiroute.agent.codex` to `0.1.4`: reuse the derived sidebar task-name Map by source path and file revision, rebuild when the source changes, and continue reading SQLite state fresh.
- Advance `io.rabiroute.manager.persona` to `0.1.3`: remove repeated physical-directory resolution from HTTP storage wrappers while retaining generation, logical-directory, native storage-lease, concurrency and receipt contracts.
- The combined six-file regression passes 114/114. Controlled benchmarks reduce sidebar full parsing from 32 to 1 for 32 queries and realpath calls from 2000 to 0 for 500 storage wrappers; ordinary performance-log appends no longer recount all shards. These prove local cost reductions; runtime CPU changes are measured separately.

## 0.8.2 - 2026-11-07

- Fix the Web plugin catalog failing the whole page when an independently updated plugin is absent from the selected Web release. Matching plugins retain that release's fixed assets; other loaded plugins retain their native revision and entry, served through the existing plugin resource reader. Package and page revisions own their respective resources, without new APIs or usage restrictions.

## 0.8.1 - 2026-11-07

### io.rabiroute.agent.codex 0.1.3

- Remove fixed size limits on complete Codex rollout records so a large tool or image record cannot block a later valid receipt lookup. Retain streaming, complete-line checks, task matching, cancellation and the existing lookup time budget; no new setting or message resend is introduced.
- Increment only `io.rabiroute.agent.codex` to `0.1.3`; the host remains `0.8.1`. Plugin selection and installed adoption are verified separately; a source update is not evidence of production activation.

### Packaging fixes

- Fix legacy directory assumptions in Windows packaging and Relay deployment so plugin-owned Relay and viewer assets follow the declared manifest. Copy, backup and recovery retain the same relative-path contract, and reverse-proxy templates include the share routes. Plugin implementation versions, APIs and user configuration are unchanged.

## 0.8.0 - 2026-11-06

- Add the independent HTML sharing plugin at `0.1.1`, owning its source, Relay/viewer assets, private storage and lifetime. The host adds only a generic transport extension; existing Relay capabilities and mandatory startup requirements retain their contracts.
- Automatic file delivery can convert Markdown to images, send original image bytes and publish HTML as encrypted links. The three options default on while retaining explicit existing false values. Attachment failures remain local; original receipts are inspected before derived caches.
- Apply existing connection budgets to stalled handshakes and check the existing Markdown source quota before image I/O; zero remains unlimited.
- Fix hidden-directory relative imports in independent plugin builds, releasing SDK tooling `1.1.1`. The additive optional HTML publisher parameter advances HostAPI to `1.1.0`. The 42 existing native packages each advance to `0.1.2` because their embedded SDK dependency bytes change, preserving prior same-version publications. The Windows Agent source package independently advances to `0.3.2`.

## 0.7.3 - 2026-11-06

- Compute the mandatory READY dependency closure from existing capability declarations, then fully prepare and activate those plugins first. Other enabled plugins continue after READY instead of holding up initial startup. Optional plugins do not become required; the actual prepared dependency graph remains the readiness authority.
- Remove the transitional full prepared-batch handoff. Post-ready activation reuses only published required plugins from the same generation. Full configuration and disabled instances retain their original settings owner; ordinary configuration and source updates retain their loading paths.

## 0.7.2 - 2026-11-06

- Remove whole-persona recovery gates from plan HTTP and feedback paths. A damaged legacy plan no longer blocks healthy plan updates, opening, creation, or feedback; health diagnostics continue to expose actual recovery progress.
- Preserve real legacy flat-record identities during creation under the existing per-plan transaction. Unrelated damaged rows retain their original files with local diagnostics; target validation and read failures remain scoped to that operation.
- Fix persona configuration migration discovery treating the `.role-state` storage metadata directory as a persona. Preview, offline apply, and snapshot restore retain the same utility contract.
- Preserve the verified logon task when its autostart value is unchanged, avoiding redundant registration and elevation. Actual changes retain the original Windows boundary; install commit and restore share the same owner.

## 0.7.1 - 2026-11-06

- Reuse the plugin packages prepared before READY during post-ready activation instead of copying and verifying the same batch again. Configuration and source updates retain their existing loading paths; prepared optional plugins are not exposed as active before publication.
- Remove obsolete implementation notes for retired role synchronization and clarify recovery scope: existing startup checks apply to the target persona’s plan mutations and plan-agent open requests. Ready personas need not wait for others, plan reads are not blocked by this gate, and the target plan Repository still handles transaction conflicts.

## 0.7.0 - 2026-11-06

- Coalesce concurrent page-resource verification by revision, retaining the existing successful cache and allowing retries after failure instead of repeatedly reading the same files in parallel.
- Include shared-directory configuration recovery, compatible archive acknowledgements and partial-media playback while preserving event/object IDs. Confirm plugin retirement against its existing absolute deadline instead of reporting early timer wakes as timeouts.

- Incrementally index newly completed lines in the same append-only history file and page task/peer lists through indexed summaries. Rebuild after replacement or truncation. Preserve damaged rows with local diagnostics while allowing healthy new messages and original-ID replay deduplication.
- Cache Hook state within its original owner, invalidating by file revision and publishing only after atomic writes. Reduce repeated full-file parsing and allocations. Remove the duplicate Hook HTTP entry and default tool-denial logic so normal interfaces remain callable.

- Include cross-instance plan bindings through persistence, status, navigation, completion Hooks and original receipts, preserving distinct local and remote owners with the same session ID.
- Correct strict completion diagnostics and separate local/remote session state keys while retaining original records and receipts. Invalid bindings isolate only the affected plan and preserve its file and diagnostic identity.

- Preserve damaged audio-source settings and show a diagnostic with recovery through the existing source selector. Keep current state until saving succeeds; browser playback and uploaded-audio recognition remain independently available.

- Add independent drag/keyboard resizing and saved widths for task/group-member rails. Theme internal WebGUI and native Qt scrollbars with transparent tracks and thin thumbs, including popups and custom terminal sliders; retain the browser page scrollbar. Retain custom bubble colors, skin and opacity.

- Brand Windows Host, Runtime, Desktop, Speech and remote Agent processes with product names and icons. Retain interpreter copyright and versions; modified PE resources are explicitly unsigned. Track each owned process tree through a Windows Job until its final descendant exits, preserving owners after unconfirmed cleanup. Rebuild the Host/bootstrap/runtime and verify the final unified candidate before installed adoption.
- Fix malformed JSON handling in XiaoAI connector `0.1.1`: fail the request while the same process accepts the next original-ID message. Preserve unknown rule extensions and legacy source scopes during configuration saves without reviving inactive known fields.

- Add an avatar group picker to QQ automation rules, with group name/number search and manual group numbers. Retain the configured number while directory details load.

- Unify Agent and QQ history with two-line conversation rows, shared column preferences, time separators, and message details. Collapse long messages by displayed height. QQ automation rules can show a specified group or private contact avatar and name, with exact QQ-number matching for private rules. Preserve healthy directory sections when another QQ read fails. Source candidate only; unified release and visual acceptance remain pending.

- Parameter errors identify fields, causes and current operation contracts. Frozen workspace mismatches provide a stable code and same-target read-only discovery while preserving original delivery state, prompt, IDs and receipts. Uploads identify fields; known remote transport failures are separate from parameter errors. See API error recovery for coverage. This is a source candidate; installation acceptance remains with the original publisher.

- Consolidate 51 plugin source folders: 42 native plugins and nine existing integrations each own their implementation, UI, translations, assets, tests and documentation. Source folders no longer contain release-version copies; artifacts remain isolated by package ID and version.
- Set the new native source baseline to `0.1.1`, while published integrations continue their own version sequences. Update the Host architecture and extension points to `0.7.0`, the plugin SDK to `1.1.0`, and remote client source to `0.3.1`. Plugin releases no longer require a Host version bump.
- Construct and retire plugin resources within their activation owner, sharing public state through explicit Host interfaces. Missing dependencies affect only their consumers. Remove retired controllers, unused compatibility entry points and duplicate implementations.
- Unify storage namespaces by plugin and actual instance. Adopt exact declared legacy sources while preserving original data and migration receipts. Correct packaged authentication defaults; retain external bindings for existing Xiaomi runtimes without copying active virtual machines or media.
- Isolate damaged configuration, history and storage rows so healthy entries remain usable. Preserve original data on read failures instead of overwriting it with an empty result.
- Remove Agent-request reminder timers, obsolete mutation methods and refresh ports. Show unanswered requests through the current session's natural Stop hook while retaining original request and response receipts. Knowledge callbacks retain their own owner.
- Add independent builds, public source export and per-plugin version tools. Check each plugin's direct dependencies and share public-source filtering across export and packaging. Keep authentication implementation, schemas and examples; exclude real credentials, stores, caches and private keys.
- Save derived ASR transcripts through the pet plugin's existing interface after raw history is durable; local projection failures do not block message handling. Normalize Xiaomi events inside their plugin before generic command ingress, preserving event IDs, routes and storage-generation fencing.
- Bundle software avatars locally with their Agent plugin and source attribution. Task lists, related tasks and message senders share one avatar component; user messages retain their user avatar.

## 0.6.4 - 2026-11-06

- Keep the original Manager storage-configuration entry available when its previous directory is unreadable, then recapture through the existing serialized lifecycle. Preserve ordinary route-write admission and authentication instead of blocking recovery on the failed catalog.
- Restore the compatible `durable` archive-object receipt. Missing audio chunks no longer discard mobile timeline events; playback reads available chunks from cache and archive under the original owner, preserving order, integrity checks and revocation fences, and reports entirely unavailable media.

- Retirement confirmation checks its original absolute deadline after a native timer wakes. Early wakeups keep joining the original resource owner instead of reporting premature shutdown failure; real failures and unknown outcomes remain intact.

## 0.6.3 - 2026-11-06

- Correct the strict completion-diagnostics response contract to declare the adapter and source-instance fields while rejecting unknown fields.
- Separate local and remote source-state identity domains so valid session IDs cannot collide with encoded remote keys; retain existing local state and original receipts.
- Isolate a damaged stored explicit binding to its original plan, preserving bytes and object diagnostics; healthy local and remote plans remain usable and mutations still validate bindings strictly.

## 0.6.2 - 2026-11-06

- Persist optional computer and Agent coordinates on plan bindings through status, navigation, feedback, QA continuation and original-receipt reads, preserving existing local plans.
- Scope completion Hooks, secretary continuation, workspace inventories and DSH advancement to their actual source and target, without scanning, guessing owners or replaying old business content.
- Reject malformed explicit bindings with discovery guidance while retaining plan content, attachments and existing ETag/idempotency conflict semantics.

## 0.6.1 - 2026-11-05

- Stop Manager startup, Stop Hooks, node recovery and receipt events from automatically sweeping historical deliveries. Keep normal sends, explicit original-ID receipt checks and caller-initiated continuation under their existing contracts.
- Update message-processing automation to `1.0.1`: activation no longer starts recurring reply reminders for old requests. Knowledge callback reminders and plan subscriptions remain available.
- Present unanswered requests once through the current session’s natural Stop hook, without sending reminder messages or starting another turn. Complete session snapshots support presentation deduplication and never replace formal response receipts.
- Preserve original requests, reservations and acceptance evidence. Do not clear history, replay uncertain business deliveries or batch-update remote connectors.

## 0.6.0 - 2026-11-04

- Read the host version from the running service and omit the old placeholder until that read completes.
- Distinguish plugin startup loading from an actual read failure on first opening, retaining the recovery entry after a failed load.
- Authenticated connected endpoints can send freely; source fields record attribution. Sessionless sources use their real connection without invented tasks. Ordinary sends default to no reply. Formal replies without an original task address update only the original request record, preserving original IDs, actual responders and cancellation outcomes.
- Isolate invalid QQ history rows while keeping healthy messages available. Omit missing or invalid time labels, show local partial-result notices and preserve pagination.
- Preserve legacy DSH and Grok Bot scan operation IDs. Correct remote reply sender workspace using the delivery execution directory.

- Finalize the original build receipt after generating Web plugin entries, covering every final file and the original input-directory membership. Formal CLI checks still reject extra or modified files; standalone Web builds remain independent.
- Prepare only affected instances for plugin toggles and reuse unchanged verified immutable packages. Source updates retain the original publication verification, avoiding repeated preparation of every enabled package for one switch.
- Version the host and each plugin independently: host candidate `0.6.0`, with each of the nine new Agent packages starting at `1.0.0`. Plugin management distinguishes configured versions from the original owner's running version, including retained activations after failed upgrades.
- One-shot deliveries use the admitted Route snapshot until the original process closes. Remote client source advances to `0.3.0` and uses the same native Agent packages for discovery, sessions and real execution instead of two fixed providers. No remote upgrade was triggered.
- Give Codex, DSH, Copilot CLI, Marvis, AstrBot, WorkBuddy, Antigravity, Device Agent and Grok Bot individual native plugin packages for execution, discovery, session management and configuration cards, using the existing plugin activation and publication lifecycle.
- Build Agent menus and cards from plugin contributions. Disabled or failed plugins retain saved targets, fields and the primary Agent choice. Valid unknown plugin IDs remain saved; non-string configuration or message-source fields never become invented plugin IDs. Individual scan failures remain local while healthy providers return results; scanning runs on page entry or explicit refresh. Computer and device directory diagnostics stay with their original targets; diagnostics from unused sources appear in the add area without blocking healthy local cards or saving.
- Keep task IDs, workspaces, remote-instance identity and durable delivery receipts with their existing host owners. No fallback execution Runtime or catalog-based task retargeting is introduced. A missing explicitly selected remote backend reports its original target instead of borrowing the default workspace. Canonical and legacy Codex names match the same original backend while preserving its workspace and model; supported types still work without a saved backend when none was selected.
- Verify source, isolated candidates and installed applications separately. This GitHub update does not imply a switch of the in-use Host or Manager.
- Merge today's send contract: retire old directory grants for ordinary local files without reviving legacy defaults or adding another permission. Preserve file validity, managed-attachment ownership and original send receipts.
- List actual active terminal sessions while retaining per-session protocol validation. Release only newly allocated placeholders proven not dispatched; admitted or uncertain terminal identities remain intact.
- Keep group-member search usable after clearing it. Unformattable message times omit only their optional separator; original messages and healthy neighboring records remain available.
- Strengthen Windows transaction tests with confirmed process exits and actual fault-stage assertions. The whole-transaction watchdog covers sequential steps and rollback; uncertain exits retain their test fixture. Production installer logic and wait contracts are unchanged.
- Recover remote management receipts after deadlines: late replies, completion after reconnect and overlapping recovery events wake reconciliation of the original ID. Busy or draining connectors read persisted snapshots first; workers can recover original-owner acceptance evidence. Add WebSocket liveness checks, original-connection response binding and positive pre-send no-frame evidence. Unknown outcomes retain their original intent without fabricated acceptance or prompt replay.
- Remove the persona Message context tab. Each automation message rule now controls whether to include recent messages and how many (1–200) under Notify Agent. Existing rules retain endpoint counts; disabling history preserves chat records.
- Add original-receipt checks and cancellation to delivery records, including orphan uncertain records. Cancelling a related reply preserves acceptance evidence. Administrative checks never resend or requeue, and unconfirmed cross-computer cancellation remains visibly pending.
- Move Shared activities into Virtual avatar on the persona configuration page, removing its separate tab while preserving companionship, video and discussion controls.
- Upgrade the Agent communication plugin independently to `1.1.0` for original-receipt reconciliation and cancellation APIs. Preserve the published `1.0.0` package, select the new version in the host Profile, and retain compatible `@1` capability majors.
- Release native Agent catalog `1.1.0` and RabiLink Relay `2.0.0` after separating Device Agent management. Preserve published package bytes. Retired AstrBot, Copilot and Marvis controls keep their original `1.0.0`; the default Profile selects the corresponding Agent plugins instead of overwriting old packages with throwing stubs.

- Unify message history around conversation lists, timelines and related details. Agent deliveries aggregate both directions per task and list counterpart tasks on the right. Panel submissions and task replies are grouped by task; other endpoints use the full historical conversation catalog. Preserve NapCat media, pagination, original receipts and narrow-screen navigation. See [Message history](docs/message-history_en.md) for the candidate APIs and deployment status.

- Fix target identification for self-sent QQ private messages and retain original-conversation media reads. Keep legacy-source conversations in an expandable, searchable history group with their original keys and messages, separate from current accounts.

## 0.5.6 - 2026-11-04

- Share one QQ navigation read queue across contacts, group members and native history while keeping previews independent, preventing same-page refreshes from competing for read slots. Preserve cancellation, failure release, reading position and existing backend settings without automatic retries.

## 0.5.5 - 2026-11-04

- Fix phantom QQ attachments, empty segments and legacy message parsing while preserving literal CQ text, real attachments and stable conversation/sender identities.
- Retain loaded contacts and members on read failures with compact details; preview images and quotes on demand, and preserve reading position, cursors and selection across the bounded 200-message window, recovery and mobile layouts.
- Publish cross-process refresh events after message persistence and reread the current window on reconnect or reactivation. Preserve original records and permission contracts; refresh is not durable event replay.
- Remove expired-QR interference with quick login, and update Chinese, English and Japanese guidance and interface text.
- Skip external-port inspection when a Speech activation acquired no runtime. Preserve identity checks and normal shutdown for genuinely managed original processes.
- Remove the hidden 100-request cumulative Manager HTTP connection cap and use Node's unlimited native default. Keep request/header/idle budgets and byte backpressure unchanged.

## 0.5.4 - 2026-11-04

- Keep the original plugin process and registered services when a read-only heartbeat is late; the same request resumes observation on its late response. Real exits and uncertain business-call outcomes retain their existing handling.
- Remove hidden default 64-call admission limits on both plugin RPC directions and receipt archiving. Preserve explicit positive limits, byte backpressure, original requests and complete durable receipts.
- Reuse the canonical repository identity resolver for single-plan reads and updates instead of rereading every other plan JSON after a match; retain collisions, revisions, leases and transactional recovery.

## 0.5.3 - 2026-11-04

- Preflight remote Codex creation receipts before freezing a previously unused caller intent, so unsupported clients do not lock an unexecuted initial message; retain exact original-intent recovery after reservation or uncertain effects.
- Improve QQ Mermaid flowchart readability with wider nodes, tighter spacing and content-width cropping. Send tall flowcharts as ordered PNG pages cut between labels; preserve the complete PNG export, ordinary Markdown/tables, surrounding text and original delivery deduplication.

## 0.5.2 - 2026-11-04

- Make plan/memory focus optional using the existing title default, and accept multiline summaries; keep explicitly configured length limits.
- Remove unconfigured plan/memory write quotas and attachment/approval item-count gates; preserve explicit user limits and request-byte, ownership and transaction boundaries. Reuse verified API discovery, refresh only on invalidation or a missing operation, and remove default operation/subscription/search-waiter and alias-count gates without removing authority or server contract checks.
- Remove the local-message directory allowlist type, configuration and sending checks instead of replacing them with an empty list or another switch. Ordinary QQ group sends may omit an empty reply reference; retain file existence, real-path, managed ownership and hash checks.
- Remove arbitrary connector configuration, active-terminal/observer and generic query-field count gates. File I/O and active uploads have no default count quota; explicit resource settings retain their effect. Hot history compacts completed facts without blocking independent work, retaining original records and diagnostics on archival failure.
- Use compact QQ history bubbles, grouped times, fixed headers, message details, searchable single-scroll member lists and mobile return-position restoration, preserving browser scrolling and existing channel entry points.

## 0.5.1 - 2026-11-04

- Restore local candidate verification with the bundled Node 22 runtime while preserving single-process tests and the existing identity and receipt checks.

- Keep message-endpoint plugin bundles free of build-machine absolute paths. Shared modules use stable repository-relative names so identical sources produce identical bundles across build directories, preserving owner identity and initialization order.

## 0.5.0 - 2026-11-04

- Isolate performance-history read and cleanup failures per shard. Rebuild existing bounded aggregates on recovery to avoid recounting history beyond the recent dedupe window, show history gaps separately, keep live collection available and preserve best-effort write drop accounting.
- Plugin retirement releases only locally managed speech processes, leaving external speech services running and retaining uncertainty if owned termination fails. Application shutdown first cancels unpublished package preparation, joins original metadata processes, staging cleanup and the plugin reconciliation queue, and records late retirement confirmation from actual resource completion.
- Stream static resources through a separate producer while joining the original HTTP response, preserving backpressure, authority revocation, cancellation and file closure without raising listener limits.

- Add signed cold recovery for macOS Agent installation maintenance. After the original owner exits normally, select an installed release using the original launcher lease, node identity, frozen asset signature and pointer CAS, preserving configuration and unknown receipts. The same entry verifies rollback assets without relying on a faulty old client's serial online-update queue.

- Add default-on table rendering to QQ automatic delivery: render Markdown tables as images inline with surrounding text. The option is independent and also enabled for existing rules without a saved value.

- Give QQ / NapCat, WeCom, Weixin, Feishu, Webhook, scheduled triggers, mobile, speech input and Xiaomi Home their own runtime, management operations and configuration cards. Remove the production static input factory; separate speech input from shared speech services and mobile input from shared connection transport.
- Add Plugins at the bottom of the sidebar with DSH-style lists, search, details and switches. Packages declare readable names, purposes and icons. Desired enablement and actual execution remain separate, and the original management shell can restore a disabled business core.
- Apply endpoint-owned settings through the existing catalog CAS queue and resident Gateway pipes, replacing only affected plugin instances. Shared identity, Agent targets and pipelines retain their real process lifecycle. Read back persistence, activation, partial availability and uncertainty without silently replaying an operation.
- Native plugin capabilities own platform egress. Uploads, captions and receipts share the original request lease; disabling rejects new egress and joins accepted work. Credentials stay with the admitted request, and explicitly clearing a value no longer restores an old environment value after restart.
- Persist settings independently per instance, preserving malformed originals and isolating their failures. Lists omit raw configuration and credential fragments from JSON parser errors. Preserve unavailable configured inputs and leave the list empty after removing the last input.
- Reuse immutable JSON evidence established by its original data owner to avoid repeated copying, freezing and bookkeeping of large API catalogs, retaining Schema, source, deadline and cancellation checks. Plugin lists read manifests without preparing executable packages for metadata display.
- Reuse original tasks, connector services and durable receipts for local and remote Agent delivery, preserving identity, delivery IDs and uncertain outcomes.

- Keep System, Agent delivery, role-panel and task-reply history, while endpoint tabs follow added configuration, sharing configuration-card names and icons with original capitalization. Recover absent bundled NapCat launches by archiving original intents and retaining new process exit receipts.

- Combine QQ groups and private chats in a two-line conversation list ordered by QQ recent activity. Read native history online, open at the newest message and load earlier messages above, with a draggable divider and remembered width. Groups show members; private chats hide them. Conversations, message senders and members display QQ avatars. Display readable CQ content and retrieve original-message attachments on demand for preview or download.

## 0.4.12 - 2026-11-04

- Render Markdown tables as images in their original positions in completion hooks. A separate switch defaults on for existing rules; disabling it preserves the original text.

- Track performance-history initialization through the managed background lifecycle with visible loading, failure and stop states. Reuse hydrated history while retaining failed-read recovery so module reactivation does not count it twice.
- Map legacy completed/rejected storage receipts to HTTP 400 and not-started without rewriting receipts, idempotency keys, request digests or existing error codes. Uncertain writes retain their original recovery path.

## 0.4.11 - 2026-11-03

- Connector 0.2.14 preserves terminal processes and input receipts through temporary disconnection and transport reconnection. Explicit stop still closes owned resources. Document possible offline output gaps and recovery through the same terminal or original business files.

- Verify the original source in the Manager when creating remote Codex tasks. Connector 0.2.14 creates metadata only, then sends the initial message through prepared delivery. Durable caller intent and native task receipts prevent cross-caller title reuse and duplicate creation after an unknown result. Preserve the existing default when create omits its reply policy.
- Reuse the original HTTP cancellation fence before durable preparation and binding. Join in-flight writes before the existing abort, preserving source/target error classification and dispatched records.

- Align regression fixtures with the retired trusted-callback VM watchdog, verifying finite getter faults, original deadlines and actual IPC frame stages. Synchronous infinite-CPU preemption remains an explicit TODO.

## 0.4.10 - 2026-11-03

- Transfer delivery evidence as native structured-value chunks to avoid per-field IPC amplification, retaining complete frame byte limits, acknowledgements, cancellation and original records. Release native HTTP proxy response listeners after completion while preserving backpressure, source authorization and producer shutdown.

## 0.4.9 - 2026-11-03

- Bump the connector to 0.2.13. Scan delivery history with authorization before and after recovery and before accepting an exact match, avoiding a network authorization lookup per historical message. Add sanitized recent-request stage diagnostics while preserving original delivery IDs and unconfirmed outcomes.

## 0.4.8 - 2026-11-03

- Preserve the original deadline when trusted response calculation throws: a finite getter failing after expiry still returns 408 without repeating its business owner.

## 0.4.7 - 2026-11-03

- Avoid a separate network authorization check for each unrelated historical user message during original-task receipt recovery, retaining checks before accepting evidence and around persistence. Add bounded stage diagnostics for the latest 16 prepared/reconcile management requests without prompt text, credentials or delivery-receipt authority.
- Remove duplicate VM watchdogs around trusted local API response access and calculation while retaining authorization, contracts, deadlines and stream cleanup; skip serialization after the original deadline.

## 0.4.6 - 2026-11-03

- Return a readable absent state for missing upload records. Ordinary read errors no longer claim uncertain writes or permanently freeze an original ID. Resume begin with the same ID and parameters after capacity or directory preparation; retain exclusive temporary reservation and destination protection.
- Preserve cold terminal facts and hot-record eviction to avoid the old connector exhausting its 64 completed records. Normalize older connectors missing-status replies without changing authentication, signed publication or existing business deliveries.
- Align bilingual recovery guidance and verify capacity release, same-ID resume, accepted bytes, orphan protection, old-interface compatibility and the real HTTP/WS chain.

## 0.4.5 - 2026-11-03

- Separate application-connection authentication from native device ownership when reading original delivery receipts. Application requests still verify the actual Agent task owner; native devices retain their original identity and revocation fence.
- Resolve a stale Codex compressed rollout path only to its exact restored JSONL sibling with matching first-record session metadata. Preserve original deliveries and task bindings without editing the Desktop database or replaying messages.


## 0.4.4 - 2026-11-02

- Read role catalogs in bounded concurrent batches and open the first available role early. Persist the last role/source selection through desktop settings and retain errors for unavailable sources.
- Resolve managed Home Assistant transport from its existing VM identity while preserving recovery budgets and credential origins. Support structured camera recording fields, bounded streaming downloads and owned-file retry evidence.
- Discover actual listening ports for speech workers, Rokid playback, the XiaoAI bridge and Relay. Preserve explicit external endpoints and existing authentication contracts.
- Adjust pet throw physics and avoid redundant menu stylesheet updates. Include plugin/native assets in release packaging and support exact-hash reuse of an installed Host snapshot.
- Allow independent model/reasoning settings for periodic RabiLink reflection while ordinary messages retain their model. Add read-only elevated process-path lookup during Developer activation.

- Render Agent delivery sources and content with Markdown headings and field lists; organize RabiLink reviews into review, evidence and response sections while retaining historical receipt compatibility.
- Capture the visible foreground-window region directly for companion observation to reduce multi-monitor graphics readback. Fall back to full-desktop capture and cropping if region capture fails; shortcut screenshots retain full-desktop coverage.

## 0.4.3 - 2026-11-02

- Add a QQ community entry, group number and Rabi-branded invitation card to the English, Chinese and Japanese READMEs, with a full-size code link. Preserve and verify the original code pixels separately while following the existing silver-haired, rabbit-eared teal mascot design.


## 0.4.2 - 2026-11-02

- Rework the English, Chinese and Japanese READMEs around connection, message-flow, prompt-onboarding and runtime architecture diagrams, retaining maturity and task-oriented documentation links. Explain Manager-prompt connector installation and distinguish legacy Remote Agent archives from the main application. Align the repository description and Topics with its actual purpose.


## 0.4.1 - 2026-11-02

- Deduplicate the local PC in the role source picker by its RabiLink device ID while retaining other PCs with the same name. Saved self references read through the local role API without rewriting connections or persona bindings.


## Unreleased

## 0.15.98 - 2026-11-26

- Publish the unified device control and remote Agent session updates with Core 0.1.33, Persona 0.1.54, SDK 0.4.13 and the Android slim app 0.3.75-dev (78).
- Show the actual session name in screenshot notices, clear them automatically and decode Qt input as UTF-8 while keeping observation separate from mouse and keyboard control. — 2026-11-02

- Group message history into channel tabs without All, discovering configured and historical channels while retaining disabled-channel history, independent pagination, directions, conversation filters and tab reading positions. Add a channel browsing API while preserving the original bounded search contract.

- Message history now scrolls with the browser page, matching Plans and Memory, while retaining virtual rendering, expandable messages, pagination and reading-position preservation.

- Extract Manager Peer candidate composition into a dedicated module, retaining existing connections, operations and plugin publication/rollback/retirement. The control plane keeps configuration and active pointers. Add [current and target connected-host architecture](docs/connected-host-agent-architecture_en.md), and connect Manager-owned host execution using existing terminal, file, Windows window and screenshot services. Cross-host prepared delivery and receipts retain one formal intent. Include optional POSIX terminal dependencies and Windows native assets. Source, isolated execution and installed/physical two-computer acceptance are reported separately.

## 0.4.0 - 2026-10-31

- Linearize durable-delivery heartbeats and claims under the existing execution lock. Brief query contention no longer permanently stops a live lease; expired or replaced owners cannot renew. Failed lock initialization cleans up only its own newly created file.
- Isolate invalid optional configuration across desktop, Agent, PowerShell and Linux startup paths. Android lets each target API assess its dependencies without disabling all writes for unrelated unavailable capabilities. Recheck connection configuration after asynchronous discovery before binding the first delivery.
- Include change time and device identity in history-index source checks to detect same-length replacements with restored modification times; rebuild old checkpoints once. Include timeout dependencies in isolated Web builds and asynchronous registration in the API inventory.

- Full plan lists, history and memory-consolidation records use the existing interactive read queue, so stalled background diagnostics do not block those reads. No pool or request budget is added. Source execution now requires Node.js 22.13 or newer for the built-in SQLite dependency.

- Bind development verification to frozen inputs, actual candidates and toolchain fingerprints; reuse deterministic successful results and build selected plugin packages. Existing plugin, source-patch and Web-patch publication owners apply matching verification while retaining their receipts, transactions, rollback and full-build path. See [candidate verification](docs/developer-candidate-admission_en.md).
- Move gateway diagnostics behavior into its plugin. The host supplies runtime facts and reads one diagnostics snapshot per collection; failed entries retain their identity without blocking healthy entries.
- Use stable write order and first-write identity for message searches. Rebuild derived legacy ordering without rewriting original records. Persona chat uses a rebuildable persistent idempotency index, bounded summary pages and on-demand bodies; malformed entries remain identifiable while valid records remain usable.
- Preserve active plugin pages and their resources during updates, including drafts, selections and in-flight work. A save acknowledges only its submitted draft; a different draft cannot inherit an earlier request's success.
- Avoid constructing disabled log details and isolate sink failures. Build, isolated runtime, GitHub publication and installed activation retain separate evidence. This user-requested minor version does not claim installed activation or long-term performance acceptance.

- Provide executable public API contracts and discovery through the existing business owners, retaining identity, receipts, cancellation, and resource retirement. Extend discovery for remote computer management, personas, devices, recordings, plans, and external listeners.
- Authenticated connections retain the common public API contract, explicit user disables, revocation, and source identity. Instances, personas, sessions, and working directories remain distinct. Recover original delivery IDs without creating duplicate deliveries from uncertain results.
- Add Japanese WebGUI navigation and trilingual user guides; align persona message configuration, Hook conditions, and API references. Fix cleared searches, pagination after failed filters, and optional timeout loading that blocked initial rendering.
- Isolate invalid listener and timeout entries, pass timeout snapshots to persistence workers, retain conflicting record identities, and join asynchronous resource cleanup. NapCat cleanup uses the original owner's actual process identity.
- Update production dependency security patches and restore previously fixed versions that had regressed. Short GUID native-library temporary names avoid compiler failures on long workspace paths.

- Isolate plan package recovery conflicts by verified plan identity. Valid plans remain readable and writable; affected plans retain transaction fences, unknown ownership still blocks the persona, and `partial` health diagnostics retain the unresolved conflict count.

- Decouple companion memory reads from plan recovery through a bounded read worker; isolate invalid memories while retaining valid summaries. Context-read failures no longer appear as network interruptions, and repeated retry failures share one notice. Source validation and deployment acceptance remain separate; see [failure isolation](docs/companion-mode_en.md#failure-isolation).

- Add WebGUI timeout settings backed by the existing global configuration, with search, default restoration, version preconditions, and save readback. Connect operation waits across Manager, Agents, plugins, desktop, and clients while preserving per-request remaining budgets. Independent services use launch snapshots. See [timeout settings](docs/configuration_en.md#timeout-settings) for activation stages and the configuration API.


## 0.3.72 - 2026-10-31

- Add an installation/user-scoped elevated Host task with one UAC registration and limited-mode fallback. Consume the task marker before Core startup and distinguish a stopped Host from a running instance. Elevation covers Host, plugins and children while preserving existing authenticated API access.
- Reuse the existing supervisor for bounded Home Assistant health checks and recovery, verify the live VM address and Core port 8123, and add subscription timeouts and ping/pong. Installation receipts, VM state and Core readiness remain separate acceptance checks.
- Bind camera events explicitly to a role, stable event ID and role-owned clip path. Xiaomi is the first adapter; real clips still require upstream recording fields and authorized media hosts.
- Update the locked follow-redirects dependency to compatible fixed version 1.16.2 for cross-realm sensitive-header validation (GHSA-mrwp-f3q8-3g9p).

## 0.3.71 - 2026-10-28

- Remove retired FenneNote entry points: group transcript automation under Speech service while preserving existing rules; remove old creation and independent runtime registration, read legacy configuration as `speech` / `tts`, and retain historical records. Point the workstation guide to RabiSpeech.

- Set the Windows Host Manager `/health` probe deadline to 30 seconds. Cold plan-catalog startup can make that check take more than a few seconds; the probe waits for the current request, and Host rebuilds a generation only after three consecutive failures. Identity checks, required-capability checks, and the shutdown request deadline stay at their existing values.

## 0.3.70 - 2026-10-27

- Restore the Home Assistant OS installer's UTF-8 BOM so Windows PowerShell 5.1 can parse startup and background recovery entry points. Add bilingual troubleshooting guidance and preserve ownership checks for existing VMs, disks and recovery tasks. Verify recovery task completion separately from HA Core readiness.

- Reduce synchronous network-interface enumeration during WebGUI authorization. Identify same-machine connections from the kernel-provided socket endpoints and retain existing admission for public assets and current credentials. Credential revocation and nonlocal requests are still checked on each call, reducing main-thread blocking during concurrent resource requests.
- Restore the read-only remote-computer credential compatibility check used before installation. Reuse runtime validation without rewriting credentials, preventing missing admission checks and lost connections after an upgrade.
- Move Route configuration from the sidebar to Role configuration → Messages, the second tab after Profile. Filter by persona ID and source PC, support multiple Routes, reference the current persona when adding Routes, and explicitly assign unbound Routes.
- Replace Quick setup in the lower sidebar with Create persona, opening persona creation. Existing Route links select the same Route in its persona's Messages tab; unbound Routes retain the old editor for assignment without replacement personas or tasks.
- Remove the duplicate creation button from the persona page. Local and authenticated remote personas share the same writable editor. Operations use the source PC's full Manager transport; editor identities and recording caches include that PC to prevent same-name persona mix-ups, without per-feature grants.
- Keep one configuration owner: persona rules, context, wake words, language style and Hooks in `personaConfig.json`; endpoint connections, handling Agents and sessions in `adapterConfig.json`. Directories and history stay in place. Migrate legacy Route language style while preserving existing persona values.
- Ship a [configuration upgrade script](docs/persona-message-config-upgrade_en.md) without developer-tool dependencies: preview by default, offline apply with complete snapshots, concurrent-edit checks, atomic file replacement and readback. Supports failure/interruption recovery, repeat runs and explicit restore. Preview and exit every instance sharing the configuration before applying.

## 0.3.66 - 2026-10-22

- Connect public Manager plugin APIs, HTTP, binary data, streams and WebSocket to runtime contracts and discovery; connectors invoke those contracts. Preserve native request ownership, cancellation, idempotency and resource closure, with every public API available to authenticated remote connections by default.
- Integrate instance-wide enrollment, explicit Agent types and full session IDs, connector 0.2.12 and persistent message-history indexing with the independent role configuration from 0.3.64. Source changes, installed-runtime, temporary-package and two-computer acceptance remain separate checks.
- Apply dependency security patches: follow-redirects 1.16.0 → 1.16.1, hono 4.13.9 → 4.13.11 and Vite 6.4.3 → 6.4.4, addressing sensitive redirect headers, static-path decoding and Windows editor launch issues while preserving existing connection authentication and API permissions.

- Integrate the producer-owned context source and self-context filtering from rabi-dsh-context 0.1.2, retaining local API-contract migration, instance-wide enrollment, message-history search and dependency security patches.

## 0.3.65 - 2026-10-21

- Update rabi-dsh-context to 0.1.2. Injected messages use a producer-owned source.kind, fixing failed turns when DSH V4 sessions reject the generic plugin source. Text injected by the plugin is excluded from subsequent user-prompt submissions to Manager. Lifecycle decisions and connection behavior remain unchanged.
- Add regression assertions for the message source and self-context filtering, and update both plugin READMEs.

## In development: instance-wide access and connector 0.2.12

- Connector 0.2.12 uses the file-upload waiting budget (30 minutes by default) for `POST /api/agent/send`, including file verification and platform upload. Explicit `--timeout-ms` takes precedence. Cancellation or timeout does not prove failure: query the original deliveryId receipt and never replay automatically. NapCat failures retain the action, HTTP status, retcode or safe transport error code, without raw upstream text, credentials or host paths. Missing diagnostics cannot be reconstructed for historical generic 502 receipts.

- Connector 0.2.11 refreshes the stable launcher from the committed successor, removing stale control code after upgrades. Preparation preserves the old launcher; post-commit failures recover through the original owner without replaying tasks.

- Connector 0.2.10 fixes the handshake-size limit incorrectly rejecting launcher status/recovery receipts and preserves Unicode across chunks. Full bounded history is readable while owner and credential checks remain intact.

- Connector 0.2.9 reports the OS hostname as the default remote instance name. Upgrading fills unnamed nodes on reconnect; manual aliases remain intact, and clearing one restores the hostname.

- Keep one instance switch, enabled by default. Enrolled, enabled computers use every public API without another browser login or feature grant.
- Remove saved default/managed sessions, per-Agent grant endpoints and the artifact-only read key. Each invocation supplies its actual type and full session ID; directories remain queryable.
- Migrate old private state with exact recovery snapshots, retaining node credentials, real tasks and receipts.
- Resolve npm from the current Windows, macOS/Linux or Homebrew Node installation without requiring a login-shell PATH.
- Explicitly include optional dependencies and prepend the running Node directory to installer PATH. POSIX candidates must start and exit a real terminal before taking over. Candidates repair dependencies omitted by old updaters before acknowledging readiness; failure retains the current version.

## In development: message-history search

- Query local persistent FTS5 gram indexes with literal short-term matching. Separate background incremental indexing from online queries while preserving source-scoped deduplication and response semantics.
- Recommend a 3-second client budget and enforce a 2.5-second HTTP response deadline including queueing. Unready, changed-source and deadline failures remain explicit; no source-scan fallback.
- See [persistent message search](docs/message-history-search_en.md); capacity and installed-runtime claims require acceptance evidence.

## 0.3.64 - 2026-10-20

- Integrate pending main-checkout mobile recording and messaging UI, continuous desktop companion frames and playback-audio observations, and brief message delivery. Preserve upstream independent role configuration, unified message-rule navigation and remote enrollment fixes.
- Resolve Grok Bot long source sessions, current-role Hook completion notices and memory reads individually, retaining role-reference method validation, atomic-write audit evidence and clean-checkout test fixtures.
- Align public Chinese role terminology while preserving persona configuration filenames, machine identifiers, existing connection authentication and interface availability.
- This change synchronizes, validates and submits source only; installed-runtime, browser and phone/glasses acceptance remain separate.
- Fix Qt companion-mode submenu ownership, make observation-buffer tests importable from a clean checkout, align long Grok Bot source tests with the current display label, and use a controlled clock for startup deadline and cancellation assertions.

## 0.3.63 - 2026-10-20

- Collect the Elysia role-centric source: independent role catalog and configuration saves, selectable unbound roles, and navigation ordered Role configuration, Plans and memory, Route configuration.
- Add archive, restore and permanent deletion guarded by references and admitted work, with revisions, idempotent receipts and original-request recovery. Preserve persona.md, personaConfig.json and machine identifiers.
- Audit atomic role-file publication without configuration contents, and reject mutation methods on read-only reference queries so they cannot accidentally restore archived roles.
- Preserve main's unified message-type navigation, scheduled tasks, direct editor creation and remote enrollment. Exclude unrelated companion observation and brief-message changes mixed into the old workspace.
- Source collection, builds and isolated tests only: no installation, activation or Host restart. Production-page and physical-device acceptance require separate authorization.

## 0.3.62 - 2026-10-20

- Make companionship regression fixtures work from a clean checkout by using the system temporary directory for persona, interaction-state and outside-root fixtures, without a pre-existing `.cache` directory.
- Allow 60 seconds for the Windows legacy-process migration fixture and 90 seconds for its test so bounded CIM queries can complete. Exact process ownership, similar-path exclusions and NapCat protection remain asserted; runtime behavior and user configuration are unchanged.

## 0.3.61 - 2026-10-20

- Integrate remote connector 0.2.5 platform enrollment and recovery changes. The enrollment view requires Windows, Mac or Linux selection and installs only the computer client without an installation-time default Agent binding; Mac instructions use a current-user LaunchAgent.
- A fresh ticket repairs rejected credentials on the original node while preserving Agent bindings, directories and explicit disables. A private recovery credential saved before exchange resolves lost responses and interrupted setup without creating replacement nodes. Concurrent setup and configuration changes refuse to overwrite saved bindings.
- Add node-pty POSIX terminals for Mac/Linux, show the remote computer's available Zsh/Bash/sh shells, and preserve input receipts and shutdown cleanup. Developer candidates include terminal/desktop assets so terminal hosts are not omitted.
- Source integration, focused tests and type checks only: no build, installation or restart. Native Mac PTY, login startup and generated-package acceptance remain pending in their target environments.

## 0.3.60 - 2026-10-19

- Collect the uncommitted message-rule UI from the primary checkout: share message-type navigation between the list and editor, include scheduled tasks in the same workspace, and open the editor directly for new rules while retaining existing filters and Notify Agent / Run script configuration.
- Include narrow-screen layout, Chinese/English labels and guides, and regression tests for message-type classification and editor entry.
- Source collection for PR review only: no installation, restart, or merge. Browser and installed-runtime acceptance remain pending.

## 0.3.59 - 2026-10-19

- Remote Agent delivery requires an explicit instance, Agent, provider and full session ID. Connectors advertise explicit-session targeting, idempotency keys bind the target, and no default Agent or configured-session fallback is synthesized. Manager retains ownership of enablement.
- Large catalog publication yields between entries and checks cancellation and read fences before atomic publication. Plan revision hashing uses asynchronous streams and a bounded file cache. Upstream snapshot-consistent plan detail and feedback reads are preserved.
- Plan recovery no longer blocks basic health. LAN discovery and recording-intent restoration start after control-plane publication, and failed catalog watches use capped backoff.
- Source synchronization only: type checking and focused source tests passed. Builds, installation and restarts were excluded by task scope; generated bundles and installed-runtime acceptance remain pending.

## 0.3.58 - 2026-10-19

- Non-empty thread `create` accepts a verified Grok Bot source: a canonical `grokBot:` session ID is checked with the Bot owner and is no longer forced through the Codex task UUID or DSH `session-` shape. That `sourceThreadId` may be up to 4096 characters; Codex and DSH sources stay at 512, and IDs that cannot be decoded or verified are still rejected. A message-adapter `conversationId` remains limited to 300 characters, so a longer Bot session uses `type=agent`.
- After the caller has already been released, a timed-out Desktop open turn can still accept the original request's late success, or record a receipt when the same task rollout shows the original delivery marker, and then commit that original delivery. The delivery ID is not replaced and the message is not sent again.

## 0.3.57 - 2026-10-18

- Scope bound-persona Codex Stop processing to the recovered current persona: plan follow-ups, file-change reminders and completion notices stay within that persona, and recovery failures in other personas no longer block it. An unrecovered current persona still returns `PLAN_STORAGE_STARTUP_UNAVAILABLE` before writes; unbound sessions still wait for full plan recovery.
- Hook cold reads: physical memory reads default to a 45-second per-item budget, adjustable with `RABIROUTE_CODEX_HOOK_READ_TIMEOUT_MS`; recent and consolidated memories build the current snapshot with up to 4 concurrent file reads, only active plans are enumerated, and expired completed plans reuse the existing archive transaction without repeated full scans.
- Memory catalog caching: pages and counts share one asynchronous physical catalog read and the verified body cache; the catalog runs in a dedicated resident reader (concurrency 1, 35-second default, adjustable with `RABIROUTE_MEMORY_CATALOG_READ_TIMEOUT_MS`) that revalidates size, modification time and file identity on every request, rereading changed files and dropping deleted ones. Recall timestamp updates no longer rescan the whole catalog.
- Physical read sharing: recent, consolidated and archived pages, counts and Hook context for one persona share in-flight physical reads; IPC carries the persona directory and checks ownership before use, and unverified snapshots are never reused across requests.
- Plan recovery budgets: 60 seconds per item, 150 seconds per batch and a 180-second no-progress watchdog, adjustable with `RABIROUTE_PLAN_STORAGE_STARTUP_ITEM_TIMEOUT_MS`, `RABIROUTE_PLAN_STORAGE_STARTUP_BATCH_TIMEOUT_MS` and `RABIROUTE_PLAN_STORAGE_STARTUP_TIMEOUT_MS`; child failure summaries and per-stage durations go to the private operation log, and retries still require confirmed exit of the previous child.
- Lease heartbeat admission: synchronous plan locks wait for the renewal thread's first confirmation within the existing lease lifetime instead of failing startup at 10 seconds; no transaction runs before that confirmation, and the normal renewal interval and shutdown confirmation limit are unchanged.
- Not yet verified fixed: the 57 private plan lineage conflicts in production data and the 45000ms production cold-read timeout are not confirmed resolved by this version and still require measured acceptance in an approved deployment window.

## 0.3.56 - 2026-10-18

- Launch HA OS recovery through an administrator-protected hidden launcher so its console is hidden from process creation, fixing the initial flash that can precede PowerShell's `-WindowStyle Hidden`.
- Keep the fixed recovery command, child exit code, exact task/user/privilege binding and launcher-content checks. Refresh existing tasks through foreground Start.

## 0.3.55 - 2026-10-18

- Hide the PowerShell console for Home Assistant OS background recovery. Refresh an existing task through foreground Start with administrator approval.
- Hide console helpers used by NapCat detection, port queries, template extraction, Copilot discovery and installation, and opening configuration files.
- Hide RabiSpeech audio conversion and speaker-model probe processes while preserving their output, timeouts and error handling.
- Include the current Home Assistant OS installer in Developer candidates so upgrades cannot retain the old recovery launcher.

## 0.3.54 - 2026-10-17

- Record accepted 0.3.53 pet installation, scale/first-frame placement fixes, production cross-monitor captures, full airborne looping and 222 passing regressions.

## 0.3.53 - 2026-10-17

- Restore saved placement after the first real animation establishes its canvas, preserving user drags completed while assets were loading.

## 0.3.52 - 2026-10-17

- Restore saved monitor-relative placement after scale changes so shrinking a pet keeps its floor anchor; unrelated setting refreshes retain its current position.

## 0.3.51 - 2026-10-17

- Merge the PR #9 local media inspector and record installed 0.3.50 pet activation, v20 airborne playback, and cross-monitor pixel acceptance.

## 0.3.50 - 2026-10-17

- Fix premature Developer activation rollback by allowing the full 420-second Host startup budget and overlaying updated activation scripts; document pet implementation and deployment status.

## 0.3.49 - 2026-10-17

- Add pickup, launch and looping airborne animation phases with bounded flight tilt and context restoration on landing.

## 0.3.48 - 2026-10-17

- Refresh the pet roster from catalog startup events so an initial empty snapshot recovers automatically.
- Merge Grok Bot automatic authentication and persona selection with the unified desktop release.

## 0.3.47 - 2026-10-17

- Keep the desktop-pet manager alive under the Qt application so enabled pets survive startup.

## 0.3.46 - 2026-10-17

- Add payload-free mutation outcomes for Agent transport, delivery state and migration records.
- Unify desktop-pet runtime behavior: restore smooth cross-display dragging, inertial throws, playback transitions, running and scale preview; preserve native pixel size across displays with DPI-correct strides and bubble anchors.
- Align integration fixtures with explicit Agent targets and plan markers, and resolve launcher paths using the target platform.

## 0.3.45 - 2026-10-17

- Merge persona-specific pet dialogue with Manager-owned configuration and correctly attributed speech transcripts.

## 0.3.44 - 2026-10-17

- Merge persona-aware companion context and continuation, preserving interaction progress and message ownership.

## 0.3.43 - 2026-10-17

- Merge progressive recovery for slow storage with item deadlines, confirmed cancellation, exclusive writers and preserved plan-recovery fixes.

## 0.3.42 - 2026-10-17

- Merge the storage recovery backup, preserving plan-directory retries, page-catalog recovery and role-knowledge refresh.

## 0.3.41 - 2026-10-17

- Include the address-free discovery entry in the portable release contract regression and require its distribution alongside the Host endpoint hint.

## 0.3.40 - 2026-10-17

- Preserve admitted storage mutations after caller disconnect, bound catalog warmup with a longer budget, retain test delivery IDs, share exact QQ reads and quote evidence validation, and document address-free discovery.

## 0.3.39 - 2026-10-17

- Support native Grok room/private delivery and explicit sender identity with exact targets, durable receipt reconciliation, and UI membership validation.

## 0.3.38 - 2026-10-17

- Replace the tray chat view with a persona configuration shortcut, remove retired composer and refresh paths, and retain plan approvals.

## 0.3.37 - 2026-10-17

- Publish a credential-free Host endpoint hint and verify live Manager identity; fall back to captured Host status when the hint is stale.

## 2026-10-14 — Source work log

- Remote client enrollment defaults to no associated Agent. First ticket exchange and normal configuration loading no longer require a Codex task ID; only explicit association discovers a host task. Existing node and Agent bindings are retained. A real CLI child with an empty Agent catalog passed first enrollment, CMD, chunked file and screenshot checks; installed and two-computer acceptance remain pending.

- Remote client 0.2.2 adds host Agent computer APIs: terminal output reads, chunked file transfer, window queries and desktop/window captures remain available when Codex/DSH is not running. Controller RabiPC owns business data, memory, skills and workflows; clients retain connection and execution state under the existing authentication and sole main program. Real-client empty-Agent/blocked-queue HTTP, file and native-capture tests passed; installed and real two-computer acceptance remain pending. See [computer clients](docs/remote-computer-client_en.md).

- Remote connector 0.2.2 adds multiple CMD/PowerShell terminals by default, with create, query, attach and exit actions. Reuse existing connection authentication and the sole main owner; native ConPTY/Job Objects manage child processes. Output streams and input receipts are bounded, with no automatic command replay. Installed and real two-computer acceptance remain separate.

- Remote connector `0.2.1` adds a Windows tray and status window. One main program owns connector, update candidates and tray children, with connector start/stop/restart, reconnect, login startup and recent-state viewing. Existing owners retain private configuration and Manager transport; the tray only exchanges parent-child pipe messages. Add native-menu, singleton, abnormal-exit, startup-ownership and signed-asset tests. Real two-computer upgrades and login startup remain pending.

- Add the experimental `grokBot` Agent adapter, using the existing cloud owner's native HTTP API to read and deliver to real sessions. Reuse the active protected login without creating another Runtime, Bot or routine, or impersonating Codex Desktop. See the [Grok Bot contract](docs/grok-bot-agent-adapter_en.md).
- Fix Desktop message and receipt recognition of source-scoped `agent-<sha256>` delivery identities. Recover a historical UUID suffix only when the original identity and exact prompt hash match, without resending the message.
- Public `threads.send` distinguishes source and target, reports the exact field and repair for complete opaque-ID failures, verifies the source against its real owner, and does not let `system` bypass that check. Stable body `deliveryId` is scoped to the verified source; retries reuse the original operation, changed payloads fail, and unknown outcomes retain original records for receipt reconciliation.
- WebGUI adds Grok service/profile settings, real-session selection, and explicit search, pagination and dedicated refresh. It saves the complete ID, name and owner; edits and saves do not scan. HTTP acceptance, answer completion and QQ/Codex replies require separate evidence. Maturity remains `experimental`.

## 0.3.34 - 2026-10-13

- Linux adaptation follow-up: the source startup script refuses root and notes a missing `xdg-open`; Markdown image rendering on Linux resolves existing Chromium/Chrome/Edge absolute paths; the capability summary and troubleshooting cover Linux Host; optional current-user systemd draft at `examples/linux/rabiroute-host.service`.
- Retry Manager endpoint discovery within a bounded startup/transition deadline, accept usable degraded states, and reliably capture Windows GUI Host output. Connection tools validate legitimate aliases by instance identity and preserve specific failure diagnostics. Dynamic endpoint allocation avoids browser-blocked ports so Fetch can use the selected address.
- Unify configuration API access for local Agents, RabiLink and remote Agents; trusted local DSH connection writes no longer require a browser Origin.
- Allow QQ group-file metadata queries when no read restriction is configured. Preserve explicit lists and empty-list restrictions without generating an empty allowlist during configuration saves.
- Make Manager the sole owner of remote Agent enablement. Remove legacy connector-local gates from the CLI, Hooks and task execution; saving execution parameters does not change enablement.
- Reuse current authenticated local, RabiLink and enabled remote Agent connections for connector release manifests and downloads without requiring a separate node credential. Preserve bootstrap and node-update channels while enforcing disablement and revocation.

- Chat sends check the conversation read cursor first and return recent or incremental messages for confirmation when it is missing or stale. Add per-conversation ordering and unified chat search while reusing existing receipts. Missing authoritative files in an initialized ledger fail explicitly; first sends to empty conversations remain supported.
- Message appends and atomic writes run in the background. Query caches distinguish body-length and title options, preserve message sequence numbers, and read the selected conversation.
- Source patches discover new modules from the current catalog, drain active calls before state migration, and validate dependencies. Repaired sources can retry after compilation failure; build and publication guides use the current compatibility matrix.
- The desktop pet context menu shows its current size and provides a 10%–200% slider with automatic persistence.

## 0.3.33 - 2026-10-12

- The media workspace can select a connected model-service computer. Projects, assets, jobs, and results remain local; only inference uses the peer, and uncertain outcomes retain the original receipt without automatic replay.
- Remote Agents support ordinary request headers and binary or streaming bodies while protecting authentication and transport headers. Startup, crash recovery, and update handoff use one owner and drain old tasks before committing an update.
- QQ group-file receipts capture account and configuration identity before and after upload. Verification accepts original delivery evidence only and reports missing or conflicting bindings. Configurable text-length confirmation is bound to the complete original request.
- NapCat supervision distinguishes QQ login, OneBot readiness, and the instance WebSocket connection. Recovery reuses the bound-account workflow and avoids duplicate launches and configuration writes during health checks.
- Message archive queries use a bounded read cache, and knowledge queries reconcile changed documents. Multiple interfaces advertise one Manager identity, and discovery merges addresses for the same instance.
- Speech and media pages share peer-service selection. DSH plugin names are localized, and synchronous hot-patch helpers avoid redundant revision leases.

- QQ favorite stickers are read from the current account and revalidated before sending. Read tests seed their data directly, and the scan responsiveness test uses production build output.

## 0.3.32 - 2026-10-12

- Companion guidance invites short video/game reactions with silence and recent-discussion context. Static footage is reconsidered after 90 seconds of silence; comments receive a 90-second post-preparation budget. Fresh intervals replace stalled reviews, with distinct quiet and late-comment outcomes.

- All-day microphone leases renew independently from slow frame capture and storage; lease release preserves updated ASR settings instead of restoring stale values.

- Microphone ASR persists independently of the ordered message-broadcast queue. Slow or full delivery queues cannot block the next transcription; stopping cancels pending broadcasts while retaining completed ASR.

- All-day recording commits ASR from completion events without waiting for frame samples. New defaults accept 300 ms voiced phrases and segment continuous speech every 8 seconds; accepted voice no longer advances silence. Companion delivery reads microphone transcripts by frame interval; playback ASR joins the same timeline while recording is enabled.

- Companion mode now continuously buffers frames in memory and selects N visually different frames into a timestamped storyboard. Existing batch ASR transcribes system playback from the same interval. Window changes, pause and restart clear buffers; pet playback excludes audio, while capture and delivery remain independent.

- Companion Agents learn unknown window types, switch poses on reply, and persist process/title classifications across restarts; game titles ignore surrounding whitespace.
- Ordinary delivery defaults to brief current events and situations with on-demand queries. Companion delivery omits duplicate templates, previous observations and general prohibitions.

- Read Codex Hook role sources and knowledge through the bounded storage process. Serialize requests per session; reject late results after unbinding or ownership changes, and do not stamp successful context after read failures.
- Await original evidence before committing critical-fact outcomes, then recheck request identity and requirement revision. Slow storage does not block health requests.
- Read existing plan-advance workflow and policy asynchronously without materializing workflow inside requests. Preserve revision checks and unreadable-storage failures.
- Use an independent DSH authentication exchange for calls with cancellation signals, so one cancelled request does not affect others.
- Source synchronization only; installed-runtime and physical-device acceptance remain separate.

## 0.3.31 - 2026-10-11

- Merge upstream 0.3.30 with local pet, all-day recording, speech and home-device changes. Preserve the public API contract for authenticated remote Agents and request checks after explicit user disable settings.
- Add foreground-window companionship, pet bubbles and local recovery intent. Send current frames through existing Agent Routes; DSH recovery verifies the original session and workspace without replacement sessions or replaying uncertain deliveries.
- Load recording catalogs and day indexes through bounded read workers; explicit reconstruction jobs do not block capture. Retain original events and merge concurrent writes. A single camera process owner uses expiring leases and releases capture on stop or source changes.
- Reuse the existing speech dependency-installation job without repeated downloads after failure. Add session-scoped playback cancellation and deadlines, and per-Agent completion announcements.
- Add filtered, paginated device directories and individual-device queries. Home Assistant recovery preserves existing virtual machines and disks. Move message diagnostics scans to asynchronous reads to keep the control plane responsive.
- Source synchronization only. Installer updates, deployment and physical pet, camera and home-device acceptance remain separate.

## 0.3.30 - 2026-10-11

- Merge upstream and local message, device-Agent and storage changes. Enabled authenticated Agents use public APIs; plan and Route bindings are not additional permission grants, while source sessions retain identity validation.
- Clarify full functionality after connection: only capabilities explicitly disabled by the user in WebGUI or configuration are restricted. Publication checks must not add feature grants, extra credentials or pairing restrictions. Preserve phone pairing and existing leases, with paired HTTP, SSE, WebSocket and renewal verified.
- Fix indexed recording reads rewriting recent previews, Windows short-path installation-root mismatches, and plugin restart races that failed to await old process-lease release after forced termination.
- Align communication-drain, Xiaomi API and bounded-pulse fixtures. Serial heavy-storage regression passed 31 tests, plugin executor passed 5, and Xiaomi API/admission passed 48.
- Align static audits with phone recording, automatic audio-source selection and opaque Relay forwarding; all 4 baseline/mutation tests pass. The Manager READY fixture uses a temporary minimal resource package and existing lifecycle injection without increasing shutdown timeouts, verifying cancellation and clean exit around hung plan startup. Isolated read/write worker regressions pass 45 tests, and Windows installation-failure rollback passes 2.
- Source synchronization only: no installation, deployment, application restart or physical phone/glasses acceptance. Remaining publication gates are subject to final commit evidence.

## 0.3.29 - 2026-10-10

- Add the Agent pet-motion API for logical coordinates, screen corners and active-window corners. Execute each request once, distinguish acceptance, execution, arrival, interruption and uncertain results, and exclude Desktop claim/result endpoints from Agent tools.
- Calibrate walking speed from grounded sole displacement and animation duration, with one clock advancing frames and position continuously. Respect source facing and GIF frame delays, remove extra hops and forced five-second arrival, and refuse walking without a valid gait.
- Add DSH Route session-mode selection through the official DSH preset catalog and owner API. Verify modes on save, resolution and delivery; stop when a started session rejects a switch without silently replacing it.
- Fix persona-context requests for Chinese Route IDs by carrying the ID in JSON while preserving capability, application-generation and Manager-instance checks.
- This is a source synchronization commit. Installed-runtime, real DSH-session and multi-monitor pet acceptance remain separate.

- Source validation: 3013 backend tests (3000 passed, 13 skipped, no failures), all 486 WebGUI tests and 54 pet Python tests pass. Full build, public sample configuration checks and production/full dependency audits pass. Preserve the creation preset in the DSH owner fixture and verify that continued delivery to the same session does not select the mode again.

- Remove two obsolete synchronous-read TODOs from the Manager storage migration ledger after reproducing the same mismatch on HEAD and candidate sources; retain the remaining storage-boundary gates.

## 0.3.28 - 2026-10-09

- Fix Manager health stalls and repeated Host recovery caused by synchronous shared gateway-status.json reads during NapCat polling: bounded background workers perform physical reads while the control plane uses generation-owned snapshots, coalesces refreshes, retains the last successful status with an explicit stale marker on failure, and cancels pending work on teardown.
- Show persona cache and a lightweight date catalog first, then progressively load available daily indexes with up to four concurrent reads. Store the full preview in IndexedDB and rebuild missing or dirty indexes independently; displayed records remain selectable after failures.
- Prevent the live clock from retrying failed history reads. Merge recent and SSE increments without dropping history or the current selection, avoiding loading loops and amplified requests.
- Retain the pet walking, teleportation, settings and resource-pack support from 0.3.27, with stable motion diagnostics.

## 0.3.27 - 2026-10-09

- Read shared pet catalogs through bounded read processes, validate only the selected pack, and copy cache assets in the background. Load cached settings first so NAS reads cannot block Manager health checks.

- Add Pet wandering with an optional active-window destination, four independently selected random corners and a configurable minimum/maximum wait in seconds.
- Play preloaded walking animation on the same monitor and for nearby cross-monitor travel; use fade-out, portal halo and fade-in when cross-monitor distance exceeds the departure monitor diagonal. Focus changes do not immediately trigger travel.
- Pause for locks, dragging, sleep, menus and fullscreen hiding; retain manual placement. Monitor matching supports negative coordinates and mixed DPI.
- Cover settings persistence, randomized waits, corner constraints, walking and teleport interruption; resource packs, packaging, installation and visible acceptance are verified separately.

## 0.3.26 - 2026-10-09

- Read valid all-day indexes without rewriting the recent preview, and load date shards concurrently. Damaged indexes still recover from original records.
- Merge recent records with the live viewport so an empty range response cannot clear saved frames. Reserve the preview-status area to reduce layout shifts during refresh.
- Bound record and image reads to 12 seconds with retry feedback. Persona changes cancel previous requests; capture mutations are never automatically retried.
- Add regression coverage for read-only indexes, refresh merging, image deadlines and cancellation. Full builds, installation and visible acceptance remain separate evidence.

## 0.3.25 - 2026-10-08

### Local feature integration and upstream updates

- Integrate local work on upstream 0.3.24 while retaining the new one-time PC onboarding flow and preserving Linux Host, direct-local QQ message/attachment reads, send receipt recovery and sharded plan history. Authenticated model-directory settings and local-only QQ reads retain separate boundaries.
- Mobile Agent calls reuse recording, transcription, records and playback. Freeze the actual computer and Route, enforce the 90-second input lifetime and reply correlation, list deliverable computer/Route targets, and prevent late replies from playing after hangup. Physical mobile and listening acceptance remain separate from source tests.
- Recording archives use file-change notifications, durable chunks and final-transcription ordering. Speech records include recognized language, emotion and event metadata; installation scripts support lightweight local speech and offline environments.
- Fix high-DPI Windows screenshot previews. Home Assistant all-day recording consumes real events with filtering and deduplication; preserve separate installation, physical action, video and speech acceptance limits.

### Source validation and limits

- Backend regression: 2992 tests, with 2982 passing and 10 skipped. All 473 WebGUI tests pass. Speech and screenshot Python regression passes 126 tests and four subtests; configuration and skill checks pass, and `npm run build` completes.
- Release and operations scripts: 217 tests, with 181 passing, 36 retained as TODO markers and no failures. Windows installation transactions, rollback and uninstall run against isolated fixtures.
- After integrating upstream PC onboarding, all 24 matching onboarding, event, mobile discovery, speech, WebGUI proxy and dynamic-address regressions pass. Prepare and verify the Relay runtime-file package locally without connecting to or deploying a remote server.
- Durable mobile voice claims now emit mutation audit events with digest identifiers only. Audit, privacy and duplicate-dispatch regressions pass. Nine Host tests that require the Linux kernel are skipped on Windows; platform-independent checks still run.
- Android compilation is blocked by a missing SDK. This update publishes source changes without upgrading the installed application or creating a GitHub Release. These checks do not replace physical mobile, speech listening or home-device action acceptance.

### 2026-10-07 — work log

- Developer candidates validate the complete plugin profile, enabled packages and runtime entries before construction and sealing. Incomplete builds with missing plugin directories cannot be published, avoiding missing-package failures after stopping the previous service.

- Shared vacuum remote pulses repeat direction at the verified model's official200ms cadence for WebGUI and Agents. Serialized sends and one absolute deadline prevent slow replies from extending motion; stop cancels further repeats while retaining finally-release and the independent HA watchdog.

- Stabilize video playback with a0.3-second startup margin and normal speed during brief jitter. Only sustained backlog starts gentle catch-up, while major lag permits spaced-out seeks, avoiding packet-driven speed changes and repeated decoder resets.

- Use a low-latency vacuum preview player that follows the latest received frames, bounds retained media and displays playback-buffer seconds in the overlay. This value excludes camera and network delay; end-to-end latency still requires validation.

- Add fixed read-only native vacuum telemetry for verified models: working status, faults, locating flag and LiDAR state. This distinguishes Home Assistant's generic state from the device's remote state without claiming movement or arrival.

- Explicit video opening now queries the current session and reattaches a running preview for the same device and region, avoiding repeated busy errors after the page loses its state. It does not start another camera connection, revive stopped sessions, or take over another device.

### 2026-10-06 — work log

- Read vacuum position through a direct device RPC instead of preferring the cloud cache. Empty values and errors remain explicit; pose update time and coordinate navigation still require hardware validation.

- Add a read-only position-property query for verified vacuum models with strict device, property and response checks. Empty values produce no coordinate; units and freshness remain unverified and point navigation stays unavailable.

- Make vacuum map video a compact floating preview. Playback shows only the picture; pointer and keyboard interactions reveal or hide controls inside it without interrupting the connection. Narrow layouts shrink or align it below the map; password management returns only after confirmed exit.

- Home Assistant installation progress subscribes only while installation is active and releases the connection afterward, leaving browser connections available for video and device control.
- Remote initialization ignores focus loss caused by its loading button. Leaving the window still closes a late session, and focus loss after entry still releases movement keys.

- CS2 video first attempts a LAN path with the cloud-owned device UID, falling back to Xiaomi relay within the same ephemeral media intent without repeating camera entry.

- Remove the five-minute playback cap; video continues until explicit exit or owner lifetime termination. Relay registration rediscovers tokens within the same handshake deadline, with explicit reconnect on failure. Add shared WebGUI/Agent manual remote APIs: pause and confirm active cleaning, initialize remote mode, then W/A/D movement, S stop and release/focus-loss stopping. Stop retains mode; exit is separate. Coordinate navigation remains unavailable.

- First-frame verification now retains a continuous video subscription, avoiding camera disconnect after a one-shot frame read. Subsequent data is read and discarded without recording; exit and IPC lifetime termination release the connection.

- Fix CS2 relay allocation responses being discarded when they include trailing extension bytes. Decode the fixed six-byte prefix and verify port, token and subsequent registration using an independent eight-byte wire vector, while retaining frame-length and source validation.

- Video preview now uses a responsive 16:9 panel, moving below the map in narrow windows. Saved PIN input is collapsed; connecting and playing hide credential controls. Confirmed exit restores replacement/deletion, while uncertain exits retain the session and its feedback.

- Add experimental Xiaomi relay transport for CS2 when valid cloud parameters are available. Retain relay offers on the device subnet as well, avoiding a direct-connection timeout that prevents relay use. Handshake and queues remain bounded; playback continues until exit, with encrypted data passed to the pinned transport. Display connection mode and stage-specific failures without changing network settings. Real video still requires device acceptance; HA query and control APIs are unchanged.

- Video timeouts show their specific reason and the device address with network guidance when the PC has no interface on that subnet. Read-only diagnosis permits routed connections and never changes network settings.

- Correct pv11cn wall and room semantics against the official plugin and render additional hidden, unreachable and obstacle cells. Map clicks now preview obstacle-aware paths for the same file snapshot through a shared read-only API. Changed maps, insufficient clearance and unverified restrictions fail explicitly; no motion commands are sent.

- Add masked input for the existing video PIN, cleared on submission, with optional local encrypted persistence after device verification, automatic reuse, replacement and deletion. Display verification progress and prevent duplicate submission. Verify the PIN and pair video-page entry/exit using the official contract; never set or reset the password. The start receipt exists before verification, so timeouts do not resubmit the PIN.

- Video page entry/exit accepts omitted or empty output under the official no-output contract, while retaining strict device, service, action and success-code checks; PIN verification keeps its separate strict output contract.
- GET `/video/network?deviceId=...&region=cn` returns the owned device localAddress, onLinkInterfacePresent and read time for local-only MISS diagnostics. The same provider resolves the address without returning credentials. A matching local subnet is not reachability or connection proof. This read verifies no PIN, requests no media keys and never enters the video page.
- Trajectory parse failures include bounded diagnostic reasons without raw payloads or parser excerpts; navigation maturity is unchanged.

- Device cards are ordered by open count on the next refresh, with recency breaking ties. History stays in the current browser; clicking does not immediately reorder the list, and unopened devices keep their original order.

- Extend vacuum video preview with explicit start/stop, ephemeral MISS sessions, a pinned Windows transport and original-key receipt lookup. Playback starts only after a real MP4 first frame; audio, recording and movement remain disabled. Closing/hiding the panel stops the session, and an IPC supervisor stops native processes after Manager disconnects. Device compatibility and browser playback still require live acceptance; an enabled camera switch is not video proof.

- Extend the Xiaomi Home plugin with read-only trajectory output and cursor queries for verified get-vacuum-route contracts, using the existing cloud session. Historical points do not establish live localization and no movement command is added. Official package diagnostics and trajectory queries are included in Agent discovery.

### 2026-10-04 — work log

- Add read-only official vacuum package metadata and file diagnostics, reusing cloud authentication, device ownership and HTTPS domain validation with a 64 MiB package limit. Agents receive neither cloud credentials nor download signatures. The map button is named Move robot to target and remains explicitly unavailable until the point-navigation contract is verified.

- Fixed vacuum maps growing beyond the device dialog height. Maps now fit the viewport, offer zoom/reset controls, collapse raw details, and preserve native point coordinates after scaling.

- Xiaomi Setup adds an experimental vacuum map QR connection. Manager owns the protected cloud session; DSH and Codex share read-only devices and raw map files. Downloads enforce size and Xiaomi HTTPS domain limits and carry no login cookies. Bounded version-2 decoding adds grid, rooms, dock and pose snapshots, map display, coordinate selection and pausable5/10/30-second snapshot refresh; actual pv11cn files decrypted successfully. Pose freshness, coordinate navigation and robot audio remain unverified; downloading a file does not establish navigation.
- Xiaomi adds Device list with HA registry-grouped cards, entity capabilities, parameter preview, action tests and original receipt queries. Vacuum details embed refreshed map snapshots; coordinate navigation awaits native protocol verification.

### Unified home-device queries and control

- Query all imported HA entities and discover live actions, parameter schemas and revisions through `resources?includeActions=1` or single-resource `entity-actions`.
- Add `home.entity.action@1` for buttons, numbers, selects, text and positional Xiaomi actions, reusing connection authentication and durable receipts while validating service targets, features, parameters, state and action revisions.
- Distinguish provider acceptance from physical completion and document upstream map, coordinate-navigation and media-stream limits. See the [device API](docs/home-device-agent-api_en.md).

### 2026-10-03 — work log

### Authenticate once and use APIs

- Remove duplicate device control, local script, primary-only send, persona skill binding, media-token and second admin-auth restrictions; gamer, model directory, archive settings, node management and WebGUI key management also reuse connection authentication. API discovery does not grant permissions again; source identity and delivery contracts remain checked. See [connection access](docs/connection-access_en.md).


### Connect directly when already signed in to DSH

- **Connect DSH** reuses saved authorization or this browser's DSH login on the same hostname without entering a key. The login-link input is optional and opens when no valid login is available.
- Only the target instance's browser cookie is verified with DSH and encrypted with its original expiry. Local same-origin checks, revision conflicts, and no replay remain enforced; removal or expiry never silently restores legacy log authentication. Connecting does not create or send tasks.

### Home device and speaker Agent API

- Add device argument discovery, explicit speech bindings, feature-gated media control and read-only receipt lookup by the original key. Settings can add and remove speaker bindings.
- Separate acceptance, state readback, rehearsal, rejection and uncertainty; concurrent requests, restart and lost responses do not resend. Strict arguments and content-free receipts; intent binds HA origin. Legacy digests remain queryable and conflict on resubmission.
- Synchronize bilingual API contracts, discovery and automated regressions; real audibility still requires local device acceptance.



## 0.3.24 - 2026-10-08

### RabiPC one-time onboarding prompt

- Unify public-console onboarding behind Copy onboarding prompt. Issue an application-bound code valid for thirty minutes. The target Agent downloads and verifies pinned client hashes, redeems the code, preserves its independent identity, saves private connection settings, and starts through its original Host before verifying presence.
- Relay stores only hashes of enrollment codes, recovery proofs and long-term PC credentials. One durable commit consumes the code and grants access, with original-request recovery, expiry/replay rejection, account isolation, device identity checks, and immediate event/tunnel closure on disconnection.
- Back up configuration, detect concurrent edits and fully read back writes. Supply codes through stdin and clear them from the private request record after success. Collapse ordinary settings and logs; isolate legacy token and glasses-SN operations in a developer compatibility page while retaining released client contracts.
- Add RuntimeOnly and PrepareOnly deployment modes to prepare and publish Relay runtime files while preserving remote WebGUI, OpenAPI, Caddy, accounts, applications and queues. Synchronize bilingual onboarding, recovery, access and deployment guidance.

## 0.3.23 - 2026-10-08

### QQ read APIs and synchronization of local changes

- Add QQ history pagination, original-message and attachment downloads scoped to a Route and conversation. Fall back to bounded history when original-message lookup expires, return attachment links and content SHA-256, distinguish video from thumbnails, and hide NapCat credentials and local paths.
- Allow direct local management reads only; reject LAN Agents, Relay and P2P proxies. Bound concurrency, response sizes and deadlines. The desktop Profile exposes diagnostics and Agent APIs before READY so identity checks do not encounter an unregistered `/meta`.
- Integrate QQ receipt verification, reconciliation against the original request and account identity checks, plus managed group-file queries; do not resend unconfirmed deliveries. Shard plan history by file size while preserving record order and migration/recovery checks, with matching feedback and memory-search support.
- Retain unpublished ordered text, image and Markdown-image sends and scoped memory consolidation. Markdown disables scripts and external resources, local images require allowed directories, and builds include the pinned renderer and license.
- Merge Relay application navigation and device-log source/level/content filters while retaining upstream glasses-profile editing and uncertain-write receipt recovery. Synchronize bilingual contracts, documentation and version surfaces; preserve upstream 0.3.22 and Linux Host updates.
- Update MCP SDK to 1.32.1 and Vue/source-map dependencies to audited patched versions; the full dependency audit reports zero vulnerabilities. Make the Host cancellation test wait for helper startup before cancellation, preserving descendant-exit and lease-cleanup assertions.
- Use the Windows system registry executable for machine identity and retry one cold-start timeout within a bounded budget. Standalone `/meta` and `/health` publish their per-process identity; read-only acceptance checks live/required readiness and permits unrelated degradation.
- Source publication, installed-runtime checks and physical-device acceptance remain separate. This change does not create a GitHub Release or send chat-platform messages.

## 0.3.34 - 2026-10-13 - Linux Host (2026-10-07)

- Add a Linux source-start script and minimal Host: build, run the existing WebGUI in background/foreground mode, and query status, open, restart, or quit through a live loopback control connection. Preserve structured READY, dynamic addresses, and `/meta` runtime identity validation.
- Use util-linux `flock` kernel FD leases for Linux single-instance ownership and a per-run token in a `0600` control descriptor. Add bounded recovery, signal-based process-group teardown, and shutdown requests on parent IPC loss. Full descendant containment still requires optional, manually configured systemd `KillMode=control-group`; no service is installed automatically.
- Read-only mode does not create persistent tunnel keys. RabiLink retains its manually supplied verified Relay address and application-token setup. Synchronize bilingual startup, security, and runtime boundaries; add no Windows/Qt tray features and claim no real Relay, two-device, or endurance acceptance. Version remains 0.3.22.

## 0.3.22 - 2026-10-03

### Unify service access after RabiLink connection

- Authenticated connections in the same application allow services actually provided by the PC: speech, personas, resources, Manager administration and knowledge reads/writes. Keys are exchanged and pinned automatically; application isolation, current connection scope, encryption, instance identity and local Host ownership remain enforced.
- Remove the speech permission toggle, local knowledge MCP secret and role/tool/device grant forms. Knowledge reuses existing Manager APIs and receipts. Normalization removes retired permission fields; old knowledge-grant APIs report migration status, and historical data no longer decides access.
- Compatible online speech peers awaiting a handshake can be selected and connected automatically. Offline, older versions and unavailable services report separate states. New PCs use application-access capability and the unified handshake; older phone/glasses bootstrap wire kinds remain protocol compatibility only.
- Speech and knowledge readiness update on startup, actual owner events and reconnection. Service loss revokes readiness without idle capability polling. Speech warmup and model-state changes publish capability-change events.
- Synchronize bilingual contracts and examples, and update shared knowledge SDK closure for Windows, developer candidates and Relay. Writes retain stable idempotency keys, bounded receipts and no replay. PC and Relay both require updates; source/local tests do not prove public Relay deployment or physical dual-PC acceptance.

## 0.3.21 - 2026-10-03

### Reset instance IDs and prevent copied PC identities

- Add **Reset instance ID** beside the RabiLink configuration identity. After confirmation, Host stops the current generation, backs up and generates a new GUID and Ed25519 connection key, then starts a new generation. Preserve the name, server connection, application token, Routes, personas, history and independent Agent node identity.
- Fence reset with the current GUID, generation and stable operation ID. Acceptance is not completion; the page waits only for this operation and reads the new identity after completion. Reject remote Agent, Relay, P2P and cross-site reset requests. Never expand device grants or automatically replace another device's pinned old public key.
- Bind identity to operating-system machine identity in configuration and local runtime data. Check GUID, key and ownership before startup. Reject newer configuration copied to another PC; preserve and bind unmarked legacy identities on first upgrade, requiring an explicit reset for existing duplicates. Complete OS clones retaining the same machine identity still require manual handling.
- Persist multi-file transaction records, private backups and sanitized receipts. Host recovers interrupted resets before startup; independent file changes or unconfirmed recovery fail closed. Update bilingual operation, architecture and recovery guides and add copy/reset/rollback, Host-contract and page-state regressions. Source and local acceptance do not replace real two-PC persona delivery acceptance.

## 0.3.20 - 2026-10-02

### Show PC versions and distinguish the local persona source

- Show each PC's advertised RabiPC version in the RabiLink device list and label the local device. Older devices without a version advertisement show an unknown version; the local version is never used to infer a remote version.
- Show the local device name and version, plus remote versions, in the persona source selector. The current device remains the local option rather than another remote PC, avoiding a remote persona reference to the same device.
- Pass PC versions through existing RabiLink capability advertisements while preserving application authentication, device ID and GUID checks, and capability-based upgrade checks. Versions are display metadata and do not grant permissions or replace feature capabilities.
- Synchronize bilingual operation notes, version logs and version surfaces, and add regressions for advertisements, unknown versions, local labels and persona source presentation. Actual two-PC persona delivery still needs acceptance after updating both running installations.

## 0.3.19 - 2026-10-02

### Local Routes referencing remote personas (experimental)

- Add `agentRoleDeviceId` / `AGENT_ROLE_DEVICE_ID` references and page selection of source PC and persona. Retain local message inputs, the actual handling Agent, workspace and Route auditing, without a local persona replica or same-name local fallback.
- Add the source-PC `persona-reference-v1` capability and bounded `GET /api/roles/:roleId/persona-reference` reads with persona text, normalized message configuration, revision and Manager identity. Actual delivery reads remote message rules and context budgets while checking both identities, Route capability and pinned device public keys.
- Reuse authentication for the same RabiLink application through local managed `POST /api/rabilink/peer/persona/bootstrap` to exchange keys automatically, then reuse LAN/P2P/Relay selection. Open only the fixed allowlist of the `persona` service, without requiring a new manual full `manager` grant, and preserve existing manual restrictions. Persona and knowledge writes, schedules, scripts and message delivery are outside this service's permissions.
- Remote schedules, scripts, plan secretaries and memory consolidation do not run locally because of the reference. Persona Hooks reject same-name local material for ordinary remote bindings and older mixed bindings. Query knowledge through source-PC read-only persona interfaces. Add `POST /api/roles/:roleId/persona-reference/language-style`: the source checks text using stored configuration and rechecks revision, without accepting a caller-supplied style address. Preserve the explicit one-send `styleValidation=0` contract while still requiring remote configuration reads, identity checks and authentication.
- Add save/reload, same-name isolation, failure-closure and page-state tests and bilingual operation/API documentation; update public Rabi example knowledge and the pending acceptance plan. Synchronize the version to 0.3.19; older source PCs need an upgrade. Source submission, installed-package updates and complete delivery, recovery and sustained operation across two real PCs require separate acceptance.

## 0.3.18 - 2026-10-01

### Fix dependency security vulnerabilities

- Update transitive `axios` from `1.18.1` to `1.20.0` and development dependency `brace-expansion` from `2.1.4` to `2.1.7` within the existing dependency ranges, addressing the high-severity findings in the current dependency audit.
- Preserve direct dependency declarations and feature contracts; synchronize the repository version, lockfile and bilingual README. This source commit does not update installed applications or claim physical-device acceptance.

## 0.3.17 - 2026-09-29

### Integrate plan advancement and repair the Windows release pipeline

- Merge persona status descriptions, batched DSH session status reads and advancement-check totals, preserving dispatch-time checks and queue delivery to the original session.
- Use one explicit local output directory for Windows packaging, workflow artifacts and Release uploads, fixing missing installer artifacts.
- Upgrade official GitHub Actions to Node 24 runtimes and pin full commit SHAs, removing the Node 20 deprecation warning and mutable action references.
- Build the Agent runtime before tests and separate dependency installation, build, tests and configuration checks so any failure blocks publication.
- Preserve the mainline 0.3.15/0.3.16 recording archives, knowledge tools and fixes. Keep the historical v0.3.17 tag unchanged rather than repointing it to this integration.

## 0.3.16 - 2026-09-29

### Mobile recording archives, controlled knowledge MCP and glasses Agent configuration

- Add recording archive contracts, immutable audio objects, strong receipts, owner-scoped catalogs and asynchronous ASR jobs. Integrate sample clocks, durable audio chunks, archive coordination, chunk-based playback and settings on Android. Preserve local originals, keep automatic cleanup disabled and do not migrate historical recordings automatically.
- Add an experimental knowledge MCP using dynamic Manager identity checks and shared plan/memory contracts. Keep the PC knowledge bridge disabled by default, enforce device/role/tool/write permissions, and retain stable idempotency keys and reconciliation for uncertain writes.
- Extend Relay mobile management with glasses Agent profiles, Skill/MCP references and knowledge grants. Add AIUI profile application state, paginated and spoken tool results, write confirmation and bounded HUD text; saving a profile does not prove that a device applied it.
- Add WebGUI knowledge bridge settings and persona Skill browsing. Preserve strong ETags, idempotency keys and exact receipt states in the remote Agent client, with denial-path regression coverage.
- Complete Windows and Relay runtime dependency manifests for knowledge contracts and modules, support reviewed source hash manifests, and synchronize bilingual documentation, operational limits and regression tests.
- Fix ordinary device changes leaking through Xiaomi Home significant-event mode while preserving explicit monitoring. Create recording folders through asynchronous catalog transactions with read-only, replay and rollback coverage, and remove the fixed-persona fallback when opening recordings.
- Add privacy-bounded mutation audits for recording archives, bindings, catalog caches and ASR job publication. Move Xiaomi event history to a bounded asynchronous append port while preserving its file and timestamps; update portable Windows dependency assertions.
- This is a source commit, not installation, deployment or physical phone/glasses and LAN/P2P/Relay acceptance. See the feature documents for experimental status and migration limits.

## 0.3.15 - 2026-09-25

### Rokid BLE Ping protocol, AIUI mobile interaction and Xiaomi Home cascader enhancements

- Add Rokid BLE Ping protocol implementation, server, and probe activity, with unit tests for glass text delivery and protocol packets; all-day recording and foreground conversation service gain boot startup and restoration test fixtures.
- Enhance AIUI mobile client home page interaction, expand voice command handling, runtime policy and configuration surfaces, provide Craft browser upload helpers and runtime smoke checks, and introduce the standalone BLE Ping probe package.
- Extend WebGUI Xiaomi Home settings with device cascader menus and responsive automation card grids; harden Xiaomi Home artifact storage and event logging, and update Home Assistant OS installation scripts with regression tests.
- Expand WebGUI persona template and RabiLink pages with multi-device state and media video playback; Manager route catalog strengthens startup lifecycle and desktop control endpoints.

## 0.3.14 - 2026-09-23

### Plan-read performance and Agent API diagnostics

- Use bounded asynchronous cold reads, event-driven invalidation and rebuildable catalog checkpoints. Shared initialization survives caller cancellation and returns explicit 503 retry guidance rather than a false empty list. Read-only publication no longer advances the write fence, and reads overtaken by managed writes are rejected.
- Retry initialization serially within bounds, clear cancellation timers and preserve applied filters when facets change. Traversal search retains per-field matching and workflow presentation reuses batch projections.
- Add Agent API help, send-channel parameters and upload contracts with explicit coverage gaps and readback rules for uncertain writes. Discover DSH dynamically and distinguish connection configuration failures from business authorization denials.
- Strengthen managed shutdown, environment handling and rolled-back transaction archival checks in Windows installation transactions; synchronize bilingual operations documentation and regression cases.
- Publish incremental source improvements as requested, without requiring the original strict latency target for this publication. Recorded same-directory cold-read diagnostics improved from about 119.5 to 43.15 seconds; after removing periodic scans, an interval hot read of 100000 records took about 1.14 milliseconds. These diagnostics are not full HTTP or installed-runtime acceptance. The latest 1000-record HTTP test still has three p95 groups above the original 300-millisecond target; strict 100000-record performance acceptance is not claimed. SQLite files remain isolated experiments outside the production read chain.

## 0.3.13 - 2026-09-22

### Merge upstream updates while preserving public plan and Agent improvements

- Unpublished candidate: integrate local work on the 0.3.12 baseline, retaining 8 initial plans, at most 50 per manual load and bounded event refresh. Remove duplicate full-catalog refresh introduced during conflict recovery; the focused page regressions pass 21/21.
- Fix repeated workspace normalization losing Windows drive-root identities. Plan advancement restores the previous receipt and run count by reservation identity when failure occurs before invoking delivery; attempted deliveries with unknown outcomes retain replay protection.
- Enrolled nodes may verify connection identity through exact `GET /meta` without gaining management business access. Automatic enablement does not override an explicit local connector stop. Complete the real connector handshake fixture and retain exact-session and disablement regressions.
- Plans gain embedded views, workspace queries, categorized step resources and history with verified source identities. Automatic advancement uses a dedicated endpoint, releases unsent reservations and retains replay protection for unknown delivery outcomes.
- Fix shared identity verification incorrectly rejecting concurrent diagnostics. Downloads verify the dynamic endpoint first, pin preflight, transfer and postflight to that origin, and reject instance changes after discovery.
- Message history deduplicates before filtering and sorts only surviving records, preserving the earliest-record winner for conflicting copies. Time-range query guidance requires explicit Unix-second boundaries rather than treating invented keywords or limits as complete coverage.
- Plan attachment limits apply to newly added content per batch; retained attachments do not consume that batch again. Step resource records remain immutable. Remote JSON bodies retain the 1 MiB ceiling; automatic enablement does not relax it.
- The exact staged code was exported for isolated verification: complete build and TypeScript checks pass, together with 84/84 connector tests, 368/368 page tests and 26/26 skill/storage-audit checks. Instance end-to-end testing passes after building the management runtime. The working-tree script suite has 176 passes, 36 TODOs and zero failures; dependency audits report zero vulnerabilities. The isolated complete backend regression reports 2502 tests: 2495 passed, 7 skipped and zero failures; the upload fixture now supplies the live signal required by strict readiness validation. Nothing has been installed or deployed; cross-machine and 100000-record end-to-end performance acceptance are not claimed.

## 0.3.12 - 2026-09-21

### Complete-folder downloads for an explicitly selected persona Skill

- This is a source-only publication explicitly requested by the user. The integrated candidate passed static gates and five offline regressions. Dependency downloads are blocked, so integrated TypeScript checks, complete dynamic tests, new dependency security audits (SCA), build and deployment remain unverified. Tests of the earlier standalone patch do not establish acceptance of this integration. No installer is published.

- Add `GET /api/roles/:roleId/skills/:skillId/download` with the `/roles/...` alias, retaining existing node/Agent permissions and exact persona Route binding. ZIP downloads preserve original bytes, hidden files, scripts and empty directories; a flat Skill contains only `SKILL.md`. Other Skills are neither guessed nor followed.
- Build the archive in a bounded child before streaming it. Within the trusted source-owner boundary, reject links, non-regular files, duplicate/conflicting paths and source changes. Limits are 16 MiB per file, 64 MiB of source data, 4096 entries, depth 32 and a 68 MiB ZIP, with at most four leases spanning generation, transfer and quarantine, and a 30-second post-generation transfer deadline. Unconfirmed termination or failed cleanup retains admission and never deletes live-worker artifacts early. This is not protection against arbitrary malicious concurrent replacement by a source-directory writer.
- The existing Rabi Agent CLI gains `--output` downloads using the original node credential, Agent ID and before/after identity checks. Streamed length, hash and ZIP-signature validation precedes hard-link publication without overwriting an existing file. Choose an absolute path outside the installation with an existing parent directory. Unsupported hard links fail; there is no automatic extraction, execution, retry or overwriting fallback. A cleanup error with `committed:true` requires checking the existing file first.
- Pin the MIT dependency `yazl@3.3.1`; deployment requires a complete immutable release containing the new dependencies. Server publication, updating the existing Mac or other remote connector, and the currently trusted connection address remain separate acceptance conditions. Automatic LAN relocation is excluded, and public Relay large-binary transport and real Mac downloads are not claimed as accepted. Downloading a script does not establish its executability on the target system.

## 0.3.11 - 2026-09-21

### Bounded plan refresh, WorkBuddy integration and public Skill synchronization

- The plan page reads 8 initial items and at most 50 per explicit load-more action. Scrolling only reveals loaded cards instead of draining the catalog. SSE notifications coalesce into one in-flight and one pending refresh; list and event refreshes cancel stale work on hiding, persona changes or filter changes, and events reload only the first page with a notice. The backend publishes committed `roleId`/`planId` notifications through the existing authorized event stream, releasing subscriptions on slow connections or failed ready/keepalive writes without adding role-level authorization guarantees.
- The WorkBuddy thread bridge lists, reads and delivers to existing tasks. Workspace filtering precedes SQLite ordering and the 10,000-row limit, while exact-ID reads and resolution are no longer hidden behind a global inventory cap; create and rename remain fail-closed. Hook probing uses a bounded asynchronous process and a shared home resolver, preserves deny decisions and tool input, sanitizes diagnostics, and distinguishes installation writes from confirmed context. This is not real-host delivery acceptance.
- Add public Skills, bilingual references and catalog checks, aligning current Manager identity, layered health contracts and identity-resolution guidance. Skill synchronization defaults to dry-run and requires explicit opt-in. It rejects linked paths, overlapping roots and bidirectional file/directory path-shape conflicts, including empty directories, before writing, retaining external snapshots. `--adopt --apply` authorizes source-projection replacement, not merely baseline registration; the batch is not atomic and does not automatically update persona or host assets.
- Preserve boundary newlines during NapCat text-chunk conversion without changing approval text, CQ safety checks or idempotent receipts. Update older synthetic fixtures to independent node credentials and current session-catalog/identity contracts, avoiding waits for already-exited children. Speech tests replace only the final external-delivery boundary and retain the production test-isolation guard. Instance end-to-end tests require the plugin runtime to be built first.
- Keep bounded termination timers referenced while explicitly stopping storage children, Manager resources and manually triggered processes, so closing the last external handle cannot abandon the pending stop result. Idle children and background scans, heartbeats and retries remain non-blocking. Add isolated-process exit regressions and finite, rejecting, cleaned-up deadlines for deliberately stalled test fixtures; align workspace-isolation, state and path fixtures with current contracts without relaxing production safety boundaries.
- Restore UTF-8 BOMs in both wearable synchronization scripts for Windows PowerShell 5.1 parsing without changing their bodies. Managed plan attachments retain the storage owner's canonical-path, regular-file and containment checks while removing duplicate Manager-parent I/O; keep the migration ledger and send-authorization boundaries, with a directory-link escape regression.
- Add pagination, SSE, Hook-permission, path-safety and shape-conflict regressions while retaining the 0.3.10 package-root wiring and directory-Skill boundaries. LAN automatic discovery, 100,000-record performance acceptance, mounted-browser acceptance and actual deployment are not included; cross-machine use still requires installing the corresponding version.

## 0.3.10 - 2026-09-21

### Packaged resources and directory-form persona Skills

- Wire the Manager public resource catalog to the current installation's `packageRoot` for public Skills and allowlisted documents, rather than the writable state directory. Split package/state layouts no longer produce an empty resource list merely because the wrong root was scanned. Existing authentication, file allowlists and path boundaries remain unchanged.
- Persona Skill lists and details support existing flat Markdown files and `SKILL.md` entries in immediate child directories. Directory entries without an explicit ID use their folder name. Directory and entry checks use `lstat` and canonical-path containment to reject symbolic links, junctions and paths outside the Skill root while preserving flat-file compatibility. Only the entry body is indexed and read; this does not add HTTP download or execution permissions for sibling `scripts/`, `references/` or other dependencies, or copy private Skills into the public repository.
- Add package-root wiring, split-layout and three directory-Skill regressions, and synchronize bilingual LAN resource troubleshooting. Other Hook guidance, Skill distribution, plan SSE and runtime configuration changes are outside this version. Installation and cross-machine use still require deployment of the corresponding version.

## 0.3.9 - 2026-09-21

### Plan pagination and knowledge-page state

- Plan-page reads carry an in-process invalidation revision so requests after managed writes do not coalesce with an older revision. Unchanged catalog metadata and workflow presentation are reused to reduce repeated body reads. Periodic reconciliation still checks complete metadata; unknown file events and read failures retain conservative handling, without promising an atomic snapshot of arbitrary external writes.
- Persona counts and Skill list/detail reads use the existing bounded interactive reader pool instead of waiting directly behind catalog batch jobs, without raising resource limits. Disconnected Skill requests are cancelled; a busy pool or timeout returns 503 rather than a false empty result.
- The knowledge page distinguishes not-yet-loaded data, read failures and genuine zero results. Unknown counts show `—`; failures retain and label previously loaded data and offer retry instead of showing a green success or a no-matching-plans state. A failed first page does not start further automatic page loading.

### Isolated history reads and approval consistency

- Message history, send-context review and exact source recovery run in bounded reader processes instead of synchronously scanning history in the Manager HTTP thread. Existing filters, unique-source matching and attachment-evidence checks remain. Transport limits, changing input files and read failures reject the operation rather than truncating approval evidence.
- After asynchronous reads, approval and send validation recheck the requirement, source, reviewing session, expiry, request fingerprint and context version. The existing idempotent send service remains the delivery owner: only completed receipts permit controlled replay; pending or uncertain receipts cannot authorize a new send, and a receipt disappearing during replay cannot trigger another delivery.
- Before LAN Agents read persona Skills, the service checks persona ownership against the existing node/Agent Route configuration. An unconfigured persona returns 403, without additional per-Skill grants or changes to local management authentication.

### Acceptance scope

- This change includes regressions for isolated health responsiveness, cancellation and timeout cleanup, approval races, transport limits, persona Skill authorization and knowledge-page failure states. Build, deployment and live stability must still be verified separately against the final candidate; source tests are not runtime evidence.
- A production search index for 100,000 records and private persona Skill-package completion are outside this completed scope. Experimental indexes and local evidence are not released as production implementations. Large-history reads can still time out; isolation does not promise instant responses at every scale or establish that all automatic-restart causes are eliminated.

## 0.3.8 - 2026-09-21

### All-day recording review and capture restore

- Review shows only ASR events with successful, non-empty text. Raw recordings remain durable but stay out of the event list, timeline, filters and previous/next navigation. Events keep their original capture time and stable IDs rather than transcription-completion time.
- Event lists paginate with a bidirectional `(startedAt,id)` cursor across empty dates to the real bounds. Desktop adds `GET /recent` and a rebuildable `recent-preview.json` so the first paint does not wait for the day index. Original records are not deleted.
- Enable intent is persisted locally and restored for that persona on the next start; turning the master switch off clears it. One computer records for one persona. Sources can change while running, and a microphone failure does not stop screen or camera sampling.
- Mobile events share `transcriptionState` (`pending` / `processing` / `ready` / `empty` / `error`). The phone review toolbar adds previous/next event controls plus independent type and device-source filters. Timeline zoom is 3 seconds to 24 hours.

### Media workspace progress and model layout

- Generation cards show the current ComfyUI stage, that stage's real percentage, sample steps and elapsed time. Stages without a count use an indeterminate bar and never estimate whole-video completion or remaining time.
- Only one model root is saved; image and video weights are read from catalog categories. Initialization shows download size, additional disk use and free space before an explicit start.
- First and last frames no longer need to match the output size. The workflow scales them proportionally and pads them to the selected size without cropping or stretching.

### Home Assistant OS and speech launcher

- Xiaomi Home Setup on Windows can install a local Hyper-V Home Assistant OS: it checks and enables Hyper-V, downloads the official stable VHDX, verifies SHA-256, and publishes only `127.0.0.1:8123`. The path is fixed in the local runtime directory and is not supplied by the browser. Existing unmanaged VMs are left unchanged, and no LAN firewall rule is created.
- Packaged RabiSpeech uses a stable `runtime/speech/RabiSpeech.exe`. Identical bytes are left in place; content changes replace the file atomically. A running executable is reported as an error rather than falling back to a versioned path, so ordinary updates do not create a new Windows firewall identity.
- Developer candidates copy `rabispeech` code and scripts when speech requirements are unchanged; a requirements change still requires a full release.

### Repository and release

- Version incremented to `0.3.8`, keeping `package.json`, `package-lock.json` (top-level and `packages[""]`), and both README badges and body version statements aligned.
- Chinese and English Xiaomi Home, all-day recording, media workspace and Windows launcher documents follow the behavior above.
- Device and installation acceptance remain separate. This source-version increment does not publish an installer or establish physical-device acceptance.

## 0.3.7 - 2026-09-20

### Local DSH discovery

- DSH scan no longer treats the documented default `http://127.0.0.1:3080` as the install signal. A local `DSH_HOME`, web profile, or `dsh web:` launch banner is enough to report installed; the live loopback origin is read from `logs/web-host.stdout.log`, and login tokens never enter the scan payload.
- When a saved address is down and another local instance is healthy, session listing uses the discovered origin and warns that the saved address did not respond. Empty-address delivery uses the same discovery instead of silently hitting port 3080.

### All-day recording, mobile review and speech

- Atomic recording and resource-cache writes now use the shared audit sink with started, committed and failed outcomes. Audit records contain path hashes rather than transcripts, media contents or raw paths.
- Added persona recording settings and timeline review. Desktop microphone, screen, window and camera sources default to off, require an explicit start, and do not resume after Manager restart. Daily event files use rebuildable indexes without automatic deletion of raw records.
- Mobile transcription events synchronize source times, text and playable audio through authenticated resources transport. The retry queue is independent of ASR acknowledgements. Mobile lists retain browsing position; desktop review adds a wide preview and linked timeline.
- Unified native multi-monitor capture, reused the RabiSpeech microphone owner with leases, clarified offline remote playback, and separated installed code from speech dependency paths.

### Local deployment and legacy synchronization retirement

- Xiaomi Home settings now expose local Home Assistant container detection, installation paths, explicit startup, auto-start configuration and readiness. Operations target verified local official-image containers; Home Assistant login and Xiaomi OAuth remain platform-owned.
- Removed legacy persona synchronization pages, writable services, Relay proxy and automatic merge jobs. Authorized Peer RPC, read-only persona manifests and startup recovery of prepared plan-storage transactions remain. Existing private data is preserved.
- Device and installation acceptance remain separate requirements. This source-version increment does not publish an installer or establish physical-device acceptance.

## 0.3.6 - 2026-09-17

### Antigravity as an Agent target

- Added the `antigravity` Agent adapter. A Route can select it as its message-processing Agent, and it declares message processing, plan-assistant sessions, memory consolidation, hooks and delivery-receipt recovery. Delivery runs through the host's own `agy agentapi` subcommands (`send-message` uses system identity, `new-conversation` uses user identity) instead of driving the desktop renderer; lifecycle hooks and the transcript log are verified on both the desktop app and the CLI.
- The Antigravity desktop app owns the session. RabiRoute does not reason on its behalf and starts no fallback runtime. The gRPC address and CSRF token belong to the running instance and are read at call time rather than configured; a binding stores the conversation ID and owner type and resumes the same ID after restart. The adapter stays experimental until address and token discovery prove stable across host upgrades.

### Primary Agent targets and DSH authorization

- The primary Agent is now an explicit target (local / remote + provider + instance), replacing the previous implicit Codex-or-DSH split. Send permission, plan-assistant session filtering and instance thread routing all resolve from that one target, and a new adapter becomes eligible simply by declaring its capability.
- Added the shared `routeAgentTargets` contracts and `resolvePrimaryAgentTarget`; remote Agent add, remove and select converge in `routeAgentTargetEditor`, with mutual exclusion enforced by `routeAgentOperationGuard`.
- DSH connections now require explicit local-user authorization: the user submits the current login link in exchange for a credential, and the link is never persisted or returned. Single-use token, cookie name and `SameSite`/expiry attributes are validated, and connection changes use revisions for optimistic concurrency. Log exchange remains only as a one-time migration path; a disconnected or expired protected record no longer falls back to reading logs.

### Interface consolidation

- Added the RabiLink page, which gathers Home, remote Agents and Configuration into three tabs. Home is a read-only view that reads the current in-app computer name, identity, online state and services through Manager. It does not embed the management page, demand a second login, return the token to the Home browser or write it into the URL, or escalate privileges. A failed connection or read is not shown as zero devices or first-time initialization; administrators still log in separately under `/manage` in a new window.
- Removed the remote Agent add entry, quick-setup shortcut and legacy password connection panel from Route and quick setup; remote instances connect through Agent targets. Removed the standalone glasses/watch/band entries from message endpoints, Quick setup and Route; device settings belong to mobile recording. Unified recording-event delivery remains pending; existing client transport stays compatible.
- Desktop Settings now configures a resource-cache path, validates that the directory is writable and preserves old location indexes; mobile can independently configure computer caching and local retention.
- Removed the legacy "task end event / local announcement" contract and its WebGUI card. TTS announcements are now configured with the persona automation hooks in the same place and share event-delivery rules and Outbox receipts with group messages; new rules default to off.
- The focused plan-feedback view, navigation layout and theme styles were adjusted accordingly, knowledge pages gained pagination recovery, and Chinese and English copy were kept in sync.

### Mobile (0.3.45-dev – 0.3.49-dev)

- ASR settings support draggable computer priority and offline fallback, independent of the message computer; after RabiLink authentication, audio prefers LAN, then P2P, with encrypted relay fallback.
- Recording cards show pending, processing, retry and per-event text, and history playback refreshes results. Saving a nonempty ASR directory enables future transcription and backfills retained local events.
- Added recording storage management with total usage, category breakdown, available device space and background refresh; Desktop Settings configures the resource-cache path and playback downloads resources on demand.
- Fixed an empty mobile ASR directory after the PC starts before ASR is ready: local capabilities are rechecked every 30 seconds, changes update RabiLink, and stopping sharing cancels checks.
- The recording screen now leads with a full-width 16:9 preview and drops the separate title bar. Tapping the preview toggles the control layer, and a thin ticked timeline and track legend overlay the preview bottom while retaining dragging and pinch zoom. Controls never change layout height.

### Repository and release

- Bumped the version to `0.3.6`, syncing `package.json`, `package-lock.json` (both the top-level and `packages[""]` fields), and both README badges and version statements.
- Added the Antigravity adapter plan and the mobile recording/event boundary documents in Chinese and English, indexed them from `docs/README.md`, and updated the related capability maturity statements.
- The Windows release manifest covers the new resources; developer candidates and installer packages continue to exclude tests and private files.

## 0.3.5 - 2026-09-17

- Remote Agent enrollment now uses single-use tickets and individual node credentials. Manager grants access per instance and Agent, disabled by default, with revocation, strong ETags and idempotent receipts. Controlled APIs, public skills, source identity and uploads retain separate checks. Uploading never sends a file automatically; group-file delivery verifies the managed file ID, SHA-256 and channel receipt.
- The connector adds API and upload commands, with current-session discovery guidance from hooks. Signed content digests identify updates; stable launcher and hook pointers switch only after candidate READY. Windows packages include public skills and connector transport modules; developer candidates exclude tests and private files.
- Migration: shared-credential nodes must re-enroll and verify old-key revocation. Older semver-only connectors require one new bootstrap while preserving node and task bindings. Existing individual credentials do not redeem another ticket. Remote formal replies, cross-remote delivery, physical dual-PC group-file delivery and legacy-node migration acceptance remain pending.
- Plans add an independent approved marker and persist structured answers for editing. Feedback and marker changes commit together; only confirmed delivery of the same feedback against an unchanged plan returns it to analysis. A focused pending-feedback view combines approvals and requests for information, retaining drafts while switching items within the current page.
- Android 0.3.38-dev (versionCode 41) integrates timeline and audio/video playback, automatic audio-source selection, real PCM waveforms, sound-event splitting and threshold settings. Light, dark and system themes share the theme source; multiple computers can be saved and selected. Historical records and processing policies are preserved. Physical multi-computer, glasses audio, end-to-end PC transcription and all-day endurance acceptance remain pending.
- README and documentation navigation separate user tasks from developer maintenance. A project-skill catalog and drift checker preserve downstream local rules. Planning guidance clarifies existing task bindings, workspaces, feedback reads and owner-side status updates.

- Submission validation: related backend regressions passed 326 tests with 2 skipped; WebGUI passed 323, connector/package/theme contracts 67, and Android unit tests 152. Root `npm run build` and the slim APK build passed. Dynamic Manager contracts passed 5 tests; the skill-drift script correctly reports missing copies and fails its check gate. This is a source submission; installed-version switching, remote migration and physical-device acceptance remain separately tracked as described above.

## 0.3.4 - 2026-09-15

- Fixed a role that has never written a plan aborting completion callbacks for every role. Completion callbacks (plan-completion reminders and project-file-change reminders) traverse all roles to find bound plans, but a role with no plan catalog has nothing published, so the read threw `RoleKnowledgeCacheUnavailableError` and aborted the whole traversal, surfacing as an undelivered reminder. That state is now a legitimate cold state: the role is skipped, its empty `plans/active` and `plans/archive` are created on demand for the first real write, and the condition is logged once per role. Delivery for healthy roles is no longer affected. A missing roles root now returns an empty catalog instead of throwing.
- Validation: TypeScript type check passed; the `codexHookContext`, `roleKnowledge`, `personaPlanWorkflow` and `agentCompletionDelivery` test files pass 128/128, including 2 new regression cases covering "a cold role does not break healthy delivery" and "a missing roles root does not crash". The before/after difference was reproduced with an isolated script: it threw before the fix, and after it returns `ignored / no_enabled_plan_task_binding` while creating the storage layout.

- Introduced experimental WorkBuddy session-gateway delivery (`POST /api/v1/runs`) and original-task record readback. Historical repeated receipt used one original task without increasing the task count. Correction on 2026-11-17: this covers only that process's primary session, not arbitrary `source.conversation.id` addressing, desktop live rendering or approval preservation. Current 0.1.5 adds automatic authentication; manual credentials remain legacy configuration guidance. See the [WorkBuddy integration plan](docs/workbuddy-agent-adapter-plan_en.md).
- Added experimental WorkBuddy Agent endpoint discovery: it reads the session process descriptors and the "workbuddy.db" task database, resolves a single newest task by full session ID or by saved name plus normalized workspace, reports an unbound state when nothing matches (creation is not implemented), and fails closed on cwd conflict or a stale ID; workspace comparison follows Windows case-insensitive semantics and dropdown names prefer the user-defined title. See the [WorkBuddy integration plan](docs/workbuddy-agent-adapter-plan_en.md).
- The WorkBuddy Agent endpoint can now be added and bound from the Route configuration page: the agent list gained a WorkBuddy card, and its parameter panel offers a task dropdown with liveness, task name, work directory and last gateway address, reusing the shared agent scan endpoint. The capability declaration is narrowed to message processing plus lifecycle hooks — plan assistants and memory consolidation go through the Codex/DSH thread driver, so neither is declared until those paths are adapted, and the UI no longer offers panels whose calls would necessarily fail. `gatewayConfigModel` gained four WorkBuddy binding fields with normalization (the session ID accepts UUID and `interactive-<pid>` forms, the gateway address accepts loopback HTTP only), the instance-binding allowlist now uses `isAgentAdapterType`, and the WebGUI copy is translated both ways. Still experimental: no desktop pairing handoff yet.
- Verification: TypeScript type checking passes for both the backend and the WebGUI; the three WorkBuddy test files plus related regressions pass 55/55 and the WebGUI suite passes 302/302.

- The WorkBuddy Agent endpoint supports lifecycle hooks on par with Codex and DSH: a new `plugins/rabi-workbuddy-context` package (with `hooks/hooks.json` as the single declaration source, isomorphic to `rabi-codex-context`) covers `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse` and `Stop`, reusing the same Manager contract for entry-context injection and plan completion reporting. CodeBuddy's hooks are the same family as Codex's (same event names, same input contract, same `hookSpecificOutput.additionalContext` output), and writing them into `~/.workbuddy/settings.json` was measured to actually execute. Installation does not go through the plugin CLI: a `codebuddy plugin` subcommand takes over ninety seconds to start and its executable path moves with every desktop upgrade, so the Manager instead copies the scripts to a stable path, substitutes the plugin-root placeholder in `hooks/hooks.json` with that absolute path, and merges the result into the user settings — replacing only entries carrying its own fingerprint, preserving the user's hooks and every other settings key, staying idempotent, and refusing to write when the settings file is not valid JSON. The `workbuddy` manifest now declares `managedTasks.hooks`, so that card's hook panel and update button follow from the capability declaration. Still experimental: end-to-end validation on a real interactive task is pending.
- Verification: TypeScript type checking passes; the WorkBuddy hook plugin passes 10/10, `hookInstallation` 5/5, the three WorkBuddy test files plus related regressions 122/122, the WebGUI suite 302/302 and persona sync 5/5, and `git diff --check` is clean.

- The capability model gains `deliveryReceiptRecovery` with a deliberately narrow meaning: receipt recovery needs a transport that keeps a locally readable log of inbound prompts, which only Codex Desktop's rollout files satisfy. A gateway transport that returns a one-shot acceptance receipt and keeps no readable inbound log does not declare it. The recovery entry point therefore reports "the adapter has no receipt log" as the distinct `adapter_has_no_receipt_log` outcome instead of the generic `not_recoverable` dead end, so a missing capability is no longer misdiagnosed as a failed delivery. Agent capability declarations are likewise narrowed to a verified set per adapter instead of a shared broad baseline.

## 0.3.3 - 2026-09-15

- Validation: TypeScript type check passed. The full backend suite ran 2075 tests: 1985 passed, 6 failed, 81 cascaded cancellations, 3 skipped. Those six are exactly the process and lease cases that already reproduce at the previous version's pre-commit baseline, so this change adds no new failures. The 12 affected TypeScript test files pass 86/86, the desktop tray Python suite passes 34/34, and `git diff --check` is clean. The two RabiSpeech Python test files only had a display name replaced; the local venv lacks fastapi so they could not be executed, and the create/assert name pairing was verified by inspection instead.

- Scrubbed private identifiers from the public repository. Plan-secretary prompt rule 6 is now generic rather than project-specific (external editor occupancy, unavailable dependencies or tools, and shared-test queues are not a global wait; never stop another process or cancel someone else's tests; the task keeps working on assets, serialization contracts, non-interactive runners, CLI and narrowed scope) with unchanged intent. The managed issue-ledger module is renamed from `pangHuIssueLedger` to `roleIssueLedger`, with exports renamed to `RoleIssueLedgerItem` and `readRoleIssueForPlan`.
- Test fixtures and documentation examples now use generic workspace paths, generic names and synthetic account numbers instead of private directories, real names or a real QQ number.
- The Windows tray app identity moves from an organization-prefixed AppUserModelID to the neutral `RabiRoute.Desktop`, and `APP_ORGANIZATION` becomes `RabiRoute`. Migration: Windows treats the tray and task window as a new application, so existing taskbar pins and notification settings must be recreated.
- Repository hygiene: `RabiPlanCache/` (a runtime-written Manager plan-queue cache) is no longer part of the source submission, `artifacts/` (local hot-patch candidate distributions) is ignored, and the stale ignore rule for the deleted archive directory is gone. Local personas, plans, credentials and patch receipts are preserved; examples never overwrite runtime data.

## 0.3.2 - 2026-09-14

- Validation: TypeScript type check passed; WebGUI 302/302, RabiLink mobile endpoint audit and Relay media checks 5/5, and the Codex adapter contract, event-driven boundary and 31-package plugin architecture checks all passed; `git diff --check` is clean. The full backend suite ran 2075 tests: 1986 passed, 6 failed, 80 cascaded cancellations, 3 skipped. All 74 DSH tests (session bridge, auth protocol, concurrency and security, Agent threads) pass: this change gives `src/agentThreads.test.ts` its own endpoint mapping and launch fixture, and corrects the bridge stub's delivery-mode assertion from `queue` to `steer`. The remaining six failures are all process and lease cases (isolated instance, control-plane readiness, control-plane publication, plan storage validation, global Relay runtime) and reproduce at the pre-commit baseline `8ea347b` in a clean worktree, so they are local environment conditions rather than regressions. Installed-package, device and endurance acceptance remain separate.


- Android All-day Recording unifies phone, glasses and health-device inputs: capture mode is separate from pause, one foreground coordinator owns the status notification, and chats use ordinary independent notifications. The same durable audio segments support local playback and later processing; video audio is derived after recording stops. Historical media and pending queues are preserved.
- New records freeze source, capture ID, persona, processing policy and PC identity. Local-only stays local; transcription-only does not invoke an Agent. Missing PC/Relay capabilities or target identity defer processing without fallback or retargeting. Health inputs obey explicit participation windows and do not backfill paused intervals. Build, deployment, glasses and 24/72-hour endurance acceptance are separate; see the [design and implementation status](docs/rabilink-all-day-recording_en.md).

- Split plans into three fixed activation states and Agent-configurable markers. Pause is a marker only. Explicit UI labels, transactional legacy migration with bindings retained, and follow-up guards for paused, completed, and archived plans.

- Added an experimental generic cross-PC tunnel and speech server selector with automatic LAN, P2P and Relay ordering, presence, actual transport and measured RTT. Includes streaming HTTP, WebSocket, pinned device grants and local FIFO playback. Physical dual-PC and public-network acceptance remain separate. See [usage](docs/rabilink-peer-tunnel_en.md).

- The DSH web session bridge now follows the affected owner's own launch login flow: it reads only the tail of the target launch log, strictly selects the last same-origin root-path URL carrying a single token, and accepts only a root-path 303 with one supported HttpOnly cookie. Cookies are cached in memory briefly and concurrent exchanges are merged. HTTP 401 clears the matching cache but never replays that RPC, and auth or RPC redirects are never followed; errors never echo the login URL, cookies or log body. Unauthenticated requests remain possible only when the default auth file is absent; an explicitly configured missing file or a config without the target mapping is rejected before any RPC instead of silently degrading. See [DSH web session bridge authentication](docs/dsh-browser-auth_en.md).

- Speech records, message commands and ingress records now carry an explicit transcribe/Agent processing policy, and the policy, source attribution and capture ID are frozen together at the record boundary: RabiSpeech remote audio endpoints verify the same frozen contract across restarts, transcription-only must resolve to a runtime record, and a missing transcription-only capability must never silently retarget an Agent.

- Added a read-only per-persona endpoint history API at `/api/roles/<roleId>/message-endpoint-history`, filtering by source, channel, conversation, sender, time range and keywords with optional archives; a matching audit script verifies the phone implementation against the protocol contract.

- Migration: the phone app directory moved from `apps/rabilink-android` to `apps/rabi-mobile-android`, so local build scripts, documentation links and ignore rules must point at the new path. Each Android module's `build/`, `.gradle/`, signing and local credential directories, plus `.workbuddy/` session notes, stay excluded from submissions, and historical build output is never committed. Local personas, plans, credentials and patch receipts are preserved; examples never overwrite runtime data.

## 0.3.1 - 2026-09-10

- Validation: the frozen source passed the full `npm run build`; WebGUI 297/297, source hot patches 87/87, Web patches 11/11, Host contracts, and isolated Manager update/rollback tests passed. The initial backend suite reported 2020 passed, 2 failed, and 3 skipped; the Agent case passed after its build prerequisite was generated, and the Relay case passed in an isolated rerun. Real installation and device acceptance remain separate.

- Web hot patches add immutable production candidates, serialized watch builds, Host publication and rollback, runtime identity checks, and durable receipts. Missing modules or changed build inputs reject publication. This remains experimental; installed continuous-update and rollback acceptance is recorded separately.
- Source-patch readiness now contributes to Manager health. Full upgrades preflight the previous baseline: clean baselines with unchanged contracts may advance; active overrides or unresolved receipts block the upgrade.
- Plan approvals support multiple selection, exclusive choices, and collapsible implementation details per question or option. Additional information returns the task to analysis; only explicitly approved scope may run, and changed questions or implementation details require reconfirmation. The plan directory supports pointer and keyboard resizing.
- Formal replies may omit a duplicate prompt and supply result and nextAction alone. New replies omit the legacy terminator while historical records remain readable.
- Migration: new Host commands, backend changes, and dependency changes require a full build and Host-controlled upgrade. Preserve local personas, plans, credentials, and patch receipts; do not overwrite runtime data with examples. See [Web hot patches](docs/web-hot-patches_en.md) and [source hot patches](docs/source-hot-patches_en.md).

## 0.3.0 - 2026-09-10

- Submission validation: the exported staged source builds successfully. WebGUI (291/291), hot patches (80/80), screenshots (60 tests), video (25/25), Windows Host contracts, and isolated built-Manager hot-patch integration pass. Full backend test and retry outcomes are retained in the commit record.

- This source release brings together plan approval and follow-up, knowledge search, cross-PC Agent access, RabiLink recording, and Windows screenshot improvements. It retains the media canvas persistence and H3 workflow updates from 0.2.6.
- Migration: integrate 0.2.6 before rebuilding; installed versions switch through Host. Preserve local personas, routes, and credentials rather than replacing runtime data with public examples. Device interaction and installed-runtime acceptance remain separately tracked.

- Source hot patches discover new modules, source files, resources, and relative TypeScript dependencies through one catalog. Plugins call `host.manager.source-patches@1`; new modules require no hot-patch core changes. Compatible updates retain state; unsupported structural changes keep the previous version running.
- Dynamic registrations persist `preparing/active` states and restore confirmed code after restart. Interrupted initialization is not replayed; dependency seed changes and packaged baseline conflicts require explicit migration.
- Developer Channel fully replaces documentation, plugins, Skills, and source patch catalogs to remove retired entrypoints and include current development guides. See [source hot patches](docs/source-hot-patches_en.md) for capability boundaries and acceptance steps.

## 0.2.6 - 2026-09-10

- Add image, video, audio and text canvas cards with selection, dragging, zoom, minimap, duplication, asset references and parameter reuse. Server revisions and atomic replacement persist projects; refresh restores cards, parameters and generated audio, while save failures and conflicts are visible.
- Add H3 Ref2VA mixed references, bounded media decoding, standard/fast profiles, independent audio and compatible candidate routing. Queued jobs retain workflowId and legacy requests preserve their routes. Z-Image Turbo shares the ComfyUI process and serial queue for image generation.
- Audio cards expose parameters from RabiSpeech model capabilities and support pause/interjection editing. VITS fixed voices come from local configuration, merging aliases for the same speaker ID.
- Use one native-pixel Windows screenshot canvas to correct mixed-DPI, negative-origin, window-hover and delayed-resize mapping while preserving reads of older segmented history.
- Submission review adds unified audit records for model-path configuration writes. Media inspection pins PNG/MP4/WAV demuxers and the local-file protocol, rejecting disguised playlists and network access during decoding.
- Add bilingual project/workflow documentation and correct stale page-local draft and fixed-sampling descriptions. Installed-package updates, cross-computer deployment, GPU output and speed comparisons remain separate from this source submission; inherited speech-directory delivery limits remain under Unreleased.

- Validation: backend 1,894 passed and 3 skipped. The first script run had 161 passes, one audit-coverage failure and 36 TODOs; the failed case passed after adding audit records. Video plugin (25), canvas/audio (15), WebGUI (262), screenshots (59), fixed voices (1) and media decoding (3) passed. Full build, configuration checks and production/full dependency audits passed with zero vulnerabilities.

## 0.2.5 - 2026-09-08

- Add the independent `io.rabiroute.manager.video` plugin for H3 text/first-last-frame generation, serial jobs, idempotent APIs, progress events, MP4 preview and range downloads. Plugin/Host shutdown reclaims inference processes; restart never retries jobs automatically.
- Add local model-directory revisions and explicit installation of Python/ComfyUI/CUDA dependencies and four model files. New downloads verify official sizes and SHA-256 before publication, rejecting arbitrary URLs, junctions and existing-file overwrite. Runtime files, weights and private paths are excluded from source submission.
- Add package-local plugin modules, a separate Web entry, desktop profile registration and bilingual API/deployment documentation. Existing manual installations remain supported; directory changes do not move files.
- Validation: all 10 video job/model tests, full build and configuration checks pass. Actual H3 text and first/last-frame generation previously passed locally; one-click runtime installation has not been accepted on a fresh machine without Python. Inherited 0.2.3 speech-directory delivery limits remain documented under Unreleased and are not claimed fixed here.

## 0.3.34 - 2026-10-13

- Rabi mobile 0.3.22 opens on recording Home with three capture modes, four-page navigation and a fixed capture button. Adds offline WAV recording, capture exclusion, video session manifests and consecutive segment replay. Historical audio queue recovery now runs off the UI thread, and capture status updates after saving. Automatic glasses streaming still lacks installation acceptance. See [usage and compatibility](docs/rabilink-mobile-recording-ui_en.md).

- RabiLink adds an experimental glasses recorder and automatic phone connection entry. Builds pass, but glasses installation remains unaccepted; native streaming stays available for compatibility. Added a Rokid development skill and bilingual troubleshooting sources, explicitly excluding CXR-M.

- Device discovery exposes `deviceKind`, type/online filters and categorized counts. PCs report their type explicitly; untyped legacy entries remain `unknown`, and registration totals are not presented as PC counts.

- Plans awaiting approval or information support Agent-authored questions, choices and free-text answers through existing plan feedback and task notification. Information requests must record inspected sources, findings and the exact analysis blocker.

- Experimental cross-PC read RPC shares device discovery, prefers LAN, attempts WebRTC P2P, and falls back to bounded Relay transit. Targets grant persona-scoped plan summaries and file manifests. See [Cross-PC API calls](docs/rabilink-peer-rpc_en.md).

- Manager plan DTOs now display QA as `等待 QA 验收` / `Awaiting QA acceptance` while preserving the `等待 QA` status key and purple palette; WebGUI and the Qt tray continue to consume Manager presentation only. The implementation/package/QA four-stage flow applies only to project-content changes such as code, prefabs, assets, or configuration; other plans keep their real flow.

### 0.2.4 source update

- NapCat lifecycle operations now follow route bindings, with one QQ account per route. Unbinding blocks new operations before verifying process identity and stopping owned instances. Login controls share binding, login and stop-failure states.
- Persona pages add paginated Agent final-reply history. Hook switches and completion-delivery rules are stored in persona configuration, with project, plan and session filters and deduplicated delivery through existing QQ or speech endpoints.
- Agent pages can install or update packaged Codex and DSH context hooks. Codex checks task model settings before delivery and avoids automatic resends when a receipt is uncertain, retaining the original task and diagnostics.
- Message envelopes include their send time. Speech synthesis receipts retain delivery tracing, and work-cycle recovery recognizes completed failure receipts instead of treating them as pending sends.
- A Windows source-build launcher reuses the installed Host and data, verifies the new generation and WebGUI content, and allows a short recovery window during final Host startup checks.
- RabiLink adds experimental direct WebRTC video. Relay carries signalling only; the PC stores bounded H.264 streams. Glass camera capture, sustained decoding and public mobile networks still require acceptance; see [direct video](docs/rabilink-direct-video_en.md). This records a source version; installer delivery is verified separately.
- Submission validation: the initial backend run had 1,870 passes, 24 failures and 3 skips out of 1,897 tests. After updating stale message-time and NapCat lifecycle assertions, all 24 failed cases passed with one test process at a time. WebGUI (262), DSH hooks (3), dynamic-address and mutation-audit checks (6), Windows Host tests, the full build, Android unit tests and acceptance APK compilation passed.
- The script run had 160 passes, 2 installation-preparation timeouts and 36 TODO cases. Both timeouts passed when rerun separately; TODO cases remain pending.

### Directory-watch degradation diagnostics

- Configuration and plugin-directory watchers now write degradation, changed failures, and recovery to the shared Manager log, retaining the watcher, attempt, child PID, duration, timeout, restart count, and redacted error stack. Ordinary status refreshes do not repeat records; earlier failures remain available after recovery.

### Source submission review and delivery limits (0.2.3, Unreleased)

- This submission publishes source only, not a Windows runtime package or installation update. Home Assistant help links reject URLs containing a username or password so credentials do not enter browser links.
- Four Medium findings remain owned by `RabiRoute maintainer` and must be fixed and retested before the next Windows runtime-package delivery: junctions beneath download targets, manifests, or temporary-file paths can bypass root restrictions; synchronous CIM and model-file probing can block Manager; an already-started directory PATCH can write after new ingress is fenced; and that PATCH has no request-body size limit. These depend on local configuration, filesystem layout, or an already-accepted request. This source submission does not treat them as resolved or claim installed-runtime acceptance.

### Plan storage lock recovery

- Stale plan lock reclamation now moves the old lock to an unused name under the reclaim fence, then publishes the candidate exclusively rather than relying on overwrite renames on SMB. Renewal or competing acquisition aborts takeover; restoration never overwrites another owner, and a failed restoration preserves the old lock as recovery evidence. This implementation note does not claim NAS runtime acceptance.

### Persona diagnostics snapshots

- Page diagnostics workers now receive and install the Manager's committed persona presentation snapshot, preventing missing snapshots from making Route persona lists or persona content unavailable. Page requests do not rescan the shared persona directory for this purpose.

### Xiaomi Home credential help

- The Xiaomi Home connection card now links to the Home Assistant home page, token management, and official documentation, with collapsible credential setup steps. Address and token errors are shown separately; guidance distinguishes Home Assistant long-lived access tokens from Xiaomi account passwords and device tokens. Paste the token directly into the connection form, not into chat.

### Screenshot hotkey recovery

- Failed hotkey registration is no longer permanently blocked by an exited thread. Added bounded backoff retries and failure notifications, with safer cancellation across the worker and Windows message queue.

### Desktop pet loading recovery

- The tray distinguishes loading, loading failure, and an authoritative empty avatar roster. Failures expose a retry action and use backoff recovery instead of silently reporting no enabled avatars. Transient request failures preserve existing pets; closing cancels retries and ignores late results.

### Sidebar brand text

- Raised sidebar button style specificity so later Vuetify capitalization rules cannot turn `GitHub` into `GITHUB`; the link target is unchanged.

### Model management

- Categories are now TTS, ASR, and speaker recognition only, defaulting to TTS with category-scoped counts and search. Added a local model root setting: empty restores the default, and an explicit value overrides it. Detection and downloads share the effective root without moving or deleting models. Saves enforce local access, lifecycle identity, settings revision, and idle-job checks.
- Replaced large dialog cards with a compact environment bar, conditional task row, and collapsed guidance so model filters, search, and the table appear sooner. The action is now labeled **Download model**. Runtime requirements use neutral wording instead of implying a detected missing environment.
- Model file detection no longer requires an `installed` download-manifest entry. It checks configured local model locations and known model files; empty directories, missing shards, and broken directory links do not count as downloaded. File checks do not replace checksum integrity or inference acceptance.

### Message adapter entries

- Removed the Xiaomi speaker / XiaoAI add menu, quick setup choice, rule category, built-in runtime registration, and discovery entry; Xiaomi Home remains available. Legacy `xiaoai` configuration fields and message-source identifiers remain readable, but no dedicated speaker receiver is registered. Remove the adapter from old Routes and use Xiaomi Home where appropriate. Historical bridge material is no longer current integration guidance.

### Plan status semantics

- The stock information-needed state is now reserved for completed analysis that still cannot form a concrete approvable proposal. A current reproduction gap, suspected historical fix, missing target package, pending QA, or pending closure decision no longer uses this state; each remains in analysis or moves to the package, QA, or closed role as appropriate.
- `planWorkflow.schemaVersion` is now 4. Migration changes only untouched stock Chinese and English descriptions in v2/v3 configurations, preserving persona customizations and Agent-retired states. The orchestration Skill and Agent context no longer refer to a nonexistent Rabi acceptance-pending status.

### Data-mutation logging

- Manager and Gateway now write configuration, plan, memory, message-record, delivery-receipt, identity, speech, health-record, attachment, and runtime-state mutations to one daily JSONL stream. Records carry the owning module, action, target, data source, outcome, revision/digest, and request trace fields without storing message bodies, credentials, health measurements, or media content.
- Failed operational-log batches remain pending and retry with backoff; `/meta.operationalLog` and Manager health report degradation. Logs retain 30 days by default with a 512 MiB cap across historical shards. An automated coverage check requires every new direct file mutation to declare an audit path or a reviewed infrastructure exclusion.

### Xiaomi Home Route authorization

- Merged the upstream Route message-endpoint placement: the current Route's Xiaomi Home cards manage connection credentials and event, device-control, and recording policy, rather than placing configuration in global Settings. The long-lived token is submitted only through one lifecycle-fenced, `Idempotency-Key`-protected request; after verification it is stored with current-user DPAPI on Windows or an access-restricted local AES-256-GCM key elsewhere. Configuration, logs, and APIs never echo it.
- The address and candidate token are verified together before runtime replacement; a credential bound to an old address is never used for a new one. Non-loopback targets require HTTPS by default; `allowInsecurePrivateHttp` permits literal private addresses only, and public HTTP is always rejected. Authentication mutations use durable receipts and an authorization revision: a duplicate key replays its result, a different intent conflicts, and a delayed old disconnect cannot remove a newer connection.

### Codex task and execution workspace

- A Codex task's complete ID now determines task identity on its own; a Route or plan binding workspace controls only the current turn. A different saved default cwd no longer blocks resolution, managed registration, opening, or continuation and does not create a replacement task. Deliveries to the same task remain serialized by task ID across workspaces.

### Codex plan-update reminders

- After a Codex task changes project files inside its plan-bound workspace, the Stop Hook reminds the Agent in that same task to check whether the bound plan needs an update. It emits at most one reminder per turn, merges multiple plans bound to the same context, and never changes plan status automatically.
- Read-only Windows Host status queries now read the active generation's control pipe directly while preserving the existing camelCase JSON contract. Startup, quit, restart, and release activation still perform complete payload validation.

### Plan status and archival

- Each persona's `personaConfig.json.planWorkflow` is now the single configuration source for its plan workflow. `plan.status` stores only an enabled status key; labels, descriptions, colors, order, views, step constraints, approval behavior, completion behavior, and archive eligibility come from configuration. The default template supplies Analyzing, Awaiting information, Awaiting approval, Executing, Awaiting package, Awaiting QA acceptance, Awaiting discussion, Paused, Completed, and Closed; the stable key remains `等待 QA`, but its default display label is `Awaiting QA acceptance`. Code and clients keep no second enum. Awaiting information is used after analysis has established that the goal, scope, acceptance criteria, or implementation evidence is still insufficient.
- `planWorkflow.schemaVersion=2` adds a distinct role mapping for Awaiting information. The first read of an existing v1 persona configuration preserves custom statuses and relative order while upgrading once; startup does not restore statuses an Agent later removes through the catalog API.
- Manager adds status-catalog APIs protected by `Idempotency-Key` and revision preconditions. Agents can add or update statuses; removal requires a replacement key, migrates unarchived plans first, and retains a retired definition for archived plans and history. Startup migration rewrites legacy aliases to current keys and removes retired step-phase fields.
- Archival remains independent through `archiveStatus=未归档 | 已归档`. The persona workflow config determines eligible statuses and delay, archival preserves the plan status, and archived plans are excluded from keyword recall while remaining available by explicit ID or the Archived view.

### Persona virtual-avatar entry

- Desktop-pet assets, enablement, and local presentation controls moved from global Settings to **Persona Configuration → Virtual avatar**. Packs are read and imported for the current persona, and enablement remains unavailable until a runnable pack is selected; stale enabled records without a pack no longer show an empty window. Desktop now adds or removes one pet per enabled persona, displays as many pets as are enabled, and loads window and menu labels from persona names instead of hard-coding YeYu. Local size, position, and window behavior stay in desktop settings and do not synchronize with the persona folder.

### Source Manager startup and legacy-data migration

- Fixed source Manager route/persona catalog snapshots producing different hashes after optional fields crossed child-process JSON IPC, which kept `/meta` degraded with `ROUTE_CATALOG_STARTUP_FAILED`. Route catalog hashing now follows JSON transport semantics.
- Startup migration now backfills a verifiable `history.jsonl` for legacy canonical plan directories that contain only `plan.json`. Active plans receive an imported-created record and archived plans receive an imported-archived record without inventing a previous state; later startups remain idempotent.
- Configuration watching no longer treats route directories that contain only logs or retired state and no `adapterConfig.json` as broken configuration, so keeping source-runtime directories does not degrade Manager health.
- Configuration and plugin watch workers now get a grace period to exit naturally after returning a snapshot, with termination used only after that deadline. This prevents completed workers from being recorded as `termination_failed` and keeping `/meta` degraded during Windows source startup.
- Watch-worker lifecycle confirmation now also accepts the operating-system `exit` signal. A PID that no longer exists cannot block later configuration and plugin-catalog refreshes even if Node does not emit a subsequent stream-close notification.

### Desktop runtime data directory

- Desktop now saves screenshots, region history, pin state, selected-text settings, and generated COM caches under the stable state root supplied by Host, while release directories provide code and assets only. Screenshot data previously written under `versions/<releaseId>` is migrated, so Host status, restart, and upgrade operations no longer reject the active release because a `data/` directory appeared inside it.

### Windows runtime and firewall identity

- Windows Host now synchronizes the manifest-validated Node.js runtime to the fixed `runtime/node.exe` path. Manager and child processes no longer start from the changing `versions/<releaseId>/node.exe` path. With LAN WebGUI or persona synchronization enabled, upgrades no longer trigger repeated Windows Firewall prompts just because the executable path changed. Uninstall removes the stable runtime only when it matches the active release copy by hash.

### WebGUI theme readability

- Fixed attachment names, descriptions, plan steps, approval contracts, and memory details blending into dark-theme backgrounds. Theme startup now reads Manager `webTheme` and `customThemes`; custom themes update both CSS semantic colors and the Vuetify control palette, while normal and small secondary text are validated at `4.5:1`. Page, card, and input surfaces now use theme surface tokens, and custom surface brightness must match the selected light or dark base.

### Desktop screenshot hotkeys

- Fixed system-capture and clipboard-pin shortcuts not responding in 0.2.2. Desktop now reads desktop commands published by Manager plugins and registers the configured `F1`–`F12` or modifier shortcut. Multi-monitor capture again grabs every screen at once and opens selection directly, without a monitor-picker dialog; the selection toolbar now aligns with the selection's right edge.

### Plan attachment directory moves

- After `data/` is copied as a unit or the installation root changes, attachment reads locate the same filename inside the current plan directory and verify its size and SHA-256. An absolute path in `plan.json` that still points to the previous root no longer makes image, video, or file attachments return 404.

### Plans page session cache

- Plans & Memory now retains loaded plans, details, filters, expansion state, and reading position for the current browser session. Opening the screenshot overlay, switching browser tabs, or visiting another WebGUI page pauses reads and restores the cached page on return. The full page is requested again only after selecting Refresh or reloading the browser page.

### Plan sorting and filter dialog

- The dialog now uses a wider two-column layout, grouping sorting and statuses on the left and tag search on the right. It paints the frame first and mounts controls on the next frame. The tag list creates only visible rows and reuses filter candidates already loaded by the page, so opening, closing, and reopening the dialog adds no plan-data request.

## 0.2.3 - 2026-09-01

### Single-writer Manager state and recoverable mutations

- Plan, recent-memory, plan-feedback, and background-consolidation writes now enter `RoleStorageApplication` and a bounded mutation worker. Every mutation carries an `Idempotency-Key`, expected revision, `applicationGenerationId`, `managerInstanceId`, and storage lease. Timeout, unconfirmed termination, or worker loss exposes an unknown commit state and permits only same-key recovery.
- The Manager parent and QA/feedback paths no longer write plan or feedback files directly. Reads use the read worker and writes share one mutation port, so an old QA snapshot cannot bypass CAS and overwrite a user's newer plan edit.
- Durable delivery receipts now carry an execution owner, lease, and independent heartbeat. Receipt mutation locks linearize takeover decisions with renewal: an active same-key retry reads the current receipt instead of executing a second side effect while the first sender is still running, and an old execution cannot overwrite a replacement receipt or settle terminally after ownership loss.
- Child-process stdout/stderr no longer enters HTTP, status, or log error text. The parent retains only diagnostic byte counts and stable codes, preventing local paths, parameters, or private output from escaping through an error surface.

### Plan and memory storage recovery

- Manager publishes its fenced control plane first, then starts the startup gate to recover lifecycle, legacy-migration, feedback, and package transactions in order. Read-only mode does not probe role directories; affected HTTP and background work remain gated and report temporary unavailability until recovery completes.
- Legacy plan migration publishes a complete canonical package through the lifecycle WAL, then retires legacy plan, history, feedback, and attachment artifacts through the legacy-resolution WAL. A process terminated at any publication boundary resumes from manifests and receipts instead of relying on an in-process `catch` rollback.
- Feedback transactions fully stage and verify their payload before publishing a manifest. A mid-payload exit creates no visible prepared transaction, and the next same request restages missing files. Recovery also binds each manifest to the scanned `roleDir`, preventing a misplaced or damaged manifest from writing across personas.
- Synchronous and asynchronous plan-storage leases share a dedicated Worker heartbeat, so synchronous NAS I/O or CPU work that blocks the main thread still renews ownership. Every storage publication checks heartbeat, owner, inode, reclaim fence, and deadline; any change returns `PLAN_STORAGE_LEASE_LOST`, and finalization never deletes a replacement owner's lock.
- Plan logical IDs are now separated from Windows physical-collision identity. Aliases such as `σ/ς`, `ſ/s`, and `ı/i` that share Windows filename semantics enter the same lease and reject a second logical owner before claim, package staging, or persona-sync receipt publication. Existing ASCII-lowercase storage IDs and lease hashes remain unchanged, so no directory migration is introduced.
- Memory logical IDs are separated from physical file identity. Lossy safe filenames can no longer make two memories share one file under different leases; create and consolidation paths reject physical collisions explicitly. Published consolidated memories remain immutable and only an identical same-mutation, same-run retry may reuse them. Batch publication uses a same-directory temporary file, `fsync`, and atomic replacement for each entry so the original request can converge after a mid-batch exit.

### Route catalog, WebGUI, and device clients

- Route-catalog capture, validation, mutation, and recovery now run through a dedicated startup lifecycle. Gateway, persona-presentation, and configuration revisions use canonical SHA-256 identities. After a catalog refresh, the WebGUI and AIUI mutation ledgers still replay the original `Idempotency-Key + If-Match` to query an uncertain receipt. They release records only for definitive 4xx rejections; timeout, throttling, client disconnect, and 5xx remain an unknown commit state.
- RibiWebGUI plan-feedback, Route-settings, and Xiaomi Home clients now carry the same revision/idempotency contract. Role Knowledge separates preview from full detail and cancels stale requests when cards collapse, routes change, or the page unmounts.
- Xiaomi Home configuration now appears only inside the current Route's **Message Adapters** page. Plugin contributions, Web Bundle registration, and documentation no longer retain a global Settings entry. An authorized LAN WebGUI may read Xiaomi Home health and configuration, while device and recording APIs remain loopback-only.
- The Windows tray, Android SDK, and RabiLink AIUI no longer cache a fixed Manager endpoint. They rediscover and verify `/meta` after Host generation or endpoint changes, retaining the original key and evidence for offline mutations instead of treating reconnection as a successful write. The Android SDK preserves the legacy route-read JVM descriptors; legacy revisionless mutation overloads remain linkable but fail closed before network access, while the new catalog APIs and mutation overloads require a caller-owned operation ID and strong revision.
- Xiaomi Home device actions atomically claim a complete intent digest in a local runtime receipt store before checking `expectedStateVersion` and issuing at most one Home Assistant service POST. Concurrent calls, process restarts, and lost responses only replay the receipt or perform read-only state verification; uncertain actions are never resent automatically. Bearer tokens are sent by default only to `localhost` or literal loopback/private IPs; hostnames require explicit trust, and credentials, URL paths, and redirects are rejected.
- Manager-spawned Xiaomi Home event children verify the current `applicationGenerationId + managerInstanceId + managerBaseUrl` before reading stdin or delivering to a Route, so stale or identity-less children fail closed.

### Persona synchronization and background work

- Persona-manifest scanning, hashing, and package projection moved to a worker with generation fencing, a bounded queue, and crash recovery. Plan-package synchronization preserves logical ID, storage ID, bucket, and inventory identity, routing stale or conflicting evidence into explicit reconciliation.
- Memory-consolidation schedule inspection moved to a controlled child and reports stable diagnostic codes only. The background scheduler starts only after both plan storage and the route catalog are ready.
- RabiLink Relay, the AIUI glasses surface, Android lifecycle leases, Xiaomi Home clip/event monitoring, and plugin settings gained dynamic-Manager, revision, and recovery contracts. Phones, glasses, home devices, and cross-machine networks still require acceptance in their target environments.

### Windows developer candidates and installation boundaries

- Added local developer-candidate build, publish, and apply flows. Candidates must be produced on local disk, carry a release manifest and hashes, and pass Host fenced quit plus transactional install switching. NAS storage remains source-only and is never the build, installation, or runtime directory.
- Developer apply and the release installer share a named Mutex derived from the normalized installation root and apply exact-byte CAS to the active-release pointer. A failed switch restores the old pointer and bootstrap before autostart; the old generation restarts only after the candidate is safely stopped and the previous release identity reads back exactly.
- Install, uninstall, autostart, tray, and Host tests now share the current generation and dynamic Manager address. Retired `Start-RabiRoute-Desktop.bat` and the old launcher-freshness path were removed so a second lifecycle owner cannot return.

## 0.2.2 - 2026-08-31

### Single Windows Host lifecycle and plugin runtime v2

- The Windows package now has one application-lifecycle owner: the self-contained single-file `RabiRouteHost.exe`. A per-user Mutex/named pipe enforces one Host. Each start creates a new Windows Job and `applicationGenerationId`, with Manager and tray as same-generation children. Either child failing ends the generation and invokes bounded replacement; user quit cannot be undone by a side path.
- Host creates Manager suspended, assigns it to the Job, and resumes it. After Profile `readyRequires` are satisfied, Manager emits structured READY carrying generation, PID, `managerInstanceId`, `baseUrl`, and time. Only then does Host create the tray under the same Job. The tray revalidates identity through `/meta` and cannot run standalone, scan ports, repair Manager, or stop it.
- Local and LAN automatic Manager modes both pass port `0` to the operating system. Host `--command status --json` and the tray carry this generation's `managerBaseUrl`; a fixed port is no longer the discovery contract, so another application occupying a familiar port cannot block startup.
- Manifest and Profile accept schema v2 only and reject every non-v2 version. All 29 built-in packages declare `in_process`, `isolated`, or `declarative`; Profile includes `readyRequires` and bounded restart/resource policy. Manager loader never executes isolated entry top-level code, and Process Lease Registry reclaims long-lived children.
- Plugin-generation replacement now disposes consumers before providers. `lifecycle.signal`, effects/disposers, request drain, and process leases meet at one stop boundary. A failed candidate preserves the last committed generation without half-active services or orphan children.
- Installer, login startup, desktop/Start-menu entries, and the compatibility BAT all target Host only. Retired parallel lifecycle scripts, tray self-start/self-repair, Manager HTTP application start/stop routes, and fixed-port discovery are removed from the production path.

### Desktop tray WebGUI entry

- **Open RabiRoute WebGUI** now remains visible in the main tray menu instead of disappearing after a successful plugin-catalog load; a same-name catalog contribution is deduplicated.

### Dynamic Manager ports and instance discovery

- The Host-generation plus operating-system dynamic-port architecture above supersedes this intermediate design. Manager no longer publishes endpoints through its instance-lock file or retries a small port range; structured READY, Host status, and `/meta` close the same-generation identity and URL loop.

### Rabi mobile voice-service autostart

- Settings now includes **Automatically start voice service after Rabi opens**. When enabled, an App launch starts voice service in the selected phone or glasses mode. Phone mode without microphone permission restores message transport only and does not trigger a launch-time permission prompt.
- Turning the switch off and applying it immediately stops phone and glasses capture while preserving text, media, downlink, and reliable queues. The foreground notification now says that message transport is connected instead of incorrectly claiming that Rabi is listening.

### Independent desktop-pet and YeYu Gamer plugins

- Desktop-pet pack, binding, settings, and bounded-asset APIs now belong to the independent `io.rabiroute.manager.desktop-pet` plugin under `/api/desktop-pet/roles/:roleId`. Its generation owns route registration, removal, and request draining. The Desktop client adds configurable randomized idle and sleep scheduling with bounded temporary-asset and cache scope.
- The local YeYu Gamer integration now belongs to the disabled-by-default `io.rabiroute.manager.yeyu-gamer` plugin. Its configuration lives in the single Profile, the target is fixed to `http://127.0.0.1:8877/api/v1`, and protected reads plus plan-only work-item creation use a separate local token. No claim, capability invocation, shell, click, or legacy-script surface is exposed.
- The default Profile now contains 29 independent Manager plugin packages, all migrated to schema/profile v2 and the unified execution-mode contract.

### Offline continuation when the plan control plane is unavailable

- `plan-task-orchestration` now makes one controlled recovery attempt after a Manager availability failure and searches only bounded RabiRoute source candidates. Authorized project work continues when recovery fails or no source checkout exists.
- project-specific can record intended plan changes, modified files, validation evidence, SVN revisions, and remaining work in the versioned `RabiPlanCache/pending/` queue. After Manager recovers, the agent semantically deduplicates and updates the real plan, then writes a `synced` receipt only after obtaining the real `planId` and a successful reread. The cache never replaces Manager plan state.

### Agent model selection

- The Codex Primary Persona model is now an editable combo box. When Desktop is available, it loads the current account's model catalog and matching reasoning efforts; manual input remains available when Desktop is stopped or discovery fails.
- DSH Primary Persona configuration now includes model and reasoning-effort selection. It reads `llm.models` when DSH is available, accepts manual `provider/model` input otherwise, and applies the saved choice through `session.selectModel` before the next Primary Persona delivery.

### Speech model management

- The model library now uses a table with separate columns for model, capability, purpose, size, runtime, status, source, and action. Filtering, search, error details, and weight downloads keep the same behavior.

### Shared sidebar functions

- Console is now the first item in the shared-functions section, above Speech Service. It still follows the current Route, while Message Adapters, Persona Configuration, and Plans & Memory remain in the Route configuration section.

### Message-configuration channel check

- Added **Channel check** to the top of Message configuration. The dialog now shows the current Route as **Message inputs → Manager → Agent handlers**, including Manager runtime state, message-input connectivity, and primary or secondary Agent roles. Selecting a node returns to its settings.
- Agent nodes now provide **Delivery test**. Manager sends a UUID-tagged message through the current Route’s formal Agent adapter to the selected session and returns that adapter’s receipt. Codex success also requires the test ID to appear in the target Desktop task.

### LAN Rabi Agent

- Added an experimental headless LAN Rabi Agent, Manager node/task APIs, a Rabi Web management page, and self-update flow. A node delivers only to its configured Codex Desktop task owner. Real multi-computer bootstrap, update, and reconnect acceptance remains pending.
- Release manifests expose the Ed25519 public key, signature, and public-key SHA-256 fingerprint. Bootstrap stores the fingerprint in node-private configuration; every update compares that pinned value before verifying the manifest signature and file SHA-256 values, so replacing the key and re-signing is still rejected.

### WebGUI theme colors

- Message-adapter parameters, plan descriptions and attachments, persona Markdown documents, plan status labels, and the speech waveform now follow the active theme instead of retaining fixed light surfaces or dark headings in dark mode.

### Codex Desktop sidebar Name authority

- The user-visible Codex task name now comes only from `thread_name` in the index shared with the Desktop left sidebar. app-server `thread.name` and SQLite `threads.title` no longer override names or participate in name filtering.
- Plan Secretary and Message Agent names use the Primary Persona sidebar `Name` as their prefix. Creation and rename fail closed when that Name is missing instead of falling back to the first prompt, Route name, or another raw title.
- The complete task ID plus normalized workspace remains the delivery identity, so renaming does not invalidate exact-ID delivery. The task catalog now comes directly from the sidebar index plus local task state; app-server remains only for empty-task creation and naming.
### RibiWebGUI cold start and message-board retention

- The WebGUI now renders its fixed shell immediately after LAN-address normalization. The plugin catalog and optional Web Bundles refresh in the background. A direct knowledge-page URL no longer waits for an optional Bundle; catalog delay or one Bundle failure keeps the original path and a recoverable loading state.
- The knowledge page first resolves the Route and role through `/gateways?summary=1`, displays eight plan summaries, and then serially loads the remaining pages for the same filter in the background. A Route change, hidden page, or unmount stops later reads. Full Gateway configuration still loads in the background for editing and diagnostics.
- The root HTML uses `no-store`; content-hashed static assets and revision-addressed Web Bundle modules use long-lived immutable caching. The base Bundle now only re-exports the current main WebGUI entry, avoiding a second Vue, Pinia, and page-dependency download.
- The message-processing board snapshot is now v2. An expired requirement drops message bodies, attachments, and reply context while retaining a SHA-256 replay-dedupe key for up to seven days. A matching replay returns `replay_suppressed` without another Agent delivery or board event.

### Staged plan and memory loading

- The plans page now mounts the first eight summaries as soon as their title, status, current step, progress counts, attachment count, and update time arrive instead of waiting for eight complete detail requests. Later summaries continue in background batches of eight, and background completion updates count status without keeping the first-screen global progress bar active.
- Cards near the viewport request `detail=preview`, which contains only the description, current-step detail, blocker information, and attachment metadata, with at most four concurrent requests. Image, video, and Markdown attachments remain directly visible before expansion.
- Expanding a plan fetches all steps and complete approval contracts. Agent state, plan feedback, and Work history remain separate on-demand reads.

### Plan archive consistency

- Moving a completed plan to archived now clears `currentStepId`; an archived record no longer retains a current-step pointer that is valid only for in-progress or paused plans.

### Full-suite verification stability

- `npm test` now limits Node test concurrency from 8 to 4. Worker Pool and voice-transcript deadline tests no longer compete with a large batch of child processes for local resources, while the suite still retains parallel coverage instead of reporting resource contention as a product failure.

### Codex Desktop delivery receipts and task recovery

- Every Codex Desktop delivery now has a UUID `deliveryId`, and RabiRoute returns `delivered` only after the target task rollout contains that marker. If IPC accepts `steer` without a receipt, delivery retries once as `start`; a missing marker still fails explicitly instead of treating task selection or IPC acceptance as actual delivery.
- `thread-follower-start-turn` now uses Desktop protocol version `2` with the `turnStart.request + context` payload. Idle tasks no longer receive only `no-client-found` because of the obsolete payload or protocol version.
- If a bound task is confirmed deleted after the Desktop owner accepted a delivery, RabiRoute creates and persists one replacement task, redelivers the current message, and returns the replacement warning to the caller. An archived binding likewise cannot reuse a same-named task.
- The Windows Desktop lifecycle supervisor uses Manager `/meta` availability as the health signal. If the process remains present but its control plane is unresponsive, it invokes the unified launcher and records the probe error and consecutive failure count.

### Independent plugin platform and interface themes

- Manager now loads 28 independent built-in packages through one Plugin Kernel, with seven plugins providing separate Web Bundles. Built-in and out-of-tree plugins share `@rabiroute/plugin-sdk`, the strict manifest, capability graph, permission checks, revisions, generations, and effect lifecycle.
- One Profile declares only instances, package versions, configuration, and grants. The build produces `dist/plugins/packages/` from `plugins/builtin/` and removes packages that are no longer selected by the Profile in the same build. Manager loads only built output or explicitly configured out-of-tree package roots.
- WebGUI, Desktop, and Manager consume one contribution catalog. Pages, navigation, status, settings, and themes come from plugins; WebGUI no longer owns a second built-in list of business pages or settings sections.
- Removed `rabi.manager.base`, the old Profile/Patch formats, old configuration readers, the old Reconciler and Catalog, and the process-plugin host. Production runtime performs no migration from those formats and keeps no fallback loader.
- Out-of-tree plugins use the same package shape, a separate Profile, and explicit `grants`. A failed candidate generation leaves the previous revision active; a successful switch releases the preceding routes, services, listeners, and interface contributions.
- **Interface theme** is visible again on Settings. The Desktop settings contribution uses `global.settings.sections`, and startup preserves the saved theme until the asynchronous plugin theme catalog is ready, so a light or dark selection survives refresh.
- The Role Knowledge first screen now uses bounded requests: file counts come from a dedicated `/counts` endpoint, and both frontend requests and route loading fail after 12 seconds with retry.

## 0.2.1 - 2026-08-25

### Plan directories and first-page reads

- Plan runtime data now uses one directory per plan: `plans/active/<planId>/` or `plans/archive/<planId>/` holds `plan.json`, `history.jsonl`, `feedback.jsonl`, plan attachments, and feedback attachments. Archiving moves the complete directory.
- After the Manager starts HTTP service, it asynchronously checks the legacy split layout. Migration uses same-volume rename operations without reading attachment bodies, keeps legacy reads compatible, and never overwrites a conflicting target; failures are recorded in the operational log.
- On first entry, RibiWebGUI loads only the active tab's first page: at most 8 plan summaries with priority details for those 8 plans, or at most 24 memories. Later pages load only at the scroll sentinel or after Load more. A next-page cursor no longer keeps the page in a loading state.

### Verification

- 91 focused tests covering plan storage, migration, attachment routes, feedback, history, QA, pagination, and WebGUI passed.
- TypeScript checking and `npm run webgui:build` passed.

### Runtime service fixes

- RabiSpeech audio-stream events now use reverse limited reads over the current-file tail and archive index. File scans run in worker threads without holding the event-append lock, while live client snapshots remain on the event loop. Read-only capability, model, record, speaker, and microphone-device scans also run in worker threads, preventing roughly 90 MB of archived events from blocking health requests during concurrent Speech page loading.
- Performance pages now read a bounded raw cache plus 10-second, 1-minute, and 5-minute incremental aggregates. A 720-hour disk retention no longer restores or keeps every raw sample resident, and 48-hour queries no longer synchronously scan large object arrays. Page queries no longer force a flush plus a second JSONL parse, and invalid recent-log limits fall back to the default. Persistent Manager and speech event streams no longer affect HTTP P95, top-level cards use the most recently reporting Manager runtime, and WebGUI starts theme, lightweight Route status, metadata, and network-option reads concurrently.
- Windows Relay scheduled tasks no longer inherit the default 72-hour execution limit and restart after failure. Runtime-state replacement handles an existing Windows destination file and restores an orphaned backup after an interrupted replacement.

### Local speech data and Windows desktop startup boundaries

- RabiSpeech runtime configuration, temporary files, and outputs now default to `%LOCALAPPDATA%\RabiPC\RabiSpeech`, while models default to `%LOCALAPPDATA%\RabiPC\models\rabispeech`. First startup copies a legacy package-local configuration once. `RABISPEECH_DATA_ROOT`, `RABISPEECH_MODEL_ROOT`, and the existing narrower overrides can select another local location. Model downloads, the Windows speech host, and Manager now share this layout instead of binding private runtime data to a Git checkout or installer directory.
- `Start-RabiRoute-Desktop.bat` now prefers the packaged `RabiRoute-Desktop.exe` when it exists at the project root and retains the Python desktop fallback for source environments. The clipboard-screenshot default moves from the game-conflicting bare `F3` to `Ctrl+Alt+V`, and normalization migrates the legacy default automatically.
- Manager now starts the rebuildable persona-sync manifest index asynchronously after startup, so a NAS manifest walk cannot block control-plane configuration migration and availability.

### Persona work contract and proactive-review evidence boundaries

- Persona-bound AgentPackets now append a shared per-turn work contract: separate facts, inferences, unknowns, and the smallest user-owned step; advance one verifiable action; and keep external messages, device control, deletion, payment, and third-party effects behind the Action Gate. Heartbeats are explicitly not attendance checks or default project audits.
- RabiLink proactive review prefers the role-specific `prompts/rabilink-proactive-review.md` and falls back to `prompts/proactive-review.md`. A reflection turn may briefly inspect local evidence only when the role supplies a bounded tool and the user has explicitly allowed it; raw evidence must then be deleted and cannot enter memory or outbound messages.

### Windows screenshot annotations and message-processing controls

- System screenshots now support moving and resizing the selection with eight handles, rectangle and arrow marks, editable multiline text, color selection, font-size changes, and `Ctrl+Z` undo. Copy, pin, and send bake annotations into the image. Tray and screenshot tests cover annotation bounds, history, clipboard behavior, and actions queued until the image is ready.
- Message-processing `maxAgents` now defaults to `1`. Route APIs expose worker/affinity readback, cleanup of stale helper tasks scoped to the Route and workspace, and controlled limit changes.
- For formal project-specific workspaces, the Codex `Stop` Hook sends group progress only for effective progress and deduplicates by plan/progress fingerprint. Completion notification proceeds only after Outbox returns a `sentMessageId` and platform-reference readback succeeds; missing group mapping or platform receipt keeps the task incomplete.

## 0.2.0 - 2026-08-22

### WebGUI themes and hardware display checks

- Fixed dark mode surfaces that still used light card, sidebar, app-bar, input, and dialog backgrounds. Settings, Plans & Memory, Speech, Performance, User Guide, and Model Management now use shared theme tokens.
- Theme choices now preview immediately; Save persists the selected host setting.
- Windows Chrome hardware checks covered 1600×900 and 390×844, light and dark modes, major pages, Quick setup, Add Route, Model Management, locale switching, Route switching, and the mobile drawer. No page-level JavaScript error or horizontal page overflow was observed.

### Cordis plugin runtime and Manager plugin refactor

- Added exact `cordis@4.0.0-rc.8`, with all Cordis compatibility code contained under `src/runtime/`.
- `codex`, `dsh`, `copilotCli`, `marvis`, and `astrbot` register as independent Fibers in one Agent Adapter catalog. `createAgentAdapter()`, message templates, Desktop IPC, and DSH delivery remain compatible.
- Lifecycle tests cover unloading one adapter Fiber, disposing the root Context, rejecting duplicate types, and matching the built-in manifest catalog. Type parsing, Gateway configuration enums, Manager scan metadata, and Quick Setup input now read the same manifest. The declarative Contribution Registry filters navigation, settings sections, status cards, commands, tray menus, hotkeys, and themes for WebGUI/Desktop and removes entries when the owning Fiber unloads.
- Complete message endpoints and resident Gateway plugins are now separated as `MessageEndpointType` and `GatewayMessageAdapterType`. Routes containing only `speech`, `rolePanel`, `wearable`, or `remoteAgent` no longer start empty Gateway child processes. Mixed Routes pass only the Gateway subset to the resident process, while one-shot delivery still reads the full endpoint set. `disabled` remains only a legacy configuration-read sentinel. Gateway has removed placeholder factories, the compatibility creation factory, and `legacyDisposers`; WebGUI uses the same Gateway type predicate.
- Generic Webhook, FenneNote, XiaoAI, RabiLink, Heartbeat, NapCat, WeCom, Weixin, and Feishu now have Fiber-owned lifecycles. The RabiLink Fiber acquires a cancellable Relay-worker lease after listener readiness; disposal first stops HTTP acceptance and releases the port, then releases the final lease to stop SSE, task claims, attachment downloads, completion acknowledgements, and reconnects. Wearable no longer creates a Gateway Adapter or starts the shared worker, while Manager API retains health-data ownership. A real `dist/index.js` process verified RabiLink `ready -> Ctrl+C -> disabled`, `relayWorker=disabled`, and port release. FenneNote and XiaoAI reuse generic Webhook listener readiness, port-conflict rollback, connection closure, and repeated mounting; the Gateway compatibility creation branches for all three HTTP adapters have been removed. A real built process verified simultaneous FenneNote and XiaoAI `running`, followed by `disabled` and release of both ports after Ctrl+C. Feishu startup awaits HTTP listener readiness and rejects Cordis mounting on port conflicts; disposal closes active connections and the listener, prevents incomplete requests from updating status, appending messages, or triggering Forwarding, and permits same-port remounting. Missing app credentials, Verification Token, Encrypt Key, or event-subscription confirmation prevents server creation. A real built process verified `listening -> Ctrl+C -> disabled` and port release. The Gateway entry now mounts only the nine resident message adapters from the Registry.
- The resident Gateway now uses one Cordis root Context and mounts the Agent Adapter Registry, Message Adapter Registry, and Contribution Registry under that root. `src/index.ts` only dispatches invocation types. One-shot alert, replay, manual-trigger, role-panel, plan-feedback, speech, and Direct Agent Envelope commands cannot start the Message Adapter Runtime or Contribution Runtime. The reusable `RabiCordisRoot` now serves Gateway and Manager with initialization deduplication, failure retry, initialization-aware disposal, and idempotent root disposal.
- Manager Plugin Runtime and the unified Plugin/Contribution Catalog API are implemented. The presentation Contribution Catalog publishes only `page`, `navigation`, `settings-section`, `status-card`, `command`, `tray-menu`, `hotkey`, and `theme`; `host=web|desktop` filters presentation contributions only while the instance list stays complete. Manager plugin `apply` hooks register business HTTP routes in `ManagerPluginRouteRegistry`. The public catalog carries no arbitrary `target`, `endpoint`, `query`, `body`, or `resourceRoot`.
- “Everything is a plugin” includes presentation: WebGUI and Desktop are minimal hosts, while active plugins publish pages, navigation, settings sections, status cards, commands, tray menus, hotkeys, and themes through the catalog. `manager:desktop` owns Desktop settings and command entry points, and `manager:diagnostics` owns the Log Diagnostics page and navigation; catalog outages or refresh failures immediately withdraw stale contributions and system listeners while fixed recovery entries remain. Ordinary DSH plugins run as Fibers in the same Node process, while Cordis `isolate` separates service scope only; dedicated capabilities create subprocesses and Workers explicitly. RabiRoute requires unknown or high-risk third-party extensions to use a separate process.
- Manager plugin composition is now driven by `data/manager.json.managerPlugins`. The watcher reconciles changed instances only; failed reload restores the previous definition; persona, speech, and performance effects dispose with their Fibers. This update also adds reconciliation state/APIs, WebGUI SSE catalog refresh, a versioned JSON Lines isolated-process contract, capability grants, health checks, deadlines, sanitized errors, Windows process-tree cleanup, and the public `examples/data/manager.json` starter.
- Manager plugin disposal now waits for both HTTP responses and actual business Promises registered through `ManagerPluginRequestTracker.trackOperation()`. Agent send/cancel, thread operations, Gateway configuration and replay, message processing, provider control, Desktop shutdown, message-adapter scans, and Remote Agent routes all use the same drain contract. Remote Agent callbacks receive plugin-scoped cancellation and must finish; NapCat records PIDs after launch and after readiness; batch reconciliation deactivates in reverse current activation order before desired-order activation. `/manager` and every `/manager/*` path remain control-plane JSON responses.
- Migration of all 28 built-in Manager plugins is complete. The central HTTP chain is limited to LAN authentication, the read-only write gate, plugin route dispatch, Manager SSE, plugin catalog/reconciliation, static assets, JSON 404 for control paths, and WebGUI HTML fallback for all other paths.
- `manager:diagnostics` independently owns `GET /meta`, `GET /api/gateways`, and the Log Diagnostics presentation entries. `manager:desktop` independently owns Desktop settings, configuration opening, Manager start, Desktop lifecycle, and shutdown routes, including delayed shutdown timers that have not run.
- Plugin route deactivation now unregisters entry points, rejects new requests, then waits for synchronous or asynchronous responses. The default drain deadline is 30 seconds, after which unfinished responses are destroyed. Unfinished Remote Agent tasks become `interrupted`. NapCat deactivation stops only instances explicitly launched and still owned by `manager:napcat-control`, never port-scan discoveries or externally started instances.
- Unregistered or deactivated Manager control paths such as `/api/*`, `/meta`, `/gateways`, and `/manager/*` now return a JSON 404 instead of falling through to the WebGUI single-page-app HTML response.
- WebGUI and Desktop resolve presentation contributions through host-owned trusted registries that can add new renderer, route, handler, and resource contracts. Unknown, unregistered, cross-plugin, or unsupported contributions fail closed.
- Page, navigation, command, menu, hotkey, and theme references must resolve within the same plugin instance and registration batch. Catalog outages or refresh failures withdraw stale contributions while recovery entries remain available. A controlled Extension Host for arbitrary third-party presentation code remains future work.

- Production Manager startup now has one initialization path: `startManager()` mounts shared resources, composes all 28 definitions with their business hooks, and then performs initial reconciliation. Definitions use `provides/requires/optional` for the capability graph; missing requirements produce `waiting_dependency`, provider revision or active-state changes restart consumers through the capability chain, and duplicate providers reject reconciliation. `PluginCatalog.refreshDeclaration()` updates the manifest and `missingCapabilities` during reload and supports `active -> waiting_dependency -> active`.
- `ManagerPluginRouteRegistry` now uses stable `routeId` values and declarative matchers. Production Manager routes use real `exact/prefix` declarations; duplicate IDs and, when methods overlap, `exact/exact`, `exact/prefix`, and `prefix/prefix` path conflicts are rejected. Manager shutdown and startup-failure cleanup explicitly run `managerPluginRuntime.unmount() -> managerSharedResourcesRuntime.unmount() -> managerCordisRoot.dispose()` so shared Workers/Persistence cannot stop first. Shared pools and coalescing persistence support stop, drain, and restart. RabiLink stop waits for the LAN listener, sockets, Relay, SSE, WebGUI, and speech drains; a second `stop()` cancels a restart queued during shutdown, and both the configuration watcher and Rabi identity PATCH await asynchronous Relay synchronization.
- WebGUI adds trusted command/renderer registries, with active contributions controlling quick setup, Route creation, configuration opening, save, settings sections, and status cards. WebGUI and Desktop contracts are bound to `pluginId + instanceId`, so cross-plugin catalog references fail closed. The `manager:desktop` settings section owns system-selection, system-screenshot, clipboard-image hotkey, and login-startup settings. Desktop uses one frozen Registry for lifecycle and panel actions and withdraws stale contributions when catalog refresh fails. Trusted Python entry points execute in the Desktop process; stronger isolation and an owner-scoped registrar belong to the future Extension Host. AstrBot now requires `ASTRBOT_SESSION_ID` and calls only `POST /api/chat/send`; the old reconciliation short path, Agent availability endpoints, playback compatibility path, AstrBot plugin fallback, and deployment entry are removed.

- Unified validation passed: `git diff --check`, TypeScript type checking, backend build, WebGUI build, and configuration checks passed; `npm test` completed 1,360 TypeScript tests (1,359 passed and 1 skipped) plus 55 script-contract tests; all 202 Desktop Python tests passed.

### DSH can own the full Primary Agent and Plan Secretary path

- DSH setup now follows **API address → workspace → session**, with existing-session selection, typed-name resolution, idempotent create on save, complete-ID binding, automatic initialization, and session-list pagination.
- A DSH Primary Agent can use Message Agents, Plan Secretaries, dedicated memory consolidation, Hook enforcement, and **only the Primary Persona may send**. Auxiliary sessions remain bound to the selected primary adapter and workspace, and DSH failures never fall back to Codex.
- The DSH `RabiRoute Agent` plugin provides thread bridge, outbound send, plan, message-processing, memory, and Agent-communication tools and sends only the unified `messageSource` contract to Manager. Real-profile repeated delivery, restart readback, and tool-owner acceptance remain pending.

### Unified Windows desktop entry

- The Windows product entry is now `Start-RabiRoute-Desktop.bat` and `RabiRoute-Desktop.exe`. The system tray, task window, and local Manager backend form one RabiRoute Desktop runtime.
- Normal startup records one desired state and supervises missing components; exiting RabiRoute Desktop stops the local backend. If desktop dependencies are missing, Windows desktop startup fails instead of presenting Manager/WebGUI alone as a complete desktop launch.

### Unified message source and message content

- Every non-empty RabiRoute handler delivery carries `messageSource`. Source types are message endpoint, Agent, plan, and system, each with its required endpoint, session, plan, event, Route, name, and complete-ID fields.
- Every final body starts with `[消息源]`, immediately followed by `[消息内容]`; event details, recent messages, collaboration rules, and response contracts follow the message content.
- Agent sources require the actual Agent endpoint (`codex`, `dsh`, `copilotCli`, and others), session name, and complete session ID. Agent-to-Agent delivery also requires `messageSource.sessionId === sourceThreadId`.
- The Agent adapter interface now accepts only a structured envelope, never a bare string. `contextBlocks` and `controlBlocks` follow message content in that order and reject nested envelope headers.
- Non-empty Agent `create` and `send` requests both verify `sourceThreadId`; the actual Codex Desktop or DSH owner name replaces stale submitted names. Manager-owned plan progress, approval, and QA events show plan identity only, while a verified plan-task return may include its source session.
- Legacy `[投递源]` wrappers, nested envelopes, and old Agent response wrappers are migrated automatically. Old replays without structured provenance are labeled `历史投递记录`; a single replay that cannot rebuild its original source uses this controlled fallback without guessing an endpoint or Agent.

### Archived Agent tasks are replaced automatically

- When the bound Primary Persona, Message Agent, or plan secretary task is archived, the next real delivery creates a new Desktop task, persists the replacement binding, and delivers to the new task. RabiRoute does not deliver into archived history or reuse another same-name task.
- Message Agents keep their slot number, affinity history, and message associations while resetting initialization for the new task. Plan secretaries update both the Route `codexPlanAssistantSessions` entry and the plan `secretaryBinding`.
- Scans, status refreshes, and input blur remain read-only and never create tasks. Real prompts still use only `RabiRoute -> Desktop IPC -> target task owner`; no fallback Runtime is introduced.

### Windows supports a system-wide selected-text menu and screenshots

- The WebGUI **Settings** page can enable **Enable selected-text menu**. Windows applications support mouse dragging and `Shift` keyboard expansion. The bar is horizontally centered on the selection, above upward drags and below downward or same-line drags. Normal applications use UI Automation; when Unity lacks that interface, guarded temporary copy input is used and the clipboard is restored. Without a system caret, the most recent click in the same window anchors the bar. Hovering over **Send to** lists every enabled and running persona, and clicking one sends the text to that Route. **Selected-text reading** is a sub-feature: when it is on, the left button reads the text after a click; when it is off, the bar keeps only **Send to**. The TTS model selector appears only when both **Selected-text reading** and **Advanced options** are on. Selection alone never reads or sends text.
- The same page can enable **System screenshot** and configure a global shortcut. Pressing it in any application opens a screenshot preview where the user can enter text, choose an active persona, and click **Send**. The image and text reuse role-panel delivery, and Codex/DSH receive real image input. Screenshots stay in the private `.rabiroute-message-images/` directory; the tray watches configuration changes, so restarting the tray is not required.

### WebGUI page labels switch immediately

- Clicking Console, Message Adapters, Persona Configuration, Plans & Memory, Speech Service, Performance, or Runtime Diagnostics immediately updates the selected state, top title, and URL and shows a shared loading message.
- Page code and data load asynchronously after the switch. If an old page chunk is no longer available, WebGUI still refreshes once and restores the intended page.
- The Chinese UI no longer rescans every added subtree for translation. English DOM localization is split into batches of at most 4 ms and 200 nodes per frame, preventing large pages such as Message Adapters from creating one translation long task during mount.

### Heavy Manager requests no longer occupy the HTTP main thread

- Codex Desktop task-catalog discovery now waits at most eight seconds. A timeout stops the short-lived metadata process, returns partial discovery results, and shows a retry hint. Performance logs add `manager.agent_scan.desktop_ready` and `manager.agent_scan.codex_catalog` to distinguish Desktop connectivity from task-catalog latency.
- The process-wide low-priority heavy-read budget increases from one to two. Agent discovery remains isolated in a child process while one execution slot stays available for memory or performance reads, avoiding queue waits close to one minute.
- Heavy read tasks moved from Worker Threads to low-priority child processes. A memory-catalog scan had produced a 2866.8 ms Manager event-loop maximum; process isolation keeps heavy reads out of the HTTP process's V8 runtime and scheduling class.
- Read tasks reuse resident child processes instead of restarting a process and reloading modules for every memory read, Agent scan, or performance query. All pools share a process-wide limit of two heavy tasks; `/meta` exposes `executionMode`, `workerPids`, the shared budget, current process count, and cumulative spawn count.
- Performance aggregation, raw JSONL parsing, and response JSON serialization use a dedicated single-process pool. Identical queries share one task, only one task may wait, and saturation returns 503 with no HTTP-main-thread fallback. Manager streams performance history one record at a time during startup.
- Agent discovery moved into a dedicated bounded child process, and concurrent identical scans share one task. Codex Desktop tasks default to pages of 200; Route settings and Quick Setup can load more instead of constructing an approximately 12 MB task list at once.
- Recent and consolidated memory enumeration, Markdown/JSON parsing, lifecycle projection, and `viewedAt` writes moved into child processes. Reading one memory no longer rescans the full directory on the HTTP main thread.
- The message-processing board now returns a summary DTO and omits attachments, raw reply context, and complete evidence from list responses; the requirement-detail API still returns the complete record.
- Added stage telemetry for Agent discovery, memory Workers, message-board summaries, and RabiSpeech `/health` and `/v1/capabilities`; `/meta.agentScanWorkers` exposes discovery queue status.
- Concurrent RabiSpeech status readers now share one local probe, adjacent calls reuse a 500 ms status result, and telemetry records `manager.speech.status.shared_flight` plus `manager.speech.status.cache_hit`, avoiding duplicate timeout requests when the service is offline.

### Older group sources can restore exact send-review evidence

- When a source message falls outside the recent window, `send-context` restores only one record with the same Route and source ID from the persona's formal group history. Missing, duplicate, or conflicting Route evidence is rejected instead of returning the misleading `found 0 context records` result.
- Reference and image checks for tracked group replies use the formal source evidence bound to that approval. A stale `conversationKey` cannot rewrite the formal group; group, Route, instance, or target mismatches and unreviewed image attachments still fail closed. Ordinary untracked sends do not use this recovery.

### Manager recovery safely resumes confirmed-missing sends and task creation

- An absent managed-send receipt now returns `missing` instead of being mislabeled `uncertain`. With the original `deliveryId` and an unchanged payload, Manager retries once only when the same Route's Outbox authoritatively contains neither a request nor a terminal record. An existing request, a different payload digest, or another non-terminal retry remains non-replayable.
- A Codex task creation reservation stuck in `creating` for more than five minutes may move through `failed_before_create` and retry only when it has no `threadId` and a second `state_db` lookup finds no task with the same name and workspace. An existing `threadId` or insufficient lookup evidence becomes `uncertain` and cannot create a duplicate.

### Incomplete plan feedback resumes after Manager recovery

- After startup, Manager scans `pending/failed` plan guidance and approvals and reads the original bound task by stable `feedbackId`. Accepted feedback only receives its missing delivery receipt; active tasks and failed readbacks wait; confirmed-missing feedback is replayed once during the current Manager process, avoiding both permanent interruption loss and blind duplicate sends.
- Business tasks now write results with stable ID `response-<feedbackId>`, and recovery recognizes that result before reading Desktop history. If Desktop accepted a turn but the IPC response timed out, Manager briefly continues readback; an active turn remains `pending` instead of being immediately marked failed or replayed.

### RabiSpeech startup failures are actionable

- Manager now launches RabiSpeech through `scripts/start.ps1`, keeping Python, private dependencies, and NVIDIA DLL paths consistent with manual startup. `/health` now performs only fast readiness detection, so model discovery and warm-up no longer make an online service appear to have timed out.
- The Speech Service page renders separate cause and recovery lines. Missing dependencies, port 8781 conflicts, configuration errors, and readiness timeouts receive matching actions, while only a sanitized startup-log tail is returned.

### Work-group issues support managed registration

- XinghaiBuilder's managed issue registration now accepts work-group issues with a verified quoted claim. It restricts the source to the configured work group `<WORK_GROUP_ID>`, verifies the source message and a matching claim receipt with `status=sent` plus `sentMessageId`, enforces unique plan/task bindings, two deduplication passes, and three-way workspace agreement, and idempotently produces a `governanceVersion=3` mapping. Tencent Sheet and direct user-request registration semantics are unchanged.
- A legacy unified-Outbox claim that was really sent but missed the dedicated receipt ledger can now be recovered only after the local outbound record and the live NapCat reply segment agree. Forged input, one-sided logs, and non-sent records remain rejected, and recovery does not resend the group message.
- Work-group `begin` no longer limits business-task types to a fixed legacy list. Structurally valid formal tasks such as `[project-specific][只读调查] ...` are validated through full task ID, workspace, plan binding, and registration mapping, while Plan Secretary titles and unstructured impersonation remain rejected.

### project-specific Main development no longer waits for an exclusive Unity workstation

- project-specific plans no longer freeze because the formal Main Unity Editor is open, importing, temporarily unavailable through MCP, or using a shared test queue. The original business task continues implementation, narrow SVN work, static asset and serialization contracts, non-Unity runners, and CLI validation; remaining GameView or interaction checks become human or later runtime acceptance.
- Plan orchestration, Plan Secretary, closure Skills, completion-message templates, and the project-specific package/QA contract now use the same rule. The Editor and another task's tests remain undisturbed, while unrelated full-suite failures are recorded without blocking matched validation or feature development.

### Package and QA use a four-stage delivery lifecycle

- Non-terminal plans expose only green `In progress`, blue `Awaiting package`, purple `Awaiting QA acceptance`, gray `Paused`, red `Awaiting approval`, and orange `Awaiting manual verification`. The stable QA status key remains `等待 QA`; external decisions, permissions, information, assets, accounts, devices, owners, and receipts remain internal gap details; `manual-verify-*` appears only after development closure when a visual or interaction check remains.
- Awaiting package reads revisions, applicability, matching-test results, submission, and conflict-free readback from the plan's completed delivery steps. A later delivery-verification step does not return a plan to In progress when those five requirements are complete and only package identity or inclusion proof is missing; a missing requirement continues the original task.
- QA sending and `sentMessageId` no longer create a `package complete, send QA` main stage. Inside green QA, a missing receipt selects `send_qa_request`; a real receipt with only the verdict outstanding selects `wait_for_qa_result`. Strict audit rejects contradictory structured steps and wait text.
- QA feedback is consumed only for a structured QA step when a user or external source states an explicit QA verdict. Guidance responses, approval responses, Agent-reported test counts, and bare `passed / verified` prose cannot complete a plan.

### Plan lists support combined status and tag filters

- Status, importance, and urgency sorting now compare Manager-projected integer levels, while update-time sorting continues to compare timestamps. Importance and urgency use `0–4`; labels and colors are mapped separately. Legacy `priority` and `dueAt` remain read compatibility inputs. Highest importance now precedes high, medium, low, and unset plans.
- Removed the duplicate leading status badge from plan-directory rows. Each row now keeps exactly one trailing label for the active sort mode: status, relative update time, importance, or urgency, with distinct colors for different levels.
- **List sorting and filters** now uses extensible groups. In addition to presentation statuses, users can search and select plan `keywords` tags. Values within each group use OR matching, while plans must match both groups.
- The trigger and result summary show the active filter count, with per-group clear actions and **Clear filters**. **Done** still sends the draft to Manager, which applies it before pagination so the directory and cards share one result.
- Narrow screens stack the groups into one column. Checkboxes, close controls, and actions keep at least 44px targets with visible keyboard focus.

### Delivery prompts and language-style risk control

- Default workspace policy, proactive communication, Agent reply contracts, Message Agent initialization, and Plan Secretary notices now use compact wording. Repeated explanations moved to documentation or Skills. Current persona templates were shortened while preserving project ownership, task binding, attachment review, delivery exit, and receipt boundaries.
- Personas may bind a target language-style Skill through `languageStyle.styleSkillUrl`. `/api/agent/send` defaults to `styleValidation=1`; failures return reasons before Outbox, and the same `deliveryId` may be confirmed with `styleValidation=0`.
- Added `POST /api/language-style/validate`. The Codex language-style Hook uses the same endpoint and reports only failed checks without rewriting or blocking output.

### Codex Hook plugins remain independent

- `rabi-codex-context` Hook commands load scripts only from their own `PLUGIN_ROOT`. A regression test now forbids references or writes to `.codex`, `.agents`, `config.toml`, `marketplace.json`, or another plugin, so an independent language-style Hook can register the same lifecycle events alongside RabiRoute.

### Outbound messages are attributable to an Agent session

- `/api/agent/send` now requires `sender.agentType` and `sender.sessionId` for every message channel. Completed results and idempotency receipts retain both fields, and requests missing either field are rejected before Outbox.
- In addition to receipt lookup by `deliveryId`, maintainers can use `GET /api/agent/send/traces?channel=...&sentMessageId=...` to trace a real QQ, WeCom, speech, or other endpoint receipt back to the calling Agent type and complete session ID. Older receipts do not contain these fields and cannot be retroactively attributed.
- With Codex Message Agent mode enabled, an inbound QQ group message that quotes an Agent-sent message traces the send session by endpoint, platform message ID, and Route, then gives the matching complete session ID in the pool the largest single scheduling preference. The final choice still ranks all affinity scores; an older receipt, no matching task, or a lookup failure only removes this preference and does not block delivery.
- Every NapCat group send must explicitly include `params.replyToMessageId`. Agents should use the real source ID when one is available, or the empty string `""` for an intentional unquoted message. Omitting the field returns an actionable pre-send error that explains both choices.
- Message-processing replies now use `GET/POST /api/message-processing/requirements/:id/send-context`. The Agent submits its reply decision first, then reviews the latest bidirectional messages, prior Agent replies, and the complete source chain. Manager binds a two-minute approval to the context version, sending session, destination, and payload. A new group message, another Agent reply, a changed requirement state, or changed request is rejected; Primary Persona and other Agents cannot bypass the gate with an untracked source quote.
- NapCat now downloads inbound QQ images into the runtime directory immediately and passes each local file to Codex Desktop as a `localImage`. A failed download remains unavailable evidence; a Message Agent may retry or hand off but cannot guess from text and reply without inspecting the image.
- Message-processing requirements now include `sourceEvidenceReview`. Outcomes must cover the current source message, recursive reply chain, and every attachment with an actual observation. The nearest five-minute discussion fragment stays adjacent to the current message so another participant's correction of the Agent's prior reply is not separated from the current issue.
- Ordinary AgentPacket delivery now presents `[Recent messages]` before the current `[Message]`; focused discussion, immediately addressed context, and reply parsing remain adjacent to the current message. `heartbeat` and `plan_feedback` still omit recent messages.
- When a quoted NapCat group message contains images, `/api/agent/send` now requires `params.replyImageDescriptions` with one concrete content-and-meaning description per image in original order. A missing source, unreadable image, count mismatch, empty description, or generic `reviewed` response is rejected before an idempotency reservation and does not create a failed-send receipt.
- After the real QQ send succeeds, RabiRoute creates or appends a same-name `.md` beside every `napcat-media` image. It records the source message, image position, Agent type, complete session ID, `deliveryId`, QQ receipt ID, and description. The send result returns archive mappings without copying description text into operational trace lookups.

### Removed the duplicate Console introduction card

- The Console no longer starts with a large card that repeats the current Route, runtime state, and message inputs. It now opens directly on the status summary. Quick setup remains in the sidebar, Route restart remains in the Route list and Log diagnostics, and action failures appear inside the Route list.

### Four Plans & Memory categories

- The Plans & Memory page now has four tabs: Current Plans, Recent Memory, Consolidated Memory, and Archived. Source memories that completed consolidation no longer count as recent and appear under Archived with archived plans, while stable recallable outputs have their own Consolidated Memory tab.
- Manager memory paging and counts now expose an `archived` category. Existing source files need no migration because their current `consolidatedAt` field defines archive membership.

### Persona automation and scheduled scripts

- Persona configuration now uses generic `automationRules`: triggers are message arrival or a schedule, and actions are Agent delivery or script execution. Legacy `notificationRules` and nested heartbeat schedules migrate on read and use the new structure after saving.
- Schedules support fixed intervals, daily times, and one-off date-times. Message-triggered scripts reuse existing route-kind, regex, group, and speaker matching. Agent delivery and script execution keep separate results.
- Local scripts are disabled by default and restricted to `.cmd`, `.bat`, and `.py` files inside the current persona's `scripts/` directory. Path escape, link escape, and arbitrary command text are rejected. Scripts do not inherit Manager tokens, passwords, or message bodies, and the same rule cannot overlap on the same Route.
- The Persona page replaces the old message-template list with **When a message arrives / Scheduled tasks** tabs, groups message rules by source, and shows fields dynamically for the selected trigger and action. It reports disabled inputs, missing script permission, invalid regex, and missing schedule values inline.

### Identity positioning and conversation-situation context (experimental)

- A persona can now maintain participants, endpoint-account mappings, and relation cards scoped to specific conversations or projects by the exact key `platform + endpoint identity namespace + stable sender ID`. Candidate relations are not treated as confirmed facts, and concurrent sync branches remain conflicted until an explicit review supersedes them.
- The Persona page projects this data into **Recognized identities / Unrecognized identities**. A company QA or other shared account may appear for several recognized people with a **Shared** marker. Who may use the account and who wrote one particular message remain separate conclusions, so an account nickname no longer needs a fictional person record.
- A recognized person now uses the whole card to open one identity workspace. Basic details, endpoint accounts, speaking habits, and relations are viewed and edited in the same interface without a three-dot dropdown or long-term versus short-term relation types. Accounts and relations still save separately, so a partial success is not presented as one successful all-at-once update.
- Ordinary delivery can inject confirmed people, possible users of a shared account, and a conversation-situation assessment without chat text. Reply chains, task continuity, explicit self-identification, and speaking-habit consistency may support per-message attribution, but they cannot confirm identity alone, overwrite the shared-account relationship, or grant project authority.
- When a trusted endpoint supplies a stable sender or voiceprint identifier and the message actually matches a Route, the persona automatically creates a reusable **getting to know** candidate. Deferred review retains those endpoint clues. Client claims, forwarded or quoted content, and inputs without a stable account identifier continue to fail closed. Unit and Manager API integration tests cover exact identity keys, shared accounts, candidate/confirmed/corrected states, voice compatibility synchronization, malformed-record recovery, and AgentPacket injection. Human conflict review across synchronized peers and long-running acceptance remain pending.

### One explicit API for Agent outbound messages

- Removed legacy `POST /api/agent/replies`. Agents can only call `POST /api/agent/send` and must provide a stable `deliveryId`, exact `routeId`, `channel`, channel-specific `params`, and `payload`; source `replyContext` no longer selects the destination.
- The explicit channel overrides the Route's default pipeline. A `channel=napcat` request cannot be redirected to TTS by Route configuration; QQ, WeCom, RabiLink, speech, and other channels validate their own target parameters.
- The Message Processing board closes a send requirement only when the sent channel matches the source endpoint, the result is `sent`, and platforms such as QQ return a real platform identifier. Successful TTS synthesis cannot impersonate a QQ send.
- Durable idempotency receipts now use `data/agent-send-idempotency/` and `GET /api/agent/send/receipts/:deliveryId`; uncertain results for the same ID still fail closed and are never auto-resent.

### Persona-private Bilibili history shards

- Bilibili history jobs now require a `roleId`, and item records inside the requested window are written only to that persona's `runtime/bilibili-history/daily/YYYY-MM-DD.jsonl`. Date files are physical shards of private facts, not archives, consolidated memory, or expiry. Stable IDs, atomic writes, a rebuildable index, and per-job deduplication keep page retries from duplicating records.
- Read-only day-index queries scan shards in memory and do not write during GET or Manager read-only acceptance. Active legacy jobs without a `roleId` pause with recovery guidance instead of remaining permanently runnable.

### Mobile hot-speech delivery now requires Manager-owned device trust

- RabiLink mobile audio is now persisted by RabiSpeech before Manager delivery. Manager issues `speech_runtime_record_binding` trust evidence only when the submitted record ID, text, stable device ID, transient stream ID, and adapter type all match that persisted ASR record, and it replaces caller-provided recognition and speaker segments with the recorded evidence. Knowing an online device ID, forging trust metadata, or rewriting recognition segments cannot prove the current utterance; missing records, verification failures, and speech-runtime failures remain fail-closed.
- When Manager starts read-only, the Bilibili history bridge now pauses legacy active jobs without a `roleId` only in memory and no longer writes that compatibility migration back to runtime state.
- Android continuous capture remains privacy-sensitive. PCM RMS diagnostics are limited to debug builds and one sample every five seconds so release builds do not expose a continuous speech-activity signal or flood Logcat.

### RabiLink resident interaction and model selection

- Android foreground and message notifications use the active persona name, and the resident listening notification can request an immediate conversation review. Phone/glasses connection wording, notification channels, and recovery cues were aligned. Quick setup can select or enter the Primary Persona model, and the Rokid AIUI configuration assistant uses that selected model.
- Tray startup and one-shot health checks allow longer Manager cold-start probes to avoid false failures on NAS or cold caches. The hidden-window wrapper still runs only the fixed local health-check command.

### Manager-owned Primary Persona model settings

- Route configuration now includes Primary Persona reasoning effort, and the existing Primary Persona model setting is applied to new Codex Desktop turns. WebGUI edits both values in the Codex Agent section. They affect only the Primary Persona and do not override Message Agents, Plan Secretaries, or independently bound Plan Agents.
- Fixed an explicitly started Route continuing to deliver through its stale Gateway child after a task-binding save while `RABIROUTE_MANAGER_AUTOSTART=0`. Disabling autostart now prevents stopped Routes from being launched automatically, while a changed running Route still restarts with the new full task ID, model, and reasoning effort; disabling a running Route also stops it for real.

### Lower Manager load on Plans & Memory

- Plan-directory status and relative-time labels now stay fixed on both sides; only an overflowing title moves at a constant speed on hover or keyboard focus, and the directory no longer causes page-wide horizontal scrolling. The result count sits beside the directory title, while an independent **List sorting and filters** dialog occupies the top-right action. Only **Done** sends status/time ordering and status filters to Manager, then immediately reloads the complete plan list so directory and cards share one result.
- After all plan summaries load, WebGUI asynchronously batches the real Codex Desktop state for each bound Task Agent and optional Plan Secretary without blocking the first screen or repeating a plan in the same pass. A working Task Agent replaces directory time with a spinner; idle, timeout, failure, and missing-task results preserve time. Expanded details show Agent work state and task state, use Unknown when the three-second budget expires, and can locate an exact valid non-working binding in Codex without sending a message or creating a replacement task.
- Fixed Recent Memory reaching zero without starting consolidation. Manager now arms a one-shot task for the earliest 72-hour deadline, reevaluates activity at that time, freezes the batch's 24-hour candidate range, and delivers it automatically. `memory-consolidation` is a Manager-owned event and does not require a persona notification rule. Accepted runs record `deliveredAt`, are not redelivered after a Manager restart, and the UI shows that consolidation is in progress.

- Recent Memory cards now separate recorded time from the last true recall hit. Manager dynamically caches the next 72-hour trigger item and a `willEnterNextConsolidation` candidate boolean from each memory's update/recall time. During the final 24 hours, WebGUI shows a separate countdown panel, the least-active memory, the candidate count, and card markers. A direct ID read no longer counts as a recall hit that postpones consolidation.
- A consolidation cohort is now frozen at the least-active memory's original 72-hour trigger. The run includes only memories already beyond 24 hours at that instant; delayed execution does not append items that crossed the boundary later. Runs persist the trigger memory, original trigger time, and candidate cutoff, while UI markers and the real request share the same Manager algorithm.
- New recent and consolidated memory files use Markdown bodies with structured frontmatter; legacy JSON remains readable, and Markdown wins without duplicate counts for the same ID. WebGUI renders mixed text/images while allowing only HTTP(S) images and blocking local absolute paths and dangerous protocols.
- Codex Agent settings now include a **Dedicated Memory Consolidation Agent** switch. When enabled, automatic-deadline or manual memory consolidation goes only to the persistent Desktop task `<Primary Persona task name> 记忆整理`, defaulting to `gpt-5.6-terra`; failures do not fall back to the Primary Persona or another Runtime.
- Each memory card is capped at 512px. Overflowing body content is clipped without an internal card scrollbar, and **View details** opens the complete memory.
- Fixed Recent Memory showing `0` when Plans & Memory was opened directly. A lightweight count request now runs in parallel with the first plan screen without preloading memory bodies or requiring a tab switch.
- The recent-memory consolidation panel now shows the explicit time remaining in hours and minutes. Once due, it shows `0 min` and `trigger time reached` instead of only a generic due-state message.
- RibiWebGUI now orders its top tabs as **Current Plans / Recent Memory / Archived**. Current Plans shows the non-archived plan category instead of repeating recent memory below it; Archived continues to combine archived plans and consolidated memory.
- The plans page requests only eight summaries for the first screen, then completes the current result in visible-tab background pages of up to 50. Manager applies category, search, ordering, and filters before pagination; the browser does not maintain a second list policy.
- Recent and consolidated memory now use separate pages with at most 24 visible-category items on the first screen. Unchanged presented-plan catalogs and parsed memory directories are reused until their source files change.
- A hidden browser tab stops further loading and closes that page's Manager event connection. It performs one catch-up read when visible again, preventing duplicate knowledge tabs from continually multiplying disk reads, rendering work, and event connections.
- Persona Sync no longer writes another timestamped evidence copy every time automatic reconciliation rediscovers the same unresolved conflict. It reuses evidence when persona, path, peer, remote content, deletion state, and base hash are unchanged, while different identities or hashes remain separate conflicts. Conflict listing now builds and caches a persona-scoped catalog asynchronously, shows one representative for legacy timestamp copies, and no longer monopolizes Manager while traversing a million-file directory. One explicit resolution archives the duplicate evidence group without deleting evidence.

### Windows packages no longer include speech runtime by default

- Windows installers and portable packages now contain only the components required for the RabiRoute desktop by default. They do not build or copy the RabiSpeech Windows runtime and do not install ASR/TTS Python dependencies or models.
- Speech-plugin scripts remain available in the package. Users explicitly run `scripts\install.ps1` and select models only when speech is needed; maintainers may use `build-windows-release.ps1 -IncludeSpeech` for a package that includes the speech process host.
- RibiWebGUI now has a host-scoped **Model Management** page. It can list allowlisted TTS, ASR, and speaker models even when RabiSpeech is not installed or running, prepare the private speech environment, and download one weight set at a time.
- Downloads accept only fixed aliases from the repository `model-catalog.json`, serialize jobs, and update the page through Manager events. The UI distinguishes downloaded weights from isolated-runtime or real-inference validation; licensed ONNX-VITS packages remain manual imports.
- **Model Management** now opens on demand from a top-right button on Speech Service instead of occupying a separate sidebar page. The legacy `/#/models` address still redirects to Speech Service; installation and download APIs are unchanged.
- Fixed a long-open browser tab remaining on the previous page when **Speech Service** was selected after a WebGUI rebuild. If the old page chunk no longer exists, the UI preserves the selected address and reloads once. A session-scoped guard prevents reload loops, and ordinary speech-status errors do not trigger this recovery.

### Critical project-fact recording

- Message requirements now identify possible schedule, scope, approval, ownership, and release facts. A Message Agent cannot reply or close quietly until it supplies a typed plan, memory, or project-document reference together with verification evidence and time.
- Manager reads the referenced record and verifies that it contains an original source message ID. Project documents accept only current-project relative paths; absolute paths, parent traversal, and filesystem-link escapes fail closed.
- Sanitized regression cases cover internal target dates without publishing real group IDs, message IDs, chat text, or project schedules.

### Path, directory, and module boundaries

- Added bilingual path and directory conventions for `src/` software modules, public `examples/data/`, private `data/`, internal `data/.runtime/`, import staging, and `logs/manager/` operational logs.
- Internal interfaces now distinguish `routeDataDir` from `personaDataDir`; legacy `dataDir` is read only at the configuration compatibility boundary.
- Message-processing code now lives under `src/messageProcessing/`, and Manager operational logging lives at `src/manager/operationalLog.ts`. The message state machine is separate from JSON persistence, while `projectDirectoryLayout.ts` and `pathPolicy.ts` own fixed locations and constrained relative paths.
- Ordinary project-path conversion no longer guesses a previous workspace. Only explicit legacy-persistence reads perform compatibility migration. Public tests and interface examples use placeholder personas, message IDs, conversation IDs, and fictional dates.

### Shared NapCat HTTP endpoints

- Fixed configuration saves moving later Routes from a shared, live OneBot HTTP endpoint to the next unbound port. That drift made both referenced lookups and proactive Outbox group sends fail with `fetch failed`. Port conflict assignment now applies only to listeners owned by RabiRoute; an explicitly configured NapCat HTTP URL remains unchanged. Referenced replies and proactive sends keep the existing Outbox contract without guessed ports, automatic replay, or idempotency bypasses.

### Message-group and Message Agent configuration, phase one

- Fixed plan-progress notifications, plan/memory callback reminders, and pending Agent-to-Agent replies continuing to target an old Message Agent task after **Message Agent mode** was disabled, which made Codex Desktop switch tasks automatically. New chat messages and those unfinished follow-ups now go to the current Route's Primary Persona. Existing tasks and audit records remain but are no longer opened by these deliveries. If the Primary Persona is not Codex or lacks a complete task binding, delivery fails closed instead of silently selecting another task.
- Codex **Plan assistant tasks** now have a separate enable switch like **Message Agent mode**. Turning it off stops secretary handoff and automatic secretary-model selection while retaining the bound Desktop tasks for reuse. Manager now owns one shared `codexPlanAssistantModel`, defaulting to `gpt-5.6-terra`, instead of persisting a model per secretary. Existing bindings and legacy per-task models migrate on read, and WebGUI verifies that the running Manager preserves both the switch and shared model after save.
- With Plan Secretary enabled, Manager persists a separate `secretaryBinding` for every plan. WebGUI guidance/approval still reaches the business `taskBinding`, while the responsible Secretary simultaneously receives the control notice. Business-task Stop Hooks, ordinary progress, and state changes also go to the Secretary first instead of waking the Primary Persona by default. The Secretary escalates only decisions, approval, authorization, missing user input, cross-plan conflicts, complete closure, or safety-reviewed outbound communication. The original Primary Persona fallback remains when no usable Secretary is available so notifications are not lost.
- QQ, personal Weixin, Feishu, WeCom, role-panel, and RabiLink text chats now use message groups automatically without a per-endpoint switch. Endpoint cards retain only normal-pause, incomplete-sentence, and maximum-wait values. ASR/voice transcripts, heartbeat, commands, approvals, health alerts, and structured events continue direct delivery without added waiting.
- **Message Agent mode**, **Plan assistant tasks**, and **Hook management** are now handler capability declarations. Codex is currently the only handler that supports and displays them. Non-Codex Routes discard these accidental settings; future equivalent handlers may opt into individual features, while platforms with their own Agent orchestration do not inherit them.
- With Codex Message Agent mode enabled, heartbeat goes immediately to an independent Message Agent without conversational settling or recent chat history and is no longer affected by **Skip heartbeat while task is busy**. That switch is shown only while Message Agent mode is off. After save, WebGUI verifies that Manager preserved the new field and explicitly asks for a Manager restart if an older process drops it.
- Fixed **Trigger now** keeping its button busy until the Agent delivery finished. Manager now follows the existing background-delivery contract used by plan guidance and approval: it returns `202` as soon as the request is accepted, while the adapter log records the final success or failure. A repeated request for the same Route and rule reports the active delivery instead of spawning a second process. Message Agent Manager lookups now use a one-shot HTTP connection and wait for that connection to close, preventing Windows delivery children from asserting during post-success cleanup and being logged as failed.
- First-time Message Agent task resolution now filters the Codex app-server state index by its system-generated stable name instead of paging through the complete Desktop task catalog. Deliveries with an exact task ID remain direct, while ordinary task binding keeps complete lookup and retains its duplicate-name, workspace, and archive checks.
- Message Agent tasks now use the persona name as their stable prefix and follow the same convention as plan-assistant tasks: one task is named `<persona name> 协助处理消息`, while multiple tasks use `<persona name> 协助处理消息1, 2...`. Pool expansion and legacy-title migration rename the same complete Desktop task IDs without creating replacements or changing workspace.
- New Codex Message Agent turns default to `gpt-5.6-luna` with `medium` reasoning through the single Desktop IPC delivery path. Models used by Primary Persona, Secretary, and Plan Agents remain unchanged.
- Connected delayed fragment batching, immediate recording, recoverable queues, duplicate protection, dynamic Codex Message Agent creation, and affinity reuse. Explicit replies prefer the Agent retaining the original source message ID. When a familiar Agent is busy, a new Agent first receives its task ID and current preview before deciding to transfer or process independently. Message Agent turns use `gpt-5.6-luna` / `medium` without changing Primary, Secretary, or Plan Agent models. The four-Agent return contract is injected; live group/DM and complete four-Agent acceptance remain pending.
- Message Agent allocation now uses affinity first, any idle task as the fallback, and creates a task only when every existing worker is unavailable. Allocation, reservation, and creation are serialized, while persisted workers are merged by complete task ID. Concurrent messages can no longer register one task repeatedly or expand past an idle task merely because it has not handled the current group before.
- Message Agent, Plan Secretary, Plan Agent, and Primary Persona handoffs now share one visibility contract: Codex final text in a child task is internal only. Content that a group member, private-chat peer, or responsible person must see has to enter Outbox or the source-verified Manager thread bridge and obtain a receipt. Approval questions, reply drafts, and progress reports may no longer stop in a child task's final output.
- Heartbeat no longer forwards the complete scheduled inspection to the Primary Persona. The independent Message Agent first compares cursor-bounded group messages with plan summaries, issue mappings, business-task bindings, and the last delivery receipt, then sends concrete omissions to the Secretary or original Plan Agent. Only real progress since the previous group report, a concrete decision request, or a cross-plan conflict reaches the Primary Persona as send-ready content. No change stays quiet, and `waitingFor` follow-up runs only when due, when new evidence appears, or after a failed send.
- Codex Agent tasks now carry source identity when they send through Manager: the sender supplies its own complete task ID and responsibility type, Manager resolves the real Desktop task name, and the receiver sees the source Agent, task, session ID, and workspace above the delivered content. Unverifiable, mismatched, or archived sources fail closed. Ordinary external messages, initialization turns, and system notices keep their existing delivery path.
- Agent-to-Agent delivery keeps the existing `POST /api/agent/threads` request and adds no dedicated endpoint or CLI. `send` now returns the Desktop owner's actual `started/steered` acceptance. Missing parameters, source-verification failures, and unavailable targets report the field, reason, and retry guidance in the same response. If the target accepted the message but board tracking failed, the response is explicitly `delivered_tracking_failed`, and callers must not resend the same content.
- Agent-to-Agent sends must now provide `responsePolicy=required|none`; required responses also need `responseInstruction`. After the target owner accepts, Manager persists a `requestId`. A formal response uses the same API with `inReplyToRequestId`, `result`, and `nextAction`, and declares whether the other side must respond again. Ordinary Codex final text is not a return. If a target turn ends without the formal response, Manager reminds that exact task five minutes later and repeats the check after later unanswered turns. WebGUI's Codex Hook panel adds a per-Route **Require the RabiAgent message delivery API** switch, enabled by default and inherited by the Primary Persona, Plan Agents, Plan Secretaries, and Message Agents. When enabled, `PreToolUse` denies persistent Codex task delivery that bypasses Rabi.
- Fixed Agent-to-Agent provenance showing the first initialization prompt as the source task name. Manager still verifies the source against the complete task ID and Desktop state, then overlays the current sidebar name from the session index instead of trusting SQLite's first-message title. Message Agent initialization also resolves the Primary Persona's current name by complete ID rather than retaining a stale Route display name. Existing Primary bindings update only the display name; task ID and workspace remain unchanged.
- Codex task-name reads now converge in `codexDesktopBridge.ts`: complete ID plus workspace is the sole identity, and the Desktop left sidebar is the sole display-name source. The Agent thread bridge, Message Agents, heartbeat, and Agent-to-Agent templates no longer read or override separate task-name copies; SQLite first-message titles and Route-cached names are internal state or no-ID bootstrap hints only.
- Fixed Message Agents forwarding their complete initialized input as “the full message group,” which could make the Primary Persona receive role-overriding text such as “you are not the Primary Persona.” Continuation and Primary handoffs must now be newly composed minimal bodies; Manager rejects Agent handoffs containing role-initialization markers or targeting the source task itself, and the pool refuses to register the Primary Persona task ID as a Message Agent.
- Fixed heartbeat creating one new Message Agent task whenever the previous worker was reported busy. Heartbeat now always reuses the most recent heartbeat worker and steers later ticks into that task even while its prior turn is active; ordinary chat can still expand dynamically for distinct message groups and topics.

### Persona directory and cross-persona messaging

- Manager now exposes `GET /api/personas`, a single-persona query, cross-persona delivery, and delivery receipts. Agents can discover personas reachable through enabled Routes before delivering to one. Each send must carry the capability injected into the current AgentPacket. It is bound to both Route and persona, so changing only `sourceRouteId` cannot impersonate another sender.
- Cross-persona requests require a stable `deliveryId`: the same ID and payload execute once and reuse a durable receipt, changed content conflicts, and uncertain work is not replayed automatically. Both Routes must be enabled, multiple eligible target Routes require an explicit selection, and self-delivery or more than eight hops is rejected.
- The local role panel and cross-persona endpoint now share one delivery service. `sent` is recorded only after handler acceptance; rejection records `failed`, so the legacy endpoint no longer writes a false success first. Persona directory and Route summary now share title parsing and caching instead of scanning and applying separate fallback rules.
- Cross-persona contact is one-way: an ordinary target reply does not return automatically and must explicitly POST back with the same conversation ID, a reply reference, and an incremented hop. User-facing and Agent-facing copy consistently uses “persona,” while `roleId`, `/api/roles/*`, and `data/roles/` remain compatibility internals. Related bilingual product, configuration, architecture, interface, context, user-guide, and persona-skill documentation is synchronized. Automated contracts pass; real two-persona Desktop acceptance remains pending.

### Windows Manager and tray lifecycle pairing

- Full desktop startup now has one lightweight supervisor and an atomic `running / stopped` intent. After consecutive confirmation that either Manager or tray is missing, supervision reuses the existing port-owner, PID, and single-instance gates to restore the pair. A transient Manager outage leaves the tray running and reconnecting instead of making it exit.
- `Exit RabiRoute` persists `stopped` before shutting down Manager and tray, so fail-closed supervision cannot resurrect an intentional exit. Ordinary Manager reloads preserve the desktop-running intent. Source and packaged startup, regression tests, bilingual launch/troubleshooting guidance, and supervisor log contracts are synchronized.
- Fixed an intermittent tray report that Manager was offline after long-running tasks. The previous Codex busy check repeatedly loaded the complete task rollout; once the file grew to hundreds of megabytes, Manager could temporarily consume large amounts of memory and stop responding. The check now reads backward in chunks from the file tail and loads only the latest-turn data it needs.
- Fixed Manager reporting `active=true` for tasks already completed or idle in Codex Desktop. Manager now timestamp-merges connection-scoped IPC activity with the latest rollout lifecycle event: a newer completion, abort, or failure supersedes an old marker, a genuinely newer IPC start remains active past an older terminal, and IPC disconnect clears the connection's temporary markers.

### README first-reading path

- Reordered both README languages around use cases, first delivery, system flow, current capability, boundaries, and deeper guides while preserving the hero, Slogan, and message-gateway / policy-router / action-gate identity.
- Quick start now states a verifiable first-success signal. LAN, speech, and complex runtime details move to focused guides. The compact capability table separates verified and experimental paths and names the approval, preview, and device closures that are not complete.
- This is a public-documentation-only change. It does not alter code, configuration schemas, runtime behavior, or local `data/`, so no runtime migration is required.

### Complete Quick setup localization in WebGUI

- Completed the English mappings for message-input notes, Heartbeat and Remote Agent guidance, Agent-binding fields, dynamic states, and persona review across the three-step Quick setup wizard. A dedicated i18n regression test now guards against untranslated Chinese leaking back into the English interface.

### Persona Sync runtime isolation

- Persona Sync scanning, recursive watching, explicit change notifications, reads, merges, and Coordinator transport now share exclusions for work-cycle history/input/lock directories and temporary files. Even an older peer advertising those paths cannot cause cross-PC transfer or deletion propagation; real persona, plan, and memory content continues to synchronize.
- Windows sometimes reports only that a directory changed, or omits the changed path entirely. The previous handler rescanned one or every persona, so even a heartbeat state write could keep Manager busy for tens of seconds. Known directories now reconcile only their subtree and still detect deletions. An unknown path stops unreliable automatic watching and reports query-time reconciliation instead of repeatedly stalling Manager.

### Pull request submission security gates

- Pull requests targeting `main` now run parallel security gates: Gitleaks checks commit history for suspected secrets, `npm audit --omit=dev --audit-level=high` blocks High or Critical production dependency vulnerabilities, and CodeQL performs lightweight JavaScript / TypeScript static security analysis.
- The workflow uses a least-privilege `GITHUB_TOKEN`, the `pull_request` event instead of `pull_request_target`, non-persistent checkout credentials, and full commit-SHA pins for every external action. The PR security workflow neither installs dependencies nor executes contributor-branch build or install scripts.
- A bilingual maintainer guide now states that real credentials must be rotated, CI never auto-fixes dependencies, false-positive handling must stay narrowly scoped, and all three checks must still be marked required in the GitHub ruleset after the workflow is deployed.
- Pre-submission dependency review pins the development toolchain's `brace-expansion`, `esbuild`, `postcss`, and related `nanoid` packages to fixed releases. Both the production-only and full `npm audit` now report zero vulnerabilities, without running an automatic fix or install scripts.

### Durable Agent-reply idempotency receipts and controlled ordinary inquiries

- `/api/agent/replies` now accepts an optional stable `deliveryId`. Manager persists a reservation before Outbox delivery. Duplicate clicks, concurrent calls, lost responses, and process restarts for the same ID/payload execute once and read back the original result; changed payloads conflict, and uncertain sends are never auto-replayed.
- When `turn/completed` omits items, the Remote Agent bridge recovers the final Agent message from `item/completed` notifications for the same turn. Remote tasks can therefore retain final-reply evidence without relying on an additional callback network path.
- Added `GET /api/agent/replies/receipts/:deliveryId`. After a POST timeout or empty response, callers query the original receipt first. Delivery may be marked only after `status=sent + sentMessageId` and the required NapCat readback verification.
- XinghaiBuilder's private `work-cycle send` gains a mutually exclusive `inquiryNotification:true` contract: it requires the latest completed single-plan cycle, an explicit target group, and a real CQ `@`; it carries no reply anchor and never falls back to the issue/source message. QA, approval, and explicitly referenced ordinary replies retain their existing contracts. Runtime plans, group/account IDs, receipts, and input JSON remain in ignored `data/`; public tests use placeholders only.

### Page-wide WebGUI Speech Service switch

- The top of **Speech Service** now has a RabiSpeech switch. When off, only the page title, state, error feedback, and switch remain; model, audio-stream, ASR, TTS, voiceprint, and playback controls are not rendered without a meaningful runtime. The full page appears only after the local `/health` check really succeeds.
- Manager now exposes lifecycle commands for this workspace's local RabiSpeech runtime. Startup directly launches the formal Windows `runtime/RabiSpeech.exe` and serializes competing transitions. Shutdown first targets a process launched by this Manager; for externally launched runtimes it verifies that the listening port belongs to this workspace's `RabiSpeech.exe/windows_host.py` before stopping. Unknown ownership fails closed, and Manager read-only mode continues to reject lifecycle commands. A brief stale SSE disconnect during transition no longer produces a red error or layout shift, and runtime configuration refresh no longer writes settings back or displays a false save notice.

### Manager-owned plan presentation and paused-resume contract

- Manager now derives the shared Awaiting approval, Awaiting QA acceptance, Executing, external-wait, and Awaiting shared package stages together with ordering and counts. All actionable non-terminal stages use green, while real external waits use red; WebGUI and the Qt tray consume this DTO without reclassifying business state.
- The `implementation/development validation → Awaiting shared package → Awaiting QA acceptance → complete on QA pass; return to implementation on failure` lifecycle is required only for plans that change project content such as code, prefabs, assets, or configuration. Investigation, design review, operations, information gathering, external dependencies, and control-plane maintenance keep their real steps and wait reasons; Agents and batch jobs must not manufacture package or QA steps for them.
- A paused plan must retain exactly one in-progress resume step addressed by `currentStepId`; plan writes, work-cycle finish preflight, and strict audit consistently fail closed on missing, mismatched, or multiple resume points.
- Thread reconciliation reuses Manager presentation and real send receipts to classify idle work as `terminal / blocked / actionable / frozen / waiting_result`, avoiding duplicate inquiries after a verified delivery that is waiting only for a result.
- Runner, MCP, device, listener, and Unity authorization gaps remain internal. Available CLI, fallback validation, retries, sending, or repair show `Executing`; no safe action shows `Paused`.
- A repair branch that applies only after a failed QA verdict is no longer treated as current local work, so a verified receipt that explicitly waits only for QA and forbids resending remains `waiting_result`; an older QA receipt does not cover a later owner review or placement confirmation, which remains `actionable`. `work-cycle begin` now gives idempotent Manager GETs bounded retries with a per-attempt timeout and creates no history snapshot or cycle before recent memory is available; side-effecting POST and PATCH requests are still never replayed automatically.
- Plan presentation no longer treats historical completion text such as “runtime screenshots sent” in `currentStep/detail` as a current send action. A result-only wait with no safe action is `Paused`; a pending CLI, repair, or send instruction is `Executing`.
- Thread reconciliation now exposes `frozen_until_dependencies`: a cross-plan dependency such as a unified package freezes only when structured evidence waits for other original owners and states that no independent CLI, control-plane, or business action remains. Owner coordination, missing contracts, pending replies, retries, and fallback paths remain actionable.

### Manager single-instance protection, failure evidence, and independent endpoint health

- Manager acquires a workspace-level file lock before loading its control plane. Concurrent starts through a mapped drive, UNC path, the tray, or direct Node execution now reject the later instance with an explicit exit code, while stale PID locks remain safely reclaimable.
- NapCat start, restart, and stop operations are serialized by the bound QQ account and recheck the live OneBot login before spawning. Concurrent actions for one account reuse a ready instance instead of creating a second QQNT/NapCat process tree.
- Message-endpoint scans are now read-only, concurrent, and bounded by one shared deadline. A stalled probe returns partial results from the other endpoints without starting a process, changing configuration, or triggering login. QQ availability requires OneBot health, never just a reachable NapCat WebUI; personal Weixin, RabiLink, speech, and other endpoints retain independent states, so one endpoint cannot become a global-offline claim.
- Manager runtime crashes are recorded in daily JSONL evidence. Persona-index persistence and configuration-snapshot probe failures degrade into diagnosable state instead of taking down the control plane. The watchdog adds a mutex, exponential recovery backoff, a recovery ledger, an installer, and a bounded soak-acceptance entry point.
- The watchdog summarizes an isolated message-endpoint error as `degraded`; only system-level Manager, Route, or Agent-delivery failures use `error`.
- RabiLink Relay remote-WebGUI 502/504 failures now return JSON or HTML with a stable error code, retry signal, `Retry-After`, and diagnostic request ID without exposing local exceptions or paths.

### Independent Feishu endpoint and protected personal-Weixin recovery

- Added a Feishu enterprise-app endpoint with raw-body signature and Verification Token checks, Encrypt Key decryption, URL challenge handling, `im.message.receive_v1` text events, durable `event_id` deduplication, `chat_id` context isolation, and source-chat text replies. Ingress and egress fail closed until credentials and event-subscription enablement are explicit.
- Personal-Weixin session material uses current-user DPAPI on Windows and an access-restricted local key with AES-256-GCM elsewhere; legacy plaintext migrates on the next canonical write. QR creation requires an explicit user request. Network timeouts and 5xx responses retain recoverable credentials, while only server `-14` or HTTP 401/403 rejection requires a new scan.

### RabiLink Android slim package and persona presentation

- Added a `mobileSlim` resident-phone build and independent export validation. It keeps only `arm64-v8a`, excludes glass diagnostics, the Rokid SDK, desktop ABIs, and local ASR/TTS models, then verifies the 25 MiB limit, zipalign, v2/v3 signatures, and SHA-256. The phone remains responsible only for capture, reconnect, notifications, and playback; RabiPC continues to own inference.
- Android caches persona avatars by version/ETag, invalidates them through Relay events, and persists Route display names and connection metadata. Persona lists, conversation titles, and notifications retain stable identity while offline. Explicit bridge separation prevents the slim phone build from packaging the glass diagnostic implementation.
- Relay auto-selects a target only when exactly one processing PC is online and fails closed when several are available. Persona avatars and mobile Route lists use constrained proxy reads, while retryable failures preserve stable error codes without exposing local paths.

## 0.1.23 - 2026-07-30

### Speaker-model cold-start resilience

- The isolated speaker-model compatibility probe window is corrected from 30 to 120 seconds, matching real dependency cold starts that can approach one minute on Windows network workspaces.
- The probe still fails closed in a child process, changes no matching thresholds, and does not enable automatic named-speaker assignment before a formal real-person benchmark passes.
- A regression test prevents future timeout reductions from misclassifying an installed ERes2NetV2 model as unavailable.

## 0.1.22 - 2026-07-30

### RabiSpeech logs, source audio, and startup resilience

- The shared audio-stream card now sits above the TTS / ASR tabs and shows PCM, VAD, ASR, Route delivery, and public transcript history per stable device. Events use a durable JSONL ledger with older-page loading.
- Only utterance clips actually sent to ASR are retained in a constrained 24-hour cache and can be replayed by record ID. Public ASR, persona conversations, and diagnostic records remain separate.
- RabiSpeech now applies bounded retries to transient Windows network error 59 on NAS storage. Local ASR model warmup runs in the background so health, ingestion, and log APIs are not blocked by model loading.

### Safe development hot reload

- Added a safe WebGUI hot-reload entry on development port `8793`; RabiSpeech reload is explicit.
- The safe launcher rejects Manager hot reload. Manager owns long-lived Route children such as NapCat, RabiLink, and personal Weixin, so file changes must not repeatedly restart those message endpoints.
- Android is updated to `0.3.1` and includes the remote device model in its display name. Native Android changes still require a rebuilt APK, and formal acceptance still requires a complete build, package, and installed-runtime update.

## 0.1.22 - 2026-07-30

### Speech-device observability and controlled replay

- Android reports its device model when opening an audio stream. Speech Service labels sources with the model plus stable-id suffix and correlates host PCM reception, VAD/ASR/Route events, host-wide transcripts, and per-Route receipts by device. Audio-stream events use monotonic sequences in a durable JSONL ledger with lossless 24-hour-hot/72-hour-trigger archival.
- VAD utterances that actually enter ASR are retained in a private host cache for 24 hours and can be replayed only through a bounded record-id endpoint; continuous all-day PCM and arbitrary paths are not accepted. A shared TTS-store registry cleans caches at their real deadlines and stops its background cleanup with the service lifecycle.
- The isolated speaker-model compatibility probe now has a bounded 120-second startup window, covering private dependency loads from Windows network workspaces that can approach one minute. Failures still fail closed without loading an incompatible model inside the service process.
- Android chat bubbles persist queued, playing, played, and failed Agent-TTS states and allow replay from the controlled cache. Playback is serialized, while expired, out-of-root, oversized, or unsupported files fail closed.

### Mobile persona list and identity labels

- The mobile Route endpoint can explicitly include installed persona profiles that do not yet have a RabiLink binding. Android shows every persona: configured profiles remain chat-capable, while unconfigured profiles stay visible with the existing setup guidance.
- Conversation rows and titles prefer persona identity over historical gateway labels, with a stable Chinese label for YeYu. The Android app version is now `0.3.1`.

### Personal-Weixin image and file boundaries

- The personal-Weixin adapter can decrypt inbound images into private runtime storage and forward them; media that cannot be read safely remains record-only. Besides text, Outbox may send a local image or file back to a source session that supplied a context token, after adapter-policy and `allowedFileRoots` real-path checks.
- Outbound media is encrypted under the iLink protocol, uploaded to the Weixin CDN, and delivered as a native image or file item. Arbitrary proactive contacts, out-of-root paths, and unsupported media remain denied.

### Safe development hot reload

- Added `dev:hot`, `dev:hot:speech`, `speech:dev`, and the isolated-only `manager:dev:isolated`. The safe default starts only WebGUI Vite HMR; RabiSpeech Uvicorn reload is opt-in, and startup rejects occupied service ports.
- Manager stays outside the safe reload loop so its owned NapCat, RabiLink, personal-Weixin, and persona sessions are not bounced. RabiSpeech uses bounded retries for transient Windows network-filesystem error 59. Development feedback still does not replace a complete build, package, and installed-runtime acceptance pass.

## 0.1.21 - 2026-07-30

### Read-only Bilibili history bridge

- Added a one-time-installed Chrome Manifest V3 extension and local Manager job API. The extension uses the browser's existing Bilibili session only for paginated history reads; it does not use the Cookie API, Local Storage, passwords, or browser-profile access. Login expiry and risk-control responses pause the job instead of triggering tight retries.
- The Manager keeps only the pairing token, cursor checkpoint, status, and aggregate counts in private runtime data; it does not persist per-item titles, BVIDs, URLs, or cookies. Jobs checkpoint each page, deduplicate by cursor, resume after Manager restarts, and can be created or awaited with `scripts/request-bilibili-history.mjs`.

### Multi-phone speech and playback reliability

- Each RabiLink Android installation now creates a stable `rabi-phone-*` device id and reuses a stable audio-stream identity across reconnects. RabiSpeech can register several phones without letting a later connection steal the selected input; only the chosen stream enters VAD/ASR, and the selection survives a temporary disconnect.
- RabiSpeech audio-stream status now reports bytes actually accepted by the host. Android soak diagnostics use PC-received network PCM as the source of truth, while ADB is optional evidence for the foreground service, wake lock, and phone-side counters rather than a production dependency.
- Fixed initial writes and playback-marker bounds for Android static `AudioTrack`, preventing valid PCM from being rejected or a marker from landing past the buffer. Added Android unit coverage and an optional emulator disconnect/recovery probe.
- Unknown voiceprint clusters now use conservative complete-link admission, with bounded confirmed and unconfirmed samples plus cross-turn tests, so a mixed sample between two speakers cannot bridge them into one cluster.

### NapCat login ownership and recovery

- NapCat readiness now checks whether the target QQ is already online in another instance. When an owner exists, RabiRoute preserves that session and returns adoptable instance details instead of launching a duplicate that competes for the account.
- RibiWebGUI distinguishes account-owned-elsewhere, expired quick login, QR required, login conflict, and account mismatch states, and can adopt an online instance. Quick login runs only when the saved identity matches the requested QQ; failures provide an explicit QR recovery path.

### Dynamic record lifecycle and speech export

- Added bilingual dynamic-record lifecycle guidance that distinguishes archival, memory consolidation, physical sharding, expiration, and rebuildable views, with shared 24-hour hot and 72-hour trigger windows plus atomicity, indexing, idempotency, and recovery acceptance criteria.
- Added `npm run export:speech-transcript` to generate a Markdown conversation transcript for a time range from host speech messages. The export is rebuildable, never mutates the date-sharded JSONL source of truth, and preserves stable ordering, speaker labels, and source record ids.

### Configuration and Windows launcher details

- The shared configuration model now backfills uncovered default whiteboard Route rules for every enabled message adapter while preserving explicit disabled rules. WebGUI adapter grouping now covers speech, RabiLink, the legacy FenneNote entry, and personal Weixin.
- The packaged Windows tray now prefers the project-bundled portable Node runtime before environment or PATH fallbacks, preventing an older machine-wide Node installation from taking ownership.

### Faster one-click NapCat startup and fresh WebUI authentication

- Route startup no longer places a full Windows process enumeration on the synchronous readiness path. An already healthy OneBot returns immediately, and a reachable WebUI no longer triggers another full QQ/OneBot timeout before it can open. In the Manager regression tests, the ready path dropped from about 4.9 seconds to 0.13 seconds, while quick login through OneBot readiness dropped from about 9.4 seconds to 1.0 second.
- Token-bearing NapCat links now go directly to `/web_login`, forcing a fresh WebUI session with the current instance token. This avoids repeated `Unauthorized` errors from stale credentials left in a tab after NapCat restarts. Explicit health checks can still enumerate Windows processes; only fast open and background readiness checks skip that expensive diagnostic.
- The safe Windows launcher now recognizes both absolute Manager paths and the relative `dist/manager.js` form used by packaged and older launchers. A healthy Manager that predates the current build can therefore reload gracefully instead of continuing to run stale code; the Node-process, port-8790 owner, and stable `/meta` gates remain required.

### Running plans accept whole-plan guidance

- RibiWebGUI now exposes **Plan guidance** for running plans outside approval. Guidance is associated only with `planId`, never a `stepId`, and is not treated as approval. It reuses the existing plan-feedback and exact `taskBinding` delivery path. The Agent rereads the whole plan, updates its description, scope, priority, or execution path, adjusts affected not-started steps, and writes a step-less `guidance_response`. Plans in approval continue to show only the approval entry inside the owning step.

### Plan approvals now reach the bound business task directly

- When a plan has a complete `taskBinding.sessionId + workspace`, approval feedback now stays exclusively on the Codex Desktop IPC path to the original business task instead of waiting for the persona Agent to forward it. An unloaded owner keeps the record `pending`; bounded retries periodically wake the same task, and only an owner-accepted `start/steer` becomes `delivered`. The persona receives waiting, success, or terminal-failure control-plane notices, all explicitly forbidding relay and duplicate processing. The full approval goes to the persona only when no complete task binding exists. A missing task, workspace mismatch, or exhausted retry budget records `failed` without falling back in full, starting a backup Runtime, creating a replacement task, or changing session identity. A deeplink open, IPC attempt, or HTTP `202` is not delivery. Approval audit, explicit plan PATCH, and `approval_response` write-back contracts remain unchanged.

### Progressive Plans & Memory loading

- Plans & Memory no longer waits for every plan, approval summary, and memory item to return and render as one payload. Manager adds a backward-compatible lightweight-summary cursor page; WebGUI immediately shows title, type, status, and ordering data for the first 8 plans. Even without scrolling, it continuously consumes later summaries. Body text, steps, approvals, and attachment metadata hydrate only for cards genuinely near the viewport; each observer turn promotes the nearest two cards with at most two concurrent requests, while full-content search requests all remaining details only when needed. Plans and memory display independently, while memory cards enter the DOM in bounded batches.
- Detail hydration no longer instantiates a large Vuetify skeleton for every plan. Only cards with a real request in flight animate; cards that have not approached the viewport keep a compact pending hint, and off-screen cards use `content-visibility` to skip layout and paint. Near-viewport detail requests move to the front of the queue, while continuous summary paging yields short rendering turns so dozens of plan cards cannot lock the browser main thread.
- The left directory still shows every returned title, while the right content area mounts eight cards first and adds bounded batches while scrolling. Jumping to a distant directory item mounts only that target card instead of creating dozens of preceding body cards.
- Cursor pages reuse a two-level incremental Manager cache. Directory watchers coalesce short bursts of writes, and per-file size/mtime entries asynchronously reread only the plan JSON files that changed. Summary requests keep serving the previous complete snapshot while disk I/O is in flight; canonical create/update APIs write through the exact cache entries and remain immediately visible. A short-TTL validation fallback remains when watchers are unavailable. Concurrent Agent writes therefore no longer reparse or rescan the entire plan set, nor do their file reads block concurrent summary requests. The larger memory request starts only after the first plan summary returns, reducing synchronous disk-I/O contention for the first screen.
- When a plan directory is deleted or moved, its Windows watcher now closes immediately and releases the cache instead of leaving a test or runtime process in a busy loop. Plan attachment downloads read the current plan file directly by `planId` rather than reusing the intentionally short-lived summary cache, so an external attachment-metadata rewrite cannot briefly expose the previous path.
- Image and video attachments now show a light loading skeleton until real media arrives, fade in on success, and show an explicit failure placeholder. Low-priority lazy thumbnails prevent black empty blocks and keep off-screen media from competing with the first screen.

### Persona-first labels in WebGUI selectors

- The sidebar Current Route selector, Quick setup persona selector, Persona configuration selector, and Speech persona selector now prefer the top-level title from `persona.md`. Route configuration names, persona IDs, disabled state, adapters, and voice readiness remain secondary details; missing persona titles fall back to the Route display name, persona ID, and configuration name.

### Full-content Plans & Memory search

- RibiWebGUI's Plans & Memory search is no longer limited to title, focus, and keywords. It now matches any content in the current category, including plan steps, current actions, waiting/blocking notes, approval contracts, attachment metadata, memory bodies, and source summaries.
- Clearing the search field now normalizes the control's empty value back to an empty query. Refresh then restores the full list for the current category instead of failing by calling `trim()` on `null`.

### Persistent plan-assistant tasks

- A Route can create and bind 1–8 persistent Codex Desktop plan-assistant tasks by exact ID plus workspace. One slot uses `<main task name> 协助处理计划`; multiple slots use numbered suffixes. Expanding from one slot renames the original task, while shrinking only detaches extra bindings and never deletes Desktop tasks.
- `协助处理计划` tasks are now explicitly plan-management secretaries. They maintain plans and memory, deduplicate and bind business tasks, inspect status, consume results, and continue the bound task. They and their temporary control-plane child agents do not investigate, modify code/Prefabs/configuration, run Unity/SVN/build/release work, or operate external systems.
- Each plan's `taskBinding` always identifies an independent business task and never a secretary task. After a business result returns, the main persona assigns a secretary to update control state and continue the original business task in the same turn. Plan pause or secretary rotation does not clear the binding. Parallel secretaries manage separate plan shards, ending with no unmanaged actionable plan and no idle actionable business task.
- Plan-management work cycles now run concurrently by `planId`: a keyed lease provides one writer for the same plan while different plans proceed in parallel. Shared ledgers, issue mappings, and receipts use cross-process locks, latest-value merge, and atomic replacement to prevent stale whole-file overwrite. Complete lock metadata is atomically published through a same-volume hard link; stale, dead-owner, or corrupt locks are no longer deleted by contenders, but fail closed and require an explicitly quiescent repair with writers paused. Claim and clarification delivery now use a same-key lease plus `reserved/sending/sent/sent_unverified/failed/uncertain` receipts, never auto-resending an ambiguous result; claim retraction acquires the same keys in sorted order. Global strict audit compares before/after ledger snapshots and marks only stable-cycle validation failures invalid, while cycles that appear, disappear, or change during validation remain incomplete observations. Plan-scoped strict audit still fails closed, explicit `--require-quiescent` is reserved for maintenance drain, and thread reconciliation skips only active plans.

### Active inquiry for waiting plans and explicit blocked state

- The current step's `approvalRequest` is now the single blocked-state source of truth. Only a complete actionable contract with `responseStatus=pending` simultaneously derives `Blocked` and `approval.ready/enabled=true`, so every blocked plan is approvable. `isBlocked` is a compatibility projection and `blockedBy` is explanatory text only; legacy non-approval blockers are downgraded to running at read time and cleaned on the next canonical write.
- Incomplete approval contracts remain approval-disabled but keep the plan running while the Agent investigates, gathers evidence, and repairs the contract. QA waits, missing inputs, execution failures, tool timeouts, external artifacts, and ordinary owner waits must continue through inquiry, retry, rerouting, decomposition, escalation, or alternatives. A real human decision to pause, cancel, narrow scope, or accept risk becomes a concrete approval contract instead of an unapprovable blocker.
- Manager now derives `waiting_package / Awaiting package` without adding a top-level plan state. A green badge appears only for a structured current package/build step after prior work is complete and the plan explicitly waits for bundling, building, package inclusion, target identity, or the user starting a build. QA, approval, material waits, and unfinished implementation are excluded. `sortBucket` places these plans below ordinary running work.
- Explicit QA failure or reproduction reopens investigation on the same plan and `taskBinding`, asks only for the minimum evidence required by the issue type, and completes acceptance only after an explicit QA pass.
- RibiWebGUI and the Qt tray continue to consume only Manager's shared `presentation`. The public Rabi plan-tracking Skill and AgentPacket now forbid hand-written `isBlocked`; each inspection must choose a verifiable next action for non-approval obstacles, and contract-external implementation stops only after the approval contract becomes complete and pending.

### Plan-step start and completion times

- Manager now writes `startedAt` when a plan step first becomes `进行中`, then writes `completedAt` while preserving the start time when it becomes `已完成`. Reopening clears the stale completion time, and resetting to `未开始` clears both. Legacy steps missing timestamps are backfilled on the next plan write without pretending to reconstruct older history.
- After a plan is expanded, RibiWebGUI shows only the start time for in-progress steps, only the completion time for completed steps, and no time for not-started steps. Manager-owned plan JSON remains the single source of truth; the browser does not infer lifecycle times.

### Experimental personal-Weixin OpenClaw/iLink prototype

- Added a dedicated `weixin` message adapter, `weixin_message` route kind, and `weixin_chat` pipeline. A Route can request an OpenClaw/iLink QR code, persist private login/sync state, long-poll personal-Weixin messages, forward text, and record media without waking the Agent.
- Outbox can send text only back to a source session that already supplied a context token. Arbitrary proactive contacts and media sends are not supported. Manager scan reports QR/login and recent-message readiness.
- WebGUI displays the QR code, scan/login status, and recent-message state, but full account lifecycle controls such as logout/switching remain unimplemented. Real-account longevity, account risk, and stability are also unverified. Tokens, sync cursors, and session context tokens must remain in private runtime `data/`.

### Secure LAN WebGUI access

- Rabi PC Manager now has an opt-in LAN WebGUI mode that is off by default. The local Console can generate or rotate a dedicated access key. After Manager restarts, listening changes from `127.0.0.1` to the LAN and the page provides `http://<Rabi-PC-IP>:8790/#/overview?webgui_token=<key>` links.
- Non-local Manager APIs, SSE, and private resources such as persona avatars pass through one backend token gate. The static WebGUI shell may load, but no state or action is available without the key. The switch and key can be managed only from the Manager PC itself through loopback or one of its own LAN addresses; other devices remain denied, and rotation immediately invalidates old links.
- WebGUI captures `webgui_token` from either the hash route or top-level query, keeps it only in the current browser session, applies it to fetch, event streams, and private resources, and removes it from the address bar. Default local behavior, RabiLink remote WebGUI, and the separate Persona Sync LAN data plane keep their existing boundaries.
- Route-scoped URLs now cover every related sidebar page: `#/routes/<Route-config-name>/overview|adapters|persona|knowledge|speech|runtime`. Menu navigation, Current Route changes, Console-to-adapter jumps, and Runtime Diagnostics links preserve the page type while updating the URL. Legacy `/routes/<Route>`, `/persona/<Route>`, `/speech`, and `/runtime` entries remain compatible and are normalized automatically. The Console can still copy a complete LAN link, while the address bar removes the key under the existing safety rule.
- Once Manager is actually listening on the LAN, a WebGUI opened locally through `localhost/127.0.0.1` uses `location.replace` to redirect to the preferred LAN IP while preserving the current Route, page, and one-time authentication parameter. It does not redirect early while a newly enabled configuration still requires restart.
- WebGUI copy actions for links, access keys, configuration addresses, and voice-client keys no longer assume that `navigator.clipboard` exists. HTTP LAN pages and embedded browsers automatically use an in-page fallback when secure clipboard permission is unavailable, avoiding `Cannot read properties of undefined (reading 'writeText')`.

### Complete RabiLink remote-WebGUI proxy

- `/manage/<account>/<RabiGUID>/` now covers ordinary Manager APIs, images, plan attachments, audio, downloads, and media preview. Video requests pass `Range` / `If-Range` to the selected PC and preserve `206`, `Content-Range`, and `Accept-Ranges`.
- Remote `/api/events` now uses a dedicated SSE channel instead of timing out as a never-ending one-shot WebGUI request. The PC worker continuously reads local Manager events, publishes them event by event to Relay, and Relay targets only the authenticated page for that account and PC without adding business polling.
- Remote `/api/speech/events` now uses its own dedicated SSE channel as well. Streams are isolated by path, each keeps only one bounded and cancellable PC upstream, and remote pages can connect or reconnect later without cross-stream delivery or a Manager restart.
- Ordinary WebGUI traffic remains on the finite-response proxy. If an old Relay mistakenly queues SSE as an ordinary request, Manager rejects it immediately, and the finite proxy cancels unexpected `text/event-stream` responses so local self-connections cannot accumulate indefinitely.
- WebGUI worker responses now have a Base64-expansion-aware size gate. The default remote WebGUI request/decoded-response limit increases to 40 MiB, while event JSON has an independent 1 MiB limit. The Relay management cookie, PC application token, and LAN `webgui_token` remain three separate authentication boundaries; none is forwarded to local Manager.
- Relay management now shows only real processing PC workers in **Connected PC Rabi**, the PC count, and application target selectors. Phones, glasses, watches, and earbuds no longer receive an incorrect **Open PC WebGUI** action and cannot be selected as processing targets through the management API. Legacy PC records with a stable RabiGUID remain visible for compatibility.
- The Windows Relay deployer now cleans up legacy supervisor processes together with their Node children and confirms that the same process remains alive after health succeeds. A stale listener on port 8788 can no longer make a restart-looping scheduled task look successfully deployed.
- The Windows local launcher now uses stable health checks and safely takes over a stale same-project Manager: it requests graceful shutdown first and terminates a process tree only after timeout and an exact command-line match to this project's `dist/manager.js`. Unknown port-8790 owners remain untouched, and a running instance older than the current build is reloaded. Local/LAN Manager startup no longer depends on Relay availability; Relay can hot-connect later.

### Plan directory, plan descriptions, and step-local approvals

- RibiWebGUI's Plans & Memory page now shows a non-duplicate `focus` description below each plan title; legacy plans whose `focus` merely falls back to the title do not repeat the same text.
- A sticky floating plan directory now sits outside the plan panel and lists plans visible under the current tab and search query. Each entry places the Manager-owned status label first, followed by a compact title with consecutive leading `[...]` category prefixes removed; per-item sequence numbers remain hidden and plan cards retain their full titles. The directory scrolls within the viewport while plan cards stay in normal page flow; selecting a title jumps to and focuses the matching card. Narrow layouts move the directory above the panel without consuming space inside an individual card.
- On desktop widths, the plan-view tabs, search field, and refresh action now stick immediately below the fixed app bar. Directory jumps reserve the sticky toolbar height so plan headings remain visible; narrow layouts return the toolbar to normal page flow.
- Approval contracts, missing-field guidance, feedback history, and the feedback input now render directly inside the Manager-selected step card instead of appearing below the whole step list. User feedback, Agent replies, and system records stack from oldest to newest; new replies no longer replace earlier opinions, and the input always remains below the record list. Audit persistence, background Agent notification, and plan-advancement boundaries are unchanged.
- An incomplete approval contract remains labeled approval-disabled, but it no longer locks the user out of remediation feedback. The input, attachments, and submission switch to `Add details / request changes`, allowing the user to ask the Agent to complete provenance, scope, or execution-contract fields. This feedback is not approval; formal approval returns only when the contract is complete.
- Background Agent notification no longer locks the next feedback draft. Text, pasted images, and new attachments remain editable while only another submission is delayed. A compact status row now explains whether the previous feedback is being delivered, no Route is available, the current feedback is being saved, or the step has no approval entry, including how the control will recover instead of showing unexplained disabled fields.
- Approval feedback now accepts file-picker attachments and clipboard images pasted with `Ctrl+V` inside the input. The page shows thumbnails/file cards with pre-submit removal. Manager revalidates the 8-file, 10 MiB-per-file, and 25 MiB-total limits, stores files in the persona-private runtime directory, and keeps only safe metadata plus local paths in the audit record.
- The approval field now supports `@` selection for current-plan attachments. Users can filter by filename; image candidates show fixed-size lazy-loaded thumbnails while videos and ordinary files keep type placeholders, and arrow keys plus Enter select an item. Duplicate names receive visible disambiguating numbers. WebGUI submits only attachment IDs, while Manager verifies plan ownership, snapshots the references, and delivers them with `plan_feedback`; the audit record and failed-delivery retry preserve the same references.
- Attachments travel with the feedback through the independent `plan_feedback` event. A failed background notification restores both text and attachments, while same-`feedbackId` retries must keep attachment content unchanged so audit evidence cannot be silently replaced.
- Fixed a torn build from the concurrent attachment integration that omitted the `resetApprovalAttachmentState` definition and crashed Plans & Memory during initialization; a source-level regression check now guards the lifecycle cleanup helper.

### Plan-level attachments and media preview

- Plan POST/PATCH now accepts optional `attachments`. An Agent may submit a Manager-readable local path or Base64 content. Manager revalidates the 8-file, 10 MiB-per-file, and 25 MiB-total limits, copies content into persona-private `plans/attachments/<planId>/`, and never stores Base64 in plan JSON.
- PATCH preserves attachments when the field is omitted and clears the recorded list when given an empty array. Public plan DTOs hide local paths. A constrained read endpoint returns files only by persona, plan, and attachment ID and applies both normalized-path and realpath containment checks against traversal and symlink escape.
- RibiWebGUI shows attachments below the plan description. PNG, JPEG, WebP, and GIF images plus MP4/M4V, WebM, Ogg Video, and MOV/QuickTime videos use compact, fixed-width 16:9 thumbnails that shrink only in narrower containers. Video thumbnails keep a play icon visible at rest and show their lower-right duration after the browser reads metadata, so media identity no longer depends on hover. Images open in a large-image preview; videos open in an in-page player with controls and byte-range delivery. Actual video codecs still depend on the browser. Ordinary files show name, type, and size and open or download through Manager. Thumbnails, media previews, and ordinary file links now share the authenticated resource-URL adapter, fixing LAN WebGUI attachment requests that were rejected because they lacked the token. Plan content remains Agent-maintained, with no new plan editor or arbitrary local-path access in the page.
- Plans saved before video preview remain compatible: when an old record still says `kind=file` but its managed metadata has a supported image or video MIME type, Manager restores the media kind on read. Existing MP4 files therefore gain first-frame thumbnails and preview without requiring another upload.
- The default focused AgentPacket and public plan-tracking Skill now tell Agents to place real effect previews, demo videos, design drafts, reports, or patches in top-level plan `attachments` when a plan awaits approval, instead of leaving only a non-previewable path inside the approval description.
- `.md`, `.markdown`, and related plan attachments now open an in-page document preview and use the same fixed-width 16:9 short-preview card as images and videos. The card streams only the beginning of the source and converts it to clamped plain text without executing HTML, links, or images. Clicking it renders GFM headings, lists, tables, blockquotes, and code while retaining a source-download action. The complete preview is capped at 2 MiB; raw HTML is escaped, dangerous or relative links are disabled, and remote images become text placeholders so attachment content cannot execute scripts or silently load third-party resources. The plan-tracking Skill now tells Agents to attach the real `.md` file instead of duplicating its full body in the plan description.

### Echo-protected natural barge-in, stage one (experimental)

- The resident RabiSpeech microphone adds `barge_in_mode`, defaulting to `off`. `echo_protected` may be selected only after the operator has validated upstream AEC or reliable physical input/output isolation on real hardware. During playback, input must remain above the VAD threshold for `barge_in_confirm_ms` (default `200 ms`) before the host immediately stops current playback and clears the stale FIFO queue.
- Confirmation counts only consecutive voice observed while host playback is active; audio spoken before playback begins cannot satisfy the interruption window. The triggering utterance still completes normal silence segmentation, ASR, voiceprint analysis, host persistence, and same-source Route delivery. A playback-stop failure emits `barge_in_failed`, discards the untrusted candidate, and restores feedback suppression.
- RibiWebGUI requires explicit risk confirmation before enabling `echo_protected` and keeps the active protection state visible. Neither RabiSpeech nor the Windows remote voice client currently provides verifiable AEC, and that client still pauses microphone upload during playback. Real natural interruption still requires continuous capture, an AEC capability declaration, false-interruption acceptance, conversation-epoch cancellation propagation, and streaming TTS.

### Focused context injection by default

- AgentPacket and Codex Hook now default to the current conversation window, up to three highly relevant plan/memory/skill summaries, and a compact persona workset. Full active indexes, long history, and complete bodies are fetched on demand; Action Gate, reply delivery, and required-read checks remain intact.
- Unconfigured endpoint conversation budgets change from 100 to 12 bidirectional messages. Explicit legacy `recentMessageLimit` and `recentMessageLimits` values still apply, and the current event is no longer duplicated between `[Message]` and `[Recent messages]`.
- Personas may opt into `contextInjection`; `focused` is the safe default and `legacy` restores the previous injection shape. The public example uses `relevantKnowledgeLimit=3` and `personaMaxChars=1600`. Existing private persona and secret configuration requires no rewrite.

## 0.1.20 - 2026-07-21

### Plan-task completion Hook (experimental)

- Codex handler configuration now includes **Hook management** for task-entry context, reasoning-time refresh, and plan-task completion notifications. The UI states the trigger timing for `SessionStart` / `UserPromptSubmit`, `PreToolUse` / `PostToolUse`, and `Stop`. All three default to on, and switches affect Manager response only, not plugin registration.
- Plans now accept an optional `taskBinding` that binds an execution task by complete Codex `sessionId + workspace`; `completionHook.gatewayId` may select the reminder Route for the same persona.
- When a plan has `taskBinding` but omits `completionHook`, completion notification defaults to enabled. `completionHook.enabled=false` disables one plan, while `codexHooks.planTaskCompletionEnabled=false` lets the target Route reject notifications.
- Rabi Codex Context is now version 0.4 with official `Stop` forwarding. Manager consumes `turn_id` and `last_assistant_message`, persists `sessionId + turnId` deduplication, and delivers through the existing role-panel, Forwarding, AgentPacket, and Agent-adapter path. Success emits no Hook output; failure returns only a non-blocking system warning.
- The Hook never inspects transcripts, advances plans, changes steps, or writes memory automatically. Workspace, persona, gateway, multiple-plan binding, and source-equals-target session conflicts fail closed.
- AIUI advanced Gateway configuration now covers all three `codexHooks` switches, but it does not proxy plan approval feedback. Because approval writes an audit record and notifies a real Agent, users must review the complete plan in RibiWebGUI or the tray and submit explicitly there.
- Tests cover the plan schema, Manager HTTP, Stop deduplication/failure state, plugin stdout/warnings, and the RolePanel timeline/trigger handoff. Visibility between two real Codex Desktop tasks is still unverified, so maturity remains experimental; plugin updates must be reviewed and trusted again through `/hooks`.

### Plan approval feedback and consistent dual-client UI

- Plan approval feedback now enters AgentPacket as an independent `plan_feedback` route event instead of masquerading as `role_panel_message`. It is not written to the role-panel timeline or unified conversation ledger, and its recent-message budget is fixed at `0`; plan/memory indexes and the dedicated reply context remain available. After explicitly updating the affected plan or step, the Agent uses the normal reply API to save the response body as an `approval_response` under the same `planId / stepId` and refresh the affected card. The Codex task keeps only a short processing status. Plan guidance now requires real files, complete commands, change impact, validation, rollback, and exclusions.
- Approval submission no longer waits synchronously for the Agent delivery child process. Manager returns `pending` immediately after persistence, deduplicates background delivery by `feedbackId`, applies a 45-second terminal deadline, and emits the final state as `plan_feedback_changed`. WebGUI updates only the affected card instead of reloading all plans and memory; the tray approval request boundary is reduced to five seconds.
- Plans & Memory defers offscreen card rendering, removes detail height transitions and textarea auto-growth, and updates card-level pending/notice state granularly, reducing layout and repaint work during scrolling, expansion, typing, and submission.
- `/gateways?summary=1` no longer reads or returns every complete persona Markdown body. It keeps only persona identity, path, avatar, and a title from the file prefix, avoiding repeated large persona transfers during periodic refresh while preserving persona display names.
- The current plan step can store a structured `approvalRequest`: requested decision, reason, exact file changes, complete commands, configuration/data/external targets, validation, rollback, and exclusions. Manager applies a lightweight completeness check. Missing details reject neither the plan write nor user feedback; both clients list what the Agent should add instead of turning an Agent-quality issue into a user restriction.
- `presentation.approval` now centrally returns `none / incomplete / ready`, `missing[]`, and normalized details. WebGUI and tray render the same content, and both `incomplete` and `ready` accept feedback. The tracking Skill and shared AgentPacket hints tell Agents to use user feedback to add real paths and commands and refresh the description when scope changes.
- Rabi Manager now centrally derives plan view membership, display status, approval capability, and approval-first/status/update-time ordering. RibiWebGUI and the Qt tray use the same `Current / Plans / Recent Memory / Archived` categories plus the same title/status, current-step, keyword, complete-step, and progress hierarchy.
- The plan `presentation` DTO now includes one shared status palette. RibiWebGUI and the Qt tray use the same plan-card accent and status-badge foreground/background colors instead of maintaining separate category, sorting, or status-color maps.
- Plans now support a top-level `暂停` state. It preserves the single in-progress step and `currentStepId`, uses the shared red palette, and always sorts last. Resuming changes only the top-level state back to `进行中`.
- Added `GET/POST /api/roles/:roleId/plans/:planId/feedback`. WebGUI and tray approval cards can submit guidance; Manager writes a separate `planId/stepId`-associated JSONL audit record and notifies the Agent through the `plan_feedback` system event. A recorded-but-undelivered result keeps the draft and retries with the same `feedbackId`.
- After receiving approval through QQ or another channel, an Agent can call the same endpoint with `record_only` to record the user's guidance or its handling result. Feedback never advances a plan, approves an external action, or changes status directly; only a later explicit plan PATCH does so.

### Active-intelligence user-state and scenario-recognition design

- Active intelligence now defines a versioned `CurrentUserState` with separate time, environment, activity, emotion, physical, attention, social, task, interaction, device, and safety dimensions.
- Inferred values carry confidence, evidence, observation time, expiry, and user confirmation. Deterministic facts receive no fake score, and emotion uses valence, arousal, stress, and related axes.
- Scenario recognition is now a formal layer between device events and intent, separating observations, the individual user model, current state, scenarios, and intent.
- Scenarios support macro/activity/micro levels, one primary plus concurrent secondary scenarios, alternatives, lifecycle, evidence conflicts, and user corrections.
- Intervention no longer hard-codes “low interruption first” or “always highly proactive.” State, scenarios, Agent persona, user model, value, timeliness, confidence, and risk all participate.
- Results include no interruption, background preparation, subtle prompting, proactive recommendation, confirmation, direct action, or emergency intervention.
- The RabiLink requirements now make devices observation producers, the PC context layer the rebuildable snapshot owner, RabiRoute the safe recorder/router, and the Agent persona the final decider.
- The unified state service, scenario engine, user-model storage, control surface, and physical-scenario acceptance remain target contracts rather than complete features.
- Active intelligence now defines four user-model layers: stable trait hypotheses, context-scoped learned preferences, current psychological state, and psychological situation characteristics.
- Five-Factor traits remain low-weight continuous dimensions. Explicit instruction and correction outrank inference, and Agent persona stays separate from user personality.
- The design incorporates affect dimensions, Self-Determination Theory, task load, and DIAMONDS-inspired situation characteristics while forbidding diagnosis, manipulation, and one-event labeling.
- The user model must be inspectable, correctable, deletable, pausable, and exportable.

### Resident-ASR raw messages and complete voiceprint context

- Host raw messages now include whole-utterance RMS alongside peak, capture timing, source, audio format, and ASR/voiceprint turns; the fields continue into persona voice history and conversation context as audio facts only, never host identity judgments.
- Fixed the VAD-triggering first voiced PCM block being omitted when `pre_roll_ms=0`, preventing lost utterance onsets and a false zero whole-utterance RMS when only trailing silence remained.
- `scripts/test_multivoice_voiceprint.py` can now generate multiple anonymous TTS sources itself through the loopback RabiSpeech API and optionally send the composite WAV through a real meeting-ASR model. Testing found that `paraformer-v2` assigned only two speaker labels across three intact time turns. The voiceprint layer now preserves raw `speaker`, creates independent per-turn `speakerLabel` values and embeddings for repeated disjoint labels, and lets clusters decide whether turns share a voice. The same composite therefore still reports Provider speakers `2/3`, but local voiceprints now recover `3/3` with `providerMergeCorrectedByVoiceprint=true`. Evidence omits text, voice names, and raw voiceprint IDs and remains ineligible for formal real-person calibration.
- Multi-voice preflight no longer treats a command-line model name as a valid protocol value without discovery. It reads `/v1/models` first, accepts either a full ID or one unique short name, and fails explicitly for cross-Provider ambiguity or unavailable models. The latest real three-voice loop again produced Provider speakers `2/3`, local voiceprints `3/3`, and `100%` coverage over 19 seconds while remaining `formalValidationEligible=false`.
- Android PCM outage recovery is now event-first. The default-network `onAvailable` callback and an existing RabiLink SSE reconnection immediately wake pending audio; only temporary service failures use one-shot 1–30 second backoff. Every acknowledgement-sensitive chunk has a stable `chunkId`. For each stable source device, RabiSpeech retains only the ID and PCM SHA-256 of the last accepted chunk, so a lost ACK followed by a long outage and a new transient `sourceStreamId` does not feed the same PCM into VAD/ASR again. Android retains one pending chunk plus bounded newest PCM; long outages discard obsolete sound and catch up to the live stream without unbounded memory or hidden raw-audio persistence. Unacknowledged PCM is explicitly lost on process death. Text, control, and media keep their disk-backed durable queues.
- Android event-first recovery is now stricter through a testable network-event gate. When the system knows there is no network, the SSE connection and reliable sender sleep until a Connectivity callback instead of waking every 2.5 seconds; 1–30 second backoff is reserved for an available network whose Relay/service is failing. Glasses playback waits after `PLAYBACK_BEGIN` until the main thread confirms recording is paused before the playback worker accepts PCM. An invalid new BEGIN can no longer attach failure to the previous terminal message, and Activity destruction emits `playback_failed` for unfinished playback.
- To prevent a rare Android vendor from leaving the service permanently blocked after missing an already registered default-network callback, the foreground service now runs a five-minute safety check only while the system is known offline. It reads only current OS connectivity, stops immediately after recovery, and wakes the existing SSE/reliable queues; SSE `ready` still owns the single persisted-cursor delta catch-up. The fallback never accesses Relay, scans messages, or advances the cursor, so events remain the primary path.
- Android downlink SSE now has a 45-second transport-stall deadline for the case where the OS still reports connectivity but the TCP socket is silently half-open and no keepalive arrives. Relay normally emits a keepalive every 15 seconds; expiry rebuilds only the connection and lets `ready` perform one cursor catch-up, without adding business polling. Message-transport restore intent is also persisted independently from continuous listening, so started text/media/downlink transport restores durable queues after process or device restart, while explicit Stop disables automatic restore.
- Added `npm run check:active-intelligence:physical` as the unified physical-environment acceptance status. It reads real-person voiceprint, two-PC, Android soak, Rokid real-device, and operator-observation evidence once, starts no test, and polls no device. Each of four domains reports `missing/partial/passed/stale/invalid`, and any incomplete domain returns exit code `2` by default. Synthetic TTS, missing fields, stale evidence, or hash mismatches cannot impersonate completion; the sanitized aggregate stores evidence hashes, times, and check results only, never tokens, message bodies, personas, hosts, device serials, or private paths.
- Two-PC acceptance reports now use schema v2 and separate functional `syncPassed` from formal physical `formalAcceptanceEligible`; only a successful run with explicit two-distinct-physical-host confirmation becomes candidate formal evidence. Raw reports no longer store host names, Manager URLs, peer IDs/GUIDs/names, persona IDs, or conflict paths, retaining counts, scope, transport, and conflict-type totals only. Added `npm run record:active-intelligence:physical` for allowlisted per-check `--confirm/--revoke` operator facts; it archives the previous file, stores only a SHA-256 of random environment evidence, and provides neither confirm-all nor free-text fields.
- RabiLink downlink now has device-owned receipts and protection across very long outages. Android persists `delivered/played/playback_failed` to a private receipt queue before event-triggered replay; after an SSE wake it still performs one persisted-cursor query to cover missed events. Phone and glasses report `played` only after their own `AudioTrack` marker. Glasses BEGIN/PCM/END share ordered Classic BT, and legacy unframed PCM cannot create a success receipt. Relay persists per-device receipts, emits `outbox_receipt`, and does not apply the 48-hour TTL to explicit `targetDeviceIds` until every target returns `delivered`. Reliable text/control/media queues no longer silently prune unconfirmed old work; capacity exhaustion rejects new work explicitly. A terminal local receipt is also crash-deduplication evidence, preventing replay after physical playback completed just before process death.
- RabiLink downlink cursors are now opaque values carrying a shared Relay generation. Normal restarts and multiple Relay processes using the same data directory share that generation; a `runtime-state.json` rollback or invalid cursor returns `cursorReset=true` and replays currently retained messages. Android and AIUI deduplicate by stable `deliveryId` before saving the replacement cursor. The regression first proves that a normal restart does not replay, then deliberately rolls the sequence back and reuses the same numeric `out-...` ID, proving that the new delivery is still recovered instead of remaining permanently hidden behind a client cursor that is ahead of server state.

- Resident RabiSpeech ASR no longer submits text alone. It now sends the stable `recordId`, capture/ingestion times, provider, model, language, duration, sample rate, channel, source-device metadata, complete speaker turns, and provider-supplied word timing, probability/confidence, and speaker labels. RabiRoute first writes host-wide `data/speech/messages/YYYY-MM-DD.jsonl`, then distributes by logical message endpoint; word evidence continues into persona `voice-transcripts.jsonl` and the unified conversation ledger.
- Each Route keeps the NapCat-like endpoint → Route → persona relationship: host microphones and ordinary Rabi Voice Clients reach only `speech`, while phone audio reaches only `rabilink`. Different personas receive their own `voice-transcripts.jsonl` and `conversation/current.jsonl`; both files preserve source-device, transient-stream, audio-format, provider/model, and complete speaker evidence, while multiple Routes sharing one persona do not duplicate the row. Phone replies default to the originating `sourceDeviceId`; with no matching subscription, only the host-wide record is retained.
- The complete host-raw-record to Route-event field mapping now lives in `src/routing/speechIngressForwarding.ts`, shared by the production CLI boundary and the end-to-end regression. Fixed a first-persona-voice write where the newly written `voice-transcripts.jsonl` row could be imported as legacy history during ledger initialization and then appended again to `conversation/current.jsonl`; the canonical ledger is now written before compatibility raw history. The regression now passes that exact AgentPacket `replyContext` into the real Outbox/Relay publisher, proving that downlink targets the stable `sourceDeviceId`, never the transient PCM `sourceStreamId`, and that the outbound reply returns to the same persona conversation.
- Added a restart-persistence regression for unknown voiceprint clusters. A cluster stored in `speaker-embeddings.json` remains reusable after RabiSpeech restarts, while the existing day-long pruning regression ensures a quiet speaker's cluster prototype is not completely displaced by frequent voices.
- Added a real `src/index.ts --speech-message` child-process regression and fixed the source-classification defect it exposed. Legacy type detection treated any `routeProfileId` as role-panel evidence, causing mobile audio that selected a persona to emit `targetType=role_panel/adapterType=rolePanel`. `routeProfileId` now selects a Route only; mobile audio retains its `rabilink` source and can return through the ordinary reply API to the originating device. A symmetric PC-microphone child-process regression locks `targetType=voice_transcript/adapterType=speech` and proves that host speech carries neither a mobile downlink device nor a transient stream target.
- Persona conversation records preserve opaque voiceprint IDs, unknown clusters, diarization labels, scores, and voiceprint decision evidence. Before a host-wide message or persona conversation is stored, RabiRoute removes host person names, profile/candidate-profile IDs, and verified-person flags; legacy conversation rows are scrubbed again when read. The host decides neither who a voiceprint belongs to nor who the user is, while the bound persona interprets identity through its own relationships and context.
- Host-wide records, persona ledgers, and AgentPacket now include `sourceHostId/sourceHostName`. Each persona can independently maintain append-only `voice/voice-identities.jsonl` through `GET/PUT /api/roles/:roleId/voice-identities`. Identities are scoped by processing-host plus voiceprint ID, `isUser` has no system default, and corrections/deletions append events or tombstones that merge naturally with multi-PC persona synchronization. Relationship events now record `supersedes` parent heads. Concurrent PC decisions no longer disappear through row-order replacement: GET/AgentPacket exposes conflicting fields and branch candidates, while a later persona PUT explicitly converges every current head.
- Added the persona-scoped read-only `GET /api/roles/:roleId/voice-transcripts` view. It filters a day or time range by archives and `user/other/unknown/conflict`, joining conversation evidence with the current persona's voice relationships per segment at read time. Derived names and `isUser` never rewrite raw messages, and relationship corrections affect the next query immediately. The query now also returns user/other/unknown/conflict segment counts and speaker duration, coverage rate, and unresolved voiceprints; `matchedCount` and the summary are not truncated by the detail `limit`.
- Added **Persona voiceprint classification** to the WebGUI persona page. It shows the latest 24-hour coverage, user/other/unknown/conflict statistics, abbreviated unresolved voiceprints, and classified relationships, with **This is me / Another person / Clear decision** actions. The page uses `includeDetails=false`, so it receives and displays no transcript text. Local `records_changed`, relationship writes, and multi-PC file events trigger one refresh; an event-stream reconnect performs one catch-up query without fixed polling. **Mark the next recording** now lets a user start an explicit attempt and highlights only unresolved voiceprints newly observed by the next speech-record event and addressable across PCs. Manual confirmation remains mandatory, and even one candidate is never assigned to the user automatically. Also fixed the Manager dispatcher so `PUT /api/roles/:roleId/voice-identities` reaches the real append-event handler for both manual and Agent corrections.
- The formal voiceprint calibration script now loads RabiSpeech, `.deps`, and local runtime libraries relative to itself just like the model probe, so it runs from the repository root or any cwd. A subprocess regression prevents documented Agent/operator commands from failing due to a missing `PYTHONPATH`. The local probe still proves that ERes2NetV2 emits a 192-dimensional embedding, while `validated=false` remains mandatory until a private same/different-speaker report passes.
- Added a private voiceprint-calibration corpus collector. It lists input devices, records or imports WAVs, standardizes 16 kHz mono audio, rejects low-RMS or materially clipped samples, atomically maintains and archives `speaker-cases.json`, and reports policy dataset gaps before model execution. The default directory is Git-ignored; the tool never touches persona relationships, interprets a label as the user, or enables `validated`.
- Completed a 32-clip synthetic voiceprint preflight with six anonymous system voices from the explicitly enabled `dashscope-qwen/qwen3-tts-instruct-flash`. The current ERes2NetV2 passed the example policy at threshold `0.72` / margin `0.06`, producing `2.804%` EER, `0.236%` FAR, `5.556%` FRR, and `100%` for both known identification and unknown retention. Run metadata explicitly records `dataset_kind=synthetic_tts` and `formal_validation_eligible=false`; the synthetic report is not configured as `validation_report_path`, leaves `validated=false`, and does not replace real-person, real-microphone, and real-environment calibration.
- Formal voiceprint validation now fails closed on dataset provenance. Collector manifests are ineligible by default and become `real_person_private` only through explicit `init --confirm-real-person-recordings`. Benchmark reports add dataset-manifest and policy SHA-256 proofs plus an overall gate result; synthetic TTS, legacy reports, and undeclared datasets exit with code `2` even when their metrics pass. Runtime rechecks dataset kind and eligibility, the complete gate, dataset/policy/model hashes, and thresholds, so manually setting `validated=true` cannot bypass the report.
- Added `npm run check:rabispeech:tts-loop` for runtime closed-loop acceptance. It subscribes to RabiSpeech/Manager SSE first, then uses dynamic model discovery for TTS → 16 kHz mono WAV → ASR → voiceprint evidence → both record-query layers. Each record endpoint is queried exactly once only after terminal TTS/ASR `records_changed` events; there is no polling. Local models are preferred, API Providers require explicit authorization, and the tool never starts/stops the microphone, plays audio, or delivers to a Route. Sanitized evidence omits text, voice values, and raw voiceprint IDs and remains ineligible for formal calibration.
- Fixed Manager termination when a speech-SSE client disconnected and the aborted upstream fetch escaped `Readable.fromWeb().pipe()` as an unhandled stream error. The new `speechEventProxy` owns each client/upstream lifetime, consumes normal disconnect errors, and fails closed when the upstream Content-Type is not SSE. A stale port 8790 returning WebGUI HTML can no longer be mistaken for an event stream by the acceptance tool.
- Added `npm run check:speech-ingress-separation` for isolated built-artifact acceptance. In a temporary data root, real `dist/index.js --speech-message` children process one PC-microphone `speech` record and one mobile `rabilink` record. The check proves that one host store contains exactly two raw messages, two different personas each receive one voice-history and canonical-conversation row, host person guesses never enter persona files, and mobile replies use stable `sourceDeviceId` rather than transient `sourceStreamId`. It never connects to the real port 8790, Desktop, QQ, Relay, or persona directories and removes the fixture before retaining sanitized evidence.
- Added `npm run check:persona-sync:dual-node` for dual-node built-artifact acceptance. It starts the real RabiLink Relay, a target worker/Manager data plane, and the dedicated LAN listener between two isolated persona roots. The LAN-first phase covers JSONL union, persona-voice semantic conflict and explicit convergence, bidirectional deletion, ordinary-file conflicts, and publication of a resolution. The peer URL is then made unreachable so the same Coordinator must use the real Relay fallback for file transfer and conflict-resolution publication. All readiness comes from stdout/SSE events; no polling, real token, port 8790, or persona data is used.
- Per-outcome speaker-benchmark `correct` now covers both a correctly identified known voice and a correctly rejected unknown voice. This removes the report contradiction where unknown retention was `100%` while every rejected unknown row still displayed `false`; aggregate metrics, thresholds, and production voiceprint behavior are unchanged.
- Fixed cloud TTS requests with `sample_rate` returning `502` when the resident RabiSpeech launch environment could not discover ffmpeg. WAV-to-WAV sample-rate conversion now belongs to the shared `AudioTranscoder` and uses NumPy plus SoundFile. A real `dashscope-qwen/qwen3-tts-instruct-flash` HTTP request now returns a verified 16 kHz mono PCM_16 WAV, while cross-format conversion retains its explicit ffmpeg dependency.
- Added `scripts/test-rabi-persona-sync.mjs` for two-physical-PC persona-sync acceptance. It uses the loopback Manager to discover same-application peers, performs one explicit LAN-first/Relay-fallback synchronization, reads terminal conflicts, and atomically writes sanitized JSON evidence. It records no token, Relay/LAN address, or file body and creates no background schedule, polling loop, or automatic conflict resolution. Exit codes distinguish API failure, unavailable peer, unresolved conflicts, and “LAN required but Relay used.”
- Added `RABIROUTE_MANAGER_READ_ONLY=1` and `npm run check:built-manager`. The acceptance tool starts the current `dist/manager.js` on a temporary loopback port and uses process-readiness events to read Gateway summary, persona-sync, host speech, persona voice relationships, and conversation views. It writes only sanitized statuses, counts, and build hashes and never restarts port 8790. Read-only mode skips configuration migration and microphone reconciliation, disables every autostart component, and rejects write methods at the HTTP boundary.
- Persona-sync manifests now use a rebuildable persistent index. Manager performs one asynchronous startup reconciliation and reuses unchanged SHA-256 values through size, mtime, ctime, and file identity. Recursive filesystem events then rehash only concrete changed paths and emit `persona_sync_manifest_changed` through Manager SSE. `GET /api/persona-sync/manifest` no longer hashes the complete tree on every query; only hosts without reliable events perform one functional fallback reconciliation before an explicit query. New loopback-only `GET /api/persona-sync/index-status` is covered by built read-only acceptance without writing the cache.
- Added the event-driven `src/personaSyncAutoReconciler.ts`. Local persona-file changes mark only the affected persona pending, while Relay `ready` and same-application peer availability trigger one full catch-up. Pending scope is atomically persisted in `data/persona-sync/auto-sync-state.json`, so disconnects and Manager restarts cannot erase it. Offline targets wait for another event, temporary online failures receive at most three one-shot retries, and conflicts enter `attention` without an automatic local/remote decision. Relay now emits application-isolated `persona_sync_peer_changed` SSE events for peer connection, advertised-address changes, and disconnection.
- The automatic reconciler now has lifecycle-generation protection: an old in-flight synchronization may finish after Manager stops, but it cannot clear durable pending work, overwrite `stopped`, or schedule another retry. A real Service/Coordinator/LAN integration regression takes the target node offline, writes locally, and proves that the peer-reconnect event alone converges the folders without an explicit `/sync` call or fixed polling.
- Added **Multi-PC persona sync** to the WebGUI persona page. It reuses the existing Coordinator/API to show same-application peers, manifest and automatic-reconciliation state, immediate current-persona sync, LAN/Relay outcome counts, file evidence preview, and `keep_local/use_remote`. Advanced `use_merged` remains an Agent/API action, while persona voice semantic branches return to **Persona voiceprint classification** for explicit convergence. The page stores only loading, preview, and notice state and performs one catch-up query per SSE event without duplicating merge rules or adding fixed polling.
- AgentPacket now injects same-application peer discovery, one-shot current-persona synchronization, and terminal-conflict rules only when the current routed message explicitly requests multi-PC persona synchronization. It does not widen scope to every persona by default, requires target confirmation when peer discovery is ambiguous, and adds neither prompts nor polling to ordinary messages. This makes Agent-triggered synchronization discoverable in the current task instead of depending on accidental documentation recall.
- Added `routing/agentCapabilityHints.ts` as the owner of intent-gated capability prompts. When the user asks about voiceprints, speakers, or which all-day recordings came from the user versus other people, AgentPacket injects the persona `voice-transcripts` time-range query, `user/other/unknown/conflict` summary, and append-only `voice-identities` correction contract for that task only. Uncertain evidence remains unknown, host candidates/scores never become persona identity directly, and ordinary messages add neither prompts nor coverage polling.
- Speech delivery now persists terminal receipts. Concurrent submissions, HTTP retries, and replay for the same `recordId + Route` deliver only once and reuse successful or record-only results. Failures do not write a success receipt, so a repaired Desktop owner or IPC path can still be retried.
- Host raw-speech `recordId` deduplication and daily-file append now share a cross-process lock, and daily Route-receipt writes are serialized rather than relying on single-process timing. New `GET /api/speech/messages` lists recent host records or returns one full raw record with its per-Route terminal results.
- Android phone/glasses now behave like the standalone Rabi Voice Client and only stream ordered 16 kHz mono PCM. Android no longer exposes or executes VAD, silence segmentation, ASR, or voiceprint logic. Relay adds restricted `audio-streams/rabilink/start|chunk|stop` endpoints; target-PC RabiSpeech performs VAD, segmentation, ASR, and voiceprint processing, then automatically enters the host-wide speech ingress and the RabiLink/mobile endpoint frozen by `routeProfileId`. Chunk sequences must be contiguous. Android retains pending PCM until PC acknowledgement; identical retries at the same sequence are idempotent and never enter ASR twice. PCM uploads now use a bounded executor; prolonged weak-network stalls discard stale queued audio and reconnect under a new transient `sourceStreamId` instead of allowing phone/glasses capture callbacks to consume memory without bound. `start` and every accepted chunk rearm one 15-second expiry event; expiry retires the old virtual input and restores the previous source without a two-second state scan. `/api/rabilink/speech/messages` remains compatibility/debug only. Normal replies default to the originating `sourceDeviceId`.
- Logical endpoint ownership now comes from the capture entry point: `audio-streams/rabilink/*` always produces `rabilink`, while the LAN network-sound-card path always produces `speech`. A request body or WebSocket hello cannot disguise one source as the other.
- Fixed phone audio treating the transient PCM `stream_id` as the reply device. `sourceDeviceId` now preserves the stable phone/glasses identity, while `sourceStreamId` separately identifies the current audio connection. Host raw messages also add capture start/completion times, peak level, audio format, and channels; AgentPacket builds `targetDeviceIds` only from the stable device ID.
- Removed the legacy whole-utterance disk queue, direct `audio/transcriptions` request, and manual speech-message publication bypass from the production Android conversation backend. ASR model, language, VAD threshold, and silence-window fields are no longer mobile settings. Ordered PCM streaming is now the only phone/glasses input source of truth; ASR cache and metadata are produced only by PC RabiSpeech, while Android retains only the 24-hour downlink-TTS playback cache. The mobile architecture audit now fails if these legacy entries return.
- Fixed the main app using the shared literal `rabi-glass` as the downlink device for glasses input. Glasses PCM and media now use the companion backend `deviceId` that actually polls Relay as `sourceDeviceId`, while `sourceDeviceKind=glasses` and `channelType` preserve the physical origin. Agent replies therefore return to the originating companion phone before it forwards them to the glasses.

### Multi-PC persona data synchronization

- Added `src/personaSyncManifestIndex.ts` as the sole owner of manifest-derived state. The index stores neither file bodies nor absolute paths and never participates in cross-PC synchronization. Automated regressions cover restart reuse, one-path rehash from a file event, and one-shot query reconciliation when events are unavailable. The event-driven gate also rejects reintroducing full-tree `walkFiles` hashing into manifest queries.
- PC workers under one RabiLink application token now register `persona-sync` capability and a dedicated LAN data-plane listener URL. Relay exposes same-application peer discovery. Synchronization prefers direct LAN transfer and falls back to a restricted Relay proxy that reuses the existing PC worker to reach the target loopback Manager. The listener uses an OS-assigned port by default and exposes only manifest/file/merge, so P2P no longer requires binding the complete Manager/WebGUI to the LAN.
- Manager adds persona manifest, file-read, single-file merge, and full peer-sync APIs. JSONL is union-merged by stable record identity. Ordinary files fast-forward through per-peer common hashes. Two-sided changes never overwrite local data; remote content goes to `data/persona-sync/conflicts/`, while replaced local versions are archived. Sync terminal results now include `fileConflicts/semanticConflicts`: unresolved persona-voice branches count as conflicts and return `409` in the same request even when the JSONL file union itself succeeds, avoiding Agent coverage polling.
- Locks, temporary files, symlinks, rebuildable TTS caches, and files over 16 MiB are excluded. Once an ordinary file has a common baseline, absence on either side propagates as a deletion over LAN or Relay and archives the removed version first. Concurrent deletion versus editing creates conflict evidence carrying `remoteDeleted`, peer, and baseline hash instead of spreading silently. First-sync absence remains an addition; WebGUI and event-driven automatic reconciliation do not weaken these conservative merge rules.
- Concurrent synchronization of the same peer/persona now uses a single flight. Peer baseline state and file replacement use locks plus atomic writes. Reads, creates, and merges inspect the full parent chain and reject symbolic links or Windows junctions so persona-directory links cannot expose or modify external files.
- Ordinary-file baselines are now scoped by application-token hash plus the peer's stable device GUID, preventing reuse across RabiLink applications. `conversation/` merges reuse the message-context lock, while voice transcripts and persona voice relationships reuse their own file locks, so synchronization replacement cannot interleave with live Agent appends.
- Added loopback-only persona file-conflict listing, remote-evidence reads, and resolution APIs. An Agent can choose `keep_local`, `use_remote`, or submit `use_merged` content. Manager rejects stale replacement through `expectedLocalHash`, archives the replaced local version, moves original evidence under `resolved-conflicts/`, and writes a resolution audit record. After resolution it immediately publishes the chosen result using the captured peer/remote hash over LAN first and Relay fallback; only evidence-matching endpoints return `publish.status=published`, while offline or changed peers return `not_published` instead of pretending convergence through background polling. Neither the dedicated LAN listener nor the Relay allowlist exposes conflict control. Windows `EPERM` responses for an existing contested lock are now treated as lock contention, preventing synchronization from failing while the live persona conversation is being written.
- Default `npm test` now includes the Relay persona-sync isolation regression. It creates two applications under one management account and explicitly proves that peer discovery returns only same-application PCs and that neither application can proxy persona synchronization to the other's PC. Same-token discovery, LAN URL normalization, and the successful Relay-proxy path remain covered in the same test.
- The default gate also runs the Relay event-hub and mobile-speech proxy loops. Events wake only subscribers in the owning application and on the target device, never another application. Mobile `start → binary chunk → stop` preserves the stable `source_device_id` separately from the transient `stream_id` all the way to the target PC RabiSpeech request, preventing a future regression from binding replies to the audio stream.

### Rabi Glass phone-companion reliability closeout

- The Android phone sample is now `0.2.1` (`versionCode 3`). The phone still owns the single durable conversation and `rabi-phone` cursor, while glasses microphone audio, photos, and touchpad review requests now freeze their real `glasses` source into the offline queue. Agents, the unified ledger, and cloud logs no longer misreport glasses actions as phone input.
- Glasses PCM delivery now has a real channel gate: it is acknowledged only when the phone SDK is initialized, device authentication succeeds, and both the Classic BT message and audio channels are online. Otherwise it uses the existing three-failure and deferred-retry path without advancing the downstream cursor early.
- Continuous conversation now has one input-mode state, `PAUSED / PHONE / GLASSES`. A mode transition releases the non-target capture path first so the phone and glasses microphones cannot keep uploading concurrently. Phone capture also separates reusable mode-switch pause from service destruction, with a generation guard preventing stale delayed-restart tasks from stopping a newer capture session.
- Settings now exposes an explicit proactivity preference and transports it durably as a `rabilink.preference` observation plus text, control, media, and PCM source metadata. App and Relay do not convert it into a hard-coded intervention rule. The runtime card now refreshes from Service broadcasts and shows requested/actual mode, capture, connection, Route/persona, queues, and the latest error without a one-second business-state read.
- Phone-private text, control, media, receipt, and downlink queues now share fsync plus atomic replacement. Startup removes incomplete temporary files; malformed JSON, missing binaries, and orphaned attachments enter quarantine with visible errors so poison items cannot block later work forever.
- The phone and glasses projects now share `RabiGlassAudioProtocol` for client ID, audio stream tag, control commands, and message prefixes. The mobile audit rejects reintroducing duplicated protocol literals on either packaged side.
- `npm run check:rabilink:mobile`, the Relay media regression, and both `:app:assembleDebug` / `:glass-app:assembleDebug` APK builds pass. The Android project now includes a standard Gradle 8.6 wrapper and verifies the distribution with a pinned SHA-256 instead of relying on a developer-managed Gradle path. Rokid touchpad, continuous capture, CXR reconnection, speaker output, and long-run stability still require physical-device acceptance.

### Persona avatars across management surfaces

- Persona `personaConfig.json` now accepts an optional `avatar` filename. The RibiWebGUI persona page can upload or remove PNG, JPEG, WebP, and GIF images up to 5 MB. Manager uses content-addressed files and an atomic configuration switch, retains the old avatar when replacement fails, and fails closed on malformed configuration. It serves images through `/api/roles/:roleId/avatar`, accepts only simple filenames inside the persona directory, and rejects path traversal.
- Avatars now appear in persona binding, Quick Setup, the Route overview, speech persona selection, the local Qt role-panel header, and Agent message bubbles. Missing or failed images consistently fall back to the first character of the persona ID without changing Route, Agent-adapter, or runtime persona semantics.

### Awaiting-QA-acceptance state for Qt plan cards

- Plan cards derive the green `Awaiting QA acceptance` badge only from the structured current `qa-* / verify-*` step. QA words inside implementation prose do not change the badge early, and the source plan status remains unchanged.

### Qt tray right-click latency

- Fixed intermittent waits before the tray menu and made an ordinary left click open it immediately too. Windows removes Qt's implicit `setContextMenu` entirely; presentation-only `TrayMenuController` maps both left-click `Trigger` and right-click `Context` to non-blocking `QMenu.popup()` on the prewarmed menu, while double-click does not reopen it. The role panel now completes an invisible QWidget/native-layout warmup before the tray icon becomes clickable, so the first persona selection no longer pays the near-second cold construction/layout cost. Persona actions first show, raise, and request activation synchronously inside the user-click callback, preserving Windows foreground-user permission, then apply cached DTOs on the next event-loop turn; menu rebuilding waits until the menu closes. This fixes clicks that appeared to do nothing because the panel stayed behind another window or was still paying cold-start cost. The tray remains a pure frontend of the same Manager backend as RibiWebGUI: Qt-free `DesktopRefreshService` calls only `/gateways?summary=1` and `/api/roles/:roleId/*`, persona titles are derived from Manager-provided `roleInfo` instead of reading `persona.md` on the Qt thread, and the package excludes local plan/memory repositories and never reads runtime `data/`. Generic `qt_async` runs all Manager I/O outside the UI thread. Coverage locks frontend/backend boundaries, left/right 100 ms popup entry, panel cold-start warmup, synchronous persona activation, slow I/O, and a 50-persona stress case.

### Optional RabiSpeech cloud providers and meeting transcription

- Rabi LAN Voice Client has moved from a `config.json`-only console program to a standalone Windows GUI that shares RabiRoute's visual language. It directly configures discovery or an explicit host, stream token, node identity, input/output devices, and chunk size, while showing connection, host capture request, playback, resolved endpoint, and live microphone level. Existing `--headless` and `--list-devices` modes remain available, and disconnects still never silently fall back to host audio.
- RabiSpeech keeps local TTS/ASR as the defaults and adds explicit opt-in OpenAI-compatible and native Alibaba Cloud Model Studio (DashScope) providers. Models continue to use dynamic `/v1/models` discovery, with no silent local-to-cloud fallback.
- DashScope support covers `qwen3-tts-instruct-flash`, `qwen3-tts-vc-2026-01-22` voice cloning, and `paraformer-v2` meeting diarization. Persona configuration stores only the environment-variable name for the provider voice ID. The public example prioritizes meeting accuracy and does not expose an additional real-time ASR model. Meeting results contain `speaker + start/end + text`, with optional `speaker_count` when the participant count is known.
- API keys come only from named environment variables such as `OPENAI_API_KEY` and `DASHSCOPE_API_KEY`. Remote endpoints require HTTPS, and capabilities update `local_only` / `relay_safe` when an external provider is enabled.
- FenneNote and OumuQ serve only as references for previously validated request contracts; RabiSpeech does not restore runtime dependencies on either archived project.
- ASR and TTS text, model, session, Route, voice, and speaker turns share one append-only daily runtime JSONL record. The UI follows FenneNote's recent-transcript preview instead of exposing a separate meeting-record selection/export card; diagnostic records survive service restarts, while raw input audio is not duplicated by default.
- The speech-endpoint toggle is now the current Route's subscription to host ASR. Enabling any Route makes RabiSpeech capture and transcribe once, then broadcast the same segment to every subscribed Route, each applying its own hot/persona-keyword policy. Disabling one Route removes only that subscription, and the microphone stops only after the final subscription is disabled. The Speech Service page removes delivery-Route and editable-session controls and exclusively owns host microphone, ASR/VAD, silence timing, utterance limits, pre-roll, and gain sliders; Route pages no longer duplicate those settings.
- Host waveform, five-stage pipeline, counters, runtime logs, and recent transcripts now live only under **Speech Service → ASR**. A Route's **Speech endpoint** keeps only hot/persona-keyword delivery, the persona TTS summary, responsibility guidance, Agent-reply autoplay, and the single-ASR broadcast explanation.
- The global playback queue now exposes a `0–100` host-volume slider with exact numeric input. RabiSpeech is the sole owner and persists it in runtime-only `output/playback-settings.json`, rather than a Route or persona; each audio item reads the current value when playback starts. Windows playback moved from `winsound` to SoundFile / PortAudio, fixing streamed WAV headers that could produce an error chime. Real Windows 11 testing confirmed that Volume Mixer uses the process image and still shows `Python` when only the Core Audio label changes; installation and Windows release builds now generate and launch `runtime/RabiSpeech.exe` with RabiSpeech product resources.
- Fixed stale per-executable Core Audio attenuation that could leave the Windows mixer showing an inactive `1%` RabiSpeech row, silently reduce playback, and prevent idle adjustment. RabiSpeech now keeps one persistent silent shared-mode render session for the service lifetime: startup normalizes it to `100%` once, then keeps it alive without rewriting the value, so the system slider remains adjustable. The silent session does not enter the FIFO or trigger microphone feedback suppression.
- Persona `voice/voice-profile.json` is now the single source of truth for TTS model, voice, language, speed, and speaking instructions. The host owns ASR/VAD, while Routes retain only speech subscription, hot/keyword delivery, and reply-playback policy; legacy Route TTS/ASR/VAD fields are read-only compatibility inputs. Finalized persona TTS audio goes to the matching `voice/cache/tts-audio/`, while non-persona direct calls use a private fallback; both default to a 24-hour per-file timestamp window. The independent text ledger remains, and WebGUI exposes only a safe relative cache reference (or a legacy filename) plus expected expiry. Manager omits absolute and traversal paths.
- Added local speaker profiles and explicit `sessionId + diarization label` binding APIs. The service generates stable profile IDs, retains each original label, and adds the resolved profile ID, display name, and decision source to transcript segments. New `PUT /v1/speaker-identities` and Manager `PUT /api/speech/speaker-identities` endpoints let Agents and tools atomically find or create a person, idempotently merge aliases, and bind a label; ambiguous matches return `409`. The human entry remains on the Speech Service ASR page with collapsible unknown/known groups and a latest-ten-utterance preview for each diarization cluster. No validated automatic voiceprint matcher is currently available, so capability discovery reports it as unsupported and enrollment audio is not stored by default.
- Speaker models are now compatibility-probed in an isolated child process before native loading. An incompatible model format or runtime leaves the main RabiSpeech service online and reports the reason through capabilities. Confirmed prototypes and unconfirmed samples have separate capacity limits; low-RMS and materially overlapping multi-speaker segments do not enter the embedding store, and automatic matches never promote themselves into training prototypes. WebGUI now distinguishes clustering-only, explicitly enabled experimental auto-identification, calibrated auto-identification, and an unavailable matcher instead of masking those states with fixed copy.
- Fixed the Windows sherpa-onnx failure to load the installed official 3D-Speaker ONNX model. Speaker extraction now uses ONNX Runtime plus kaldi-native-fbank and must complete real 192-dimensional inference in a child process before becoming available. The current host reports `available=true`, `experimental=true`, and `auto_assign=false`: it performs stable unknown-voice clustering without host-side automatic person identification. The standalone probe now loads RabiSpeech and private dependencies relative to the script instead of depending on the caller's working directory.
- The speaker benchmark now supports an explicit `--policy` plus `--require-pass` gate covering real-dataset scale, EER, FAR/FRR, known-speaker accuracy, and unknown retention. Reports now carry the target model SHA-256, hard threshold, minimum margin, and per-engine result. Formal auto-identification requires a passing `validation_report_path`; runtime no longer trusts an isolated `validated=true`. Persona judgment uses only the canonical cluster-derived `voiceprintId`, never host profile or candidate IDs.

### Event-driven main path and idle-cost reduction

- The event-architecture gate now skips `.pytest_cache` at recursive traversal entry, so an unreadable test cache cannot abort source inspection. Polling prohibitions and the controlled-exception list are unchanged.

- Relay now exposes `/api/rabilink/events` SSE. PC workers, Manager WebGUI/speech proxies, and Android downlink claim work only after `task/webgui/speech/outbox_available`; cursors are reconnect recovery only. AIUI and legacy clients without SSE may still use a bounded `waitMs`, but Relay waits on the same internal event and performs one post-subscription recovery check instead of scanning business queues. An active PC SSE connection is also the online source of truth for same-application discovery; during reconnect overlap, the PC becomes offline only when its last active connection closes, without a polling heartbeat.
- RabiSpeech now exposes `/v1/events`, proxied by Manager `/api/speech/events`, for microphone level/state, playback-queue, audio-stream, and `records_changed` events. Record events are emitted only after an ASR/TTS row is persisted. WebGUI no longer runs the 400ms/1s/3s/15s speech status loops or the five-second record refresh; SSE reconnect performs one snapshot recovery pass.
- Manager Route configuration moved from a two-second full mtime scan to filesystem events. Relay state and Copilot login completion use Manager SSE; NapCat profile refresh follows WebSocket connection events, and placeholder endpoints no longer rewrite status every 30 seconds.
- RabiLink proactive review removed its five-second JSONL scan. Only record-only observations and manual review-request appends wake it; ordinary direct messages already enter Route/Agent delivery and no longer cause a redundant ledger read. Continuous-speech observations now retain their source `routeProfileId`; automatic review selects its reply Route from pending records, and multi-Route batches require per-Route delivery instead of falling back to the default persona. Settle/busy retries and reflection remain one-shot timer events. Android Health Connect no longer queries by the minute. Rokid AIUI and Xiaomi Health's ADB Provider lack reliable event primitives, so preserving foreground proactive downlink and health collection requires two documented exceptions: a 25-second foreground long wait and an explicitly enabled minute-scale Companion poll.
- The event-driven gate now scans production sources for the backend, WebGUI, Android main app, RabiSpeech, desktop voice client, tray, and AIUI. Fixed interval/fixed-delay business scheduling fails by default; only explicitly documented SSE keepalives are accepted. Android audio-stall recovery now derives one 45-second deadline from the last successful read. Relay attachments and RabiSpeech TTS caches use one startup scan plus the earliest expiry deadline instead of periodic directory scans. The gate reports the remaining controlled exceptions for DashScope remote asynchronous jobs, AIUI foreground wait/battery refresh, and Xiaomi Health ADB low-frequency collection.
- Remote Agent authentication timeout now shuts down a WebSocket according to its `CONNECTING/OPEN` state and absorbs the expected handshake-abort error. The timeout permanently settles as one explicit failure instead of raising an unhandled close race or later persisting delayed authentication.

### ASR hot delivery, persona keywords, and real delivery state

- Routes now use `speechPushMode=hot|keyword`, edited through one **Hot delivery** switch. On sends every completed ASR segment immediately. Off still records every transcript and wakes the Agent only when the current persona's `speechTriggerKeywords` matches. An empty keyword list remains record-only and never silently falls back to hot.
- `speechTriggerKeywords` belongs to persona `personaConfig.json` and can contain the persona name, common forms of address, and wake phrases. Several Routes bound to the same persona reuse the same list.
- `POST /api/speech/messages` replaces the old `202 accepted` response with synchronous terminal receipts. When the resident microphone omits `routeId`, Manager broadcasts and returns one `deliveries[]` entry per subscribed Route. `200 delivered` means at least one Desktop accepted start/steer; `200 recorded` means record-only or no current subscribers; only an all-subscriber failure returns 5xx. Explicit `routeId` remains for debugging/compatibility calls. The monitor never treats another Route's success as delivery for the current Route.
- Matched ordinary endpoint messages continue directly to the Desktop owner: `steer` an active turn and `start` an idle task. Heartbeat's `heartbeatSkipWhenAgentBusy` remains a separate exception and does not suppress ordinary traffic.

### Unified bidirectional ledger and per-endpoint context

- Added the persona-scoped `data/roles/<RoleId>/conversation/current.jsonl` ledger. QQ self replies, ASR/TTS, WeCom, Remote Agent, role panel, RabiLink, and other inbound/outbound messages now share one evidence format; attachments retain only public-safe metadata.
- Persona `recentMessageLimits` now configures 11 logical endpoints independently from `0` to `200`, with a schema default of `100`. Zero disables auto-injection only. AgentPacket reads only the current persona, logical endpoint, and conversation, with inbound and outbound records sharing the budget; same-session ASR/TTS share the `speech` budget.
- `current.jsonl` has no entry-count cap. When an archive check finds data older than 72 hours, the complete contiguous prefix older than 24 hours moves to `archive/<firstSequence>~<lastSequence>.jsonl` and updates `index.json`. Automatic context never reads archives, which remain available for explicit Agent queries.
- The speaker registry is one host-wide `output/speaker-profiles.json`: person profiles are reusable across Routes, personas, and later meetings, while each mapping remains an explicit `sessionId + speakerLabel` binding. No separate meeting-record section was added.
- Synchronized the repository and local TTS/ASR skills. The voice-workstation guide now covers hot/persona-keyword delivery, bidirectional context, 24-hour cache retention, and speaker contracts; the benchmark guide separates local baselines from explicit API-provider smoke tests; and a repository `character-tts-dialogue` skill now matches the installed local copy.

## 0.1.19 - 2026-07-20

### Live NapCat reply-message hydration

- When a NapCat group or private event contains a CQ reply whose message ID is not in local history, RabiRoute now follows the chain through OneBot `get_msg` before route delivery and caches each result with `lookupSource=onebot_get_msg`. Each lookup has a timeout; failures emit warnings without failing the current delivery.
- `AgentPacket` still prefers the active persona directory, while also using Gateway message history and successful Outbox records for missing references. Persona-bound Routes can therefore resolve messages just recovered through `get_msg`, with explicit precedence for current, history, and Outbox records.
- Added regressions for `get_msg` normalization, recursive caching, failure degradation, split persona/Gateway directories, and Outbox fallback. The bilingual context-injection and code-architecture guides are synchronized.
- `npm test` passes all 255 backend tests, while `npm run build` and `npm run check:config` pass. The frontend build retains only the existing runtime asset-resolution and large-chunk warnings.

## 0.1.18 - 2026-07-20

### Multi-client directory ownership

- Moved the independently buildable Android phone/glasses client and Rokid AIUI client from `examples/` to `apps/`, leaving `examples/` for small copyable configuration and integration samples.
- Moved the shared Android SDK from `sdk/android/` to `packages/android-sdk/` and renamed the Android glasses module from the ambiguous `glass-asr` to `glass-app`; application IDs, protocols, and runtime behavior are unchanged.
- Added bilingual `apps/` and `packages/` guides and synchronized build scripts, architecture documentation, and developer entry paths.

### QQ reply-chain and mention context

- `AgentPacket` now adds a message-code parsing section that follows CQ reply references by `messageId` through the current Route's group/private records and collects CQ mention names encountered along the chain.
- Referenced previews are capped at 200 characters. Missing records, cycles, and the maximum depth stop safely; the current message body and ID are not duplicated, and handlers can use the existing interfaces when full content is required.
- Added AgentPacket regression coverage and synchronized the bilingual context-injection guide.

### Role panel and Route configuration cleanup

- Qt role-panel chat now groups messages by date, keeps sender and time inside each bubble, and renders compact attachment rows. The bounded composer sends with `Enter`, keeps `Shift+Enter` for line breaks, and the window returns to ordinary movable-window behavior.
- Collapsed plan cards add a current-step summary, preferring the structured `Step N · title` form while expanded cards retain full steps and blocker details.
- WebGUI no longer presents the Manager-provided role panel as a configurable message adapter. Legacy `rolePanel` configuration remains compatible, and built-in role-panel delivery and persona rules are unchanged.

### Mobile conversation navigation and Rabi Glass HUD polish

- The normal Android entry is now a QQ-style conversation list with RabiLink Route avatars, latest message, time, and per-conversation unread state. Tapping a persona opens detail and Back returns to the list; wearable and other non-chat Routes are no longer treated as personas.
- Normal chat no longer mixes persona selection or configuration mode. Settings, the separate Configuration Assistant, and chat detail have explicit roles; drafts, read state, notification deep links, legacy migration, and delivery state are scoped by `routeProfileId`.
- Text, media, and speech freeze the target Route before background queuing, preventing cross-conversation delivery after navigation. Normal notifications aggregate per conversation and clear when that detail is read.
- Attachment, composer, and Send controls use one 52dp height. The phone app is now `0.3.0` (`versionCode 3`).
- Rabi Glass adds explicit Connect, Listen, Upload, Speak, Paused, and Error HUD states. Capture pauses during downlink PCM and resumes after an audio-length-based delay to reduce reply audio feeding back into the next uplink.
- The mobile audit now asserts conversation-list navigation, RabiLink contact eligibility, per-conversation unread state, explicit targets, and `singleTop` notification navigation. Physical Rokid glasses interaction still requires device validation.

## 0.1.17 - 2026-07-20

### Manager-owned Codex context

- Added the normalized `RabiContextManager` trigger layer so AgentPacket `message_delivery` and Codex `SessionStart`, `UserPromptSubmit`, `PreToolUse`, and `PostToolUse` share the sole `roleKnowledgeSnapshot()` path, required-read GET protocol, `viewedAt`, plan archival, and memory-consolidation lifecycle. Entry events receive a lightweight full view; reasoning checkpoints inject only newly relevant items for the current turn.
- Manager now exposes Codex Hook context, role-list, session-binding, and doctor APIs. Bindings use the exact complete `session_id` and stay in private runtime data, while existing plan, memory, and skill APIs remain the knowledge authority. Preview policy does not archive plans, refresh `viewedAt`, or create a consolidation run. Knowledge-only `managerAutostart=false` mode no longer starts Route-config polling, avoiding repeated NAS migration scans that can exhaust Windows SMB handles.
- Upgraded `rabi-codex-context` to `0.3.0`. The active plugin only forwards Hook events and injects Manager-produced `additionalContext`; plugin-owned role roots, bindings, file scanning, and keyword scoring were removed, and the 0.1 implementation moved to a read-only migration archive.

### Android first-run setup and unified mobile UI

- Added shared `RabiMobileUi` components and `RabiSetupGuide` for consistent color, spacing, fields, actions, guidance cards, and collapsed sections across home, wearable, Rokid, RabiRoute SDK, Xiaomi Provider/OAuth, and advanced diagnostic screens.
- The phone scans for LAN Rabi PCs and automatically selects a single online worker after login. Failure reasons, expected values, source locations, and fixes now stay beside each field, while device IDs, polling windows, models, and thresholds default to Advanced settings.
- Wearable “save and enable” validates RabiLink, Health Connect, or the Xiaomi key and saves only a disabled draft when prerequisites are missing. Rokid opens with a six-step guide while SDK matrices and raw logs move under advanced diagnostics. UI and build completion do not replace physical Rokid or long-running wearable validation.

### Migration and versions

- Bumped the project to `0.1.17`, the Android phone example to `0.2.0` (`versionCode 2`), and the Codex Context plugin to `0.3.0`.
- Version 0.1 role-root registrations and session bindings in the plugin user directory are not migrated automatically. Start Rabi PC Manager and bind each persona again with the exact complete `session_id`; `source add` and plugin-local knowledge fallback have been removed.
- Manager stores new bindings in runtime-only `data/codex-hook/sessions.json`. Do not commit that file, local personas, the old plugin user directory, logs, or real credentials.

### Validation

- `npm test` passed all 248 backend tests. Knowledge-only mode also stayed healthy on the real NAS workspace for a 35-second window with 7 consecutive knowledge-API checks.
- `node --test plugins/rabi-codex-context/test/*.test.mjs` passed all 6 plugin tests.
- Android `:app:assembleDebug` passed from a local isolated output directory with Gradle 8.6, JDK 17, and the project Android SDK; only existing deprecated-API and native-strip warnings remain.
- `npm run check:config` and `npm run build` passed. The full build completed TypeScript, the Codex contract check, Vue type checking, and a 638-module Vite production build, with only the existing runtime asset-resolution and large-chunk warnings.

## 0.1.16 - 2026-07-19

### Structured plan steps and current position

- New plans must now provide a complete ordered `steps` array. An in-progress plan uses `currentStepId` to identify the only in-progress step, and every step must be complete before the plan can be completed or archived.
- Qt plan cards now lead with every step, completed progress, and a `Current: step N` callout, with the current row highlighted. The old six-row preview is gone. Legacy plans without steps show an explicit migration notice instead of deriving progress from two summaries.
- Agent plan summaries, public examples, the plan-tracking skill, and bilingual API documentation now share the structured-step contract, backed by backend and Qt regression tests.

### Standalone mobile endpoint and reliable Rabi Glass conversations

- The Android example is now a complete phone-first Rabi message endpoint. After setup it opens multi-route persona chat, stores text, voice, images, video, audio, and arbitrary files in one private conversation ledger, and treats glasses as optional microphone, speaker, HUD, camera, and touchpad peripherals.
- A phone foreground service owns stable uplink queues, a persistent downlink cursor, ASR/TTS recovery, post-boot message recovery, two persistent notifications, and ordinary Agent message notifications. Every message carries a `routeProfileId` and cannot be broadcast to unselected personas.
- Configuration-assistant requests carry an explicit marker to the selected Rabi PC. Writes, deletion, stop, overwrite, and external actions remain behind the existing safety gates, and completion may be claimed only after a successful API response and read-back verification.
- Relay and Outbox now support bidirectional attachments and attachment-only messages, while public RabiLink identity responses no longer expose the application token. Added the mobile audit command, Relay/Outbox/routing regressions, and phone smoke evidence; physical Rokid glasses validation remains a release gate.

### Smartwatch and fitness-band health endpoint

- Added a dedicated `wearable` endpoint, structured role health timeline, and Manager API for heart rate, sleep sessions, sleep stages, current sleep state, history, 24-hour summaries, and per-device threshold policy.
- Routine observations are recorded without entering chat or waking the Agent. Only high/low heart-rate thresholds or sleep-state transitions produce `wearable_health_alert` events through the existing Route and Agent delivery path.
- Android supports Health Connect. The Xiaomi path adds a phone-configured, dry-run-by-default PC ADB companion, scheduled-task installer, and dedicated Route configurator. Authentication secrets stay in Android Keystore and never enter Relay, logs, or Agent context.
- Added coverage for deduplication, cooldowns, sensitive-metadata removal, Relay allowlisting, Manager queries, and alert delivery. Automation proves the protocol and implementation only; long-running heart-rate and sleep stability still requires real-device validation.

### Rabi Codex Context plugin and knowledge-only Manager mode

- Added the first independently installable `rabi-codex-context` Codex plugin prototype. It explicitly binds a real session ID to a Rabi persona and uses `SessionStart` / `UserPromptSubmit` hooks to inject a bounded persona working set, plan/memory indexes, and a small amount of keyword-matched content.
- Unbound sessions receive no context, and `use`, `status`, `refresh`, and `off` require strict control markers. The plugin neither copies role knowledge nor becomes a second memory source of truth, and it does not require Rabi PC to remain running.
- Manager now supports `RABIROUTE_MANAGER_AUTOSTART=0` for knowledge-interface-only use without starting gateways, Relay, or LAN discovery. Role-panel delivery reports success only after an Agent packet was actually delivered.
- Updated the public Rabi plans and recent memories for the mobile endpoint, wearable health, Codex session binding, and structured-plan contract. Local Rabi context was updated through Manager APIs while private runtime `data/` remains uncommitted.

## 0.1.15 - 2026-07-18

### Character-TTS closure for the speech message endpoint

- Fixed RabiSpeech transcripts reaching Codex while `AgentPacket` omitted mandatory reply-delivery instructions, which left the answer visible in the task without entering TTS.
- A `voice_transcript` from `speech` / RabiSpeech now enters `character-tts-dialogue` state and is forced to `voice_chat`; QQ, the role panel, and ordinary text inputs keep their existing behavior.
- After the handler returns semantically identical visible/spoken text through the normal reply API, Outbox revalidates the source and speech-output policy, freezes the Route persona, voice, model, language, instructions, `sessionId`, and autoplay choice, and enters the host-wide RabiSpeech FIFO. Added AgentPacket and Outbox regression coverage.

### Consolidated RabiPC speech control plane

- Manager now has a dedicated `speechControl` interface and shared camelCase contract for models, personas, audio inputs, microphone, playback, TTS, ASR, and accepted speech messages. Python snake_case, loopback URLs, and model-runtime details no longer leak into Vue pages.
- RibiWebGUI now uses a shared speech client/store, ASR host input-level waveform, host monitor, and event/queue status. The speech page and Route configuration no longer poll independently or duplicate defaults; the backend fills `voice_chat` and speech-variable defaults for speech-enabled Routes.
- RabiSpeech microphone and persona-voice handling gained clearer runtime and failure boundaries, with regression coverage for Manager mapping, the frontend contract, microphone behavior, and persona voices.

### Rabi Glass phone backend and media observations

- The Android example adds a phone-side `RabiGlassPcBackend` and a thin glasses client. Glasses only capture/play PCM, send device media, and render the HUD; they store no Relay configuration. The phone owns Relay, selected PC, cursor, and glasses settings, while the selected Rabi PC owns ASR, TTS, Agent context, and the Action Gate.
- The phone home screen is now a focused glasses companion: duplicate Route/Agent/workspace/thread configuration is removed in favor of remote WebGUI, and cross-transport start/stop controls are idempotent so one recording cannot be submitted twice.
- Relay now exposes allowlisted device-media upload/download paths, stores image, video, and audio attachments per application with a default seven-day expiry, and lets the PC worker materialize only controlled paths before recording public-safe metadata in the unified ledger.
- The speech proxy remains limited to TTS and ASR. It cannot reach remote WebGUI proxying, worker APIs, host microphone control, or arbitrary local paths. The bilingual glasses-route, AIUI residency, and active-intelligence docs were updated accordingly.

### Recent-memory overwrite guard

- `updateRecentMemory` no longer lets a handler overwrite a recent memory that has been inactive for more than 24 hours from stale context. The handler must first read it by ID to refresh the view window, or record a new correction.
- This gate applies only to recent-memory edits; it does not change plans, consolidated memories, raw chat logs, or speech transcripts as their respective sources of truth. Added coverage for rejection before reading and successful update after reading.

### Codex Desktop stable-ID continuation

- Fixed `/api/agent/threads` rejecting display titles longer than 240 before reading a valid task ID, which made settings saves return HTTP 400. A valid ID plus workspace now binds first regardless of long title metadata.
- When an empty task truly must be created, RabiRoute safely truncates an overlong name to Codex's 240-character contract and persists the actual name instead of deferring the same failure to `thread/name/set`.
- Fixed the first routed message reaching the correct task but rewriting Desktop SQLite `title` to the first prompt, which made the second message treat the name-ID pair as stale and create a same-name task.
- A persisted binding now uses full task ID plus normalized workspace as stable identity. An existing unarchived ID in the same workspace is reused without comparing mutable title metadata; name lookup/creation runs only when the ID is empty, invalid, or genuinely missing.
- Settings scans and name resolution now read the short-lived app-server's user-facing task name and cross-check it against Desktop's local task ID and archive state. The app-server still reads metadata only and never receives a real prompt or executes a turn.
- If a saved task is archived, RabiRoute may bind the newest unique active same-name task in the same workspace; with no candidate it fails closed and never creates a replacement.
- Explicitly typing a new Rabi name still clears the old ID before name lookup or idempotent creation. Added repeated-delivery coverage after title mutation and synchronized the integration standard, acceptance contract, troubleshooting guide, and Agent-creation Skill.

## 0.1.14 - 2026-07-18

### Codex Desktop archived-binding guard

- Fixed a persisted Codex Desktop task being mistaken for “missing” after archival, which previously allowed Rabi to create a same-name replacement. Exact-ID reads now preserve archived state and require restoring the original task or selecting another one.
- An archived persisted binding returns a conflict and stops delivery before name lookup or creation. Normal pickers and name lookup still show only unarchived tasks, and idempotent creation remains limited to zero matches.
- Added Manager API and Desktop-state regression coverage and synchronized the bilingual integration standard, acceptance contract, troubleshooting guide, and Agent-creation Skill. Archiving a task can no longer silently change Rabi's delivery target.

## 0.1.13 - 2026-07-18

### Codex Desktop same-name task continuation

- Fixed rebinding when a saved ID is missing, stale, or no longer paired with its name: one or more exact same-name/workspace candidates now bind the unique latest `updatedAt`, and creation is permitted only when there are zero matches.
- A tied maximum or entirely unusable timestamps remain ambiguous and require selection. Resolution never depends on database return order and never creates another same-name task in that case.
- Added resolver and Manager API regression coverage and synchronized the bilingual integration standard, acceptance contract, troubleshooting guide, and Agent-creation Skill. Codex/ChatGPT Desktop remains the only real-message owner; port 4510 lifecycle and the no-fallback-Runtime boundary are unchanged.

## 0.1.12 - 2026-07-17

### Windows installer and GitHub Releases

- Added a per-user Windows x64 installer and portable ZIP pipeline that embeds a pinned Node.js runtime, Manager, RibiWebGUI, production dependencies, and the tray entry, so a clean PC does not need Node.js preinstalled.
- Moved Vue, Vuetify, Pinia, frontend Markdown, and icon fonts to development dependencies so the release payload does not duplicate frontend sources already compiled into WebGUI; production dependencies now contain only Manager runtime packages.
- The installer defaults to `%LOCALAPPDATA%\Programs\RabiRoute` and asks the loopback Manager shutdown API to stop gracefully before upgrades and uninstall. The payload excludes top-level `data/`, and neither an upgrade nor uninstall proactively removes local routes, personas, or logs.
- A `v*` tag now runs tests, configuration checks, tray packaging, release privacy checks, and a packaged Manager smoke test on a clean Windows runner, then uploads the setup EXE, portable ZIP, and `SHA256SUMS.txt` to GitHub Releases.
- Windows binaries are not code-signed yet. The README and packaging guide retain the SmartScreen unknown-publisher warning and SHA-256 verification guidance; code signing, stable/nightly channels, and in-app updates remain future decisions based on real release cadence.

### RabiPC speech endpoint and local models

- Added the standalone local-only `rabi-speech` plugin and RabiPC Speech Service page. TTS and ASR are top-level tabs below Rabi Persona; only Routes with an explicitly enabled speech endpoint subscribe to resident ASR, and normal API calls never enter an Agent.
- TTS now covers ONNX-VITS, GPT-SoVITS, Qwen3-TTS 0.6B/1.7B, IndexTTS2, and CosyVoice3. ASR covers faster-whisper tiny/small/large-v3-turbo, Qwen3-ASR 0.6B/1.7B, SenseVoiceSmall, and FireRedASR2-AED. Active providers use installed local models or loopback workers only; cloud speech APIs are absent from the active runtime.
- `GET /v1/models` returns installation/availability state, a request schema, required/optional parameters, and examples for all 13 models. The provider contract remains extensible, while remote requests cannot download models, load code, or change the allowlist.
- TTS supports direct Rabi persona-name calls, persona-owned voice/cache data, multiple voices, and one host-wide FIFO across Routes, sessions, Agents, personas, and models. Resident ASR supports a real audio device, pre-roll, separate record/transcribe thresholds, adaptive noise, silence segmentation, restart restore, and subscription-based broadcast to Route speech endpoints.

### RabiLink, public boundary, and legacy migration

- RabiLink is the Manager-owned system transport. One generic application token proxies model discovery, TTS, and ASR while RabiSpeech remains loopback-only; public microphone start/stop paths are not allowlisted.
- OumuQ and FenneNote are end-of-maintenance archives. Their TTS routing, persona voices, resident transcription, and threshold controls move to RabiSpeech and the RabiPC speech endpoint; active providers no longer depend on either legacy project or paid cloud APIs.
- Rabi speech Skills now target RabiSpeech and `data/roles/<RoleId>/voice/`. Wiki evidence extraction is limited to voice, emotion, delivery, dialogue examples, and indexes, while `persona.md` remains read-only.

### Downloads, performance report, and Windows runtimes

- Added per-model download guidance and isolated-runtime installers. CUDA/cuDNN DLLs live in plugin-private dependencies and affect only the service process search path rather than the system PATH.
- The performance report covers tested/recommended hardware, model size, cold start/warm-up, warm requests, capability limits, three bar charts for TTS latency, ASR latency, and ASR character accuracy, plus exact dialogue samples. Public cold/warm and Relay-reconnect timings are reported separately.
- WebGUI build, configuration checks, 203 RabiRoute tests, and 16 RabiSpeech tests passed. Runtime WAV files, models, logs, tokens, real reference audio, private paths, and machine configuration remain ignored.

## 0.1.11 - 2026-07-17

### RibiWebGUI product user guide

- Renamed the WebGUI footer entry from Project Docs to User Guide. `/#/docs` no longer treats the developer function map as default product help and now renders the manually maintained Chinese and English Markdown under `docs/user-guide/`.
- Organized the guide around first delivery, interface state, message adapters, handlers, persona rules, operations, safety, and support: nine topics and 18 Markdown files including the landing page. Fifteen placeholders specify the exact future screenshot and callouts.
- Added multi-token full-text search, an on-page outline, locale-aware page selection, Markdown internal links, and shareable `?page=` deep links. Architecture, schemas, APIs, and the function map remain deeper developer material.
- Corrected the public capability boundary against the current UI: Log Diagnostics has manual triggers but no Delivery replay control. Replay remains available through the Manager API and ledger. Updated both READMEs, documentation indexes, capability pages, function maps, and code architecture.
- Updated the public Rabi example's WebGUI plan and recent memory with the new user-guide boundary, and recorded sanitized real screenshots as follow-up work.
- The full build, all 197 automated tests, and configuration validation pass. Browser acceptance covers full-text search, internal links, invalid deep-link fallback, locale switching, and overflow-free layouts at 1600px and 390px widths.
- This changes the WebGUI documentation entry and public guidance only. Route schemas, routing, handler delivery, and Outbox behavior are unchanged, with no runtime migration required.

### README brand story and onboarding path

- Restored the brand-first hierarchy in both README languages with “Let Agents connect everything around us.” as the core slogan, grounded by signals from chat, voice, devices, and time. “RabiRoute does not own the Agent. It owns the context and the gates.” now summarizes the architecture boundary.
- Reordered the README as a product landing page: highlights, the shortest Quick Start, message flow, current capabilities, and deeper documentation. The standalone maintainer-grant framing is gone, while maturity, Outbox, Codex Desktop ownership, and no-hidden-fallback facts remain explicit.
- Updated the public example Rabi and local runtime Rabi product-boundary memory to distinguish the vision slogan from the gateway, routing, and action-gate boundary, so later approval-oriented edits do not erase the project story.
- This change updates public documentation and Rabi project context only. Runtime code, configuration schemas, startup flows, and local runtime data behavior are unchanged; no migration is required.

### MIT open-source license

- Added the standard MIT `LICENSE` at the repository root with `Copyright (c) 2026 vb2250158`, explicitly allowing use, copying, modification, merging, publication, distribution, sublicensing, and sale of software copies under the standard warranty disclaimer.
- Added matching MIT badges and license links to both README languages, and declared `license: MIT` in `package.json` and `package-lock.json`; the license text remains the single source of truth.
- This change affects public licensing and package metadata only. It does not change runtime code, configuration schemas, startup flows, or local `data/`, so no runtime configuration migration is required.

### Three documented RabiLink glasses routes

- Added “Three glasses routes” to RibiWebGUI Project Docs, comparing the native Lingzhu agent, AIUI, and native Android app at the same level through a capability-ownership architecture and a horizontal table covering host, entry, wake/ASR/TTS/HUD/lifecycle/Agent ownership, overall freedom, release cost, fit, and maturity.
- Clarified that all three routes share RabiLink Relay, RabiRoute, the unified conversation ledger, the PC Agent, and the Outbox safety gate. Current guidance uses AIUI as the primary custom experience, the native Lingzhu agent as a lightweight compatibility entry, and the app as the deep-device and independent-lifecycle branch.
- Added reviewed Chinese and English route-selection guides to the documentation index. This change affects documentation and presentation only; Relay, Route, Agent, and device protocols are unchanged.
- Updated the public example Rabi active plan and recent memory with the three routes, capability ownership, the freedom gradient, and the shared-backend boundary so later Agents do not mistake the historical phone-app design for the only main path.

### Six-view tray role-panel layout

- The PySide6 floating panel now exposes Chat, Current, Plans, Recent Memory, Archived, and Diagnostics as first-level navigation destinations instead of hiding the last three in the overflow menu.
- The header removes repeated status text and consistently shows the selected role, Manager/Gateway state, and current Route. The left sidebar remains Route-only; directory actions, manual triggers, refresh, and sidebar collapse remain secondary overflow actions.
- Tray colors and component styling now align with RibiWebGUI's `RabiLight` theme: mist-blue backgrounds, white cards, deep navy text, teal interaction states, 8px radii, and light borders, with complete button, input, menu, focus, and scrollbar states.
- Current is explicitly grouped into in-progress plans and recent memory, while Diagnostics uses a read-only status table. The composer still appears only in Chat, and the plan/memory sources of truth and read-only boundary are unchanged.
- Trigger keywords now use progressive disclosure: collapsed cards keep one responsive line, reveal more complete keywords as width grows, and mark any hidden remainder with `……`; expanded cards reveal the full keyword set.
- Expanded plans now use a clear action-summary layout with Current Step and Next Action side by side. The reader accepts optional source `steps`; when real steps exist it shows completed counts, a progress bar, status-aware rows, and Reveal All, while plans without steps never receive inferred progress.
- Added Qt layout regression coverage for the six primary views, composer visibility, Current grouping, the Diagnostics table, and overflow-menu boundaries.

### Runtime Chinese/English switching in RibiWebGUI

- Added a top-bar `中 / EN` menu. `ribiwebgui/src/i18n/index.ts` is the single locale owner, stores the browser preference under `rabiroute:webgui:locale`, and keeps `<html lang>` synchronized. Locale is a UI preference and is never written to Route, role, or Manager configuration.
- Added manually reviewed English copy, dynamic-status rules, and a DOM localizer for navigation, Console, Message Adapters, Persona, Logs & Diagnostics, Quick Setup, and related dialogs. `data-no-i18n`, code blocks, input bodies, and editable content are skipped; Route/persona IDs, rule names, templates, regexes, task names, paths, tokens, logs, and runtime data stay verbatim.
- User Guide selects the Chinese or English Markdown under `docs/user-guide/` for the active locale and renders it with `marked`, avoiding a third page-content source.
- Added five pure translation tests. The WebGUI production build passes with 626 transformed modules. Browser acceptance covered locale switching, Chinese restoration, Quick Setup, rule editing, public message-adapter settings, and a 700px narrow layout against isolated example data.

### Bilingual open-source docs and examples

- Added manually maintained Chinese/English counterparts and top-level language links across README, architecture, configuration, getting started, troubleshooting, message adapters, RabiLink, AIUI, Android SDK, example personas, and archive guides.
- The English User Guide renders `docs/user-guide/*_en.md` directly instead of creating a third documentation source. Agent runtime semantics, personas, and skills are not mechanically translated.
- The public Rabi example plan and recent memory now record WebGUI locale switching, the tray `RabiLight` theme, and structured expanded plans without including runtime `data/`, real accounts, tokens, logs, or machine-private paths.

## 0.1.10 - 2026-07-16

### Codex first delivery and personality initialization stability

- Newly created Codex Desktop tasks will wait for a limited time before the first real message appears in the Desktop read-only index with the same task ID; a short delay in the index will no longer be misjudged as the task does not exist, and tasks with the same name will not be re-created as a result. After the wait is completed, the real message is still delivered to the task owner only through Desktop IPC.
- Added "Automatic initialization session" to the routing configuration page: first reuse and save transaction parsing or idempotent creation, and persist "visible name + complete task ID + workspace", and then deliver the role file, memory, plan and required reading context to the same Desktop task through the role panel and formal AgentPacket chain. If the save fails, no delivery will be performed. If the initial delivery fails, only the saved task ID will be retried.
- Added a special acceptance contract for Codex Desktop, and added the name and ID rebinding, on-demand scanning, unique owner, no fallback and `127.0.0.1:4510` independent life cycle into Agent creation Skill and project-level Agent access control. RabiRoute does not write `CODEX_APP_SERVER_WS_URL`, does not listen for 4510, and does not close or restart Desktop for delivery.
- Regression covers new task index delay, initialization save/delivery sequence and save failure negative examples; all 195 tests, configuration checks, Codex contract checks, backend builds and 607 module WebGUI production builds passed. In the local Desktop real-machine smoke test, existing session delivery and personality initialization both returned `202`, the message was visible in the bound task, and the number of tasks remained unchanged.

## 0.1.9 - 2026-07-16

### NapCat Group file outbound and controlled build product delivery

- NapCat Outbox's local group file no longer relies on the ordinary message `file` segment, uniformly checks `messageAdapterPolicies.napcat.allowedFileRoots` and then calls OneBot `upload_group_file`, supporting the delivery of large files such as APK.
- After the file is uploaded successfully, you can continue to send the reference text; if the description text fails, the result will still retain the fact that "the file has been uploaded" to avoid repeated uploading of large packages during automatic retries. Added `sentFileName` and optional `sentFileId` to the returned results, and the outbound audit record file size and real path.
- Agent can send local group files through unified Outbox request; runtime routing is open on demand `file` output and configure build product whitelist. Only after the actual API returns success can the file be declared as sent, preventing the processor from directly rejecting delivery due to old text permission assumptions.

### Example Rabi full plan efficiency inspection

- The general "One Plan, One Session Task Continuous Tracking" Skill adds forced efficiency invariants: when the plan is not finalized and there is no effective blocking, the bound session task must be in the starting or running state; heartbeat must enumerate all plans and immediately continue or resume all tasks that can be advanced but are idle, failed, or `systemError`.
- Blocking no longer allows writing just "wait". It is necessary to record the evidence, the person in charge who can relieve the blockage, issues to be confirmed, contact results, review time and actions after the blockage is relieved; take the initiative to find the person in charge for confirmation when the blockage is first discovered, and continue to follow up or escalate if no conclusion is reached by the time limit.
- Example Rabi personality and heartbeat template synchronization requires that "the number of advanceable but idle plans is 0" is met at the end of the inspection. During the runtime, the personality can copy the same Skill and perform confirmation by the person in charge through its own authorized message channel.

### RabiLink Glasses Cloud Log

- Relay adds the `POST /api/rabilink/devices/logs` batch entry for application token authentication, and the `GET /manage/api/device-logs` query entry for account session authentication.
- A new "Glasses Cloud Log" has been added to the management console, which can be filtered by device, source, level and keywords, and displays application versions, modes and sessions.
- Logs are written to `data/rabilink-relay/device-logs/<accountId>.jsonl` by account, supporting stable client ID idempotence, retention upper limit and client/server dual desensitization.
- RabiLink AIUI `1.0.17` Added a new non-blocking offline log queue: retain up to 500 entries for 7 days, and re-transmit 20 entries in each batch after being connected to the Internet; the page is persisted first when exiting, without waiting for the network.
- Cloud logs only include running status, errors, and security console summaries; ASR original text, configuration requirements, Agent replies, tokens, and passwords are not uploaded. Normal AIUI does not have permission to read the system global logcat. System-level logs require future privileged device bridge access to the same entrance.
- Added log storage, authentication, account isolation, desensitization, deduplication and AIUI upload regression testing.

### Codex automatic session parsing and complete list- The Codex drop-down of RibiWebGUI is changed to read all unarchived Desktop tasks, and the first 100 items are no longer fixed, and front-end string comparison is no longer used to hide tasks under UNC, mapped disks or extended paths; the interface still only displays the task name and the last session time, and does not display the internal ID.
- Added unified `resolve` entry: accurate binding of valid IDs; automatic search of illegal/invalid IDs by name and normalized cwd; automatic rebinding of unique matches, empty tasks created with zero matches, multiple returned candidates with the same name for user selection. Neither the user nor the AI ​​needs to manually change the UUID.
- When the old configuration mistakenly writes route names such as `RabiLink` into `codexThreadId`, it will automatically move back to `codexThreadName` at the configuration read boundary; invalid IDs will no longer block name resolution at runtime.
- Windows working directory comparison of uniformly normalized drive letters, UNC, and `\\?\UNC`, while preserving failed shutdown when exact ID exists but cwd conflicts.
- The main routing page and quick configuration share the backend resolver, and creation/ambiguity errors are no longer swallowed silently; `offset` paging is added to the thread bridge list, and documents and Agent access Skills are synchronized to record this historical lesson.
- The native complete package has been rebuilt and installed; the backend is consistent with the WebGUI product, and the running scan verification can read 837 Desktop tasks.

## 0.1.8 - 2026-07-15

### Codex Desktop single task owner (final fix)

> This section overrides all older Codex Desktop IPC, app-server fallback and shared 4510 history below this file; older entries are only used to explain version evolution and do not represent current behavior.

- Real messages from the native `codex` adapter are only delivered to the target task owner of Codex/ChatGPT Desktop through Desktop IPC; the messages, run status, and results appear immediately in the desktop task, inheriting the task's own model, tools, sandbox, and approvals.
- Desktop is a required host for native routing. Fails explicitly when the target task cannot be loaded or IPC is unavailable, does not start the isolated app-server, does not connect to the share 4510, and does not have a hidden fallback.
- Removed the Manager's global ownership of `127.0.0.1:4510`, and the desktop configuration entry that persistently writes to `CODEX_APP_SERVER_WS_URL`; legacy environment overrides will not be passed into the short-lived metadata process.
- Route configuration with internal `codexThreadId` as source of truth. The RibiWebGUI drop-down displays "task name + last session time" but hides the ID; when directly entering a name that does not exist, an empty task is first created, and then the Desktop owner receives the first real message and retains the user name.
- The project-locked app-server can only temporarily create and name empty tasks, and does not receive real prompts or perform turns. The old isolated stdio and shared 4510 scenarios are kept in the archive and marked as failed scenarios.
- Added Desktop IPC owner, deeplink wakeup, precise task ID, working directory verification, no fallback and title preservation regression tests.

### Public example: All plan-plan-session tasks

- Example Rabi has added a new general "One Plan, One Session Task Continuous Tracking" Skill, and its scope of application has been expanded from bugs/problems to all plans such as travel planning, research, design, implementation, writing, troubleshooting, etc.
- Once the plan is created, it is necessary to locate or create a formal session task; read the plan, complete task history and binding memory before each round of processing, synchronize write-back and read-back verification after each round, and only stop tracking when the plan enters the final state of completion, cancellation, invalidation or formal replacement.
- Xinghai Architect's ten-minute group takeover, project approval and deterministic closed-loop scripts are converged into the business adaptation layer: the group takeover is only responsible for observation, public claim and duplication prevention, and the universal plan life cycle is unified and reused as an example Skill.

### QQ source citation and Xinghai group chat readability

- When the Agent replies to the NapCat group chat through the normal reply interface, as long as the sources `messageId` and `replyToSource=true` are provided at the same time, Outbox will automatically generate a real OneBot reference reply; both strings and message segment arrays are supported, and existing reply segments will not be added repeatedly.
- The group chat protocol of Xinghai Constructors has been tightened to "one message only corresponds to one session task": claims, plans, approvals, implementations and QA verifications always refer to the original question, and the module and core phenomenon are clearly stated in the first line of the text.
- Heartbeat can only send a maximum of 1-3 messages with real status changes at a time; it is forbidden to continuously send internal reporting techniques such as "I found it out, plan A, can it be changed like this" without leaving the source.

### Codex mission continuation and investigation authority- Xinghai Task Management Skill adds an unclosed task promotion cycle: heartbeat gives priority to reading the true status of existing tasks, active does not interrupt, idle/failed/blocked continues to the next step, and continues to advance until plan approval, implementation, verification or explicit termination.
- Before creating or continuing a task, you must read the current task history and related old tasks, and inject key conclusions, rejected plans, and unfinished actions into subsequent prompts to avoid repeated investigations of tasks by only looking at the latest news.
- RabiRoute The create/send of Agent thread bridge is changed to `workspace-write` by default; Windows sandbox supports using `danger-full-access` to restore the original task when `CreateProcessAsUserW failed: 1312` appears. Operation permissions are separated from business approval, and only investigation is still allowed before approval.

### NapCat Merge forwarding records

- NapCat adapter adds QQ merge forwarding parsing: identify structured `forward` message segments and `CQ:forward`, and query internal chat records through OneBot `get_forward_msg`.
- The outer original message continues to be saved as an audit fact; the expanded time, sender, text, and image, video, voice, and file tags enter `rawMessage` and structured `forwardedMessages`, which can be read directly by historical search, recent context, and Agent.
- If the query fails, the message will not be lost, only `forward_message_resolve_error` will be recorded; if the query succeeds, the forwarding ID and number of nodes will be recorded. A maximum of 100 nodes are reserved for a single forwarding packet, and the rendered text will be explicitly truncated if it is too long.

### Agent Codex official thread bridge

- Manager adds a native `POST /api/agent/threads` interface to provide four formal thread operations of `list`, `read`, `create`, `send` for background Agents that lack the `codex_app__*` connector tool.
- Thread listing and reads use Codex Desktop task state as the read-only source of truth. `create` uses the metadata process only to bootstrap an empty task; both the initial real prompt and later `send` calls go to the target task owner through Desktop IPC.
- Thread creation and renewal are only allowed to use the current RabiRoute configured Codex workspace to prevent the Agent from starting tasks in any directory through the interface; when creating, the security boundary of "only doing investigations and solutions without authorization" is fixed and injected.
- Creating a thread will return `threadId`, source and `initialTurnStatus`; even if the initial turn fails, the created thread can be retained and retried with `send` to avoid repeated creation.
- The one-question-one-thread rule of Xinghai Builder can call the same Manager thread bridge when the connector tool is not injected; this is a call entry replacement, not a second execution runtime or delivery fallback.

### Heartbeat Busy Protection

- A new `heartbeatSkipWhenAgentBusy` switch is added to the route; after enabling it, when the Codex session is still active/in-progress, this heartbeat record will be `skipped/agent_busy` and will no longer be stacked and delivered to the same session.
- Busy judgment is combined with the latest turn final state of Desktop IPC active tasks and Desktop rollout; it can still avoid stacking heartbeats on the working target task when the process has just started or missed the status change.
- RibiWebGUI's "Message Adapter → Scheduled Trigger" and quick configuration add the "Skip heartbeat when session is working" check option; ordinary group chats, private chats and other message types are not affected.
- Supplement configuration normalization and heartbeat busyness judgment tests, and synchronize configuration documents and project function maps.

### NapCat One-click recovery (2026-07-15)- The routing page converges "Open/Auto-Start" to "Open NapCat": with one click, check the existing session, start the binding instance, use the existing quick login, wait for QQ / OneBot to be ready, and automatically repair the HTTP / WebSocket configuration when the account is logged in but the connection does not take effect.
- No longer restart or log in again when the account is online and the account matches; the health check continues to remain read-only, and side effects of startup, login, or configuration repair will only be triggered after the user explicitly clicks on it.
- Verification codes, new device confirmation, code scanning, and the same account being occupied by other windows are not automatically bypassed; the interface only opens the authenticated WebUI of the correct instance and gives a single-step prompt to the user.
- Added automatic and quick login to OneBot-ready management side regression test, covering binding account selection, WebUI authentication and final health status.
- The remote WebGUI coverage audit of RabiLink AIUI will explicitly list the action interface as a prohibited agent to prevent the glasses configuration interface from bypassing the local user click trigger NapCat startup, login or repair.

### Planning and memory writing specifications

- A new single line `focus` topic field is added to plans, recent memories and accumulated memories; new entries must be filled in explicitly. A plan only advances one goal, and a memory only records one fact, preference, conclusion or problem.
- Added global default and personality level `knowledgeLimits`, which performs back-end hard verification on title, topic, body/steps, source summary, keyword length, number of keywords, and total number of text characters; `400` is returned if the limit is exceeded, and no longer silently truncates.
- Added `GET /api/roles/:roleId/knowledge-validation` for auditing old files and manual changes; GameDailyRabi uses a tighter schedule of 1800, memorizes a total character limit of 1500, and splits strips by single topic in a heartbeat.
- Corrected the role knowledge routing priority, `memory/recent`, `memory/consolidated` and other specific resources are matched before the general `memory/:id`; added interface regression, recent memory reading and writing will no longer be misinterpreted as ID query.
- The daily game steward personality has been written into the single-game queue, authoritative evidence, artificial takeover, lightning simulator, natural resources and Blighted City exclusion rules; independent routing is changed to `8798` to avoid conflicts with existing character ports.

### ChatGPT desktop / Codex integration boundary

- RabiRoute remains stable adapter id `codex`: OpenAI is the provider, Codex is the agent/runtime, Desktop IPC is the transport, Codex/ChatGPT Desktop is the task owner, and the specific GPT version is the target task's own model.
- The official delivery of this machine only passes Desktop IPC; the Desktop is not started, the target task cannot be loaded, or the IPC contract fails to close, the user environment is not rewritten, and the backup execution runtime is not started.
- Fixed the thread to use the complete `threadId` as the identity and continue to verify the working directory; the thread name and last session time are only used for user selection to avoid mistaken delivery to historical threads with the same name.

### Models and safe defaults

- Native Route does not override models, tools, sandboxes or approvals; these capabilities are all inherited from the target Desktop task. Compatible fields `agentModel` / `sandbox` must not make another set of task settings.
- Desktop task approval and tool authorization are still handled by the Desktop owner; RabiRoute does not emulate, relax, or replace these capabilities through a secondary runtime.
- Codex runtime approval is independent of RabiRoute Outbox / Action Gate. Approval of Agent execution does not mean that QQ, documents, devices or external APIs have obtained outgoing permissions.

### Runtime and state reliability- Native Route only scans Desktop installations with Desktop IPC ready status, task discovery comes from Desktop status library, real messages go through Desktop owner start/steer.
- Project root-locked `@openai/codex` only serves empty task metadata bootstrap; standalone Remote Agent bridge owns and locks its own unattended stdio runtime on the remote device, neither is allowed to take over the local Desktop.
- The Remote Agent's stdio client preserves concurrent initialization gates, request timeouts, connection close cleanup, and fail-closed server requests; this boundary does not apply to the native Desktop Route.
- Agent status reporting adds gateway process generation and monotonic sequence; Manager only accepts the status of the current process and is updated sequentially, and clears the old status when starting, stopping, and exiting to prevent old asynchronous results from overwriting the new status.
- Codex scans provide Desktop task candidates; the actual identity is confirmed and persisted with the full `codexThreadId` in the Desktop state and the normalized working directory.

### Remote Agent bridge

- The independent bridge is upgraded to the protocol v3 bidirectional HMAC-SHA256 challenge, and the well-known default password is removed; when not configured, a high-entropy temporary password is generated every time it is started, and the Manager strictly verifies the protocol version, challenge, server proof, and device id.
- Both the remote working directory and the return file first pass `realpath` and are verified by allowing the root/current task cwd to prevent junction or symlink from crossing the boundary; the default file synchronization limit is 10 MiB for a single file and 25 MiB for a single task. The Codex defaults to `workspaceWrite` and the network is prohibited.
- Tasks with the same thread target are serialized to the terminal; there is a limited wait when returning to the active turn, and independent threads are created if they cannot be reused safely. `turn/completed` directly extracts the final `agentMessage` return, failure, interruption, unknown status, system error and app-server exit all fail to close, and no longer relies on network callback to end the task.
- Callback and app-server terminal event deduplication; path attachment only allows current task cwd. Optional `REMOTE_AGENT_PUBLIC_CONTROL_URL` only accepts `ws://` / `wss://` addresses with no credentials, no query/fragment, and fixed control path.

### Documentation and Troubleshooting

- README, configuration, architecture, code map, function map, Agent access skills and troubleshooting documents are unified into the "Desktop single task owner, no execution fallback" caliber.
- Troubleshooting portal checks if Desktop is running, IPC is ready, full task ID, working directory and delivery records; fixes with fixed port or user-level `CODEX_APP_SERVER_WS_URL` are prohibited.
- Old unawakened Desktop IPC, isolated stdio and shared 4510 implementations are moved into archives with failure reasons; the live runtime, API and frontend only accept the canonical adapter id `codex`.

### RabiLink AIUI Craft Delivery Chain- RabiLink AIUI Changed from conversational page tool to immersive application entrance, removed unconsumed `description/schema`; the page was changed to 480×352 single surface navigation, Relay state is separated from credential editing, left and right keys switch surfaces, and up and down keys retain vertical scrolling.
- Fixed the vertical stacking caused by the implicit flex main axis in Ink, all horizontal containers are explicitly declared `flex-direction: row`; the maximum height of the theme is separated from the real 352px surface, and the first screen Relay state is no longer cropped in the real Ink rendering.
- `pages/home/index.ink` is now the single maintained page source. Craft staging and local AIX packaging generate the traditional four-file page through the same pipeline and use esbuild to inline local `utils`, so Craft no longer has to resolve relative modules.
- Local AIX root completion `AGENTS.md`, `.aixignore` and automatically generated UUID `VERSION`; added official Ink 0.14 browser run smoke test with official AIX WASM reader Check the package to prevent "Node check passed but Craft module loading failed" from appearing again.

### RabiLink AIUI Active intelligent closed loop (2026-07-14)- The connection dialogue is changed to record-first observation: Glasses ASR only writes unified `rabilink-conversation.jsonl`, and does not interrupt the Codex sentence by sentence; the fixed thread is automatically reviewed when it is idle, the touchpad click can start the review immediately or steer the current turn, and the cycle reflection will also recheck the user goals and unfinished items when there is no new transcription.
- Codex, timers and planners can be written to active downlink without `taskId` at any time through the Rabi output safety gate; Relay outbox is decoupled from the task life cycle and retained for 48 hours by default. AIUI reads the backlog on the first connection, continues to consume according to the cursor and broadcasts in native TTS order.
- User observation, Agent downlink and review control events are written to the same timeline; they are mechanically divided by date or six-hour slot, and no summary is generated. Cross-process locks, atomic index replacement, and orphaned volume recovery ensure no records are missed when Manager/Gateway is used concurrently with Codex offline across volumes.
- The configuration assistant uses the same page AIUI native `SpeechRecognition` and `LanguageModel`. The model can only call the existing RabiLink/WebGUI configuration interface through the whitelist toolcall; after the TTS is completed, the next round of configuration ASR is resumed, and the outer Lingzhu agent can still pass in strict `intent`.
- The confirmed root cause of "Configuration Assistant stopped after saying a word" in Locating Real Glasses: Official `speechSynthesis` is currently not committed to the utterance life cycle event, and the old page is waiting for `onend`, causing the state to be unable to be released; AIUI 1.0.14 uses the document-defined `enqueue` instead. mode, and use a bounded text duration watchdog to ensure that the ASR state machine continues to advance.
- "Switch to connection dialog" in configuration mode is changed to be processed first by the configuration ASR state machine, no longer waiting for `LanguageModel` understanding; the regression test also asserts that this control statement will not create a model prompt.
- Three Playwright/Chrome Ink tests explicitly allow ephemeral ports assigned by the operating system to avoid `ERR_UNSAFE_PORT` false failures when randomly assigned to the browser's safe port list.
- The persistent TTS queue increases the upper limit of 3 automatic attempts for a single item; bad messages are retained for retry but moved out of the queue, subsequent active messages are no longer permanently blocked, and failed items can be recovered by clicking on the touchpad of the connection dialogue.
- The page will no longer persist the injected token; old plaintext tokens and cursor/TTS storage keys containing first and last fragments will be migrated to stable fingerprints without credential fragments. Offline observation, cursor and to-be-broadcasted TTS are isolated by fingerprint, and switching tokens will not cause misinformation or mis-broadcasting across accounts.
- The review of cursors and running evidence is further tightened: the cursor is atomically replaced with temporary files in the same directory and can be recovered from a damaged state; the running proof only accepts the current version, within 20 minutes, and the combination of startup and Relay/configuration activities of the same page session, and old packages and isolated historical events are no longer misjudged as the success of the current real machine.
- AIX reuses a UUID with the same batch of Craft staging/installation manifests and verifies them file by file; device readiness only accepts CXR evidence within 10 minutes or current direct connection to ADB, and historical power reports no longer pretend to be current glasses connections. Final 1.0.14 still awaits user authorization upload, review, phone addition and real glasses ASR/TTS/touchpad verification.
- Added desensitized `examples/data/route/RabiLink` + `roles/RabiActive` paired templates, and completed the complete sample package readability and port conflict regression; only enable `main`, RabiLink, voice, Xiaoai and enterprise WeChat templates after the first copy sample is configured and then explicitly enabled.
- WebGUI quickly started to fill in the necessary step of "enable PC RabiLink Route", making it clear that the global connection only allows PC to be online before Route decided to unify the ledger, fix the Codex thread and RabiActive personality; use Vue Router for internal jumps, and no longer jump back to the server root path under the remote prefix.
- Cloudflare Worker CORS added AIUI Bearer `Authorization` and mobile target switching `PATCH`; public network and Worker smoke test added no pre-task active delivery, stable `deliveryId` retry deduplication and summing `stream=1` Only consumption verification.
- Added optional `rabilinkRecordFirstSources`: FenneNote or named webhook resident transcribers can use stable message identity into the same RabiLink JSONL as idle reviewerThe callbacks with the same message ID, or the same production-side timestamp and body will be deduplicated and will not create Codex turn sentence by sentence; they will be left blank by default to avoid mistaking the PC microphone for background recording on the glasses.
- The local AIUI acceptance matrix has been expanded to 20 items, and a new resident transliteration record-first item has been added; webhook retries with production-side timestamps but no explicit message IDs also use stable observation identities to deduplicate. live E2E and `goal-evidence` share a list of key implementation files. The report is bound to the release version, AIX SHA256, implementation summary and default 60-minute aging. Reports generated by old deployments or old code will be clearly marked as `stale-live-e2e` and will no longer pretend to be current active intelligent closed loops.### RabiLink PC Global Connection

- `data/Config.json.rabiLinkRelay.enabled` is now an explicit global switch instead of being inferred from the presence of a URL and token. Legacy configuration without the field is migrated using the previous inference rule.
- Manager adds a new resident Relay runtime: immediately registers the PC and acts as a proxy for the remote RibiWebGUI after the global switch is turned on, and no longer requires a certain `rabilink` route to be started first.
- The "Rabi instance" of RibiWebGUI adds an immediately effective "Connect to Server" switch and connection status; when the credentials are incomplete, it refuses to open and retains the original status.
- The route-level RabiLink worker continues to be responsible for receiving message tasks and returning Agent replies; remote WebGUI requests are uniformly received by the Manager to avoid multiple routes competing for the same request.

## 0.1.7 - 2026-07-09

### Active Intelligence General Outline

- Added the proactive-intelligence design note, organizing goals, device responsibilities, event types, intent understanding, action levels, memory systems, mobile apps, local agents, privacy, security, and MVP scenarios into one system overview.
- The document makes it clear that the core of active intelligence is not question answering or single device capabilities, but continuous perception, multi-device context fusion, low-intrusion active decision-making and local Agent execution closed loop.
- Supplement the L0-L5 action level, active behavior scoring model and high-risk operation confirmation boundary to provide a unified product judgment caliber for subsequent RabiLink, mobile app, glasses HUD, behavior log and memory management implementation.

### RabiLink Native active intelligent design

- Added `docs/rabilink-glasses-app-design.md`, converging the next stage of RabiLink into mobile phone resident recording bridge, Relay/local Agent connector, mobile phone configuration console and `Rabi Glass` low-interference HUD.
- The document clarifies that the first version does not rely on the native ASR/TTS of the glasses: the main link first uses mobile phone recording, VAD sentence segmentation, mobile phone ASR, Relay task, PC Rabi worker, RabiRoute `rabilink` route and global downlink messages.
- Retain Rokid/Lingzhu official assistant and existing testing capabilities as compatibility and troubleshooting paths, and store the test entrance as `RabiLink Lab` to prevent the test bench from continuing to occupy the main process of ordinary users.
- Supplement the privacy boundary of resident awareness: explicit opening, continuous status prompts, original audio/pictures not saved for a long time by default, and saving, uploading, delivering, retrying and clearing are designed to be visible and controllable.

### RabiLink AIUI Implementation Progress (2026-07-13)

- Added AIUI example on the glasses side, the product mode converges to "Connection Dialog" and "Configuration Assistant"; the connection dialog uses the glasses' native ASR/TTS, the configuration assistant is normalized by the Rokid native Agent intent, and the page no longer maintains assistant tasks or private ASRs.
- Added `/rokid/rabilink/input` input event and `/rokid/rabilink/messages?stream=1` continuous downward contract; glasses do not hold worker taskId, and ordinary Agent replies and active messages without previous tasks share the application-level ordered queue.
- RabiRoute `/api/agent/replies` supports `targetType=rabilink`, `proactive=true`, and appends active messages to Relay `/worker/messages` through the route output policy; the Manager will pass the actual route/global Relay configuration to the publisher.
- AIUI 1.0.5 has passed source code audit, real HTTP Relay integration, Ink operation, AIX package inspection and 18/18 local acceptance; upload, review, mobile phone synchronization and real glasses ASR/touchpad/active broadcast still need to be independently accepted when the device is available.
- AIUI The page tool no longer sets `token` as required before calling: when `rabilinkToken` is not bound, the HUD is first rendered and displayed waiting for connection. After binding, only variable references are still allowed; finally, the AIX audit will reject the old package, and the real Ink smoke test completely omits the token by default field to override the first time the scene is opened.

## 0.1.6 - 2026-07-08

### RibiWebGUI UI/UX- The quick configuration pop-up window complements the loading during saving, the saving failure prompt and the display of blocking reasons to avoid silent closing or no feedback when saving fails.
- The log diagnosis page puts the culture in the manual trigger area and directly displays the results after the trigger succeeds or fails, making it easier to continue viewing the latest logs from the same page.
- The personality message template rule page adds in-place prompts for routing type wide matching, regular, heartbeat plan and empty template description to help discover high-risk rules before saving.
- NapCat The "Open WebUI" of the QQ instance card will give priority to using the WebUI login Token read by the Manager to open the login address with the token, avoiding the need to manually enter the token when entering NapCat from the Rabi entrance.

### Project Function Manual and Agent Context

- Added `docs/project-function-map.md` and the RibiWebGUI `/#/docs` search page. They index each function's source of truth, consumers, activation point, side effects, code entry, and design boundary for feature work, troubleshooting, and Agent handoff.
- Added `docs/persona-route-workbench-plan.md` to clarify that the personality page should be transformed into a "rule preview and diagnosis workbench for bound routes" instead of a multi-personality smart hit or duplicate routing configuration page.
- `personaConfig.json` Added `recentMessageLimit`, AgentPacket will be configured with the latest message summary according to route/persona; the default is 10, set to 0 to turn it off, and additionally configure the read and write and packet injection tests.
- RabiLink adapter is detached as an independent module, and the Relay worker and local replies query are separated from the general webhook adapter, retaining the general entry responsibilities of webhook/FenneNote/XiaoAi.
- Codex delivery link adds visibility guarantee for Windows Codex App: new listening thread, long-unloaded thread resume, Desktop IPC delivery and app-server fallback will try to start/focus `Codex.exe`, and write the result to the `lastCodexAppVisibility*` diagnostic field.

### Windows desktop startup and full package boundaries

- Windows launcher, tray frozen mode and packaging scripts will check whether the backend `dist/manager.js` and `ribiwebgui/dist` are missing or expired, and automatically build them according to the scenario.
- `docs/windows-launcher-and-packaging.md` is now the source of truth for Windows startup and packaging. It clarifies that `RabiRoute-Desktop.exe` is the entry for the complete desktop application, not a self-contained single-file package.
- The packaging script will output `RabiRoute-Desktop.new.exe` when it cannot overwrite the running `RabiRoute-Desktop.exe` to avoid the build result from directly failing or misleading users.

### RabiLink Server Console and Remote PC WebGUI- The Relay management entrance is unified as `/manage`. After logging in, enter the "RabiLink Server Console"; the same server supports multiple accounts, and each browser session only maintains one current login account. The applications, tokens, PC Rabi connection records and session status between accounts are isolated from each other.
- The server console displays the PC Rabi instances connected under the current account and provides an "Open PC WebGUI" entry. `/manage/<account>/<RabiGUID>/#/routes` loads the server-hosted RibiWebGUI static frontend and forwards reads and writes through the Relay worker to that PC's local Manager.
- Relay now provides a WebGUI request queue, worker claim/response APIs, HTML/JavaScript/CSS path-prefix rewriting, and configurable body-size and wait limits. The server does not keep a copy of PC configuration; the PC Manager remains the source of truth.
- Application tokens continue to display previews in the console card by default, but the "Copy token" button after login will copy the full token at any time and is no longer limited to a single display window after creation or regeneration.
- Relay tightens the application token master-slave relationship: the old public token no longer participates in RabiLink task authentication. The glasses task must be bound to the Rabi PC currently selected by the application; an error is returned directly when the PC is not selected, the bound PC does not exist, or is offline, and no target tasks will be created that will be claimed by multiple PCs.
- Added `AGENT_TOKEN` OpenAPI public/template import version: the publisher token is not written at the plug-in level, `submitRabiLinkTask` uses body `token`, `getRabiLinkMessages` uses query `token`, and is bound to the respective agent tool parameters RabiLink application token.
- RabiLinkMessage The plug-in description supplements the GitHub instructions link and points to the RabiRoute icon in OpenAPI `info.x-logo` to facilitate the supplement of the introduction and icon after the public plug-in is imported.
- The server console has added a "recent log" card isolated by account: recording plug-in submission, downstream polling, PC Rabi receipt/reply, remote WebGUI request and other desensitized summaries to facilitate confirmation of whether the message reaches the server without exposing the complete token.
- The Relay worker will carry its own PC identity when sending back ordinary message tasks and remote WebGUI responses. The server only accepts the PC Rabi return packet selected by the current application to avoid data cross-talk between multiple PCs under the same account or different accounts.
- The Cloudflare Worker agent no longer supports injecting public forwarding tokens; public/multi-account modes must pass in their respective RabiLink application tokens through plug-in authentication or agent tool parameters, and the test script also uses `RABILINK_RELAY_APP_TOKEN`.
- Relay server no longer reads the old `RABILINK_RELAY_TOKEN`, and the deployment script no longer accepts the old public token parameter; PC workers officially use `RABILINK_RELAY_APP_TOKEN`, the console and mobile terminals no longer automatically select the first PC Rabi, and an error will be clearly returned when the target is not bound.
- The old `/admin` console entry is removed from the Relay server and Caddy deployment configurations, and the official entry only remains `/manage`; the `/webgui` subpath of the remote PC WebGUI is still redirected to the new path as a declared compatible entry.
- RabiLink The worker startup environment is changed to issue `RABILINK_RELAY_APP_TOKEN`, and `npm run relay:rabilink:legacy:check` is added to prevent the old public token, old `/admin` entry and automatic selection of PC logic from being reflowed.
- The runtime configuration field naming is changed to `rabiLinkRelayAppToken`, and the old route-level `rabiLinkRelayToken` is only read as a migration-compatible field; the route fallback name is also changed from legacy to route-level fallback to avoid mistakenly returning to the old semantics in subsequent implementations.
- The old mobile phone App Webhook / WebSocket access solution is clearly marked as a historical document; RabiLink quick configuration, project function map and document homepage are all changed to point to the current Relay main link to avoid subsequent implementation from the old mobile phone bridge solution.
- `npm run relay:rabilink:legacy:check` extended to documentation and WebGUI help entries, preventing old mobile webhook documentation, old "RabiLink direct" naming, or old help links from becoming current implementation entries again.
- `npm run relay:rabilink:legacy:check` Continue to add account isolation guards and fullBureau legacy scan: Console state, log API, application additions, deletions, and remote WebGUI target resolution must be filtered according to the application collection of the current account; old public tokens, old `/admin`, old mobile phone bridge API, automatic PC selection, and old naming can only appear in the history/migration locations of the explicit whitelist.
- The deployment script uploads `ribiwebgui/dist` and the required static assets so the server can host the remote PC WebGUI independently. The old `/manage/<account>/<RabiGUID>/webgui/...` path remains a compatibility entry.

### Mobile APK binding to RabiLink

- Android RabiLink SDK adds server mobile state, PC list, remote Manager configuration, Route list and Codex binding reading and writing capabilities.
- The mobile phone sample APK is adjusted to the main process of "Connect to server -> Select PC Rabi -> Select Route -> Select Codex workspace/session -> Save binding", and LAN scanning is downgraded to a backup diagnostic entrance.
- The default server address of the public example uses the `https://rabi.example.com` placeholder to avoid writing the real service domain name into the submittable source code.

### Rokid Glasses Test APK

- The glasses side test APK is renamed to `Rabi Glass Test`, and uses a pure black background to achieve Rokid optical transparency to avoid the Android translucent window from revealing the launcher or the residue of the glasses main menu.
- The glasses HUD is condensed into a single-line operation bar at the bottom: send text, ping, status, diagnosis, register offline and clear offline. Focus is maintained by an explicit ring index, and the selection is enlarged and centered, no longer falling on the post or title.
- The touchpad/direction key interaction is changed to a "previous/next/confirm" three-action model: sliding only switches the focus once when you let go, and repeated key/touch events will be deduplicated to avoid skipping two buttons with one swipe.
- Before starting the glasses CustomApp, it will try to close the old CustomView, and the Activity uses the stable startup mode and hides the system bar to reduce repeated startups and overlay residues.

### Local verification

- `npm run build` passed.
- `node --check scripts/rabilink-relay-server.mjs` passed.
- `:app:assembleDebug` passed, the mobile phone APK was successfully installed, and the glasses APK was successfully installed after retrying and the CustomApp was started.
- `ar-glasses-gui-design` skill verification passed.
- Online Relay has been deployed and verified that `/health` and `/manage` are accessible, and the console page has been updated with "copy complete token at any time" logic.

## 0.1.5 - 2026-07-07

### NapCat WebUI connection maintenance

- The QQ instance card of RibiWebGUI is changed to the active action of "Open WebUI": before opening, the discovered NapCat instance will be automatically added to the configuration, the instance will be enabled, the port and login information will be completed, and the OneBot HTTP/WS configuration will be written when it can be repaired.
- NapCat health check supplements the diagnosis that the WebUI is reachable but does not read the QQ login status, prompting the user to first complete the QR code scan or front-end login in the NapCat WebUI; RabiRoute only maintains the connection configuration and does not replace the NapCat/QQ login.
- The WebGUI build target is adjusted to `esnext`, which retains the current front-end syntax output and avoids incorrect downgrading of modern syntax during the build phase.
- `.gitignore` Add root directory `.venv-tray/` to prevent native tray packaging virtual environments from entering submission candidates.

### RabiLink Relay direct connection- RabiLink The main link is adjusted from "mobile phone bridge transfer" to "computer side RabiLink worker directly connected to the public network Relay": Rokid/Lingzhu plug-in submits the task to Relay, and the PC where Rabi is located directly receives the task and delivers it to the current RabiRoute/Codex Route and write incremental replies back to Relay.
- Relay server adds server side `/admin` WebGUI: supports first-time account registration, account and password login, creation/start/stop/delete RabiLink application, regeneration of independent `rbl_...` application token; the complete token is only displayed once when creating or regenerating.
- The Relay task queue is identified and isolated by application token. Rokid/Lingzhu plug-in, computer-side worker, task message query and global downlink message list can only access the tasks of the corresponding application; the old `RABILINK_RELAY_TOKEN` was only reserved as a compatible global token at that time, and has been abandoned from RabiLink task authentication since 0.1.6.
- WebGUI's `rabilink` endpoint adds Relay address, token, device name, collection wait, and reply idle-timeout settings. The token is saved in private local `data/route/<config-name>/adapterConfig.json` and is no longer written to the public example.
- The formal interfaces of Relay workers are unified into `/worker/tasks`, `/worker/tasks/<taskId>/messages`, `/worker/tasks/<taskId>/finish`, and no longer rely on `/phone/tasks`.
- Rokid/Lingzhu side continues to use global downlink `/rokid/rabilink/messages` to pull messages: no taskId is required, pull it one sentence at a time, each message has its own taskId, until the PC worker finish ends this round.

## 0.1.4 - 2026-07-06

This update merges the RabiLink mobile bridge, Rokid/Lingzhu public network relay, Android probe engineering and delivery compensation capabilities into the public engineering structure of RabiRoute, and cleans up the old `android-band-probe` / `vela-band-probe` example naming.

### RabiLink bridges with Rokid- Added `rabilink` message side configuration: support `/rabilink` inbound, independent `rabilink` route kind, `rabilink-voice-transcripts.jsonl` record, RabiLink dedicated outbox reply file and WebGUI quick configuration, no longer confuse mobile bridge messages as ordinary `voice_transcript`.
- Added RabiLink Relay service script, deployment script and Rokid OpenAPI example, which are used to transfer Rokid/Lingzhu Cloud plug-in to mobile phone RabiLink via public network relay, and then send it to computer RabiRoute/Codex.
- Rokid/Lingzhu plug-in public OpenAPI is changed to continue to pull downlink messages through the global `/rokid/rabilink/messages`, and the glasses end is no longer required to press `taskId` to pull; each downlink message comes with `taskId`, and the glasses end should be pulled to say one sentence until Rabi/Codex The side is completed and then finished by the mobile phone bridge.
- The default long polling waiting time of the Relay server is uniformly adjusted to 60 seconds, covering Rokid request waiting, task messages pulling, global downlink message pulling and mobile phone bridge picking tasks, reducing frequent empty polling on the glasses side.
- Mobile phone bridge finish will wake up Rokid global downlink long polling even if it does not come with the final text, to prevent the glasses end from continuing to display thinking when "it has ended but there is no new sentence".
- Added a dedicated OpenAPI for "Import Tool" on the Rizon plug-in details page: `data/rabilink-relay/rokid-rabilink-tools-import.CURRENT.openapi.json`; it only imports `submitRabiLinkTask` and `getRabiLinkMessages` to avoid the old taskId debugging tool from affecting formal agent polling.
- Added the preferred Postman Collection for "Import Tool" on the Rizon plug-in details page: `data/rabilink-relay/rokid-rabilink-tools-import.CURRENT.postman.json`; used to bypass the occasional URL prefix conversion misjudgment when importing the Rizon OpenAPI tool. The Postman tool import is changed to a complete HTTPS URL, no longer using the `{{base_url}}` variable, and providing a URL import entry through `/rokid/rabilink/tools.postman.json`.
- Added Android RabiLink SDK and `examples/android-rabi-link-probe/` test projects to uniformly carry Xiaomi Health, Rokid, RabiRoute manager discovery and relay bridge probes.
- RabiLink webhook adds a new `/rabilink/replies` read-only packet return interface. The Android mobile phone bridge reads the Codex/RabiRoute reply from the callback service to avoid relying on only binding the local Manager port in a LAN environment.
- Android RabiLink probe enhances resident bridge status display, bridge log echo and scan button status; LAN scanning and public network Relay bridge operation are independent of each other. Repeated clicks will be disabled during scanning but the running bridge will not be blocked.
- Added `examples/rabi-link-vela-probe/`, replacing the old Vela bracelet probe naming.

### Delivery Compensation and Desktop Reliability

- Codex Desktop IPC adds wakeup, app-server fallback and delayed retry logging when encountering `no-client-found` to reduce message loss when the target thread is not loaded.
- Forwarding adds delivery replay ledger, route delivery result log and manager replay API to facilitate replaying failed or missed delivery messages from the WebGUI/diagnosis.
- The Windows tray startup script supports locating Node from environment variables, project directories or workspace `tools`, and avoids accidentally killing Qt tray parent and child processes.
- Added health/message-adapter watchdog startup script and tray icon packaging configuration.

### Public security- RabiLink relay, Rokid OpenAPI, Android probe default values ​​have been desensitized to placeholder domain names, empty tokens or sample paths.
- The active RabiLink OpenAPI import is now a runtime file under `data/rabilink-relay/` and is ignored by Git. The repository keeps only sanitized examples under `examples/rabilink-relay/`, preventing real domains, server addresses, or token-related runtime configuration from being published.
- `.gitignore` Add root directory `.tmp/`, `out/`, `reports/` and tray exe backup exclusions to avoid submitting native run output.
- Public example Rabi persona adds RabiLink bridge boundary memory; native Rabi run memory also records synchronously but does not commit.

### Local verification

- `npm test` passed, 86 tests covering paths such as RabiLink outbound, delivery replay, Codex IPC fallback, route configuration, NapCat/WeCom, memory and role skills.
- `npm run build:backend` passed.
- `npm run relay:rabilink:openapi:check`, `npm run relay:rabilink:worker:check`, `node --check scripts/rabilink-relay-server.mjs` and `git diff --cached --check` pass.
- RabiLink OpenAPI cleaned up and ran again `npm run relay:rabilink:openapi:check`, `node --check scripts/rabilink-relay-server.mjs`, PowerShell deployment script parsing and `git diff --check`, all passed.
- RabiLink After the tool import is changed to the Postman Collection preferred, run `npm run relay:rabilink:openapi:check`, `node --check scripts/check-rabilink-openapi.mjs`, skill quick validate and `git diff --check` again, all pass; `git diff --check` only prompts the workspace CRLF newline conversion.
- The local Relay smoke verification passes: submit the task, write/finish on the mobile phone side, and pull the Rokid end from the global message queue to the downstream message with `taskId`; the second task will not reread the historical messages of the first task.

## 2026-07-06

This update puts the RabiRoute dedicated GitHub pull/submit check skill into the warehouse, making it easier for agents on other computers to directly reuse the same set of collaboration rules.

### Agent collaboration

- Added `skills/rabi-github-pull/` to record how to check the local status, read the update log, backup the runtime configuration before pulling, and upgrade the local configuration according to `examples/data/` and migration instructions.
- Added `skills/rabi-github-submit/` to document how to check changes before committing, update the project log, synchronize Rabi local/public example context, and avoid committing runtime private data.
- The description documents of `rabi-github-pull` and `rabi-github-submit` retain the original pull, migration, desensitization, submission and push rules to facilitate direct reading and reuse in the Chinese collaboration environment.
- The README directory structure supplements the two GitHub collaboration skill entrances to facilitate discovery after cloning the repository in the new environment.

### Local verification

- `git diff --check` Passed.

## 2026-07-04

This update adds Xiaomi Band/Xiaomi Health Data Probe handover data, making it easier to continue to verify "whether the Android APK can pull the complete heart rate list" on another computer.

### Xiaomi bracelet probe- Added Android test APK project `examples/android-rabi-link-probe/`, used to detect BLE, Health Connect, Xiaomi Health local Provider and Xiaomi Health Cloud SDK/OAuth data link.
- Android probe supports Xiaomi Health Cloud default heart rate type pulling, full SDK data type deep scanning, paging/sharding pulling, raw HTTP recording, automatic saving ZIP, sharing ZIP, completion notification and diagnosis summary.
- Added Vela fast application probe project `examples/rabi-link-vela-probe/`, which is used to verify the basic capabilities and interconnect communication boundaries of wearable end fast applications.
- Added handover document `docs/xiaomi-band-heart-rate-probe-handoff.md`, recording current conclusions, build commands, mobile phone independent test process, ADB test process, ZIP parsing method and blocking points.
- Updated `.gitignore` to exclude Android/Vela build products, logs, decompilation output, node_modules, APK/RPK and native heart rate results package.

### Current verification status

- Ordinary APK direct reading of Xiaomi Health Provider is still subject to permission restrictions; `heartrate/recent` only proves that it can read the latest heart rate.
- Health Connect currently does not read the data written by Xiaomi Health.
- The full heart rate list of Xiaomi Health Cloud still lacks the `mi-health-cloud-*.zip` evidence package exported by the real mobile phone, which has not yet been certified.

### Local verification

- `examples/android-rabi-link-probe/scripts/Export-RabiLinkProbeApk.ps1 -Build` Passed, debug APK generated.
- `examples/android-rabi-link-probe/scripts/Convert-MiHealthCloudJsonToMarkdown.ps1` Verified raw dataSource / dataPoint parsing with mock ZIP.
- `adb devices -l` is continuously empty on the original machine, and the actual machine verification needs to be continued on the new computer.

## 2026-06-30

This update adds the Enterprise WeChat/WeCom intelligent robot message terminal, allowing RabiRoute to access group chat messages through the Enterprise WeChat WebSocket long connection, and send them back to the original Enterprise WeChat group chat through the unified outbox.

### Enterprise WeChat messaging terminal

- Added `wecom` message adapter, `wecom_chat` pipeline preset and `wecom_message` route kind; enterprise WeChat messages will be written to `wecom-messages.jsonl`, and then enter forwarding, RouteDecision and AgentPacket.
- Added `src/plugins/io.rabiroute.endpoint.wecom/src/wecom.ts` SDK packaging to centrally handle enterprise WeChat intelligent robot connection, text/Markdown sending, media uploading and sending, and error normalization.
- `/api/agent/replies` supports postback to enterprise WeChat group chat according to `replyContextJson` or explicit `adapterType: "wecom"`, and adheres to the output switch and payload type restrictions of `messageAdapterPolicies.wecom`.
- Manager and RabiWebGUI add new enterprise WeChat configuration, status scanning, message log and adapter log views; WeCom does not declare the local ingress port.
- Added `docs/wecom-integration.md` and `examples/data/route/wecom/adapterConfig.json`, public examples only use placeholder Bot ID, secret and local path.

### Local verification

- `npm test` Overrides WeCom pipeline, gateway config model and outbox return paths.
- `npm run build:backend` passed.
- `git diff --check` Passed, Windows workspace CRLF prompt only.

## 2026-06-18

This update adds a searchable Skill Library to the Rabi character context, so that the skills in the character directory can be recalled as lightly as plans and memories.

### Character skill library- Added `skills/*.md` convention to the role directory; each skill uses Markdown body and frontmatter, including `id`, `title`, `summary`, `keywords`, `updatedAt` and `status`.
- `roleKnowledge` will read skill meta-information and incorporate `role_skill` into the same set of lightweight recall and pre-processing confirmation processes in planning/memory.
- AgentPacket injects `id + title + summary + GET path` for available and matched skills, but not the skill body by default.
- Manager adds new read-only interfaces `GET /api/roles/:roleId/skills` and `GET /api/roles/:roleId/skills/:skillId`; the list returns meta information, and a single query returns the complete text.
- Added companion response, RabiRoute description and configuration troubleshooting three example skills to the public Rabi example, and updated the Agent interface and context injection documentation.

### Local verification

- `npm run test` Passed, covering the paths of skill meta-information reading, skill recall, and AgentPacket not injecting skill text.
- `npm run build:backend` passed.

## 2026-06-18

This update adds file transfer capabilities to the remote Agent, allowing the host to send files along with the task, and the remote end can also bring product files back to the local machine.

### Remote Agent File Transfer

- `/api/remote-agent/tasks` supports `filePaths`, `files` and `attachments`; the manager will read the content of the local file and send it to the remote bridge through the authenticated WebSocket control channel along with the task.
- The remote bridge will save the task file to the remote runtime inbox directory, and list the file name, size, sha256 and actual path in the remote Codex task prompt.
- Remote callback supports `artifactPath`, `logPath` and `files[].path`; bridge will read the content of the remote local file and send it back to the manager.
- Manager will save the returned file to `data/remote-agent-files/<taskId>/`, and record the local save path, size and sha256 in the task event `savedFiles`.
- File transfers have no size limit by default; if you need to protect a specific deployment, you can set the limit explicitly via `REMOTE_AGENT_FILE_SINGLE_LIMIT_BYTES` and `REMOTE_AGENT_FILE_TOTAL_LIMIT_BYTES`.
- The Bridge control port will verify that `127.0.0.1:<port>/health` is indeed returned to itself; if the local loopback is occupied by the old service, the port will be automatically postponed to prevent the remote Codex callback from hitting the old process.

### Local verification

- `node --check plugin-adapters/remote-agent-rabiroute/index.mjs` Passed.
- `node --import tsx --test src/messageEndpoints/remoteAgentManager.test.ts` passed.
- `npm run build:backend` passed.
- Started the native bridge through the Rabi Manager API, scanned connections, posted messages and files to the Codex session in the project root, and successfully returned `result.txt` containing intact non-ASCII text.

## 0.1.3 - 2026-06-18

This update corrects the NapCat WebUI port probing and health check backfill behavior, and upgrades the project version from `0.1.2` to `0.1.3`.

### NapCat Health Check

- NapCat The health check request will carry the gateway id and instance id, so that the manager can accurately backfill the detection results to the corresponding instance.
- Manager will read the actual port in NapCat `webui.json` and try to correct it to the actual port of the local machine when the configured WebUI address is unreachable.
- Health scans and single health checks will write the corrected WebUI address back to the adapter configuration, and explain the automatic correction results in the response diagnostics.
- RabiWebGUI will give priority to the corrected WebUI URL returned by the backend to prevent the frontend from continuing to save expired ports.

### Codex thread discovery- Codex App will traverse the threads with the same name and select the first readable thread to reduce the misjudgment of duplicate threads when the latest thread with the same name is unreadable.
- Desktop IPC fallback calls revert to normal app-server delivery, with the Codex App itself handling readable thread selection.

### Version and Verification

- The project version number is synchronized to `0.1.3`, covering `package.json` and `package-lock.json`.
- `npm test` passed.
- `npm run build` passed.
- `git diff --check` Passed, Windows workspace CRLF prompt only.

## 2026-06-18

This update fixes the issue where the remote Agent occasionally encounters `Remote Agent connection timed out` when multiple network cards, VPNs, or LAN address announcements are inconsistent.

### Remote Agent control connection

- After Rabi manager scans the remote bridge, it will give priority to using the actual source IP of the UDP discovery response to splice the WebSocket control address, instead of fully trusting the host self-reported by the bridge.
- The remote bridge control port still comes from the real port in the discovery response; the process of automatic port deferral and the GUI eliminating the need to manually fill in the port remains unchanged.
- Added a new regression test to cover the control URL generation when "bridge self-reported address and actual source address are different", reducing the probability of successful scan but connect timeout in a multi-network card environment.

### Local verification

- `npm test` passed, 62 tests covering remote Agent password handshake, control URL generation, task attribution, NapCat startup plan, configuration migration, message return, plan/memory recall and gateway config model and other paths.
- `npm run build:backend` Passed.

## 2026-06-17

This update adjusts the remote Agent to the unattended mode of "RabiGUI master scan and connect", and no longer requires the remote plug-in package to configure the manager address or token.

### Remote Agent master connection

- `plugin-adapters/remote-agent-rabiroute` Zero-configuration startup: default password `123456`, control port automatically finds available ports starting from `8797`, UDP discovery automatically selects available ports from `8798-8818` range.
- Rabi manager adds `/api/remote-agent/scan`, `/api/remote-agent/connect` and `/api/remote-agent/disconnect`, and RabiGUI scans the LAN remote bridge, enters the password to connect and remembers the password.
- The remote Agent password is passed through the WebSocket first packet handshake, and URL query is no longer included; the task result still verifies the device ownership, and the local Codex callback only accepts local requests from the remote machine.
- The remote Agent message panel of RabiGUI has been changed to "Scan LAN -> Select device -> Enter password -> Connect" and does not provide port input; port occupation is automatically handled by bridge and manager scanning.

### NapCat Start reliability

- NapCat Automatic startup will recognize the outer shell launcher, give priority to the inner `launcher-user.bat`, and fill in the `-q` quick login parameter if there is a botUserId.
- The startup and restart interface will wait for OneBot `/get_status` or WebUI to be reachable before returning results. When timeout occurs, diagnostic information will be brought back to RabiGUI.
- Added NapCat launch plan unit test, covering outer shell redirection and existing quick login parameter retention.

### Local verification

- `node --check plugin-adapters/remote-agent-rabiroute/index.mjs` passed.
- `npm run build:backend` Passed.
- `node --import tsx --test src/messageEndpoints/remoteAgentManager.test.ts` Passed.
- `node --import tsx --test src/messageEndpoints/napcatManager.test.ts` Passed.
- `npm test` passed, 61 tests cover the remote Agent password handshake, NapCat startup plan, task attribution, configuration migration, message return, plan/memory recall and gateway config model and other paths.
- `npm run webgui:build` passed.

## 0.1.2 - 2026-06-16This update corrects the fallback behavior of Codex Desktop IPC when no desktop client accepts fixed threads, and upgrades the project version from `0.1.1` to `0.1.2`.

### Codex Delivery

- Desktop IPC allows the app-server fallback to be used when encountering `no-client-found`, so that delivery can continue even when there is an existing bound thread and no desktop client.
- App-server fallback can force the creation of a new thread when an unreadable duplicate thread with the same name is clearly encountered to avoid unreadable duplicate threads blocking necessary delivery.
- Clear `lastNotificationError` and `lastNotificationErrorAt` to empty strings after successful delivery to ensure that the status file does not retain stale error values.

### Testing and Versioning

- Added `src/codexDesktopIpc.test.ts` to override the default behavior of allowing fallback and environment variables to turn off fallback.
- The project version number is synchronized to `0.1.2`, covering `package.json` and `package-lock.json`.
- `npm test` passed.
- `npm run build:backend` passed.
- `git diff --check` Passed, Windows workspace CRLF prompt only.

## 0.1.1 - 2026-06-16

This update completes Codex delivery, manual trigger execution context and XiaoAI bridge default port, and upgrades the project version from `0.1.0` to `0.1.1`.

### Codex delivery and trigger context

- The Windows tray will URL-encode the gateway id before manually triggering the manager API to prevent special characters from damaging the `/gateways/:id/manual-trigger` path.
- Codex App / Desktop IPC Delivery uniformly uses explicit model selection functions and no longer reads the native Codex configuration file as an implicit default.
- When Codex App finds a thread with the same name but the current channel is unreadable, it will refuse to automatically create a duplicate thread to avoid spreading messages to multiple listening threads with the same name.
- Codex Desktop IPC allows app-server fallback by default, but will give priority to refreshing the discovered listening threads to avoid automatic creation when there are already threads.

### Agent Packet and XiaoAI

- Manual triggering and heartbeat events inject execution requirements, reminding the handler to execute in the current Codex session and output visible results.
- When `plan-*` is referenced in the manual trigger template, the active/archived plan summary in the role directory will be read and the specified plan content will be injected.
- XiaoAI bridge default port is adjusted from `8798` to `8799`, and the local speaker direct playback branch in the current configuration is removed.

### Version and Verification

- The project version number is synchronized to `0.1.1`, covering `package.json` and `package-lock.json`.
- `npm test` Passed, 56 tests covering forwarding, configuration warehouse, Agent packet, heartbeat schedules, route identity and gateway config model.
- `npm run build:backend` Passed.
- `py -m py_compile desktop/tray-task-window/rabiroute_tray/manager_client.py` Passed.
- `git diff --check` Passed, Windows workspace CRLF prompt only.

## 2026-06-16

This update fixes the startup and discovery self-healing capabilities of the remote Agent bridge, preventing the remote device from registering until the manager is ready and discovery happens to get the correct network card address.

### Remote Agent connection reliability- `plugin-adapters/remote-agent-rabiroute` Upgrade to `0.1.1`: The bridge will save the selected manager, continue LAN discovery in the background, retreat and reconnect after disconnection, and keep running when the manager is not found for the first time and wait for subsequent online.
- Bridge discovery now simultaneously detects general broadcasts and directed broadcasts for each network card, reducing the probability of discovery failures caused by cross-network card, ZeroTier/Tailscale or router broadcast policies.
- Manager's Remote Agent discovery supports `REMOTE_AGENT_PUBLIC_HOST` / `GATEWAY_MANAGER_PUBLIC_HOST` explicit advertisement addresses; when not set will bypass WSL, TAP, vEthernet and link-local addresses in favor of real LAN/VPN addresses.

### Local verification

- `node --check plugin-adapters/remote-agent-rabiroute/index.mjs` passed.
- `npm run build:backend` passed.
- `node --import tsx --test src/messageEndpoints/remoteAgentManager.test.ts` Passed.
- `npm test` Passed, 58 tests cover remote Agent task ownership, configuration migration, message return, plan/memory recall and gateway config model and other paths.

## 2026-06-11

This update continues to push the multi-processor boundary of RabiRoute to "local personality scheduling remote Agent device", while tightening the plan/memory context injection and configuration migration links.

### Remote Agent and Multiprocessor

- Added `remoteAgent` message terminal type and independent `plugin-adapters/remote-agent-rabiroute` bridge; the remote machine only needs to run the bridge, and the local personality delivers the task through the RabiRoute API. The remote result is returned and then injected into the local personality thread.
- Manager adds remote Agent device discovery, task delivery and task event interfaces, and displays online remote devices, default device/cwd/thread settings and connection entries on the WebGUI routing configuration page.
- The Remote Agent REST portal now requires `REMOTE_AGENT_TOKEN` for non-native requests. The task event will also verify that the event source device must match the device to which the task belongs to avoid forging task completion results in the same network segment.
- Agent packet injects the remote device API, default device and task delivery example when `remoteAgent` is enabled, but still requires the remote Agent not to directly reply to QQ. As a result, it returns to the local personality and then uses the normal reply/Action Gate.

### Planning, Memory and Configuration

- Plan/memory recall is upgraded to `[Pre-action context check]`: use only ID, title, and `keywords` for lightweight scoring, inject the required GET path into the Agent, and do not insert the full body directly.
- Refresh `viewedAt` when recent memory and precipitated memory enter the must-read confirmation queue to reduce the probability of premature precipitation of memories that are still in use.
- Gateway Configuration read and write further splits adapter configuration and persona rules, adds configuration migration assistance, retains route historical data and merges old rules into `personaConfig.json`.
- Route identity and path resolution are centralized into shared helpers to avoid route/config/persona path escape and old runtime id caliber drift.

### WebGUI, Tray and Packaging

- RibiWebGUI supplements remote Agent message side configuration, route miss/delivery status display, built-in rolePanel rule protection and read-only status optimization.
- Windows tray packaging supplements the application identity and version information files. The tray entry continues to reuse the manager API and does not submit the generated exe.

### Local verification

- `npm test` Passed, 56 tests covering forwarding, remote agent task event ownership verification, configuration warehouse migration, plan/memory recall, route identity and gateway config model.
- `npm run build:backend` Passed.
- `npm run build` Passed; Vite still prompts static asset runtime resolution and large chunk warnings.
- `git diff --check` Passed, Windows workspace CRLF prompt only.

## 2026-06-10This update continues to consolidate RabiRoute into the scheduling layer of "message portal + role panel + returnable Agent": the Codex adapter name is unified to `codex`, the role panel becomes a built-in local message terminal, and timed triggering supports rule-level schedules. NapCat multi-instance status and port ownership are more diagnosable, and public Rabi Sample synchronization plan/memory knowledge package.

### Routing, Agent and Backhaul

- Agent adapter types are uniformly migrated from `codexDesktop` / `codexApp` to `codex`, old configurations are automatically upgraded when reading and saving, and Codex Desktop IPC is still the default verified delivery channel.
- Added `rolePanel` message terminal and `role_panel_message` routing type. The tray character panel can deliver local chat messages to the Agent bound to the current route, and write Agent replies back to the character panel timeline.
- Agent reply postbacks can locate routes based on clear QQ group/private chat targets or original message logs; NapCat outbound policies are simplified to `outputEnabled` and `supportedOutputs`, and the old `outputMode`, whitelist, and pipeline filter fields are no longer sent as new versions.
- Manager adds a new Agent running status reporting interface, and Copilot CLI and Marvis status are reported to the Manager process instead, reducing misjudgments caused by reading stale state files.

### Timing trigger, NapCat and configuration

- Heartbeat scheduled triggering supports the configuration of each notification rule `schedules`, including interval triggering, interval triggering within a time window, daily fixed time and one-time triggering; trigger records will be marked with route/rule/schedule.
- Gateway Added NapCat to the configuration model for master instance resolution, master instance field synchronization and port ownership collection. Automatic port allocation will avoid occupation by manager, WS, HTTP, Webhook, etc.
- NapCat health check adds `online` / `good` judgments for OneBot `get_status` and supports restarting a single NapCat instance from the WebGUI request.
- When deleting the route configuration, only the corresponding `adapterConfig.json` will be removed, and the historical JSONL records in the route directory will be retained.

### WebGUI, Tray and Examples

- RibiWebGUI displays the role panel as a fixed built-in portal, supplementing route deletion, NapCat restart, offline status display, dirty configuration protection and heartbeat schedule editing/migration portals.
- The Windows tray window has been upgraded from a read-only plan/memory board to a role panel: select routes on the left, the main area displays chat, plans and memories, and supports sending text and file attachments.
- Public examples of Rabi personality completion plan index, archive directory, multiple precipitated memories and recent memories, using desensitized content to illustrate product boundaries, configuration sources, message links, action safety gates, routing types, WebGUI/tray positioning and open source release hygiene.
- README, configuration documents, Agent interface documents and pipeline documents are synchronized to use `codex`, new version of message side strategy and role panel/postback semantics.

### Migration instructions

- `agentAdapters: ["codexDesktop"]` or `["codexApp"]` in old configurations are automatically upgraded to `["codex"]`.
- `outputMode`, `allowedGroups`, `allowedUsers`, `allowBroadcast`, `enabledPipelines`, `disabledPipelines` in old `messageAdapterPolicies` Field is ignored; use `outputEnabled` and `supportedOutputs` when control sending is required.
- The old heartbeat global interval will still be used as a compatible schedule; the new version recommends maintaining `schedules` on the heartbeat notification rule.

### Local verification- `npm test` Passed, covering Agent adapter, configuration warehouse, outbox postback, memory reach, routing decisions, Agent packet, heartbeat schedules and gateway config model.
- `npm run check:config` passed; the missing local route configuration was skipped according to script rules, and the runtime and public example persona configuration verification passed.
- `npm run build` passed, completing TypeScript compilation, WebGUI `vue-tsc` and Vite production build; Vite only prompts static resource runtime analysis and large chunk warnings.
- `git diff --check` Passed.
- The desensitization scan covers public source code, documents, examples and change logs. The hit items are field names, security reminders or placeholder examples. No real tokens, cookies, passwords, local user paths or runtime private chat contents were found.

## 2026-06-08

This supplement includes data format migration instructions in the README, Windows tray exe packaging boundaries, and adds plan/memory context, Agent return interface, multiple NapCat instances, and document and code organization after manager split to facilitate local packaging verification after upgrading from the old runtime `data/` to the new version of the configuration structure.

### Documentation

- README adds "Current Data Format" to clarify the responsibility boundaries of `data/route/<configName>/adapterConfig.json` and `data/roles/<RoleId>/personaConfig.json`.
- README adds old file migration relationships: `routeConfig.json` moves to `adapterConfig.json`, `roleMessageConfig.json` moves to `personaConfig.json`.
- README clarifies that `data/gateways.json` and `data/roles/<RoleId>/routes.json` are no longer used as new moderator configuration entries.
- README adds Windows exe packaging command and runtime boundary: `RabiRoute-Desktop.exe` only packages the PySide6 tray entry, and does not build in Node.js, manager/WebGUI build products or runtime `data/`.
- README document index supplements plan/memory, Agent interface and code architecture entry.
- Added `docs/plan-and-memory-model.md`, `docs/rabi-agent-interfaces.md` and `docs/agent-context-injection.md` to account for character planning, recent memory, sunk memory, context injection and Agent postback boundaries.
- Added `docs/code-architecture.md` to sort out the modification entrances for the backend entrance, message main link, routing module, manager control plane, WebGUI, tray window and plug-in directory.
- The local absolute paths in public sample documents are uniformly replaced with placeholder paths to avoid submitting private workspace paths.

### Routing, Agent and Context

- `forwarding.ts` calls the route decision and agent packet constructs of `src/routing/` instead, reducing the coupling of rule matching, template assembly and context injection in the main link.
- Added a new plan and memory reading layer, which injects lightweight plans/recent memory indexes into the Agent by default, and performs lightweight recall of current messages through keywords.
- Added Agent normal reply return interface boundary, the reply is first returned to RabiRoute, and then the outbox decides to send, draft or block based on the pipeline, source log and policy.
- Example Rabi personality supplement `plans/` and `memory/` expose the structure, showing the data form of plans, recent memories, precipitated memories and memory organization runs.

### Manager and message terminal

- Manager unpacks the configuration repository, runtime registry, scan control, role context routing, control plane routing and stateful payloads from a single large file.
- NapCat/OneBot configuration is changed to a multi-instance model, and each instance independently saves the WS port, HTTP address, WebUI address, token, startup command and working directory.
- Added NapCat manager auxiliary logic to support WebUI token reading, OneBot network configuration check/repair, HTTP health, WebUI login and controlled exit.
- WebGUI routing configuration page synchronization supports multiple NapCat instances, instance scanning, WebUI token backfill, Agent session scanning and more complete pipeline/policy configuration.

### Desktop task window- The tray task window uses the plan/memory model to read the role context, and completes the current plan, short-term/long-term view, recent/precipitated memory, task list and running status display.
- Windows launcher and tray lifecycle control continue to maintain manager ownership boundaries: only the manager owned by this launcher is closed.

### Test

- Added `npm test` script.
- Added Node test coverage for route decision, gateway config model and manager config repository.

### Local verification

- `npm test` Passed, covering route decision, agent packet, gateway config model and manager config repository.
- The local runtime `data/` has been generated in the new format `adapterConfig.json` and `personaConfig.json`, the old files are retained for rollback reference.
- `npm run check:config` passed.
- `npm run build` passed.
- `scripts/build-desktop-exe.ps1 -SkipNodeBuild` Passed, local `RabiRoute-Desktop.exe` has been generated.
- The new version of manager has been restarted, and `http://127.0.0.1:8790/meta` is working normally.

## 2026-06-07

This update further expands RabiRoute from a single QQ/Codex routing to a multi-entry and multi-processing framework of "context routing + action security gate", and completes the Windows desktop entrance, Xiaoai speaker bridge research, Pipeline preset and RibiWebGUI substantial reconstruction.

### Routing and Pipeline

- Added `pipelinePreset` / `pipeline` configuration, built-in three types of output intentions: `qq_chat`, `voice_chat`, `webhook_task`.
- Added input, output, TTS, reflow control and manual trigger related fields to template variables.
- Added `manual_trigger` to the routing type, which supports the manager API to actively trigger specified rules.
- Webhook voice events add device ID, device name, region and session information.
- The default template for voice transcription has been changed to allow entry into the outgoing process when authorization is sufficient to avoid treating voice transcripts as read-only input.

### Agent and output adaptation

- Agent adapter extends to `copilotCli`, `marvis` and `astrbot`.
- Copilot CLI supports configurable binaries, working directories, parameters and timeouts.
- Marvis adapter supports opening desktop, copying prompt words and handover via URL/desktop portal.
- AstrBot adapter uses environment variables to log in and cache short-term tokens, without submitting real passwords or tokens.
- Manager adds Agent scanning, Copilot installation/login/status query, FenneNote playback/reply forwarding and graceful shutdown API.

### RibiWebGUI

- WebGUI page changed to console, message adapter, Rabi personality, log diagnostics and routing directory guidance.
- The routing configuration page is restructured into a more complete message entry, Agent, Pipeline, template rules and manual trigger configuration interface.
- Overview page enhances running status, connection diagnosis, quick actions and routing selection.
- The personality template page enhances template variables, rule editing and personality configuration display.
- Enhanced diagnostic information and manager status display on the run log page.
- The overall style has been updated to improve the scannability and mobile layout of dense configuration interfaces.

### Windows Desktop Portal

- Added and unified Windows startup entry to `Start-RabiRoute-Desktop.bat`.
- Added PySide6/Qt tray task panel, which read-only displays the current task, short-term/long-term plan, short-term/long-term memory, task list and running status.
- The tray panel reads status through the manager API and can request graceful shutdown when the launcher has the manager life cycle.
- The desktop layer maintains cross-platform boundaries: Qt panel, manager client, task repository, role context repository and life cycle control remain reusable, Windows only provides the first launcher.

### Xiaoai and external devices- Added `plugin-adapters/xiaoai-rabiroute`, providing XiaoAI transcript bridge and speak placeholder.
- Added `examples/data/route/xiaoai/adapterConfig.json` and related `personaConfig` fragments.
- Added Xiaoai interception routing, LX06 flashing checklist, infrared remote control gateway research and Home Assistant/BroadLink selection instructions.
- This time, the local `open-xiaoai` vendor checkout will not be submitted, only RabiRoute's own bridging code and documentation will be submitted.

### Documentation, Examples and Release Hygiene

- README updates project boundaries to make clear RabiRoute saves migratable context, routing decisions, action safety gates and observable records.
- Added `docs/pipeline-presets.md`, Windows launcher/packaging documentation, WebGUI build skill and RabiRoute build skill.
- Example `.env.example` Add Copilot/Marvis adaptation configuration placeholder.
- `.gitignore` Add Python virtual environment, cache, logs and local vendor checkout ignore rules.
- The local absolute path has been cleaned before publishing, and only the placeholder path, localhost example and environment variable name are retained in the public content.

### Verify

- `npm run build` passed.
- `npm run check:config` passed; during local operation, `data/` missing configuration items were skipped according to script rules, and the example route and Rabi role configuration verification passed.
- The desensitization scan covered modified and newly added files to be submitted, and no real tokens, cookies, passwords or local absolute paths were found.

### Additional updates

- Windows entry merged into `Start-RabiRoute-Desktop.bat`, removed old `Start-RabiRoute-Windows.bat` forked with `scripts/start-rabiroute-windows.ps1`.
- Added `RabiRoute-Desktop.spec` and `scripts/build-desktop-exe.ps1` to support PyInstaller local packaging root directory `RabiRoute-Desktop.exe`; exe will not be submitted to the source code warehouse, and public release packages will not be enabled for the time being.
- The packaged tray exe locates the project root directory from its own directory in freeze mode and automatically starts `node dist/manager.js` when the manager is not running.
- When the tray exits, manager shutdown will be called first, and the managed process will be terminated directly when it owns the manager process to reduce background residue.
- Manager configuration is split into `data/route/<configName>/adapterConfig.json` and `data/roles/<RoleId>/personaConfig.json`, routing adapter and personality template rules are no longer mixed in the same file.
- The WebGUI routing configuration page is synchronized to use the `adapterConfig.json` path, and the Copilot CLI session drop-down only displays the Copilot session name.
- `.gitignore` Added `/build/` to avoid committing the PyInstaller temporary directory and the native path analysis files therein.

## 2026-06-05

This update organizes the configuration structure of RabiRoute from the old single file/routes format into two clear data fields, and synchronizes the still valuable WebGUI, Webhook, Codex thread binding and voice workstation capabilities in the old branch.

### Configuration structure

- Route configuration migrated to `data/route/<config-name>/adapterConfig.json`.
- Persona configuration and message-template rules migrated to `data/roles/<role-name>/persona.md` and `data/roles/<role-name>/personaConfig.json`.
- Removed old `examples/data/gateways.json` and `examples/data/roles/Rabi/routes.json` from public examples.
- Added `examples/data/route/main/adapterConfig.json` and `examples/data/roles/Rabi/personaConfig.json` to sample data.
- Configuration check script changes to check `adapterConfig.json` and `personaConfig.json`.

### WebGUI- The top operation bar has been changed to a fixed suspension. When scrolling the page, you can still refresh, start the manager, add routing configuration, open the directory and save the configuration.
- Routing configuration and personality configuration are displayed in two major data fields: `data/route` / `data/roles`.
- The personality configuration and message template rule areas are displayed only after the routing configuration points to the personality.
- The message adapter settings are changed to centralized cards and details panel.
- When adding new message template rules, use the secondary pop-up window to edit; multiple rules can be switched through labels.
- Added "Open Configuration File" entry to all configuration areas.

### Routing and Adapters

- A new independent field `webhookPort` is added to the Webhook port to avoid confusion with NapCat WebSocket's `gatewayPort`.
- Webhook adapter uses `WEBHOOK_PORT`, falling back to `GATEWAY_PORT` when not configured.
- NapCat adapter increases the active connection count to avoid misjudgment when multiple WebSocket connections are made.
- The default template for voice transcription is updated to the FenneNote / Codex local voice input scenario, which is not automatically forwarded to QQ/NapCat by default.

### Codex Delivery

- Codex App and Codex Desktop IPC Enhance pinned thread auto-discovery.
- When the thread name of the old state binding is inconsistent with the current configuration, the old binding will be cleaned up and error information will be recorded to avoid messages being delivered to the wrong thread.
- Codex Desktop IPC Preserves batch posting and on-the-fly steer logic.

### Documentation and Skills

- The documents are uniformly changed to the new caliber `data/route` / `data/roles`.
- Added `docs/voice-interaction-workstation.md`, illustrating public secure wiring methods for FenneNote, RabiRoute, character dialogue, and OumuQ TTS.
- Added `skills/rabiroute-voice-workstation/SKILL.md`.
- Update `skills/create-rabiroute-persona` to avoid subsequent generation of old `routes.json`.
- Added NapCat unattended and login stability instructions.

### Compatibility Notes

- The old `data/gateways.json` / `routes.json` configuration format is not retained this time.
- The old branch has been archived as `archive/*` tag; the main branch continues to evolve in the new format.
- The QClaw branches are too different and are not merged directly. If necessary, it should be re-implemented as an optional adapter or plug-in according to the current main branch.

### Verify

- `npm run build` Passed.
- `npm run check:config` passed.
- The local manager has been restarted with the new build and confirmed that `8790`, `8789`, `8791` are listening properly.
- A desensitization scan has been performed before release, public examples and documents use placeholder values, and no runtime `data/`, logs, tokens, cookies or real accounts have been submitted.


### Delivery templates and receipt structure

Unify provenance, body, context and reply parameters without generic collaboration blocks; retain complete identities, times and API fields. New receipt recovery uses durable structured results and prompt digests, with pending historical compatibility. Merged replay preserves original times; notifications report turn results. See [template architecture](docs/message-delivery-templates_en.md).

### Remote Agent setup and Route binding

- The Remote Agent page copies a prompt for the current Manager. The target Agent checks dependencies, downloads and verifies the worker, binds its current task and starts the connection.
- **Add Agent** lists remote nodes by IP address. The Route saves a stable node reference and can use the remote Agent as its Primary Agent. The menu uses the same label for all remote hosts.
- Worker 0.1.1 supports Codex Desktop and DSH. Management authentication, acceptance receipts and developer package resources are fixed. Real two-computer installation and host acceptance remain pending.

### Instance Agent architecture (connector 0.2.0)

- Local and remote computers share the instance catalog. Routes use instanceId + agentId; the unreleased special lanAgent provider was removed.
- Shared basic editor and remote multi-Agent configuration, scans, task operations, Hook installation and current-Manager context.
- Instances link to their bound routes' complete settings. Message-processing and memory-consolidation state is isolated by instance and primary task; registered assistant tasks use their owning computer. Reinstallation preserves instance and Agent identities.
- Fixed installed connector resource lookup, task-operation failure messages, and remote settings reading local task values.
- Added a real connector/WebSocket two-Agent delivery fixture. Real two-computer and complete advanced-feature parity acceptance remain pending.

- Agent completion Hooks: NapCat/QQ includes linked local files by default, with group/private uploads, independent receipts, deduplication and partial-failure reporting.

- NapCat completion Hooks render Mermaid diagrams locally and send ordered mixed text/images by default, with opt out, source fallback and persistent receipt deduplication.

- QQ completion Hooks preserve existing Markdown image order and include local Codex native generated images from the same turn, excluding user inputs, tool screenshots and other turns; images are no longer duplicated as file uploads.
