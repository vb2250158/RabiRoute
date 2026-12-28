<!-- docs-language-switch -->
English | [简体中文](computer-control.md) | [日本語](computer-control_ja.md)
<!-- /docs-language-switch -->

# Computer control

Control history shows action types in the selected language. Controller shows the adapter icon followed by the session name. Hover over a truncated name to read it in full. Actions from the web interface show WebGUI. Agent device-control calls require both the Agent type and session ID, including recording status checks and file uploads. Missing identity returns HTTP 400 before execution.

Control history shows one row per execution group. The first line shows the intent. The second line shows one icon and short label for each action type present. Filtering for an action type returns the entire group whenever a step matches.

The **Details** column shows available screenshot and recording thumbnails. The details dialog puts previews above the step timeline. Select a time covered by the recording to jump to that moment. The dialog also identifies unlinked or deleted recordings and steps outside the recorded footage.

RabiLink Home displays authorized devices as cards, three per row on wide screens. Select a device card to open its settings in Device list.

## Find devices and transfer files

Open **Connected devices → Device list**. Switch between cards and a list in the toolbar. Combine a name, tag and operating system in the search box, such as “Design Mac”. Filter by device type and connection status together. Pin a device to keep it at the top. This browser remembers the view and your pins.

Select a device name or its settings icon to inspect it. The preview shows a recent image from the device when available. A system illustration takes its place when there is no image. An illustration never shows a live desktop. A failed read keeps the most recent information and is shown separately from an offline device.

Each computer card separates three kinds of work. Open **Desktop** to choose **View screen** or **Remote control**. View screen requests one screenshot and does not enter shared keyboard and mouse control. **Terminal** manages shells, background commands, resident services and session output. **File** manages upload, download, progress, verification and cancellation. Card status shows only the operator, work type and progress. Command text, terminal output and file paths remain in their own panels.

For an online computer with file access enabled, select **File** and enter the path on that computer. For an upload, select a local file as well. Uploads leave existing files untouched. After a download passes verification, choose **Save verified file**. Use the original transfer ID to check or cancel an interrupted upload. You can close the dialog, but keep the device list open until the transfer finishes.

Hosts and remote nodes show their remote control version. It appears green when it matches the current host's general release and yellow when it differs. Offline devices and devices with unknown status show their last reported version. The badge is gray if either version is unavailable. A device link locates the card and opens its settings. Refreshing the list preserves your browsing position and open settings.

The complete feature ships with 0.13.0 and updated Windows executors. Older nodes retain their declared capabilities; being online does not prove an update. Use actual capabilities, rather than names, IP addresses or an empty terminal-session list.

Devices are sorted by last activity, newest first. Devices without an activity timestamp appear at the end.
This PC and its directly connected nodes can appear while the other computers are still loading.

## Browse control actions and run shortcuts

The Rabi API catalog guides agents to shortcuts. Before repeating a workflow, search by task with `manager.search` and `scope=shortcuts`. Confirm the target and starting state before running a match. When no shortcut fits, agents can save the verified steps and success condition to the appropriate role, then read back the same shortcut ID.

Open **Device control → Control action list** and select an action to see what it does, which parameters it accepts, and what it returns. The input reference marks types, required fields, and accepted values. Expand arrays to see their items. Select a device and open the call example to try the action and review its actual response. Both ordinary control and shortcuts can use OCR and template matching on screenshots.

Save a group of actions under **Role settings → Shortcuts**. A group can contain foreground and background input, waits, screenshot recognition, and attached scripts. A result condition determines when the group has completed. Select a target and click **Run** once to execute the whole group. Agents use the same group with a single `manager.personas.shortcuts.run` call. The run dialog shows steps as they execute. After a disconnect or refresh, open **Run history** for the shortcut to find the original execution ID, launch source, and step results.

Open **View or edit JSON** and add `"parameters": [{"name":"text","type":"string","label":"Text to enter"}]` at the top level of the executable definition. Inside a device or script step's arguments, use `{"$param":"text"}` as the value, for example `"text": {"$param":"text"}`. Supported types are `string`, `number`, `boolean`, and `json`. Set `default` to supply a default value. Each parameter without a default is required.

