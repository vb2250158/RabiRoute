# RabiLink public Relay

English | [简体中文](rabilink-relay-server.md)

Relay owns connection, authentication and generic forwarding. RabiPC owns personas, Skills, chat history, device status, ASR settings and message processing. With remoteAgent enabled, an authenticated Agent can call every public API on the target PC. Future public APIs need no Relay update, and persona or workspace binding does not narrow the API surface.

This is experimental. Local fixtures, builds, installed runtime, public deployment and hardware acceptance are separate evidence. See the [AIUI acceptance checklist](aiui-agent-acceptance_en.md).

## Architecture and transport selection

Android and PC use the generic encrypted Peer Tunnel in LAN → P2P → Relay order to reach the same target. Relay provides same-application discovery, connection signaling and forwarding; PC services own endpoints and state. Persona source, device profile owner and default message target may differ. Callers freeze the target for each operation.

The encrypted tunnel has no cumulative byte limit or per-second transfer cutoff. Each direction pauses reads at 2 MiB of queued output and resumes at 512 KiB. Frame size, pairing and idle timeouts still apply. The legacy speech queue retains its request size limit.

If the Relay event stream disconnects, Manager pauses new WebGUI and speech claims until Relay reconnects and sends `ready` again. Already-claimed requests retain their original IDs. A credential or device identity change retires the old connection before Manager subscribes with the new identity. Older Relay versions continue to use the existing event-stream endpoint and heartbeat.

Manager tracks WebGUI and speech failures separately. If a claim fails because of a transport error or timeout, a fresh notification for the same queue can trigger another claim after at least one second. Server rejections and unconfirmed receipts keep the full retry delay. This includes history results sent before the deadline if the relay has yet to confirm receipt when the deadline passes. An acknowledged receipt can restore its channel, but a late receipt from an old connection cannot clear a newer failure. Check the claim and receipt for the original request ID before retrying.

Hosts with account tunneling discover each other on the same server and account, then establish an encrypted session over LAN, WebRTC or Relay, in that order. SSE and WebSocket use the same tunnel. Relay checks each device credential, and the tunnel verifies each host's own key. Sign-out, credential rotation and loss of the event connection close affected tunnels. Older hosts retain their existing connection and can receive finite HTTP and speech requests from account hosts.

An AIUI host limited to `wx.request` uses the existing buffered HTTP Relay fallback. Its capability is HTTP Relay, not verified AIUI LAN/P2P. Both transports reach the same public Manager APIs.

Relay stores accounts, credentials, connection assignments, same-application directories, opaque request/response queues, leases, cursors, blobs and operation status. Server diagnostics remain supported. Persona templates, business authorization, history assembly, ASR priorities, health interpretation and record-first decisions belong to PCs or clients. Relay neither rewrites opaque business bodies nor dispatches them through per-API business allowlists.

The generic HTTP connection identity includes its original `authenticatedAt` timestamp. The queue item and identical retries retain it so later claims cannot extend connection authority. The PC includes this timestamp in its internal signature. Ordinary HTTP forwarding checks the short-lived proof against the PC's own clock, so the computers can have different clocks and time zones. Endpoints that rely on revocation or lease times validate those times at their own boundaries. The PC manages short leases for a phone to connect under a separate glasses identity. See [Device connection grants](device-peer-connection_en.md). Relay adds neither a business API dispatch table nor a public-key grant registry.

## Start and enroll

```powershell
cd C:\Path\To\RabiRoute
$env:RABILINK_RELAY_PORT = "0"
node scripts/rabilink-relay-server.mjs
```

For a direct launch without `PORT` or `RABILINK_RELAY_PORT`, the OS assigns an available port. Explicit `0` uses the same allocation. After listening, Relay emits a `RABILINK_RELAY_READY` JSON record with the process ID, host and actual port; callers use that address. An explicitly configured nonzero port is preserved and startup fails if it is occupied. Windows deployment uses loopback `0`: the original Relay owner publishes its child READY/PID/start identity and actual port, and the original Caddy owner verifies that listener before rendering the upstream. Backend restarts revoke the old endpoint and restart only the owned Caddy child after it exits. Public `80`/`443` and explicit `PublicHttpPort` are unchanged.

