[简体中文](./README.md) | English

# Claude Code (CLI)

Select an existing conversation in **Agent services → Agent sessions** to page through user messages and replies or send text. Rabi passes the text on standard input and calls `--resume` with the full ID in the original project directory. Sending stops if the session is ambiguous or the directory differs.

This package owns the Claude Code agent card, discovery, session lookup and delivery implementation. Manager and Gateway use the same native plugin profile; disabling rejects new work while admitted operations finish under their original lease. Package metadata declares capabilities and maturity.

## Maturity: `experimental`

The code, scan, binding fields and delivery path are implemented and unit-tested, but **no real end-to-end run has completed**. Current basis:

- Claude Code CLI is not installed on this machine (`claude` is not on PATH and there is no `~/.claude/projects` session store), so "real scan → saved binding → two real deliveries in one session → observed result → failure diagnosis" has not run.
- Verified alternatives: the documented CLI contract, the real structure of `@anthropic-ai/claude-code@2.1.337` from npm, package metadata accepted by the repository's own parsers, `tsc` with no diagnostics for this package, and green `node --test` runs that include a fake CLI child process.
- Unverified: real `--resume`, real `--session-id` creation, the Windows long-prompt path, and real login-state output.

After installing and signing in, the card reports real installation, login and sessions. Raising the grade to `verified` still requires a fresh full smoke test; this document is not evidence by itself.

## Ownership

| Object | Owner | RabiRoute may | RabiRoute must not |
| --- | --- | --- | --- |
| Claude Code CLI | the user's own installation | discover executable, version, login state and session store | start interactive sessions, edit user configuration, write user-level environment variables |
| Real message execution | the `claude -p` process | start one process per delivery in the configured `cwd` and session | introduce a second execution path or silently switch session/model |
| Session identity | Claude Code (`session_id`) | fix an ID with `--session-id` for the first turn, continue with `--resume`, compare the returned ID | guess or fabricate a session ID |
| Claude Desktop | Desktop itself | report its presence | treat Desktop/Cowork sessions as CLI sessions |

Manager still starts when Claude Code is absent and reports an actionable installation state. RabiRoute going down does not affect the CLI.

## Dependencies

1. Claude Code CLI: `npm install -g @anthropic-ai/claude-code` (official native-binary installation; other official channels also work).
2. A signed-in account: `claude auth login`.
3. A local project directory (`cwd`) plus at least one session, or a first delivery that creates one.

The card's "Install Claude Code" button runs one explicit global npm installation. Login is an interactive browser authorization, so RabiRoute only returns the command.

## Configuration

Dependency order: **CLI executable → project directory → session**, then permission mode and model.

| Field | Meaning |
| --- | --- |
| `claudeBin` | CLI executable; empty uses PATH or the npm-global `claude` |
| `claudeCwd` | Working directory of the `claude` process; decides the project a session belongs to |
| `claudeSessionId` | Bound opaque session ID (UUID), written by the scan result |
| `claudeSessionName` | Display name; also the `--name` of a creating delivery |
| `claudePermissionMode` | Optional `default`/`acceptEdits`/`plan`/`auto`/`dontAsk`/`bypassPermissions`; empty keeps the CLI default and never widens permissions |
| `claudeModel` | Optional alias or full model id |

Without a bound session the next real message creates one with a fresh UUID; the state records the created ID and the card can adopt it. Scanning, refreshing, typing and saving never create a session.

## Delivery contract

```
claude -p --output-format json --resume <sessionId> [--permission-mode <mode>] [--model <model>] <prompt>
claude -p --output-format json --session-id <newUuid> [--name <name>] ... <prompt>
```

- `--resume` and `--session-id` are mutually exclusive: continuing never creates, creating never reuses.
- The returned `session_id` must equal the expected identity; otherwise the delivery fails as result-unknown and stops instead of silently accepting it.
- Messages over 6000 characters are written to `dataDir/claude-prompts/<time>-<deliveryId>.txt`; only a fixed pickup instruction travels on the command line, avoiding Windows length limits.
- A timeout (default 10 minutes, key `agent.claudeCode.command`, overridable with `RABI_CLAUDE_TIMEOUT_MS`) stops this delivery's process tree and never records success.
- Replaying one `deliveryId` never runs a second turn: a completed record returns immediately, while an unknown or failed record refuses to re-run and asks upstream for a new ID.
- Deliveries to the same session are serialized in-process.

