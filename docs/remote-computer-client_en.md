<!-- docs-language-switch -->
<div align="center">English | <a href="./remote-computer-client.md">简体中文</a></div>
<!-- /docs-language-switch -->

# Host and remote computer clients

## Connect to a Mac desktop

Open Device Link, find the Mac in the device list and choose Remote Control. Rabi Agent 0.4.50 and later support macOS 14 or later. First launch requires Xcode Command Line Tools. The node builds RabiRoute 远程控制.app in your Applications folder from Swift source in the signed release.

In System Settings → Privacy & Security, enable Screen & System Audio Recording and Accessibility for RabiRoute 远程控制, then reconnect. Open the app to check both permissions. The local build uses an ad hoc signature. macOS may request permission again after a rebuild.

You can switch displays, see successive frames, click, drag, scroll, use shortcuts and enter text. The Windows key maps to Command and Alt maps to Option. Click 停止远程控制 in the Mac menu bar to disconnect. The Mac sends individual images. Windows video streaming, background window control and screen recording are unavailable.

Full Rabi hosts provide their own computer capabilities over the established RabiLink connection without a self-connected client. The current source has a **Connectivity Settings → Device control** page listing the local PC, full hosts, lightweight nodes and connected phones together, with a report-driven Windows, Mac or Linux icon on each computer row. Settings and execution stay with each original Manager. Lightweight clients serve computers without a full host. See [Computer control](user-guide/computer-control_en.md); installed and physical two-computer acceptance remain tied to actual versions and evidence in [architecture and evidence limits](connected-host-agent-architecture_en.md).

Configured, authenticated computer connections can use all public Manager APIs by default without separate Agent or session registration. Each computer has a master switch and independent switches grouped under desktop, selected window, independent input devices, and other computer capabilities. Missing values default to enabled. Explicitly disabled values, original result queries, and cleanup remain available. Record the source task when present.

Agents discover the shared computer operation through Rabi search. Manager routes requests by execution instance and provides its settings. The target executor owns control sessions, window identity, the independent controller and receipts. A window belongs to the target Windows desktop, with separate permissions for activation, background capture, and background input. The controller is an independent input device on the target computer. The game assigns it to a player.

The host computer's Rabi service owns personas, plans, memory, skills, message history and persistent orchestration without a separate controlling Agent. Manager owns computer services on full hosts; lightweight computers use a Rabi Agent client. Both reuse the same supported platform execution. Ordinary authenticated Agents can query plans, memory and skills and use computer APIs under the same contracts without a primary-persona role.

```mermaid
flowchart LR
  A[Host Rabi service: data, memory, skills, workflows] --> C[Public APIs]
  B[Ordinary authenticated Agent] --> C
  C --> H[Full host: Manager-owned computer services]
  C <--> D[Lightweight client: one main program]
  H --> E
  H --> F
  D --> E[Platform terminals: CMD / PowerShell / Zsh / Bash]
  D --> F[Files, windows and screenshots]
  D --> G[Optional associated Codex / DSH]
```

The client does not run another Manager or replicate persona, memory or skill stores. It retains connection configuration, execution bindings, task receipts and bounded transport state; remote files belong to the remote filesystem. Agent tasks retain their original task owner without a fallback Agent runtime. The client, controller and network connection must remain online.

## Setup and use

Agent requests to a computer include a one-sentence purpose of up to 240 characters in `body.intent`, including screenshots, file reads, and receipt lookups. For example, “Confirm the exported recording has been saved.” The call history stores this text. Omit credentials and sensitive values. The unified device API uses the same field for computer targets.

Full hosts use their current RabiLink connection. Computers without a full host follow [remote client enrollment](lan-rabi-agent-bootstrap_en.md), keeping one client main program each. The connector, tray, terminal host and capture helper are child programs. Associated Agents can start later; a private configuration with `agents: []` can also establish a computer connection.

Select Windows, Mac (macOS) or Linux before installing only the computer client. The installation-time Agent association checkbox has been removed. Omitting `RABI_AGENT_TYPE` and session variables on first enrollment makes `--bootstrap` save an empty Agent catalog. Ordinary computer APIs do not require source Agent/session registration. Delivery to an Agent specifies the target provider and complete target session ID.

Mac uses a current-user LaunchAgent and supports file transfer plus Zsh/Bash/sh terminals in connector 0.2.4. Terminals require node-pty; native Mac compilation may need Xcode Command Line Tools. Window queries and screenshots remain Windows-only. Native Mac terminals and Desktop IPC still require online-device acceptance.

