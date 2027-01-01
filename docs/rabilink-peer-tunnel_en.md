# Cross-PC tunnels and speech server selection

English | [简体中文](rabilink-peer-tunnel.md)

Status: experimental implementation. Automated coverage includes local dual endpoints over LAN, real WebRTC, an isolated Relay, HTTP streaming, WebSocket, cancellation and RTT. Physical dual-PC operation, cross-carrier networks and target speech models require separate acceptance. Source and test results do not prove remote deployment.

## User interface

RabiLink Home and persona source selection show the RabiPC version advertised by each device, or an unknown version when it was not advertised. Home checks the device ID and GUID for its Local label. The local source option shows the actual name and current running version; this PC is not listed as another remote PC. Versions help identify running installations but do not participate in authentication, service permissions or capability checks.

The Speech service page provides a Speech server selector. Rows show the device name, online status, actual transport and measured round-trip latency. Local calls are labelled as local, never as a fabricated zero-millisecond measurement.

Opening the menu checks up to ten eligible peers with at most two concurrent connection attempts. The selected target has priority. Older devices require an upgrade; same-application peers awaiting a handshake show automatic connection. Offline peers cannot be newly selected. A selected peer going offline remains selected, without silent fallback to this PC.

Presence, connectivity and speech readiness are separate states. Disconnected channels never retain a current-transport label. RTT expires after thirty seconds and is measured with encrypted channel ping/pong, excluding model loading and speech computation. Status uses events. Visible peers receive transport keepalives while the menu is open; afterwards only the selected peer does. Unused connections expire after sixty seconds.

Selecting B sends model, voice, TTS and manual ASR operations to B. Capture devices and the host FIFO remain on A. Remote synthesis always disables playback on B; completed PCM WAV enters A's existing queue. When a Manager address is configured, resident microphone transcription checks its selected server: remote selection uses Manager transcription; local selection preserves local inference. Remote failures never trigger local inference. Model management and runtime controls address B and use its manager service through the same application connection.

## Share models with other computers

On the serving computer, open **RabiLink → Configuration → Model services**. Authenticated computers can use models with remote inference support by default. Sharing can be turned off globally, by category, or per model. On another computer, use the computer picker in any Model Services category and refresh to see the serving computer's shared catalog.

Model requests use the existing device connection. Workbench can use the selected computer for CLI image generation, AutoDL video generation, and API speech synthesis. Clients can discover `manager.model-services.shared.read` and the text generation, transcription, synthesis, and web search operations in the operation catalog. Standalone Codex and WorkBuddy CLI text generation uses `manager.video.workbench.cli-text`. Antigravity CLI shares its model catalog and uses its Agent entry for ACP sessions with tools. Generic HTTP connections need an inference protocol to run, and their details show whether they support remote inference.

## Automatic connection policy

The Device Control page can show recently registered computers from a local file cache. On Windows, the cache is in `%LOCALAPPDATA%\RabiRoute\Cache` and the preview expires after 24 hours. The live directory confirms status and remote controls. Expanding a computer can check it independently.

1. Probe up to eight advertised LAN addresses in parallel with a default two-second dial budget. A peer that supports reverse connections can dial the requester. By default, that peer gets 4.5 seconds to discover an address and connect, and the requester gives the Relay another 2.5 seconds to deliver the invitation. Both endpoints authenticate the device during the tunnel handshake.
2. Otherwise attempt WebRTC P2P within a default total budget of fifteen seconds. After a valid answer arrives, allow up to ten seconds to open the channel within the remaining budget. Uses STUN without TURN.
3. If public P2P fails, apply step 1 once to any LAN addresses or reverse-connect capability discovered during negotiation. If direct connections still fail, establish a server-mediated tunnel within five seconds. Apply step 1 to a new direct candidate found during relay setup before the first request uses that tunnel.

Healthy connections are reused. Trusted LAN peers are discovered through DNS-SD's rabitunnel service and authenticated in the encrypted handshake. Already discovered LAN peers remain usable without the server. New LAN announcements can upgrade connectivity: new requests use the better connection while existing streams drain on the old one.

