[简体中文](./README.md) | English

# CodeBuddy (Tencent AI coding Agent)

In **Agent services → Agent sessions**, read the conversation in pages or send text to the selected session. Rabi resumes the full ID and stops if it cannot find the target. Acceptance requires a new user message in the original transcript matching the entire submitted text.

This package delivers RabiRoute messages into a specific session of the local
**Tencent CodeBuddy CLI** (npm `@tencent-ai/codebuddy-code`, command `codebuddy`),
and reports install, sign-in, project, session and diagnostic state in the
RibiWebGUI "Agent route" settings.

The package owns this Agent's settings card, discovery, binding and delivery
implementation. Manager and Gateway use the same native plugin profile; disabling
it rejects new work while admitted deliveries finish along their own child process.

## Not the same product as WorkBuddy

| Aspect | This package (CodeBuddy) | The WorkBuddy package in this repo |
| --- | --- | --- |
| Product | Tencent AI coding Agent: CLI `codebuddy` + IDE extension | Tencent AI office workbench: desktop app + HTTP session gateway |
| Data home | `~/.codebuddy` (override with `RABI_CODEBUDDY_HOME` / `CODEBUDDY_CONFIG_DIR`) | `~/.workbuddy` (`CODEBUDDY_CONFIG_DIR` is only a legacy alias) |
| Delivery | Local CLI process + `--resume <native session id>` | Local gateway of the original desktop task owner |

Neither package reads or writes the other's configuration. The
`CODEBUDDY_CONFIG_DIR` reference in `workbuddyHome.ts` is only a shared home
resolver alias; it is not a CodeBuddy delivery capability.

## Observable contract

- The message appears in the same native CodeBuddy session
  (`~/.codebuddy/projects/<workspace>/<sessionId>.jsonl`) and continues to be that
  session in CodeBuddy's `/resume` list.
- The turn runs in the local CodeBuddy CLI child process, with `--output-format
  stream-json`, using that session's own model, tools and permission settings.
- It is visible when the child exits; the adapter reads the native transcript in
  the same accepted delivery to confirm the message landed.
- The result comes from the assistant record that follows the delivered user
  record: either the reply text or the native error text.
- When CodeBuddy is absent the Manager still starts and reports "not installed";
  when signed out a delivery returns an actionable 401 diagnosis and is not retried.
- A conversation is created only on zero name matches, once, with a deterministic
  ID. An existing bound session is never replaced.

## Ownership and lifecycle

| Object | Owner | Started / stopped by | What this package does |
| --- | --- | --- | --- |
| CodeBuddy account and sign-in | CodeBuddy CLI (the user) | The user runs `/login` in `codebuddy` | Read evidence only; never signs in or edits credentials |
| Sessions and transcripts | CodeBuddy CLI | The CLI writes `~/.codebuddy` | Read-only listing and exact-ID lookup; never edits records |
| Turn execution | This delivery's CLI child | Started after Manager/Gateway admission, released after the process and both streams close | Writes stdin, reads `stream-json`, stops the process tree on timeout |
| Credentials | CodeBuddy (no plaintext readable file) | — | A real request is issued only for an explicit "check sign-in" |
| External desktop/IDE | The user | — | Never starts, stops or reconfigures it |

CodeBuddy starts, signs in and works while RabiRoute is fully stopped. RabiRoute
writes no user-level environment variable, registry value or CodeBuddy launch
setting.

## The only real message path

```
Route message → Manager/Gateway → this package's deliver
  → renderRabiDelivery(envelope)
  → resolve or validate the target session (ID → name + workspace → create only then)
  → spawn node <codebuddy bin> -p --output-format stream-json (--resume <id> | --session-id <new>)
  → write the message to stdin (never argv, so Windows command-line limits do not apply)
  → read stream-json events and confirm from the native transcript
  → write the state file, then report a failure category or a success receipt
```

There is no second path: no background daemon, no ACP fallback, no rerouting to
WorkBuddy or another session. ACP (`codebuddy --acp`) was probed successfully
(`initialize` returns `protocolVersion: 1`, `loadSession: true` and four
`authMethods`), but it needs a long-lived process lifetime, which conflicts with
this package's one-admission-one-child contract. It is recorded as a future
option, not as a delivery transport.

## Measured facts on the development machine

- CLI: `%LOCALAPPDATA%\RabiRoute\support\codebuddy-signin-2.176.0\node_modules\@tencent-ai\codebuddy-code`
  (2.176.0). `where codebuddy` returns nothing because the global shim install was
  interrupted, so discovery tries PATH, the managed RabiRoute support install, the
  npm global prefix and the npx cache, and only accepts a root whose own
  `package.json` name+version and `bin/codebuddy` both exist.
- Session store: `~/.codebuddy/projects/<workspace-slug>/<sessionId>.jsonl`, one
  JSON record per line carrying `sessionId`, `cwd` and `timestamp`; the visible
  title comes from an `ai-title` record's `aiTitle` or from `session-meta`'s
  `codebuddy.ai/sessionTitle`. This machine holds 1139 transcripts across 60+
  directories (19 of them with real conversations); one explicit scan that reads
  the head and tail of all 1139 files takes about 2.9 seconds.
