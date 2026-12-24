[简体中文](README.md) | English

# RabiLink Mobile

## Opening screens on a slow connection

Android and iOS use native screens for PC Agent conversations, the Agent list and usage. The interface appears first, then requests data from the selected PC as needed. Android also has native persona settings and loads persona avatars as conversations approach the viewport.

Shared screens such as the inbox, persona chat and model services ship with the app. Opening them requires no page download. For advanced tasks such as managing plugins or configuring multiple PCs, you can explicitly open a web view marked as requiring a connection.

## Manage API connections and use models on your phone

Open **Settings → Model services**. Each service stores one connection and its credentials for multiple models. If you already have a service, tap **Add service**.

- **MiniMax** — Select mainland China or the international service and enter the corresponding key once. The library lists the region’s reference models. Actual access depends on your account.
- **Add API service** — Choose OpenAI compatible, Responses or Anthropic and enter the name, full HTTPS endpoint and API key. Add models manually or save and choose **Fetch models** to read a compatible provider’s model list. Review categories before saving. Each service holds up to 256 models.
- **Import from computer** — Choose an online computer and an eligible text API. Android can import its key over a supported paired encrypted connection. On iOS or when only settings are available, enter the key on the phone. The computer supplies one initial model. Fetch or add more on the phone.
- **Codex login file** — Enter an available model ID and select your own Codex or DSH `auth.json` in the system file picker. For multiple DSH accounts, set an enabled default first. The phone stores the access token, account ID and expiry for this session only. When it expires, choose **Edit** and import a fresh file. Treat the file like a password, transfer it securely and remove any plaintext copy on the phone. Compatibility depends on the Codex service accepting the session.

In **Model library**, filter by text, speech synthesis, speech recognition, speaker recognition, image generation or video generation. Use **Try** to send one prompt or try supported MiniMax speech, image and video models. Long-press a media URL to copy it. Save the video task ID and use **Check video progress** to retrieve the result. Models without a supported trial are marked in the list. Provider charges may apply.

Credentials are encrypted on the phone. Requests go directly to the provider, so the computer can be off. Changing the endpoint or protocol requires re-entering the key. Edits and deletions stay on the phone and leave the model for Agent sessions unchanged.

## Project structure

This directory is the unified RabiLink mobile project candidate. Android and iOS bundle the same conversation list, settings entry points, chat thread, and question controls from `shared/`. Native hosts own app startup, credentials, local persistence, media, and platform permissions.

Messages from the same sender less than five minutes apart share a portrait and name. A new local day, a different sender or failed delivery starts a new group. Image attachments request a preview when visible. Tap the filename to open originals over 4 MiB. External image links open in the system browser.

Web and mobile share `ribiwebgui/src/chatMarkdown.ts`. After updating the parser or Marked, run `node ribiwebgui/scripts/build-chat-markdown.mjs` at the repository root. Add `--check` to verify the bundled script.

| Directory | Purpose |
| --- | --- |
| [`shared/`](shared/resources/web/) | Shared conversations, search, message composer, time grouping, delivery labels, and Agent questions. |
| [`shared/motion/`](shared/motion/motion.json) | Single source of truth for motion: durations, easing, distances, scales, and haptic tiers. |
| [`android/`](android/README_en.md) | Android phone app, bundled glasses applications, and the Gradle entry point. |
| [`ios/`](ios/README_en.md) | Native iOS app, resources, and Xcode project. |

The full Android APK retains its glasses companions, recording, voice calls, attachments, device health, and configuration features. The iOS candidate includes the route directory, text chat, question replies, receipts, attachment sending and previews, foreground chat recording, and foreground location. Calls, background capture and transcription, health, and glasses integration still need iOS implementations.

Android shows the answer's delivery status on the original question card. If sending fails, use the card to check and retry the answer in its original queue. Answers awaiting delivery confirmation keep waiting for their original receipt.

In a conversation, tap the paperclip to the left of the text field to open the available tools, such as pictures, files, or recordings. Tap the text field to close the toolbox and continue editing your draft.

Tap **Agent** on Android to see sessions from the phone and your PCs. Saved sessions appear first. Each PC updates independently when a task starts, finishes or needs a reply. Tap the chart for usage on the selected PC.

Home, Agent and the glasses widgets share the session updates received by the phone. Devices and Message History show saved computer names while checking availability. An unverified status means the connection could not be confirmed. The phone retries when the network returns. You can also tap **Refresh**. RabiLink verifies the PC ID and instance GUID before opening a session.

The mobile app retains the loaded conversations and search query when switching bottom tabs. Background updates refresh individual conversations, and returning to Messages restores the previous scroll position.

The conversation list and chat use the same time format, for example `17:35`, `昨天 17:35` (yesterday), or `12/09 17:35`. Earlier years use `2025/12/09 17:35`. Touch and hold a conversation to open its actions.

Pinned conversations appear first with a subtle background tint. Both pinned and unpinned conversations are ordered by their latest message, newest first.

Bottom navigation uses themed icons and labels. A rounded highlight slides to the selected tab, and tabs briefly scale down when pressed. With system animations disabled, selection changes immediately.

Chat bubbles sit closer to their avatars. Long bubbles stop at the opposite bubble edge, and short messages fit their content. In Settings → Appearance, drag the chat text size slider to preview and adjust message text. The default is 17, with a range of 14 to 24. Each device saves its own preference.

Android 0.3.102-dev uses the current sign-in to access conversations and persona settings on the same PC through the Relay when the legacy handshake is rejected. It selects the connection before dispatch and checks the target runtime and operation ID for writes.

## Motion

All three surfaces share the contract in [`shared/motion/motion.json`](shared/motion/motion.json). The Android build generates `RabiMotionTokens`, the web surfaces read the same values as CSS variables, and iOS declares `PhoneMotion` in `PhoneScreens.swift`. `node --test apps/rabi-mobile/shared/motion/motion-tokens.test.mjs` fails when any surface uses a duration or easing outside the contract.

- Screen changes, list rows, chat bubbles, delivery states, the tool panel, and the "new messages" pill all transition directionally. Delivery states step through instead of being replaced.
- A pending first read of the conversation list shows a skeleton instead of a blank list. Reading the computer list uses inline progress instead of a blocking dialog.
- Sending, delivery, and a successful computer switch use medium haptics, failures use error haptics, and tab changes use light haptics. All of them stay silent when system touch feedback is off.
- With the system "remove animations" setting on, every translation and scale stops and only opacity remains.
- The voice assistant waveform only scales; it no longer changes height per frame.

## Layout

All three surfaces share the contract in [`shared/layout/layout.json`](shared/layout/layout.json). The Android build generates `RabiLayoutTokens` and the web surfaces read the same values as CSS variables. `node --test apps/rabi-mobile/shared/layout/layout-tokens.test.mjs` fails when any surface uses a radius or spacing outside the contract, or renders text below 12px.

- The account block fits one 48px row. Two stacked 44px buttons used to push the title bar to 88px, hiding about half a conversation row above the fold.
- The avatar, the two text lines and the time column in a conversation row share one centre line, with fixed 12px and 14px gaps.
- No surface renders text below 12px. Conversation source tags moved from 10px to 12px.
- Radii and spacing come from the contract instead of per-call literals.

Run `node --test apps/rabi-mobile/shared/tests/chat-timeline.test.mjs` to verify the shared time grouping. Switch repository entry points and retire the old project paths after both builds, an Android upgrade installation, feature verification, and iOS device acceptance pass.
