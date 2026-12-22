# Maintaining RabiLink glasses widgets

English | [简体中文](rokid-glass-widgets.md) · [Rokid development guide](rokid-development_en.md)

## Update the glasses app from the phone

RabiLink slim `0.3.165-dev (168)` bundles Rabi Glass `0.3.13 (24)`. Custom widgets require `widgetApi ≥ 24`. After this upgrade you can install and update compatible widgets on your phone.

1. Open Settings → Glasses widgets and save the layout with the checkmark. Turn on phone Wi-Fi, grant access and connect the glasses.
2. Tap the download icon at the top right of the editor. Check the versions in the dialog, confirm installation or update, and follow any prompts on the glasses. Widgets pause during the update.
3. After reconnecting, check `versionName` and `widgetApi` in the current session’s `ready` reply. Verify the layout acknowledgement and what appears through the lenses.
4. If installation remains unconfirmed, tap Open Rokid (打开乐奇). This shortcut opens the app. From Home, scroll to Toolbox → Glasses app management (工具箱 → 眼镜应用管理) and check Rabi Glass.

The CXR-L package query only reports whether the app is installed. For older glasses that report just the protocol, the phone displays `0.3.5` for API 16 and `0.3.6` for API 17. Other missing versions remain unknown.

A failure callback can arrive before installation finishes. If this connection already received `ready` and the link is still available, the phone rechecks once after about 1.8 seconds without repeating the upload. For an unconfirmed first install, check the version in Rokid first.

## Ask a computer Agent to make a widget

1. Go to Settings → Glasses widgets → Custom on the phone and tap Copy developer instructions (复制开发说明). To try a local example, tap Fill example and Preview installation.
2. Open a computer conversation under Agent, paste the instructions and add a request such as “Count down to 18:00 each day and remind me to wrap up in the last ten minutes.”
3. Tap Preview glasses widget (预览眼镜小组件) in the assistant reply. Check the content, package ID and version, then install it in the library. If the button is missing, paste the package into Custom and tap Preview installation.
4. Choose the widget in the library, drag it into position and tap the checkmark. Installing a package, saving a layout and confirming delivery to the glasses are separate steps. Older glasses continue showing supported widgets. Update the glasses app and reconnect to receive custom widgets.
5. For revisions ask the Agent to retain the `id` and increase `version`. Updating a widget preserves its placement. To uninstall it, remove it from the layout, save, then tap Uninstall under Custom.

The computer only creates the package. The phone evaluates rules against its local clock and battery readings and checks for changes on each heartbeat. The glasses receive two lines and an optional progress bar. Values stop updating when disconnected. Keep important information on the first line since compact mode shows only that line. The editor uses a snapshot.

### Widget package format

Return a single Markdown code block marked `rabi-glass` containing up to 8 KiB of JSON. The package cannot run JavaScript, access the network or invoke device permissions. Try this example.

```rabi-glass
{"format":"rabi-glass-v1","id":"workday","version":1,"name":"End of day","until":"18:00","title":"{time} · Work","text":"{minutesLeft} min left","rules":[{"when":"minutesLeft == 0","text":"Time to go"},{"when":"minutesLeft <= 10","text":"Wrap up in {minutesLeft} min"}]}
```

- `id` starts with a lowercase letter and contains up to 48 lowercase letters, digits, dots or hyphens. Use a positive integer `version` and a `name` of up to 32 characters. The library holds 64 packages. Place each once within the 16-widget layout limit.
- Set `title` and optionally `text`. Each template holds up to 96 characters. The phone sends at most 48 code points per line and the glasses truncate to fit. Enclose variables in braces. Use `date`, `time`, `weekday`, `hour`, `minute`, `weekdayNumber` (Monday is 1) or `dayPercent`. Set a daily `until` (24-hour HH:mm) to use `minutesLeft`, which stays at zero after the deadline.
- Battery variables are `phoneBattery`, `glassBattery` and `charging` (1 while the phone charges). Unknown levels display as “—” and never match numeric conditions. Set `progress` to `dayPercent`, `phoneBattery` or `glassBattery`, or an empty string to hide it.
- Supply up to 12 optional `rules`. The first match overrides the specified `title`, `text` or `progress`. A `when` expression compares a numeric variable with an integer from 0 to 9999 using `<`, `<=`, `==`, `>=` or `>`.

