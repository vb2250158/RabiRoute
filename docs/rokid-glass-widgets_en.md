# Maintaining RabiLink glasses widgets

English | [简体中文](rokid-glass-widgets.md) · [Rokid development guide](rokid-development_en.md)

**If installation appears to have failed, check the version of Rabi Glass on the glasses first.** On the phone, open the Rokid app, scroll through the services on Home and select Toolbox → Glasses app management. The installation callback describes one request. Verify the installed version, launch and layout acknowledgement separately.

## Checking a layout change

RabiLink 0.3.141-dev (144) and Rabi Glass 0.3.6 (17) use a complete layout on connection. With ready.widgetApi ≥ 16, subsequent saves send changed items, removed keys and optional drawing order. WidgetDelta validates a copy. The glasses reply with applied and the revision. A repeated revision only gets another acknowledgement. After each reply the phone compares the latest saved layout with the acknowledged one. Moving a widget preserves message deadlines, the running list and the pet. Removing a pet, changing its binding or switching bubble mode resets that pet.

1. Check whether the editor saved locally. A pending acknowledgement means the glasses may still have the previous layout. Retry synchronization while connected.
2. Filter debug logcat for RabiWidgets. After moving another item check Layout applied with retainedPet=true. Compare Rendered agents across heartbeats. Index 0 indicates count-only mode or no drawn detail. Verify the actual image separately.
3. Check /api/agent/thread-directory?scope=local&state=running on each online PC. RabiLink requests return local sources on that PC. The phone uses the authenticated HTTP relay with at most two concurrent reads and merges results by computer, source and thread. Check timeouts and HTTP 404 separately. While visible, the phone polls every 15 seconds with work, 30 seconds when empty, with coalesced event refreshes and backoff. Incomplete sources age out after 45 seconds. The glasses receive one row per rotation. No history is fetched.
4. Check charging independently of the percentage inside each battery outline. Test voice with new results from the active assistant. Calls and stale results are excluded. Pet speech uses the original deadline and a maximum of 240 Unicode code points. Long lines and short deadlines can scroll quickly.

## Live placement

The 480 × 640 outline marks the visible area. Drag widgets anywhere, including the center, on top of one another or past the outline. The glasses show only what fits inside. To recover a hidden widget, select it in Added and tap Move into view. Tap the trash icon to remove it or Undo to reverse an edit.

Tap Live in the upper right of the preview to see changes on connected glasses as you drag. Turn it off to return to your saved layout on the glasses while keeping edits on the phone. Tap the checkmark to save. Offline changes sync on the next connection.

RabiLink 0.3.139-dev (142) and Rabi Glass 0.3.4 (15) support free coordinates. Update both before testing. Older glasses can reject a layout that crosses the center or the edges. Live starts off. The phone checks the current session’s `ready.preview` flag. It sends only the widget key, coordinates, size and summary flag, at most once per 125 ms, with a refresh every 2 seconds. Dragging never streams pet frames. The glasses discard stale sequence numbers and draw a temporary layer. Leaving the editor stops preview. If the stop packet is lost, the layer expires 5 seconds after the last update.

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
| Editing, dragging, search and preview | `app/src/main/assets/glass-widgets.html` and native bridge `RokidGlassesActivity.kt`. Keep the preview above an independently scrolling four-column grid. Each tab has its own search. |
| Adding a widget | `shared/src/main/java/com/rabi/link/protocol/GlassWidgets.java` defines keys, sizes, migration and validation. Update the editor, event source, `WidgetView.java` and tests. Use `battery` for glasses and `phoneBattery` for the phone. |
| Startup, liveness and routing | `RokidCompanion.kt`, `GlassWidgetLink.kt` and `RokidCxrController.java` under `app/src/main/java/com/rabi/link/modules/rokid/`. Coordinate with `RabiConversationService.java` and share one CXR session to avoid disconnecting active capture. |
| Rendering | `GlassAudioClientActivity.java` and `WidgetView.java` under `glass-app/src/main/java/com/rabi/link/glass/`. Both sides use 480 × 640 logical coordinates. Keep source colors, prefer the returned `mono` or `color` profile in preview and use the edges for default positions. |
| Pets | Phone `PetAssets.kt` and `PetSession.kt`, shared `GlassPet.java`, glasses `PetPlayer.java`. Select a computer and a persona with an avatar. |

Prepare assets in the background and cache by hash. Start with `petOffer`, follow the `petAck` offset for `petChunk`, then use `petPlay` for cached clips and handle `petMiss`. Each clip holds up to six 48 × 48 frames within 32 KiB. At 1,152 bytes every 200 ms, the raw chunk limit is 5,760 bytes/s before Base64, framing and other traffic. Check `expires` and `ttl` to discard stale bubbles. Desktop supplies idle lines, with independent selection timing. PNG sequences support multiple frames. Single GIF/WebP files use only the first frame.

## Regression checklist

1. Run `.\gradlew.bat -PmobileSlim :app:testDebugUnitTest :app:assembleDebug` from the Android project. Use the [slim export script](../apps/rabi-mobile/android/scripts/Export-RabiLinkMobileSlimApk.ps1). Check the embedded glasses APK in the final phone package and record both versions.
2. Save layout and recording state. Keep the phone process running during connection diagnostics. An authorized phone upgrade restarts the app. Save the current recording first, resume afterwards and verify new audio is being written.
3. Test both searches, drag, move, settings, removal and reopening a saved layout. Check the two battery sources independently. Record query, launch, matching `ready`, heartbeat and real events. Test switch reconnection and phone cold start separately.
4. Use a test layout for first pet transfer, cache reuse without retransmission, missing assets, work events, expired bubbles and measured bandwidth. Restore the original layout. This run preserved Agent activity, pending questions, received replies and glasses battery. Phone cold start and pet behavior on glasses remain unverified.