Click **Run**, enter the values, and confirm. Agents read `executable.parameters` from the shortcut details and include `"parameters": {"text":"Example"}` in the run request. Keep the original execution ID and parameter values when checking or retrying a run.

## Choose features

Each computer has a master switch and separate switches for the desktop, individual window actions, and the player controller. Terminal commands, files, and Agent tasks have their own settings. Missing settings default to enabled. Status and cleanup remain available for previously accepted work. Update the executor on an older node to use capabilities it does not yet advertise.

Settings save to the target's existing configuration owner. The UI distinguishes storage confirmation from executor application. If application remains unconfirmed, inspect original work status without repeating the settings write.

## Control a desktop from the browser

Open **Desktop → Remote control** on an online computer. The view refreshes automatically and fits the window. Click the desktop to focus its keyboard and mouse. Select **Pause input** to keep watching while using your own computer.

Browsers that support keyboard capture try to enter full screen when you open remote control. Allow keyboard capture if prompted. Once the footer shows **Browser shortcut capture active**, press Alt+Tab or Alt+D to send the shortcut to the remote computer. After leaving full screen, select **Capture shortcuts in full screen** to resume. The operating system still handles its reserved keys locally.

Press Ctrl+Alt+Enter to disconnect immediately. To change it, select **Disconnect shortcut** in the toolbar and press a new key or combination. This browser remembers your choice. Select **Reset disconnect shortcut** to restore the default.

Before connecting, choose **Remote settings** in the toolbar. Rendering mode, target frame rate, maximum width and exit shortcut apply to every computer you connect to from this browser. **Auto** (default) uses the local desktop renderer when available and opens in the browser otherwise. **Desktop** requires the module. **Browser** always opens in the browser.

A temporary connection problem triggers one more check. You can also select **Retry**. Each connection checks again. **Auto** uses the browser if desktop rendering cannot be confirmed before launch. Leaving the page or losing the device during detection cancels the launch. If a desktop launch was requested but remains unconfirmed, clicking again prompts you to check the taskbar first.

On the controlling Windows PC, use Python 3.13 and run the [installer](../../desktop/tray-task-window/remote-control/install.ps1) from the source tree. Select Remote control in the local Manager web page. The window shows the Rabi startup animation while connecting. Move to the top margin to reveal the toolbar and hover over icons for details.

- Use the taskbar or Alt+Tab to switch to the window. It stays at the normal stacking level. Drag the top margin to move it or the edges to resize it. Close it or press Alt+F4 to disconnect. Returning from Mini or the bubble, or reconnecting, restores the position, size and full-size state saved for that device. The pointer remains free in both window modes.
- Mini shows a read-only preview, small or full-size. Hover to show its toolbar and drag anywhere on the picture to reposition it. Click a collapsed bubble to restore the window.
- Exclusive full screen hides controls and confines the pointer. Entering shows your exit shortcut, Ctrl+Alt+Enter by default. Press Escape twice to see the hint again. Use the shortcut to disconnect. Switching to another application releases the pointer.

When connecting from Windows to a Mac, open **System Settings → Privacy & Security** on the Mac if the viewer asks for permission. Enable **RabiRoute 远程控制** under **Accessibility** for keyboard and mouse input and **Screen & System Audio Recording** for video. If the app is missing, click **+**, press Shift + Command + G, enter `~/Applications/RabiRoute 远程控制.app`, click **Open**, and turn on its switch. Keep the leading `~` to select the current user’s home folder. After granting access, click **Reconnect** in the viewer. If the previous connection is still unconfirmed, close the window and reconnect from the device list once the device is free.

With Windows Agent 0.4.60 or later, the local cursor indicator in the status tooltip means the viewer displays the pointer without adding another system cursor to the video. Switching displays or reconnecting video releases held keys and mouse buttons.

Starting with Windows Agent 0.4.62, native capture reuses the last frame when only the system pointer moves and the local cursor is enabled. The reported receive rate can drop while the desktop is still. The pointer continues to move locally, and the stream sends changes as you drag a window or scroll.

The Windows desktop viewer reads bursts of packets in order to reduce delays in mouse and keyboard acknowledgements during high frame rate streaming. Each window handles its own traffic automatically.

