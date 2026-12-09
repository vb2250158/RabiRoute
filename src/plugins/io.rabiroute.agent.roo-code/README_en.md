# Roo Code Agent Adapter

English · [简体中文](README.md)

Delivers RabiRoute messages into one real **Roo Code** run. Roo Code is the VS Code
extension `RooVeterinaryInc.roo-cline` (a fork of Cline) and it also ships an official CLI
inside its repository (package `@roo-code/cli`, executable `roo`). This package uses the
CLI as its only programmable path; the extension is a view entry only.

## Maturity: `experimental`

| Verified behaviour | How |
| --- | --- |
| Install detection | Route value / `ROO_BIN` / installer paths (`~/.roo/cli/bin/roo`, `~/.local/bin/roo`) / PATH, confirmed with `roo --help` identity |
| VS Code extension detection | Scans `.vscode`, `.cursor`, `.windsurf`, … extension and `globalStorage` task trees, and reads `roo-cline.customStoragePath` |
| List sessions | `roo list sessions --format json -w <workspace>` → real `{workspace, sessions:[{id,task,ts}]}` |
| Resume session | `roo --print --output-format stream-json --stdin-prompt-stream --session-id <uuid> -w <workspace>` + NDJSON `message` |
| Deliver (create) | `roo --print --output-format json --prompt-file <path> --create-with-session-id <uuid> -w <workspace>` |
| Degrade | Without a CLI, `runtimeMaturity` drops to `stub`, no session picker is rendered, and the reason is shown |

**Not verified** (so not `verified`): this machine has no Roo Code CLI, no extension and no
provider key, and upstream publishes **no Windows build**, so the chain above is validated
only against the official CLI contract and unit tests — no end-to-end
"scan → deliver → read back" smoke test has run. Confirm the "Verify" section on macOS/Linux.

## Real capability boundary (checked online, 2026-12-09)

Do **not** assume it is isomorphic with Cline:

1. **There is an official CLI**: `apps/cli` package `@roo-code/cli`, `bin: {roo: dist/index.js}`,
   `version: 0.1.17`, but `"private": true` — **it is not published to npm**, so only the official
   `install.sh` can install it. Source:
   [apps/cli/package.json](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/package.json).
2. **The installer supports macOS arm64 and Linux only and refuses Windows**: it errors out on
   `mingw*/msys*/cygwin*` with `Windows is not supported by this installer`; it installs into
   `~/.roo/cli` and symlinks `~/.local/bin/roo`; it requires Node.js 20+. Source:
   [apps/cli/install.sh](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/install.sh).
