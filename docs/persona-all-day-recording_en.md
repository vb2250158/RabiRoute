English | [简体中文](persona-all-day-recording.md)

# Persona all-day recording

Open **All-day recording** in the role's **Message history** toolbar. You can browse history while capture is off. Select a marker or list item to preview it, and drag or zoom the timeline to browse a different period. The timeline reads original messages and deliveries alongside saved images, transcripts, and device events. It prefers the original message when a saved copy has a matching identifier. Use **Source** to filter the view, or select a channel tab to return to its conversations.

Recent records and messages remain visible when a history shard needs an index. Select **Repair index** next to the affected date to rebuild its derived index. The timeline refreshes when repair completes. Original records and media stay in place.

To save screen captures, add a **Screen** message rule under **Role configuration → Automation** and select **Save to persona history only**. An enabled rule uses the established 60-second capture interval. Agents can search for **screen capture** and open the original image using its authenticated media link. Speech service rules expose **Voice received**, when an accepted segment is saved before transcription, and **Transcription completed**, when the transcript is available to match.

The remaining capture settings, API and storage details cover historical records and compatibility callers.

First use of computer capture prepares RabiSpeech dependencies automatically with the packaged Python. No separate Python installation or manual script is required. Offline startup checks an existing environment against the shipped `requirements.txt`, repairing missing or incompatible dependencies after upgrades. Model weights remain separate downloads in model management. Only version and core-import validation writes the readiness receipt; dependencies stay in the local stable directory and installation does not modify the immutable release.

Preparation joins the single model-management installation job. Failures retain a concrete error and do not repeat downloads at each sample interval in the same Manager generation. Explicit installation retry in model management lets capture resume. The switch represents enable intent; status distinguishes preparation, first capture, failure, degraded sources and stale capture. `lastSampleAt` advances only on successful sampling. Preview timestamps belong to the displayed event, including an older frame retained while the next image loads. Live mode labels saved images as “Latest frame” rather than attaching the current clock.

Recording JSON, preview snapshots and media are written and synced to a temporary file before atomic replacement. Windows/NAS contention reported as `EPERM/EACCES/EBUSY/ENOTEMPTY` retries only that replacement asynchronously, at most 24 attempts with delays starting at 25 ms and capped at 250 ms. Capture is not replayed and the destination is never deleted as a fallback. Failure preserves the previous file, cleans the operation's temporary file and reports the original error. File-system failures and API authorization denials are displayed separately: `EPERM ... rename` no longer claims the current identity lacks permission. Persistent failures require checking contention or shared-directory access.

Event lists use the `(startedAt,id)` cursor through `GET /page?direction=older|newer&time=milliseconds&id=eventId&source=source&type=all|asr|image|window|status|device`. Pages contain at most 100 events. When `loading=true`, `hasMore=true` means the boundary is still unknown; navigation resumes after readiness notification without skipping an unread date. Entry progressively reads day indexes and retains every loaded event through virtual scrolling. Originals are not deleted.

Audio is saved under a stable event ID before transcription completes; subsequent states update that event. Mobile and PC use `pending/processing/ready/empty/error`, independently of media persistence. Local-only mobile recordings remain local. New data never forces historical browsing back to live.

Status: newly implemented; build, installation and physical-device acceptance must be checked separately.

Open **Message history → All-day recording** to review a continuous timeline and events, matching the mobile fixed cursor, drag, inertial scrolling and cross-date navigation. The default window is 30 minutes, with an edge-to-edge zoom span from 3 seconds to 24 hours. Dates provide jumps; Live follows the current clock. Microphone recording reuses RabiSpeech segmentation and ASR. Screen saves native-resolution PNG samples and camera saves JPEG samples; foreground-window events record title changes observed at those samples. This is not continuous screen video and does not infer user activity from an open window. Empty periods remain empty and capture failures are explicit.

The timeline is for review. Compatible PC capture endpoints require an explicit start. Startup ignores saved capture intent from older versions. Existing source settings, phone associations and media remain available.

Recording settings and Automation → Message rules share the event catalog. While recording, selected message sources save new event text received through local persona routes, without backfilling chats or copying attachments. Message rules can explicitly select capture events and receive their summary, type and ID without raw audio, video or images. System playback still follows companion playback transcription, and the recording session generates capture status automatically; neither needs a separate recording item.

Add **Home Assistant activity** as a standalone recording item. It subscribes to the Activity `logbook/event_stream` for vacuum progress, state changes and custom activities. Connect Home Assistant in Xiaomi Home settings; existing Agent event monitoring and camera recording remain independent. Starting or reconnecting backfills and deduplicates up to 24 hours from the current local day, then receives live events. Pausing recording or removing the item disconnects its subscription. Source failures do not block other recording items.