- Resume: `codebuddy -p --resume <sessionId>` appends to the same `*.jsonl`
  (measured 3 → 6 records, file count unchanged) and the new record's `parentId`
  points at the previous assistant record, so it is a true continuation.
  `--session-id <existing id>` continues the same conversation too, which is why
  the name-derived deterministic ID serves both creation and idempotent recovery.
- Create: without `--resume`, or with `--session-id <new id>`, a conversation is
  created. This package derives `rabi-<first 20 hex of sha256>` from name plus
  normalized workspace. Two consecutive deliveries under the same name left exactly
  one session file (`rabi-822cf25878b6985e0a50.jsonl`, 6 records, the second
  message's `parentId` pointing at the first turn's assistant record).
- Signed out: the CLI exits with **code 0** and reports the failure in the record
  and in the `stream-json` `result`/`assistant` events:
  `401 Authentication required. Please use /login command to sign in to your account (auth-type:cli-external-link,token-type:Bearer,token-length:1576)`.
  Exit code is therefore never treated as success.
- Missing session: `No conversation found with session ID: <id>` on stderr, exit 0.
- Missing directory: spawn fails with ENOENT; this package validates the directory
  before spawning and reports "project directory does not exist".
- `/status` and `/login` in `-p` mode are sent to the model as ordinary prompts and
  cannot be used for a non-interactive sign-in check. `--output-format json`
  produced no output on the 401 path while `stream-json` did, so `stream-json` is
  the fixed format.

## Configuration

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `codebuddySessionId` | `CODEBUDDY_SESSION_ID` | Full native session ID; the task identity |
| `codebuddySessionName` | `CODEBUDDY_SESSION_NAME` | Visible name; with no ID, binds the newest exact name + workspace match, creating only on zero matches |
| `codebuddyCwd` | `CODEBUDDY_CWD` | Execution directory for this delivery; empty uses the bound session's own `cwd` |
| `codebuddyCliBin` | `CODEBUDDY_CLI_BIN` | Explicit CLI path; empty auto-discovers |
| `codebuddyPermissionMode` | `CODEBUDDY_PERMISSION_MODE` | Optional `--permission-mode`; empty keeps CodeBuddy's own setting |

The adapter never widens permissions: it passes neither `-y` nor
`bypassPermissions` by default. Unattended tool use is configured on the CodeBuddy
side by the user.

## Session resolution

1. A valid existing session ID resumes exactly; the delivery workspace must match
   the session's recorded `cwd` or the delivery fails with both paths.
2. A missing or invalid ID falls back to saved name + normalized workspace; several
   matches pick the newest `updatedAt`.
3. Zero matches creates once with a deterministic ID; concurrency and retries land
   on the same ID.
4. Scanning, refreshing, typing, blur and saving never create a conversation.

## Failure categories

| category | Cause | Next step |
| --- | --- | --- |
| `not-installed` | No usable CLI, or spawn failed | Install CodeBuddy CLI or set the CLI path |
| `not-logged-in` | Native 401 / `category: auth` | Run `codebuddy` and `/login` in a terminal |
| `workspace-missing` | The working directory is absent | Pick an existing directory |
| `session-workspace-mismatch` | Session belongs to another project directory | Point the working directory at that session's directory |
| `session-invalid` | `No conversation found with session ID` | Rescan and select, or clear the ID and let the adapter create |
| `cli-error` | Any other native error or non-zero exit | Read the native text and the diagnostic log |
| `timeout` | `agent.codebuddy.command`, 10 minutes by default | The message is already in the session; inspect that turn first |
| `delivery-unconfirmed` | The process ended but the transcript lacks the message | Confirm before resending so no duplicate turn is produced |

State is written to `<dataDir>/codebuddy-state.json` and every delivery appends to
`<dataDir>/codebuddy-deliveries.jsonl`.

## Diagnostics

- Settings card: CLI path, working directory, session (bound by native ID), session
  name, permission mode, install/sign-in chips, sign-in check, last delivery and
  state file.
- Manager APIs: `GET /api/agent/codebuddy-status` (read-only),
  `POST /api/agent/codebuddy-auth` (an explicit real probe that **consumes one model
  request when signed in**), `GET /api/agent-adapters/scan/codebuddy` (read-only scan).
- CodeBuddy's own logs: `~/.codebuddy/logs/<date>/<workspace>__<hash>.log`.

## Maturity: experimental

Verified on this machine: CLI discovery and version, 1139 enumerated sessions,
project enumeration, exact-ID resume, two consecutive messages into the same
session without creating a new one, and the not-signed-in, missing-session and
missing-directory failure diagnoses.

Not verified: **a successful reply**. The local CodeBuddy sign-in has expired (a
token exists but the service returns 401), and signing in requires the user's own
OAuth in a terminal; the adapter does not sign in for them. Until a real
"sign in → scan → bind → two successful messages in one session → read the
results" run completes, `agent-adapter.json`, both READMEs and the card all stay
`experimental`.

## References

- [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md)
- [Plugin SDK](../../../contracts/plugin-sdk/README_en.md)
- Version-sensitive points: CLI flags (`-p`, `--output-format stream-json`,
  `--resume`, `--session-id`, `--no-session-persistence`), `stream-json` event
  fields, `projects/*.jsonl` record structure, and the 401 text plus
  `errors_info[].category`. Re-run this package's tests and one real delivery after
  upgrading CodeBuddy.