New requests, incoming traffic, and a retry deadline can trigger background direct connection attempts, at most once every 30 seconds per connection. Selected relay connections and those with open streams retry at the deadline even while traffic is quiet. Selecting an idle relayed peer schedules another attempt even if its previous deadline already passed. Once a LAN or WebRTC P2P path is verified, new requests use it while existing requests finish on their original connection. Cross-host desktop video uses STUN to gather public candidates and reports the browser's selected video path. Devices limited to the legacy account HTTP relay need a native connection on the same account to participate in direct host connections.

Requests that acquired a relay connection just before promotion can open their streams and finish there. Revoking trust closes both the device's active connection and any draining connections immediately.

Reverse connections use the existing invitation format, so older peers that support this capability can still participate. Older receivers continue using their own `peer.lanConnect` setting. New Managers log the offer kind, failure stage and request ID as `rabilink_account_offer_failed`. Clients still receive `ACCOUNT_PEER_OFFER_REJECTED` on rejection.

If the reverse connection deadline expires or the Relay plugin starts shutting down before dialing begins, the receiver stops waiting for the LAN address lookup. Other requests can still use the same lookup. A dial in progress keeps its original deadline. During the switch, Rabi waits for accepted device selection requests to finish without resubmitting them.

With an account connection, ordinary reads of `/meta`, `/health` and `/api/lan-agent/instances` wait up to six seconds for the native handshake by default. The read uses the authenticated account HTTP relay if the native connection is still pending, and native negotiation continues in the background. Direct-only requests, authorization denials, writes and streams keep their existing behavior.

For a computer API `file.read` with a JSON body of known length up to 16 KiB, an account connection prefers the native tunnel and waits for the complete chunk before replying. If the native handshake or chunk body exceeds the same budget, both the peer HTTP proxy and the device-control entry point cancel the original read and retrieve the chunk through the relay using the same account, version and offset. Error statuses already returned by the target go directly back to the caller. Direct-only requests, uploads, recording and remote control commands retain their transport contracts.

Compatible remote desktop devices return only the frame metadata needed to map input while WebRTC video plays. The browser resumes PNG captures after a display switch, a layout change, or a video interruption. The video handshake advertises support, so older devices can continue returning full PNG images.

When the native WebRTC video connection fails, a desktop opened directly on a Manager can receive fragmented H.264 over a verified direct host or LAN connector connection, or capture it on the Manager's own computer. Each hop from the Manager to the target computer must be direct. The browser continues showing PNG captures if direct video or target support is unavailable. Encoders with change detection send fewer frames on an idle desktop and resume normal delivery when the picture changes.

The remote desktop window shows the selected path, frame resolution, and actual presentation rate. WebRTC latency is the video path’s round-trip time. PNG mode reports screenshot request time. LAN and VPN connections can both use private addresses. The UI labels a path as VPN when the browser identifies it as such.

Connection budgets are separate from business deadlines. Accepted requests are not replayed automatically: interruption may leave an unknown result. Cancellation propagates to the target. Started audio is not restarted. Exactly-once writes require the endpoint's own idempotency contract.

If the local HTTP service has returned a body and the tunnel disconnects while sending the response headers, the receiver closes the unread response stream. The connection plugin waits for that stream to close before retiring, even if the local request has already ended.

## Unified RabiLink device connections

Since 0.3.22, PCs enabled in the same RabiLink application use existing application authentication to exchange and pin Ed25519 keys automatically. New PCs advertise `rabilink-application-access-v1`, send `bootstrap-application`, and sign with `rabi-application-bootstrap-v1`. Selection, probing and first requests use one connection flow, without separate speech, persona, resource or full `manager` grants. The source PC must support the new capability.

Authenticated devices can use all services actually provided by the PC, including Manager administration and knowledge writes. Application isolation, device credentials, pinned keys, encryption and current connection scope still apply. Anonymous LAN advertisements cannot establish trust. Default access does not mean a service is running, a device is online or an endpoint exists. Host lifecycle and instance-reset operations still require the local Host owner interface.

