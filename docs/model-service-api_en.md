[简体中文](model-service-api.md) | English

# Share model services over HTTP

Open **Model services → API management** and select the computer that runs the models. The page lists its LAN addresses and connected RabiLink HTTPS relay addresses. An API key works at every address for the computer that issued it. LAN addresses follow that computer's LAN access setting. For WAN access, sign the model host into a RabiLink account and keep it connected to the relay.

Name the key, select callable models from the local model library, and choose 7, 30, 90, 180, or 365 days or no expiry. The default is 30 days. CLI entries are excluded. The duration starts when you save. Copy the key when you create it, since the full value is displayed once. Deleting a key ends access to inference and existing results for that key. Jobs already accepted continue running. API keys grant access to model inference only.

## Add or import a model service

Open **Model services → Services** to see each service’s quota and model counts by type, including text, image and video. If the same service offers a model with the same type and ID through both API and CLI, it counts once. Reference entries appear separately. AutoDL lists workflow counts by type.

Select **Supports API** to see connection details or **Supports CLI** to see the command-line tool and models detected on this computer. To inspect Antigravity models, search for Antigravity and select **Supports CLI** in its row. **Test connection** sends a real model request.

To connect an API, choose **Add service → Add API model**. For an OpenAI-compatible API, enter the complete chat endpoint, default text model ID and key. Save to read the model catalog. Use **Add another model** to supply missing model types and IDs for this connection.