## Configure widgets

Select a widget and tap the question mark at the top right of its settings. The dialog explains when the widget appears, how to adjust it and how to edit its display rules. Tap Close or press Back to return to the same widget. Your edits stay unsaved and intact.

- **Size**. Select Mini, Small, Standard, Large or Detailed to update the preview immediately. Mini uses compact content. Larger sizes restore the previous content setting. Font size is separate.
- **Agent activity**. Show a count or one to five running sessions. Auto shows one row at Small or Standard, two at Large and three at Detailed. Each session has its own title, computer and agent. Provider icons are bundled. Unavailable metadata is never copied from another row. Turn rotation off to keep the first page. New sessions appear first. A plus sign after the count means some computers have not synced. A dash means there is no confirmed count yet.
- **Agent questions**. New questions delivered to RabiLink show the prompt and the first two choices. A plus sign shows how many more choices are available. Answer or skip on the phone. The notice closes on successful submission. Prompts available only on a computer stay on that computer.
- **Task completion**. Add this widget on its own. A checkmark and session title appear for five seconds by default. Larger sizes include the computer and agent. Simultaneous completions appear in sequence. Agent activity is optional.
- **Voice assistant**. The microphone and its level bars appear only while a recording segment is open, including short pauses. They disappear between segments even when the phone is listening. A segment may still be discarded if too short or too quiet. The pen moves when a new recording is sent for transcription. The result replaces the icon with text alone. Longer results page within the chosen duration. Mini and icon-only layouts hide transcripts.
- **Pets**. Add pets repeatedly from the library. Choose the computer, persona and bubble setting for each. The Added tab identifies them by number and name. A layout supports 16 widgets in total. Only pets can repeat.
- **Placement**. The magnet on the left starts enabled. Guides appear near edges, insets, centers and neighboring widgets. Tap the magnet to fine-tune freely. Guides appear only on the phone.

Widgets use the nearest of nine anchors. A multi-row Agent list at the bottom grows upward with the header below the rows, which retain their reading order. Dragging suppresses entrance animations.

### Check events and display behavior

- The phone sends changed levels up to four times per second. The bars shorten during brief pauses. Closing the segment hides the meter. A heartbeat refreshes the level every 15 seconds. The meter expires after 23 seconds without an update. Global event mode still respects its configured duration. The desktop, phone and glasses use the same notebook and pen. The nib follows a 1.5-second cycle. The first character appears immediately. Each following character takes about 32 ms, capped at 480 ms or one third of the page duration. Duplicate updates preserve progress. With animations disabled, the full page appears immediately. Errors and a 15-second timeout clear the pen.
- Only live assistant state changes travel to the glasses. Foreground utterances take precedence over background results for the same interval. History uploads, calls and wake words stay hidden. Transcripts use a single 1 KiB frame. Whitespace is collapsed and text is shortened at 240 code points or the byte budget.
- Task completion shares the running directory with Agent activity. The phone first observes a running turn, then confirms an explicit idle state from the same ready computer, source and session. Waiting, missing rows and offline devices do not trigger a notice. A turn that starts and ends between polls may be missed.
- After the glasses confirm protocol 22, a delta adds the completion widget. Earlier versions retain compatible widgets and receive question titles and nonempty final transcripts. Check repeated heartbeats, phone screen-off conditions, icon-only mode, consecutive questions and simultaneous completions.

### Near-eye motion

