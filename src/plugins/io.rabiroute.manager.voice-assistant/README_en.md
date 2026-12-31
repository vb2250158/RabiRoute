# Voice assistant

[中文](README.md)

On Windows, ask your agent to add a Codex account with Apple and provide only the email address. Choose Apple on the official page that opens and complete verification there. Check and confirm any Apple relay address on this PC. Adding an account leaves saved sign-ins and the active desktop account unchanged.

Open [Codex API account quotas in Model services](../../../docs/model-service-api_en.md) to see the current login or switch accounts and restart Codex for Windows. Save your work first. Model services manages the credentials and the Codex plugin handles the restart.

RabiRoute automatically renews each saved Codex sign-in every 24 hours, even when there is time left on the session. It checks for missed renewals after startup or wake. If Codex Desktop manages the same grant, Desktop handles renewal. A 401 before the response starts allows a single renewal and retry. Network errors, rate limits and access restrictions are shown separately. Sign in again if the refresh grant is missing or the provider has rejected it as expired, revoked, already used or invalid.

Codex subscription catalogs, quotas, generation, Pelican tests, search and renewal require an HTTP or HTTPS proxy. The account proxy takes precedence, followed by the process settings `HTTPS_PROXY` and `HTTP_PROXY`, then Windows user settings. Quota checks retry once through the same proxy if the TLS handshake resets or times out after the proxy accepts the connection. A missing proxy, a matching bypass or a persistent proxy failure stops the request without a direct retry. Search requires a complete answer and sources.

For a full repository build, run `npm ci` at the root, then `npm run build`. This repository is not an npm workspace: root dev dependencies and the root lockfile supply React and React DOM for Web compilation, alongside Vue/Vite, at the versions declared by this plugin. Its own dependencies still describe the standalone package. Existing local `node_modules` do not replace clean root-lockfile validation.

Recognition diagnostics use the packaged Microsoft MIT-licensed Mandarin question “今天天气怎么样？” (What is the weather like today?). No system voice, PowerShell, Azure SDK or runtime download is required. The [diagnostic resources](../../../apps/desktop-assistant/assets/diagnostics/README_en.md) record the source, fixed hash and complete license, also shipped in the plugin’s `diagnostic-assets`. The selected ASR must support Mandarin. A sample failure still permits independent model and playback checks and leaves the voice chain untested. Normal microphone recognition does not depend on this sample.

The unique Rabi PC plugin adds **语音助手** at `/voice-assistant`. It owns its model session and does not require a Codex, DSH or persona Route. Its model/voice loops and settings UI reuse the same shared runtime as the standalone Web assistant. WorkBuddy uses the existing official domestic login; no account tokens are copied.

## Choose a persona and mode

Choose a persona in Voice Assistant, then switch modes. Open **Mode settings** or select the active mode again to edit it. End voice before switching modes or chats. Each chat keeps its own history.