Device records preserve entities, display names, state text and source timestamps in the same storage and indexes as computer recordings. Recording activity does not download clips or execute device actions. Only explicitly configured message rules trigger automation.

Completed ASR is persisted before broadcast enters its independent bounded FIFO (32 queued messages). Slow Agent or Manager delivery cannot hold the next transcription. A full or failed delivery queue retains completed ASR; stopping cancels pending broadcasts without automatically replaying them.

Microphone ASR commits through RabiSpeech `records_changed` events without waiting for screen or camera samples. Connection and recovery backfill the current session; subsequent updates fetch stable record IDs. Processing and completed transcription update one event without recording twice. New microphone defaults accept 300 ms of voiced speech and segment continuous speech every 8 seconds; ASR compute time adds latency. Existing personal settings are preserved and remain adjustable in speech settings.

An existing local microphone session is shared, collecting only computer recordings since enrollment. Disabling or lease expiry leaves that listener running. If no listener exists, a temporary session is started and restored on release. Remote input is rejected; source or session changes are explicit errors. Existing ASR thresholds and message routing still apply. Sound that never meets recording/transcription thresholds is not a saved event.

After transcription, the updated phone app exports event timestamps, text and playable WAV through the authenticated resources channel to the computer that processed that event. A durable queue is separate from ASR acknowledgement, so network failures or an older PC cannot block transcription. Account and target are frozen at enrollment. Each persona explicitly selects which discovered phones to include; request bodies cannot impersonate another authenticated source. This covers new transcription events after the update, not automatic historical backfill inferred from old receipts, unuploaded phone videos, or health data.

Screen sampling uses `rabiroute_tray.desktop_capture.capture_desktop_pixels()`. F1 uses `capture_interactive_desktop()` in the tray process to read native pixels directly across all monitors. Screen samples are encoded at native size as PNG, without loading Qt, opening selection UI or changing the clipboard. F1 retains selection, multi-monitor coordinate mapping and interaction.

The preview sticks below the top navigation as the page scrolls. The timeline scrolls with the page, while the event list scrolls independently. Scrubbing positions the list; scrolling the list updates the center time and reviewed event. Both timeline markers and list cards are clickable and do not start a drag. The list uses buffered events and preserves its visible anchor on refresh; programmatic positioning does not feed back into timeline navigation.

Screen previews fit the complete virtual desktop without cropping, preserving the relative monitor positions, proportions and gaps from Windows display settings, including monitors below the main display.

## Storage and lifecycle

- Computer settings and events live under the persona's `all-day-recording/<host-hash>/`, separated by host. Settings contain no persisted running intent.
- Events are divided into UTC date directories by `startedAt`, with one stable identity-hash file per event. The page reads complete day indexes, merges incremental events and fills missing indexes by day in the background across UTC shards; each request is limited to 26 hours. Physical partitioning is not memory consolidation or deletion.
- PNG, JPEG and WAV files are written before event commit. Computer audio is copied into recording storage instead of depending on expiring speech caches. Phone audio uses ResourceCache and requires verified SHA-256/durable receipts for every block before event commit.
- The receiving PC owns `data/mobile-recording-events/`. Authenticated source plus stable event ID makes retries idempotent. Writes are serialized and use fsync plus atomic replacement. These records are not automatically replicated to other PCs/personas.
- Original recordings are not automatically deleted; only temporary atomic-write files are removed. Storage exhaustion, unavailable speech services and capture-device failures remain explicit.
- Users, safe local Agents, and authenticated remote Agents may query the timeline. Enabling recording alone does not notify an Agent; only explicitly configured capture-event message rules run.

## Public Manager API

Companion delivery reads microphone and system-playback ASR via `GET /api/roles/{roleId}/all-day-recording/transcripts?since=<milliseconds>&until=<milliseconds>`. Committed live records are immediately available; cold history reports `loading`, not no speech. Sources `microphone` and `systemAudio` retain original capture timestamps. When all-day recording is enabled, companion playback transcripts and WAV enter the same timeline; when recording is off, no persistent record is created.

Discover the current Manager URL through Host and verify `/meta`. These public endpoints grant safe local requests and authenticated remote Agents equal access, preserve Manager read-only restrictions, and accept no arbitrary paths or commands. Remote requests retain their original admission lease, revalidate after body reads, control-queue waits, storage and speech calls, and check again before writes, subsequent network calls, data disclosure, or raw media output. Revoked, replaced, or disabled-and-reenabled authorization never falls back to local access. Public permission does not change the authenticated phone resource owner, persona-visible device selection, or the Host’s single capture owner; a device tunnel is not an Agent credential.

