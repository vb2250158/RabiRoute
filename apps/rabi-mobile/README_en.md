[简体中文](README.md) | English

# RabiLink Mobile

This directory is the unified RabiLink mobile project candidate. Android and iOS bundle the same conversation list, settings entry points, chat thread, and question controls from `shared/`. Native hosts own app startup, credentials, local persistence, media, and platform permissions.

| Directory | Purpose |
| --- | --- |
| [`shared/`](shared/resources/web/) | Shared conversations, search, message composer, time grouping, delivery labels, and Agent questions. |
| [`android/`](android/README_en.md) | Android phone app, bundled glasses applications, and the Gradle entry point. |
| [`ios/`](ios/README_en.md) | Native iOS app, resources, and Xcode project. |

The full Android APK retains its glasses companions, recording, voice calls, attachments, device health, and configuration features. The iOS candidate includes the route directory, text chat, question replies, receipts, attachment sending and previews, foreground chat recording, and foreground location. Calls, background capture and transcription, health, and glasses integration still need iOS implementations.

Android shows the answer's delivery status on the original question card. If sending fails, use the card to check and retry the answer in its original queue. Answers awaiting delivery confirmation keep waiting for their original receipt.

In a conversation, tap the paperclip to the left of the text field to open the available tools, such as pictures, files, or recordings. Tap the text field to close the toolbox and continue editing your draft.

Open the Agent Services tab at the bottom and select an online computer to view its Agent sessions and usage statistics. The page uses the phone's current RabiLink connection. Relay verifies the device ID and instance GUID from the directory before opening it.

The Agent Services computer list opens with locally saved names and verifies availability in the background. The Android Message History picker uses the same cache. Both refresh after a reconnect, a directory change, or a manual refresh. If the update fails, the list keeps the displayed computers and marks unverified availability.

The mobile app retains the loaded conversations and search query when switching bottom tabs. Background updates refresh individual conversations, and returning to Messages restores the previous scroll position.

The conversation list and chat use the same time format, for example `17:35`, `昨天 17:35` (yesterday), or `12/09 17:35`. Earlier years use `2025/12/09 17:35`. Touch and hold a conversation to open its actions.

Pinned conversations appear first with a subtle background tint. Both pinned and unpinned conversations are ordered by their latest message, newest first.

Bottom navigation uses themed icons and labels. A rounded highlight slides to the selected tab, and tabs briefly scale down when pressed. With system animations disabled, selection changes immediately.

Chat bubbles sit closer to their avatars. Long bubbles stop at the opposite bubble edge, and short messages fit their content. In Settings → Appearance, drag the chat text size slider to preview and adjust message text. The default is 17, with a range of 14 to 24. Each device saves its own preference.

Android 0.3.102-dev uses the current sign-in to access conversations and persona settings on the same PC through the Relay when the legacy handshake is rejected. It selects the connection before dispatch and checks the target runtime and operation ID for writes.

Run `node --test apps/rabi-mobile/shared/tests/chat-timeline.test.mjs` to verify the shared time grouping. Switch repository entry points and retire the old project paths after both builds, an Android upgrade installation, feature verification, and iOS device acceptance pass.