If video is temporarily unavailable, the viewer switches to screenshots. It slows down capture while waiting for pointer input to finish. If the node confirms that the screenshot expired, the action did not run and all keys and buttons were released, the window stays connected. Wait for a fresh image before trying the action again.

If the viewer cannot confirm the outcome of an action, it stops control. Once the previous session has ended, you can select **Reconnect** in the same window. Check the remote screen before repeating the action. The viewer never resends a click or keystroke automatically.

Frame rate and width default to Auto. Windows desktop widget 1.1.0 starts with the local display’s refresh rate and physical width. On a multi-monitor PC, the primary display opens first. Use the monitor icon on the top bar to switch to another display or the entire desktop. Manual choices set upper limits. Supported nodes (rabi-agent 0.4.57 or later) accept 90, 120, 144, 165 and 240 FPS. Browsers and older nodes are limited to 60 FPS.

On Auto, the desktop viewer requests the next supported frame rate when the reported refresh rate falls short by up to 1 Hz. For example, it requests 60 FPS for a 59 Hz reading and 120 FPS for 119 Hz. Manual limits stay unchanged.

When video arrives faster than the local display refreshes, the viewer draws the latest frame at the display’s refresh rate. A 60 Hz screen receiving a 144 FPS stream will normally draw about 60 FPS. If you move the window to a faster display, drawing follows that display up to the current session’s frame rate limit.

If decoding falls behind, the Windows desktop viewer skips queued frames as soon as a new frame can be decoded on its own. It requests a keyframe if needed. If the picture still lags behind the pointer, lower the target frame rate or maximum width in **Remote settings** and reconnect. Closing the window discards frames waiting to be decoded.

On Windows, rabi-agent 0.4.58 can capture, scale and encode a single display on the GPU. It adapts to the display refresh rate, packet loss, delay and queued frames. A still screen needs fewer frames. If the driver or display is unsupported, other video encoders are tried. The widget retries interrupted video, labels screenshot fallback at up to 15 FPS and periodically tries video again. Hover over the status area to check the rendering path and received and drawn frame rates. Input acknowledgement time excludes the time to capture, encode, transfer, decode and draw the result.

If the pointer moves but the picture freezes after switching windows, check the received frame rate at the top. Even when packet loss is zero, the sender may have dropped a whole frame before transmission. On the Windows computer being controlled, Rabi Agent 0.4.61 allows extra time to send a large keyframe after the bitrate falls. It still drops stale frames if congestion persists.

On the fast input channel, the viewer pauses input after two seconds without a new picture. It shows a notice and releases held keys and mouse buttons. Once the picture returns, press the keys again or start a new drag. If an established video connection drops, the viewer tries the original target frame rate and input mode once before switching to compatibility mode.

On Windows Agent 0.4.59 or later, if the viewer closes unexpectedly or loses its connection, the remote computer ends the session after about 20 seconds without a new control request or confirmation of video delivery. You can then reconnect from the device list.

Changes to picture quality and the exit shortcut in the browser toolbar also update these preferences. Recording still uses the target computer’s recording settings. An Agent can set `fps` for a single recording.

In a browser, Windows nodes return a screenshot first, then try to stream H.264 video. The video toolbar shows presented and target frame rates, the media connection, and its network round-trip time (RTT). Capture, encoding and browser playout add to the time before an action appears on screen. A direct connection to the device’s registered LAN address is identified as such. A selected relay is shown as a server relay. If video stops, screenshots resume and latency measures the time from requesting a screenshot to receiving its PNG.

Use **Send shortcut** for keys the browser may intercept, or **Type text** for pasted or composed text. **Disconnect** returns to the device list immediately and verifies the original session in the background. If the connection drops, input pauses. Use **Reconnect** once the original session has ended.

The computer needs foreground keyboard and mouse input and screen observation enabled. Updated Windows executors send drag movements as they happen. Older ones execute the completed gesture when you release the button.

Multiple Agents can submit shared foreground input through `input.perform` while the browser stays connected. The computer applies the keyboard and mouse batches in order. An Agent batch yields with a receipt if the browser user is holding a key or dragging. Exclusive input still requires a separate control session.

