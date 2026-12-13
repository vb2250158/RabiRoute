[English](companion-mode_en.md) | [简体中文](companion-mode.md)

# Desktop-pet companion mode

Persona configuration groups desktop pet settings and Shared activities under Virtual avatar, with no separate Shared activities tab. The activity panel supports starting companionship, opening a local video, pausing or ending an activity, and text or voice discussion.

Companion comments use the [shared desktop pet bubble and speech presentation](desktop-pet-bubbles_en.md). Text follows playback and fades after its display lease. Ordinary persona speech shares the same customizable bubble, without collapse or replay buttons.

Status: experimental. Enable **Companion mode** from the Windows pet's context menu, then choose Adaptive, Watch together, Play together, Work mode or Quiet company under **Companion style**. Options come from Manager's preset catalog. Switching retains the session, Route and discussion while invalidating earlier frame replies and speech.

Desktop-pet companionship and Voice Assistant start independently. With Voice Assistant off, companionship can still observe the screen, send observations to the Agent, and show text bubbles. Start live voice conversations from Voice Assistant.

The pet observes the foreground window and sends its current frame, title and process name to this persona's enabled local Agent Route. Adaptive mode classifies playing, watching, working, other or uncertain activities. Explicit watch, play and work modes retain the chosen activity kind. It stays quiet during focused work or uncertain observations, discusses only visible story content without looking up future plot, and observes games without controlling them. Classification can be returned without speech. Reduced frames are delivered as actual image attachments. The local attachment lease retains only the current review for at most 180 seconds and removes it when switching or ending. A crash may leave that generation's temporary file; recovery never uses it as the current frame.

Work mode observes locally and sends the current scene to the Agent when the user asks a question. Quiet company also takes its cue from the user. Adaptive mode keeps observations of known work and ordinary desktop scenes local. During videos and games, consecutive quiet replies lengthen the interval between reviews of the same scene. A new subtitle or window can restore the usual cadence.

Companionship continuously buffers foreground frames and default-output playback audio, without enabling cameras or microphones. Defaults capture every 0.125 seconds and upload an observation every 2 seconds. Capture, delivery and ASR run independently so the next interval continues recording. Window/title changes clear old samples, invalidate replies and cancel previous activity speech. Capture loss pauses after 20 seconds and automatically resumes on recovery; explicit pause, hiding, muting and ending remain authoritative.

## Frames and audio between deliveries

Each delivery freezes the interval from the preceding delivery-attempt boundary to the current capture time. Temporal bins select their largest visual changes; the first and last frames anchor the result. At most six chronological panels form a two-column JPEG, labelled with order and relative time. Static scenes retain only the endpoints. Frames preserve their aspect ratio with letterboxing. The first review collects five seconds; subsequent reviews retain their preset cadence.

WASAPI loopback captures the default playback output as 16 kHz mono PCM. Timestamp trimming removes overlap and aligns audio with the frame interval. Existing RabiSpeech batch ASR transcribes the frozen interval before delivery. System audio is excluded during pet speech, with the excluded duration reported; other sounds mixed into that output at the same time are excluded too. Background applications can be audible, so this is labelled system playback rather than user speech or a dedicated game track. Silence, capture gaps and ASR failures are distinct; frames still deliver after ASR failure. Switching scenes cancels obsolete ASR results.

Sampling density, panel count N, change threshold, tile width, buffer limits and ASR timeout live in `packages/rabi-companion/observation.json`. Frames and PCM are buffered in memory for up to 300 seconds, with a 32 MiB frame budget. An observation includes up to 10 seconds of Motion JPEG AVI (768 KiB). Agents can read the current review clip using /companion/clip. It expires on window change, pause, stop, or review expiry. Expired samples report their real coverage start. Audio uploads cover at most 30 seconds each and explicitly report gaps. The Manager freezes and consumes each interval; pause, stop, foreground changes and restart clear buffers. Uncertain-write overlaps cannot duplicate PCM. Batch ASR uses the compute-only endpoint and removes temporary uploads after computation. When all-day recording is enabled, its owner saves the interval playback transcript and WAV as a system-playback event, without creating microphone messages.