- Keep text, counts, icons and unaffected rows at steady brightness. Page changes replace content in place. Heartbeats do not restart motion or scrolling.
- Prefer small vector changes with fixed stroke length and width. Agent activity moves the five bars once by at most 1.5 logical pixels over one second. Long titles scroll inside their own bounds. A bottom anchor keeps the header below the list.
- Avoid rapid fades, blinking and looping brightness pulses. Use a slow, subtle fade only when necessary and check it while wearing the glasses. The phone preview follows the same rules. Respect reduced motion.
- Verify with 1, 2 and 5 rows, several page changes, unchanged heartbeats, new activity and expiring bubbles. Check that the header remains steady and that returning to an idle screen stops frame requests.

### Adjust a pet

Set Avatar size to 36, 48, 64 or 80, with 48 as the default. This sets the base side length of the avatar. Size scales the whole widget. Switching to Mini preserves the bubble choice.

| Bubble | Appearance |
| --- | --- |
| Avatar only | Hides speech |
| Simple bubble | The default single line appears to the left of a pet on the right, and to the right elsewhere |
| Desktop style | A rounded speech bubble points to the avatar. It appears below pets near the top and above pets elsewhere |

Both bubble styles use the same speech and expiry time. The editor uses a sample line. See below for the independent timing of idle lines across devices.

Desktop style follows the paw or plain theme. Glasses use the same idle line collection and duration, with a reading pause of up to 2.1 seconds before scrolling. Lines are selected independently on the phone.

## Display rules

Use the grid icon at the top to compare five sizes with sample data. Use the eye on the preview to toggle the safe area and editing guides. Tap **Display conditions** above the canvas.

- **Global** controls when the glasses may show widgets. Choose Always, Widget activity or Phone screen off. Widget activity can additionally require the phone screen to be off. Pinned widgets accompany an active event without waking the group themselves.
- **Widgets** lists only placed instances. Each can be pinned or shown for 1–30 seconds after its own event. Choose minute changes or the top of the hour for a clock. Each pet and battery has its own rule. A pin keeps valid content eligible. It never revives expired messages.
- Use the simulator to try screen states and events. Tap Done and then the check mark to save. The editor remains visible while you work. The preview does not change phone power or send messages.

API 20 keeps older global policies until you edit display conditions. The phone saves `mode` (always, event, off), `onlyOff` and `rules` by instance ID. Each rule contains mode (pin or event), period (minute or hour) and seconds. The wire format packs each rule into one number. The receiver waits for the initial policy before drawing. Heartbeats do not restart timers. Brightness can follow the phone, use the glasses default or use a manual percentage. Animation targets are 15, 30 or 60 fps.

## Layout protocol and older glasses

| Field | Meaning |
| --- | --- |
| `scale` | 75, 90, 100, 115 or 130. Defaults to 100. At 75, widgets except pets use compact layout and keep the saved `brief` setting intact. Font `size` remains 20, 24 or 28. |
| `rows`, `rotate` | Agent only. Zero selects Auto, 1–5 set a fixed row count. Rotation defaults to on with a `seconds` interval of 3, 5 or 10. |
| `k`, `id` | Widget type and instance ID. The ID defaults to `k`. Extra pets have distinct IDs such as `pet-1`. Events and assets use `petId`, defaulting to `pet`. |
| Pets | `petSize` defaults to 48. `bubble` defaults to `simple`, with `desktop` for desktop styling. `brief=true` shows only the avatar. |
| Live preview | Rows contain `[k,x,y,size,brief,scale,rows,id]`. Only pets append a ninth value, the zero-based index into `[36,48,64,80]` plus 4 for `desktop`. Save to apply new persona bindings and rotation settings. |

The initial layout holds back additional pets. After the current session reports `ready.widgetApi ≥ 18`, the phone sends the remaining instances in a delta.

**API 17 limits**. The glasses receive default instances only. Additional pets stay on the phone. Tapping Live opens the update prompt. The compatibility path sends only the first five fields if every widget uses Standard size, rows are Auto or one, and all IDs are defaults. Other layouts stop live preview on the glasses. Update before checking scaling, multiple rows or multiple pets.

## Checking a layout change

API 16 introduced incremental saves. The phone sends changed instances, removed IDs and any drawing order changes. `WidgetDelta` validates a copy. The glasses reply with `applied` and the revision. A repeated revision only gets another acknowledgement.