RuntimeOnly also updates the original service launchers. For a previously managed Caddy task it migrates only the known Relay route blocks into `Caddyfile.template`, preserving public addresses and custom routes; unrecognized legacy upstreams stop migration before replacement. The managed template disables the unneeded Caddy admin listener. `logs/relay-endpoint.json` is a revocable runtime discovery hint, never authority without current process and socket identity checks. A legacy child left running fences replacement.

Read `/health`, then sign in or register at HTTPS `/manage`. Once signed in, you can see your account's app and computer counts and create an application. Copy the PC enrollment prompt from the console; a private Agent on the target PC uses a short-lived single-use code to configure its connection. See [PC enrollment](rabilink-pc-pairing_en.md). Keep credentials out of public logs, examples and screenshots.

Each PC needs an independent deviceId and GUID. Disabling its server connection stops transport without deleting credentials or routes. Bounded `rabi-pc-version-<version>` advertisements provide display metadata, not integrity proof or permissions. Public API access follows the actual target PC's remoteAgent and connection-authentication contracts.

Windows deployment uses `scripts/deploy-rabilink-relay-windows.ps1`. `scripts/rabilink-relay-runtime-files.json` is the single Relay runtime manifest, covering static dependencies and the actual HTTP-served pairing script, without PC business modules. Preserve complete private snapshots before deployment; check runtime version, `/health`, connection directories and original queue IDs afterward. Discover the deployed data path rather than assuming an example directory.

Deployment defaults to RuntimeOnly. PrepareOnly builds a local ZIP without contacting the server. Full Caddy/WebGUI updates require explicit `-RuntimeOnly:$false`. After stopping Relay, deployment snapshots code, ws dependencies, the original scheduled task and complete data using the prior/current manifests and fixed retirement list, verifying SHA-256 per file. Runtime copying excludes data/logs. It does not import old business state or infer connection owners. A backup failure resumes the original task without replacing code.

When disk space is limited, use `-ReusePrivateStateBackup code-YYYYMMDD-HHMMSS` to reuse SHA-256-identical files from a completed snapshot on the same volume. Changed files are copied independently. Hard links refer only to the preceding snapshot, which should be treated as a read-only archive.

The bundle includes `rollback-rabilink-relay.ps1 -Root <service-directory> -BackupRoot <that backups/code-... snapshot>`. It verifies snapshot hashes before restoring original code and scheduled tasks and removing files introduced by that deployment. Live data created after deployment is preserved. Private data snapshots support separate investigation and explicitly authorized data recovery, never automatic code rollback. Recheck local/public `/health`, original account/task IDs and connection directories afterward.

## Shared workspaces

Use **Agent services → Shared workspaces** to create, join and manage workspaces. See the [session guide](user-guide/agents-and-sessions_en.md). Update the relay, clients and computers providing sessions. Each person signs in with their own account on the same relay.

`POST /api/rabilink/agent-workspaces` identifies each caller by their login. The relay gives the original computer a single-use ticket. That computer checks the grant and session before reading or sending. Change notifications carry only a cursor. The next request checks membership again. Contributors choose read-only or permission to send. Sending lets other members ask the original Agent to act with its existing permissions.

Include `agent-workspaces.json` and `agent-workspace-receipts/` when backing up the relay data directory. Both are private. The catalog contains membership, grants and invitation digests. Receipts contain sender identity, delivery status and message digests. Workspace storage keeps no conversation text. History and sending require the original computer to be online. Include the workspace module listed in the relay runtime manifest when updating the server. Windows deployment verifies the registered task entry points and backs up their XML.

## Website

