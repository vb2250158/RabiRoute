<!-- docs-language-switch -->
<div align="center">English | <a href="./computer-control-visual-workflow.md">简体中文</a></div>
<!-- /docs-language-switch -->

# Visual computer operation

Use one computer-operation contract for observation, targeting, batch input and result inspection. CLI, MCP and Agent plugins share parameters, target identity and original request receipts.

Host 0.15.0 and Core 0.1.8 jointly provide registered image responses. Agent SDK／CLI 0.4.4 and MCP 0.2.4 provide the corresponding media projection and native batch protocol. Read actual adopted versions from the running plugin, client and desktop executor.

## Read Windows controls

Use the `windowId` and `pid` from `windows.list` to call `windows.inspect` on nodes advertising `windowInspection`. Filter by an accessible name substring with `name` or a UI Automation control type such as `ComboBox` with `role`. Results list supported patterns and, when available, `value`, `text`, `selectedName`, `selected` or `toggleState`. The observation setting controls this read-only query. Check `truncated` before treating a missing row as absent. Use window capture for custom-drawn controls that expose no accessible content.

## Observe the target

Web remote control prioritizes video. While video is unavailable, the browser requests JPEG desktop snapshots from supported nodes and shows whether it received JPEG or PNG. CLI and MCP screenshots of windows, regions and desktops use lossless PNG.

1. Find computer operations in the current catalog, list connected computers and select the target instance.
2. Use `displays.list` to obtain its display IDs, physical bounds, work areas, scaling and layout revision.
3. Use `screen.capture` to observe the required display, region or window.
4. Locate the target in the image actually presented to the model and retain the complete returned `source`.

| Capture scope | Parameters |
| --- | --- |
| Virtual desktop overview | `scope: "virtual"` |
| One display | `scope: "display"` and the original `displayId` |
| Region within a display | `scope: "region"`, the original `displayId` and `region: {x, y, width, height}` |
| Window | `scope: "window"`, the original `windowId` and `pid` |

Region coordinates use physical pixels relative to the selected display. Explicit display／region captures default to native pixels. Set `maxWidth` to request a particular output width. Legacy overview requests retain their existing default width. Selection fields may appear at the top level, in `source` or in `captureSpec`. Repeated fields should carry the same value. `layoutRevision` can identify the original display layout.

## Role shortcuts

In the WebGUI sidebar, open the current role's configuration, then choose **Shortcuts**. The list shows how many entries the role owns. Open a shortcut to see its steps and success condition. Search by game, app, device or label, or edit those labels. The separate **Skills** tab shows skill cards. Open one to read its rendered Markdown.

Each shortcut is stored as `shortcuts/<id>.json` within the selected role's directory. Use lowercase letters, digits, dashes or underscores for the ID. The file records its schema version, update time and definition. Definitions include a title, steps and a success condition, with optional description, game, app, devices and tags. Device labels aid discovery. Select an actual target from the current device directory at run time.

Agents can discover shortcuts with `GET /api/search?scope=shortcuts&q=<keywords>` and follow their detail handles. Validate the steps and success condition on the selected device before saving. Send `{expectedRevision, definition}` to `PUT /api/roles/:roleId/shortcuts/:shortcutId`. Use `new` on creation or the returned revision on updates.

On reuse, confirm the open app and current screen, then use device control for the saved steps. Use a fresh request ID for each batch and query the original ID if the outcome is unknown. Shortcut definitions persist across sessions. Frames, logs and screenshots belong with their respective runs.

## Images and coordinates

MCP returns valid images as image content, while its text receipt retains request identity, source and outcome. The DSH adapter uses the official attachment service and the selected model's image-request preview API.

`source.width`, `source.height`, `frameId` and `imageItemId` identify the original cached image. After host preview resizing, `source.imageView.width` and `height` record the complete image dimensions presented to the model. Input, annotation and tracking map these coordinates back to the cached image and desktop automatically. Reuse the complete source with the coordinates read from the image.

When the next step depends on a UI update, pass the previous image's complete `source` to `screen.wait`. The target compares pixels in the same scope for 2.5 seconds by default, up to 5 seconds. `changed` includes a fresh `capture`. Inspect it before deciding which actions to take next. `unchanged` means the wait expired without a visible change, `cancelled` ends the observation, and `target-changed` indicates the window or capture bounds moved. Capture a new baseline after a target change or cached-frame expiration. Each target handles one wait at a time and returns `busy` for a concurrent wait. Mouse and keyboard input remain available to the user throughout.

