<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Client applications

`apps/` contains RabiRoute clients that can be built, accepted, and released independently. They may use the Manager, Relay, or shared SDKs, but they do not own the final PC-side Route, persona, Agent-session, or Action-Gate state.

| Directory | Platform | Responsibility |
| --- | --- | --- |
| [`rabi-mobile-android/`](./rabi-mobile-android/README_en.md) | Android phone + Rokid glasses | Conversation list and chat details, continuous messaging, remote configuration, wearable-health entry points, and the glasses frontend built with the phone project. |
| [`rabi-mobile/`](./rabi-mobile/README_en.md) | Android and iOS | Unified mobile candidate with shared conversations, chat threads, and question interactions, built by each platform project. |
| [`rabilink-aiui/`](./rabilink-aiui/README_en.md) | Rokid AIUI | Foreground messaging, configuration assistant, AIX packaging, and acceptance. Its host has no SSE, WebSocket, or chunk callback, so a controlled long wait remains to preserve proactive downlink; the newer native path prefers Android companion events. |
| [`bilibili-history-bridge/`](./bilibili-history-bridge/README.md) | Chrome | One-time-installed, read-only long pagination over Bilibili history using the browser session, with checkpoints and aggregates kept by the local Manager and item records date-sharded in the selected persona's private runtime directory. |
| [`rabi-agent/`](./rabi-agent/README_en.md) | Windows/macOS/Linux | Headless LAN worker that receives Manager tasks and delivers only to its configured Codex Desktop task owner. |

The shared Android transport contract lives under [`packages/android-sdk/`](../packages/android-sdk/README_en.md). Copyable Route/persona and Relay samples remain under [`examples/`](../examples/README_en.md).