In the current source, **Connectivity Settings → Device control → expand a computer row** provides three parallel entries. Desktop first separates “View screen” from “Remote control”. Viewing requests one screenshot, while remote control starts a shared keyboard and mouse session. The terminal entry manages shells, background commands, resident services and session output. The file entry manages upload, download, progress, verification and cancellation. Each entry has its own status and stop action. The computer card does not expose terminal text, commands or file paths. Terminals reuse the existing panel and the target's actual shells. Node management retains enrollment, connector maintenance and original Agent task configuration, without a duplicate computer-control panel. Mouse/keyboard, static annotations and tracking require declared executor support; older nodes retain their actual capabilities, and online does not mean updated. These entries use the authenticated connection and visible user settings without new allowlists or management passwords, under the target system user's permissions. Formal installation, physical-desktop behavior and two-computer use still require acceptance against matching running versions.

On first connection or after a Manager change, obtain the complete `managerBaseUrl` from current Host status and verify `/meta`. Read the flat directory through `GET /api/computers` and the target Manager's `/api/lan-agent/instances` for executor identities and capabilities. Reuse a stable target and original connection when available. CLI, MCP and other clients use the same live catalog: search for computer control or describe `manager.lan-agent.computer.execute`, then submit an action in `body.action`. Action names are not operation IDs. See [Unified interfaces](unified-agent-api_en.md) and [Computer control](user-guide/computer-control_en.md).

### Operate a computer and recover a task

Use the target's available computer controls for routine work with files, processes, or windows. Use `manager.lan-agent.terminals.list` to find sessions and shells for the target instance. For desktop work, use `manager.lan-agent.computer.execute` to inspect windows and screenshots, then start mouse and keyboard control according to its contract.

The Rabi CLI can invoke these operations through the live catalog even when the Codex CLI cannot reach a Desktop session. A shared build computer can have multiple nodes with separate configurations and node identities. For one Windows user connecting to different hosts, follow [multi-instance enrollment](lan-rabi-agent-bootstrap_en.md).

Use the original binding's `ownerDeviceId` (when present), `instanceId`, `agentId`, and full session ID. Verify the connector's Windows user and the Desktop owner of the session. Target updates by the original `nodeId`. Use the hostname and IP as clues to the computer's identity.

1. **Check the original delivery.** Keep the original `deliveryId`, computer binding, full session ID, and message. After a timeout, 202, or uncertain receipt, check `agent.deliveries.caller.read`, `reconcile_delivery`, and the target session history for actual receipt.
2. **Check the same computer.** Confirm the target in the computer directory. For a full Rabi host, probe its original `deviceId` with `manager.rabilink.peer.probe` and use its Peer Manager to reach the original instance. Use available terminal or desktop controls to inspect the session owner and restore the same session. If the Rabi connection fails, an existing authorized remote access method can restore the connection or session owner.
3. **Update when the required capability is missing due to version.** For an online lightweight node, request an existing signed release with `manager.lan-agent.nodes.update`. Use `manager.lan-agent.nodes.list` to verify reconnection under the same `nodeId`, the running version, and the required capability, such as `taskTargeting: "explicit-session-v1"`. Use the target Host release process for a full host. Continue checking in-flight work and uncertain receipts using their original records.
4. **Resume the original task.** Once the evidence confirms dispatch did not start, resume delivery through Rabi to the same full session and verify receipt. Follow execution for accepted work and keep reconciling any uncertain receipt. Independent computer operations can proceed within the original authorization.

| Endpoint | Purpose |
| --- | --- |
| `GET /api/computers` | Flat directory of local PCs, full hosts and lightweight nodes; a failed source is marked unknown locally; registered local executors may include sanitized terminal, observation and file-work status |
| `GET /api/lan-agent/instances/:instanceId/computer-settings` | Original-owner settings, defaults, schema, capabilities and strong ETag |
| `PATCH /api/lan-agent/instances/:instanceId/computer-settings` | Partial update with original `If-Match`; storage and executor application are reported separately |
| `GET /api/lan-agent/instances/:instanceId/terminals` | Query live terminal sessions |
| `POST /api/lan-agent/instances/:instanceId/terminals` | `open / list / get / input / resize / close` |
| `GET /api/lan-agent/instances/:instanceId/terminals/:terminalId?after=0&waitMs=25000` | Return session state and output; wait for events up to 25 seconds when no new output exists |
| `GET /api/lan-agent/instances/:instanceId/terminals/:terminalId/events?after=0` | Live SSE output |
| `POST /api/lan-agent/instances/:instanceId/computer` | `body.action` selects files, windows, captures and supported control/input/annotation actions; status and cleanup retain original IDs |