With `input.perform`, the input `source` can contain just the `frameId`, `imageItemId` and any `imageView` from the same capture. Use the coordinates shown in that image. The desktop worker checks the cached image identity and restores the original window, display and scaling. Set `captureAfter: true` to observe the original capture scope in the same batch. Older workers report that they require the complete `source`. Check the original receipt for an unexecuted batch before submitting a complete source. Observe the target again when the cached frame expires.

Windows node version 0.4.40 checks capture age, layout, and intervening mouse or keyboard input before injecting a short Agent batch. If a check fails, the original receipt reports `COMPUTER_INPUT_SOURCE_STALE`. The worker releases the batch and returns a fresh image when the original capture scope is still available. Read the result using the original request ID, then choose actions from the new image and submit a new request ID. Use the visual confirmation flow below to check pixel changes such as application repainting.

When the next step depends on a UI update after input, set `captureAfter: { "waitMs": 400 }`. Rabi releases input after the batch and waits for a pixel change in the baseline capture scope for up to the requested time (100–5000 ms). A change returns a fresh image in `capture`. When no image is returned, read `capture.state` and keep the original input receipt. To watch a smaller area, capture that region first and pass its complete source as `captureAfter.source`. If omitted, Rabi uses the complete top-level `source`. Remote nodes advertise this option as `captureAfterWait-v1`.

Batch consecutive actions that can be decided from the current view. When the next decision needs a refreshed view, use change-aware capture on the current batch and continue when the actual update arrives. Keep `wait` actions for intervals required by the application. In shared browser control, the Agent batch can capture once its own input is confirmed released while the browser session stays active.

A media-conversion failure retains the original business outcome and the corresponding media error. Query the original request for its actual execution state.

To confirm a known screen state, first capture a stable example on the same device and scope. Pass its original `source` and `condition: "matches-reference"` to `screen.wait`. For readback after a batch, put the expected `source`, condition and `waitMs` inside `captureAfter`. Use the current screen as the input coordinate source. `matched` returns the matching image. `not-matched` means the condition was unconfirmed at the deadline. Exact comparison suits stable visuals. Choose a small Windows region where possible. Android phones and independent displays compare their screen scope. For animation or dynamic text, inspect the returned scene separately.

## Screen annotation and tracking

Use `annotation.show` for a fixed position and `annotation.track.start` for tracking. Start tracking with the complete `source` from a fresh capture and the target `bounds`. Both modes accept rectangles, ellipses, arrows, paths, text and highlights. A tracking target with no `type` draws a rectangle. To move an arrow with the same circle, put it in the target's `decorations` and use endpoints in the seed image. Give each shape and target a unique ID within its layer.

Save defaults in the computer's `annotation.style`. Each shape's `style` can override individual fields such as `color`, `lineWidth`, `opacity`, `glow`, `outline` and `shadow`. Set an effect's opacity to zero to turn it off. Different agents can use their own colors and layers.

Draw a circle with `animation: { "type": "draw", "durationMs": 600 }`. An optional arrow with `{ "type": "draw", "delayMs": 600, "durationMs": 250, "holdMs": 350, "fadeOutMs": 300 }` starts after the circle finishes and fades independently. Tracking preserves each shape's animation timing as it moves. Read `annotation.status` for the layer and `annotation.track.status` for the moving target and its stop reason.

For a small target inside a fullscreen app, capture the region that covers its expected movement and start tracking from that capture. On pause, read `reason`, `effective.reason` and `metrics` for expiry, source changes or budget limits. Standard captures exclude the overlay so tracking cannot match its own marks. Verify screen visibility on the display.

Use `canvas.document` and `canvas.bounds` for an information card on the same layer. Add `canvas.targetId` to move the card with a tracked target. The [desktop canvas guide](assistant-visual-canvas_en.md) covers documents, updates, closure and status.

## Submit a complete input batch

Keyboard and mouse control, background input, gamepad input, and window activation require an Agent type and session ID. Use `--agent-type <type> --id <sessionId>` with the CLI. In HTTP, send `x-rabiroute-agent-type` and `x-rabiroute-session-id`, or send `agentType` and `id` together in the JSON body. A missing field returns `COMPUTER_AGENT_IDENTITY_REQUIRED`. When both fields are present, the operation can proceed even if the Agent name cannot be resolved.

Submit a batch with `input.perform` to enter or reuse control automatically. For an initial frame, call `control.begin` explicitly. Use the returned `source` for the next batch. Each Agent gets a separate prompt, history group and idle timer on the target computer. Overlapping desktop operations can share a recording with separate time ranges.

