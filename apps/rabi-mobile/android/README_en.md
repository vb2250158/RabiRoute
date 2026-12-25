<!-- docs-language-switch -->
<div align="center">
English | <a href="README.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Rabi mobile Android project

### Navigation and All features (0.3.180-dev, 183)

The bottom tabs are Home, Messages, Voice, Agent, and Settings. Open All features on Home to find the on-device Agent, workspace, health data, screen sharing, and file access. Use Settings → Customize Home to add shortcuts. Workspace manages local Agent files. File access controls whether authorized devices can access shared files on the phone.

Android and iOS share the [mobile navigation configuration](../shared/resources/web/mobile-platform.json). It orders tabs, home shortcuts, and settings groups and identifies platform-specific entries. Android keeps its native settings panels, permissions, and system actions.

### Conversation images (0.3.177-dev, 180)

In PC Codex sessions and message history, individual images keep their proportions and groups show up to three thumbnails per row. Tap a thumbnail to see the full image. Swipe left or right to switch between loaded images in the group. Tap again or close the preview to return. Enable progress to see images Codex viewed during the task. This requires Codex plugin 0.1.77 or later on the computer. Tap a failed thumbnail to retry that image.

[Phone location recording](../../../docs/mobile-location-recording_en.md): offline system GPS tracks, a phone-entered Amap Android key, query throttling/monthly limits and daily export. It shares the all-day start/pause service; PC/Relay upload is not automatic.

This directory is the RabiLink phone companion and bundled glasses frontend project. Keep the stable path `apps/rabi-mobile/android/`; look here for APKs, the Gradle project, and mobile recording/voice-capture sources.

## Persona settings in chat

Tap the avatar or name in a persona chat to see the persona, its PC and its primary Agent. Tap the avatar to change it. The primary Agent, profile, message connectors, expression and voice, appearance, skills, shortcuts and automation sections all open as native screens. Back returns to settings and then to the original chat.

Edit the persona document, wake words and style URL, adjust desktop pet display options or switch existing automations on and off. Search skills locally and tap one to read its content. Check the device and parameters before running a shortcut. You can leave while waiting for a slow PC or retry a failed read in place. To change Agent bindings, configure connectors or edit complex rules, choose advanced web settings and sign in if prompted.

## Agent tools

In Agent services, select a PC to see its Agents and usage. The list shows the existing session directory first, then the PC’s last installation check. Unverified entries are marked as pending. A live check runs automatically if both sources are empty. Expand an Agent to check its connection and skills or tap refresh to check installations again. Installation and update actions verify the current state before making changes.

Usage details can reuse a recent summary for the same PC and date range. The phone stops polling once a result is available, even if the PC is still updating its index. With no result it retries up to twice. You can also refresh manually. Model service call records load when requested. Open the web view manually for cross-PC totals and advanced settings.

## File operations

