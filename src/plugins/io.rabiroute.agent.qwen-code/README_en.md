[简体中文](./README.md) | English

# Qwen Code

**Agent services → Usage statistics** uses assistant message counters and separately identified subagent requests. It skips repeats of parent calls in telemetry. The log root follows `QWEN_RUNTIME_DIR`, then `QWEN_HOME`, then `~/.qwen`.

This package owns the settings card, discovery and delivery implementation for this Agent. Manager and Gateway share one native plugin profile; disabling it refuses new work, finishes accepted work under the original lease, and keeps the external session and execution owner. Capabilities and maturity come from the package's `agent-adapter.json`.

The manifest declares `entries.web.module: "./web/client.mjs"` directly. A full Web build produces that file and exports `activate` into a package-private `/assets/…` module, so the publisher pins the card to the same Web version. No extra `web.mjs` forwarder is needed.

## What it is

RabiRoute hands chat messages to a specific session of the local **Qwen Code** CLI (Alibaba Qwen's open-source terminal agent, npm package `@qwen-code/qwen-code`, executable `qwen`) and shows install / auth / project / session / diagnosis state in the RibiWebGUI Agent route card.

Maturity: **experimental**. CLI flags, session layout, auth detection, output parsing and failure classification follow the official source and 0.29.7 measurements and are unit tested, but this machine has **no Qwen Code install and no usable account or API key**, so "install → sign in → two real deliveries reusing one session" has not been proven end to end. Do not treat it as the default stable option, and do not cite it as evidence that Gemini CLI already works.

## Relationship to Gemini CLI (read first)

Qwen Code is a **fork of Gemini CLI**, so both share `--output-format json`, `-r/--resume`, `--session-id`, `--approval-mode`, `.cmd` shims and per-project session directories. Their **contracts have nonetheless diverged**, their configuration is not interchangeable, and this package reuses no implementation from `io.rabiroute.agent.gemini-cli`:

| Dimension | Gemini CLI | Qwen Code (0.29.7) |
| --- | --- | --- |
| npm package / executable | `@google/gemini-cli` / `gemini` | `@qwen-code/qwen-code` / `qwen` |
| In-package entry | `bundle/gemini.js` | `cli-entry.js` (package root) |
| Node requirement | ≥ 20 | **≥ 22** |
| Auth | Google account OAuth, `GEMINI_API_KEY`, Vertex AI, Cloud Assist | Qwen account OAuth/subscription, `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, `GEMINI_API_KEY`, Vertex AI |
| `--auth-type` | absent | present: `openai`/`openai-responses`/`anthropic`/`qwen-oauth`/`qwen-subscription`/`gemini`/`vertex-ai` |
| Global directory | `~/.gemini` (no override) | `~/.qwen`, overridable with **`QWEN_HOME`**; runtime output can use `QWEN_RUNTIME_DIR` |
| Session directory | `~/.gemini/tmp/<slug>/chats/` | `~/.qwen/projects/<sanitizeCwd>/chats/` (the older `tmp/<hash>/chats` is read too) |
| Session file name | `session-<time>-<first8>.jsonl` | `<sessionId>.jsonl` (**file name is the session ID**) |
| Session title | first user message | first prompt, plus `<sessionId>.title.json` (`source: manual/auto/prompt`) |
| Session listing | `--list-sessions` (needs auth) | `qwen sessions list [--json] [--limit]` (returns on an empty, unauthenticated home) |
| Approval values | `default`/`auto_edit`/`yolo`/`plan` (**underscore**) | `plan`/`default`/`auto-edit`/`auto`/`yolo` (**hyphen**, plus `auto`) |
| Prompt flag | `-p/--prompt` | `-p/--prompt` still works but is **deprecated** in favor of a positional prompt |
| Prompt delivery, measured | both positional and `--prompt` work | **a positional prompt is dropped once `--auth-type openai` is present** |
| Failure shape | exit 41/42/52 + JSON `error.code` | **always exit 1**; failure lives in the `result` frame's `is_error` + `error.message`, with **no error.code** |
| `--resume` miss | plain text + exit 1 | plain text `No saved session found with ID …` + exit 1 |
| Budget/timeout | no `--max-wall-time` | `--max-wall-time`, exceeding it ends with **exit 55** |
| headless JSON | single object `{session_id, response, error}` | **array of frames**: `system/init` → `assistant` → closing `result` |

In short: never copy Gemini CLI settings, session directories or error codes onto Qwen Code. This package implements the right-hand column.

## The real upstream contract

| Fact | Official source |
| --- | --- |
| npm `@qwen-code/qwen-code`, executable `qwen`, `bin: {"qwen": "cli-entry.js"}`, Node.js ≥ 22 | npm registry for `@qwen-code/qwen-code@0.29.7`; [installation docs](https://qwenlm.github.io/qwen-code-docs/en/users/overview/) |
| headless: `-p/--prompt` (deprecated), `-o/--output-format text\|json\|stream-json`, `--input-format` | [Headless Mode](https://qwenlm.github.io/qwen-code-docs/en/users/features/headless/), `packages/cli/src/config/parse-arguments.ts` |
| Resume: `-r/--resume <id>`, `-c/--continue`, `--session-id <uuid>`, `--fork-session`; all mutually exclusive | same source, the `check()` validations |
| `--session-id` must be a real UUID | `packages/cli/src/config/session-id.ts` |
| Approval: `--approval-mode plan\|default\|auto-edit\|auto\|yolo`; `--yolo` and `--approval-mode` reject each other | `parse-arguments.ts` `check()` |
| Auth types and their environment variables | `packages/cli/src/config/auth.ts` (`OPENAI_API_KEY`/`ANTHROPIC_API_KEY`/`GEMINI_API_KEY`/`GOOGLE_API_KEY`) |
| Global dir `~/.qwen` overridable by `QWEN_HOME`; runtime dir by `QWEN_RUNTIME_DIR` | `packages/core/src/config/storage.ts` |
| Sessions at `<runtimeBaseDir>/projects/<sanitized-cwd>/chats/<sessionId>.jsonl` | `packages/core/src/services/sessionService.ts` |
| Title sidecar `<sessionId>.title.json` (`displayName`/`source`/`updatedAt`) | `packages/core/src/services/session-title-sidecar.ts` |
| Project directory name = lowercase, non-alphanumerics to `-` | `packages/core/src/utils/paths.ts` (`sanitizeCwd`) |
| `qwen sessions list [--json] [--limit]` | `packages/cli/src/commands/sessions/list.ts` |

### Measured on this machine (0.29.7, Windows, private temp dir, no real account)

Measured from the official tarball unpacked under `%TEMP%` with `QWEN_HOME` pointed at a temp directory (no global install, no user-level config written):

- `--version` → `0.29.7`; `--help` confirms every flag in the table above.
- **`--session-id <uuid>` is accepted and echoed back** as `session_id`, so first delivery and resume can both verify identity deterministically.
- `--resume <unknown ID>` → plain text `No saved session found with ID … Run \`qwen --resume\` without an ID to choose from existing sessions.`, exit **1**.
- Without authentication, `--output-format json` emits a **JSON array of frames** whose closing frame is `{"type":"result","subtype":"error_during_execution","is_error":true,"error":{"message":"No auth type is selected. Please configure an auth type…"}}` with exit **1** and **no `error.code`**.
- With `--auth-type openai --openai-api-key … --prompt "…"` the CLI proceeds to a real API call and fails there, proving the argument chain. The **same arguments with the prompt as a positional query** instead produce `No input provided via stdin. Input can be provided by piping data into gemini or using the --prompt option.` and exit 1 — so this package always uses `--prompt`.
- `qwen sessions list --json` returns an empty list and exit 0 against an empty `QWEN_HOME`; a hand-built session file was not recognized by it, so discovery here **does not depend on that subcommand** and reads the file contract instead.
- Both `~/.qwen/projects/<sanitized-cwd>/chats` and `~/.qwen/tmp/<project-hash>/chats` layouts are read, because both appear in the upstream source and comments.

## Delivery path

One real message has exactly one execution path: a single headless run of the official CLI. No `qwen serve` daemon is started or adopted, and no port is taken, so there is never a second owner.

```text
bound qwenSessionId → qwen --prompt <message> --output-format json --approval-mode=yolo --resume <uuid>
unbound             → qwen --prompt <message> --output-format json --approval-mode=yolo --session-id <new Rabi UUID>
```

- Session identity is the full UUID. A non-UUID binding fails before spawning, because the CLI only accepts UUIDs.
- When unbound, Rabi generates the UUID, passes it as `--session-id`, and records it in runtime state after the first delivery. The card then offers "Save session ID", which writes it into the route so later deliveries use `--resume`.
- The echoed `session_id` is verified against the requested one; a mismatch is reported as a session-identity failure instead of a success receipt.
- On Windows the CLI is started as `node <…>/@qwen-code/qwen-code/cli-entry.js` to avoid `.cmd` quoting; only a `.cmd` launcher falls back to a fixed pickup instruction, with the original text kept in a private UTF-8 prompt file whose path is passed only through `RABIROUTE_QWEN_PROMPT_FILE`.
- Messages longer than 2000 characters are written to that private prompt file so Windows' command-line limit is never hit.
- Timeouts kill the delivery's process tree and only resolve after the original process closes; signals, spawn failures and timeouts never become success receipts.

## Configuration

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `qwenSessionId` | `QWEN_CODE_SESSION_ID` | Full session UUID; empty means Rabi generates it on first delivery |
| `qwenSessionName` | `QWEN_CODE_SESSION_NAME` | Display and no-ID lookup only |
| `qwenCwd` | `QWEN_CODE_CWD` | This turn's working directory, and the project space `--resume` searches |
| `qwenCliBin` | `QWEN_CODE_BIN` | Explicit entry path; auto-detected when empty |
| `qwenModel` | `QWEN_CODE_MODEL` | `--model`, for example `qwen3-coder-plus` |
| `qwenApprovalMode` | `QWEN_CODE_APPROVAL_MODE` | Leave empty to use Qwen Code's approval settings. An explicit value overrides them for this invocation. |
| `qwenTimeoutMs` | `QWEN_CODE_TIMEOUT_MS` | Defaults to 10 minutes |

Credentials are never stored by Rabi; the card only reports status. For environment-based auth, set `OPENAI_API_KEY` / `ANTHROPIC_API_KEY` / `GEMINI_API_KEY` in the environment that runs Rabi, or sign in once with `qwen` and `/auth`.

The install button runs `npm install -g @qwen-code/qwen-code` once, only when a user clicks it (180-second timeout). The official standalone installer (Windows: `irm https://qwen-code-assets.oss-cn-hangzhou.aliyuncs.com/installation/install-qwen-standalone.ps1 | iex`) is documented in the card but never executed for the user.

## Diagnosis

The card shows install state, auth method and message, the session root, the last success, the bound session and whether it is `bound`/`archived`/`absent`/`invalid`, the latest reply preview, the launch source and the state file path.

Failures are classified into actionable buckets: not installed, auth, input, config, workspace, cancelled, timeout, session missing, chat recording disabled, model turn, and unparseable result.

Runtime state uses the `qwenCode` key; prompt files and delivery records are written to the current route's `dataDir` (`qwen-prompts/`, `qwen-output.jsonl`).

## Known gaps

- This machine has no Qwen Code install (`Get-Command qwen` misses, `%APPDATA%\npm\qwen.cmd` is absent, `~/.qwen` does not exist) and no account or API key, so there is **no real delivery evidence** and maturity stays `experimental`.
- Two consecutive deliveries reusing one session with real credentials is unverified; that needs a real sign-in or valid key, which is a user account action outside this package.
- The "positional prompt dropped under `--auth-type openai`" observation is specific to 0.29.7's unauthenticated path; this package's `--prompt` approach remains valid but must be re-measured after an upstream fix.
- The shared `src/shared/agentAdapterManifests.generated.ts` must be regenerated (`node scripts/generate-agent-plugin-metadata.mjs`) after this package lands, otherwise the runtime compatibility list has no `qwenCode`.
- Automatic re-login after credential expiry is out of scope (upstream login is interactive `/auth`).
- `qwen serve`, IM channels and the desktop app are out of scope: they would be a second owner, so only the CLI's own headless run is adapted here.

Routing, shared task dependencies and onboarding requirements are covered by [the Agent adapter standard](../../../docs/agent-adapter-standard-requirements.md); plugin lifecycle by the [SDK](../../../plugins/contracts/plugin-sdk/README.md).