On older executors the browser keeps the picture open and requests input only for each short batch. If the device is already processing another batch, the browser displays a brief notice and keeps updating the picture. After a brief connection loss, frame fetching resumes automatically. Submitted input keeps its original receipt.

### Standalone Windows viewer

Look for the Rabi icon on the taskbar or in Alt+Tab. The window title starts with the device name. Hover over the toolbar for stream details or a button for its function. The pointer can leave a maximized window. Exclusive full screen confines it, and the exit shortcut disconnects the session.

When the display layout changes or the video loses its input coordinates, the viewer pauses input, refreshes the display list and resumes the stream within the original control session. If the selected display disconnects, the viewer prefers the primary display and tells you which screen it switched to. Wait for the new picture before interacting. Queued clicks and keystrokes are discarded. If the remote session ends or control changes hands, the viewer stops.

If a direct stream receives no frame for two seconds, the viewer pauses new input and drops queued clicks. It still allows releases for keys and buttons already pressed. Check the target before clicking again when the picture returns. The viewer combines only adjacent wheel events at the same position and in the same direction.

## Input and observation

| Target | Operation | API |
| --- | --- | --- |
| The computer's desktop | Discover windows and displays, capture or wait for changes | `windows.list`, `displays.list`, `screen.capture`, `screen.wait` |
| The computer's desktop | Shared foreground keyboard and mouse, independent screen annotations | `input.perform`, `control.*`, `annotation.*` |
| A selected window | Restore and request foreground focus, attempt a background capture, or post input | `windows.activate`, `screen.capture.background`, `input.background` |
| An independent input device | Xbox-compatible controller that can run alongside physical keyboard and mouse input | `input.gamepad`, `input.gamepad.status`, `input.gamepad.close` |

Use the window handle and PID returned by `windows.list`. Background input takes receiver client-area coordinates and can address a child control in the same window. The app and Windows decide whether a minimized window processes messages or provides an image. A `posted` receipt confirms message delivery to the queue. Observe the app to confirm the effect. Foreground activation reports `foreground` or `denied`.

Foreground input arbitrates mouse and keyboard separately. People and Agents can use different channels, with physical input taking priority during a conflict on the same channel. The application still decides which player receives its desktop input. The controller requires ViGEmBus on the Windows target. Assign it to the appropriate player in the game. It returns to neutral after each batch and can be disconnected explicitly.

1. Select a computer and read its windows or capture a frame.
2. Submit a batch with `input.perform` to enter or reuse control automatically. For an initial frame, call `control.begin` explicitly. Use the returned `source` for the next batch. Each Agent gets a separate prompt, history group and idle timer on the target computer. Overlapping desktop operations can share a recording with separate time ranges.
3. Perform known actions together. Check the returned frame before deciding the next step.
4. Control exits after 60 idle seconds by default. Adjust this in Device control settings. Dismissing one Agent pauses only its automatic entry for 30 seconds. It receives `COMPUTER_USER_EXITED` and can explicitly call `control.begin`. A new session starts a new group. The default exit shortcut is **Ctrl+Alt+Esc**.

Agent actions return the resulting frame by default when observation is available. Set `captureAfter: false` to skip the frame. A missing frame does not undo completed input. Check the original receipt before retrying.

## Export a window recording as a demo

Record a browser or app window with `recording.start` on a Windows node that supports `recording.export`. After recording stops, open Device control → Control instructions → Recording and select the demo export action. Supply the original `sourceRecordingId` and a fresh `recordingId` for each output. Select a single file by its zero-based `fileIndex` in the original `recording.status` result. The source stays intact.

These action fields produce a three-second demo. Agents calling `manager.device-control.execute` also supply the target, caller identity and intent.

