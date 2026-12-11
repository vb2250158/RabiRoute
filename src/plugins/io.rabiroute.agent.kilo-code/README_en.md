# Kilo Code Agent Adapter

English · [简体中文](README.md)

Hands RabiRoute messages to one real **Kilo Code** execution. Kilo Code ships as the
VS Code / JetBrains extension `kilocode.kilo-code` and as an official CLI:

- npm package `@kilocode/cli` (MIT, repository
  [Kilo-Org/kilocode](https://github.com/Kilo-Org/kilocode)), exposing both `kilo` and
  `kilocode` binaries;
- the npm package is a thin launcher; the native binary lives in
  `@kilocode/cli-<platform>-<arch>` and `KILO_BIN_PATH` can override the target.

This package only uses the CLI path.

## Maturity: `experimental`

| Verified and implemented | Basis |
| --- | --- |
| Install detection | Route path → `KILO_BIN` → npm global (`kilo.cmd` / `kilocode.cmd` / `node_modules/@kilocode/cli/bin/kilo`) → PATH `kilo`/`kilocode`, then `kilo --version` |
| Extension detection | `kilocode.kilo-code-*` under `.vscode`, `.cursor`, `.windsurf`, … plus `globalStorage/kilocode.kilo-code` |
| List sessions | `kilo session list --format json --all -n 200` with real rows |
| Resume | `kilo run --format json --session <sessionID>` |
| Create | `kilo run --format json --title <saved name>` (no `--session`) |
| Deliver | one `kilo run` child process, `--format json` NDJSON events, receipt + state |
| Auth state | provider names from `<data>/auth.json` (values are never read) |
| Degrade | without the CLI the runtime capability drops to `stub`, no session dropdown, only "Open IDE" |

**Not verified** (hence not `verified`): this machine has no `kilo`/`kilocode`
executable, no `~/.kilocode`, no `%LOCALAPPDATA%\kilo` and no Kilo Code extension, so the
chain is proven by the official CLI contract plus 58 unit tests, not by a real
scan → deliver → read-back smoke test. Run the checks in "Verification" after installing
the CLI before upgrading the level.

## Verified contract (2026-12-09)

### 1. Is there an official CLI?

Yes. npm **`@kilocode/cli`**, currently **7.8.40** (published 2026-11-27), MIT, repository
`Kilo-Org/kilocode`, `bin` = `{"kilo":"./bin/kilo","kilocode":"./bin/kilo"}`.
<https://www.npmjs.com/package/@kilocode/cli>. Install with
`npm install -g @kilocode/cli`, `brew install Kilo-Org/tap/kilo`, or a prebuilt binary from
GitHub Releases.

On Windows `bin/kilo` is a Node launcher (`kilo.cmd` shim) that picks
`@kilocode/cli-windows-x64` / `-windows-arm64` (or the `-baseline` build without AVX2).

**Beware**: a different npm package named `kilocode` (1.2.0, ISC, no `bin`, no
repository) is unrelated to this product.

### 2. Headless / local API / MCP?

Headless, yes; real local interfaces, yes — but only the first one is a delivery path.

- **Headless**: `kilo run --format json` streams NDJSON
  (`{type,timestamp,sessionID,...}` with `tool_use`/`step_start`/`step_finish`/`text`/
  `reasoning`/`error`). Non-TTY stdin is consumed as the prompt.
- **Hard constraint**: a headless run **without `--auto` auto-rejects permission asks** and
  then fails with `pass --auto for autonomous use`. This package therefore passes `--auto`
  by default (see below).
- **Local API**: `kilo serve` starts an HTTP + SSE server (`--port`, `--hostname 127.0.0.1`,
  `KILO_SERVER_PASSWORD` basic auth) and `kilo run --attach <url>` can drive it; a JS SDK
  lives in `packages/sdk`. `kilo acp` is the editor ACP server. Both are real interfaces, but
  driving them would make RabiRoute own a long-lived server and a second runtime, so this
  adapter deliberately does not use them.
- **MCP**: `kilo mcp add/list/auth/logout/debug`. Kilo is an MCP **client** (Kilo → external
  tools), never an inbound message entry.
- Other commands: `kilo session list/delete`, `kilo export <sessionID> [--sanitize]`,
  `kilo db path` / `kilo db "<sql>" --format json`, `kilo models`, `kilo auth` (alias of
  `providers`).

### 3. Where do sessions live?

- Data directory (`xdg-basedir`, app name `kilo`, **no Windows special case**):
  `$XDG_DATA_HOME/kilo`, else `~/.local/share/kilo`. Config
  `$XDG_CONFIG_HOME/kilo` or `KILO_CONFIG_DIR`; cache `$XDG_CACHE_HOME/kilo`; log
  `<data>/log`.
- Session database: `<data>/kilo.db` for latest/beta/prod, `<data>/kilo-<channel>.db` for dev
  channels, `KILO_DB` overrides it, `KILO_DISABLE_CHANNEL_DB=true` pins `kilo.db`. The
  authoritative path comes from `kilo db path`.
- Credentials: `<data>/auth.json` (0600), one `{type: "oauth"|"api"|"wellknown", ...}` entry
  per provider. The Kilo account (Kilo credits / Kilo Pass) credential is **not** in that
  file, so this adapter never claims to read an account balance.
- Editor extension: `kilocode.kilo-code`. Its `globalStorage` exists, but the extension runs
  the same bundled CLI (`serve --port 0` with `KILO_DISABLE_CHANNEL_DB=true`), so the IDE and
  the CLI **share one `kilo.db` and one `auth.json`**.

### 4. Authentication

Both:

- **Provider API key / OAuth**: `kilo auth login` (alias `kilo providers login`, with
  `-p/--provider` and `-m/--method` to skip prompts); credentials land in `auth.json`.
  `kilo auth list` and `kilo auth logout` also exist.
- **Kilo account (credits)**: the npm README states "API keys optional — bring your own keys
  or use Kilo credits", with Kilo Pass on the pricing page. Account credentials use Kilo's own
  credential store (SQLite), not `auth.json`.

## Comparison with Cline

Kilo Code's editor extension descends from the Cline lineage, but its **CLI is an opencode
fork**, so the contracts are not the same. This package verified them independently:

| Dimension | Cline (existing package) | Kilo Code (this package) |
| --- | --- | --- |
| CLI package | `cline` | `@kilocode/cli` (bin `kilo` / `kilocode`) |
| CLI origin | own CLI | opencode fork (`packages/opencode`) |
| One-shot | `cline --json "<prompt>"` (prompt may ride in argv) | `kilo run --format json`, prompt on stdin here |
| Working directory | `--cwd` | child `cwd` (`--dir` is equivalent; not used here) |
| List sessions | `cline history --json --limit N` | `kilo session list --format json --all -n N` |
| Resume | `--id <session-id>` | `--session <session-id>` |
| Unknown session id | resolved by the adapter first | the CLI exits 1 with "Session not found", so it **must** be resolved first |
| Permission default | one-shot auto-approves tools | headless **auto-rejects**, needs explicit `--auto` |
| Session storage | CLI `~/.cline/data` vs extension `globalStorage/.../tasks`: **two stores** | the extension and the CLI **share** one `kilo.db` + `auth.json` |
| Local service | `cline hub dashboard` (8787, browser panel) | `kilo serve` (HTTP+SSE, SDK, `KILO_SERVER_PASSWORD`) |
| Editor protocol | `--acp` | `kilo acp` |
| Session title | `metadata.title` reveals a user-chosen name | no such flag; the title comes from the first prompt (`--title` can set it) |

Shared: the CLI's one-shot run is the only programmable delivery entry; the extension is a
view entry; authentication is provider credentials plus an optional account balance.

## Real boundaries (what this adapter does not do)

1. **No IDE panel injection.** The extension runs its own `serve` process. `kilo run` writes to
   the shared `kilo.db`, so the session shows up in IDE history, but the message does not
   stream into an open panel and it is not the same live owner.
2. **No `kilo serve` / `kilo acp` delivery**: that would require RabiRoute to own a long-lived
   server and a second runtime.
3. **No MCP as a message entry**: MCP is Kilo calling out to tools.
4. **No Cline / Roo Code fallback**: they are separate products; write a separate adapter.
5. **No direct SQLite reads, no user-level environment/registry writes, no automatic installs.**
   Sessions are read only through `kilo session list`; the database path is diagnostics only.
6. **No guessing the dev-channel database name**: `<data>/kilo-<channel>.db` cannot be derived
   without running the CLI, so the card says so and points at `kilo db path`.

## Owner and lifecycle

| Object | Owner / starter | RabiRoute may | Must not |
| --- | --- | --- | --- |
| Kilo Code CLI | installed by the user, started per delivery | spawn one `kilo run` per delivery, kill the process tree on timeout | run a daemon, take over `kilo serve` |
| Kilo Code extension | started by the user | read extension folders, open the editor on demand | start/stop the IDE, inject into the panel |
| Session (`kilo.db`) | persistent truth shared by CLI and IDE | read `kilo session list`, resume by id | read/write SQLite directly, invent sessions |
| One run (turn) | that `kilo run` process | let the CLI be the only executor | run two turns of one session concurrently (serialized here) |

Stopping RabiRoute does not affect Kilo Code; stopping Kilo Code leaves Manager running and
the card reports `Not installed` with copyable install commands.

## First success path

1. Install: `npm install -g @kilocode/cli`, confirm `kilo --version`.
2. Log in: `kilo auth login` (OAuth or API key), or use Kilo credits with a Kilo account.
3. Click "Scan again" on the Kilo Code agent card; the CLI chip turns into "installed".
4. Set the working directory (used when creating a session). Pick an existing session to resume.
5. Save the Route and deliver. Receipts and state land in the Route `dataDir`.

## Session binding rules

- The saved value is the **full `sessionID`** from `kilo session list --format json`; the
  dropdown shows `title`, falling back to the id when the title is empty.
- A saved id is matched exactly and resumed with `--session`; name, title and directory can
  never invalidate a live id.
- Without a saved ID, look up "saved name + workspace", taking the newest `updated`; a tie in the
  newest timestamp asks for the full id instead of picking by array order.
- With no saved ID and no name match, create a session using the saved name as `--title`.
  Read the created ID from this run's JSON events. If the ID is missing, ask the user to check the result.
- Typing a new name clears the stale id first.
- Scanning, refreshing status and typing never create sessions; creation happens only at the
  real delivery commit point.
- **A resumed run uses the session's own `directory`** (CLI behaviour). When it differs from
  the configured workspace the card and state report `sessionLookup: degraded` instead of
  silently switching sessions.

## About `--auto`

A headless `kilo run` auto-rejects permission asks and fails. Therefore:

- `kiloAutoApprove` defaults to `true` (passes `--auto`);
- turning it off leaves only turns that need no tool approval, and failures report
  `permission-required` with the CLI's own wording;
- it is a visible, editable Route field, not a hidden default.

## Route fields

| Field | Environment | Meaning |
| --- | --- | --- |
| `kiloBin` | `KILO_BIN` | CLI path; empty means npm global and PATH |
| `kiloCwd` | `KILO_CWD` | working directory, checked before delivery, used when creating |
| `kiloSessionId` | `KILO_SESSION_ID` | full session id (`--session`) |
| `kiloSessionName` | `KILO_SESSION_NAME` | looked up by name + workspace when no id; becomes the new title |
| `kiloModel` | `KILO_MODEL` | `--model provider/model` |
| `kiloAgent` | `KILO_AGENT` | `--agent` |
| `kiloAutoApprove` | `KILO_AUTO_APPROVE` | whether to pass `--auto`, default `true` |
| `kiloArgs` | `KILO_ARGS` | extra argv as a JSON string array |

**There is no `kiloDataDir` route field**: Kilo Code does not read `KILO_DATA_DIR`, and the
delivery child inherits the Manager's environment. The data directory is therefore decided by
`XDG_DATA_HOME` (and `KILO_DB`) alone, so scanning and delivering always see the same store.
The "data directory / session database / credential file" rows on the card are read-only
diagnostics; `kilo db path` is authoritative.

## Failure classes and next steps

| Symptom | Meaning | Next step |
| --- | --- | --- |
| `Kilo Code CLI not detected` | Route, `KILO_BIN`, npm global and PATH all missed | `npm install -g @kilocode/cli`, then rescan |
| `Credentials unconfirmed` | no non-empty provider credential in `auth.json` | `kilo auth login`, or use Kilo credits |
| `Only the editor extension was found` | extension without CLI; it receives no messages | install the CLI, or treat it as view-only |
| `Failed to read the Kilo Code session list` | non-zero exit or non-array output | run the copyable session command manually |
| `working directory does not exist` | the configured folder is gone | pick the directory again |
| `permission-required` | headless rejected a permission ask | enable auto-approve (`--auto`) |
| `session-not-found` | the CLI cannot find that id | rescan and pick a session; do not type ids |
| `auth-required` | invalid/missing provider credential | `kilo auth login` |
| `no-output` | the run ended without an assistant message | change model/agent, or read the receipt |
| `timeout` | terminated after the timeout | retry with the saved prompt file, or tune `kiloArgs` |

## Verification

```powershell
# package typecheck
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.kilo-code/tsconfig.typecheck.json

# package tests (four environment branches, parsing, resolver, delivery, control operations)
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.kilo-code/src/**/*.test.ts"
```

Real smoke test once the CLI is installed:

```powershell
kilo --version
kilo auth list
kilo session list --format json --all -n 5
kilo run --format json --auto "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK." < prompt.txt
# reuse the sessionID from that event stream and confirm it is the same session
kilo run --format json --auto --session <session-id> < prompt.txt
```

## Files

- `agent-adapter.json` / `rabi.plugin.json` / `package.json` / `route-config.json`
- `src/kiloDiscovery.ts`: install/extension/auth/path/capability derivation (pure, testable)
- `src/kiloSessions.ts`: `kilo session list` parsing, scan mapping, session resolver
- `src/kiloCli.ts`: exec plan, child process, NDJSON events, receipts, state
- `src/kiloDelivery.ts`: the single delivery orchestration (P0 resolver)
- `src/agentAdapters/`: scan and management entry points
- `src/manager/`: status and "open IDE" control operations
- `web/`: agent card, translations, icon and source record