Base: `/api/roles/:roleId/all-day-recording`. JSON success: `{code:0,data:...}`; failure: `{code:-1,message:...}`.

| Method/path | Contract |
| --- | --- |
| `GET /` | Settings, actual session state, last sample, errors and discovered mobile sources |
| `PUT /settings` | Boolean `sources:{microphone,screen,window,camera,homeAssistant}`; `intervalSeconds` 10–3600; `cameraIndex` 0–16; `mobileDeviceIds` from discovered source hashes; optional `messageSources` lists message type IDs and defaults to empty. Changes can be saved while recording |
| `POST /start` | Start saved sources; retry for the same active persona returns status; another owner fails |
| `POST /stop` | Drain the bounded in-flight sample and stop this session; repeated stop is a no-op |
| `GET /catalog` | Lightweight `days`, recent events and known `incompleteDays`, without waiting for full history |
| `GET /catalog?day=YYYY-MM-DD` | One day's available indexed events and completeness; no raw-event scans or day-write-lock wait |
| `POST /index-repair/YYYY-MM-DD` | Immediately acknowledge queued reconstruction; requests for the same persona/day share one task and publish completion/failure over SSE. Only derived indexes are rebuilt; originals remain intact |
| `GET /recent` | Current host and selected phones' recent snapshots, independent of history reconstruction |
| `GET /events?since=...&until=...` | Millisecond range, at most 26 hours; events ordered by source time |
| `GET /media/:day/:hash.jpg` or `.wav` | Read current persona/host media only |
| `GET /audio?since=...&until=...&id=...` | Verify event membership in the visible persona timeline before reading phone resources or speech audio |

Settings/start/stop use a single Manager serial queue. Start/stop are session-idempotent; after uncertain results, GET status rather than replaying across generations. Snapshot subprocess timeout is 15 seconds, speech API timeout 30 seconds. UI refresh uses `all_day_recording` SSE, not business-state polling.

Phone `PUT /api/resource-cache/data/recording-events` requires an authenticated resources tunnel. Body: `{id,startedAt,endedAt,text,chunks}`; timestamps are milliseconds, text at most 100000 characters, at most sixteen 1 MiB content-hash blocks. Every block must already belong to the authenticated source and pass integrity checks. Success is `{durable:true}`. Source/event identity makes retries idempotent. HTTP 400 is invalid data/resources, 403 authorization/read-only, and 404 an older PC without this endpoint. The phone later retries the same frozen queue item.

The list renders at most 24 nearby rows. Dense events from the same source are grouped into 0.5% timeline buckets; clicking selects an event and zooms in. Background refreshes coalesce into one pending request without cancelling an active read. Hidden pages defer automatic refresh until visible. Existing content and the browsing anchor survive refresh. A 100,000-event synthetic frontend test is not a NAS throughput benchmark.

Entry first displays the available persona preview and independently reads state, recent events and the lightweight date catalog. First paint queries only the viewport plus at least fifteen minutes of prefetch on either side, without reading every historical date. Scrolling uses stable cursor pages of at most 100 events; timeline queries follow the viewport. At most 24 rows render, and the tab retains a window of at most 2000 events around the browsing anchor. Evicted metadata remains queryable from the server; originals are never deleted and new events preserve the browsing position.

IndexedDB stores a per-persona display metadata preview with 24-hour validity. Tab memory retains at most four personas and 2000 buffered events per persona. Synchronous localStorage serializes only the bounded buffer; older oversized snapshots fall back to 200 recent events. IndexedDB writes occur at most once per thirty seconds. Oversized old snapshots are also limited when restored into the active window. Cache validity does not define original retention or prove successful capture. History reads have a 60-second deadline; status, recent events and images have twelve seconds; controls have forty-five seconds and are never replayed automatically. Cache database waits are bounded to four seconds.

`events-index/YYYY-MM-DD.json` is a rebuildable day index maintained by the current Host's write owner. A durable `.dirty.json` marker precedes each original write and is removed only after both original and index commit. Missing or damaged indexes scan in an isolated read process, without occupying the capture write queue. The owner journals committed events during the scan, merges by stable ID with newer versions taking precedence, and serializes only the final atomic index commit. Valid indexes do not depend on NAS directory timestamps; out-of-owner restoration must also invalidate the corresponding index.

Concurrent reads for a day coalesce; successful results cache for five seconds, bounded to eight days and 20,000 events per day. Successful owner writes invalidate the memory cache, and failures are not cached. Indexes and caches are reconstructible, never move or delete originals, and do not use archival 24/72-hour windows. Initial index reconstruction still grows with the number of files in a day. A day index does not implement server-side cursor pagination.