The phone appears under **RabiLink → Connected devices**. Use the edit button to set its alias or select its name to open **Device control** with this phone's row expanded. File operations are enabled by default, with a switch on the web control page and in the Android app. For first use, grant Android's all-files access from **Settings → File operations** on the phone. This gives direct access to existing files in primary shared storage. See the [phone file API](../../../docs/rabilink-relay-server_en.md#phone-file-operations) for transfer details.

## Screen sharing

In the web remote control panel, screen consent, stopping a share, and changes to input access update the current status. With an older phone or Relay, choose **Refresh status** to check it. Screenshots and input still require the phone's current screen sharing permission.

## Home and devices

The bottom bar opens Home, Messages, Voice, Agent and Settings. From Home, start a voice task, chat with a persona or check unread messages. Use the customization button at the top right to choose a cover, a preferred persona and three shortcuts, or hide groups.

Open Devices from All features or Settings. Select an online computer to view its sessions. Tap + to add glasses, a watch or a wristband. The top-left arrow and Android Back both take you to the screen you came from.

Open **Settings → Voice and chat**. Choose **Voice assistant** to manage continuous transcription, wake context and voice models. Choose **Messages and playback** to change how often the persona reaches out, automatic playback and recording retention. Cancel a settings search to return to your previous position.

To use a voice service from your phone, open **Model services**. If a service is already saved, tap **Add service** first. Choose **Add voice service**, select recognition, reply playback or duplex voice, enter the connection details and save. For recognition and playback, choose **This phone** separately under **Voice assistant → Voice models**. Select a duplex voice service in **Duplex mode**. You can also import from a computer, then search the model library by service name or model ID.

When new messages arrive while you are reading earlier ones, the conversation keeps your place. Tap the new message count or **Jump to latest** above the composer to catch up. Your unsent draft stays in place.

If you see **Restoring the recording queue, waiting for audio** after an update or restart, the phone is checking saved recordings. Large histories take longer. You can open chats and check Agent status while this runs. Wait for **Receiving audio** before relying on the microphone to record new audio.

**Receiving audio** means microphone input is reaching the phone. **Waiting for a transcript** means a recognition request has started. If the connection times out, the phone keeps the recording and shows the timeout during retries. Home and Voice only show **Transcribing in the background** once the phone has received and saved a result.

If no recognition service is online, you can type or select a configured local recognition model under **Voice models**. Only a computer you selected explicitly can be marked offline here.

## Agent services

Consecutive messages from the same sender within five minutes share an avatar and timestamp. In direct Codex and DSH conversations, switch on **查看过程** and tap the update count to expand or collapse progress for a turn. Switch it off to see just the questions and replies.

In a role chat, turn on **查看过程** (Show progress) next to the call button. All roles on this phone share this preference. It defaults to off and is independent of Agent conversations. A running turn shows its latest update. Tap the count to expand or collapse it. The phone reads only public Codex or DSH updates linked to recent messages on the role’s computer. Leaving the chat pauses updates. Switching them off keeps replies, attachments and drafts in place.

Messages, expanded progress and PC chat history support Markdown. Scroll wide tables and code sideways, or tap **复制代码** to copy a code block. If you see a truncated preview, open **查看全文** before copying the full content. External images and web links open only when tapped. Full logs longer than 65,536 characters appear as selectable plain text.

In Messages, open a role chat to expand or collapse long messages and copy the original text. Attachments stay available when the text is collapsed.

Open a PC task to read its history in the Android conversation view. Scroll to the top to load earlier messages. The composer supports multiple lines and file attachments for local adapters. The phone checks the receipt against the original session. If delivery is uncertain, tap **核对回执** to check the original message. Retry manually once the phone confirms it was never sent. Opening Agent from a device filters the list to that computer.

Tap **Agent** to see sessions from this phone and your computers in **Agent services**. Search by task, computer or Agent, or filter by **Running**, **Waiting for reply** or **Completed**. The chart opens usage for the selected PC. The running count only includes confirmed sessions. When the first page is incomplete, the phone checks for additional running sessions in the background. Older pages keep their original sync times.

Open session details to compare the last change and sync times. If a PC is unreachable, sessions synced in the past day remain available. Home shows running sessions and requests for replies verified on a PC within the last minute. Results from each PC appear as they arrive. The page identifies offline or unreachable computers and those that need an update.

While the app is open or the message service is running, the phone subscribes to session changes on your PCs. Reconnecting or returning to the app triggers a check for missing or stale data. You can also tap **Refresh**. Switching between Home, Messages, Devices and Settings keeps loaded content available. Incoming messages preserve your reading position and draft.

Tap **New chat** and select a device and Agent. On this phone, the first message stays in the composer until you tap Send. On a PC, **Create and send** starts the session and sends the message. RabiLink checks the PC ID and GUID before opening a PC session. If the instance changed, refresh and select it again.

### First steps with the phone Agent

1. In **Agent**, tap **New chat** and choose **This phone → Phone Agent**. The first message stays in the task composer until you tap **Create and send**.
2. Select a text model. Add a service or import one from a computer if needed. New tasks have no persona by default. You can select the built-in assistant or import a persona from an online PC. Reopening a task restores its persona and chat.
3. Choose the app workspace or a folder using the Android folder picker. The Agent can read and write txt, md, json and csv files directly inside that folder. It asks before replacing files. Select skills again when switching folders.
4. Select skills from the working directory, import a UTF-8 `SKILL.md` file or write one. The Agent reads the selected instructions. Bundled scripts do not run automatically.
5. Add an HTTPS MCP service that supports Streamable HTTP, enter a token if needed and test the connection. Select the service for this task and enable MCP calls in **Task permissions**. Review the service, tool and arguments before each call.
6. Open chat settings to change the model, working directory, skills, MCP service or permissions for writing files, searching background transcripts, controlling the phone, editing glasses widgets and calling MCP tools. System permissions and action confirmations still apply.

Tap the phone icon in a task to talk while the task continues. Choose recognition and playback services in voice settings. Calls and text share one chat history. Both agents can use recent messages as context. The call Agent uses Rabi to look up capabilities or send a message to this thread. It cannot use task tools, MCP or task skills. Each agent keeps its tool calls and results private.

For example, ask the call Agent to have the phone Agent finish organizing this week's notes. The chat labels the relayed message, which can include both your request and the call Agent's suggestions. The phone Agent resumes the original task with its own working directory, skills and permissions. New requests queue behind any work in progress. After hanging up, check the same task for results and any required approvals.

Chats are stored on this phone. The selected model provider receives messages, any selected persona and the context needed for the current turn. Charges may apply. Recognition services receive audio and playback services receive the text to speak.

## Voice assistant

For delivery to a computer, select a persona at the bottom of the voice screen. Tap the active mode or **Mode settings** to adjust its options. Switching modes preserves your chats.

- **Delivery mode** sends transcribed messages to the persona chat on the paired PC. When the current phone and PC personas differ, you can check which persona will receive messages before returning to the computer.
- **Agent mode** uses a text model configured on this phone. Select recognition and speech playback services independently on the phone or a computer. Both modes can pause playback when they detect you speaking.
- **Duplex mode** connects directly to an OpenAI Realtime compatible service. Choose the model, voice and pause before responding. Set whether to interrupt speech and show captions. To add a service, tap **Add duplex voice model** and enter the full HTTPS endpoint, model ID and key. During a call, the provider receives audio, persona instructions and any applicable wake context. Usage charges may apply.

Ask the voice assistant to draw a flowchart or turn data into a chart. The drawing appears in its reply. Tap **Enlarge** for a closer look. Persistent drawings stay at the top of the conversation and remain in the original reply after closing. [Canvas format and presentation](../../../docs/assistant-visual-canvas_en.md)

Tap **Voice** in the bottom bar and turn on the switch beside the title. Grant microphone access on first use. Background transcripts belong to no persona. Updated phones and the Web interface connected to the same assistant PC share one switch. Turning it off on either side stops capture on connected devices when they sync. The phone indicates pending sync while offline. Saved records stay available. Enabling the phone does not turn on the PC microphone.

Open **Settings → Transcription order** to prioritize recognition PCs. Under **Voice models**, search for this phone, a PC or a model and tap **Use selected model**. Tap the microphone to talk. Expand **Background transcription** to see the latest 12 entries or tap the history icon at the top for saved records. The foreground service maintains the connection while the assistant is on. The phone keeps pending recordings and retries automatically. Open the app to resume capture after a reboot or a system microphone pause.

An explicit recognition device and model selection applies to Delivery and Agent modes and new background recordings. Otherwise, background transcription follows ASR PC priority. Managed speech services can start and load installed, enabled models on demand for recognition and synthesis. An offline PC, removed model or disabled sharing needs attention before processing can resume.

When a computer handles recognition, the phone reads each audio shard in order and streams the recording as a single transcription request. The encrypted tunnel adapts to the receiver’s speed without a total recording size limit. When you pick a PC and model, the phone checks that PC’s access and online status directly. If the initial handshake times out or is incompatible, the phone verifies the original PC through the relay. Live recognition with a selected model and background transcription can both send binary audio within the speech relay’s request size limit. Recordings stay on the phone for retry until a transcript arrives.

In **Voice Assistant → Background transcription → Sensitivity**, choose high sensitivity, standard or noise resistance. Expand fine adjustments to tune the start and transcription thresholds, silence timeout and maximum duration. The preview estimates the segment count from the last 12 seconds of levels or a labeled example when no fresh levels are available. Cancel keeps the existing values. Adjust conversation mode and wake context separately under **Settings → Live conversation**. A lower start threshold picks up softer sounds. Both Android and PC use the noise-adjusted threshold for starting and ending each segment. The peak must reach the transcription threshold and the total voiced time must reach the minimum before a segment is saved. Changes apply to the next segment. The microphone remains open for background listening. The controls do not change wake words or live calls.

The foreground service keeps transcribing when the screen locks or you leave the assistant. Turning off the assistant stops and saves the recording. Live conversation shares that microphone with background transcription. Utterance recognition shows a waveform and streaming recognition shows live text. Leaving the assistant ends the live conversation while background transcription and previously accepted PC tasks continue.

In **Delivery mode**, choose a persona and speech services on the paired PC. The phone uses that persona’s persistent conversation. Under **Voice models**, follow the PC settings or choose a model on this phone or an authorized computer separately for recognition and playback.

Configure wake words in the persona settings on the PC. With the assistant enabled, the phone listens for a keyword while the assistant is visible. The bundled model detects Mandarin and English wake words. The paired PC can also recognize them. Say the wake word or tap the microphone to talk. Ending the conversation or leaving it idle returns to standby. Background transcription continues when you leave.

Under **Voice → Wake context**, choose how many entries to include automatically (0 to 32, default 6). Only the first utterance after a keyword wake uses transcripts from the preceding 90 seconds. All personas share the setting. Set it to 0 to skip automatic context. When needed, the assistant can look up older background records tagged after the upgrade on the computer that received them.

In Delivery mode the phone and PC share the persona chat. You can type a message, load older messages, or confirm clearing the conversation and model context on both devices. **Stop current playback** silences the current reply while its text continues. **Mute playback** controls future replies.

Android keyword listening keeps the last 950 ms of audio in memory before the volume gate opens and allows approximately 950 ms of quiet during active keyword recognition. The volume gate still applies. A keyword found in the buffered audio lets live recognition recover a command that started before the gate opened.

When the PC confirms its local recognizer is ready, it can transcribe speech buffered during wake-up if the phone's sample rate is incompatible with live recognition. The phone displays the check in progress and refreshes its controls when the recognizer becomes available. While the live connection is opening, Android buffers speech after the wake word and sends it in order once the recognizer is ready.

If the first command after keyword wake falls back to local transcription on the PC, Android keeps up to four seconds of quiet audio and includes it when speech crosses the existing volume gate. After the first valid result, capture returns to its usual short pre-roll.

The slim export below includes handset keyword detection. For direct Gradle builds, supply `-PmobileWakeAar` and `-PmobileWakeModelDir` together. Gradle verifies the runtime, weights, and token-table hashes. Builds that omit both properties support manual live voice and wake-word detection through transcription on a ready paired PC. [Official Android runtime](https://github.com/k2-fsa/sherpa-onnx/releases/tag/v2.0.2) · [Bilingual keyword model](https://k2-fsa.github.io/sherpa/onnx/kws/pretrained_models/)

For emulator acceptance, assemble `:app:assembleDebug` and `:app:assembleDebugAndroidTest` with `-PmobileSlim -PmobileTestRunner=com.rabi.link.test.MobileAssistantInstrumentation`. Install both APKs on the test emulator and run `adb shell am instrument -w com.rabi.link.test/com.rabi.link.test.MobileAssistantInstrumentation`. The instrumented test uses Android’s actual permission, browser capture and playback with a generated input and fixture recognition, model and synthesis responses. If isolation is required, follow the [phone test packages](#phone-test-packages) procedure.

### Phone test packages

- Use `com.rabi.link` for routine acceptance on an emulator or a dedicated test device. On a personal phone, install in place only within the authorized scope, with a compatible signature and version, to preserve app data. Use an emulator or a test device if the signatures differ or the test requires clearing data.
- For hardware acceptance that requires installing apps side by side, reuse an existing isolated package. `-PvideoAcceptance` builds `com.rabi.link.videoacceptance` with the label `Rabi 视频测试` (Rabi video test). `-PmobileAssistantAcceptance` builds `com.rabi.link.assistantacceptance` with the label `Rabi 语音助手测试` (Rabi voice assistant test). Use one isolation flag per build. The instrumentation package ID adds `.test` to the corresponding app ID.
- Record the target device, existing package IDs, and the packages installed for this run. After a pass, failure, or cancellation, collect the evidence, uninstall the isolated and instrumentation packages installed temporarily for the run, and verify with `adb shell pm list packages`. If the device is offline, record cleanup as pending. Confirm the scope with the user before cleaning up pre-existing packages and their data.

## Recording and devices

To verify Agent events on the same LAN, build and install the isolated app and instrumentation with `-PmobileSlim -PmobileAssistantAcceptance -PmobileTestRunner=com.rabi.link.test.AgentEventsInstrumentation`. From the repository root run `node --import tsx apps/rabi-mobile/android/scripts/Test-AgentEventsOnPhone.mjs <serial> <pc-lan-ipv4> <phone-lan-ipv4> both`. The fixture uses temporary keys and a test session. It verifies the subscription, a directory change and the resulting running state over direct LAN and peer-to-peer connections. LAN negotiation uses signed, encrypted signaling between authorized devices. Remove both temporary packages after testing.

Agent, chat and glasses video initialize WebRTC once per Android process, even when several PCs connect at the same time. Use the isolated test build above with `-PmobileTestRunner=com.rabi.link.test.MobileUxInstrumentation`. Run `adb shell am instrument -w -e webRtcStartupOnly true com.rabi.link.assistantacceptance.test/com.rabi.link.test.MobileUxInstrumentation` and check for `12 passed` and result code `-1`. This test creates and disposes connection factories without joining a live session or opening the microphone.

[All-day recording integration](../../../docs/rabilink-all-day-recording_en.md) is in progress: one `RabiConversationService` owner coordinates phone, glasses and health. Separate local-audio/video/device-status services have been removed; video uses an ordinary controller, audio the durable spool, and health a master-permission/window-bound controller. The [UI guide](../../../docs/rabilink-mobile-recording-ui_en.md) separates source changes from historical device evidence. Video audio is derived only after stop; PC transcription-only capability/worker fencing is connected in source, with unsupported work deferred. CaptureId read-only association manually refreshes at most 200 results over the last 24 hours by processedAt; missing IDs are not guessed. Health unifies capture/status only; complete history remains on PC. Opening the app restores capture only when the saved recording switch is enabled, subject to microphone permission and Android boot restrictions. A disabled switch remains disabled. Source removes the application recording-capacity limit and pauses only for insufficient physical free space. History is cached after the first read and updated incrementally on file changes, without recurring loading/update messages. Automatic phone-original cleanup requires a strong [PC archive](../../../docs/mobile-recording-archive_en.md) receipt plus verified remote history and audio readback; transcription or transport ACK alone cannot authorize deletion. 0.3.72-dev (75) has been installed in place; see the recording UI acceptance scope below. These UI checks do not establish acceptance of every hardware or archive path.

[Offline glasses recording and live preview](../../../docs/rabilink-offline-recording_en.md): native glasses streaming to the phone, local preview, segmented recording and replay; implementation and device verification are in progress.

> Status: experimental app. This is the primary Android project for the RabiLink phone companion and embedded glasses frontend. Xiaomi Health, Rokid, and ADB diagnostics remain available, while several hardware paths still require real-device acceptance.

The separate `glass-video-app/` recorder is bundled with the phone debug build; automatic installation has not passed device acceptance. Read [Rokid development sources and troubleshooting](../../../docs/rokid-development_en.md) and its skill entry before changes. CXR-M is excluded; commercial-integration suggestions in older research no longer apply.

Users install one phone APK. The project also builds the glasses frontend that the phone delivers through the CXR workflow. Hardware probes remain under advanced diagnostics instead of defining this project as an example:

```text
com.rabi.link
```

## Glasses widgets

Open **Settings → Glasses widgets**. Tap the row to edit offline. Enable “随手机启动” to launch the glasses app with RabiLink. Grant access on the phone and keep Wi-Fi on for installation.

Use the grid icon to compare widget sizes. Use Display conditions above the canvas to set global and individual rules. Each running session has its own source.

- **Agent questions**. New questions delivered to RabiLink show the prompt and the first two choices. A plus sign shows how many more choices are available. Answer or skip on the phone. The notice closes on successful submission. Prompts available only on a computer stay on that computer.
- **Task completion**. Add this widget on its own. A checkmark and session title appear for five seconds by default. Larger sizes include the computer and agent. Simultaneous completions appear in sequence. Agent activity is optional.
- **Voice assistant**. The microphone and its level bars appear only while a recording segment is open, including short pauses. They disappear between segments even when the phone is listening. A segment may still be discarded if too short or too quiet. The pen moves when a new recording is sent for transcription. The result replaces the icon with text alone. Longer results page within the chosen duration. Mini and icon-only layouts hide transcripts.

RabiLink slim `0.3.165-dev (168)` bundles Rabi Glass `0.3.13 (24)`. Tap the download icon at the top right, review the versions and confirm the update in the dialog. Open Rokid (打开乐奇) launches the app. Go to Home → Toolbox → Glasses app management to check the installed version.

In Custom, copy the developer instructions into a computer Agent conversation and add your request. Preview the returned widget, install it on the phone, then place it on the glasses layout and save. Compatible packages update independently. See [widget examples and troubleshooting](../../../docs/rokid-glass-widgets_en.md).

- **Add widgets**. Search the library or Added tab. Each uses a scrolling four-column grid. Tap a tile or long-press and drag it into the preview. A layout holds up to 16 widgets.
- **Arrange**. The 480 × 640 outline marks the visible area. Move widgets past the edge or into the center. Toggle the magnet on the left to disable snapping. Select a hidden widget in Added and use Move into view to recover it.
- **Resize**. Choose Mini, Small, Standard, Large or Detailed and check the preview above. Mini simplifies the content. Increasing the size restores the previous setting.
- **Brightness and animation**. Tap Display conditions (显示条件) above the preview. Keep the glasses’ system brightness, follow the phone brightness percentage or adjust manually from 0% to 100%. The animation cap is 15, 30 or 60 fps, defaulting to 30. The hardware refresh rate stays unchanged.
- **Visibility**. Choose Always on, Widget trigger or Phone screen off in the global settings. For updates only while the phone screen is off, choose Widget trigger and enable Only when screen off. Under widget settings, pin each widget or show it for 1–30 seconds on an event. The clock can trigger every minute or on the hour. Try the result in the preview, tap Done and save with the checkmark.
- **Anchors**. A multi-row Agent list near the bottom grows upward. Dragging suppresses entrance animations.
- **Agent activity**. Show the count or one to five running sessions per page. Auto shows two rows at Large and three at Detailed. A pinned count shows 0 for confirmed idle and a dash while waiting for fresh data. Keep the first page or rotate every 3, 5 or 10 seconds.
- **Pets**. Add pets repeatedly from the library. Select an online computer and a persona with an enabled avatar for each. Choose Avatar only, Simple bubble or Desktop style. Simple shows one line beside the pet. The desktop style places a rounded speech bubble below pets near the top and above pets elsewhere. Both styles use the same speech and expiry time. Avatar size is independently adjustable to 36, 48, 64 or 80, with 48 as the default. Mini preserves the bubble selection. Find individual pets by name and number in Added. The preview uses a sample line and the first frame. Idle speech follows the persona settings and expires independently. Cached animations play on events.
- **Live preview**. Tap Live at the top right of the preview. Turning it off returns the glasses to the saved layout and keeps the phone draft. Tap the checkmark to save. Offline changes sync on reconnection. API 17 supports the default pet only. Update the glasses before testing additional pets, scaling or multiple rows.

## Skins and appearance

Open **Settings → Skins and appearance** to choose System, Light (Clear Teal), or Dark (Night Teal). Changes apply immediately, survive restarts, and affect only this phone. Recording, the timeline, messages, settings, platform dialogs, and system bars share the selected skin. Video areas keep a dark background. The current application labels are in Chinese.

Common actions use consistent vector outline icons: search, back, calls, attachments, send, record navigation/live/refresh and conversation actions. Icon-only controls retain accessibility labels and touch targets of at least 48dp. All three bottom tabs show icons and names. Settings groups appearance, recording devices, connections/computers, speech/messages, diagnostics and advanced tools. Connection forms and diagnostics are initially collapsed, with connection expanded for first-time setup. Device tools use two rows on narrow screens.

The app opens on Home. Tap **Messages** to search conversations or open Voice Assistant, persona chats and message history. Long-press a conversation for a bottom action sheet offering pin/unpin, mark read/unread and copy conversation ID. Pinned conversations appear as full rows at the top with their latest-message preview, timestamp and unread badge. Unpinning returns them to the ordinary list sorted by latest activity. Unread badges and local pin state survive reopening. For personas with the same name, the list shows the source computer next to the name. The latest message appears below. Long-press a conversation to see its destination computer and route. Android `0.3.71-dev` (74) replaces the earlier three-column grid with full conversation rows.

A persona chat shows the persona computer's online status, computer name, and bound session activity below the name. It also distinguishes unconfigured or missing sessions, unreachable Agents, and query timeouts.

During Android builds, `scripts/generate-mobile-theme.mjs` generates colors from WebGUI's `ribiwebgui/src/themes/{light,dark}/tokens.css` into `app/build/generated/mobileTheme/`. Do not edit generated files. Importing WebGUI custom skins is not currently supported on mobile.

During Android builds, `../shared/motion/generate-motion.mjs` generates motion values from `../shared/motion/motion.json` into `app/build/generated/mobileMotion/`. Do not edit generated files. The native shell reads `RabiMotionTokens` through `RabiMotion`; with the system "remove animations" setting on, every translation and scale stops. Haptics appear only on confirmation-class actions and follow the system touch feedback setting.

During Android builds, `../shared/layout/generate-layout.mjs` generates layout values from `../shared/layout/layout.json` into `app/build/generated/mobileLayout/`. Do not edit generated files. `RabiMobileUi` reads radii, text sizes and spacing from `RabiLayoutTokens` instead of per-call literals.

Recording and device cards use 8dp gaps between controls; skin previews have a 12dp gap before the selection button. Shared bottom navigation includes outer padding and gaps between destinations, highlights only the current page in teal, and keeps touch targets at least 48dp tall.

## Current product route (2026-07-20)

The project now builds one phone companion and one glasses frontend:

```text
glasses com.rabi.link.glass
  <-> audio/media/status only
phone com.rabi.link
  <-> Relay, selected PC, cursor, and glasses settings
RabiLink Relay
  <-> Rabi PC glasses endpoint owns ASR, TTS, Agent, and action gates
```

- `GlassAudioClientActivity` is the default glasses entry. `glass-app/` is the glasses application module; the primary path handles audio, media, status, and HUD presentation without running ASR/TTS locally.
- **Messages → Message history** opens history for the selected PC and persona. **All-day recording** opens the message and screen capture timeline. **On-device capture** offers capture controls and replay. Recordings load one page at a time. Leaving the page stops loading that history and keeps background recording running. Recording devices is also available from Settings. Messages lists personas and conversations from every PC in the current RabiLink application, including unconfigured or disabled chat entries. It keeps the last catalog for offline computers. Messages and calls use the computer that owns the conversation. Persona configuration, names and avatars remain owned by that computer. See [mobile voice calls](../../../docs/mobile-voice-call_en.md).
- When you reopen **Message history**, **Agent deliveries** can show up to 30 conversation titles and timestamps from the phone's private cache for up to 24 hours. You can open a conversation once the PC verifies access. The visible conversation list updates when the selected PC saves new history.
- The recording correction is in progress, without completed tests, deployment or device acceptance: Android segments according to PC `MicrophoneConfig` rules for 100 ms frames, 1500 ms in-memory pre-roll, onset/continuation thresholds, adaptive noise estimation, minimum accumulated voiced duration, trailing silence and maximum segment duration. It saves acoustically valid segments and calls the PC only for transcription; ASR and voiceprints do not run on the phone. Empty ASR text does not mean acoustically invalid audio. Pause `finish` uses the normal minimum-validity threshold, unlike the PC stop path that can use `min=0`. Historical Agent streams retain the restricted `audio-streams/rabilink/start|chunk|stop` contract and frozen `routeProfileId`; they are not a requirement to upload all newly captured audio. Transcription-only capability/worker fencing is connected in source, pending final regression; unsupported work is deferred rather than downgraded to Agent delivery. Stream start submits stable `source_device_id` separately from transient `stream_id`, so normal replies target the real device rather than an audio-suffixed stream identity. `/api/rabilink/speech/messages` remains compatibility/debug only; spoken output is synthesized by Rabi PC TTS and streamed back as PCM when requested.
- The glasses HUD shows explicit Connect / Listen / Upload / Speak / Paused / Error states. The phone sends `PLAYBACK_BEGIN → PCM → PLAYBACK_END` over the same ordered Classic-BT channel. The playback worker does not accept PCM until the main thread has confirmed capture is paused, preventing the beginning of TTS from being recorded back into the microphone. Glasses validate message identity and PCM length and return `played` only after the `AudioTrack` playback head reaches its marker; Activity destruction reports an unfinished playback as `playback_failed`. Legacy PCM without BEGIN/END may still play for compatibility but is never reported as confirmed playback.
- Photos are wired as message attachments. [Direct phone-to-PC video](../../../docs/rabilink-direct-video_en.md) now has a verified physical-phone data channel; the glasses Phone SDK Bluetooth connection still fails and no camera frames have arrived. Only explicit video builds include the video SDK. Video never uses Relay or a TURN fallback.
- Persona avatars are served through the Manager's controlled avatar endpoint and proxied by Relay. The phone caches only the proxied binary and opaque version. Conversation metadata and local messages render immediately; avatars load independently and expose loading, cache-validation, stale-cache, and unavailable states. A `persona_avatar_changed` SSE event refreshes only the matching persona.
- During the short retry delay after an avatar refresh fails, the phone can still restore the previous image from disk. Saving a new avatar evicts the least recently read or written disk entries to keep the cache within 128 images and 32 MiB.
- The computer archive picker, ASR settings, and voice-assistant model machine picker show the last computer list for the current connection while refreshing it. The preview expires within 24 hours. Online status, selection, and saving use the current successful read.
- `RabiConversationService` owns the message cursor, notifications, and phone/glasses I/O. `RabiPhoneAudioCapture` owns the wake lock, stall detection, bounded restart, and health metrics. The in-progress correction validates audio in memory before persistence: only acoustically valid segments, not pure silence or segments below the minimum voiced duration, are fsynced into phone-private dynamic `.partial` shards and atomically sealed with a monotonic id, timestamps, byte count, SHA-256, and upload state. Capture does not wait for Relay/PC/network I/O. Transport is confirmed only after a matching `sequence + chunkId + accepted_bytes + sha256` acknowledgement. New record shards are not automatically deleted by legacy transport retention; automatic rolling deletion is not implemented.
- `AllDayRecordingSettings` is the one persisted source of truth, separating audio/audio-video/health-only, phone/glasses source and running/paused. Switching to glasses pauses the phone microphone first. Glasses PCM starts only after a real glasses Bluetooth connection event; before connection or after disconnect, capture stays paused with a visible reason and never silently falls back to dual capture. The runtime card refreshes from service broadcasts and shows connection, selected Route/persona, capture, glasses, reliable queues, and the latest error without one-second business-state polling.
- The current review correction requires the event list and timeline to show every saved recording, without filtering by nonempty ASR text. Valid segments remain playable in local-only, pending, processing, failed and empty-transcript states. Failures expose a reason; empty text never justifies hiding or deleting audio. Existing recordings remain intact without bulk deletion. Only transcription is delegated to the PC; ASR text does not determine acoustic validity. Tests and device acceptance remain pending, and offline states must not appear as live success.
- Users can choose `Agent decides / Quiet / Balanced / Proactive`. The value is durably queued as an explicit preference observation and attached to phone text, control, media, and audio-stream metadata. Neither the App nor Relay converts it into a fixed intervention rule. No interruption, preparation, prompt, recommendation, confirmation, or action remains a PC context/Route safety/target-Agent decision.
- Phone-private reliable queues use fsync plus atomic replacement. Startup removes incomplete temporary files; malformed JSON or missing media binaries are moved into quarantine with a visible error so later queue items can continue.
- AIUI feature work is paused; old speech probes remain historical diagnostics only.

The embedded glasses APK is installed by the phone CXR workflow, so the user still installs only one phone APK.

Follow-up integrity corrections are still in a local build and have not passed deployment acceptance: complete valid segments must pass `expectedBytes` / hash validation and the `prepared` / `committed` gate; partial data remains `deferred` without automatic ASR. Derived video audio uses the same splitter and stable event IDs based on source offsets. v2 freezes the policy; legacy complete work is retained, while legacy incomplete work requires explicit recovery. Idle settings update at 100 ms boundaries; active utterances retain frozen settings. A first-frame-anchored sample clock supplies event timestamps rather than back-calculating from the completion wall clock. The early deployed package's evidence from 179 unit tests and a visibility/pagination fixture test containing 205 recordings does not cover these changes; see the [segmentation and recovery contract](../../../docs/rabilink-mobile-recording-ui_en.md#audio-event-splitting).

Diagnostics distinguish capture health from valid-segment persistence; see [mobile audio health evidence](../../../docs/mobile-audio-health-evidence_en.md). For optional diagnostics of the always-on audio path, run:

```powershell
.\scripts\Test-RabiMobileDurableAudioSoak.ps1 -Serial <adb-serial> -Mode Offline -DurationHours 24
.\scripts\Test-RabiMobileDurableAudioSoak.ps1 -Serial <adb-serial> -Mode Online -DurationHours 72
```

Acceptance of acoustic filtering must use known input containing valid sound and silence. Persisted sequences need not advance during pure silence; that alone does not indicate stalled capture. Offline persistence acceptance uses phone-local `lastWrittenAt`, `nextSequence`, and `rejectedBytes`; online acceptance additionally requires `lastUploadedAt` and the RabiSpeech sequence to advance. The monitor reads metadata and counts only, never tokens or PCM. `Start-RabiMobileDurableSoak.ps1` runs a recoverable 24-hour offline phase followed by a 72-hour online phase and restores the captured network state in `finally`. Short fault injection does not count as either long soak.

Each app installation creates its own stable `rabi-phone-*` device id and reuses a stable audio stream id across reconnects. Several phones register automatically with RabiSpeech and may remain online together; a later phone never steals the input selected in the speech-service page. Only the selected phone feeds VAD/ASR, while a temporarily offline selection is retained and resumes after reconnect.

`AllDayRecordingSettings` unifies `mode=audio|video|health`, `source=auto` (automatic audio; glasses for video), `processingPolicy=local_only|transcribe|agent`, and `running/healthEnabled/uploadEnabled/autoResume/windowStartedAt`. Upgrades default to `running=false`; the transcription default does not start capture. Version 0.3.57-dev (60) removes the former app-entry behavior that enabled recording. Refreshing the conversation directory preserves original message ownership; messages without a persona remain in their original legacy group and are not assigned to the newly selected persona. The legacy startup-voice switch is no longer a second capture authority. `autoResume` persists the user switch; `running` represents the current capture request. Runtime failures preserve the switch; explicitly disabling recording cancels restoration. Boot restores background transport and posts an app-opening notification. A foreground app launch resumes enabled recording when microphone permission is granted. Vendor autostart restrictions may require enabling app autostart; the app does not force-open its UI or bypass Android microphone restrictions.

The current correction replaces full-stream persistence with Android acoustic segmentation and valid-segment-only storage. Continuous capture does not mean continuous saving; pre-roll stays in memory. The reliability and recovery rules below apply to accepted valid segments and retained historical shards, not a requirement to persist silence. The audio callback only enters a bounded receive queue, while a dedicated single writer owns `.partial`, `fsync`, atomic sealing, and explicit backpressure gaps. Each shard keeps a stable sequence, `chunkId`, source, Route, byte count, checksum, and upload state. A process restart recovers a partial only from its durable ownership sidecar. Corrupt metadata, missing PCM, and checksum failures quarantine the related pair, write a stable gap, and unblock later shards; quarantine counts toward the storage watermark and is deleted only after an explicit user confirmation in Audio & Transcripts. Android connectivity events or a restored RabiLink SSE connection wake upload immediately. While Android knows the device is offline, transport waits on the system network event gate. Each queued shard is uploaded only through a stream matching that shard's source and Route. RabiSpeech persists the processed `source + chunkId + bytes + SHA-256` tuple in a local idempotency ledger, so replay after a lost ACK and RabiSpeech process restart is acknowledged without entering ASR twice. Reliable text/media/receipt facts remain until acknowledged. PC-finalized ASR segments and Agent TTS follow the RabiSpeech contract: per-file 24-hour caching plus daily JSONL metadata with safe relative paths and expiration times.

The Devices page exposes Wearable Health settings with a Health Connect or “Xiaomi Health (PC ADB Companion)” source selector, stable device identity, sync/lookback periods, thresholds, cooldown, and sleep-state alerts. The Health Connect source collects heart rate, sleep, and steps together; steps are aggregated per local calendar day under a segment-independent stable ID, so re-reading the same day is deduplicated downstream rather than double-counted, and steps never trigger heart-rate or sleep alerts. An obtained Xiaomi authentication key is AES-GCM encrypted through Android Keystore and remains phone-local. Health Connect prefers manual, startup-recovery, or platform events. Xiaomi's ADB Provider exposes no reliable change notification, so an explicitly enabled PC Companion keeps a low-frequency poll at the phone-configured minute-scale interval. The sole `RabiRouteHost.exe` owns that Companion through the Manager plugin kernel and a generation process lease; `/meta` plus both identity headers fence the dynamic READY endpoint, with no logon task and no saved or guessed Manager port. Structured samples enter the RabiRoute health timeline instead of the conversation ledger. See [`../../docs/rabilink-wearable-health_en.md`](../../../docs/rabilink-wearable-health_en.md).

### First-run setup and failure guidance

- On first launch, version 0.3.178-dev (181) defaults to the official Relay at `https://rabiroute.cottongame.com`. Enter your username and password to sign in. To use a self-hosted Relay, expand Server settings and enter the HTTPS address. Choose Restore default to switch back. Changing the address clears the password field. Choose an application if several are available. Home, records, messages, and settings open after successful verification.
- Signing out keeps the last server address. To switch servers, sign out, edit the address, and sign in again. Verified accounts retain access to local messages during brief network outages. If the server rejects the current session, the app returns to sign-in.
- After an upgrade, the phone verifies the account that owns its saved connection and signs in automatically, keeping the original application and computer selection. If verification fails, the login screen offers a retry and account sign-in.
- The phone can restore a verified connection on later launches. Use Connection and computers in Settings to choose a Rabi PC in the current application.
- The page header only summarizes overall state. When a field fails, its reason, expected value, source, and fix stay directly below that field instead of forcing users to map a separate “why” section back to the form or rely on transient toasts.
- Common fields, selectors, and actions share one Rabi mobile component scale. Device IDs, controlled polling/lookback windows, model fields, and thresholds are hidden under Advanced settings by default.
- Wearable setup prefers Health Connect and can generate a stable device ID and source name. Save and enable validates RabiLink, the system Health Connect provider, or the Xiaomi key first; if a prerequisite is missing, it saves a disabled draft instead of claiming that sync succeeded.
- The Rokid screen defaults to a six-step connection guide: automatic environment check, phone permissions, Rokid authorization, link, glasses-side installation, and launch. The SDK matrix and logs are collapsed; steps that require system confirmation explain why they cannot be completed silently.
- The test center, RabiRoute SDK, Xiaomi BLE/cloud, Provider-boundary, and OAuth screens now share the Rabi component system. They are explicitly labeled as advanced diagnostics, and raw logs stay collapsed so first-time setup never depends on developer pages.

### Everyday chat and navigation

Persona chats show Received by host once the host records the message and Delivered once the Primary Agent accepts it. If processing ends without the Primary Agent's receipt, the app shows Delivery unconfirmed. After reconnecting, the app checks pending deliveries using their original message IDs.

- When an Agent asks a question, tap an option to submit it immediately. You can also write an answer in the final field and tap Send below it or use the keyboard's send action. Skip question tells the original session you skipped it.

- The Messages header displays the signed-in account's avatar and nickname. Accounts without a nickname show their username. Tap the status below the nickname to choose Online, Away, Busy, or Do Not Disturb. The RabiLink server saves the status per account so all devices with that account can read it. The phone shows the last profile while offline.
- Tap your avatar in the Messages header or next to your own message to open Profile, change your avatar, or edit your nickname. Saving updates the profile shared by the phone and PC. Sign out at the bottom of Profile to disconnect RabiLink, stop all-day recording, and clear saved connection credentials on this phone.
- Search stays visible above conversation rows, which show an avatar, name, latest message, time, and unread count. Touch and hold a row to open its actions. The chat header identifies the other participant and offers a voice call. Adjacent messages from the same sender less than five minutes apart use tighter spacing and joined bubble corners, with an avatar at the start. Queued, sending, and failed messages stand on their own. Timestamps appear in separators when the day changes or there is a pause of at least 30 minutes. The list and chat share formats such as `17:35`, `昨天 17:35` (yesterday), `12/09 17:35`, and `2025/12/09 17:35`. The delivery notice clears once the destination confirms receipt. Picture and file shortcuts sit below the composer. Back restores the list's search and scroll position.
- Messages updates when conversation data changes. Persona avatars are cached by version, and the last successful image stays visible while a newer one loads.

- Settings' “电脑与 Agent 设置” (Computer and Agent settings) opens the Relay `/manage` home in a browser, not the PC currently selected on the phone. Sign in with a Relay management account, select the target computer, then open its WebGUI to configure supported Agent models, sessions and other settings. Browser management login and the phone's mobile login code are separate authorization contexts. Skill / MCP configuration and loading require support from the actual Agent host; the phone does not currently manage them directly, and opening the page does not prove tools are active. This change only corrects wording and guidance: it creates no phone-side copy of PC settings and expands no mobile proxy permissions. APK build and physical-device page acceptance for this change remain pending.

- Messages selects only actual enabled routes with an enabled `rabilink` adapter. Persona-only setup rows, disabled routes, and health routes are excluded. Configuration problems remain available in settings and conversation details.
- Rows retain two lines: an avatar at left, persona name at the left and computer name · route name at the right of the first line, latest-message excerpt at the left and message date or time at the right of the second. Avatars load independently; read positions remain scoped per route. Page and system Back return to the same list position.
- Draft and read position are scoped per conversation. Opening one persona never clears another; legacy messages without a Route migrate to one deterministic conversation.
- Normal chat no longer contains a persona dropdown or Configuration Assistant mode. Known fields are edited where they belong in Settings/remote WebGUI; unknown fields use a separate assistant launched from Settings.
- The all-day owner maintains one persistent status notification opening the recording entry. Replies use independent dismissible message notifications deep-linking to `routeProfileId`, without overwriting capture status.
- At the default font size the single-line composer and Send button are both visually 43dp tall. The composer and Send button retain touch targets at least 48dp tall, and longer drafts expand up to five lines. Text and media report queued, sending, handed to Rabi PC, or a concrete failure instead of treating queue insertion as delivery.

An embedded glasses-side test APK, `com.rabi.link.glass`, is bundled for CXR CustomApp experiments. It is a test payload installed by the phone-side workflow, not a second phone application for users.

## Current conclusions

The Xiaomi path is an evidence probe. Public BLE/GATT inspection, Health Connect empty-result verification, and Provider permission-boundary tests are useful. Real-device ADB checks now read the latest local heart rate plus a current sleep report and stages, but a stable background API for full-day or historical heart-rate lists has not been established.

The Rokid phone module uses CXR-L for authorization, connection, CustomView, audio, photos, controls, and device status. The former independent status service has been removed in the all-day refactor; device status is coordinated under the single owner, and actual battery/charging callbacks still require device acceptance.

Historical AIUI traffic reached Relay through the paired phone's network proxy; that product route is now paused. In the native-app route the phone explicitly serves as the glasses backend, while Agent ownership, the conversation ledger, and PC configuration truth remain on Rabi PC.

The shared Android SDK can publish record-first portable observations and read broadcast or targeted downstream messages by independent cursor. The probe does not silently start a microphone or pretend to be an unlimited background service.

Native Rokid speech remains unclosed. CXR CustomApp and CustomCmd work, but Glass SDK services were unavailable in the tested environment. The 32-bit glasses-side RokidAiSdk package passed asset, ABI, and permission readiness but still requires legitimate voice-product credentials and real service acceptance.

## Application structure

Records combines capture control and replay; its upper-right action opens recording devices. Messages contains conversations and chat. Device connection pages handle PC, health and glasses authorization without creating another capture owner. Hardware/API probes live in a separate Advanced Diagnostics center.

- `bridge/` defines `DeviceModule`, `Capability`, `ProbeResult`, `BridgeEvent`, storage, and module registration.
- `modules/xiaomi/` contains BLE, GATT, Health Connect, local Provider, cloud OAuth/SDK, evidence export, and related test screens.
- `modules/rokid/` contains CXR-L authorization, link state, CustomView, audio, images, controls, device status, and native-voice experiments.
- `modules/rabiroute/` exercises the shared Android SDK and RabiLink contracts.
- `glass-app/` builds the embedded `com.rabi.link.glass` test APK.

The phone app requires Android 12 or later (`minSdk 31`).

## Build

Use JDK 17 and the repository Gradle wrapper:

```powershell
.\gradlew.bat :app:assembleDebug :glass-app:assembleDebug
```

The wrapper pins Gradle 8.6, downloads it from a public China-accessible mirror, and verifies the official distribution SHA-256. Outputs are `app/build/outputs/apk/debug/app-debug.apk` and `glass-app/build/outputs/apk/debug/glass-app-debug.apk`.

The slim phone APK includes handset keyword wake by default. Supply the official `sherpa-onnx-static-link-onnxruntime-2.0.2.aar` and the locally provisioned `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` directory when exporting.

```powershell
.\scripts\Export-RabiLinkMobileSlimApk.ps1 -JavaHome "<JDK 17>" `
    -MobileWakeAar "<path>\sherpa-onnx-static-link-onnxruntime-2.0.2.aar" `
    -MobileWakeModelDir "<path>\sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20"
```

Pass `-WithoutMobileWake` to build a slim APK without the handset keyword model.

Use `-SkipBuild` to validate and export an existing `app-debug.apk`. It expects the keyword-wake payload by default. Add `-WithoutMobileWake` when exporting an existing APK built without that payload.

```powershell
.\scripts\Export-RabiLinkMobileSlimApk.ps1 -SkipBuild -JavaHome "<JDK 17>"
```

The exporter runs JVM unit tests and a full APK build, then checks arm64-v8a, zip alignment, Android v2 and v3 signatures, and isolation from the optional Rokid SDK in DEX. It verifies seven keyword-wake entries and rejects extra model assets. The finished APK has a 70 MiB base limit. The wake payload has separate limits of 16 MiB compressed and 30 MiB expanded. The bundled glasses APK has limits of 8 MiB compressed and 20 MiB expanded. Full speech recognition and synthesis run on the selected PC.

The verified output is `app/build/outputs/apk/debug/RabiLink-Android-<versionName>-verified.apk`. The JSON receipt includes package and version metadata, resource checks, signatures, size, SHA-256, and the absolute output path.

Some RokidAiSdk experiments expect local AARs or assets under ignored `out/reference/` paths. Missing proprietary assets may prevent those variants from building or becoming ready. Do not commit credentials or licensed binaries without redistribution permission.

## What the probe can test

- BLE advertisements, standard device information, battery, and public GATT characteristics.
- Xiaomi Health Connect, local Provider boundaries, cloud SDK pagination, and sanitized evidence export.
- Rokid CXR-L authorization, connection, CustomView, audio capture, photos, brightness, volume, and device information.
- Glasses battery/status synchronization through Relay.
- Portable-device observations and cursor-based downstream messages through `RabiRouteSdk`.
- Multiple native and external ASR/TTS hypotheses with explicit readiness and failure evidence.

## Product boundary

This APK is a capability probe and phone companion. It is not RabiRoute itself, not a Codex Runtime, and not an MCP endpoint. Real Agent messages remain owned by the configured RabiRoute path and Codex/ChatGPT Desktop IPC.

## Research documents

- [Probe merge and module model](docs/rabi-link-probe-merge-plan_en.md)
- [Rokid refactor closeout](docs/rokid-refactor-closeout-plan_en.md)
- [Rokid ASR/TTS communication findings](docs/rokid-asr-tts-communication-research_en.md)
- [Native ASR/TTS evidence ledger](docs/rokid-native-asr-tts_en.md)
- [Official RokidAiSdk voice route](docs/rokid-ai-sdk-official-voice-plan_en.md)
- [Phone edge-hub boundary](../../../docs/rabilink-phone-edge-hub_en.md)
- [Xiaomi wearable handoff](../../../docs/xiaomi-band-heart-rate-probe-handoff_en.md)

The Chinese research files retain the full chronological commands and evidence. The English companions summarize the checked conclusions so historical experiments are not mistaken for supported setup steps.

## AIUI persona settings

The phone uses the PC's unified `bootstrap-application` contract for Manager connections. The `manager`, `speech` and `resources` services all sign the `rabi-application-bootstrap-v1` domain. A first connection needs no cached Manager grant, and future APIs use the same connection without per-API authorization. The signature regression invokes the actual PC Tunnel Runtime and rejects a changed source or expired request; transport selection and device receipt still need hardware acceptance.

“Phone direct connection / glasses pairing” in glasses settings starts a local bridge owned by the existing phone connection service. AIUI pairs with the displayed address and five-minute code to obtain a short-lived local credential. The phone keeps an independent Eye key and registers a PC delegation lasting at most 45 seconds using the actual Eye device credential. Native Agent session, claim, response and ordinary API calls preserve that Eye identity. Buffered HTTP, streaming/SSE and the original WebSocket upgrade share the transport without replaying dispatched writes. Protocol regressions use actual PC encrypted handshakes and sockets. The current HTTP address is a development entry; production HTTPS/domain allowlisting and actual glasses network access still await acceptance.

The Rokid CXR diagnostic page also provides an experimental two-finger AIUI wake test. Configure the gesture to open AIUI in the Rokid app, then explicitly connect, query and start the bundled component before testing. Receipts describe broadcast stages; hardware wakeup and automatic Route delivery await verification. See the [wake probe](../../rabilink-aiui/docs/aiui-wake-probe_en.md).

In RabiLink, open **Settings → Glasses widgets**. The switch starts the glasses app when you open RabiLink. Tap the row to edit even when the switch is off. On first use, authorize the connection on the phone, keep Wi-Fi on and follow the prompts to install or update the glasses app.

Both tabs use four columns. Swipe through longer lists, hold and drag into the preview, or tap to add and edit. For the pet, choose an online computer on the left and a persona with an enabled avatar on the right, choose bubbles or avatar only, then save. If the list is empty, check that the avatar is enabled on the selected PC. Refresh once. Repeated taps share the same pending read. If the refresh fails, the last successful list for that PC stays visible. The preview uses the first frame and sample text. Removing the widget or turning off the glasses stops subsequent loads.

The pet uses the persona’s idle lines, bubble preference and display duration. It picks a line independently every four to six idle minutes and drops expired events. The phone channel does not carry the desktop’s exact random choice or timestamp. Work and completion events match known routes by computer and persona. Custom work filters are skipped when the route lacks matching metadata. Each PNG sequence uses up to six frames. Single GIF and WebP assets use their first frame. The phone resizes and caches frames asynchronously. The glasses request missing strips by content hash and play cached animations locally on events.

For Rokid glasses, after authorization and enabling automatic startup, RabiLink first connects to the companion service silently. If the service does not respond, the foreground main screen or widget editor opens the matching Rokid app once and retries. When only Bluetooth is disconnected, RabiLink waits for the glasses. Installation failures are reported separately.

The 480 × 640 outline marks the visible area. Drag widgets anywhere, including the center, on top of one another or past the outline. The glasses show only what fits inside. To recover a hidden widget, select it in Added and tap Move into view. Tap the trash icon to remove it or Undo to reverse an edit.

Tap Live in the upper right of the preview to see changes on connected glasses as you drag. Turn it off to return to your saved layout on the glasses while keeping edits on the phone. Tap the checkmark to save. Offline changes sync on the next connection.

Agent activity rotates through running sessions with a count, title and source. Set a 3, 5 or 10 second interval or choose count only. Questions and replies still appear briefly. Voice assistant shows status changes and fresh recognition results. Long pet lines scroll in bubble mode until they expire. A vertical battery gauge fills from the bottom of each device icon. The percentage sits to its right. A bolt moves gently while charging or fully charged and plugged in. Saving to the phone and receiving confirmation from the glasses are separate steps. Moving a widget keeps the others active.

Use the search icon in the library or the added tab. Phone and glasses battery levels are separate persistent widgets and can appear together with the clock. The glasses read their own level. Changes to the phone level travel on the existing heartbeat. Tap the lower-left preview indicator to compare monochrome and color. Tap again to return to automatic selection. The preview matches known models and defaults to green for unknown devices. Voice uses the phone service. A tap can interrupt supported reply playback.

Open the glasses card menu and choose **AIUI settings** to select the persona source PC, persona and preloaded Skills. Persona selection does not change credential permissions; unbound devices can call APIs. Device configuration has one owner on the connection-registered PC; tools and history use the selected persona's source PC. The phone uses one generic Manager transport for configuration, APIs and history, reusing LAN → P2P → Relay connections without replay after dispatch. Source regression and APK builds are verified; installation, actual paths, automatic Route wakeup and Rokid model continuation require hardware acceptance. See [AIUI implementation and boundaries](../../rabilink-aiui/docs/persona-agent_en.md) and [generic API transport](../../rabilink-aiui/docs/generic-api-transport_en.md).

Opening the phone glasses settings refreshes a five-minute pairing code while reusing the same connection service and preserving paired glasses. The private local connection credential lasts fifteen minutes. An active client checks it every minute and calls local `/session/renew` when five minutes remain. The phone re-authenticates the original stored device credential against Relay, verifies the actual device ID and checks the original connection scope and session before and after that request. Success extends only the same private access credential. The PC forty-five-second delegation continues to renew independently through its original device-token chain. Failed authentication, revocation, scope changes or an already expired credential stop the connection, including streams; they never revive an old session or resend a business operation.

Messages place timestamps and unread counts on the right, keep pinned rows above regular rows, and highlight only the selected bottom-tab icon. Settings use one rounded group and a compact connection card based on the actual selected computer state.


Android 0.3.61-dev (64) brings the Records page into the shared teal theme. The Records title and devices action remain visible above a capture-status card. Compact live waveforms use measured audio levels and honor the transcription-reference-line setting. Date, adjacent-event and refresh actions share a row; scope, type and source use three dropdowns. Event rows preserve real timestamps, duration, source, transcripts and archival status, with review opening the existing player. The ruler and bottom navigation remain separate. Scrubbing, zooming, paging, capture consent and persistence keep their existing owners. Missing input displays the actual starting, recovery, paused or error state, without demo waveforms or records. Landscape uses a preview/list split and both themes use existing tokens.

Android 0.3.62-dev (65): Messages reads the full PC persona catalog and sorts by the latest synchronized chat activity, newest first. Personas without messages follow active conversations; names provide a stable tie-breaker. Pinned and regular sections each preserve that order, and unpinning restores the conversation to its chronological position.

A subtle computer badge follows each persona name and remains visible in pinned shortcuts. It uses the persona-source computer name when provided and marks an unresolved source explicitly.

Android 0.3.64-dev (67) further matches the Records visual reference: compact cards, a pale timeline, a bold status with a separate source subtitle, a pill switch, measured symmetric waveforms, a centered timer and a Return to live action. Event rows show time, type, then duration/source with circular play controls. Selecting an event expands its transcript, thumbnail and markers; blocked states remain visible. Missing input uses a flat placeholder and an unstarted timer, without demo levels or records. Bottom-tab labels and selection geometry are refined consistently.

Generic Manager connections consume `android.manager.identity` (12 seconds by default) and `android.manager.request` (45 seconds) from authenticated `/meta.timeoutOverrides`. Snapshots are cached locally per account and target PC. First connection or mutation preflight refreshes settings for subsequent requests. Compilation and configuration unit tests pass; physical-device acceptance remains pending.

The WebGUI timeout page also configures SDK HTTP, LAN/P2P/Relay tunnels, recording drain/shutdown, location, glasses text/video startup, and native voice handshakes through `android.*`. Direct SDK discovery adopts the verified endpoint snapshot; the phone uses its verified account/PC selection cache for Relay HTTP and sends the per-request budget. Missing overrides retain each operation’s defaults, including duration-based playback waits. Source compilation and unit tests are not physical-device acceptance.

## Mobile interaction update (0.3.71-dev / 74)

- Recording status uses capture evidence. A saved enabled switch alone does not establish capture success. Waiting, failures and low storage show a local explanation and recovery/check action.
- Settings → Connections and computers shares the computer picker with recording devices. Connection settings also offer Open messages.
- Pinned conversations use full rows with previews, timestamps and unread badges, replacing the earlier three-column avatar grid. Chat refresh preserves the reading position; a new-message button returns to the latest messages.
- Failed outgoing messages offer retry and failure details beside the message. Retry reuses the original queued payload, message ID and conversation. Text supports selection, copying and web links.
- Calls emphasize listening, waiting, playback, mute and offline states. Granting microphone permission resumes the pending call for the same conversation. Speech remains turn based.
- Everyday voice settings retain automatic playback and contact preference. Model identifiers, voice and storage parameters are collapsed under advanced settings.

Build, installation and device interaction evidence are recorded separately. Real multi-turn voice and network recovery still require their dedicated acceptance checks.

Select the UI runner explicitly for interaction acceptance without sending messages or creating recording fixtures:

```powershell
.\gradlew.bat :app:assembleDebugAndroidTest -PmobileSlim '-PmobileTestRunner=com.rabi.link.test.MobileUxInstrumentation'
adb shell am instrument -w com.rabi.link.test/com.rabi.link.test.MobileUxInstrumentation
```

The scroll check uses existing, already-read local history and reports missing coverage when history is insufficient. Instrumentation restarts the target application: pause and save ongoing recording first, then restore the original recording switch afterward.

## Record browsing layout (0.3.72-dev / 75)

The fixed toolbar keeps capture status, the start/pause switch and overflow actions visible. Overflow retains recording devices, capture settings, transcription settings and storage management. The live pane shows actual input for the selected mode and has no playback seek bar. The timer represents the current enabled window, not recorded-media coverage.

Dragging the records list folds the live pane continuously and gives history its space. At today's newest local record, pulling farther down expands the live pane and releasing returns to live. Pulling within older records, another date or PC archives does not trigger this transition. The Return to live button remains available. Tapping a row opens details; the separate audio/video play action starts replay. Location details show the available address, timestamp, coordinates, accuracy and provider, without invented activities or a demonstration map.

Replay dialogs provide play/pause, a draggable seek bar and measured media duration. Overflow retains seek-by-time, playback speed and sharing. Audio displays raw transcription or its actual processing state; unrequested, failed and completed-without-text states remain distinct. Complete source audio can play independently of transcription. Long text scrolls inside the dialog; closing stops replay and preserves the history anchor. Media failures can retry the same record, without asserting that missing files still exist.

Filters separately select scope (local/computer archive), type and phone/glasses source, then apply or reset. Dates use local calendar-day boundaries, and pages retain the same date and filters. Empty days do not fall through to another date, and refresh/date changes never automatically open replay. Local pages append up to 100 rows with a 1,000-row window. Archive history retains its current ascending-per-page protocol and explicit next-page action; pending uploads are only a bounded preview. Unconfigured, unavailable, cached and stale directories have separate notices. Cached metadata does not guarantee playable media.

Saved capture intent, recent input and save completion are independent. Stopping/saving does not prematurely become paused, and the current save failure remains visible. Loading, empty results, permissions, recovery and low storage have distinct presentations. Health mode exposes current collection status; complete health history is not part of the local mixed-media list.

2026-11-16: 0.3.72-dev (75) was installed in place. All 327 Android unit tests and the APK/device-test builds passed. Physical-device checks passed for full live-pane collapse with continued scrolling in the same gesture, retained top actions, 205 isolated paged records, modal list-position preservation, local playback while capture is paused, scrubbing without resuming, and one-tap replay. See the [UI acceptance scope](../../../docs/rabilink-mobile-recording-ui_en.md); glasses video, PC archives, and long-running stability still require separate acceptance.
