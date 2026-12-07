<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.desktop-pet

Right-click the desktop pet and turn on Companion mode to start or resume live voice with that pet's persona. End live voice in the voice assistant.

This built-in Manager plugin reuses original persona assets, desktop settings, catalog workers and motion receipts, and provides `manager.desktop-pet@1`. It does not start a replacement pet runtime inside Manager.

`DesktopPetOwner` and `createDesktopPetOperations` register these HTTP operations. Paths start with `/api/desktop-pet/roles/:roleId` and operation IDs start with `manager.desktop-pet.`.

| ID suffix | Method and path suffix | Result |
| --- | --- | --- |
| `binding.read` | GET empty suffix | Original persona binding and defaults |
| `binding.patch` | PATCH empty suffix | Merge and persist binding |
| `binding.put` | PUT empty suffix | Preserve native merge semantics |
| `dialogue.read` | GET `/dialogue` | Persona dialogue and its revision |
| `dialogue.update` | PUT `/dialogue` | Save the selected persona's lines |
| `say` | POST `/say` | Display a line on the persona's pet, with optional local speech |
| `speech-settings.read` | GET `/speech-settings` | Read the pet's speech default |
| `speech-settings.update` | PATCH `/speech-settings` | Save the pet's speech default |
| `display.primary.read` | GET `/display/primary` | Primary display coordinates in the pet's Windows session |
| `transcripts.append` | POST `/transcripts` | Persist original persona ASR source/id/time, or TTS playback text with matching persona and voice |
| `packs.list` | GET `/packs` | Native catalog; `scope=runtime` selects runtime cache only |
| `packs.import` | POST `/packs/import` | Import original GIF, PNG or ZIP bytes and populate runtime cache |
| `packs.cache` | POST `/packs/:packId/cache` | Promote a validated shared pack into immutable runtime cache |
| `assets.read` | GET `/packs/:packId/assets/:assetPath` | Original GIF/PNG bytes |
| `motion.submit` | POST `/motion` | Accept a motion request and return its native receipt |
| `motion.receipt` | GET `/motion/:requestId` | Read a receipt from this Manager generation |
| `motion.runtime` | POST `/motion/runtime` | Claim native renderer work or acknowledge it using the original claim token |

Send `{"text":"I can hear you.","tts":false}` to `POST /say`. Omit `tts` to use the pet's saved default. Unconfigured pets display a bubble only. The pet's context menu or `PATCH /speech-settings` with `{"tts":true}` or `{"tts":false}` saves the default. An explicit value applies to just that request. Voice clients that play their own audio should send `tts:false`. With `tts:true`, the persona's default voice uses the local playback queue and the same bubble appears when playback starts. HTTP 202 confirms that text was published or speech was queued. Check `playbackJobId` in the speech playback status. Silent calls publish a temporary bubble event.

Assets retain relative paths, realpath containment, cache preference and shared-source fallback. Only finite GIF/PNG files are returned, without JSON/base64 wrapping or new SSE/WebSocket endpoints. The asset limit is 64 MiB; binding/transcript JSON is 64 KiB, motion JSON is 8 KiB and raw imports are 128 MiB. Original expanded-archive size, entry, script and path rules remain enforced by the native importer.

Settings writes retain shared normalization and mutation audit. Native owners retain import, immutable cache promotion and transcript identity. Authenticated remote connections use the same public contracts and explicit user disables, without another persona or local-origin grant. Motion submission requires `Idempotency-Key=requestId` and identical content for identity reuse. Public receipts exclude renderer tokens. Runtime acknowledgments still require the matching original claim token; success additionally requires verified arrival. HTTP 202 and running are not completion.

Catalog reads use the original Manager worker pool. Response timeout and actual worker release are tracked separately. Retirement stops admission, joins accepted operations including bodies still being consumed, then joins original worker releases. Disconnecting does not forget or automatically replay file effects. Motion receipts retain their original settings-object and Manager-generation scope, capacity, timeout and one-hour terminal retention; they are not durable across restarts.

Isolated tests establish contract, file, receipt and asset behavior only. They do not start a real pet or establish desktop movement, rendering, speech or physical-device acceptance.

ASR uses the same `POST /transcripts` with `personaId`, `kind: "asr"`, `source`, `id`, `text` and `time`. Gateway saves raw messages and conversation context before requesting the pet display. A disabled plugin or unavailable Manager records the missing derived display locally; raw records and other personas remain usable. An identical replay with the same source, kind and ID returns `appended: false`; the original archive owner still rejects conflicting content. TTS continues to require `voice` to match the path persona.
