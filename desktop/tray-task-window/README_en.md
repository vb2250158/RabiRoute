<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute Desktop

[Desktop widget UI and replies](WIDGETS_en.md)

## Always-on-top Agent display

New sessions slide in at the top. When a row fades out, the remaining rows move up to close the gap. If you scroll down, new sessions keep your current view in place.

Toggle the display in Settings → Desktop widgets → Agent activity. It starts enabled. Click the waveform to expand, drag the top to move it and scroll for more sessions. Drag the two diagonal lines at the bottom right to set the width and maximum number of rows. The display remembers both settings and shrinks to fit shorter lists. Each row identifies the device and Agent. A spinner means running and a pause icon means waiting for input. Hover over the status icon for details and the last read time. Directory change events prompt the window to read the local cache. The window retains the previous state and shows how many displayed tasks are affected by a sync interruption. Hover over the device count to review the reasons and overall coverage. Unrelated offline sources do not trigger a persistent warning. When a complete activity list excludes a previous task and no completion signal is available, the window drops its row without playing the completion animation.

The display tracks sessions observed while enabled. A check appears when a session returns to idle. A thin line along the bottom of the card shrinks from right to left as time runs out. Completed rows fade out after 180 seconds (3 minutes) by default. In Settings → Desktop widgets → Agent activity → Keep completed tasks for, enter a number of seconds and press Enter or leave the field to save. Enter 0 to hide the line and keep rows until you clear them. Restarting preserves the completion time. A new turn cancels the timer and reuses its row. The eraser dismisses completed entries without changing chat history or running sessions. Titles, source IDs, states, position and size settings stay on this PC in `data/desktop/agent-overlay.json`.

Press Ctrl+Enter after selecting a region to open Send to Agent. With a draft open, select another region and press Enter to attach it. Click the arrow at the lower right or press Ctrl+Enter in the message field to send. Press Enter in the message field to add a new line.

When delivery continues in the background, the composer hides and a system notification reports the result. If delivery fails, the draft reopens with its text, attachments, and recipient intact. For a new Codex session, success requires acknowledgement of its first message.

If Codex Desktop is temporarily unreachable, queued messages show their queue status and reason. Check original delivery reads the receipt for the same request.

Send to Agent opens a frameless composer. Square thumbnails preview screenshots, which are delivered at their original size. Drop local files into the window to attach them. Other files appear by name. Choose the recipient at the lower left. Click the adjacent plus button or use the screenshot shortcut again, select a region, and press Enter to attach it to the current draft. Use the close button on an attachment to remove it. Voice input is in the bottom row. Close the window with the top-right ×. For direct delivery to a local Agent, the session receives local paths for non-image files.

When sending a screenshot, select a role or a local Agent that supports images, then its conversation. A role target shows the persona name and avatar, without the Route name and without a generic folder icon; when the avatar is unreadable the first character of the name stands in. Search and pagination are available. The last target is saved; an unavailable target requires a new selection. The Agent task list starts with “New session”; choosing it reveals that Agent’s projects beside the list, and picking one creates the session in that project with the screenshot as its first message. The window carries the RabiRoute brand icon. Codex and DSH receive native images. WorkBuddy uses official local attachment references for the same task’s Read tool. Images are not transferred to another computer. An uncertain delivery offers “Check original delivery” without automatically resending; a new session has no ID yet, so it only reports that the original delivery needs checking.

Conversation and project rows show names. Hover over a row to see its full working directory. With the project column open, use the same search field to filter by project name or path. The project column shows working directories from the selected Agent’s recent conversations first, then adds the rest of that Agent’s projects. You can select a directory as soon as it appears.

Voice input is off by default and remembers its state. Enabling checks RabiSpeech and the configured transcription model. If unavailable, it stays off and opens the Speech service page to install a local service/model or configure an API. Enable the switch again after setup. Dictation uses the configured microphone and segmentation settings and inserts editable text after a pause. Sending, closing the window or switching voice input off stops capture. Dictation never sends messages automatically.

Persona entries open `/#/routes/<routeId>/persona` on the currently connected Manager, using the selected Route ID. Tasks and memory preserves Manager/Gateway status, Current, Plans, Recent Memory, Archived and Diagnostics. The panel no longer fetches or sends role chat. Role screenshots and selected text retain the rolePanel APIs; direct Agent screenshots use the thread interface. Existing history is not deleted.

