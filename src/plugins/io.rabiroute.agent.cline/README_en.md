# Cline Agent Adapter

English · [简体中文](README.md)

Delivers RabiRoute messages into one real **Cline** run. Cline is the VS Code
extension `saoudrizwan.claude-dev`, and it also ships an official standalone CLI
(`cline`, Apache-2.0, repository [cline/cline](https://github.com/cline/cline)).
This package uses the CLI as its only programmable path.

## Maturity: `experimental`

| Verified | How |
| --- | --- |
| Install detection | Route path / `CLINE_BIN` / npm global / PATH, then `cline -V` |
| VS Code extension detection | `.vscode`, `.cursor`, `.windsurf`, … extension folders plus `globalStorage` task folders |
| Session listing | `cline history --json --limit N`, parsed as real `SessionHistoryRecord[]` |
| Session continuation | `cline --id <session-id> --cwd <workspace> "<prompt>"` |
| Delivery | One `cline` child process, `--json` NDJSON, receipt and state written back |
| Degradation | With no CLI every capability drops to `stub` and no session picker is rendered |

**Not verified**: this machine has no Cline CLI installed and no usable credential,
so the chain above is backed by the official CLI contract plus unit tests, not by a
real scan → deliver → read-back smoke test. Confirm it yourself with the
"Verify" section once the CLI is installed.

## Real capability boundaries

Network findings (checked 2026-12-09):

1. **An official CLI exists.** npm package `cline` v3.0.76, `bin: cline`,
   Apache-2.0, repository `cline/cline`, maintainers on the `@cline.bot` domain.
   Install with `npm install -g cline`.
   - https://www.npmjs.com/package/cline
2. **Headless automation exists.** `--json` emits NDJSON, one-shot runs auto-approve
   tools by default, `--cwd` sets the workspace, `-t` sets a timeout, `--acp` is the
   editor-integration protocol.
   - https://github.com/cline/cline/blob/main/apps/cli/README.md
3. **A local HTTP/WebSocket surface exists, but it is not a delivery entry.**
   `cline hub dashboard --port 8787` starts a browser dashboard, and Cline is an MCP
   **client** (`cline mcp install`), not an MCP server. Neither is used as a delivery
   path here.
4. **Session data lives in two stores that must not be mixed:**
   - CLI: `~/.cline/data` (override with `CLINE_DATA_DIR` / `--data-dir`), session
     database `<dataDir>/db/sessions.db`, credentials `<dataDir>/settings/providers.json`,
     log `<dataDir>/logs/cline.log`.
     - https://github.com/cline/cline/blob/main/sdk/packages/shared/src/storage/paths.ts
   - VS Code extension: `globalStorage/saoudrizwan.claude-dev/tasks/<taskId>`
     (`%APPDATA%\Code\User\globalStorage\saoudrizwan.claude-dev\tasks` on Windows).
     - https://github.com/cline/cline/blob/main/apps/vscode/src/core/storage/disk.ts
5. **Injection without the IDE UI:**
   - **CLI sessions: yes.** `--id <session-id>` is documented as "Resume an existing
     session by ID", and `cline history --json` returns real `sessionId` values.
     - https://github.com/cline/cline/blob/main/apps/cli/src/commands/program.ts
     - https://github.com/cline/cline/blob/main/apps/cli/src/commands/history.ts
   - **Extension tasks: no.** The extension has no documented headless or injection
     entry, and its task tree is not the CLI session database. The extension is a
     view-only entry here.

**Deliberately not done**: no injection into extension tasks, no hub-dashboard
delivery, no ACP delivery, no Roo Code / Kilo Code fallback (separate forks, separate
adapters), no user-level environment or registry writes, no automatic extension or
CLI installation.

## First successful path

1. Install: `npm install -g cline`, confirm `cline -V` prints a version.
2. Authenticate: `cline auth`, or
   `cline auth --provider anthropic --apikey sk-... --modelid claude-sonnet-4-6`.
3. Open the Cline Agent card and press "Scan again" until the CLI chip reads installed.
4. Set the working directory; pick an existing session from the dropdown to continue it.
5. Save the Route and deliver. Receipts and state land in the Route `dataDir`.

## Session binding rules

- The saved value is the **full `sessionId`** from `cline history --json`; the dropdown
  shows `metadata.title`, falling back to the first prompt.
- A saved ID goes directly to Cline CLI with `--id`. If the CLI rejects it, refresh the session list and choose the target again.
- A legacy name-only binding looks up the saved name in the workspace and selects the latest `updatedAt`. A tie requires selecting the full ID.
- An unbound route or a legacy name with no matches can create a session. The adapter records the ID from this run’s `run_start.sessionId`. When the CLI omits it, the card prompts you to refresh and bind the original task.
- Typing a new name in the card clears the stale ID first.
- Scanning, refreshing and typing never create a session; creation happens only at the
  real delivery commit point.

## Route fields

| Field | Env | Meaning |
| --- | --- | --- |
| `clineBin` | `CLINE_BIN` | CLI path; empty means npm global then PATH |
| `clineCwd` | `CLINE_CWD` | Working directory for this run (`--cwd`) |
| `clineSessionId` | `CLINE_SESSION_ID` | Full session ID (`--id`) |
| `clineSessionName` | `CLINE_SESSION_NAME` | Name lookup when no ID is set |
| `clineModel` | `CLINE_MODEL` | `--model` |
| `clineDataDir` | `CLINE_DATA_DIR` | Data directory, default `~/.cline/data` |
| `clineArgs` | `CLINE_ARGS` | Extra argv (JSON string array) |

**Note**: `--data-dir` is never passed because it makes the CLI enable sandbox mode;
the data directory is selected only through the inherited `CLINE_DATA_DIR`.

**One-shot runs auto-approve tool calls by default.** Add
`["--auto-approve","false"]` to require approval, but approval-gated calls are denied
when stdin/stdout is not a TTY.

## Failure classes

| Symptom | Meaning | Next step |
| --- | --- | --- |
| `未检测到 Cline CLI` | Not on PATH, in npm global, or at the Route path | `npm install -g cline`, scan again |
| `未确认凭据` | No non-empty credential field in `providers.json` | `cline auth` |
| `只检测到 VS Code 扩展` | Extension present, no CLI; the extension cannot be injected | Install the CLI, or treat it as view-only |
| `读取 Cline 会话列表失败` | `cline history` exited non-zero or printed non-array output | Run `cline doctor` |
| `工作目录不存在` | The `--cwd` folder is gone | Pick the workspace again |
| `退出码 N：...` | The real run failed; the CLI text follows | Read it — usually auth, model or permission |
| `超过 ...ms 未完成` | Timed out and was terminated | Retry with the saved prompt file, or pass `-t` |

## Verify

```powershell
# Package typecheck
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.cline/tsconfig.typecheck.json

# Package tests (four environment paths + parsing + delivery orchestration)
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.cline/src/**/*.test.ts"
```

With the CLI installed, run this smoke sequence:

```powershell
cline -V
cline auth
cline --json --cwd "<workspace>" "RabiRoute adapter smoke test. Reply with: RabiRoute injection OK."
cline history --json --limit 5
# Re-send with the sessionId above and confirm it continues the same session
cline --json --id <session-id> --cwd "<workspace>" "RabiRoute adapter repeat smoke test #2"
```

## Files

- `agent-adapter.json` / `rabi.plugin.json` / `package.json` / `route-config.json`
- `src/clineDiscovery.ts` — install/extension/credential/capability derivation (pure, testable)
- `src/clineSessions.ts` — `cline history` parsing, scan mapping, session resolver
- `src/clineCli.ts` — exec plan, child process, receipts, state
- `src/clineDelivery.ts` — the single delivery orchestration (P0 resolver)
- `src/agentAdapters/` — scan and management operations
- `web/` — Agent card, translations, icon
