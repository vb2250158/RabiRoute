<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# opencode Agent Adapter

In **Agent services → Agent sessions**, select an unarchived OpenCode parent session to read its history, send text or attach local images. Rabi calls the CLI with the original workspace and session ID. Child sessions and entries without a workspace are read-only. If the completion event is missing, check the original conversation before retrying.

Delivers chat messages into a **specific session of the local [opencode](https://opencode.ai/docs/) CLI**, and reports install, sign-in, project, session and diagnostic state to the RibiWebGUI Agent routing page.

- Package: `io.rabiroute.agent.opencode` (version `0.1.7`)
- Capability: `agent.adapter.opencode@1`, Route endpoint type `agent:opencode`
- Maturity: **verified** (scope below)
- Probed version: opencode CLI `1.18.30` (Windows, npm global install)

## What this adapter does

opencode owns its sessions, models, tools and local permissions. This adapter only does three things:

1. **Read-only discovery** — locate the executable, its version, the provider names in the credential store, project directories and sessions.
2. **Session binding** — persist the selected session as a full session ID plus its visible name and its own directory.
3. **Real delivery** — hand the message to `opencode run --session <id>` so opencode itself runs the turn and writes back into the same session.

There is no second runtime, no copy of opencode's model/tool configuration, and no change to opencode's global configuration.

## First successful path

1. **Install**: `npm i -g opencode-ai`; make sure `opencode --version` prints a version.
2. **Sign in**: run `opencode auth login` in a terminal and finish the provider flow.
3. **Have a session**: create or use a session with `opencode` (TUI) or `opencode run`. This adapter **binds existing sessions and never creates one for you**.
4. **Add the opencode Agent in Rabi**: Agent routing → opencode card. Entering the page scans once automatically.
5. **Pick in order**: CLI path (empty = npm global install) → working directory (filter) → session (with title and time) → model (optional, empty = opencode's own default).
6. **Save the Route** and send a message. It appears in the bound opencode session, and the reply is read back into Rabi state.

Scanning happens once on entering the settings page; after that only the explicit "Refresh scan" button requests it again.

## Fields and environment

| Route field | Environment | Meaning |
| --- | --- | --- |
| `opencodeThreadId` | `OPENCODE_THREAD_ID` | Full session ID (`ses_…`); the task identity once saved |
| `opencodeThreadName` | `OPENCODE_THREAD_NAME` | Display name for the picker and for name-based recognition |
| `opencodeCwd` | `OPENCODE_CWD` | Session directory; delivery still uses the directory opencode records |
| `opencodeCliBin` | `OPENCODE_CLI_BIN` | Executable path; empty uses the npm global install or PATH |
| `opencodeModel` | `OPENCODE_MODEL` | `provider/model`; empty uses opencode's default |

Optional environment: `OPENCODE_DATA_DIR` (default `%USERPROFILE%\.local\share\opencode`), `OPENCODE_CLI_TIMEOUT_MS` (per-delivery timeout, default 15 min), `OPENCODE_CLI_PROBE_TIMEOUT_MS` (per-scan call timeout, default 10 s).

## How delivery works

- **Command**: `opencode run --session <id> --dir <session directory> --format json [--model provider/model] [--file attachment…]`.
- **Prompt over stdin**: message text never enters argv, so Windows argument limits and `cmd` quoting cannot corrupt it.
- **The session's own directory**: before a turn the adapter reads the session's recorded directory and uses it for `--dir` and the child process cwd. If the Route directory differs, delivery still uses the session directory and records `sessionLookup: "degraded"`.
- **Serialised**: deliveries queue inside the adapter so one session never runs two turns at once.
- **Receipt**: success requires a zero exit and a step completion event from the requested session. Check that session if the CLI returns another ID or omits completion.
- **Timeout**: on timeout the process tree is stopped and `OPENCODE_TIMEOUT` is returned.
- **Failure codes** classified from the CLI's own words:

| Code | Trigger | What the user should do |
| --- | --- | --- |
| `OPENCODE_CLI_MISSING` | executable not found | install opencode or set the CLI path |
| `OPENCODE_SESSION_REQUIRED` | no bound session / invalid ID | select a session in the card |
| `OPENCODE_SESSION_NOT_FOUND` | CLI reports `Session not found` | refresh the scan and reselect |
| `OPENCODE_SESSION_MISMATCH` | Native events include a different session ID | Check the original session and the attempt receipt |
| `OPENCODE_OUTPUT_UNREADABLE` | No completion event for the requested session | Check the original session and the attempt receipt |
| `OPENCODE_WORKDIR_MISSING` | CLI reports `Failed to change directory` | confirm the session directory exists |
| `OPENCODE_AUTH_REQUIRED` | `api_key_expired` / `authentication_error` / 401 | run `opencode auth login` again |
| `OPENCODE_LOOKUP_FAILED` | session directory unreadable and no fallback | check the CLI, or set a working directory |
| `OPENCODE_TIMEOUT` | delivery timeout | check quota and service state, then retry |
| `OPENCODE_CLI_ERROR` | any other CLI error event | act on the returned text |

## State and diagnostics

Every delivery writes a state file into the current Route `dataDir`:

```text
<dataDir>/opencode-agent-state.json
```

Fields: `monitorThreadId`, `monitorThreadName`, `monitorProjectPath`, `sessionLookup`, `notificationCount`, `lastNotificationAt`, `lastReplyPreview`, `lastCost`, `lastNotificationErrorCode`, `lastNotificationError`, `statePath`. The card shows the last success, last error, delivery count, reply preview and the state path.

Message bodies are kept at `<dataDir>/opencode-prompts/<timestamp>-<random>.txt` and referenced by `lastPromptPath`.

## Privacy and safety

- Only **provider names** are read from `auth.json`; credential values are never read, logged or displayed.
- Scanning runs three read-only commands (`opencode --version`, `opencode db "select …"`, `opencode models`). It never sends a prompt, creates a session or changes configuration.
- No user-level environment variables, registry entries or opencode configuration are written; the user's opencode processes are never started, stopped or modified.
- Messages only enter opencode when the user sends one; there is no polling and no scheduled delivery.

## Probed protocol facts (opencode 1.18.30)

| Item | Finding |
| --- | --- |
| Executable | `%APPDATA%\npm\node_modules\opencode-ai\bin\opencode.exe`; the sibling `opencode.cmd` also delivers but is slower |
| `session list --format json` | **Filtered by the current directory's project**: a git project lists only its own sessions, a plain directory lists the `global` project. Hence the scanner does not use it |
| `db "<select>" --format json` | Clean JSON; one call lists every session (`directory`, `title`, `time_updated`, `time_archived`) in about a second |
| Data directory | `%USERPROFILE%\.local\share\opencode` (`opencode.db`, `auth.json`, `repos`, `log`); `~/.opencode` does not exist |
| `opencode.db` | SQLite (WAL): `project`, `project_directory`, `session` (`id`/`project_id`/`directory`/`title`/`time_updated`/`time_archived`/`model`/`cost`), `message`, `part`, `session_message`, `todo`, `credential`, … |
| `auth.json` | `{ "<provider>": { "type": "api", "key": "…" } }`; provider names are enough for sign-in state |
| `run --format json` | One JSON event per line: `step_start`, `text` (`part.text`), `step_finish` (`part.cost`), `error` (`error.name`/`error.data.message`), each carrying `sessionID` |
| `run -s` reuse | Consecutive deliveries reuse the session; the same-titled session count stayed at 1 |
| Failure text | `Error: Session not found`, `Error: Failed to change directory to <dir>`, `{"type":"error","error":{"name":"UnknownError",…}}`, non-zero exit |
| `serve` | `GET /doc` serves OpenAPI; `GET /session?directory=…` lists by directory; without `OPENCODE_SERVER_PASSWORD` it warns `server is unsecured`. This adapter does not keep a server running |
| Login command | `opencode auth login` (alias of `providers login`), interactive and not automatable headlessly |

## Acceptance record

`scripts/opencode-smoke.ts` is the real end-to-end entry point; it runs the real CLI against real sessions:

```powershell
node --import tsx src/plugins/io.rabiroute.agent.opencode/scripts/opencode-smoke.ts
```

Result on 2026-12-09 (opencode 1.18.30, model `opencode/deepseek-v4.1-flash-free`):

1. Scan: `installed=true`, `version=1.18.30`, `loggedIn=true`, 34 sessions, no leftover paging.
2. Saved binding: after the shared Route projection the ID, name and directory match (`fieldsMatch=true`).
3. Two deliveries into the same session: replies `RabiRoute injection OK.` and `RabiRoute repeat injection OK.`, identical `sessionID`.
4. No new session: the same-titled session count stayed 1.
5. State read-back: `notificationCount=2`, `lastReplyPreview` holds the second reply, `lastNotificationError=null`.
6. Failure diagnosis: a non-existent session returns `OPENCODE_SESSION_NOT_FOUND`, the state file records the code and `bound=false`.

Cost: both real deliveries used the free model, `cost=0`. No test message was sent to a user's existing session.

Unit tests:

```powershell
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.opencode/src/*.test.ts"
```

## Known boundaries

- **No session creation**: opencode creates its own sessions; Rabi only binds existing ones. When a typed name matches no scanned session, the card clears the old ID first so a stale ID cannot win.
- **No long-running `serve`**: delivery uses one-shot CLI processes, holds no port and does not depend on opencode already running.
- **Multi-directory sessions**: a session belongs to its own directory and delivery runs there. Cross-directory delivery was observed to deliver but not exit in the probe, so it is not used.
- **Desktop visibility**: opencode has no desktop-owner concept; messages land in opencode's own session records and are visible when the user opens that session in the TUI or `opencode web`. This adapter does not claim to wake an already-open TUI view.
- **Concurrency**: serialised inside the adapter; parallel writes to the same store are not attempted.

## Layout

```text
agent-adapter.json          platform type, capability, maturity, session field mapping
rabi.plugin.json            plugin manifest (manager / gateway / web entries)
route-config.json           Route fields and runtime environment projection
manager.mjs / gateway.mjs   host entries (scan contract / delivery operations)
src/opencodeCli.ts          delivery, event parsing, error classification, state file
src/opencodeDiscovery.ts    install/version/auth/project/session scanning
src/agentAdapters/*         Manager-side scan worker and operation registration
web/*                       RibiWebGUI card, scan query and translations
scripts/opencode-smoke.ts   real end-to-end verification entry
```