> Status: current Windows presentation child. RabiRoute Host is the only application-lifecycle owner; tray/task-window and Manager must carry the same `applicationGenerationId`.

This PySide6/Qt application provides a tray icon and floating role panel. It reads Manager, Route, plan, and memory state, and can send text or file attachments to the Agent bound to the selected Route through the `rolePanel` message adapter.

The Qt layer is kept portable where practical. See the [Windows launcher and packaging guide](../../docs/windows-launcher-and-packaging_en.md) for the authoritative packaging boundary.

## Change the theme while you work

Choose a desktop theme in Settings. An open role panel keeps your approval draft, cursor and scroll position. Filter loaded routes in the sidebar by role, route name or ID. Menu status icons, selection highlights and dividers update with the theme.

When you switch routes, the panel shows only the selected route and role. It loads plans, memory and the avatar in parallel. If one request fails, the other results can still update. If the panel cannot verify the plan or its approval step has changed, use the refresh button in the lower right before submitting.

If a submission is unconfirmed, reopen the original route and approval step before the tray exits to recover your text and retry with the same submission ID. The local receipt file stores only IDs, hashes and timestamps. The tray writes receipts in the background. If a disk error leaves a local receipt after confirmation, choose **Retry receipt cleanup** to clear it without sending the suggestion again. For older receipts without a route, the tray checks the original plan and keeps the receipt if it cannot verify the submission.

- Switching themes preserves the capture selection, unfinished annotation, sampled color and pinned image zoom. The toolbar and frame change color. Captured pixels and annotation colors stay intact.
- Open **Bubble style** from the pet menu. Choose **Paw · Follow theme** to match dialogue and task bubbles to the desktop. If you chose a text color, use **Restore theme text** to follow the theme again. Choose **Solid · Custom** for a separate background and outline. The pet adjusts low contrast at display time while keeping your saved colors.
- [Desktop widgets](WIDGETS_en.md) can use their own colors. Turn off animations in Windows for instant list expansion and dismissal, completion notices and pet bubbles. If a preference looks unchanged, check for overrides in the widget.

## Current capabilities

Companion observation captures the visible foreground-window region in the background, without reading the entire multi-monitor desktop first. If region capture is unavailable, it falls back to capturing and cropping the full desktop. The screenshot shortcut lets you select a region on any monitor.

