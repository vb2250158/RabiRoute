<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Crush Agent adapter

Delivers chat messages into a specific [Crush](https://crush.charm.land) session on this machine, and shows install, provider, project, session and diagnostic state in the RibiWebGUI Agent route panel.

- Package: `io.rabiroute.agent.crush` (version `0.1.0`)
- Capability: `agent.adapter.crush@1`, Route endpoint type `agent:crush`
- Maturity: **experimental**
- Machine state: **Crush is not installed here**, so no end-to-end delivery has been observed; scan and delivery logic is covered by 41 unit tests (real SQLite session database + stubbed process), see "Validation record"

## What this adapter does

Crush owns its sessions, models, tools and local permissions. This adapter only:

1. **Discovers read-only**: finds the Crush binary, its version, provider credential sources, project directories and sessions.
2. **Binds a session**: stores the full session ID, its visible name and the session's own project directory.
3. **Delivers for real**: hands the message to `crush run --session <id>`, so Crush itself runs that turn and writes it back into the same session.

There is no second runtime, no duplicated model/tool configuration, no change to Crush's global config, and the adapter never executes `crushrc`.

## First success path

1. **Install**: `brew install charmbracelet/tap/crush`, `npm install -g @charmland/crush`, `winget install charmbracelet.crush`, or `go install github.com/charmbracelet/crush@latest`. Confirm `crush --version` prints a version.
2. **Configure a provider**: run `crush` and paste an API key in the model picker, or set the provider's API key environment variable.
3. **Have one session in Crush**: use Crush normally once. This adapter **only binds existing sessions and never creates one for you**.
4. **Add the Crush agent in Rabi**: open the Agent route panel and pick the Crush card. Entering the page scans once.
5. **Choose in order**: CLI path (empty = PATH / WinGet / Scoop / npm / go discovery) → working directory (filter) → session (title, time and project in the subtitle) → model (optional).
6. **Save the route**, then send a message. It enters the selected Crush session and the reply is read back into Rabi's state.

Scanning happens once when the settings page opens and afterwards only when you click refresh.

## Route fields and environment

| Route field | Environment | Meaning |
| --- | --- | --- |
| `crushSessionId` | `CRUSH_SESSION_ID` | Full session UUID (the `uuid` from `crush session list`); the session identity |
| `crushSessionName` | `CRUSH_SESSION_NAME` | Visible name for the dropdown and name-only lookup |
| `crushCwd` | `CRUSH_CWD` | Workspace filter; delivery always uses the session's own project |
| `crushCliBin` | `CRUSH_CLI_BIN` | Binary path; empty means PATH, WinGet, Scoop, npm, go discovery |
| `crushModel` | `CRUSH_MODEL` | `provider/model`; empty uses the model Crush saved for that session |
| `crushDataDir` | `CRUSH_GLOBAL_DATA` | Overrides Crush's machine data root for scanning and diagnostics |

Adapter-local knobs (never written to the user environment):

- `CRUSH_CLI_TIMEOUT_MS`: per-delivery timeout, default 15 minutes.
- `CRUSH_CLI_PROBE_TIMEOUT_MS`: per-call probe timeout, default 10 seconds.

## How delivery works

- **Command**: `crush run --cwd <session project> --session <uuid> --quiet [--model provider/model]`.
- **Prompt over stdin**: when stdin is a pipe or a file, `crush run` reads it as the prompt, so message text never enters argv and cannot be truncated or mangled by Windows command-line rules.
- **The session's project wins**: before any turn, the adapter reads the session database read-only to learn which project owns the session, then uses that project for `--cwd` and the child working directory. A Route workspace that disagrees is recorded as `sessionLookup: "degraded"`.
- **No extra permission escalation**: the adapter never adds `-y` / `-yy`. Note that `crush run` itself auto-approves permission requests for that session (`AutoApproveSession` in `internal/app/app.go`); that is Crush's non-interactive behaviour, and permission policy stays a Crush-side decision.
- **Serialised**: deliveries queue, so one session never runs two turns at once.
- **Timeout**: on timeout the whole process tree is stopped and `CRUSH_TIMEOUT` is returned.
- **Attachments**: `crush run` has no file flag, so `imagePaths` are appended to the prompt as absolute local paths for Crush to read with its own tools.

Failures are classified from Crush's own wording (`CRUSH_CLI_MISSING`, `CRUSH_SESSION_REQUIRED`, `CRUSH_SESSION_NOT_FOUND`, `CRUSH_SESSION_AMBIGUOUS`, `CRUSH_SESSION_IS_CHILD`, `CRUSH_WORKDIR_MISSING`, `CRUSH_PROVIDER_REQUIRED`, `CRUSH_AUTH_REQUIRED`, `CRUSH_TIMEOUT`, `CRUSH_CLI_ERROR`) and each maps to one concrete next action in the card and in the Manager error.

## How scanning works

1. **Install and version**: resolve the binary (explicit → `CRUSH_CLI_BIN` → WinGet / Scoop / npm / go locations → PATH), then run `crush --version`.
2. **Projects**: read Crush's own registry — `%LOCALAPPDATA%\crush\projects.json` on Windows with `path` / `data_dir` / `last_accessed`. A missing file means "no projects yet" and is never created.
3. **Sessions**: Crush keeps **one SQLite database per project** at `<project>\.crush\crush.db`, table `sessions`. Scanning opens it with `node:sqlite` in `readOnly: true` mode and runs a single `select`; when the file does not exist the project simply has no sessions, so scanning never creates a database or applies migrations. Only top-level sessions are listed because `crush run --session` rejects child sessions.
4. **CLI fallback**: when the current Node runtime has no `node:sqlite`, or a database cannot be opened read-only, the official read command `crush session list --json --cwd <project>` is used and `sessionSource` reports `sqlite` / `cli` / `mixed`.
5. **Provider**: reads provider names from `~/.config/crush/crush.json` (legacy JSON, still supported) and `%LOCALAPPDATA%\crush\crush.json`, plus the documented provider API key environment variables by **presence only**. `crushrc` is Bash; the adapter only text-matches it and labels the result as a hint.
6. **Paging**: sessions are ordered by `updated_at` descending, capped at 5000 with a warning, and each page reports `hasMore` / `nextOffset` instead of presenting the first page as everything.

## State and diagnostics

Every delivery writes a state file in the current Route `dataDir`:

```text
<dataDir>/crush-agent-state.json
```

It records `monitorThreadId`, `monitorThreadName`, `monitorProjectPath`, `sessionLookup`, `notificationCount`, `lastNotificationAt`, `lastReplyPreview`, `lastNotificationErrorCode`, `lastNotificationError` and `statePath`. The card shows the data root, project registry, config file, session source, last success, last error, delivery count, reply preview and state file.

Prompt bodies are also kept as `<dataDir>/crush-prompts/<timestamp>-<random>.txt` and referenced by `lastPromptPath`.

## Privacy and safety

- Credential detection reads provider **names** and environment variable **presence**, never values; `$VAR` keys are checked by variable name only.
- The user's `crushrc` is trusted code for Crush, so this adapter never sources or evaluates it.
- The session database is opened read-only and only one fixed `select` runs; tests prove that opening a non-existent database creates no file.
- Scanning only runs read-only commands and never sends a prompt, creates a session or changes configuration.
- No user-level environment variable, registry value or Crush config is written; Crush processes are never started, stopped or modified.
- The adapter never auto-creates a session: Rabi's delivery contract (`deliver(): Promise<void>`) cannot return and persist a new session id, and Crush cannot name a session at creation time. Failing loudly is what keeps every delivery from opening a new session.

## Official contract checked (2026-12-09)

| Item | Finding | Source |
| --- | --- | --- |
| Install | Homebrew tap, `npm i -g @charmland/crush`, `winget install charmbracelet.crush`, AUR, FreeBSD pkg, `go install` | [README](https://github.com/charmbracelet/crush), [installation](https://crush.charm.land/installation) |
| Binary | `crush` (`crush.exe` on Windows, `crush.cmd` from npm) | same |
| Non-interactive | `crush run [prompt...]` with `-q/--quiet`, `-v/--verbose`, `-m/--model`, `--small-model`, `--reasoning-effort`, `-s/--session <id>`, `-C/--continue`; prompt from argv or stdin; **no `--json`** | `internal/cmd/run.go` |
| Session listing | `crush session list --json` → `[{id,uuid,title,created,modified}]`; plus `show`/`last`/`rename`/`delete` | `internal/cmd/session.go` |
| Project listing | `crush projects --json` → `{projects:[{path,data_dir,last_accessed}]}` | `internal/cmd/projects.go` |
| Session storage | One SQLite per project: `<project>\.crush\crush.db`, table `sessions(id,parent_session_id,title,…,updated_at,created_at)`, Unix seconds | `internal/db/connect.go`, initial migration, `data_directory` default `.crush` |
| **Windows data root** | `%LOCALAPPDATA%\crush` (`crush.json`, `projects.json`, `cache`); falls back to `%USERPROFILE%\AppData\Local` | `GlobalConfigData()` in `internal/config/load.go` |
| **Windows config root** | `%USERPROFILE%\.config\crush` (XDG style, **not** `%APPDATA%`); `XDG_CONFIG_HOME` overrides | `GlobalConfig()` + `internal/home/home.go` |
| Config format | Current format is Bash `crushrc`; `crush.json` is legacy but still supported | [configuration](https://crush.charm.land/configuration/index) |
| Provider env vars | `HYPER_API_KEY`, `ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `OPENROUTER_API_KEY`, and more | [API keys](https://crush.charm.land/providers/index) |
| Server mode | `crush server` (`-H/--host`) and `CRUSH_CLIENT_SERVER=1` client/server mode (named pipe on Windows). **No ACP command** (no ACP implementation in the repository) | `internal/cmd/server.go`, [client/server](https://crush.charm.land/server/index) |
| Latest release | `v0.105.0` (published 2026-12-03, with `Windows_arm64` / `Windows_x86_64` artifacts) | [releases](https://github.com/charmbracelet/crush/releases) |
| Also | `crush dirs`, `crush login`/`logout`, `crush logs`, `crush stats`, `crush --clean` | `internal/cmd/*.go`, [CLI reference](https://crush.charm.land/reference/cli) |

## Validation record

Measured on this Windows machine:

```text
Get-Command crush → missing
Test-Path "$env:USERPROFILE\.local\share\crush" → False
```

So Crush is **not installed**, no real delivery exists, and maturity stays `experimental`.

Reproducible checks:

```powershell
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.crush/src/*.test.ts" "src/plugins/io.rabiroute.agent.crush/src/agentAdapters/*.test.ts"
# tests 41 / pass 41 / fail 0

node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.crush/tsconfig.typecheck.json
# no output (passes)
```

Covered: Windows data/config roots and overrides; `projects.json` parsing and "missing file is empty"; read-only session database (ordering, child exclusion, ISO timestamps, no database creation, corrupt database reported); exact-id identity and name fallback with newest-wins and tie ambiguity; delivery argv and stdin, session project precedence, two deliveries into one session, failure codes and state persistence, missing session failing before any turn; scan install/version/provider/project/session/paging/query, CLI fallback, `crushrc` as hint only; package metadata self-check.

**Not yet verified**: a real `crush run` delivery, real reply read-back, real `crush session list` output, and Windows `.exe` / `.cmd` launch behaviour. Those need a machine with Crush installed before this adapter can be considered for `verified`.

## Known limits

- **No session creation**: the delivery contract cannot persist a new session id and Crush cannot name sessions at creation, so a missing session fails loudly instead of spawning a new one per delivery.
- **No resident server**: delivery is a one-shot `crush run`; `crush server` is unused, so no port is taken and Crush does not need to be running.
- **No desktop live view**: Crush is a terminal TUI with no desktop task owner; messages land in Crush's own session record and appear when the same session is opened in the TUI. The adapter does not claim to wake an already-open view.
- **No child sessions**: `crush run --session` rejects them, so only top-level sessions are listed.
- **Permissions auto-approved by Crush**: `crush run` auto-approves that session; the adapter adds no flags and does not change Crush's policy.
- **Provider detection is read-only inference**: `crushrc` is not executed, so its result is a hint; Crush itself remains the authority.
- **CLI fallback may migrate**: `crush session list` opens the database through Crush, which may apply Crush's own migrations after an upgrade; the read-only direct path does not, and scanning prefers it.

## Layout

```text
agent-adapter.json          platform type, capability, maturity, session binding
rabi.plugin.json            plugin manifest (manager / gateway / web entries)
route-config.json           Route fields and runtime environment projection
manager.mjs / gateway.mjs   host entries (scan contract / delivery operations)
runtime.build.json          gateway-side build entry
manager-runtime.build.json  manager-side build entry + scan worker
src/crushPaths.ts           Crush config/data/project path resolution (Windows findings)
src/crushSessions.ts        read-only session database reader and session resolution
src/crushCli.ts             delivery, argv, failure classification, state file
src/crushDiscovery.ts       install/version/provider/project/session scan
src/agentAdapters/*         manager-side scan worker and operation registration
web/*                       RibiWebGUI card, scan query and translations
```