After each reply, the phone compares the most recent save with the acknowledged layout. Moving a visible widget within view preserves message deadlines, the running list and animation. Removing a pet, changing its binding or switching bubble mode resets that pet only.

1. Check whether the editor saved locally. A pending acknowledgement means the glasses may still have the previous layout. Retry synchronization while connected.
2. Filter debug logcat for RabiWidgets. After moving another item check Layout applied with retainedPet=true. Compare Rendered agents across heartbeats. Index 0 indicates count-only mode or no drawn detail. Verify the actual image separately.
3. Check `/api/agent/thread-directory?scope=local&state=running` on each online PC. RabiLink returns only that PC’s local sources. The phone shares one session directory with up to three concurrent reads and four `/api/events` subscriptions. It coalesces bursts of `agent_thread_directory_changed` per PC. A healthy connection also refreshes every 24 seconds while widgets subscribe, or every 42 seconds otherwise. Failures increase the retry interval. Check timeouts and HTTP 404 separately. A name or last-seen change does not reload sessions from every PC. After an HTTP 404, the phone waits five minutes before trying again, even if the PC changes address or briefly disconnects. A manual refresh or a newly advertised PC capability allows an earlier retry.

   Merge by computer, source and session. A confirmed idle state or a request for a reply removes the task immediately. Running and idle samples expire after 45 seconds without confirmation. Match each title in `titles` to its `srcs` entry using `refs`. Legacy `source` applies only to the first row. The directory does not fetch chat history. Check the current page using `rxCount`, `rxPartial` and `drawCount`.
4. Check that the vertical battery fills from the bottom and the percentage sits to the right of the icon. The bolt should move gently during charging even when the percentage stays the same. Test voice with new results from the active assistant. Calls and stale results are excluded. Pet speech uses the original deadline and a maximum of 240 Unicode code points. Long lines and short deadlines can scroll quickly.

### A connected PC is missing sessions or pets

- Filter phone debug logs by `RabiAgentSync` for transport, latency, row counts and events. `directory events ready` confirms subscription and `directory changed` signals a change. Then check `RabiWidgets` heartbeats. `rxAgent` and `rxCount` report received data. `drawAgent` and `drawCount` describe the last rendered frame. For `hidden`, check the display conditions and placement. Older glasses builds may omit these fields.
- A pinned widget shows 0 for confirmed idle and a dash for missing or expired data. Only activity changes trigger timed display. A failed refresh preserves the last pet list for that PC. Switching PCs loads the corresponding list.
- The phone remembers a successful fallback per PC. Initially it tries the native tunnel first on the same subnet and the authenticated HTTP relay elsewhere. A timeout or HTTP 408, 502, 503 or 504 allows an alternate read. The first attempt gets up to 13 seconds within a 24-second total budget. Permission errors are final. Verify sessions, personas and the first avatar frame on the phone even if the local PC responds.

## Live placement

The 480 × 640 outline marks the visible area. Drag widgets anywhere, including the center, on top of one another or past the outline. The glasses show only what fits inside. To recover a hidden widget, select it in Added and tap Move into view. Tap the trash icon to remove it or Undo to reverse an edit.

Tap Live in the upper right of the preview to see changes on connected glasses as you drag. Turn it off to return to your saved layout on the glasses while keeping edits on the phone. Tap the checkmark to save. Offline changes sync on the next connection.

RabiLink 0.3.139-dev (142) and Rabi Glass 0.3.4 (15) support free coordinates. Update both before testing. Older glasses can reject a layout that crosses the center or the edges. Live starts off. The phone checks the current session’s `ready.preview` flag. It sends preview rows at most once per 125 ms, with a refresh every 2 seconds. Dragging never streams pet frames. The glasses discard stale sequence numbers and draw a temporary layer. Leaving the editor stops preview. If the stop packet is lost, the layer expires 5 seconds after the last update.