- Uses the system tray when available and falls back to a normal window otherwise.
- Rabi Desktop shows a startup notification pointing to the tray. Click the Rabi icon in the taskbar notification area to open the tray menu.
- The tray tooltip shows the Manager connection and the number of task sessions in progress in local Codex Desktop. It includes sessions that were already running when the tray starts or reconnects. An unsuccessful read shows that session status is unavailable.
- Relies on Host's per-user singleton and application generation for exactly one tray; Desktop has no second singleton or autostart mechanism.
- Reads Routes, runtime status, and role bindings from the Manager.
- Selects the only enabled Route on first open. It falls back to the `Rabi` persona or the first row only when enabled selection is ambiguous, so a disabled unrelated persona does not become the accidental default.
- Switches between Routes and Persona Configuration, Current, Plans, Recent Memory, Archived, and Diagnostics.
- Keeps the persona configuration shortcut and all five desktop views visible in primary navigation; Current is grouped into current plans and recent memory, while Diagnostics uses a read-only status/path table.
- Desktop consumes schema/profile-v2 declarative contributions from Manager to enable tray commands, panel actions, system selection, system-capture and clipboard-pin hotkeys, and `system` / `light` / `dark` / `custom:*` themes. Desktop imports no third-party Python entry points and lets no plugin register lifecycle authority. Deactivating a plugin removes its entries and listeners. **Open RabiRoute WebGUI** is a Host-bound presentation entry that opens this generation's dynamic URL rather than a plugin contribution. A plugin Manifest's `hosts` field identifies where its code runs; a Manager plugin can publish desktop entries through a contribution with `hosts: ["desktop"]`, which Desktop then validates against its frozen Registry before execution.
- Follows RibiWebGUI's `RabiLight` visual language: mist-blue page backgrounds, white surfaces, deep navy text, teal interaction accents, 8px radii, and light borders. The tray menu and the panel's More actions menu share this palette. Windows no longer registers Qt's implicit `setContextMenu`; presentation-only `TrayMenuController` handles both left-click `Trigger` and right-click `Context` and directly calls non-blocking `QMenu.popup()`, so either click immediately opens the same prewarmed menu. The role panel also completes an invisible QWidget/native-layout warmup before the tray icon becomes clickable, keeping the first persona click from paying several hundred milliseconds of construction cost. The Tasks and memory action first shows, raise, and request activation synchronously inside the user-click callback, preserving Windows foreground-user permission, then apply cached DTOs and rebuild content on the next event-loop turn. Menu rebuilding likewise waits until the menu closes. The current persona and up to five persona configuration entries are shown directly, while overflow entries are created lazily when More personas opens. Running, warning, and offline states retain distinct semantic colors.
- Tray theme colors are generated from the RibiWebGUI theme tokens: `node desktop/tray-task-window/scripts/generate-tray-palettes.mjs` rewrites `rabiroute_tray/themes/light/palette.py` and `rabiroute_tray/themes/dark/palette.py`, and `--check` only verifies, exiting non-zero on drift. Regenerate after changing a main-interface token; the tray no longer mirrors colors by hand.
- Uses the same Rabi Manager backend as RibiWebGUI. Route summaries and persona display information come from `/gateways?summary=1`; plans, memory, and avatars come from `/api/roles/:roleId/plans`, `/memory`, and `/avatar`, while plan approval feedback uses `/api/roles/:roleId/plans/:planId/feedback`. The tray never reads `data/` or persona files directly. A Qt-free `DesktopRefreshService` assembles API snapshots and a generic Qt thread-pool bridge runs them asynchronously; refreshes, approval submissions, and manual triggers keep Manager I/O off the UI thread. A hidden panel requests only the lightweight Manager/Route summary—not plans, memory or avatars—and does not rebuild widgets, so the 10-second tray refresh cannot repeatedly trigger large role-data reads. Completed refreshes wait while the tray menu is visible, and Manager fields outside the presentation signature do not rebuild the menu or panel. Only one refresh runs at a time, while explicit manual refresh remains queued. Transient failures may label the last snapshot; persistent disconnect or identity mismatch exits the child so Host can decide whether to rebuild the generation.
- `/gateways?summary=1` contains only persona identity, path, avatar, a lightweight title extracted from the file prefix, and other presentation metadata. It neither reads nor transfers full persona Markdown bodies, avoiding repeated large persona transfers during the 10-second refresh.
- Collapsed plan cards use three summary rows: title, current step, and trigger keywords. The current-step row prefers the structured `Step N · title` form; plan and memory keywords stay on one responsive line, reveal more as the window widens, and mark hidden items with `……`. Expanding a plan hides the collapsed current-step summary and reveals every keyword plus the full plan details.
- Expanded plan cards list the complete `steps` array first, show completed/total progress, and identify the execution point with both a `Current: step N` callout and a highlighted row. Steps are no longer truncated to a six-row preview, and structured plans do not repeat `nextAction`. The status, callout, and current row become blocked only when Manager returns `presentation.tone=blocked`; raw `blockedBy` text does not let the tray invent a second blocked-state rule. Only legacy plans without `steps` keep the old current/next compatibility area.
- `plan.status` is the tray's only displayed status and stores an enabled key from the current persona's `personaConfig.json.planWorkflow`. Manager returns the matching `presentation.status`, label, description, tone, palette, sort level, and views. The tray keeps no fixed status table and never derives another state from step IDs, prose, waiting reasons, or approval metadata.
- `archiveStatus` independently controls Archived view membership. A plan may archive only when its configured status is terminal and archive-eligible, after the persona's configured delay; archival preserves `plan.status`. Archived plans do not participate in keyword recall and are available only by explicit plan ID or Archived view.
- When Manager marks the current plan/step as requiring approval, the expanded card shows Manager's approval contract and missing fields. `incomplete/enabled=false` is labeled `Approval information incomplete / approval disabled` and disables input and submission; only `ready/enabled=true` can submit. Submission waits only for Manager persistence with a five-second request boundary; a `pending` response ends loading immediately while Agent notification continues in the background. Feedback remains linked to `planId` and `stepId`, and a failed record can retry with the same `feedbackId`. This entry never advances a step or changes plan status directly.
- After an active plugin provides `desktop.system-selection`, turning on **Enable selected-text menu** in WebGUI **Settings** allows text selection with a mouse drag or with `Shift` plus an arrow key, `Home`, `End`, `PageUp`, or `PageDown`. The floating bar is horizontally centered on the selection bounds: an upward mouse drag prefers the top side, while a downward or same-line drag prefers the bottom side. Keyboard selection first combines the system caret bounds before and after expansion; when Unity has no system caret, the most recent click in the same window keeps the bar near the text instead of a window corner. Hovering over **Send to** opens the currently enabled and running persona list; clicking one item reuses role-panel delivery for that Route. Selection alone performs no action. Normal applications use UI Automation for both text and geometry. Only when the Unity Editor does not expose the selection does the desktop send a guarded temporary `Ctrl+C`, wait for the editor to update the clipboard, read the text, and restore the original clipboard. Password controls and still-unreadable selections are ignored. **Selected-text reading** is a sub-feature: when it is on, the left button is **Read aloud** and a click enters the RabiSpeech host FIFO; when it is off, the bar keeps only **Send to**. The TTS model selector appears only when both **Selected-text reading** and **Advanced options** are on.
- Under **Settings**, enabling system screenshots and configuring a shortcut makes region capture available from any Windows application. The tray prepares selection controls while idle without reading the screen. The shortcut captures all displays directly, without waiting for background recording, then opens the selection window. Window detection and saving confirmed images run in the background. If only part of the desktop is available, retry when prompted. The screen is not dimmed as a whole, and you can select directly. Hovering over a window shows its selectable bounds and size; once the image is ready, the area outside that window is dimmed while the window keeps its original brightness. That window is immediately the active operation area: press `Enter` / `Ctrl+C` to copy it, `F2` to send it, or the pin shortcut to pin it. A left click can still keep the whole window as a selection awaiting confirmation. After dragging, everything outside the selection is dimmed while the selected area remains at its original brightness; drag inside the selection to reposition it without changing its size. Dragging only creates a selection awaiting confirmation: `Enter` or `Ctrl+C` copies it, `F2` sends it, and the pin shortcut confirms and pins it. By default, confirming a pin or send also copies the selection to the clipboard; turn that off in Settings and use `Ctrl+C` or **Copy** when needed. `Ctrl+A` selects the entire monitor under the pointer. Before a region is selected, a cursor-following tip shows a 10x pixel-sampling preview, the current color swatch, and the color value, including while hovering over a candidate window that has not been selected. The bottom of the tip keeps the `C` copy shortcut and `Shift` HTML/RGB toggle on one compact line, with the current-format color value on its own line. Each capture defaults to HTML `#RRGGBB`; press `Shift` to switch to RGB `rgb(R, G, B)` without copying. Press `C` to copy the displayed color value without confirming a region, adding screenshot history, or showing a notification. Right-clicking, pressing `Esc`, or closing the capture window cancels that capture without adding it to history; copying, pinning, or sending commits the screen capture and selected area. In the capture window, `<` / `>` switches to the previous / next saved screen capture. The default **Pin shortcut** is `Ctrl+Alt+V`; you can explicitly choose `F3`: while a selected capture is open, it pins that selected area; otherwise it pins an image already on the clipboard. A pinned selection keeps its original screen position and size. Its drag position, zoomed size, and opacity are restored after RabiRoute Desktop restarts; closing that individual pin removes it. Switching capture history restores the last area used to copy, pin, or send that screen capture. **Send** continues to use the role-panel entry, and Codex/DSH receive real image input. Screenshots are kept in the private project `.rabiroute-message-images/` directory, while pin and area records are kept in private `data/desktop/`; neither is part of public examples.
- On multi-monitor systems, press the shortcut once, then move the pointer to any monitor to select a region. You can also drag across monitors. Areas outside the displays are transparent in the export. Window snapping selects the visible part on the monitor under the pointer. The preview and export use native pixels, and screenshot history retains the original bounds.
- Packaged Desktop loads code and assets from the active `versions/<releaseId>`, while screenshot images, region history, pin state, selected-text settings, and generated COM caches are written only to the stable installation root supplied by Host. Version directories remain read-only and upgrades retain the same local data.
- Persona desktop pets read a bounded animation library (served as the `library` pack), persona names, and local bindings from Manager. Each persona that is enabled and has playable assets gets one window, so enabling several personas displays several pets; disabling one removes only its window. A legacy `enabled=true` binding without a pack does not create an empty window. Pets support GIF / PNG sequences, persisted placement, scaling, always-on-top, locking, click-through, bubbles, and automatic fullscreen hiding. The library's `rules.daily` schedules random idle actions and a looping sleep state after prolonged inactivity, and Manager projects it into the pack's `idleBehavior` and the binding fields. Click, drag, opening the persona panel, or a `work_ended` event with the matching `personaId` wakes only that pet. Asset import, merging, and local enablement live under WebGUI **Persona Configuration → Virtual avatar → Animation settings**; Qt does not scan or edit persona directories directly. All animations live in `<role directory>/desktop-pet/animations/`, and `animations.json` beside them describes how they play; legacy `desktop-pet/packs/` directories are read only when merging and are never modified or deleted. A packaged Windows runtime may keep rebuildable copies of bound immutable packs under `data/cache/desktop-pet-roles/` to avoid high-frequency PNG reads exhausting NAS handles, while the shared role directory remains the source of truth. For longer PNG sequences at startup, the pet plays after buffering a few frames and loads the rest in the background. If the buffer runs out, playback holds on the current frame until more frames arrive.
- With the F1 text tool, click another position to continue, press Enter for a line break, Tab for a new note below, or Esc to keep the text and finish editing. Drag the left handle to move text and the right handle to wrap it. Settings → System screenshots → Text annotations controls size, color, bold, contrast outline and shadow. New notes default to bold red 20 px text with a thin white outline. Existing annotations retain their saved appearance.
- After a screenshot selection is confirmed, corner and edge-midpoint handles resize it. The toolbar aligns to the selection's right edge and supports rectangle, arrow, and multiline text annotations in red, yellow, green, or blue. Text can move, resize, reopen for editing, and change font size; `Ctrl+Z` undoes the last edit, and copy, pin, or send bakes annotations into the image.
- **Settings → Windows login startup** manages the current user’s `RabiRoute.lnk`. The tray leaves a valid shortcut to the installed `RabiRouteHost.exe` intact, verifies a missing shortcut before adding it, and removes only its own shortcut when turned off. It preserves unrecognized files and reports a continuing problem once. No startup entry points directly at the tray. The tray watches screenshot and pin settings, so those changes do not require a restart.
- Keeps plan content and memory read-only; only Manager-declared approval steps accept appended feedback.
- Plan cards use Manager's configured QA presentation label, `Awaiting QA acceptance` by default, while the stable status key remains `等待 QA`; the implementation/package/QA flow applies only to plans that change project content.
- Opens role, plan, memory, project, and runtime-status directories only while the corresponding panel commands are active.
- Shows and runs declared `manual_trigger` or `heartbeat` actions only while the `manager:gateway-runtime` manual-trigger command is active.
- Withdraws stale contributions whenever the plugin catalog is unavailable or refresh fails. The Host-bound RibiWebGUI entry and local refresh remain available; application exit goes only through Host control.