Terminals use a stable UUID `terminalId`. Windows supports `cmd` or `powershell`; Mac/Linux advertise the available `zsh`, `bash` or `sh` shells. Input uses increasing `sequence` numbers; commands end with `\r`. JSON reads return `terminal`, `outputEvents`, `nextOutputSequence` and `truncated`; pass the last `nextOutputSequence` as the next `after` cursor. Closing the view retains the terminal; exiting terminates its children. A temporary Manager disconnect retains terminals, IDs and input receipts in the original connector process, and the new connection still authenticates; exit of the remote main program or connector shutdown closes all terminals. Output produced while disconnected has no SDK replay cache and may be missing. After a Host switch, query the same terminalId and use the cursor returned by the new Manager; never replay input. Read any business output already redirected to a file through its original file path. After a timeout, query the original session instead of recreating it or replaying input.

A new terminal admits input only after receiving the actual shell prompt, with a 30-second startup deadline. Desktop helpers also have a 30-second deadline; controller forwarding waits up to 45 seconds. This permits initialization on a busy or freshly logged-in machine without treating process creation as shell readiness.

Windows builds use `scripts/build-agent-native-assets.mjs` to precompile the same tray, terminal and capture C# sources into `dist/native/<module>-<sourceSHA256>.dll`, included in the signed release manifest. Helpers load the assembly matching their current source hash; without a match they compile the current signed source instead of using an old assembly. Behavior, process ownership and exit paths are identical. Native caches contain no business data.

## File transfer

Submit operations to `computer` using an absolute remote `path`. Transfer up to 64 KiB per chunk with SHA-256. Binary data uses base64 instead of terminal text.

Download with `file.stat(path)` followed by `file.read(path,version,offset)`. The stat response contains `size`, `version` and `chunkBytes`; reads return `data`, `sha256`, `nextOffset` and `eof`. Decode and verify each chunk before writing on the host, then continue from `nextOffset`. A changed remote file invalidates the original version.

For uploads, retain a UUID `uploadId` and the whole-file SHA-256 before starting:

1. `upload.begin(uploadId,path,size,sha256)` creates a temporary file in the destination directory.
2. `upload.write(uploadId,offset,data,sha256)` writes chunks in order. Identical chunk receipts do not write again; conflicts fail.
3. `upload.status(uploadId)` returns the received `offset` and `state`.
4. `upload.commit(uploadId)` verifies the full content and commits atomically without overwriting an existing destination.
5. `upload.abort(uploadId)` discards an unfinished upload.

When no original upload record is available, `upload.status` returns `{uploadId,state:"absent"}`. On an upgraded connector, an unknown-ID `upload.abort` also returns absent: there is no current owner to close, rather than a claim that a historical upload was cancelled. Ordinary `file.stat/read` and status-query errors no longer claim uncertain writes. Manager also normalizes the older connector not-found exception.

`begin` exclusively reserves a same-directory temporary and can continue with the **original ID, path, size and hash**. An existing owner returns its current offset; releasing capacity or preparing the directory permits admission without a permanent rejection record. No new ID or manual unlock is required. An orphan temporary or existing destination remains a concrete conflict and is preserved. Absent does not bypass these checks or prove that older history never ran. For uncertain writes or commits, inspect the original status, target and hash before proceeding; never automatically replay business operations.

Uploads have no additional size ceiling by default; byte counts must be non-negative JavaScript safe integers. This file service is separate from the controller's `agentUploads.maxFileMiB`. Users configure the following settings in the **remote Rabi Agent launch environment** and restart that Agent to apply them. Exceeded limits report their current values and configuration entry.

| Environment variable | Default | Meaning |
| --- | --- | --- |
| `RABI_AGENT_COMPUTER_MAX_UPLOAD_BYTES` | No additional quota | Bytes per file; `0` permits only empty files |
| `RABI_AGENT_COMPUTER_MAX_CONCURRENT_IO` | `0` (no additional quota) | Concurrent computer I/O operations; `0` removes the quota |
| `RABI_AGENT_COMPUTER_MAX_ACTIVE_UPLOADS` | `0` (no additional quota) | Active uploads; `0` removes the quota |
| `RABI_AGENT_COMPUTER_MAX_UPLOAD_RECORDS` | `64` | Upload records retained by this process; `0` removes the quota |