On 2026-12-15, the phone received `RabiWidgets: Live layout acknowledged` during a live test. We dragged Agent activity to the center and across the left edge, then undid both moves. The acknowledgement confirms entry into preview. Check alignment through the lenses separately. For recording checks, distinguish microphone activity, splitter progress and a new file. Speak for a few seconds and pause, then verify the segment number, timestamp and size. Silence alone may produce no file.

## Identify the apps

| Device and app | Application ID | Responsibility |
| --- | --- | --- |
| Phone, RabiLink | `com.rabi.link` | Settings, layout, events, assets and connection |
| Phone, Rokid | `com.rokid.sprite.aiapp` | Device connection, app management and CXR requests |
| Glasses, Rabi Glass | `com.rabi.link.glass` | Widgets, entry point `com.rabi.link.glass.GlassAudioClientActivity` |
| Glasses, Rabi video | `com.rabi.link.glass.video` | Separate video app with its own acceptance tests |

Edit the layout in RabiLink under Settings → Glasses widgets. Save pending edits before switching apps or updating. Enable “随手机启动” (start with phone). Once authorized, the phone first tries to connect silently and can open Rokid when in the foreground. Keep configuration on the phone and reserve the glasses for display and quick interactions.

## Diagnose installation problems

1. Check which glasses the Rokid home page shows as connected. Record firmware and both app versions. Verify the Rokid service, glasses Bluetooth and the target package’s `CUSTOMAPP` session separately. A computer’s paired device list may refer to another pair.
2. Open glasses app management. If details show only size and permissions, use phone ADB to read the app list just received by Rokid. Match the package, `versionCode` and `versionName`. If the list is unavailable, mark the version unknown.
3. Keep query, upload, launch and layout evidence from the same attempt. Choose the next action below before retrying.

| Observation | Next action |
| --- | --- |
| Missing app or older version | Verify the bundled glasses APK, signer, ABI, available space and file path. Use RabiLink to update. If needed, compare with the same APK through “安装新应用” in Rokid. Preserve existing data. |
| `onInstallAppResult=false` or `Sys_Apk_Install_Failed` | Refresh the app list. Record Wi-Fi Direct group creation, transfer and disconnection times. Check PackageInstaller errors on the glasses if available. The callback alone cannot establish a signing conflict or completed transfer. |
| Target version installed, update still requested | Inspect `GlassWidgetLink.onGlassAppInstallationChecked` and the phone’s installation record. Older builds may start the microphone. Verify compatibility on the connected glasses before launching. See the incident below. |
| Launch succeeded, still offline | After `onOpenAppResult(true)` or `onGlassAppResume(true)`, trace `layout`, the current `session` and `ready`. Check for stale replies. |
| Connected but a widget is missing | Check the stored key, source data, expiration, heartbeat and event. For pets, inspect asset acknowledgements as well. |

### Read evidence from the phone

Use PowerShell and replace the placeholder with the phone serial from `adb devices -l`. These reads leave recording running. Keep full logs, preferences, tokens and device identifiers private.

```powershell
adb devices -l
$phone = '<phone-serial>'
adb -s $phone shell dumpsys package com.rabi.link | Select-String 'versionCode=|versionName='
adb -s $phone shell cmd appops get com.rabi.link RECORD_AUDIO

# Open glasses app management in Rokid first. Print only the target version.
$rokidPid = (adb -s $phone shell pidof -s com.rokid.sprite.aiapp)
if ($rokidPid) {
    adb -s $phone logcat -d --pid=$rokidPid -t 6000 | ForEach-Object {
        if ($_ -match '"packageName":"com\.rabi\.link\.glass"[^}]*"versionCode":(\d+)[^}]*"versionName":"([^"]+)"') {
            "Rabi Glass $($Matches[2]) ($($Matches[1]))"
        }
    }
}
```

The field order comes from Rokid 1.18.0.1127. Logs may rotate or contain old responses. Reopen the list after switching devices and check the timestamp. Phone-side `dumpsys package` only covers packages on the phone.