Submitting approval feedback, or triggering a rule is an explicit user action. The panel never creates, edits, completes, archives, or deletes plan and memory files directly; Manager writes approval feedback to its audit record and the Agent decides whether to update the plan.

Click a desktop pet to see it squash toward the bottom of its frame and spring back while its usual click animation plays.
The new action plays immediately while the previous action's last frame fades out as a translucent overlay.

## Pet wandering

While an action loads in parallel, the desktop pet requests up to four images at once and queues at most two batches. Repeated frames use one download per image within that load. If an image fails, the next attempt fetches the images again in playback order. Hiding the pet, switching packs or quitting cancels queued downloads and retries for the previous action. A request already reading an image may still run until it returns or times out. The pet stays hidden if the connection drops or a companion session changes. When the pet returns after a full-screen app closes, it resumes preloading click animations. Animation and size changes use the window bounds. During a drag the pet follows the pointer on each frame. After release it continues toward the landing point.

The tray saves pet settings in order. While it waits for a reply, it keeps the most recent edit to each option. When you quit, the worker continues sending queued changes within the existing shutdown window. A bubble style shows as saved only after the Manager confirms settings for the current persona.

Actions that reference the same artwork share downloads and decoded frames. Each action keeps its own frame rate, looping, and next action. Qt mirrors ordinary left- and right-facing frames during painting.

