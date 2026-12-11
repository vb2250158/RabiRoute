[简体中文](./README.md) | English

# Kimi Code CLI

This package owns the configuration card, scan payload and delivery implementation for this Agent. Manager and Gateway share one native plugin profile: the package refuses new work after it is disabled, already admitted work finishes under its original lease, and the original session plus its external execution owner stay untouched. Capabilities and maturity are declared in `agent-adapter.json`.

The Web entry is declared directly as `entries.web.module: "./web/client.mjs"`. A full Web build produces that file and exports `activate` into this package's own `/assets/…` module, so the publisher pins the card to the same Web version.

## Position

RabiRoute hands a chat message to a selected session of the local **Kimi Code CLI** (Moonshot AI's terminal agent) and surfaces install / auth / project / session / diagnostics state on the RibiWebGUI route card.

Maturity: **experimental**. The real delivery arguments, session resume, scanning and failure classification follow the official contract and have unit tests, but this machine has **not installed** Kimi Code CLI and has not completed the end-to-end "install → login → two real deliveries into one session" check. Do not treat it as a default stable option yet.

Agent Sessions uses the official `kimi acp` server to list native sessions, read replayed messages, and send text to the same session. It uses `session/resume` when the CLI advertises it and confirms delivery with the native `session/prompt` response. The page reports missing session support or sign-in requirements. [Kimi Code ACP documentation](https://www.kimi.com/code/docs/en/kimi-code-cli/reference/kimi-acp)

## Two different products

| Product | Repository | Data root | This package |
| --- | --- | --- | --- |
| **Kimi Code CLI** (maintained) | `MoonshotAI/kimi-code` (TypeScript, single binary + npm) | `~/.kimi-code` (or `KIMI_CODE_HOME`) | Adapts it |
| kimi-cli (legacy Python, archived) | `MoonshotAI/kimi-cli` (README marked Archived, points at the new repository) | `~/.kimi` | **Never read**; only a scan note suggesting `kimi migrate` |

Legacy data under `~/.kimi` does not mean Kimi Code CLI is installed or signed in, and legacy sessions are never listed as resumable.

## Official contract this implementation follows

| Fact | Official source |
| --- | --- |
| npm package `@moonshot-ai/kimi-code`, executable name `kimi`, Node.js ≥ 22.19.0, `bin: {"kimi": "dist/main.mjs"}` (npm registry measured 2.9.1) | [Getting Started](https://moonshotai.github.io/kimi-code/en/guides/getting-started), npm registry |
| Official install scripts: `irm https://code.kimi.com/kimi-code/install.ps1 \| iex` (Windows) / `curl -fsSL https://code.kimi.com/kimi-code/install.sh \| bash`; installs `%USERPROFILE%\.kimi-code\bin\kimi.exe` and appends it to the user PATH; Windows needs Git for Windows on first launch (`KIMI_SHELL_PATH` overrides the bash.exe path) | [README](https://github.com/MoonshotAI/kimi-code#readme), [Getting Started](https://moonshotai.github.io/kimi-code/en/guides/getting-started) |
| Headless: `-p/--prompt`, `--output-format text\|stream-json` (default `text`, only valid with `--prompt`), `-m/--model` | [kimi command](https://moonshotai.github.io/kimi-code/en/reference/kimi-command) |
| Print mode always runs with the `auto` permission mode and **`--prompt` cannot be combined with `--yolo`/`--auto`/`--plan`**; `--yolo` and `--auto` are mutually exclusive | same page, "flag conflicts" |
| Resume: `-S/--session [id]` by full ID; `-c/--continue` resumes the most recent session of the current directory; hidden alias `-r/--resume`; `--session` and `--continue` are mutually exclusive | same page; `resolveNativeSession` in `apps/kimi-code/src/cli/v2/run-v2-print.ts` |
| Exit codes: `0` success, `1` argument/auth/execution failure, `4` the session is locked by another process | same page, "Exit codes" |
| Session storage: `$KIMI_CODE_HOME/sessions/<workspaceId>/<sessionId>/state.json` (`title`, `lastPrompt`, `cwd`, `createdAt`, `updatedAt`, `archived`); `session_index.jsonl` rows carry `sessionId`/`sessionDir`/`workDir`/`projectRoot` | [Sessions](https://moonshotai.github.io/kimi-code/en/guides/sessions), [Data locations](https://moonshotai.github.io/kimi-code/en/configuration/data-locations), `sessionIndexSource.ts`/`sessionIndex.ts` |
| Auth: `kimi login` (RFC 8628 device code) or TUI `/login` (Kimi Code OAuth or platform API key); credentials land in `$KIMI_CODE_HOME/credentials/*.json` | same pages plus [Environment variables](https://moonshotai.github.io/kimi-code/en/configuration/env-vars) |
| **`KIMI_API_KEY` and friends are not read from the shell**, they must live in `config.toml` under `[providers.<name>.env]`, or a provider must declare `api_key_env` | [Environment variables](https://moonshotai.github.io/kimi-code/en/configuration/env-vars) |
| `kimi web` serves a local REST + WebSocket + web UI (default 58627, bearer token in `~/.kimi-code/server.token`, `/api/v1/kap.md`, `/openapi.json`, `/asyncapi.json`) | [kimi command · kimi web](https://moonshotai.github.io/kimi-code/en/reference/kimi-command) |

### `stream-json` event shape (measured from source)

`apps/kimi-code/src/cli/prompt-render.ts` writes one JSON object per line:

```text
{"role":"meta","type":"system.version","version":"2.9.1"}
{"role":"assistant","content":"…"}                       // may carry tool_calls
{"role":"tool","tool_call_id":"…","content":"…"}
{"role":"meta","type":"turn.step.retrying",…}
{"role":"meta","type":"session.resume_hint","session_id":"…","command":"kimi -r …"}
{"type":"error","code":"…","message":"…"}                // e.g. session occupied
```

The adapter takes the **last assistant text without `tool_calls`** as the answer and verifies `session.resume_hint.session_id` against the requested ID. In `text` mode the answer goes to stdout while `To resume this session: kimi -r <id>` goes to stderr, which this adapter parses as a fallback.

## Why print-mode CLI instead of `kimi web`

The official service contract exists, but:

1. `kimi web` is a **foreground** command the user starts in their own terminal. By RabiRoute's ownership rules an external Agent service owns its lifecycle; an adapter must not start it or claim its port.
2. Service mode requires managing a bearer token (`~/.kimi-code/server.token` or the `--json` one-shot memory token) plus `KIMI_CODE_PASSWORD`, `--dangerous-bypass-auth` and similar auth switches — configuration this package cannot decide for the user.
3. The sibling adapters delivered in this batch (gemini-cli, qwen-code) are print-mode CLI adapters sharing one scan/delivery/diagnostics model, which keeps acceptance uniform.

This package therefore implements **one** real execution path and records the service contract as documented-but-unused. A service adapter (WebSocket event stream, reconnects, concurrent sessions) should be a separate package accepted against that contract, not a mode switch inside this one.

## Delivery path

One real message has exactly one execution path: launch one official print run.

```text
bound kimiSessionId → kimi --output-format stream-json [--model <m>] --session <id> --prompt <message>
unbound             → kimi --output-format stream-json [--model <m>] --prompt <message>   (creates a session)
```

- The full `sessionId` is the identity; `title`/`lastPrompt` from `state.json` are display only.
- `--continue` is **never** used: it silently starts a new session when none exists, which would break "a bound route stays on its session".
- `--yolo`/`--auto`/`--plan` are **not** added to `-p`: the CLI rejects that combination and print mode already runs with `auto`.
- The first unbound delivery creates a session; the CLI reports its ID in `session.resume_hint`, the adapter records it in runtime state, the card offers "Save session ID", and later deliveries use `--session`.
- On Windows the adapter prefers `node <…>/@moonshot-ai/kimi-code/dist/main.mjs` to avoid cmd quoting; only a `.cmd` fallback uses a fixed pickup instruction, with the original text in a private UTF-8 prompt file whose path is passed via `RABIROUTE_KIMI_PROMPT_FILE`.
- Messages longer than 2000 characters are written to that private prompt file so the CLI reads them, avoiding Windows command-line limits.
- A timeout terminates that delivery's process tree and only releases after the original process closes; signals, spawn failures and timeouts never become success receipts.

### Fail closed when the binding cannot be honoured

`planKimiDelivery` checks the binding before spawning anything:

| Situation | Behaviour |
| --- | --- |
| Session ID is malformed (whitespace, path traversal, …) | Fail and ask for a rescan/reselection; never create a session |
| Well-formed ID with no directory under `sessions/` | Fail, explaining it may have been cleaned up or belongs to another `KIMI_CODE_HOME`; never create |
| Bound session but no working directory | Fail and ask for the project directory; do not guess, do not create |
| CLI reports a different session ID than requested | Fail: resuming the same session cannot be guaranteed |

No pre-check runs when `sessions/` itself is absent (the CLI has never run), so an uninstalled machine reports install/auth problems instead of a misleading "session not found".

## Configuration

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `kimiSessionId` | `KIMI_CLI_SESSION_ID` | Full session ID; empty means the next message creates a session |
| `kimiSessionName` | `KIMI_CLI_SESSION_NAME` | Display and ID-less lookup only |
| `kimiCwd` | `KIMI_CLI_CWD` | Working directory for this turn, and the session space `--session` resolves in |
| `kimiCliBin` | `KIMI_CLI_BIN` | Explicit entry point; empty auto-detects native `bin/kimi.exe`, npm `dist/main.mjs`, or a PATH shim |
| `kimiModel` | `KIMI_CLI_MODEL` | `-m`; empty uses `default_model` from `config.toml` |
| `kimiTimeoutMs` | `KIMI_CLI_TIMEOUT_MS` | Default 10 minutes |

Credentials are never stored in Rabi; the card only reports state. Sign in with `kimi login` (device code) or `/login` inside the CLI. An API key must be written to `[providers.<name>]` in `~/.kimi-code/config.toml`, or a provider must declare `api_key_env` pointing at an already-set variable.

The install button runs `npm install -g @moonshot-ai/kimi-code` once (explicit user action, 240-second timeout). The official script is lighter (no Node.js) and is shown on the card as well; this package never scripts a login and never rewrites `PATH` or user configuration.

## Scan and data sources

The scan is read-only: it never creates sessions, starts prompts or writes configuration.

- Executables: `$KIMI_INSTALL_DIR/bin/kimi(.exe)`, `%APPDATA%\npm\node_modules\@moonshot-ai\kimi-code\dist\main.mjs`, `%APPDATA%\npm\kimi.cmd`, `kimi` on PATH
- Auth: presence of `credentials/*.json`, plus `default_model` and `[providers.*]` (`api_key` / a set `api_key_env`) in `config.toml`
- Sessions: `sessions/<workspaceId>/<sessionId>/state.json`, with `session_index.jsonl` only filling in the working directory
- Data integrity: whether `config.toml`, `tui.toml`, `sessions`, `credentials` and friends exist (to explain a leftover directory)

The payload returns `installed`, `installCandidates`, `auth`, `projects`, `sessions` (full opaque id, name, `updatedAt`, `projectPath`, archived state) and `warnings`, plus `binPath` / `statePath`.

## Diagnostics

The card shows: installed state, auth method with read-only facts, whether `default_model` exists, last success time, the bound session, the last reply preview, entry source and data root.

Failures are classified into actionable categories: not installed, auth, config (including Git Bash), model not configured, bad arguments, session not found, **session occupied (exit code 4)**, working-directory mismatch, timeout, turn failure, unparsable output.

Runtime state is keyed `kimiCli`; prompts and output records go to the route's `dataDir` (`kimi-prompts/`, `kimi-output.jsonl`).

## Known gaps

- Kimi Code CLI is not installed on this machine (`Get-Command kimi` misses, `~/.kimi-code` absent), so there is **no real delivery evidence** and maturity stays `experimental`.
- Two consecutive deliveries into one session with real credentials are unverified: that needs a real login (device code or API key), which is a user account action outside this package.
- The Windows npm `.cmd` shim branch has not been exercised on a real machine (it only triggers when `dist/main.mjs` is not found).
- `kimi web` service mode and `kimi acp` are not implemented (see "Why print-mode CLI").
- Plan mode (`--plan`) cannot be approved in print mode, so it is not enabled.
- Automatic re-login after credential expiry is out of scope (the official flow needs a browser or device code).

See [Agent adapter requirements](../../../../docs/agent-adapter-standard-requirements.md) for configuration, shared task dependencies and onboarding rules, and [SDK](../../../contracts/plugin-sdk/README.md) for the plugin lifecycle.