## Session discovery

Reads only `~/.claude/projects/<project>/<session-id>.jsonl` (`CLAUDE_CONFIG_DIR` relocates the root). `<project>` is the working directory with non-alphanumeric characters replaced by `-`. The entry format is internal and version dependent, so:

- the file name is the authoritative session ID and an in-transcript `sessionId` is only cross-checked;
- the display name follows the CLI's own priority: custom name, then generated title/summary, then the first user prompt;
- ordering uses the file modification time;
- pages default to 100 rows (the card requests 200 in one scan) and support `claudeOffset`/`claudeQuery`;
- projects merge transcript `cwd` values with `~/.claude.json` `projects` entries that exist locally.

## State and diagnostics

State file `<route dataDir>/claude-code-state.json` (atomic write, 0600). Delivery log `<route dataDir>/claude-code-deliveries.jsonl` records paths and result summaries, never the message body.

Fields: `bound`, `monitorThreadId`, `monitorThreadName`, `monitorProjectPath`, `lastSessionId`, `lastCreatedSessionId`, `notificationCount`, `lastNotificationAt`, `lastNotificationError`, `lastNotificationErrorCategory`, `lastPromptPath`, `lastStdoutPreview`, `lastStderrPreview`, `recentDeliveries`.

Error categories with actionable messages: not installed, not signed in, session missing, invalid session ID, unusable workspace, timeout, terminated, raw CLI error, returned/bound session mismatch, unreadable result.

## Verified scope (real commands and output)

- `npm view @anthropic-ai/claude-code version` → `2.1.337` (stable `2.1.332`).
- `npm pack @anthropic-ai/claude-code@2.1.337` and unpack: `bin/claude.exe` placeholder plus `install.cjs` copying the native binary from `@anthropic-ai/claude-code-win32-x64`; `engines.node >= 22`.
- Official docs `cli-reference.md`, `sessions.md`, `headless.md`: `-p`, `--resume`, `--session-id`, `--output-format json`, `--permission-mode`, `--name`, `auth status`, transcript location, `CLAUDE_CONFIG_DIR`.
- Repository parsers: `agent-adapter.json` accepted by `parseAgentAdapterPackageDescriptor`; `route-config.json` accepted by `readEndpointRouteDeclarations`.
- `tsc -p tsconfig.json --noEmit`: zero diagnostics for this package; `vue-tsc -p ribiwebgui/tsconfig.json --noEmit`: zero diagnostics for this package.
- `node --import tsx --test` on this package's four test files (41 cases): all pass, including a fake CLI child process covering two deliveries in one session, identity mismatch, timeout termination and duplicate delivery IDs.
- A real scan through the Manager worker harness (built into a temp directory, then `executeAgentAdapterCatalogWorkerTask`): this machine returns `installed: false`, `candidates: []`, `sessionStore.root = %USERPROFILE%\.claude\projects` (empty) and `desktop.installed = true`, in 294ms.
- That run exposed and fixed a real false positive: `%LOCALAPPDATA%\AnthropicClaude\claude.exe` (the Claude Desktop launcher) used to be reported as an installed CLI at version `1.52386.3`. Only an executable that answers the CLI `--version`/`--help` contract is confirmed now; the rest land in `rejectedCandidates` with a warning.

Unverified: real `--resume`/`--session-id`, the real Windows long-prompt pickup, real login output, and the field claim that Desktop sessions are not CLI-addressable.

## Boundaries

- No user-level environment variables, registry entries or Claude launch parameters; no RabiRoute port in Claude configuration.
- No token or cookie is copied, printed or persisted; read-only scanning reads file metadata and `auth status` only.
- Claude is never started, stopped or reconfigured by this adapter; installation only runs on an explicit click.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) and the [plugin SDK](../../../contracts/plugin-sdk/README_en.md).
