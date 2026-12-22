[简体中文](./README.md) | English

# Gemini CLI

**Agent services → Usage statistics** uses reported counts in JSON and JSONL messages under `~/.gemini/tmp/<project>/chats`. Each message ID counts once per session. Tool prompts count as input and thinking counts as output.

This package owns the Agent's settings card, discovery, and delivery implementation. Manager and Gateway use the same native plugin profile. Disabling rejects new work while admitted operations retain their original leases, sessions, and external execution owners. Package metadata declares supported capabilities and maturity.

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

## Purpose

RabiRoute hands chat messages to the local **Google Gemini CLI** and shows install, authentication, project, session and diagnostic state in the RibiWebGUI Agent route card.

Maturity: **experimental**. Discovery, arguments and failure classification follow the official contract and are covered by unit tests, but this machine has no completed "install → sign in → two real deliveries into the same session" run. Do not treat it as the default stable option yet.

## Who owns `~/.gemini`

On Windows, `%USERPROFILE%\.gemini` is a parent directory shared by several Google products:

| Child | Owner | Read by this package |
| --- | --- | --- |
| `antigravity/` | Antigravity Desktop (adapted by `io.rabiroute.agent.antigravity`) | No |
| `antigravity-cli/` | Antigravity CLI (adapted by `io.rabiroute.agent.antigravity-cli`) | No |
| `config/` | Antigravity shared config (includes `config/projects/*.json`) | No |
| `projects.json` | Gemini CLI project registry (absolute path → short slug) | Yes |
| `tmp/<slug>/chats/*.jsonl` | Gemini CLI session records | Yes |
| `tmp/<slug>/.project_root` | Ownership marker written by Gemini CLI | Yes |
| `settings.json` | Gemini CLI user settings | Yes (authentication method only) |
| `oauth_creds.json` / `google_accounts.json` | Gemini CLI cached Google sign-in | Yes (existence only) |

So Antigravity data inside `~/.gemini` does **not** mean Gemini CLI is installed. Scans read only the "Yes" rows above and state explicitly when only Antigravity data exists; Antigravity sessions and projects are never presented as Gemini CLI's.

## Official contract used here