Control exits after 60 idle seconds by default. Adjust this in Device control settings. Dismissing one Agent pauses only its automatic entry for 30 seconds. It receives `COMPUTER_USER_EXITED` and can explicitly call `control.begin`. A new session starts a new group.

Computer actions take an immediate sample. Ordinary actions check again around 85 and 220 ms. Fast actions such as moving, scrolling and typing check around 48 ms and again around 130 ms if the image changed. Capture cost affects the actual times in `capture.samples.atMs`. A static screen returns the latest frame alone. When the screen changes, up to two earlier thumbnails appear in chronological order below the main view in a single JPEG. The main view fits within 1600 × 1440 by default without upscaling. Use only the main view at the top and its `capture.source` dimensions for coordinates. The thumbnails show changes only. Set `maxWidth` to override the width limit. An explicit `captureAfter.waitMs` selects conditional capture.

Agent actions return the resulting frame by default when observation is available. Set `captureAfter: false` to skip the frame. A missing frame does not undo completed input. Use the original `requestId` to check input status. A compatible video client can subscribe to the active session. Passive viewing does not refresh the timer.

Batches release held keys and buttons while keeping the Agent session active. Shared mode lets the user and the agent use different input groups concurrently. Conflicting input yields to the user. A shared batch leaves focus where it is at completion. The target application still controls how clicks affect focus. When a batch uses a window capture `source`, the executor checks which window the cursor hits before pressing a button or scrolling. Use `wait.durationMs` between `move` and `press` when the target needs time to handle hover. Window-scoped keyboard input and scrolling also require the target to be foreground.

When taking turns in the same app or game, use short batches with `inputMode: "exclusive"`. During a batch, physical mouse or keyboard input returns control to the user. Check `controlCleanup.state` before handing control back. Verify input delivery and the visible change in the app separately.

`completedActions`, `results`, `releaseState` and `returnState` describe the executed prefix, individual action results, resource release and return outcome. `returnState.keys`, `cursor` and `foreground` report independently. Cancellation, failure, deadline and physical takeover finish through the original input owner.

| Setting | Behavior |
| --- | --- |
| `control.returnCursor` | Return the cursor after the batch, enabled by default |
| `control.returnForeground` | Return foreground after the batch, enabled by default |
| `control.returnForegroundTimeoutMs` | Native confirmation budget after the foreground request, 120ms by default, with 0 for immediate confirmation |

Physical mouse movement preserves the user's new position. Receipts distinguish takeover cancellation from an incomplete return.

## Operation feedback

A standalone screenshot shows “〈Agent session name〉 is viewing your screen” on the target display. The notice closes automatically after the configured duration, by default 2.5 seconds after capture. When the session title is unavailable, the notice names the connection source. Screenshots taken during an active control session keep its control notice and exit action.

The desktop bar follows the observed display. `presentation.barPlacement` selects top-center or bottom-center placement. Text size and motion follow current settings and theme. The bar presents the observed region, observation／operation／return phase and stop action. WebGUI receives activity updates and can expand the image.

The control bar leads with the Agent icon and session name. The next line shows the control state, display, and exit shortcut. An unresolved type or session appears as Unknown Agent with a question mark. Stop ends the current operation, and its tooltip shows the complete text. The body and rounded corners let clicks pass through. The standard bar is 46 logical pixels tall and 280–400 wide. Large text mode is 58 pixels tall.

Input and presentation run independently. The prompt first shows Unknown Agent and a question mark, then updates when the lookup finishes. If Qt is still starting, the native prompt appears first. The control receipt waits only for the native execution result and omits `presentation.visible` while Qt rendering is unconfirmed. Late results update only the original prompt and preserve an earlier control exit.

## Updates and local failures

The existing native handshake declares display／region capture, whole-batch input and `imageView` support. Legacy overview and window captures continue through their original protocol. A missing new capability produces a specific error and desktop-resource update guidance for that request.

Positioned operations on a resized preview use the receiver's declared `imageView-v1` format capability. An older receiver returns format guidance for that positioned request. Text, status, cancellation and cleanup remain available. An unsent dispatch says nothing about earlier execution of the original ID. Query `input.status` with the original `requestId` for its existing receipt. Remote PCs use their own operation contract.

Legacy clients keep focus between individual action calls and release their own keys and buttons. The whole-batch protocol performs automatic return after the complete batch.

This Core image declaration ships with the matching generic Host response support. Independent plugin adoption uses actual compatibility validation on the target Host. Plugin, media and individual input failures remain with their corresponding owner while unrelated operations remain available.

See [computer-control design](computer-control-design_en.md), [plugin updates](plugin-source-layout_en.md) and [Agent interfaces](rabi-agent-interfaces_en.md).