Slow NAS reads use the existing bounded read-process pools rather than Manager file-read threads. `catalog/recent/events/page` immediately return available memory snapshots with `loading/pendingDays/readError`, while cold reads coalesce in the background. Completion uses `all_day_recording` SSE fields `catalogReady/readDay/readFailed`. Missing or damaged day indexes still use a separate `index-repair` request, with one reconstruction at a time and at most 32 queued jobs, publishing `indexDay/indexFailed`. `GET /catalog?day=YYYY-MM-DD&summary=1` returns completeness and dates without the full day event body. Failures remain distinct from empty history; an unread date cannot establish the first-event boundary. Adjacent navigation resumes after readiness notification.

Index reconstruction uses a single-process queue owned by the recording runtime, still sharing the global six-task read budget, without queuing behind unrelated startup catalogs. The worker reads at most sixteen original events concurrently per batch. Owner shutdown cancels its reconstruction worker; unfinished indexes retain dirty markers for on-demand recovery in the next generation.

Concurrent index-body reads share a task and cache successful results for 30 seconds, bounded to 32 bodies and 64 MiB of serialized content in total. Missing, damaged and failed reads are not cached. The owner invalidates the cache before committing an updated index; dirty markers are checked independently, and an available index only establishes its saved portion. The current Manager also retains loaded capture intent, settings for at most 16 personas, and discovered phones in memory, updating them after successful owner writes and discarding failed initial reads. A new process reads persisted files again. Actual capture sessions remain the source of running state; cached metadata never proves successful capture. SSE updates arriving during a read coalesce into a refresh drained after completion; history failures and capture-state failures are displayed independently.

Manager read snapshots retain at most 32 settled entries and 64 MiB of serialized metadata, with a hard ceiling of 48 entries including pending reads. After five minutes, the next request triggers an asynchronous refresh rather than business polling. Committed owner increments merge into snapshots; invalidation cancels old reads and rejects late results. Restart rebuilds from persistent indexes. Recent previews retain at most 128 events per source; current media caches at most four items totaling 16 MiB, with older media loaded on demand through a read process. These are rebuildable display caches, not archival records, and use no archival 24/72-hour window.

## Wide review layout

After list-buffer eviction, the timeline retains source/bucket aggregates for the current query range. Selecting a marker restores its real event to the browsing window. All-day zoom preserves coverage beyond the 2000-event list buffer; adjacent navigation still uses the server cursor.

Entry selects the latest screenshot, falling back to the latest non-status event. Status and events load independently; restored tab data displays immediately and cache persistence is deferred. An interval index preserves overlapping long audio without scanning the entire buffer during navigation. Rapid navigation defers image reads by 150 milliseconds; superseded requests are cancelled and cannot overwrite newer selections. Images decode asynchronously before replacing the previous frame. The page caches at most four images totaling 16 MiB, released on exit. Audio loads on playback; transcripts initially render 600 characters with expansion on demand (event responses still contain the full text).

At widths of 1000px or more, the preview and timeline occupy a sticky left column (about 60%); independently scrolling events occupy the right column (about 40%), matching the overall height of the left column. Event count, source filtering and refresh sit between the page title and recording switch and wrap when needed. Narrow windows stack the panels. Events are newest first. Timeline navigation positions the list, list scrolling positions time, and refresh preserves the browsing anchor.


ASR review events appear only after successful transcription produces non-blank text. Raw audio remains saved but is hidden from the event list and historical timeline. Events keep their original capture time and identity, not the transcription completion time. Filters, pagination and previous/next navigation skip hidden audio before counting a page. Mobile live mode retains the microphone waveform. The mobile date/live/refresh toolbar includes previous/next event controls, and event type (ASR/video) is independent of device source.

Previous/next navigation selects immediately within a complete, untrimmed loaded range. Outside that range it loads a page asynchronously with a loading indicator and bounded wait. Events sharing a capture timestamp remain distinct and are traversed by stable ID.


The active recording session holds one isolated, persistent camera process and continuously drains frames to maintain automatic exposure. First open waits at least two seconds and fifteen frames before saving; later samples use fresh frames without reopening the device. Disabling the camera source, changing its index, pausing or orderly shutdown releases it. Manager renews the lease every thirty seconds; the worker exits after 120 seconds without renewal or when its parent disconnects, including when a driver read blocks. A snapshot waits at most fifteen seconds, then terminates that worker and reports failure; the next sample reopens and warms up. Frames stay in memory and JPEGs are saved only at the configured interval; no continuous video is persisted and driver exposure settings are not forced.


The microphone lease renews independently every 30 seconds, without waiting for frame capture, ASR computation or NAS writes. Renewal cannot acquire hardware. Stop drains an in-flight renewal before releasing the lease; release restores only the temporary session ID and retains updated model and capture settings.