**Model library** lists individual models by output type. One API can provide text, images, video and speech. Select **View** to see the connection and quota on the same computer. Models marked **Official catalog · access unverified** come from the [MiniMax catalog](https://platform.minimax.io/docs/guides/models-intro). Your account controls access. Calling a model also requires a supported protocol in the feature using it.

A PC import includes the saved connection and manually added models. The destination reads the provider catalog independently. For a one-time copy, open the destination computer's local console. Both PCs must be online, signed into the same RabiLink account and running a version with import support. On the source, enable model sharing for the service. On the destination, choose **Import from another computer** above the service list, select the source and the service or subscription account, and select **Import to this computer**.

The destination stores its own encrypted copy of the API key or selected Codex or Grok grant. It can make calls while the source is offline. Changes and removals do not sync. Importing an identical connection or an existing account leaves it unchanged. Provider token rotation may require a new sign-in. Desktop-only logins and local endpoints are unavailable for import. If confirmation is lost, refresh the destination list before retrying.

### Volcengine

Go to Model services → Volcengine → Details. Official speech recognition and synthesis services that used the same key appear together. Existing service IDs, voice, recognition mode and usage are retained. Save with a blank key to reuse an existing one. To add an account, select Volcengine under Add API model and enter its API key once. Each account stays separate.

Speech recognition and [bidirectional streaming TTS V3](https://www.volcengine.com/docs/6561/1329505) keep the speech credential. Speech settings select the voice and the resource matching the model and billing option. Ark Seed Audio and streaming TTS are separate capabilities. To use one credential for both products, grant the [IAM API key access to both speech and Ark](https://docs.volcengine.com/docs/ark/iam-api-key-best-practices?lang=en).

After saving, Ark uses the primary key by default to read the [model catalog](https://docs.volcengine.com/docs/ark/models-api?lang=en) and selects Chat or Responses per text model. If authentication fails, choose the separate Ark key option in Details and enter an [Ark key](https://docs.volcengine.com/docs/ark/manage-api-keys?lang=en). Clear that option and save to share the primary key again. Reading the catalog makes no inference calls. Access may differ from catalog visibility. Models without a matching adapter are marked for reference.

Submit `kind=provider`, `provider=volcengine` and `name` to the local `POST /api/model-services/api-models` endpoint. For an update, set `id` to the existing `providerAccountId`. The primary `apiKey` and optional `arkApiKey` are write-only. Leave them blank to keep saved keys. Pass `useSharedArkKey=true` to remove the separate Ark key. Omit endpoint and credential references. Read `view=configured` and `view=subscriptions` from the same path and combine records by `providerAccountId`. The `volcengineCatalogs` array reports each account’s catalog status and count. Select a model by its own `id` and check `invocation` for module support.

#### Use a specialized Ark model

Find the model under its account. Regular text, transcription and streaming speech use `generate-text`, `transcribe` and `synthesize` respectively. Only rows with `invocation=invoke-ark` use the local `POST /api/model-services/invoke-ark` operation. Remote chat permissions do not grant access to these specialized operations.

| `arkOperation` | Contents of `parameters` | Result |
|---|---|---|
| `translation` | `text`, `translation_options.target_language` and an optional source language | Translated text |
| `embedding` | A string or array of strings in `input` | Vectors |
| `multimodal-embedding` | Content items in `input` | Multimodal vector |
| `image` | `prompt` and model-specific image options | Images |
| `audio` | Content items in `content` | Ark audio. Use `synthesize` for speech. |
| `video`, `3d` | Content items in `content` | Task and status receipt |

For a translation, replace `<id>` with the service ID from the selected catalog row. The optional `operation` must appear in the row's `arkOperations` and defaults to `arkOperation`.

```json
{"id":"<id>","parameters":{"text":"早上好","translation_options":{"target_language":"en"}}}
```

Read the result from `data.result`. For video and 3D tasks, retain `data.taskReceipt`. To check status, submit `{"id":"<id>","taskReceipt":"<receipt>"}` to the same endpoint without `parameters`. A receipt is bound to its account, model and Ark key revision. If submission is uncertain, check the Ark console before trying again to avoid duplicate charges.

Specialized requests have a 32 MiB limit. Supply inline media only. Model, address and authentication are fixed by the service. New requests can incur charges. Catalog visibility and adapter availability describe what Rabi can submit. The provider determines permissions, quota and valid model options.

## Manage Codex accounts from account quotas

Both Codex API subscription paths require an HTTP or HTTPS proxy on the model host. This covers Pelican tests, catalogs, quota checks, search, text generation and server-side renewal. Check the account proxy, then the process settings `HTTPS_PROXY` and `HTTP_PROXY`, then Windows user settings. A system tunnel alone does not provide a proxy address.

If a proxy is required, check the address and any bypass rules such as `NO_PROXY` for `chatgpt.com`, `auth.openai.com` or `api.openai.com`. Rabi also checks for a proxy before launching the sign-in helper. Browser traffic, Codex Desktop and the proxy's own outbound routing follow their respective settings.

If the TLS handshake resets or times out after the proxy accepts the connection, the affected quota check retries once through the same proxy within the original deadline. If the proxy error persists, check the listening port and the upstream node’s connection to `chatgpt.com`, then select **Retry**. Saved quotas reflect the last successful check. Rabi never falls back to a direct connection.

Choose **Sign in again** on a row to see the account and its local note above the approval steps. If you cancel and choose **Use a device code**, the same account stays selected. **Add a different account** clears the account and note from the sign-in panel.

In the local account quota list, choose **Remove account** under the account name, check the account and confirm. You can remove an account even if it needs to sign in again. RabiRoute stops using its models and keeps its local notes. This leaves Codex Desktop signed in and the OpenAI account intact. To clear notes too, choose **Edit**, clear the text and save before removing the account.

In **Model services → Services → Codex**, open account quotas. **Signed in** identifies the local Codex account. Saved notes stay visible under each account name in the quota list and when you select accounts for a batch pelican test. Notes are stored as plain text on this PC. Keep passwords and two-factor secrets out of them.

**Loading note…** means the service has yet to return the note. Choose **Reload** on that row after 15 seconds or if the read fails. Switching stays disabled until Rabi can verify the desktop sign-in. A timeout or temporary connection failure on the first check triggers one automatic retry. Choose **Check again** if necessary. These checks never repeat a save or an account switch.

Sign in to the same RabiLink account on both computers. Open **Sync accounts** on each local console. Select the other computer and choose **Allow this sync**. Within five minutes, select the first computer on the other console and choose **Start two-way sync**. You can cancel unused permission. Choose only a trusted computer because both sides share full notes. Use localhost on each computer to start a sync. On the same computer, you can also view and edit notes by opening its own LAN IPv4 address directly. Other devices and forwarded connections cannot read notes.

With Voice Assistant 1.1.134 or later on both computers, sync combines both account lists, up to 128 accounts. Accounts saved on just one computer appear on the other with their notes, tested models and pelican results. An account removed on only one computer will return on the next sync if the other computer still has it.

Each computer checks access and quota through its own proxy. By default, only verified access is shared. Access with quota left takes priority. When both grants have the same status, the newer one wins. Exhausted accounts still show zero quota. A newly listed account without verified access requires sign-in. You can read its notes and previous results immediately. Sign in or sync valid access before making model calls. Proxy timeouts do not count as rejected credentials. Each computer keeps its own proxy settings and current desktop sign-in.

To switch directly on the other computer, update both computers to Core 0.1.239 and Voice Assistant 1.1.136 or later. Select the other computer and check **Include desktop sign-ins** on both sides before allowing and starting the sync. This shares full sign-in credentials. Use it only between trusted computers you control. Sync preserves independent sign-ins and fills missing or invalid ones. The **Desktop sign-ins added** row shows how many each computer received. The desktop uses a received sign-in only after you confirm a switch.

When one computer renews a shared sign-in, the copy on the other computer can stop working. Sync again or choose **Authorize and switch** if needed. For frequent simultaneous use of the same account, sign in separately on each computer.

The newer nonempty note wins, with a recovery copy for conflicts. Evidence merges by account and model. Each account keeps the result with the latest finish time. Quota and proxy status are checked locally. If the connection drops, refresh both lists before retrying. With Voice Assistant 1.1.138 or later, incomplete counts from the other computer leave the sync result unconfirmed. Both computers may have already saved changes. Check accounts and notes on both before retrying.

Choose **Switch** if the account already has a desktop sign-in on this computer. A synced account can show quota before it has local desktop authorization. For these accounts and accounts that need to sign in again, choose **Authorize and switch** in account quotas or the pelican test. Sign in with the account shown. RabiRoute checks the account and quota again before asking you to confirm the switch. Cancelling the switch keeps the new authorization and your current desktop session. Choose **Sign in again** to renew access only.

Check the target, then choose **Switch and restart**. Save your work first. Quitting Codex can interrupt tasks. The dialog flags exhausted, stale or unavailable main quota. Independent feature limits do not affect the main quota classification. If the login changes during confirmation, check the new state before trying again.

Rabi waits for the desktop app and its backend to exit, keeps the previous sign-in in the native account list, and reopens Codex with its configured launcher. Model and proxy settings stay in place. CLI clients sharing the login file pick up the change. A sign-in missing from Rabi's list cannot be selected there. The two most recent protected login backups stay on this PC and are never automatically imported.

After checking the local sign-in, the page briefly checks the new process for connection events, model output and activity in previously active sessions. It sends no test messages. Evidence may be unavailable while idle, during startup or when logs cannot be read. Check progress in Codex before attempting another switch.

This action supports a running Windows Store installation of Codex with file-based login. Sign in again if Rabi cannot renew an older grant. If it cannot confirm exit, it keeps the original login. With Voice Assistant 1.1.138 or later, the model service adopts a synced desktop sign-in only after confirming the switch. If the switch never starts or rolls back, existing model access stays in place. If startup is uncertain, check the Codex window and account list before retrying.

`GET /api/model-services/codex-desktop-account` returns `currentId`, `currentRevision`, `supported`, `busy`, `identity` and optional `verification`. The ID is `null` if no saved account matches. After confirmation, send `POST` (contract 2.0) to the same path with the two Manager identity headers described below, the target `id`, the latest `currentId` and `currentRevision` in `expectedCurrentId` and `expectedCurrentRevision`, and `confirmRestart: true`. Reload older pages before switching. If disconnected, read the state again to avoid a second restart.

### Switch when the main quota runs low

Open the automatic switching settings at the bottom of **Codex → Account quotas**. Select fallback accounts and drag them or use the arrow buttons to reorder them. Saving the order alone leaves switching off. RabiRoute must keep running, but you can close the page. Changing the current login disarms the rule.

Choose an integer between 0 and 99. At 2%, two live checks must show 2% or less remaining in the lower of the 5-hour and 7-day main windows. Codex restarts once to switch to the first selected account with more than 2% remaining. At 0%, switching waits for exhaustion. If the threshold is already met, the first check after enabling can trigger a restart.

Desktop quota notifications are combined before a fresh check. A periodic check covers missed events. Expired or unknown readings, network failures, sign-in failures and model-specific limits do not trigger a switch. The rule disarms before restarting and never retries an uncertain switch. Version 1.1.0 adds optional `thresholdPercent`. Older data defaults to 0 and writes that omit the field preserve the saved threshold.

With recovery enabled, the new account can process the original context. Select only accounts authorized for that work. RabiRoute waits for native recovery first. With a verified Desktop connection it can send one continuation to a confirmed idle task still on the same interrupted turn with no pending actions. It skips stopped, archived, superseded and approval-blocked tasks. Repairing the connection requires local confirmation and restarts Codex, interrupting active work.

`GET /api/model-services/codex-desktop-auto-switch` returns the sign-in, revision, priorities, recent status and connection readiness. POST to the same endpoint with both Manager identity headers and `expectedRevision`, `expectedCurrentId`, `expectedCurrentRevision`, `order`, `targetIds`, `enabled`, `resume` and `confirmRestart`. Enabling requires restart confirmation. Only selected IDs in `order` participate. Read back the settings after a lost reply. Recovery counts indicate observed activity or confirmed delivery. Check pending tasks separately.

## Add and manage subscription accounts

On the model host, open **Model services → Services → Add account**. Windows x64 supports sign-in without DSH. RabiRoute encrypts the saved account locally and updates services and quotas after authorization.

- **Codex**. Choose **Add account** in the service row, or search for Codex under **Add account** and choose **Sign in with ChatGPT**. Confirm in the browser on the model host to add the account automatically. If your browser blocks the pop-up, choose **Open sign-in page**. On a different device, choose **Use a device code** in the account panel. The host needs Codex CLI. Each sign-in uses a temporary directory and leaves the existing Codex session intact. Repeat to add another account or import existing local DSH accounts. Quota details show full account names. When you choose **Sign in again**, use the account shown in the dialog title. With Voice Assistant 1.1.139 or later, changing the member in a DSH profile preserves the original account and its notes. Use **Add account** for the new member. To renew an existing account, choose **Sign in again** on its row.
- **WorkBuddy**. RabiRoute detects current China and international desktop sign-ins and ignores historical backups. Returning to the page triggers another scan. A matching China account and enterprise share one row with the saved grant. Existing valid grants are reused. Choose **Connect account** to approve access on the provider website if needed. The service follows a linked China desktop account until you manually switch or add a different account. After removing the active account, select another explicitly. International accounts show desktop status only.

Send `POST /api/model-services/subscription-login` with `provider` set to `codex` or `workbuddy` and `action` set to `start`, `poll` or `cancel`. Only Codex `start` accepts `mode`. The default `browser` uses a local callback. Select `device` to receive a device code. Set `accountId` to an `id` from `desktop` or `accounts` to connect a detected China account or renew a saved one. The service checks the target and identity again before saving. Use the original `loginId` to poll or cancel. Keep the sign-in URL and device code private. Read WorkBuddy accounts with `GET /api/model-services/workbuddy-accounts` or send `POST` with an `action` of `activate` or `remove` and an account `id`. Include the Manager identity headers from the corresponding list on writes.

**Ask an agent to add a Codex account with Apple (Windows)**. Provide a single email address. In the default browser on the model services PC, choose **Continue with Apple** and complete sign-in on the official page. Keep passwords, verification codes and SMS links out of chat. If Apple returns a relay address, compare the two addresses in the local prompt. Confirm to save the account under the returned address. Declining cancels the attempt. If you miss the two-minute prompt, ask the agent to reopen it before the original sign-in expires. Other address mismatches stop the addition. Use **Sign in again** for existing accounts. This flow leaves saved credentials and the desktop selection unchanged.

The agent calls `manager.model-services.subscription-login.update` with `{"provider":"codex","action":"start","mode":"apple","email":"member@example.org"}`, the identity headers above and no `accountId`. Handle one account at a time. Poll with the original `loginId`, `provider=codex` and `action=poll`, or cancel with `action=cancel`. While waiting, `step=chooseApple` requires browser interaction and `confirmRelay` requires local confirmation. On `confirmationTimedOut`, wait for the user to be ready and include `reopenConfirmation=true` in a single poll with the original ID. This reopens the prompt without approving it or starting another sign-in. Wait for `connected` and check the returned account ID in the roster before reporting success. The agent receives neither the authorization link nor the email address.

RabiRoute automatically renews each saved Codex sign-in every 24 hours, even when there is time left on the session. It checks for missed renewals after startup or wake. If Codex Desktop manages the same grant, Desktop handles renewal. A 401 before the response starts allows a single renewal and retry. Network errors, rate limits and access restrictions are shown separately. Sign in again if the refresh grant is missing or the provider has rejected it as expired, revoked, already used or invalid.

Clients with model settings access can read `GET /api/model-services/codex-subscription-accounts`. The response lists connected accounts in `accounts` and accounts eligible to add in `available`. Add an account by sending `POST` with `{ "id": "…" }` to the same path. Remove it with `DELETE /api/model-services/codex-subscription-accounts/{id}`. For writes, set the `X-RabiRoute-Expected-Application-Generation-Id` and `X-RabiRoute-Expected-Manager-Instance-Id` headers from the list response's `identity`. Read the list to confirm an uncertain result. Responses include account IDs, usernames and whether sign-in is required. Credentials stay on the model computer.

Under **Model services → Services → Codex**, open the account list and click an account or Edit to change its Markdown source. Notes appear below the account and links open in a new tab. RabiPC saves plain Markdown files by account ID. Anyone with file access can read credentials in these notes. Save an empty note to clear it. Local GET and PUT requests use `/api/model-services/codex-subscription-accounts/:id/note`. Send markdown, the last revision and both Manager identity headers on PUT. Re-read on 409.

In **Batch pelican test**, select an account’s thumbnail or status to inspect its latest result. Choose a model and reasoning effort, check accounts and select **Start test**. The browser remembers the model and effort. Switching models keeps compatible selections. **Verified** indicates a previous successful call on this account. For models listed on other accounts, manually check an unlisted account to try it locally. **Select available** skips unverified trials.

Requests run concurrently using subscription quota without switching desktop login. You can close the dialog or browser. Keep RabiRoute running on this PC. Select **View running test** to return to the progress grid, then select a card for output and tool activity.

Automatic retry is on by default. After a proxy interruption, temporary service failure or dropped stream, the test first tries to preview a complete SVG already received. If the full drawing arrives only in the last message and the completion event is lost, the preview keeps that drawing and skips the retry. Otherwise it can generate again once on the same account and model. Both attempts share a ten-minute limit. The retry may use extra quota. Clear the checkbox before starting to opt out. **Stop all** cancels pending retries too. Sign-in, quota and permission errors and requests with tool activity skip automatic retry.

Some models draw with HTML and CSS instead of SVG. Complete CSS-only animations play in thumbnails, the grid and the detail view with the **CSS animation** label. Reopen the test dialog after updating to preview compatible saved results without running the test again. Select **View source** in the detail view to check the original output.

The account list groups the last generation times into 100-second bands, starting with under 100 seconds, then 100 to under 200 seconds, and so on. Within each band, accounts with more quota left come first. The lowest remaining percentage across main quota windows determines the order. Stale and unknown readings come last in the band. Shorter times break ties. Cards stay in place during a run. Once the whole batch finishes, the grid and detail list use the same rules with the new generation times. Complete responses without SVG count toward this ordering. Failed requests and stopped runs follow generated results, with untested accounts last.

If the test finishes in the background, select **View test results** to see the full batch. Once you have seen it, close and reopen to return to account selection. The browser and local model service merge each account’s latest result, including failures and stops. To bring in older results, open account quotas in the original browser on localhost. Retesting a subset leaves the other accounts’ results intact. **Clear cache** removes results for the listed accounts from this browser and the local service. Copies on other computers stay intact.

In the account list, choose **Sign in** next to **Edit** without checking the account or running a test first. Review the account and confirm **Switch and restart** to switch the local Codex sign-in. Your test selections stay unchanged. **Signed in** marks the current account.

The results show remaining quota for each time window. Refreshing quota does not run the test again. Once an account finishes, you can also choose **Sign in** on its card or in Details. This also works for cached results.

`POST /api/model-services/codex-batch` accepts `ids` (1–64 same-model Codex service IDs), `model`, `input` and `reasoningEffort` (`low`, `medium`, `high`, `xhigh`). SSE `progress` events carry output snapshots, tool status and terminal results by `index`. Do not replay disconnected requests. Single `generate-text` calls also accept optional `reasoningEffort`.

Local background tests use `POST /start` under the same path with a UUID v4 `id` and the fixed pelican test prompt. The running plugin holds the current or most recent batch in memory. Use `GET /current` to check the job, `GET /:id/events` to subscribe to snapshots and progress, and `DELETE /:id` to stop that batch. Disconnecting a reader leaves generation running. If a start receipt is lost, read back the original job without resubmitting.

When `GET /current` returns `data.retrySupported=true`, clients can send `retryTransient:true` in `POST /start`. Omitting it keeps the single attempt. Progress frames include `retrying:true` during backoff and `attempt:2` on the second attempt. Replace text at the supplied `offset`.

Configure standalone search providers under **Model services → API management → Search services**. Grant access in the API key's model permissions and call the service through `/search`.

The Workbench **Web search** node lists each Codex model once. If an account reaches its rate or quota limit or needs to sign in again, Workbench tries another authorized account for the same model. To see each account's quota, open **Codex accounts**.

## View remote model catalogs

When you reopen a remote model library, the page verifies the current connection and target computer, shows the saved speech catalog, and refreshes it in the background. Signing out, changing computers, or losing read access clears the old catalog from view. Older computers without identity verification still load their catalogs live.

## View service quotas

On the Windows x64 model host, open **Model services** and choose **Set up quota** in the service row. Enter the AutoDL developer token for the wallet, or a Volcengine access key ID and secret with permission to read the balance and speech packages. The speech project defaults to `default`. A missing permission for one query does not hide the other result. Speech packages show remaining characters and expiry when available.

The host protects saved credentials with Windows DPAPI. **Manage quota** lets you replace or clear them without changing inference keys. Clearing restores the private environment settings if present. These are `RABIROUTE_AUTODL_DEVELOPER_TOKEN`, `RABIROUTE_VOLCENGINE_ACCESS_KEY_ID`, `RABIROUTE_VOLCENGINE_SECRET_ACCESS_KEY` and optionally `RABIROUTE_VOLCENGINE_SPEECH_PROJECT`. Credentials are never returned by the API.

Antigravity uses `agy usage --json` for each model group’s quota windows. For local RabiRoute peer proxies such as MiniMax, the quota is for the default model’s shared OpenCode Go connection on the source computer. Calls recorded locally across the connection are shown separately and stay visible when that computer is offline.

## View call history

Call details show the source IP alongside the caller. Direct LAN calls use the connection peer address. Public calls use the address observed at the Relay ingress and forwarded in the signed request. This field is blank when a historical record or relay request has no verifiable source.

Select a computer under **Model services → Call history**. Filter by source, model type, or status, or search by caller, model, provider, or reference. The Caller column can show the API key name or Workbench source. The Provider column shows the service, host, and model. The list shows time, status, duration, and any token counts, quota units, or audio seconds reported by the provider. Details show the host, model ID, model library display name, and recorded parameters. Open an image or video record to preview the result and any retained reference media.

Call history defaults to **All computers** and combines authorized records in time order. It reuses lists, loaded pages, and details cached in the current browser session and refreshes them in the background while the page is visible. Cached records remain visible when a computer is offline. Image and video thumbnails are generated and cached when their rows scroll into view. Open the details to see the original image or play a video. In **All computers**, the storage button manages this computer. Select a specific computer to view its storage.

Running and queued calls appear at the top and can be filtered by their status. Run time starts when execution begins. Wait time starts when the request enters the queue. Video calls show the current stage, completed steps, and position in that computer’s queue when the service reports them. Active calls refresh independently while the page is visible. Older computers still show the active records and timing they report.

Open **Call history → Media storage** to set a combined limit for API images and videos on the selected computer. Leave the limit empty to retain media indefinitely. A limit removes the oldest generated files and uploaded reference images or videos first. Reference media in use is eligible after the job ends. Status, duration, usage, job IDs, and idempotency receipts are retained.

## Call from another computer

Open Generation History at `/api/rabilink/model-history/` on the RabiLink relay. Enter the HTTPS relay URL and API key from API Management. A successful connection saves both values in the current browser. Use **API connection → Clear saved connection** to remove them. The page shows queued, running, and past image and video jobs submitted with that key. Open a result to preview or download it.

The model library, Workbench, shared catalog, and external `GET /models` use the same subscription catalog cache on the model host. After a restart, the host can restore a recent catalog from disk and refresh it in the background. The OpenCode catalog is scoped to the current connection credential, and the Codex catalog is scoped to currently connected accounts. The files contain model metadata and internal scope identifiers. External requests are filtered by the current API key permissions, and inference uses current authorization.

Replace `BASE_URL` with a complete address shown on the page and `API_KEY` with the saved key. Any HTTP client can call the API.

```sh
curl -H "Authorization: Bearer API_KEY" "BASE_URL/models"
```

| Request | Purpose |
| --- | --- |
| `GET /models` | List models authorized for this key. Use the returned `id` for requests and `kind` to identify the model capability. |
| `GET /models?view=jobs` | List image and video jobs submitted with this key. Filter with `status=active` or `status=finished`. The response includes `jobs`, `queued`, `running`, and `nextCursor`. Pass `cursor` for the next page. `limit` accepts 1–100 and defaults to 30. |
| `POST /chat/completions` | Send a `model` and text `messages` for a non-streaming completion. |
| `POST /audio/speech` | Send `model` and `input` for WAV audio. AutoDL IndexTTS2 also needs an HTTPS `reference_audio` and `Idempotency-Key`. |
| `POST /audio/transcriptions` | Send `model` and `file` as multipart form data. When both local models are authorized, pass `speaker_model` to include anonymous speaker segments. |
| `POST /search` | Send a search service `model` and `query`. |
| `POST /images` | Submit an image job with `Idempotency-Key`. Check `GET /images/{id}` and download the returned `content`. |
| `POST /assets?kind=image` | Upload a PNG, MP4, or WAV reference as the raw body with the matching `image`, `video`, or `audio` kind. Use the returned `id` in a local reference job submitted with the same key. |
| `POST /videos` | Submit a video job with a unique `Idempotency-Key` header. Retry the same job with the original key and parameters. |
| `GET /videos/{id}` | Check the job. A successful job returns its `content` path relative to `BASE_URL/`. |
| `GET /videos/{id}/content` | Download the MP4. The endpoint supports `Range`. Relayed uploads and individual download ranges are limited to 40 MiB by default. |

To add a model that uses an existing protocol, register the connection and model ID on its host. Clients can reload `GET /models` and use the same protocol for any authorized model. Workbench uses the model host's `invocation` field to select text generation, speech synthesis, or a video workflow. It reads workflow parameters from the host. To support a different upstream protocol, integrate it at the model service and expose the appropriate existing operation.

In the model library, open Video generation and click Details on the ComfyUI row to see the MiniMax H3 workflows on the selected computer. `minimax-h3-fl2va` supports both text-to-video and image-to-video. For image-to-video, send a `prompt` and `firstFrame` (opening image), `lastFrame` (closing image), or both. For multimodal references, use `minimax-h3-ref2va` and put asset IDs returned by `/assets` in `references`.

```sh
curl -X POST "BASE_URL/videos" \
  -H "Authorization: Bearer API_KEY" \
  -H "Content-Type: application/json" \
  -H "Idempotency-Key: video-example-001" \
  -d '{"model":"minimax-h3-fl2va","prompt":"A slow pan across a quiet lake"}'
```

ComfyUI and AutoDL share `POST /videos` for submission, `GET /videos/{id}` for progress, and `GET /videos/{id}/content` for downloads. An API key can call either provider's workflows within its permissions. AutoDL entries in `GET /models` include workflow IDs (`workflows`) and their input definitions (`inputRules`).

Use the same API key and base URL to send the PNG file bytes to `POST /assets?kind=image`, then read the returned `id`. Both workflows accept `{"assetId":"IMAGE_ID"}` or raw Base64-encoded PNG bytes without the `data:image/png;base64,` prefix.

| Workflow | Example `POST /videos` request |
| --- | --- |
| Local MiniMax H3 | `{"model":"minimax-h3-fl2va","prompt":"A breeze crosses the lake","firstFrame":{"assetId":"IMAGE_ID"}}` |
| AutoDL H3 first and last frames | `{"model":"api:MODEL_ID","workflowId":"minimax_h3_lightx2v","parameters":{"prompt":"A breeze crosses the lake","first_frame":{"assetId":"IMAGE_ID"},"last_frame":{"assetId":"END_IMAGE_ID"}}}` |

On the canvas, connect uploaded asset nodes to the workflow's media fields. For AutoDL, RabiLink automatically issues a media URL valid for 24 hours. The model host supplies the configured AutoDL account and quota. Existing HTTP(S) URLs still work as AutoDL media inputs. See the [AutoDL workflow catalog](../packages/autodl-workflows/README.md) for the other fields.