Caddy serves the [official website](https://rabiroute.cottongame.com/) as a static page. The browser selects Simplified Chinese, English, or Japanese from its language preferences. Visitors can override the selection. Windows downloads follow the latest stable GitHub release and use the verified release assets linked in the page if discovery is unavailable.

The Vite build produces the page, its assets, and the link preview image at `hero.webp`. The preview and the static hero use the same artwork. The download section also links to the separate Android release and its checksum file.

The homepage includes a searchable directory of agents and message sources, a device network and four interactive demos. The directory identifies adapters included in the specified release. See [website maintenance](site-homepage-redesign_en.md) for data updates and checks on both sites.

## Connection metadata

Android Messages reads the signed-in profile from `GET /api/rabilink/mobile/account`. The request uses the application credential in `X-RabiLink-Token`. Relay resolves its owner and returns the account ID, username, nickname, status, and optional 160 × 160 PNG avatar (Base64). `PATCH /api/rabilink/mobile/account/status` uses the same credential to save the account's status. Send `online`, `away`, `busy`, or `do-not-disturb` in the `status` field. Relay returns the account ID and the saved status. The default is Online.

`PATCH /api/rabilink/mobile/account` uses the same application credential to save profile changes. Send the current `accountId` and either or both of `nickname` and `avatar`. An empty nickname restores the username display. The response has the same format as GET. The phone and PC share the avatar and nickname. Relay notifies the account's phones when either client saves a change.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/rabilink/mobile/state` | Connection directory, targets and service advertisements; no battery, persona or ASR priority |
| `PATCH /api/rabilink/mobile/target` | `{targetDeviceId}`, default message destination |
| `PATCH /api/rabilink/mobile/connection` | `{connectionOwnerDeviceId}`, first explicit immutable application settings owner |
| `GET /api/rabilink/devices/connections` | Immutable device assignments with application connectionOwnerDeviceId and device connectionTargetDeviceId |
| `POST /api/rabilink/devices/token` | Independent device credential; new bindings require explicit connectionTargetDeviceId |
| `GET /api/rabilink/peers` | Same-application connection and capability discovery |

The application owner must be a same-application PC advertising Manager service. Changing the default destination does not change this fixed owner. Resetting the same device binding's credential preserves its owner; a different owner requires a new binding. Missing explicit assignments fail closed instead of guessing from an old tasks-only destination. Assignments describe connection and data ownership, never persona-derived public API permissions.

The phone opens a PC Web session with the current application credential through `POST /api/rabilink/mobile/web-session`. When the request sends both `targetDeviceId` and `targetDeviceGuid` from the directory, Relay verifies both and returns `409 API_CONNECTION_TARGET_CHANGED` if the target has changed. A successful response includes both fields for the client to verify before using the session. Existing clients that send only the device ID retain their original contract.

## Phone file operations

Android uses a stable per-install device ID. Manager requests `GET /api/rabilink/peers?includePortable=phone` for connected phones and uses the existing device alias editor. Phone control clients advertise `phone-file-control-v1`. File operations are on by default. The user grants Android's all-files access in system settings. This gives direct access to primary shared storage, including `Download`, `Documents`, and `DCIM`. Android protects app-private storage and directories such as `Android/data` and `Android/obb`.

Call Manager at `POST /api/rabi/link-home/devices/{deviceId}/files`. Send the discovered `targetGuid` (which may be an empty string) and the fields below. Manager uses its saved Relay connection. Direct Relay clients can call `POST /api/rabilink/mobile/files` with `targetId` and the application credential or a PC credential for the same account in `X-RabiLink-Token`. The phone claims requests over its current connection. Use an absolute path within primary shared storage or a path relative to its root. Reads and uploads use the PC chunk and receipt fields.

| `action` | Input and result |
| --- | --- |
| `file.settings.read`, `file.settings.update` | Read or update `enabled`. Returns the switch state and Android's `permissionGranted`. |
| `file.list` | Send an empty string for the primary shared storage root. Up to 100 entries per page. Continue with the returned `next` and `version` as `after` and `version`. |
| `file.stat` | `path`. Returns name, type, size, modification time and `version`. |
| `file.read` | `path`, `version`, and `offset`. Returns base64 data, chunk SHA-256, `nextOffset` and `eof`, up to 64 KiB per chunk. |
| `file.mkdir` | `path`. Creates one directory. |
| `file.rename` | `path`, `version`, and `to`. Moves or renames inside primary shared storage. The target path must be available. |
| `file.delete` | `path` and `version`. Deletes a file or an empty directory. |
| `upload.begin` | `uploadId` (client-generated UUID), `path`, `size`, and `sha256`. Send the original `version` to replace an existing file. The limit is 512 MiB per file. |
| `upload.write` | `uploadId`, `offset`, `data` (base64) and chunk `sha256`. Send sequential chunks of up to 64 KiB. |
| `upload.status`, `upload.commit`, `upload.abort` | `uploadId`. Check progress, verify and commit, or cancel. Commit creates or replaces the file atomically after verifying its complete SHA-256. |

Responses are `{code: 0, data: {...}}` or an HTTP error with an `errorCode`. Check an interrupted transfer with the original `uploadId`. The phone process retains receipts for up to one hour. After the process restarts, confirm a committed file with `file.stat`. For an uncertain move or delete, read back the original path first.

## Generic HTTP

`POST /api/rabilink/device/api` accepts authenticated application or device credentials:

```json
{
  "targetDeviceId": "pc-example",
  "request": {
    "method": "PATCH",
    "path": "/api/example/future-capability",
    "headers": {"if-match": "\"revision-example\""},
    "operationId": "operation-example",
    "body": {"value": "example"}
  }
}
```

Paths must be safe relative public paths. Query parameters and generic contract headers are preserved; external URLs, path escapes, credentials and forged transport identity are rejected. targetDeviceId selects a same-application target and remains fixed through readback. Relay does not accept profileRevision routing or interpret persona references.

When `targetDeviceId` is omitted, only the device's registered `connectionTargetDeviceId` or the application's explicitly registered `connectionOwnerDeviceId` is used. A missing connection target returns `API_CONNECTION_TARGET_REQUIRED`. The old message or task `targetDeviceId` is not an API-routing default; original task target data remains preserved.

Results are wrapped in `{code:0,data:{structuredContent:{ok,statusCode,headers,data}}}`. Preserve the PC result's meaning; Relay HTTP 200 is not business success. See the [generic API contract](../apps/rabilink-aiui/docs/generic-api-transport_en.md) for exact fields. PC workers establish identity only from server-generated connection metadata, never model-supplied IDs.

Requests and responses preserve new business headers such as `x-token-count` and `x-secret-version`; sensitive substrings in a name do not deny it. Only explicit authentication, source identity and framing headers, plus the internal `x-rabilink-*` and `x-forwarded-*` namespaces, are denied. The transport generates local credentials and signatures, which callers cannot override.

Writes durably record `operationId` before dispatch through the existing WebGUI HTTP queue. `GET /api/rabilink/device/api/operations/{operationId}` returns transport state. Read the original PC resource or business receipt to verify the operation. Different intent under the same key is rejected, and uncertain writes require readback of the original request. The existing ledger retains the first 2,048 receipts for each application and binding. Later receipts are committed atomically to files keyed by the operation ID hash. Failed initial persistence prevents dispatch. New Relay versions read both forms. After a rollback, the full legacy ledger blocks new writes and prevents replay of operations stored only in the newer files.

Versioned JavaScript and CSS for the remote Web GUI can use gzip when the browser accepts it. ETags are specific to the encoding and device path. Relay checks authorization before returning either a protected resource or a 304. The original file remains available when the cache reaches its budget.

## Phone screen status

Phones that support `phone-screen-status-events-v1` report changes to Relay using their current screen session credential. Authenticated web clients subscribe through Manager at `GET /api/device-control/phone-screen/events` and receive `phone_screen_changed` for the selected device ID and GUID. On reconnect, clients send the previous `Last-Event-ID`. Relay coalesces missed changes into one current invalidation, and clients read `screen.status` on either `ready` or an invalidation. The cursor only refreshes status. Screenshots, consent and input receipts remain available through their own operations.

## Tasks, output and service forwarding

After receiving a role chat notice, the phone reads the original entry with `GET /api/roles/{roleId}/role-chat?id=...`. It confirms delivery after reading and saving that exact entry. If the entry is unavailable, the original delivery remains pending. The local chat uses the stable record ID to deduplicate replies. Voice calls and transport receipts retain the original delivery ID.

The Rokid/Lingzhu endpoints `/rokid/rabilink/input` and `/api/rabilink/devices/input` preserve raw bodies and task IDs, leases, destinations and verified identities. Unsupported claim formats return 426. PCs interpret text aliases, health metrics, processingPolicy, routeProfileId and record-first before invoking the existing message and health handlers.

Android persona text chats read the original `eventId` at `GET /rokid/rabilink/tasks/{eventId}`. Relay admission leaves the message in Sending. The PC reports `host_received` after recording the message, and `delivered` requires acceptance by the configured Primary Agent. The optional `chatDeliveryStatus` carries this evidence. While Relay retains the task, retrying the same payload from the same phone and destination with the original `clientMessageId` returns its existing task.

iOS sends its installation's `x-rabilink-task-receipt-key` with both the original message and event stream. When a receipt changes or the task expires, Relay sends `mobile_task_receipt_changed` with the `taskId` to matching connections for the application, phone, and key. The phone then reads the original receipt and checks again immediately on reconnect or manual refresh. While connected, it also checks existing accepted tasks awaiting a receipt every 30 seconds to cover older Relays, tasks accepted before the update, and missed events.

The PC can report `desktop_unavailable`, `agent_unavailable`, `route_unavailable`, or `delivery_unconfirmed` on the original task. When the Manager has stored the original receipt, workers that claim with `chatReceiptRecovery=1` can check it until the task expires. Relay retains the opaque receipt ID and returns it only to a compatible worker claiming that task. The phone shows Delivered once the Agent's acceptance is confirmed.

Mobile chat is built in. Configure the Primary Agent for an enabled Route in Message Connectors, then select that Route on the phone and send a text message. The PC delivers it to the Primary Agent and uses the existing mobile reply channel. The RabiLink endpoint card configures the standalone callback and all-day recording.

PCs use `taskFormat=opaque-route-v1` to claim tasks for a specific Route. The task envelope remains `opaque-v1`. The Relay matches mobile chat by the selected PC and Route ID and preserves the raw body. Update the Relay first, then the PC. The existing mobile send interface continues to work.

`/worker/messages`, device messages/cursors/receipts and blobs provide generic output transport. Device received/played/failed states are delivery evidence, not proof of correct Agent processing. PCs choose content, delivery channels and recipients. See [AIUI documentation](../apps/rabilink-aiui/README_en.md) for the complete Agent, Rokid model, TTS/ASR and steering behavior.

A reply linked to an incoming message uses its recorded source device. For proactive delivery, look up the exact ID in the device directory. Relay returns `422 RABILINK_PHONE_TARGET_NOT_REGISTERED` for a `rabi-phone-*` target outside the current application’s registrations and leaves the batch with the sender. Registered offline phones can still receive queued messages. Android reconciles missed notifications and reconnects from its saved application and device cursor. It saves chat text before synthesizing speech for ordinary replies.

`/api/rabilink/speech/{path}` forwards safe relative public speech paths with generic HTTP methods, without per-API allowlists. Target selection, size limits, timeouts and fencing belong to transport. ASR/VAD, voiceprints, model configuration, speech storage and message processing belong to the target RabiSpeech/Manager. See [RabiSpeech](rabispeech-plugin_en.md). `/api/rabilink/video/offer` forwards connection exchange only.

## New PC APIs and retired entries

Profiles and templates use the [public profile API](aiui-agent-profile-http_en.md). PC settings use `/api/rabilink/mobile/asr-settings`, device-status, proof and proofs. Health capabilities use PC `/api/rabilink/devices/health-capabilities`. All use generic Manager transport; Relay has no business state copy.

Old `/manage/.../agent-profile`, `/api/rabilink/device/agent-profile*`, device/knowledge, mobile/aiui, mobile/webgui, mobile/routes, mobile/asr-settings, mobile/device-status and proof business entries are retired with 404 or 410. The old profile editor and knowledge-grant switch are removed. Update all clients, explicitly enroll assignments and configure through the new contract. There are no old-client proxies or old-business imports. Preserve original accounts, task IDs, unknown extensions and complete private raw snapshots.

## Limits and diagnostics

Model hosts use HTTPS `POST /api/rabilink/model-inputs` to stage PNG, MP4, or WAV inputs for AutoDL. Uploads require a registered PC credential. The provider can GET or HEAD the single file at the unguessable URL for 24 hours. Existing device attachments continue to require their own authentication.

The default data directory is data/rabilink-relay; RABILINK_RELAY_DATA_DIR overrides it, and RABILINK_RELAY_APP_STORE_FILE selects the application file. Transport options include RABILINK_RELAY_WEBGUI_REQUEST_WAIT_MS, RABILINK_RELAY_WEBGUI_BODY_MAX_BYTES, RABILINK_RELAY_SPEECH_REQUEST_WAIT_MS, RABILINK_RELAY_SPEECH_BODY_MAX_BYTES, RABILINK_RELAY_TASK_TTL_MS, RABILINK_RELAY_OUTBOX_TTL_MS and RABILINK_RELAY_LEASE_MS. Exact bounds are defined by source clamps. Old server battery-expiry and ASR business environment variables no longer apply.

Check `/health` and the same-application directory, then actual PC capabilities/version, Manager generation and original request IDs, operation IDs and receipts. Diagnostics exclude credentials. Restore snapshots on storage replacement failure; corrupt stores fail closed. Never replay an uncertain mutation by changing destination, key or persona.

Use the `x-rabilink-relay-request-id` response header to find `peer_rpc_proxy_created` and `peer_rpc_proxy_finished` in `events.jsonl` and its numbered archives. The completion record includes Relay status, target status, the target Manager request ID when available, and elapsed time. For legacy Peer RPC rejected before forwarding, `peer_rpc_proxy_rejected` contains the reason. A shared application credential identifies the application. The log includes a source device only when its identity has been authenticated. Peer forwarding events contain only diagnostic fields.

The event log writes ordered batches and defaults to 32 MiB per file, with the active file and four numbered archives. Lower archive numbers are newer. Set `RABILINK_RELAY_EVENT_LOG_MAX_BYTES` (1 MiB to 1 GiB) and `RABILINK_RELAY_EVENT_LOG_ARCHIVES` (1 to 16) to adjust retention. An existing oversized active log is preserved as `events.legacy-*.jsonl` for separate archiving by the operator. Account logs still honor `RABILINK_RELAY_ACCOUNT_LOG_MAX_ROWS` and commit trimmed rows atomically per account. If a disk write fails or a 4 MiB write queue fills up, the service log aggregates `relay_log_write_failed` warnings once per minute. Requests keep their original outcomes.

Isolated tests cover staged Relay startup, application isolation, future API forwarding, frozen destinations, original headers/receipts, opaque bodies, PC owner restart and retired entries. Public deployment, account login, hardware wake, simultaneous voice input/output and platform upload require separate verification.