Enable **Pet wandering** under **Persona Configuration → Virtual avatar → Local display**; it is off by default. The nested **Try walking to the active window** option reveals four checkboxes for the bottom-right, bottom-left, top-right and top-left destination corners. Without that option, destinations are random within the current screen's work area. Set minimum and maximum wait in seconds (5–3600, default 45–90). Each departure waits a random duration and samples the foreground window only when departing; changing focus does not immediately move the pet.

Travel on the same screen or a short distance across a monitor edge plays a preloaded looping `move` action while advancing the window. Cross-screen distances longer than the departure screen's diagonal fade out, show a portal halo, relocate and fade in; the library may supply `teleport-out` and `teleport-in` actions. Locking, pointer engagement or dragging, sleep, other actions, menus and fullscreen hiding pause wandering. Manual interaction pauses it for 30 seconds. Automatic travel does not overwrite manually saved placement or record foreground titles/content; minimized windows, the desktop and unrecognized monitors are skipped.

Walking speed derives from grounded sole displacement and the actual playback period. Render size controls stride and the frame cap controls cadence. A shared animation clock updates position continuously approximately every 16ms, avoiding frame-sized jumps; delayed callbacks slow both animation and travel. Pack `sourceFacing` declares original art facing, defaulting to `right`; before stepping, the pet faces its destination and mirrors only when that differs from source facing. Facing persists after arrival. GIF retains original frame delays, without an extra hop or forced five-second arrival. Front-view marching is approximate; side-view turns and strict diagonal foot locking still require suitable art. See [the motion API](../../docs/desktop-pet-agent-motion_en.md) for computation and receipts.