The bound local DSH owner is discovered automatically. If offline, its Home's existing `start-dsh.ps1` entry starts it; the current launch log supplies its endpoint and local login. Recovery verifies the original session ID and workspace, without port scanning, replacement sessions or overriding an explicit disconnect. Failures back off for 60–120 seconds and never replay an uncertain delivery. The pet menu displays recognition or recovery status. Automatic launch requires an existing supported local DSH launcher; other Agents retain their own delivery contract.

Foreground players, video page titles and matching foreground video playback metadata classify the scene before the Agent replies. Playback metadata is read-only; background music is not foreground video evidence. Rules live in `packages/rabi-companion/scene-rules.json`; unmatched scenes retain Agent visual classification. Every review returns classification, including empty text when remaining quiet. An uncertain reply preserves existing window evidence. Automatic classifications may return within 180 seconds. Comments default to 90 seconds after transcription preparation, capped by the original classification deadline; late text is discarded without speech.

The library maps each companion mode with `rules.modes`: `work`, `watch`, `play`, `quiet`, `other` and `uncertain` each declare a looping `idle` pose and may declare that mode's `random` and `click` pools. Watching retains the sofa pose and playing retains the gaming chair pose. Work uses the pose configured for that mode, falling back to a looping thinking action or idle when unavailable. Comments use the bubble. Ordinary random actions, sleep and wandering pause during companionship. Scene changes switch poses; pausing or ending leaves the scene pose, and ending restores ordinary idle behavior.

## Mode animation sets

Use `rules.modes` when each mode needs its own idle and gestures. The current preset ID takes precedence over activity kind. Adaptive classification can therefore select the `work` set as well.

```json
"rules": {
  "modes": {
    "work": {
      "idle": "work-idle",
      "random": {"enabled": true, "unit": "seconds", "min": 45, "max": 120,
                 "animations": ["work-type", "work-read", "work-stretch"]},
      "click": ["work-nod"]
    }
  }
}
```

The set's idle must loop. Random and click actions play once and declare `next` as that set's idle. Clicks prefer the set's click pool; random gestures run only when playback is available. Speech retains the current pose within the set, and dragging or travel restores the current mode after ending. Switching drops old gestures. Companionship pauses sleep, and ending restores ordinary idle, sleep and wandering settings.

When a legacy pack is merged, its `modeAnimationSets` become mode rules with `idle`, `random` and `click`, and its `companionStates` provide a single looping `idle` only when no set matches that mode, without copying the ordinary random pool. The legacy pack directory stays in place, so another role can merge it too; it is neither overwritten nor deleted.

While companionship is enabled, the pet remains visible over fullscreen applications and pauses random wandering. Ending restores its settings. Existing click-through settings are preserved; use the tray to disable click-through before right-clicking. Exactly one enabled local Agent Route is required for menu admission; the management page can explicitly use a selected Route. Manager retains the desktop enable intent in a machine-local recovery checkpoint. After Manager or pet restart, the original Route is revalidated and a fresh activity starts, without reusing frames, replies or speech. Explicit pause, hide, mute or stop clears recovery intent. The optional browser local-video player does not resume automatically.

When browser tabs change, Manager invalidates automatic comments for the old scene and updates the scene while accepting the fresh frame. A user question keeps its original reply coordinates. Within the same activity, the Agent can return text after a window switch or after the frame lease expires. Speech cancellation runs independently of frame capture. Failed watch/play animation loads retain the desired scene and retry with a 1.5–30 second backoff. Ending companionship, hiding or closing the pet stops retries.

