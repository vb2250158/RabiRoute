[简体中文](./README.md) | English

# Codex

### 0.1.78 Switch accounts from Model Services

On Windows, choose another Codex account in the local Model Services page and confirm. Rabi closes Codex, switches the login and reopens the app. Active tasks may be interrupted. If you enabled the direct connection, Rabi reuses your approved launcher.

If Rabi cannot confirm that the original window and backend exited, it keeps the previous login. If reopening fails, Rabi restores the previous login and tries again only after confirming that Codex is still closed. If the result is uncertain, check the Codex window and the current account before trying again.

### 0.1.77 Conversation images

Click or tap a pasted screenshot in WebGUI or on mobile to enlarge it. Enable progress to see images Codex viewed during a task. The session keeps the images even when temporary clipboard files are gone.

The `view=messages` history view extracts images into `entries[].images` before pagination. Use `includeProgress=1` for images from tool results, without tool text. Request `history?image=<id>` on the same session for one image in `data.image`. Raw history is unchanged.

The Agent directory uses only Codex CLI quota checks already made by the active plugin instance on this computer in the last five minutes. A valid window, even with zero remaining, confirms integration. Empty or failed reads indicate a failed check. Missing or expired observations show Not checked. Opening the directory never queries the account, launches the CLI or reads sessions. The directory stores no account details or quota values.

This package owns the Agent's settings card, discovery, session operations, and delivery implementation. Manager and Gateway use the same native plugin profile. Disabling rejects new work while admitted operations retain their original leases, sessions, and external execution owners. Package metadata declares supported capabilities and maturity.

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.

On Windows, delivery verifies the connected pipe server and its login session, then discovers the client for the original chat. IPC input requires an identified Desktop client. The Desktop queue uses the original chat and workspace when available. Per-message model, sandbox and attachment options require a transport that supports them.

## 0.1.3: delivery receipt reading

Receipt lookup continues past large tool output, image records, and complete user messages without a fixed per-record size cutoff. It still verifies the original task identity and accepted user messages. Incomplete JSONL tails, cancellation, and read errors retain the original receipt contract; they do not trigger a resend.

## Native sessions and conversation history

This package publishes `agent.providers.codex.sessions.list`, `.read` and `.history.read` at `/api/agent/providers/codex/sessions`, `/:sessionId` and `/:sessionId/history`. The session catalog keeps `limit/offset/query` and `nextOffset`. History reads the exact session-owned JSONL or Zstandard rollout. Original message and tool events remain in `entries[].record`, with their physical record `sequence`. Rabi delivery records remain separately discoverable.

History defaults to 50 native records and 262144 native-event bytes per page, adjustable with `limit/maxBytes`. Continue with `nextCursor`; `resumeCursor` also resumes appended events in the same source. Plain JSONL seeks to the returned byte boundary. Compressed archives reuse decoded rows by file version in memory. Invalid rows keep their sequence and a warning. An incomplete tail retains its resume position, while a valid event larger than the budget reports the required bytes without truncating it. `coverage` records the scanned and returned range, pending tail and completeness. A page does not represent the entire conversation.

Use `view=roots` for main sessions or `parentSessionId` for working descendants in the native parent-child graph. Each view retains its own pagination. Set `previews=1` for the latest user input or final reply in `preview/lastMessageTime`. JSONL reads seek backwards asynchronously and reuse a bounded file-revision cache. Members also expose available `parentThreadId/agentNickname/agentRole` metadata. General task selection and exact-ID reads continue through their existing entry points.

History with `view=messages` counts user inputs and final replies against the page size and byte budget, retaining native physical-record cursors.

### 0.1.75 Session status

After a Desktop restart or archival, a running session may drop out of the activity scan. Rabi checks the recorded session and turn before reporting it idle. A matching end event clears the status only if no newer activity supersedes it. A disconnect or a temporary read failure preserves the previous status.