- **Delivery** continues the existing persona chat on this PC. Paired phones keep delivering to it even when the PC changes modes. Configure the chat model, recognition and playback here.
- **Agent** opens a separate local chat for the same persona. The first visit creates it. Return to a chat, search previous chats or start another one. Use the chat model or choose a configured compatible service and model. **Allow tools** controls external tools and web search. Delivery and Agent simulate duplex speech with recognition, chat and playback. Both support interruptions and text input.
- **Duplex** connects directly to a speech model implementing the [OpenAI Realtime WebSocket protocol](https://developers.openai.com/api/docs/guides/realtime-conversations/). Choose a saved compatible service or enter a WSS URL and key. Set the model, voice, silence threshold, interruptions and optional input transcription. Check that the selected service supports realtime audio. Custom keys are encrypted locally. During calls the service receives audio, persona instructions, recent conversation and any wake context. Charges may apply. Missing configuration or connection errors are displayed. This voice-only mode makes no separate chat or synthesis request.

## Model services

Configure models under **Model services**. WorkBuddy CLI and Codex CLI each have one entry under **Language models**, with detection results and the models in their details. Voice Assistant and Workbench use that catalog and save their model choices independently. Multiple API connections can use the same endpoint with separate credentials, encrypted on the host. The WorkBuddy connection test reports an unavailable CLI component, a required sign-in, or a rejected chat authorization separately. For authorization problems, check the account in WorkBuddy on the computer running Model Services, then test the connection again.

Local Model Services displays saved API models and configuration controls first. The Language models tab adds subscription models as discovery completes. Saved models remain available to browse and edit during discovery.

The **Quota** column in the service list displays upstream quota for configured OpenCode Go, WorkBuddy, Codex, and Grok connections. WorkBuddy shows available credits. Subscription windows show the remaining percentage and any reset time supplied by the provider. Select **Refresh quota** to query again. Codex catalog and quota requests honor the account proxy first, then environment and Windows manual HTTPS proxy settings and exceptions. For a 401 response from WorkBuddy or Codex, the service tries to renew the saved grant once. Use **Services → Add account** to sign in to Codex or authorize WorkBuddy China. Codex opens browser sign-in with a local callback by default. Device codes remain available for other devices. Both flows use an isolated temporary directory. WorkBuddy detects current desktop accounts and matches grants by account and enterprise. Connect a China account from its row. International accounts show sign-in status only. Each saved account appears once with separate desktop and model access states.

To add OpenCode Go, choose **OpenAI / compatible** in **Model Services → Language models → Add model**. Enter `https://opencode.ai/inference/go/openai/v1/chat/completions`, a model ID included in your subscription, and your OpenCode Console API key. The model library groups the Go chat catalog by connection. Open its details to see the full list or edit the connection. RabiRoute sends the session identifier required by OpenCode Go. [OpenCode integration docs](https://opencode.ai/docs/console/harnesses)

Voice Assistant settings select saved services. For live recognition and playback, select a connected device and its model in the same searchable panel, or select an API service from the catalog. Background transcription continues to use a device model. Speaker recognition, image and video tabs can also save API connections for consumers that support the configured protocol.

Connection settings, encrypted credentials and onboarding are shared between personas. Encrypted conversation history and model context are isolated by persona and survive refresh/restart. Switching back restores the original history. The selected public persona document is applied in full; native voice settings remain with their original speech owner. Automation and Hook configuration are not silently converted into system instructions.

Open a model in Model Services to view its usage. API calls observed from this release onward are attributed to the saved connection and model. Token, cache and credit values come from provider receipts. Cache rates use only requests with both input and cache-hit measurements. Speech totals use records held by the computer providing the model. Media totals use jobs retained by this workbench. Empty records show “No usage yet.” Unreported measures show “Unknown.”

Updated phones and the Web interface connected to the same assistant PC share the **Voice Assistant** switch. Turning it off on either side stops assistant capture on connected devices when they sync. Saved records stay available. Offline devices sync after reconnecting. If the PC microphone was off, enabling the assistant from a phone keeps it off. To activate it, choose **Also use this PC’s microphone** in Web settings.

Background transcription is independent of persona selection. **Wake context limit** sets how many transcripts from the preceding 90 seconds may accompany the first utterance after a keyword wake (0 to 32, default 6). Set it to 0 to skip automatic context. To find older entries, the assistant can query `manager.speech.records.list` with `kind=asr` and `sessionId=mobile-assistant-background` on the computer that received the transcripts. This filter covers records tagged after the upgrade. Treat background speech as reference only.

The PC keeps capturing and transcribing after you leave the page. It retries service interruptions using the selected computer and model. Returning within the same Web session immediately shows the last known status and recent transcripts while the page refreshes. The status distinguishes missing setup, an offline computer, a missing or unavailable model, a microphone failure and an unavailable service. Turning off the assistant stops capture and recovery.

When Voice Assistant is on, the bottom-center control shows background transcription status. The pen moves while capture and transcription are available. Open the control to see the latest 12 completed background transcripts and tap it again to collapse. The history icon at the top opens the full records view.

Enable **Voice on all devices** and select **Start voice** or **Start duplex call**. The conversation stays visible after voice ends.

The voice assistant selects configured models from Model Services. The menu has one search field. Selecting a computer on the left updates the models on the right. **This PC** includes local models and API models configured on that PC. Selecting a model displays its name in the field. Background transcription uses a local recognition model on the selected computer. Model Services starts local models on demand. Synthesis requests `play:false`, and the assistant plays the audio on its device. Personas without a host voice can still chat and use API TTS.

A paired Rabi mobile app can use the PC's selected custom TTS provider. The PC synthesizes segments of the assistant reply from the current conversation, and the phone plays the returned audio. The model can keep working during synthesis and playback.

The dictionary in **Settings → Speech Recognition → Transcription Dictionary** is shared by Rabi PC and the Android assistant connected to that PC. Manager supplies hotwords, a prompt, or context as supported by the selected model. Android's recognition fallback uses the paired PC. The phone's background recorder follows its existing archive and transcription policy. FireRedASR2-AED, on-device keyword spotting, and the native AIUI glasses recognizer have no dictionary input.

In Delivery and Agent, the shared SDK interrupts speech after the first valid ASR text while model/tool work continues. Streaming recognition shows live text; utterance recognition shows input feedback. Desktop-pet presentation consumes the same real playback state, fenced by owner/persona/response/playback/revision. It does not start a second recorder or player.

Desktop capture filters matching playback transcripts during speech and briefly after it ends. New speech can still interrupt playback.

Turning on desktop-pet companionship starts live voice capture. When capture has stopped in the same persona's running session, companionship resumes capture in that session. Turning companionship on again while listening continues the current voice round.

When **Voice assistant** is on, the background microphone listens for the selected persona's configured wake words. Say a wake word or select **Live voice** to begin. Ending the conversation or leaving it idle returns to standby. Use **Upload audio for transcription** at the top of the page to transcribe a file.

The plugin registers an addressable `voice-assistant` Agent through `ownAgentAdapter`. The original persona chat remains the default delivery target. The currently open local Agent chat is separately addressable by ID. `nativeThreadOperations` lists and reads these sessions. `rabi_agent_deliver` uses a native sender bound to the actual published provider object and current session: JSON cannot supply source identity. Sending/reconciliation use the original Manager delivery permissions and receipts.

Other tools use the unified OperationSdk for current categories, pagination, search, schemas, invocation and native streams. No plugin operation allowlist is maintained. RabiLink determines reachable and authorized computers. Unknown writes retain their original identity, allow readback and block new writes until reconciled.

On Windows, the assistant can look up the foreground application's name and window title when a request depends on what is open. It reads the current window on demand before looking for related plans.

Build through the repository plugin/Web flow. The package includes shared-module closure, device scripts, Koffi, its Windows platform module and ws. Official CLI/Electron paths belong only in private host options; there is no dependency on the standalone Web server. Controlled-device four-source tests do not prove physical microphone, speaker, echo cancellation or remote-PC acceptance. Source, build, isolated preview, formal installation and live service results must be reported separately.

The mobile streaming API emits `speech-start` and `speech-end` around speech and delivers the final transcript separately. The end event updates the speaking state. The client still waits for the final transcript before settling the input.