| Fact | Source |
| --- | --- |
| npm package `@google/gemini-cli`, executable `gemini`, Node.js ≥ 20 | [installation.mdx](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/installation.mdx), npm registry `bin: {"gemini": "bundle/gemini.js"}` |
| Headless: `-p/--prompt`, `--output-format text\|json\|stream-json` | [headless.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/headless.md), [cli-reference.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/cli-reference.md) |
| Sessions live in `~/.gemini/tmp/<project>/chats/`; identity is the full `sessionId` in the record | [session-management.md](https://github.com/google-gemini/gemini-cli/blob/main/docs/cli/session-management.md) |
| Resume with `--resume <full ID>`; create with `--session-id <uuid>`; `--resume`/`--session-id`/`--session-file` are mutually exclusive | `docs/cli/cli-reference.md` and `resolveSessionId` in `packages/cli/src/gemini.tsx` |
| `--yolo` is deprecated; use `--approval-mode=yolo` (`default`/`auto_edit`/`plan`) | `docs/cli/cli-reference.md` |
| `--skip-trust` skips the workspace trust check | `docs/cli/cli-reference.md` |
| Authentication: Google OAuth cached locally, `GEMINI_API_KEY` (AI Studio), Vertex AI (`GOOGLE_CLOUD_PROJECT` + credentials), Cloud Assist | [authentication.mdx](https://github.com/google-gemini/gemini-cli/blob/main/docs/get-started/authentication.mdx) |
| Headless reuses a cached credential; without one it requires environment authentication | authentication.mdx, "Running in headless mode" |
| Exit codes: 0 success, 41 authentication, 42 input, 52 config, 130 cancellation | `packages/core/src/utils/exitCodes.ts` (`docs/cli/headless.md` lists a different set; source wins) |

### Measured on this machine (0.73.0, Windows)

Verified with the official npm package installed into a private temporary directory, without signing in:

- `--version` → `0.73.0`; `--help` confirms `-r/--resume`, `--session-id`, `--session-file`, `--list-sessions`, `-o/--output-format`, `--approval-mode`, `--skip-trust`.
- **`--output-format json` includes `session_id`**: a supplied `--session-id <uuid>` is adopted and echoed, so both first and later deliveries can verify session identity deterministically.
- **Authentication failure exits with code 0** and reports the error inside JSON: `{"session_id":"…","error":{"type":"Error","message":"Please set an Auth method …","code":41}}`. Reading the exit code alone would call this success, so this package prefers `error.code`.
- `--resume <unknown session>` returns plain text `Error resuming session: No previous sessions found for this project.` with exit code **1**, not 42.
- `--list-sessions` requires authentication (exit 41 when signed out), so discovery reads the `~/.gemini` file contract instead of running the CLI.
- `~/.gemini/projects.json` keys are **lowercase backslash** absolute paths (for example `"d:\\work\\sample"` → `"rabiroute"`); `.project_root` holds the same lowercase path. Comparison is normalized, so either separator matches.

## Delivery path

A single real message has exactly one execution path: one official headless CLI run.

```text
bound geminiSessionId → gemini --resume <id> --prompt <message> --output-format json --approval-mode=yolo --skip-trust
unbound                → gemini --session-id <Rabi-generated UUID> --prompt <message> … (same run)
```

- Session identity is the full `sessionId`; the file name (`session-<time>-<short8>.jsonl`) and display name are presentation only.
- When unbound, Rabi generates a UUID for `--session-id`, records the ID the CLI reports, and the card offers "save session ID" so the route stores it and later deliveries resume it.
- On Windows the package prefers `node <…>/@google/gemini-cli/bundle/gemini.js` so no `.cmd` shim or shell quoting is involved. A `.cmd` launch receives one fixed pickup instruction while the original UTF-8 message stays in that delivery's private prompt file, whose path is passed only through `RABIROUTE_GEMINI_PROMPT_FILE`.
- Messages longer than 2000 characters are written to the private prompt file so the CLI reads them, avoiding the Windows command-line limit.
- A timeout stops that delivery's process tree and waits for the original `close`. Signals, launch failures and timeouts never produce a successful receipt.

## Configuration

| Route field | Environment | Meaning |
| --- | --- | --- |
| `geminiSessionId` | `GEMINI_CLI_SESSION_ID` | Full session ID; empty means the first delivery generates one |
| `geminiSessionName` | `GEMINI_CLI_SESSION_NAME` | Display and no-ID lookup only |
| `geminiCwd` | `GEMINI_CLI_CWD` | Working directory for this delivery, which also selects the project space |
| `geminiCliBin` | `GEMINI_CLI_BIN` | Custom entry path; empty auto-detects |
| `geminiModel` | `GEMINI_CLI_MODEL` | `--model`, accepts `pro`/`flash`/`flash-lite` |
| `geminiApprovalMode` | `GEMINI_CLI_APPROVAL_MODE` | Defaults to `yolo`, required for unattended delivery |
| `geminiTimeoutMs` | `GEMINI_CLI_TIMEOUT_MS` | Defaults to 10 minutes |

Credentials are never stored by Rabi: the card reports state only. Set `GEMINI_API_KEY` in the environment that runs Rabi, or run `gemini` once in a terminal to sign in with a Google account.

The install button runs `npm install -g @google/gemini-cli` once, only on an explicit click, with a 180-second timeout. Gemini CLI opens its own browser for sign-in; this package never scripts that login.

## Diagnostics

The card shows whether the CLI is installed, the authentication method and message, whether Antigravity data was ignored, the last success, the bound session, the latest response preview, the entry source and the state-file path.

Failures are classified as not-installed, auth, input, config, cancelled, timeout, session, turn, or unparsable result, each with an actionable repair.

Runtime state is keyed `geminiCli`; prompts and output records are written under the route's `dataDir` (`gemini-prompts/`, `gemini-output.jsonl`).

## Known gaps

- Gemini CLI is not installed on this machine (`Get-Command gemini` misses, `%APPDATA%\npm\gemini.cmd` absent) and no Google account or `GEMINI_API_KEY` is available, so there is **no real delivery evidence** and maturity stays `experimental`.
- "Two consecutive deliveries reuse one session file with real credentials" is unverified: it needs a real sign-in, which is a user account action outside this package.
- Automatic re-login after expiry is out of scope (the official login is browser-interactive).
- `~/.gemini` is shared with Antigravity and currently holds only Antigravity data; the scan says so explicitly but cannot substitute for installing and signing in to Gemini CLI.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.

Session and history lookups scan local Gemini CLI records asynchronously in batches of up to four. The scan preserves project paths and time order and excludes ambiguous IDs. Cancellation stops further batches. Sending still verifies the session against the current workspace.
