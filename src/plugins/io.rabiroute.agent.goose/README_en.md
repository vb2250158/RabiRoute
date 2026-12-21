# goose Agent Adapter

English · [简体中文](README.md)

Delivers RabiRoute messages into one real **goose** turn. goose is the open-source local AI agent
(Rust CLI + desktop app) from the [Agentic AI Foundation](https://aaif.io/), hosted at
[aaif-goose/goose](https://github.com/aaif-goose/goose) (the former `block/goose` moved there).
This package uses only the official CLI surface.

## Maturity: `experimental`

| Verified | How |
| --- | --- |
| Install detection | Route path / `RABIROUTE_GOOSE_BIN` / installer default directory / PATH, then `goose --version` |
| Configuration detection | Reads goose's own `config.yaml`: `active_provider` plus `providers.<name>.model` |
| Credential state | Only checks whether provider credential **environment variables exist**; values are never read |
| Session listing | `goose session list --format json` (official), read-only SQLite fallback |
| Session resume | `goose run --resume --session-id <id> -i -` |
| Session create | `goose run -n <name> -i -`, then binds the ID goose wrote back |
| Failure classes | not installed / provider or credential missing / session missing / directory missing / raw CLI text / timeout |
| No user-state writes | No registry, no user environment variables, no `config.yaml`, no database writes |

**Not yet verified** (therefore not `verified`): goose is not installed on this machine
(`Get-Command goose` empty, no `~/.config/goose`, no `%APPDATA%\Block\goose`). The chain above was
validated against the official contract, the upstream sources and unit tests only — the real
"scan → deliver → read back" smoke test is still outstanding. Run the [verification](#verification)
steps once goose is installed.

## Official contract checked online

Checked 2026-12-09 against the documentation site and the repository sources:

1. **Install and executable name**
   - Windows CLI (PowerShell):
     `Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"; .\download_cli.ps1`
     writes `%USERPROFILE%\.local\bin\goose.exe` (override with `GOOSE_BIN_DIR`) plus the side-by-side DLLs.
   - macOS/Linux CLI:
     `curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash`
   - macOS desktop: `brew install --cask block-goose`; macOS CLI: `brew install block-goose-cli`.
   - Executable name: `goose`.
   - https://goose-docs.ai/docs/getting-started/installation
2. **Non-interactive runs**
   - `goose run -t "<text>"`, `goose run -i <file>`, `goose run -i -` (stdin), `goose run --no-session`.
   - `--output-format text|json|stream-json` (default `text`); `-q/--quiet` prints only the model response.
   - `--provider` / `--model` override the provider and model for that run.
   - Session addressing: `-n/--name`, `-r/--resume`, `--session-id`, `--path` are mutually exclusive, and
     **`--session-id` must be used together with `--resume`**; otherwise the CLI fails with
     `Cannot use --session-id without --resume`.
   - A newly created session takes its `working_dir` from the process current directory.
   - https://goose-docs.ai/docs/guides/running-tasks
   - https://goose-docs.ai/docs/guides/goose-cli-commands
3. **Sessions**
   - List: `goose session list [--format json] [--limit N] [--ascending] [-w <dir>]`; the JSON output is a
     `Session[]` with `id`, `name`, `user_set_name`, `working_dir`, `created_at`, `updated_at`, `last_message_at`.
   - Interactive resume: `goose session --resume --session-id <id>`.
   - Storage: **since 1.10.0 goose uses SQLite `sessions.db`** instead of individual `.jsonl` files.
     Path: `<data dir>/sessions/sessions.db`, or `<root>/data/sessions/sessions.db` under `GOOSE_PATH_ROOT`.
   - https://goose-docs.ai/docs/guides/goose-cli-commands (Session Storage Migration)
   - Data-directory implementation: `crates/goose/src/config/paths.rs`
4. **Configuration and providers**
   - Config file: macOS/Linux `~/.config/goose/config.yaml`; **Windows `%APPDATA%\Block\goose\config\config.yaml`**.
   - Content: `active_provider` plus `providers.<name>.{enabled,model,configured}`; legacy flat
     `GOOSE_PROVIDER` / `GOOSE_MODEL` keys are still read and migrated.
   - `GOOSE_PROVIDER` / `GOOSE_MODEL` environment variables override the file for that process.
   - The same directory holds `permission.yaml`, `secrets.yaml` (file-based secret storage) and
     `permissions/tool_permissions.json`.
   - `GOOSE_PATH_ROOT` (absolute) relocates config/data/state.
   - https://goose-docs.ai/docs/guides/config-files
   - https://goose-docs.ai/docs/guides/environment-variables
5. **Local service modes**
   - `goose acp`: Agent Client Protocol server over stdio (used by Zed-style clients; goose Desktop talks
     to its backend this way).
   - `goose serve`: ACP over HTTP/WebSocket on `127.0.0.1:3284`; requires `GOOSE_SERVER__SECRET_KEY` unless
     `--dangerously-unauthenticated` is passed.
   - `goose term init/run`: terminal-integrated sessions. `goose info`: version, config location, session
     storage and logs.
   - There is no `goose web` subcommand.

**Explicitly out of scope**: this adapter does not install goose, does not run `goose configure`, does not
write goose's `config.yaml`/`secrets.yaml`/database, does not touch user-level environment variables or the
registry, and never uses `goose acp`/`goose serve` as a delivery channel.

## Local facts (measured)

```text
Get-Command goose                     -> none (not installed)
$env:USERPROFILE\.local\bin\goose.exe -> missing
~/.config/goose                       -> missing
%APPDATA%\Block\goose                 -> missing
node --version                        -> v24.22.3 (node:sqlite available for read-only session reads)
```

## Capability boundaries

- **One real message path**: the local goose CLI only. No second runtime, no fallback transport.
- **Session identity**: the Route stores the full opaque `sessionId`. A saved ID is always resumed with
  `--resume --session-id`; a changed display name or a different workspace never redirects the message.
- **Execution directory**: the session's own `working_dir` wins. A Route directory is used for filtering and
  as a fallback; a mismatch is reported as `sessionLookup: degraded` in the state and on the card.
- **Read-only session store**: `node:sqlite` is opened with `readOnly: true` and only `SELECT` runs against it.
  The official CLI listing is preferred; the store is the fallback and any CLI error is reported verbatim.
- **Tools and permissions**: tool capability comes from goose's own extensions. The adapter never rewrites
  `permission.yaml`. `GOOSE_MODE` is passed as a child-process variable only when the Route explicitly sets it.
- **Credentials**: never read, stored or logged. Only provider credential variable *presence* is reported.

## First success path

1. Install the goose CLI and confirm `goose --version` prints a version.
2. Run `goose configure` once and pick a provider and model.
3. Create and use one session in goose (`goose session -n my-project`) so `sessions.db` gets a row.
4. In Rabi's Agent settings add `goose` and press refresh: you should see
   "installed + version + configured + N sessions" and a session list showing `name · last time · directory`.
5. Select a session, save, then send a real message from QQ/Webhook and confirm the same goose session gained a turn.

## Route fields

| Route field | Environment variable | Purpose |
| --- | --- | --- |
| `gooseSessionId` | `RABIROUTE_GOOSE_SESSION_ID` | Full session ID (identity) |
| `gooseSessionName` | `RABIROUTE_GOOSE_SESSION_NAME` | Display name / new-session name |
| `gooseCwd` | `RABIROUTE_GOOSE_CWD` | Execution directory (session `working_dir` wins) |
| `gooseBin` | `RABIROUTE_GOOSE_BIN` | goose executable path |
| `gooseProvider` | `RABIROUTE_GOOSE_PROVIDER` | `goose run --provider` |
| `gooseModel` | `RABIROUTE_GOOSE_MODEL` | `goose run --model` |
| `gooseMode` | `RABIROUTE_GOOSE_MODE` | Process-level `GOOSE_MODE` (empty keeps goose's own setting) |
| `gooseTimeoutMs` | `RABIROUTE_GOOSE_TIMEOUT_MS` | Delivery timeout, default 900000ms |

`RABIROUTE_GOOSE_*` is used instead of `GOOSE_*` so the adapter's projection can never be confused with goose's
own environment contract.

## Delivery commands

```powershell
"<rendered message>" | goose run --resume --session-id 20251201_1 --output-format json -i -
"<rendered message>" | goose run -n "Rabi Session" --output-format json -i -
```

The prompt travels on stdin, never in argv. A copy is written to `<dataDir>/goose-prompts/<ts>-<rand>.txt`
and recorded in the state file.

## State and diagnostics

State file: `<Rabi dataDir>/goose-agent-state.json` (atomic write, `0600`) with `bound`, `monitorThreadId`,
`monitorProjectPath`, `sessionMode`, `sessionLookup`, `notificationCount`, `lastNotificationAt`,
`lastNotificationError`, `lastNotificationErrorCode`, `lastReplyPreview`, `lastStatus`, `lastTotalTokens`,
`lastExitCode`, `lastPromptPath` and `statePath`.

Failure codes: `GOOSE_CLI_MISSING`, `GOOSE_SESSION_REQUIRED`, `GOOSE_SESSION_NOT_FOUND`,
`GOOSE_WORKDIR_MISSING`, `GOOSE_AUTH_REQUIRED`, `GOOSE_CONFIG_INVALID`, `GOOSE_TIMEOUT`,
`GOOSE_OUTPUT_UNREADABLE`, `GOOSE_STATE_UNAVAILABLE`.

## Unconfirmed points (recheck against your installed version)

1. **Real output shape**: `{ messages, metadata }` with `metadata.{status,total_tokens,cost_usd}` comes from
   `JsonOutput` in `crates/goose-cli/src/session/mod.rs`; it was not executed here. Unparsable output is kept
   as a preview and never treated as success.
2. **`goose session list --format json` field names** are inferred from serde (`id/name/user_set_name/working_dir`).
   The parser also accepts `session_id`, `cwd`, `updatedAt` variants and counts dropped rows.
3. **Windows data directory**: `%APPDATA%\Block\goose\data\sessions\sessions.db` follows from `paths.rs`
   (`DirType::Data => <root>/data`) plus the documented Windows config location. The scan probes several
   candidates and reports the one it actually found; trust `sessionsDb` from the scan over this document.
4. **Whether desktop and CLI share one store**: they live under the same `Block/goose` application directory,
   which makes sharing likely, but it was not measured here.
5. **Post-create ID read-back**: `goose run --output-format json` returns no session ID, so the adapter reads it
   back by exact name with a bounded retry. When the store is unreadable the ID stays empty (`bound:false`);
   no ID is invented.
6. **`-i -` with `--resume`**: clap declares no conflict between `InputOptions` and `Identifier`. If a release
   rejects the combination, delivery fails as `GOOSE_CLI_ERROR` with the CLI text.
7. **Keyring**: goose reads credentials from the system keyring by default. For unattended delivery the official
   guidance is `GOOSE_DISABLE_KEYRING=1` plus credential environment variables; this adapter does not set that
   for you and only warns about it.

## Verification

```powershell
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.goose/tsconfig.typecheck.json
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.goose/src/**/*.test.ts"
```

Manual acceptance once goose is installed: scan shows real install/version/provider/sessions; a selected
session receives two consecutive real messages without creating a new session; a create-mode delivery reports
the ID goose assigned; wrong CLI path, missing directory and missing provider each yield the matching actionable
code with the CLI's own text; goose still runs with RabiRoute stopped, and Manager still starts with goose absent.

## Upgrade and rollback

- The `sessions.db` schema and `goose run` flags are version-sensitive contracts. Re-run the verification section
  after a goose upgrade.
- A failed store read is reported (`sqliteError` + card warnings) instead of guessed.
- Disabling this package leaves goose's sessions and configuration untouched.

Session refresh checks the configured executable, installation directories and PATH in order. It examines up to four paths at a time, checking duplicate paths once. An unavailable explicit executable remains selected and is reported as missing. Cancelling stops new checks.