```powershell
# Capture phone time before the action. Run the filter afterwards.
$since = adb -s $phone shell 'date "+%m-%d %H:%M:%S.000"'
# Reconnect once or perform one authorized update.
adb -s $phone logcat -d -T "$since" |
    Select-String 'onQueryAppResult:com\.rabi\.link\.glass\s*,\s*install:\w+|uploadAndInstall|on(InstallAppResult|OpenAppResult|GlassAppResume)[:=]\w+|Sys_Apk_Install_Failed|P2P-GROUP-[A-Z]+' |
    Where-Object { $_.Line -notmatch 'adbd\s*:' } |
    ForEach-Object { $_.Line.Substring(0,18) + " " + $_.Matches[0].Value }

# Debuggable RabiLink only. Read the switch, version marker and cached APK digest.
adb -s $phone shell 'run-as com.rabi.link grep -o -E "widget(Installed14|Enabled).{0,22}" shared_prefs/rokid_probe.xml'
adb -s $phone shell run-as com.rabi.link sha256sum cache/rabi-glass-debug.apk
```

The cache may not exist yet. Compare its SHA-256 with `assets/rabi-glass-debug.apk` from the same mobile build. A match verifies only the file prepared on the phone. Use Android SDK tools `apksigner verify --print-certs` and `aapt dump badging` to check certificates, version and ABI.

### When to use glasses ADB