All values must be non-negative safe integers. The latest 256 chunk receipts remain available for verification. Normal shutdown removes unfinished files; abrupt process death may leave `.rabi-upload-<UUID>.tmp`. A new client does not resume old records automatically. Query the original ID after an uncertain result; do not switch IDs or overwrite a destination automatically.

## Windows and images

`windows.list` accepts an optional title `query` and `limit` (1..200, default 100), returning `windows` and `truncated`. Window entries contain `windowId`, `pid`, `title`, `minimized` and `bounds`.

`screen.capture` captures the virtual desktop when no window is specified. For a window, pass both the queried `windowId` and `pid` to detect handle reuse. `maxWidth` is 320..3840, omit it to preserve original dimensions. Results contain `mimeType: "image/png"`, base64 `data`, `width`, `height`, `bounds` and `capturedAt`; the host can display or save the PNG directly.

Captures require an interactive Windows desktop and are limited to 32 million source pixels and 8 MiB PNG output. Minimized, protected or unsupported `PrintWindow` windows may fail or produce invalid images. System commands and scripts can also control the computer through terminals; use these APIs for files and image bytes.

## Verification

Client 0.2.2 source has been verified for native CMD/PowerShell, Unicode, Ctrl+C, child cleanup, chunk and whole-file integrity, window queries, desktop and window captures. Isolated HTTP/WebSocket tests use the real client with an empty Agent list and a blocked Agent queue; authenticated host requests still operate the computer.

Real first-ticket exchange, configuration loading without an Agent and an independent CLI child have also been verified over an authenticated WebSocket, covering CMD output, file transfer across the 64 KiB boundary and PNG capture.

Local installation acceptance has passed: all 44 signed release files were downloaded and verified from an isolated test controller, client 0.2.2 and its dependencies were installed, and the normal `--run` entry was used. With an empty Agent list, CMD and PowerShell supported creation, immediate input, query, resizing and exit. A 131,077-byte binary file was uploaded and downloaded in three chunks and compared in full. Desktop and designated test-window captures returned valid PNG images. Status readback confirmed one main program with connector and tray children; normal main-program exit and abrupt termination tests confirmed child cleanup. The initial regression under heavy load encountered startup timeouts; each failed case was rerun. Only the nested-shell fixture preparation deadline was extended; post-exit cleanup remains limited to 15 seconds.

The installed client and controller ran in isolated directories on the same Windows computer and were stopped after testing. Production-controller deployment, real two-computer and long-running acceptance remain pending.

## Screen recording

Select the Windows device under **Remote control → Windows, screenshots and screen recording**. Record the desktop or select multiple windows. Agents use `manager.lan-agent.computer.execute` with the target `instanceId`, `action: "recording.start"`, a UUID `recordingId` and required `endAt`. Optional fields are `startAt`, `pauses: [{startAt,endAt}]` and `windows: [{windowId,pid}]`. Times are Unix milliseconds. Resolve window identities with `windows.list`. Use `recording.status/pause/resume/stop` for the original recording. The connector looks for FFmpeg at `RABI_AGENT_FFMPEG`, then in the current user’s WinGet links, then on PATH. Each uninterrupted segment and window produces one original-size, lossless FFV1 MKV video. Download it using the file operations on the same device. The device displays the initiator and a Stop recording button while recording or paused.

Set the cache quota, retention days and maximum duration per computer in **Windows, screenshots and screen recording**. The quota defaults to 10 GiB. Set it to zero for unlimited capacity. When space in the cache runs low, the device removes the oldest cached videos first and retains the operation receipts and permanently saved videos. Age-based retention defaults to zero days. A positive retention period starts at completion. Agents can read usage with `recording.cache.status` and change these settings through `manager.lan-agent.computer-settings.patch`. Set `permanent: true` or use `recording.save` to retain a video permanently. Use `recording.clip` with the source ID, a new recording ID and start/end Unix milliseconds. A clip spanning a pause returns separate files.

Windows attempts to record foreground and session input, background input, gamepad batches and window activation as MP4. Input waits up to 500 milliseconds for the first frame and proceeds if recording is unavailable. Consecutive batches can share a recording while retaining separate operation timestamps. Background input captures its target window. Other input captures the desktop.

Agents can find records with `GET /api/search?scope=device-control&q=<device, action, request or recording ID>` and follow `handle.detailUrl` to the original call. Query `input.status` with the original target and `requestId` to obtain redacted `operationData`, the recording ID and operation timestamps. Use `recording.status` to locate the files, then `file.stat` and `file.read` to download them. Subtract the clip start from the operation start to seek or extract frames for review. A pending first frame is reported explicitly. Later recorded frames remain available for inspection.