`tunnel.json` retains selection, pinned keys and application scope rather than per-device service permissions. Existing keys are preserved; successful current-application authentication migrates old records into unified connection records. An old file alone cannot prove current authentication. Every new request rechecks enablement, token scope and the pinned key. Uploads, downloads, SSE and WebSocket also recheck before forwarding body bytes and finishing streams. Disabling the connection, changing credentials or deleting records stops subsequent bytes and closes reused connections in an obsolete scope. Changed keys are never silently replaced.

The `persona` service is a compatible Manager alias retained for references. It shares available public operations and connection authentication with `manager`, without another business-path allowlist. The target PC runtime supplies service addresses and identity headers.

PCs and phones use `bootstrap-application`. The old `bootstrap-speech`, `bootstrap-resources` and `bootstrap-persona` wire kinds have been removed and are rejected. The current persona page still calls `POST /api/rabilink/peer/persona/bootstrap`; this HTTP entry invokes only the unified application handshake and does not restore an old wire kind.

### Independent glasses identity through a paired phone

After explicit pairing, the phone may hold the glasses credential and an independent Ed25519 key. The glasses credential uses the existing generic `/device/api` forwarding path to call the target PC's `POST /api/rabilink/peer/device-bootstrap`. The PC accepts only the actual `glasses-<16 hexadecimal characters>` source attested by the current Relay owner, never an ordinary application, another peer or a device identity claimed in the body. Application bootstrap permanently rejects `glasses-*` sources; expired device identities cannot fall back to application bootstrap.

The registration body is `{source,publicKey,target,expiresAt,nonce,signature}`. The Ed25519 signature covers `rabi-device-delegation-v1` followed by JSON with fields ordered as `source,publicKey,target,expiresAt,nonce`. The nonce contains 32–128 URL-safe characters; the signature is standard Base64 of a 64-byte signature. `source` must match the authenticated source and `target` must match the target PC. The response contains `sourceDeviceId,deviceId,publicKey,generation,managerGeneration,expiresAt,epoch`; both generation fields identify the Host's `applicationGenerationId`.

The lease exists only in PC memory. Its absolute deadline must not exceed the server's original device admission time, `authenticatedAt + 45 seconds`. Queuing and retries do not refresh that timestamp; renewal independently requires the actual glasses credential. Renewal with the same active key preserves the epoch; key rotation or registration after expiry changes the epoch and closes old sessions. A PC restart invalidates leases. Without renewal, expiry fails closed; offline credential revocation can take up to the remaining lease duration, rather than taking effect immediately across devices.

The phone may use its application credential for existing P2P/relay signalling, but the inner tunnel must use the independent glasses source/key. Phone identity and forwarded private headers cannot impersonate glasses. HTTP bodies, SSE and WebSocket bytes recheck the current key, epoch, lease, scope and generation; admitted Manager requests recheck the same in-memory guard after asynchronous waits. The lease proves message ownership and does not restrict public APIs by persona, workspace or Route. The server remains responsible for connections, authentication and generic forwarding.

Actual HTTP registration and LAN handshakes, immediate first requests, same-key renewal, key rotation, expiry, scope changes and stopping SSE/upgraded bytes are covered by `src/peerTunnel/deviceDelegation.test.ts`. Physical phones/glasses and public-network paths require separate acceptance.

Read-only acceptance mode still rejects selection changes and tunnels.

## Generic API

Control endpoints use the main Manager listener and the authenticated connection identity. An authenticated Agent can use the device directory, selection and generic HTTP API without a second WebGUI key or a persona, workspace or Route binding; browsers retain existing WebGUI authentication. WebSocket Upgrade performs the same source admission before entering the generic API and rechecks the original connection during asynchronous connection setup and data transfer; revoked requests never fall back to local identity. The separate peer-discovery listener does not expose WebGUI control access.