- **Version checks and APK installation.** Start with the [Rokid toolbox](https://forum.rokid.com/post/detail/3585). Phone CXR-L installation and USB debugging have separate entry points.
- **System installation errors.** In Rokid, check Glasses settings → Developer → Glasses ADB debugging. Follow the [official setup guide](https://custom.rokid.com/prod/rokid_web/84feb39f8ef141b0ad0326f902ab881f/pc/cn/fa92e9303bc848e6b4a20c062f2c792b.html?documentId=945bb1daed634365a5e8801724654f0f) with the magnetic development data cable. The supplied cable only charges. Confirm the glasses have their own `device` row. Run `adb -s <glasses-serial> shell dumpsys package com.rabi.link.glass` and inspect `PackageInstaller`, `PackageManager` and `INSTALL_FAILED_*` on the glasses during reproduction.
- **Direct phone connection.** Check the actual network and IP in Glasses settings → Device → Glasses Wi-Fi. A phone can act as a client if the glasses provide a debugging service. Verify the pairing and connection ports using [Android wireless debugging](https://developer.android.com/tools/adb#wireless). The Wi-Fi toggle, a successful ping or an empty `adb mdns services` list alone cannot establish service status. On this device, port 5555 refused connections and the glasses had no visible wireless debugging menu. Version checks and recovery used the phone.

## Device incident on 2026-12-15

RabiLink `0.3.137-dev (140)`, Rabi Glass `0.3.3 (14)`, mainland China YodaOS-Sprite `1.31.012`. The Rokid app list confirmed the target package. The upload at 15:58 returned failure. The attempt that installed the app and the precise failing step remain unknown.

After querying installation, the phone checks `widgetInstalled14` in `rokid_probe`. This local compatibility guard for older releases is normally written after a successful installation callback. The marker was missing, so the phone stayed in `install` without requesting launch.

After verifying package and version, the maintainer invoked the existing `GlassWidgetLink.Session.launch()` from the debuggable phone build. At 16:37 the app opened and the current session received `ready`. Only then was the local version marker recorded through the app’s preferences. At 16:47 switching “随手机启动” off and on queried installation and launched the app directly. Readback showed `stage=ready`, `live=true`, `pending=false`. The recording service and microphone were active.

**This recovery applied to one device.** Neither app was reinstalled. Automatic recovery remains unimplemented. Never infer compatibility from package name, file size or a failed upload alone. Recheck when switching glasses. Future recovery should associate compatibility with device and version and verify the actual layout acknowledgement.

The [CXR-L custom app guide](https://custom.rokid.com/prod/rokid_web/84feb39f8ef141b0ad0326f902ab881f/pc/cn/fa92e9303bc848e6b4a20c062f2c792b.html?documentId=02d67861458e47ad8eef5536105a7173) describes `SessionConfig` and `connect(token)`. In the inspected `client-l:1.1.2`, an installed package can be launched directly. Test upgrades separately when migrating and retain the microphone safeguard. The old Boolean failure cannot be mapped directly to error 5003.

## Where to make changes

Paths are relative to the [Android project](../apps/rabi-mobile/android/). These locations describe the development build. Some widget sources had yet to merge into main at the time of the test. Check the branch and actual build first.

| Change | Entry points |
| --- | --- |
| Editing, dragging, search and preview | `app/src/main/assets/glass-widgets.html`, snapping logic in `glass-alignment.js` and native bridge `RokidGlassesActivity.kt`. Keep the preview above an independently scrolling four-column grid. Each tab has its own search. |
| Adding a widget | `shared/src/main/java/com/rabi/link/protocol/GlassWidgets.java` defines keys, sizes, migration and validation. Update the editor, event source, `WidgetView.java` and tests. Use `battery` for glasses and `phoneBattery` for the phone. |
| Startup, liveness and routing | `RokidCompanion.kt`, `GlassWidgetLink.kt`, `GlassAppUpdate.kt` and `RokidCxrController.java` under `app/src/main/java/com/rabi/link/modules/rokid/`. Coordinate with `RabiConversationService.java` and share one CXR session to avoid disconnecting active capture. |
| Rendering | `GlassAudioClientActivity.java` and `WidgetView.java` under `glass-app/src/main/java/com/rabi/link/glass/`. Both sides use 480 × 640 logical coordinates. Keep source colors, prefer the returned `mono` or `color` profile in preview and use the edges for default positions. |
| Pets | Phone `PetAssets.kt` and `PetSession.kt`, shared `GlassPet.java`, glasses `PetPlayer.java`. Select a computer and a persona with an avatar. |

Prepare assets in the background and cache by hash. Start with `petOffer`, follow the `petAck` offset for `petChunk`, then use `petPlay` for cached clips and handle `petMiss`. Each clip holds up to six 48 × 48 frames within 32 KiB. All pets share a single transfer schedule. At 1,152 bytes every 200 ms, the raw chunk limit is 5,760 bytes/s before Base64, framing and other traffic. Check `expires` and `ttl` to discard stale bubbles. Desktop supplies idle lines, with independent selection timing. PNG sequences support multiple frames. Single GIF/WebP files use only the first frame.

## Regression checklist

1. Run `.\gradlew.bat -PmobileSlim :app:testDebugUnitTest :app:assembleDebug` from the Android project. Use the [slim export script](../apps/rabi-mobile/android/scripts/Export-RabiLinkMobileSlimApk.ps1). Check the embedded glasses APK in the final phone package and record both versions.
2. Save layout and recording state. Keep the phone process running during connection diagnostics. An authorized phone upgrade restarts the app. Save the current recording first, resume afterwards and verify new audio is being written.
3. Test both searches, drag, move, settings, removal and reopening a saved layout. Check the two battery sources independently. Record query, launch, matching `ready`, heartbeat and real events. Test switch reconnection and phone cold start separately.
4. Use a test layout for first pet transfer, cache reuse without retransmission, missing assets, work events, expired bubbles and measured bandwidth. Restore the original layout. This run preserved Agent activity, pending questions, received replies and glasses battery. Phone cold start and pet behavior on glasses remain unverified.
5. On API 17, check the update shortcut, five-field live preview and cancellation of unsupported previews. After upgrading to API 18, check all five sizes, snapping, Agent pages, independent movement of two pets, undo and the identity and position of each pet after reconnection.
6. Turn off Always visible. Check a selected event, timeout, retriggering, lock and unlock, and the warning for no active conditions. Save and reopen to verify both the layout and its settings.
7. Check Follow phone, System default and Manual brightness, including both slider endpoints, cancellation, undo and reopening a saved layout. Measure animation update intervals at each frame cap and check brightness through the lenses separately.