## Out of scope

- Starting, stopping, repairing, or supervising Manager; only RabiRoute Host owns the Windows application lifecycle.
- Executing real Codex prompts; Desktop IPC still delivers them to a loaded task.
- Sending QQ/NapCat messages or bypassing Route policy.
- Hosting a new MCP server, command port, or fallback task Runtime.
- Making the core project Windows-only.

## Install and run

The installed Host starts Desktop. Use `npm run dev` or `npm run dev:hot` for source development. To validate the complete Windows application, first build the release on local disk and then start `RabiRouteHost.exe` from the build or installation directory:

```powershell
& "$env:LOCALAPPDATA\Programs\RabiRoute\RabiRouteHost.exe"
```

After Manager publishes an exact same-generation READY, Host starts Desktop with `--surface-child`, `--manager-url`, `--application-generation-id`, `--manager-instance-id`, and `--host-executable`. Missing arguments, a mismatched `/meta` identity, or unavailable Host make Desktop fail closed. There is no standalone mode, port search, or Manager self-start path.

Building Desktop still requires Python 3, PySide6, and the Windows UI Automation adapter:

```powershell
py -m pip install -r desktop\tray-task-window\requirements.txt
```

The Manager plugin catalog decides when declarative contracts are active. Panel directory commands use `desktop.open-role-directory`, `desktop.open-plan-directory`, `desktop.open-memory-directory`, `desktop.open-project-directory`, and `desktop.open-runtime-directory`; manual triggers use `desktop.manual-trigger`, and system selection uses `desktop.system-selection`. Removing those capabilities removes the UI entries and stops the listener.

## Tray latency acceptance check

With the packaged tray running, measure the complete Windows tray-callback-to-visible-Qt-menu latency:

```powershell
powershell -ExecutionPolicy Bypass -File .\scripts\measure-tray-menu-latency.ps1 -Samples 100
```

The script does not move the cursor and is unaffected by DPI coordinate virtualization. It simulates ordinary left-click and right-click tray notifications separately, then timestamps the menu's Windows `EVENT_OBJECT_SHOW` event. The check fails when either path has a p95 or maximum above 100ms.