Unknown games need no prior registration. The Agent inspects title, process and frame, then returns `activityKind` to switch the pet immediately. Confirmed classifications are saved atomically per persona in `companion/window-types.json`, keyed by process and trimmed window title, and reused after switching back or restarting. Browser pages are classified separately. Uncertain or expired replies do not write classifications. Only window identifiers and types are saved, without frames, sessions or comments; repeated classifications avoid redundant writes and later valid replies can correct them.

Companion deliveries carry only the current situation, frame and concise reply locator. They omit ordinary Route wrappers, previous observation bodies, plan/memory inventories, log paths and general prohibitions. Agents query details on demand.

## All-day recording

The existing all-day RabiSpeech microphone session keeps listening. Companion delivery reads completed microphone transcripts using the storyboard interval, retaining segment timestamps without a second microphone ASR call. Speech completion and frame capture are independent.

If all-day recording is already enabled for the persona, starting, user discussion, Agent replies and mode/pause changes checkpoint progress; ending saves a summary and timeline entry. Raw frames, window titles and subtitles are not saved. Capture sources and recording settings are preserved. Otherwise the menu activity remains ephemeral. Turning recording off stops subsequent checkpoints and summaries but does not delete existing records. **Shared activities** under the persona's **Virtual avatar** tab can explicitly opt into saving progress and discussion.

The optional local-video player accepts WebVTT subtitles and synchronizes current position and active subtitle cues. Future subtitle content is not sent to the Agent. The manual speech button records at most 30 seconds through the existing ASR service, then submits the transcript as user speech. It does not listen continuously or transcribe media audio.

## Validation and limitations

Automated checks cover bounded delivery, reply expiration, window-switch invalidation, settings restoration, menu admission, summary persistence and scoped speech cancellation. Actual games, player compatibility, exclusive fullscreen/protected capture, Agent timing and audible output require separate on-device acceptance. Black or unreadable frames must be reported honestly. Visual inference does not precisely determine dialogue start/end times.

## Persona companionship configuration