~~~text
GET  /api/rabilink/peer/servers
POST /api/rabilink/peer/probe           { "deviceIds": ["peer-b"] }
GET  /api/rabilink/peer/selection
PUT  /api/rabilink/peer/selection       { "deviceId": "peer-b" }
GET  /api/rabilink/peer/events?ids=[...]  SSE; URL-encode ids
Supported methods /api/rabilink/peer/http/<device>/<service>/<original-path>
~~~

The same http path accepts WebSocket Upgrade for services that permit it, including the `persona` alias. Services register a baseUrl and optional pathPrefix. The persona alias has no hidden request allowlist. Generic endpoints need no individual remote-business operation registration. Manager URLs are supplied by the current generation, and speech uses existing configuration. Additional services are local administrator configuration, never caller-provided arbitrary URLs. The application owns the built-in `manager` address and identity headers; `tunnel.json` cannot override them. Public peer directory, selection and third-PC forwarding APIs remain accessible through `manager`. Private `receive` and `tunnel/socket` handshake paths are rejected as business requests.

Third-PC access uses the existing public API. After A connects to B, A can request B's `/api/rabilink/peer/http/pc-c/manager/api/example`; B then accesses C through its existing connection owner. Explicit nesting is limited to four forwarding hops. Self-targets, repeated targets and over-limit paths are rejected, without denying the entire `/api/rabilink/peer/` namespace. An unavailable remote target fails instead of executing locally.

Public request headers use the shared `packages/rabi-api-contract` contract, retaining `If-Match`, `Idempotency-Key`, expected generation/instance and future business fields. Only credentials, proxy identity, HTTP framing, Connection-nominated hop fields and invalid line breaks are removed. New business headers require no Relay or tunnel enumeration change. Each forwarding request into Manager or its resource-download API receives a MAC from a process-memory key, binding the authenticated source, method, raw target, application scope, generation and unique nonce. Public generation IDs, loopback addresses and bare identity headers cannot replace this proof. The same request can be rechecked, but another request replaying its nonce is rejected, as are expired scopes and generations. Caller-supplied private headers are removed first and the proof is never returned externally. Independent speech services retain their own authentication.

HTTP, binary, uploads, downloads, SSE and WebSocket share framing, multiplexing and per-stream flow control. Each connection supports sixteen streams; frames are bounded to roughly thirty-two KiB, with twelve-KiB data chunks. Whole files are not buffered into JSON. Existing speech control APIs retain their bounded-buffer semantics; streaming consumers use the generic path.

Bandwidth-sensitive HTTP streams can send `X-RabiRoute-Peer-Transport: direct` after checking that the local Manager advertises it in the proxy contract. The local Manager uses an already verified LAN or P2P session and reports `lan` or `p2p` in the response header of the same name. If no direct session is available, it returns `503` with `peer_direct_transport_unavailable` before dispatching the target request. The constraint applies to this proxy hop. A caller that nests forwarding must opt in for each hop.

For services permitting redirects, same-service redirects retain the target prefix and cross-origin redirects fail; `persona` follows the same rule. Body URLs remain application data and are not guessed or rewritten; extension APIs should return service-relative paths. Browser credentials are not copied to peers. Administrators can configure target-owned service headers for independent service authentication.

### Automatic discovery of connection controls

