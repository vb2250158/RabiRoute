[简体中文](README.md) | English

# RabiLink for iOS

This project targets iOS 16 or later. The three tabs are Messages, Agent Services, and Settings. Messages are grouped by source PC and route and support text chat and Agent questions.

Go to **Settings → Model Services → Add API model**. Choose Chat Completions, Responses, or Anthropic Messages. Enter the full HTTPS endpoint, model ID, and API key, then save to the phone. Tap **Try** to send a prompt directly from the iPhone to the provider. This works while the PC is off. Provider charges may apply.

To reuse a configuration, choose **Import from PC** and select a text model on an online computer. iOS reads the public settings only. Check the endpoint and enter the API key on the phone. The key stays in this iPhone’s Keychain. Changing the endpoint or protocol requires entering the key again. Removing the service deletes its key from the phone and leaves the PC configuration intact.

Android and iOS bundle the same conversation list, chat thread, time grouping, and Agent questions. iOS stores the token in Keychain and scopes drafts, messages, answers, and the outgoing queue to the active connection. Text sends retain the original computer, route, and message ID and check the original receipt. [Shared UI](../shared/resources/web/) · [Relay interface](../../../docs/rabilink-relay-server.md)

Settings are available while local messages are being restored. The conversation list appears after the phone finishes reading its copy, including when offline. If the read fails, choose **Read local messages again**. Switching connections loads the messages and outgoing queue for the selected connection.

With a Relay that supports receipt events, the sending status updates when the receipt changes. Reconnecting checks pending messages. To check a message sent before the upgrade, choose **Refresh conversations** in Messages.

Open **Agent Services** in the bottom navigation and select an online PC to view its Agent chats and usage. The cached directory shows PC names first. Opening a PC verifies the current connection and PC instance. After switching connections, return to the directory and select the PC again. This entry needs a RabiLink Relay that verifies both the device ID and GUID.

Use the attachment button next to the composer to choose one file up to 64 MiB. Add an optional caption, then send it. The queue keeps the file with its original conversation, resumes uploading on reconnect, and checks delivery using the original message ID. Incoming files open in the system preview. [Apple file preview API](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:))

Open **Recordings** to view clips for the current conversation. The first recording requests microphone access. Stop to save and preview a clip, choose **Add** to attach it to the draft, then send it. Recording runs in the foreground and saves captured audio when the app goes into the background or the system interrupts it. The iOS candidate still requires an Xcode build and device validation. Voice calls, background capture and transcription, health, and Rokid integration remain to be ported.

## Build on the packaging Mac

Keep `shared/` next to `ios/` and run the following from `apps/rabi-mobile/ios/`. Xcode bundles the shared UI with the app.

```sh
xcodebuild -project RabiLinkPhone.xcodeproj -scheme RabiLinkPhone \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
open RabiLinkPhone.xcodeproj
```

The first command verifies a Release build against the device SDK. For a signed archive, select the `RabiLinkPhone` target in Xcode, select the RabiLink Apple Developer Team under **Signing & Capabilities**, and verify the bundle ID `com.rabiroute.ios.phone`. Select the `RabiLinkPhone` scheme and a generic iOS device destination, then choose **Product → Archive**. Use the signing identity on the packaging Mac. [Apple distribution guide](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution)

## Check on a device

Open **Settings → Connection and computer**, then sign in to a test Relay. Load the persona directory and verify that same-name routes on different computers open independently. Start a text conversation with a route that has no history. Save a draft and send a file offline, reconnect, and verify that each message reaches the original computer once and the file can be read there. Check picker cancellation, sending without a caption, oversized files, and system preview. For recordings, test permission denial, stopping, cancellation, lock-screen or phone-call interruption, preview after reopening the conversation, offline delivery, and deletion. Test Agent questions with an option, a written answer, and Skip. Switch the appearance and verify the chat and question controls. Grant location access and verify the result with the app in the foreground.