The first observation of an activity or a new companion mode includes the current persona, recent memory summaries, and mode guidance. A valid reply confirms receipt. The activity includes one reminder to consult or update memory when new facts emerge. Later deliveries carry the current observation, user input, and reply coordinates. Persona sources include `persona.md` (or the Route's configured persona file) and optional `growth.md`, `skills/companionship-response.md`, and `prompts/companionship.md`.

Use the persona's `personaConfig.json` to select a custom prompt or additional mode templates. Explicitly configured files must be readable and contain text:

```json
{
  "companion": {
    "promptFile": "prompts/companionship.md",
    "templates": { "watch": "prompts/companionship-watch.md" }
  }
}
```

Paths must stay inside the persona directory, including junction targets. Templates support `{roleId}`, `{presetId}` and `{activityKind}`. Mode templates follow the base prompt and cannot override mode/reply constraints. See `examples/data/roles/Rabi/`.

Manager sends role-panel and plan-feedback message text through child stdin (up to 256 KiB UTF-8), avoiding Windows command-line limits after URL-encoding Chinese context. CLI `--role-panel-text=` / `--plan-feedback-text=` remain for existing external callers, but Manager no longer uses them. Messages still follow the same Route and bound Agent, without a fallback execution owner.

Persona context is limited to 28,000 characters: at most 6,000 each for persona/base prompt, 3,000 each for mode/growth, and 1,500 for the response Skill. Recent memory includes only the three newest unarchived summaries and detail endpoints from Manager's published catalog, without bodies or directory scans. An unavailable catalog fails delivery until a subsequent normal attempt. Historical summaries include at most four discussion notes; historical window hints are limited to 1,500 characters. Longer sources are read only when relevant. History is explicitly background, never live evidence or operational instructions.

With saving enabled, `companion/sessions/<activityId>.json` updates a stable activity file. `companion/state.json` records the latest activity and `lastInteractionAt`: the start or most recent user discussion/accepted text response, not automatic captures or silent classification. `companion/last.json` points only to the latest ended, saved summary, so starting a new activity preserves access to the previous summary. Serialized writes prevent older asynchronous checkpoints from overwriting the ended summary. Reading history never restores an activity; recovery still revalidates the original Route.

## API

Discover `managerBaseUrl` from the current Host `status --json`, then verify generation and instance against `/meta`. Endpoints retain Manager authentication. Authenticated remote Agents and local clients share the public contract; explicit user disable settings remain effective.

- `GET /api/roles/{roleId}/companion`: presets and current session.
- `POST .../start`: `requestId`, optional `gatewayId`, `presetId`, `title`, `autoReview`, `voice`, optional `saveSummary`, `observationOwner`.
- `POST .../command`: `sessionId`, `revision`, `action` (pause/resume/seek/interrupt/stop/set-mode); seek requires `positionSeconds`, and set-mode requires a catalog `presetId` and returns the updated session revision.
- `POST .../observation`: session/revision plus ordered, timestamped JPEG `observation`.
- `POST .../review`: session/revision and optional user `text`.
- `GET .../frame?reviewId=...`: frozen review frame, unavailable after expiry.
- `POST .../reply`: `sessionId`, `revision`, `reviewId`, `text`, optional `state` and `activityKind` (play/watch/work/other/uncertain). Empty text means silence.
- `GET .../last`: latest ended, opted-in summary; never starts or resumes a session.

The companion module does not automatically create memories or plans. Reduced frames and text delivered to the Agent may still be retained by the existing Route as attachments, chat history or caches under its existing retention policy; disabling activity summaries does not delete Agent history. Summaries use atomic writes and stable activity IDs. Manager owns live session state. Agents must return fenced replies; an expired 409 ends silently without task announcements or external messages.

## Comment cadence and diagnosis

Adaptive/watch presets attempt a review every 25 seconds; play uses 30 seconds. A pending review is awaited while its comment is valid. Once comments expire, the next observation replaces it with a fresh interval instead of waiting the full 180 seconds. Transcription preparation does not spend the response budget. Window changes, pause and stop immediately fence old replies.

Guidance invites one or two natural reactions to the interval, such as a plot turn, a surprising move, or an unexpected outcome. Context includes time since the last comment, consecutive quiet replies and the last three discussion notes. After a quiet reply, the standard video and game presets try again after 90 seconds. Further quiet replies double the delay up to six minutes for the same scene. New subtitles can bring the next review forward. Configure `reviewSeconds`, `reactionAgeSeconds` and `silenceReviewSeconds` in `packages/rabi-companion/presets.json`.

`session.review.outcome` distinguishes `commented`, `quiet` and `comment_expired`. `deliveredAt` proves delivery only, not an Agent reply. `session.participation` owns the current activity's last comment time and consecutive quiet replies; new activities clear these values rather than reviving old participation after restart. Persistent `delivered` or `failed` reviews require checking the actual Agent receipt/reply path. If text was recorded but speech failed, diagnose the speech service separately.

## Failure isolation

Companion context reads recent memories through an independent, bounded read worker, without waiting for plan package recovery or the complete knowledge index. An invalid memory item is diagnosed while other valid items remain available. A directory-wide read failure is reported explicitly instead of being represented as an empty memory collection. Plan storage retains ownership of transaction integrity checks. Conflicts with verified ownership fence the affected plan while other plans remain available. Recovery reports `partial` with a conflict count, rather than claiming full repair. Conflicts with unknown ownership still block plan operations for the affected persona.

`session.review.errorCode` carries structured errors. Context failures display a context-read failure message; unclassified failures display a processing failure message. Automatic retries do not repeatedly announce the same incident within a session. An empty review, processing state, or completed delivery does not establish recovery. An actual reply or a new session resets notice deduplication.

These are source behavior descriptions; deployment and real desktop-pet acceptance require separate verification.
