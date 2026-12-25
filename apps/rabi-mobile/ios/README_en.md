[简体中文](README.md) | English

# RabiLink for iOS

RabiLink 0.1.10 (build 34) requires iOS 16 or later. Sign in with your username and password on first launch. Choose an application if your account has more than one available. After sign-in, the bottom controls are **Home**, **Messages**, **Voice**, **Agent** and **Settings**.

The app uses the official Relay by default and keeps the server address collapsed. Open **Server settings** to use your own HTTPS address or select **Restore default**. The app remembers the address after a successful sign-in. Re-enter your password after changing the address.

Tap your avatar on Home or your account in Settings to change your photo, edit your display name or sign out. **Disconnect** in **Settings → Connection and computer** keeps local messages available offline. Signing out removes your credentials and returns you to sign-in, where you can switch accounts or servers. The app checks the application and its owner before restoring an older connection. If the server rejects the current login, sign in again.

Open **Home → All features** for persona chat, message history and the workspace. Use **Customize Home** to change shortcuts. Messages are grouped by PC and route and support text chat and Agent questions. In **Message history**, select an online PC and persona to search conversations, read messages and view progress.

Open **Settings → Model services** to add MiniMax or another API. To reuse a text API from an online computer, import its public configuration and enter the key on your phone. A single service can supply multiple models. Filter the **Model library** by use and tap **Try** to contact the provider directly. The computer can be off. Provider charges may apply.

Use **Codex login file** to select your own Codex or DSH login in the system picker. This iPhone stores access credentials in Keychain. Import a new file at expiry. Removing the service deletes its local credentials and leaves the computer unchanged. [Manage services, models and login files](../README_en.md)

Android and iOS share a [feature catalog](../shared/resources/web/mobile-platform.json) and bundle Home, conversations, chat, Agent services, the on-device Agent and model services. iOS stores the token in Keychain and scopes drafts, messages, answers and the outgoing queue to the active connection. Text sends retain the original computer, route and message ID and check the original receipt. [Shared UI](../shared/resources/web/) · [Relay interface](../../../docs/rabilink-relay-server.md)

After sign-in, settings are available while local messages are being restored. The conversation list appears after the phone finishes reading its copy, including when offline. If the read fails, choose **Read local messages again**. Switching connections loads the messages and outgoing queue for the selected connection.

With a Relay that supports receipt events, the sending status updates when the receipt changes. Reconnecting checks pending messages. To check a message sent before the upgrade, choose **Refresh conversations** in Messages.

## Use the on-device Agent

Open **Home → All features → On-device Agent** for conversations. You can also tap the new conversation button in **Agent** and choose **This phone**. Enter your first message and tap **Next** to keep it as a draft. Select a configured model and review the message before sending it.

Use **Settings → File operations → Manage workspace** to choose folders in Files. Revoke access in the workspace. Review the service and arguments when using MCP tools. The iOS workspace is limited to authorized folders. Glasses widgets and phone screen sharing are currently available only on Android.

## Use a PC Agent from your phone

Tap **Agent** and filter by device, task status or search terms. The page checks for updates when opened and supports manual refresh. Before opening a PC conversation, the app checks the connection, PC ID and instance GUID. Select the PC again after switching connections.

Tap the chart and select an online PC to see usage for today or the last seven days. To view conversations and usage for one computer, select an online PC in **Settings → Devices**. Managing plugins or configuring multiple PCs requires downloading a page when you open **Advanced web view**.

Read Markdown in the conversation and select **Show progress** to expand updates in supported conversations. Scroll wide tables and code horizontally. Load older messages one page at a time. While waiting for a reply in the foreground, the app requests just the latest records first on PCs that support reading backwards.

Starting with iOS 0.1.9 (build 31), Codex conversations show image attachments inline when connected to a PC that supports previews. Choose **Show progress** to see images Codex viewed. Build 32 keeps each thumbnail’s original proportions, rounds its corners and fits up to three images per row. Tap a thumbnail to see the full image and double-tap to zoom in or out. If loading fails, tap **Retry** to reload that picture. **Image unavailable** means the PC has no copy to display.

In **Agent**, start a new conversation, select an online PC, Agent and workspace, and enter your first message. **Create and send** sends it to the selected PC. Supported PC Agents accept one file up to 10 MiB. When delivery is uncertain, **Check receipt** checks the original message.

