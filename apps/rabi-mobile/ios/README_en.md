[简体中文](README.md) | English

# RabiLink for iOS

RabiLink requires iOS 16 or later. Starting in build 33, sign in with your username and password on first launch. Choose an application if your account has more than one available. After verification you can open Home, Messages, Agent and Settings.

The default server is `https://rabiroute.cottongame.com`. Expand **Server settings** to use your own HTTPS address or choose **Restore default**. The app remembers the address after a successful sign-in. Re-enter your password after changing the address.

Tap your avatar on Home or open **Settings → Connection and computer**. **Disconnect** keeps local messages available offline. **Sign out** removes your login credentials and returns to sign-in, where you can switch accounts or servers. The app checks the application and its owner before restoring an older connection. If the server rejects the current login, sign in again.

Messages are grouped by source PC and route and support text chat and Agent questions.

Open **Settings → Model services** to add MiniMax or another API. To reuse a text API from an online computer, import its public configuration and enter the key on your phone. A single service can supply multiple models. Filter the **Model library** by use and tap **Try** to contact the provider directly. The computer can be off. Provider charges may apply.

Use **Codex login file** to select your own Codex or DSH login in the system picker. This iPhone stores access credentials in Keychain. Import a new file at expiry. Removing the service deletes its local credentials and leaves the computer unchanged. [Manage services, models and login files](../README_en.md)

Android and iOS bundle the same conversation list, chat thread, time grouping, and Agent questions. iOS stores the token in Keychain and scopes drafts, messages, answers, and the outgoing queue to the active connection. Text sends retain the original computer, route, and message ID and check the original receipt. [Shared UI](../shared/resources/web/) · [Relay interface](../../../docs/rabilink-relay-server.md)

After sign-in, settings are available while local messages are being restored. The conversation list appears after the phone finishes reading its copy, including when offline. If the read fails, choose **Read local messages again**. Switching connections loads the messages and outgoing queue for the selected connection.

With a Relay that supports receipt events, the sending status updates when the receipt changes. Reconnecting checks pending messages. To check a message sent before the upgrade, choose **Refresh conversations** in Messages.

## Use a PC Agent from your phone

Open **Agent Services** in the bottom navigation and select an online PC. The cached directory shows PC names first. Opening a PC verifies the current connection and PC instance. After switching connections, return to the directory and select the PC again. This entry needs a RabiLink Relay that verifies both the device ID and GUID.

Conversations, the Agent list and usage open in native screens that request data from the selected PC. Search loaded conversations by title, Agent or project, or select **Load more conversations**. Usage covers today, the last 7 days or the last 30 days. When switching ranges, the app can reuse a report for 30 seconds if the PC, dates and time zone match. Refresh to update it immediately. Only opening **Advanced web view** for tasks like managing plugins or configuring multiple PCs downloads a page.

Read Markdown in the conversation and select **Show progress** to expand updates in supported conversations. Scroll wide tables and code horizontally. Load older messages one page at a time. While waiting for a reply in the foreground, the app requests just the latest records first on PCs that support reading backwards.

Starting with iOS 0.1.9 (build 31), Codex conversations show image attachments inline when connected to a PC that supports previews. Choose **Show progress** to see images Codex viewed. Build 32 keeps each thumbnail’s original proportions, rounds its corners and fits up to three images per row. Tap a thumbnail to see the full image and double-tap to zoom in or out. If loading fails, tap **Retry** to reload that picture. **Image unavailable** means the PC has no copy to display.

Choose **New conversation** to use the default workspace or pick one from loaded conversations. Codex and DSH open the conversation before you compose and send a message. WorkBuddy sends the first message when you choose **Create and send**. Supported PC Agents accept one file up to 10 MiB. When delivery is uncertain, **Check receipt** checks the original message without resending it.

## Send files and recordings in Messages

Use the attachment button next to the composer to choose one file up to 64 MiB. Add an optional caption, then send it. The queue keeps the file with its original conversation, resumes uploading on reconnect, and checks delivery using the original message ID. Incoming files open in the system preview. [Apple file preview API](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:))

Open **Recordings** to view clips for the current conversation. The first recording requests microphone access. Stop to save and preview a clip, choose **Add** to attach it to the draft, then send it. Recording runs in the foreground and saves captured audio when the app goes into the background or the system interrupts it. The iOS candidate still requires validation on a physical iPhone. Voice calls, background capture and transcription, health, and Rokid integration remain to be ported.

## Build on the packaging Mac

Keep `shared/` next to `ios/` and run the following from `apps/rabi-mobile/ios/`. Xcode bundles the shared UI with the app.

```sh
xcodebuild -project RabiLinkPhone.xcodeproj -scheme RabiLinkPhone \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
open RabiLinkPhone.xcodeproj
```

The first command verifies a Release build against the device SDK. For a signed archive, select the `RabiLinkPhone` target in Xcode, select the RabiLink Apple Developer Team under **Signing & Capabilities**, and verify the bundle ID `com.rabiroute.ios.phone`. Select the `RabiLinkPhone` scheme and a generic iOS device destination, then choose **Product → Archive**. Use the signing identity on the packaging Mac. [Apple distribution guide](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution)

From the same directory, run these checks for requests, paging, image loading, Markdown blocks, progress, usage and receipts. All checks use local fixtures and require no PC service.

```sh
swiftc -D PHONE_AGENT_CONTRACT_TEST RabiLinkPhone/RelayPhoneContract.swift \
  RabiLinkPhone/PhoneAgent{API,History,Delivery,Markdown,Tools}.swift \
  tests/phone-agent.swift -o /tmp/rabilink-phone-agent-tests
/tmp/rabilink-phone-agent-tests
```

## Check on a device

On a slow connection to a test PC, verify that Agent conversations, the Agent list and usage request only data until you open **Advanced web view**. Check narrow screens, both appearances, Markdown tables and code, expandable progress, incoming messages while reading older ones, backgrounding, reconnecting and switching PCs. Disconnect after sending, then check the original ID and confirm the PC received just one message.

Use a test account to check invalid passwords, application selection, restart after sign-out, revoked credentials and a custom server. Load the persona directory and verify that same-name routes on different computers open independently. Start a text conversation with a route that has no history. Save a draft and send a file offline, reconnect, and verify that each message reaches the original computer once and the file can be read there. Check picker cancellation, sending without a caption, oversized files, and system preview. For recordings, test permission denial, stopping, cancellation, lock-screen or phone-call interruption, preview after reopening the conversation, offline delivery, and deletion. Test Agent questions with an option, a written answer, and Skip. Switch the appearance and verify the chat and question controls. Grant location access and verify the result with the app in the foreground.