Six directory, selection read/write, public identity, probe and event operations register under `manager.rabilink.peer.*`; the old control HTTP wrapper is removed. JSON and SSE retain their original connection owner. Selection persistence revalidates admission, and event cancellation detaches listeners and joins RTT callbacks. See [Peer connection controls](rabi-agent-interfaces_en.md#peer-connection-control-contract-source-connected-installed-acceptance-pending) for fields and recovery.

### Automatic discovery of HTTP entries

Seven HTTP methods register as `manager.rabilink.peer.http.<method>`, with paths, proxy contracts and dispatch from the same active snapshot. The old HTTP regex dispatch is removed. Native streaming handles bodies, binary and SSE while retaining target version conditions, repeated public headers and original receipts. The target owner rebuilds framing, including DELETE bodies. Cancellation and retirement join accepted writes and stream cleanup. See [Peer HTTP passthrough](rabi-agent-interfaces_en.md#peer-http-passthrough-contract-source-connected-installed-acceptance-pending) for fields and generic calls.

### Automatic discovery of the upgrade entry

Source now registers transparent upgrade as `manager.rabilink.peer.websocket.proxy`; ordinary HTTP retains its existing handler at the same path. Discovery, actual upgrade dispatch and OpenAPI derive from one active snapshot, with separate HTTP/upgrade projections at a shared URL. The path parameter carries a raw URI suffix and permits the empty service root. Client `openOperation()` preserves text, binary and subprotocols. Explicit local message budgets do not become server business limits.

Proxy digest and target-version conditions are separate. The target-header JSON object follows existing public-header rules without becoming a permission or management key. Actual sends revalidate original admission; retirement joins accepted writes, and revocation does not corrupt other requests' cipher sequences. See the [Peer transparent upgrade contract](rabi-agent-interfaces_en.md#peer-transparent-upgrade-contract-source-connected-installed-acceptance-pending) for fields. Source integration runs real encrypted sessions and sockets with controlled target discovery/pooling. The independent full build and compiled acceptance passed, exercising HTTP and text/binary upgrades at the shared path; the expanded profile still has 13 registered legacy declarations. Real network, two-computer and installed-version acceptance remain outstanding.

## Security, Relay and lifecycle

A latency probe waits three seconds by default. A missed probe clears the latency reading. If the connection carries active requests, it waits up to six more seconds by default for an incoming frame. A valid frame cancels this pending close. Local sends and repeated probes cannot extend the deadline on a silent connection. Idle connections still close on the first timeout. Revocation and disconnection take effect immediately. The probe never resends an accepted request.

Pinned Ed25519 identities authenticate ephemeral X25519 sessions with direction-specific AES-GCM keys and ordered replay protection. All transports use identical authentication and grants. Relay rooms are application-isolated opaque byte channels.

A room has at most two endpoints, sixteen KiB of pre-pair buffering, two MiB of queued sends, and an eight-MiB-per-second limit. Pairing and idle lifetimes are bounded. Limits close connections with an explicit interruption rather than unlimited buffering. Connections do not survive Manager generations. Plugin disposal closes channels, streams and event subscriptions.

An incoming tunnel releases its connection slot as soon as it closes. The runtime still tracks retirement of the underlying channel and requests, waits for it during shutdown, and reports cleanup failures.

The separate direct-video channel retains its no-video-relay contract.

## Compatibility and acceptance

`peer-rpc-v1` now carries only `system.describe` and `transport.offer` / `transport.tunnel` signalling. The business `/api/rabilink/peer/call` endpoint, `plans.list` / `persona.manifest` registrations, per-business-call P2P caller and obsolete manifest helper are removed. The dispatcher refuses to execute or advertise business operations even if accidentally registered. All reads and writes use the generic `manager` connection described here.

Supported existing phones still require `transport.offer` and its old DataChannel receiver for control traffic; this retains no second business implementation. New PCs use one signalling exchange bound to the target generation/instance and never replay connection allocation across transports. Remove the old offer/DataChannel receiver after supported clients migrate to `transport.tunnel`, old control-wire usage reaches zero and device acceptance is complete.

All 66 focused transport tests passed. Coverage includes A→B→C LAN forwarding across three real local runtimes, an unknown PUT endpoint, unknown request/response headers, 100 KiB binary data, connection reuse, real local WebRTC, Relay, SSE/WS revocation and no replay after write failure. Entry points are `src/peerTunnel/tunnel.test.ts`, `http.test.ts`, `personaBootstrap.test.ts`, `src/rabiPeerClient.test.ts` and `src/manager/rabiPeerRoutes.test.ts`. Speech presentation and playback have separate checks in `speechAdapter.test.ts`, `ribiwebgui/tests/peer-server-presentation.test.ts` and the Python speech API/peer_compute tests. Physical acceptance must record each transport, RTT, a newly added endpoint without tunnel changes, target switching, interruption, permission denial and actual playback. Public-network and remote-upgrade evidence is separate from local tests.