## Send files and recordings in Messages

Use the attachment button next to the composer to choose one file up to 64 MiB. Add an optional caption, then send it. The queue keeps the file with its original conversation, resumes uploading on reconnect, and checks delivery using the original message ID. Incoming files open in the system preview. [Apple file preview API](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:))

Open **Recordings** to view clips for the current conversation. The first recording requests microphone access. Stop to save and preview a clip, choose **Add** to attach it to the draft, then send it. Chat recording runs in the foreground and saves captured audio when the app enters the background or the system interrupts it.

## Voice, all-day recording and health

- Open **Voice**, choose an online PC with mobile voice enabled and a persona, then tap **Start voice** and grant microphone and speech recognition access. You can also choose **Voice call** in a supported persona conversation. Calls run in the foreground. Changing the assistant persona or the main voice switch updates the selected PC. Adjust local speech playback and language in **Settings → Messages and playback**.
- In **Settings → All-day recording**, select audio or location only. You can include location with audio. Start recording explicitly. With permission, recording can continue in the background until you pause, sign out or the system interrupts it. Audio and tracks stay on the phone. Devices with offline Chinese speech recognition can transcribe automatically in **Capture settings** or manually in recording details. The system may limit background transcription.
- In **Location history**, choose a date and export the day’s track as GeoJSON. Confirming a place-name lookup sends that coordinate to Apple. The export includes saved place names.
- In **Settings → Health data**, choose a date and tap **Authorize and read**. Choose which step, heart rate and sleep data to share. Readings are displayed locally and cleared from the screen when you leave.
- Open **Settings → Connection diagnostics** to check computers and queued messages, restore the message connection or verify receipts.

## Build on the packaging Mac

Keep `shared/` next to `ios/` and run the following from `apps/rabi-mobile/ios/`. Xcode bundles the shared UI with the app.

```sh
xcodebuild -project RabiLinkPhone.xcodeproj -scheme RabiLinkPhone \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
open RabiLinkPhone.xcodeproj
```

The first command verifies a Release build against the device SDK. For a signed archive, select the `RabiLinkPhone` target in Xcode. Under **Signing & Capabilities**, select the RabiLink Apple Developer Team and verify the bundle ID `com.rabiroute.ios.phone` and HealthKit entitlement. Select the `RabiLinkPhone` scheme and a generic iOS device destination, then choose **Product → Archive**. Use the signing identity on the packaging Mac. [Apple distribution guide](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution)

From the same directory, run these checks for requests, paging, image loading, Markdown blocks, progress, usage and receipts. All checks use local fixtures and require no PC service.

```sh
swiftc -D PHONE_AGENT_CONTRACT_TEST RabiLinkPhone/RelayPhoneContract.swift \
  RabiLinkPhone/PhoneAgent{API,History,Delivery,Markdown,Tools}.swift \
  tests/phone-agent.swift -o /tmp/rabilink-phone-agent-tests
/tmp/rabilink-phone-agent-tests
```

## Check on a device

Build 34 passed navigation checks in the iOS 18.5 simulator. Physical iPhone testing remains open for speech recognition and playback, foreground calls, background recording and location, transcription, folder access and revocation, and individual health permissions. Verify that signing out stops capture.

On a slow connection to a test PC, verify that Agent conversations, the Agent list and usage request only data until you open **Advanced web view**. Check narrow screens, both appearances, Markdown tables and code, expandable progress, incoming messages while reading older ones, backgrounding, reconnecting and switching PCs. Disconnect after sending, then check the original ID and confirm the PC received just one message.

Use a test account to check invalid passwords, application selection, restart after sign-out, revoked credentials and a custom server. Load the persona directory and verify that same-name routes on different computers open independently. Start a text conversation with a route that has no history. Save a draft and send a file offline, reconnect, and verify that each message reaches the original computer once and the file can be read there. Check picker cancellation, sending without a caption, oversized files, and system preview. For recordings, test permission denial, stopping, cancellation, lock-screen or phone-call interruption, preview after reopening the conversation, offline delivery, and deletion. Test Agent questions with an option, a written answer, and Skip. Switch the appearance and verify the chat and question controls. Grant location access and verify the result with the app in the foreground.