## Data and message boundary

Manager remains the owner of plan and memory files under `data/roles/<RoleId>/`. The tray, like RibiWebGUI, consumes only Manager HTTP DTOs and never opens or parses those files; paths are used only for directory actions and diagnostics.


## Lifecycle

Desktop is not a separately persistent application. Host starts Manager, validates structured READY, and then starts Desktop in the same generation. Desktop verifies `applicationGenerationId`, `managerInstanceId`, and `managerBaseUrl` through `/meta` before becoming available.

**Exit RabiRoute** calls Host's local control channel with the current `applicationGenerationId`. Host ends the complete Windows Job and exits. Desktop never calls Manager start/shutdown HTTP APIs or kills a PID.

When Manager or Host remains unavailable, Manager identity changes, or Desktop itself fails, Desktop exits. Host closes the old Job and applies bounded whole-generation recovery. There is no resident tray reconnect loop or parallel guardian chain.

### Independent tray updates

Build the complete Qt runtime with `scripts/build-desktop-runtime.ps1`. Use `node scripts/build-tray-release.mjs --desktop-runtime <runtime-dir> --output-root <local-install-state-root>` to stage a digest-addressed tray release. Adoption requires a Host that supports `tray-switch`.

Read the running generation with `RabiRouteHost.exe --command status --json`. Use `--command tray-switch --application-generation-id <generation> --tray-release <digest> --json` to switch. Host verifies the payload and drains the old tray and its descendants. The new tray then proves its generation, the existing Manager instance, and its new PID. Host saves the selection after READY and restores the previous tray if startup fails. For an explicit rollback, select the previous digest or `bundled`. Read back `trayState`, `trayRelease`, and `trayPid`.

## Code layout

- `ManagerClient`: the shared Manager HTTP backend client for Routes, plans, memory, avatars, and business actions, including screenshot and selected-text delivery.
- `DesktopRefreshService`: Qt-free API snapshot orchestration with no local role-file access.
- `desktop_models` / `desktop_read_model`: Manager DTO conversion and rebuildable presentation caches.
- `qt_async`: generic Qt thread-pool bridge with no Manager or role business logic. It releases callbacks when the receiving object closes and drops late results. The tray uses a separate worker to request exit from the Host. The exit worker and background tasks share the existing shutdown timeout.
- `desktop_pet_idle`: binding-configured random-idle timing (projected from the library rules), long-inactivity timing, and non-repeating selection only; it neither loads assets nor owns the final animation state.
- `system_selection`: Windows global mouse-drag and keyboard-selection detection, UI Automation text extraction, the Unity-only clipboard fallback, selection-avoiding no-activate floating bar, active-persona hover menu, and Manager-only speech/role-panel actions. The Read aloud button is hidden when `readAloudEnabled` is false.
- `system_screenshot`: Windows global region capture, selected-area or clipboard pinning, screen and selected-area history, restart-restored pinned-image windows, and role-panel image-attachment delivery; persistent settings are owned by Manager at `/api/desktop/settings`.
- `LifecycleController`: validates Host-injected same-generation identity and sends explicit user exit to Host; it does not own Manager lifetime.
- `TaskWindow`: Route navigation, persona shortcut, five read-only views, and rendering.
- `DesktopAdapter`: portable URL and path opening.
- `tray_app`: presentation-only composition root for menus, windows, cached DTO application, and user events.

Future macOS and Linux launchers should reuse this Manager protocol and Qt presentation layer with one platform application Host rather than fork business behavior or add a second lifecycle owner.

### Speech bubble motion

New sentences fade in while older bubbles move up and retract their pointers. Only the current bubble nearest the pet retains its pointer. Repeated state updates do not restart entry motion or clear text. Playback gaps and tool work preserve bubbles until their configured display duration expires and they fade out. Explicitly hiding the pet dismisses them immediately.

Open the persona's **Desktop Pet → Bubble Settings → Persona Lines** to edit work statuses, companion greetings, operation notices, and idle remarks. Enter one line per row. The pet chooses randomly when a cue has multiple lines. Work progress can still show the current step, and clicking the bubble can open the bound session. Idle remarks appear as silent bubbles. Clear the idle list to disable them.