3. **Only three platform assets are published**: every `cli-v*` release (32 of them up to
   2026-03-04, latest `cli-v0.1.17`) ships `roo-cli-darwin-arm64`, `roo-cli-linux-arm64` and
   `roo-cli-linux-x64` — no win32 asset. Source:
   [releases](https://github.com/RooCodeInc/Roo-Code/releases).
4. **Headless entry is `--print`** with `--output-format text|json|stream-json`; programmatic
   multi-turn uses `--stdin-prompt-stream` (requires `--print` **and** `--output-format
   stream-json`, and stdin must be a pipe). NDJSON commands: `start` / `message` / `cancel` /
   `ping` / `shutdown`, with a per-request `taskId` on `start`. Source:
   [apps/cli/README.md](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/README.md),
   [stdin-stream.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/stdin-stream.ts).
5. **Resume is `--session-id <uuid>`; `-c/--continue` reopens the newest task in the workspace.**
   Neither may be combined with a prompt or `--prompt-file` (`cannot use prompt or --prompt-file
   with --session-id/--continue`) — that form is TUI only. Pushing new content into an existing
   task therefore only works through the stdin-stream `message` command. Source:
   [run.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/run.ts).
6. **Session listing is workspace-scoped**: `roo list sessions --format json -w <ws>` prints
   `{workspace, sessions}` with `id`/`task`/`ts`/`workspace`/`mode`/`status`; the CLI's own
   `resolveWorkspaceResumeSessionId` also rejects a session outside that workspace with
   `Session not found in current workspace`. Source:
   [task-history/index.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/task-history/index.ts),
   [packages/core task-history](https://github.com/RooCodeInc/Roo-Code/blob/main/packages/core/src/task-history/index.ts).
7. **Two different task stores**:
   - CLI store: `~/.vscode-mock/global-storage/tasks/<taskId>/` (`_index.json` +
     `history_item.json`); CLI config dir `~/.roo` (`cli-settings.json`, `cli-history.json`).
   - Editor extension store:
     `%APPDATA%\Code\User\globalStorage\rooveterinaryinc.roo-cline\tasks\` (same idea for other
     editors), overridable with the `roo-cline.customStoragePath` setting. Source:
     [src/utils/storage.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/src/utils/storage.ts).
   This package treats **only the CLI store** as a session source; extension tasks are counted,
   never injected into and never listed as sessions.
8. **Auth is API keys only, no interactive login**: the CLI reads provider env vars
   (`anthropic`→`ANTHROPIC_API_KEY`, `openai-native`→`OPENAI_API_KEY`, `gemini`→`GOOGLE_API_KEY`,
   `openrouter`→`OPENROUTER_API_KEY`, `vercel-ai-gateway`→`VERCEL_AI_GATEWAY_API_KEY`), defaults to
   `openrouter`, and `~/.roo/cli-settings.json` stores provider/model/mode preferences only —
   **no key**. Source:
   [lib/utils/provider.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/utils/provider.ts),
   [types/types.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/types/types.ts).
9. **No local HTTP/WS prompt endpoint, and it is not an MCP server**: `packages/ipc` is an internal
   node-ipc socket used by the extension host, and Roo Code is an MCP **client** (it connects out to
   configured MCP servers). Source:
   [packages/ipc/src/ipc-server.ts](https://github.com/RooCodeInc/Roo-Code/blob/main/packages/ipc/src/ipc-server.ts),
   [MCP overview](https://github.com/RooCodeInc/Roo-Code/blob/main/apps/docs/docs/features/mcp/overview.md).
10. **Name trap**: npm's unrelated `roo-cli` (roo.land database tooling) also installs a `roo` bin.
    This adapter runs `roo --help` and requires the "Roo Code CLI" banner before accepting a binary.

## Differences from and similarities with Cline

Shared shape: extension + official CLI; the extension is view-only and its
`globalStorage/<ext>/tasks` tree is a different store from the CLI sessions; one child process per
delivery with no daemon; provider credentials plus `--mode`/`--model`/`--provider` and extra argv.

**What cannot be copied from a Cline configuration:**

| Dimension | Cline | Roo Code |
| --- | --- | --- |
| Install | npm global `cline` (`npm install -g cline`) | official `install.sh` (`~/.roo/cli`); `@roo-code/cli` is `private` and absent from npm |
| Platforms | Windows/macOS/Linux | darwin-arm64 / linux-arm64 / linux-x64 only; installer rejects Windows |
| Workspace flag | `--cwd <path>` | `-w/--workspace <path>` |
| Resume flag | `--id <session-id>` (prompt allowed) | `--session-id <uuid>` (**no** prompt); new content needs stdin-stream |
| List sessions | `cline history --json --limit N` (global) | `roo list sessions --format json -w <ws>` (**per workspace**, no global list) |
| Session id shape | any sessionId string | must be a UUID (validated by the CLI first) |
| Credentials | CLI-owned `settings/providers.json` + `cline auth` | provider env vars or `--api-key`; no login subcommand |
| CLI task store | `~/.cline/data/db/sessions.db` | `~/.vscode-mock/global-storage/tasks/` |

Conclusion: the approach and the review flow carry over; the CLI flags, session identity rules and
credential handling do not.

## Machine check for this delivery

| Check | Result |
| --- | --- |
| `Get-Command roo` | none |
| `~/.roo`, `~/.roo/cli`, `~/.vscode-mock` | absent |
| `%APPDATA%\Code\User\globalStorage\rooveterinaryinc.roo-cline` and `tasks` | absent |
| `RooVeterinaryInc.roo-cline-*` in `.vscode`/`.vscode-insiders`/`.cursor`/`.windsurf` extension dirs | none |
| Node.js | v24.22.3 (above the CLI's 20+) |
| Platform | win32/x64 → **no official CLI build** |

So a local scan reports `installed=false`, `runtimeMaturity=stub`,
`blocker.kind=platform-unsupported`, and keeps the "open the editor" handoff action while never
claiming delivery works.

## Route fields (`roo*`)

| Field | Env var | Meaning |
| --- | --- | --- |
| `rooBin` | `ROO_BIN` | CLI path; empty falls back to `ROO_BIN`, installer dirs, then PATH |
| `rooCwd` | `ROO_CWD` | Workspace for `-w`; also decides session membership |
| `rooSessionId` | `ROO_SESSION_ID` | Saved task UUID |
| `rooSessionName` | `ROO_SESSION_NAME` | Used for name + workspace lookup when no id is stored |
| `rooProvider` | `ROO_PROVIDER` | Defaults to `openrouter`, matching the CLI |
| `rooModel` | `ROO_MODEL` | Optional; empty uses the CLI default model |
| `rooMode` | `ROO_MODE` | Optional, e.g. `architect` |
| `rooArgs` | `ROO_ARGS` | JSON string array appended verbatim |
| `rooRequireApproval` | `ROO_REQUIRE_APPROVAL` | Adds `--require-approval` (approval cannot be answered without a TTY; default off) |

This package deliberately exposes **no API key field**: keys come from the Manager process
environment so they never appear in a command line.

## Delivery semantics

One message = one `roo` child process. Message text never enters argv:

- Create: the prompt is written to `data/route/<route>/roo-code-prompts/<id>.txt` and passed with
  `--prompt-file`, plus `--create-with-session-id <fresh UUID>` so the next delivery can continue
  exactly that task.
- Resume: the prompt is written to stdin as `{"command":"message",…}` while `--session-id <uuid>`
  names the target; `shutdown` is not sent because the CLI cancels a running task on shutdown.
- Target order: a live UUID in this workspace resumes; an unreadable listing still resumes a saved
  id (never a silent create); a dead id falls back to name + workspace with newest-wins and an
  explicit tie error; only zero matches create. A saved value that is not a UUID fails with an
  actionable error instead of guessing.

Failure classes (same in the scan's `rooCode.failures` and at runtime): `not-installed`,
`platform-unsupported`, `no-api-key`, `extension-bundle-missing`, `workspace-missing`,
`session-not-found`, `timeout`, `exec-failed`.

## Verify

```powershell
cd src/plugins/io.rabiroute.agent.roo-code
node ..\..\..\..\node_modules\typescript\bin\tsc -p tsconfig.typecheck.json
node --import tsx --test "src/**/*.test.ts"
```

With the CLI installed on macOS/Linux, confirm in order:

1. `roo --help` shows the "Roo Code CLI" banner and the scan says the CLI identity is confirmed.
2. `roo list sessions --format json -w <your project>` matches the card's session list.
3. Deliver one message → the task appears in Roo Code and the state file records
   `sessionReason: "created"` with the new UUID.
4. Deliver a second message → it lands in the same task (`sessionReason: "id"`) without creating one.
5. Point the workspace at another project and deliver → an actionable `session-not-found` error, not
   a silent create.

Only after steps 1–4 really pass can this package be raised to `verified`.

## Gaps

- No Roo Code Cloud or local API integration: upstream documents no local prompt endpoint and this
  package does not invent one.
- Extension tasks cannot be injected: there is no headless entry and the store differs from the CLI's.
- Resume delivery depends on the CLI restoring the resumed task into a waiting state; when the model
  raises a follow-up question the CLI exits with an error after stdin EOF, which this adapter reports
  as a retryable failure.