```json
{
  "action": "recording.export",
  "sourceRecordingId": "11111111-1111-4111-8111-111111111111",
  "recordingId": "22222222-2222-4222-8222-222222222222",
  "format": "webp",
  "durationMs": 3000,
  "timeline": [
    { "type": "caption", "text": "Save", "atMs": 0, "durationMs": 2600 },
    { "type": "focus", "x": 0.65, "y": 0.5, "zoom": 1.5, "atMs": 200, "durationMs": 2500 },
    { "type": "cursor", "fromX": 0.4, "fromY": 0.7, "x": 0.65, "y": 0.5, "click": true, "atMs": 500, "durationMs": 1200 },
    { "type": "highlight", "x": 0.55, "y": 0.45, "width": 0.2, "height": 0.1, "atMs": 600, "durationMs": 1600 }
  ]
}
```

Select the source range with `fromMs` and `durationMs`. Set `speed` from 0.25 to 4. Cue times are output milliseconds. Positions and sizes are fractions of the source frame measured from the top left. Focus zooms in and out. Cursor motion and click feedback follow the supplied coordinates. Caption, focus and cursor cues must each avoid overlaps within their own type.

Poll `recording.status` with the new ID. Read the finished file with `file.read`, cancel with `recording.stop` or retain it with `recording.save`. Outputs are silent MP4 (up to 18000 frames) or looping WebP and GIF (up to 900 frames). FFmpeg needs the corresponding encoder and libass for overlays.

## Screen annotations

Draw rectangles, ellipses, arrows, paths, plain text or highlights on an observed frame. Static annotations last 10 seconds by default, with a custom duration or explicit cleanup. Annotations are independent of keyboard/mouse control; clearing annotations, stopping tracking and ending control are separate actions.

Dynamic annotation defaults to on. A saved opt-out remains in effect. Explicitly start CPU KCF or local template matching to load the tracking library. Requested and effective rates are separate. Lost targets, ambiguity, short predictions and resource reductions retain their actual status. Prediction is not reported as recognition. Automatic budgets first reduce preview work, then frame rate or analysis size. Paused work reports its reason. Advanced controls use the shared settings schema.

Tracking ends through explicit expiry, stop, a recorded source connection closing, or feature shutdown. Ending an ordinary HTTP request is not a business task ending; without a persistent source-connection scope, use explicit expiry or cleanup. A completed Rabi plan clears only work attributed through its exact task binding. One model turn ending is not a business task ending. Connections without a real task mapping do not invent one; use explicit expiry or cleanup.

## CLI, MCP and other Agents

All entries consume the same running catalog and parameter schemas. Hosts with a generic HTTP tool can call these APIs without another dedicated business-tool implementation.

```sh
node apps/rabi-agent/rabi-cli.mjs search "computer list" --category devices
node apps/rabi-agent/rabi-cli.mjs describe manager.lan-agent.computers.list --view input
node apps/rabi-agent/rabi-cli.mjs call manager.lan-agent.computers.list --input-json '{}'
node apps/rabi-agent/rabi-cli.mjs describe manager.lan-agent.computer.execute --view input
```

Standard MCP uses `rabi_search`, `rabi_describe` and `rabi_call`. Read the business directory for the real `instanceId` and owning host before invoking its contract. API search counts are not computer counts.

A full remote host row includes `ownerDeviceId`. Read that host's own contract and use the existing `manager.rabilink.peer.http.get/post/patch` operation with `deviceId` set to that owner, `service` to `manager`, and `path` to the original API path. Keep its body and target parameters unchanged. Do not treat a remote `instanceId` as a local target. The UI uses this same Peer entry.

Control, input and annotation actions share `POST /api/lan-agent/instances/:instanceId/computer` through `body.action`. Actions such as `control.status` are not additional operation IDs. Preserve the original request ID for result queries; input is never automatically replayed. Settings use the same target's `GET/PATCH .../computer-settings` and original ETag.

[Unified interfaces](../unified-agent-api_en.md) · [Implementation design](../computer-control-design_en.md)

Dynamic annotation has a default memory budget of 512 MiB to cover normal operation after loading KCF; the budget covers the whole annotation executor process. Saved custom budgets retain their values.

Search for the current remote controller with `GET /api/search?scope=remote-control&q=<computer name or instance ID>`. Each result carries the foreground Rabi control state, source and task ID when available. Offline or unreadable targets have unknown status. Search history with `scope=device-control&q=<instance ID>&sort=recent` to inspect recorded actions, times and receipts.
