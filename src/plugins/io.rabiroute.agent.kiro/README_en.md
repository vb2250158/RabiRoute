[简体中文](./README.md) | English

# Kiro

Delivers RabiRoute messages to a specific session of the local **Kiro CLI** (`kiro-cli`). This package owns the adapter's settings card, scan, status and delivery implementation. Manager and Gateway share the same native plugin profile; disabling the package rejects new work and keeps the original sessions and external execution owner.

Kiro is AWS's agentic IDE (spec-driven development); the CLI is the terminal entry point of the same agent harness. **This adapter only drives `kiro-cli`** — it never takes over the Kiro IDE window, workspace or sign-in.

## Maturity

`experimental`.

Measured on this machine (Windows 11 `10.0.26200`, PowerShell `7.7.0`):

| Probe | Result |
| --- | --- |
| `Get-Command kiro` / `Get-Command kiro-cli` | neither exists |
| `where.exe kiro-cli` | `Could not find files for the given pattern(s).` |
| `%USERPROFILE%\.kiro` | does not exist |
| `%LOCALAPPDATA%\Kiro`, `C:\Program Files\Kiro` (IDE) | neither exists |
| `KIRO_API_KEY` | not set |

There is no real CLI on this machine, so **install detection, sign-in detection, session reuse and real delivery are all unverified end to end**. The level can only be `experimental`.

Verified with injected probes (no real CLI spawned): headless argument construction, `stream-json` and `runError` parsing, session target resolution (saved ID wins / dead ID recovery / tie ambiguity / zero-match create), ledger read-write, exit-code 3/4 and text-based failure classification, and the IDE/CLI split in scan plus its warnings. 30 `node --test` cases.

## Verified official contract

Sources: [Installation](https://kiro.dev/docs/getting-started/installation/), [Headless mode](https://kiro.dev/docs/cli/headless/), [Session Management](https://kiro.dev/docs/cli/chat/session-management/), [CLI commands](https://kiro.dev/docs/reference/cli-commands/), [Exit codes](https://kiro.dev/docs/reference/exit-codes/), [Authentication](https://kiro.dev/docs/getting-started/authentication/) (read 2026-12-09).

| Item | Fact |
| --- | --- |
| Windows install | `irm 'https://cli.kiro.dev/install.ps1' \| iex` (PowerShell; Windows 11 plus Windows Terminal/PowerShell, **Command Prompt is unsupported**) |
| macOS install | `brew install kiro-cli` |
| macOS/Linux script | `curl -fsSL https://cli.kiro.dev/install \| bash` |
| Executable | `kiro-cli` |
| Update / uninstall | `kiro-cli update [--check] [--force]`; `kiro-cli uninstall` removes `~/.local/bin/kiro-cli` and signs out but keeps `~/.kiro` |
| Headless | `kiro-cli chat --no-interactive "<instruction>"`; with no positional argument the **whole stdin stream is the instruction** |
| Structured output | `--output-format stream-json` (JSON Lines, V2/V3 only); a failed run ends with `{"type":"runError","data":{sessionId,stage,message,errorType}}` |
| Session resume | `--resume-id <ID>`; `--resume` newest; `--resume-picker`; `--delete-session <ID>` |
| Session storage | auto-saved per working directory into SQLite under `~/.kiro/`; IDs are UUIDs (`sess_<id>` for cloud sessions) |
| Session exclusivity | one process per session: `Failed to start session: Session is active in another process (PID …)` |
| Harness | `--v2` / `--v3` / `--agent-engine`; on 3.0.0+ a headless run **defaults to V2**, and the docs recommend pinning it |
| Session mode | `--mode default\|spec` (`vibe` = `default`), V3 only (CLI 3.5.0+), spec runs locally only |
| Tool trust | `--trust-all-tools`; `--trust-tools=<ids>` (3.3.0+ also accepts V2 tool names, `@server`, `@builtin`, `*`/`?` patterns) |
| Auth | `kiro-cli login` (Builder ID / AWS IAM Identity Center / Google / GitHub / external IdP); `--use-device-flow` remotely; `kiro-cli whoami --format json`; `kiro-cli logout` |
| API key | `KIRO_API_KEY` (`ksk_…`), Pro/Pro+/Pro Max/Power only; an administrator may disable generation |
| Credential precedence | stored sign-in > `KIRO_API_KEY` > prompt to sign in |
| Exit codes | `0` success, `1` general failure, `3` MCP startup failure for `--require-mcp-startup`, `4` requested agent or session mode unavailable |

### Local service mode

Kiro CLI has **no HTTP local service**. It exposes `kiro-cli acp`: a hidden subcommand speaking Agent Client Protocol over stdin/stdout for JetBrains/Zed-style editors. This adapter does not use it (a client would have to implement the ACP session protocol, which RabiRoute has no counterpart for), so the transport is `process`.

### Which path this adapter takes: chat, not spec

Kiro has two working modes:

- **spec-driven**: write `requirements.md` / `design.md` / `tasks.md` (`.kiro/specs/<feature>/` in the IDE), then execute the task list.
- **chat / vibe**: converse and execute directly.

This adapter drives **chat** (`--no-interactive` plus a session), because a RabiRoute message is "one message → one turn"; decisions about who writes a spec and who approves its tasks belong to the user's project, not to the message-routing layer. Therefore:

- `kiroSessionMode` defaults to empty = no `--mode`, so the session keeps its own mode.
- `spec` is supported but only actually passed when the harness is V3; on V2 the flag is skipped with a warning instead of being silently ignored by Kiro.
- **No spec needs to exist in the working directory beforehand**: spec mode creates/updates spec files itself; what it needs is a writable directory. If a spec already exists there, Kiro continues from it.

## Delivery path (the only real one)

```
RabiRoute message
  → renderRabiDelivery(envelope)
  → notifyKiroCli(message, {sessionId?, workspace?})
  → kiro-cli chat --no-interactive --output-format stream-json [--v2|--v3]
                  [--resume-id <ID>] [--mode …] [--agent …] [--model …]
                  [--trust-tools=… | --trust-all-tools]
  → instruction written to child stdin (never argv)
  → parse stream-json for sessionId / final text / runError
  → ledger records the sessionId under the normalized working directory
```

One path only: no second runtime, no HTTP hop, no IDE driving.

**Why stdin instead of argv**: the docs state that piped stdin with no positional argument becomes the whole instruction. Windows quoting, command-line length and CJK encoding are the classic failure points for this kind of adapter, and stdin sidesteps all of them — `.cmd`/`.bat` shims accept stdin too.

### Session resolution and idempotency

The delivery commit point resolves in this order; everything is lookup-only until the final zero-match create:

1. The saved `KIRO_SESSION_ID` / route field `kiroSessionId`: a well-formed value (UUID or `sess_…`) is resumed with `--resume-id`. **Session name, title and timestamps can never invalidate a valid ID.**
2. The ledger entry for the same normalized working directory.
3. A configured session name with a missing/dead ID runs one bounded (15 s default) `kiro-cli chat --list-sessions` in that directory and reuses a same-name match, writing it back to the ledger.
4. Zero matches: start a new session without `--resume-id`, then read the real ID from `stream-json` / the exit hint and persist it.

If a `--resume-id` session no longer exists, the failure is classified as a dead session: **create one new session, deliver once, persist the new ID and return a warning**. It never retries a dead ID repeatedly and never binds a different same-name session.

Scan, refresh, typing, blur, save and health polling never create a session.

## Failure classification

| kind | Trigger | Next step |
| --- | --- | --- |
| `not-installed` | `kiro-cli` not found | install Kiro CLI (Windows 11 + PowerShell) |
| `not-logged-in` | text matches signed-out/expired credentials | `kiro-cli login`, or set `KIRO_API_KEY` |
| `session-not-found` | session missing or unresolvable | already rebuilt once; otherwise pick another session |
| `session-busy` | `Session is active in another process` | exit that session in the owning terminal first |
| `agent-not-found` | exit code 4 (`--agent` missing) | check `.kiro/agents/<name>` |
| `mode-unavailable` | exit code 4 (mode not offered) | set the session mode back to default |
| `mcp-startup-failed` | exit code 3 | fix MCP config or drop `--require-mcp-startup` |
| `workspace-missing` | working directory missing | fix the route working directory |
| `prompt-too-large` | exceeds the model context window | shorten or split the input |
| `timeout` | exceeded the timeout | result unknown — check whether `kiro-cli` is still running before re-delivering |

"Timed out" does not mean "not delivered"; this adapter never re-delivers automatically.

## Fields

Route fields use the `kiro*` prefix; environment variables are the upper-case name:

| Field | Env var | Default | Meaning |
| --- | --- | --- | --- |
| `kiroSessionId` | `KIRO_SESSION_ID` | empty | Kiro session ID (UUID / `sess_…`) |
| `kiroSessionName` | `KIRO_SESSION_NAME` | empty | display name and same-name disambiguation |
| `kiroCwd` | `KIRO_CWD` | `<stateRoot>` | working directory = session scope = child cwd |
| `kiroCliBin` | `KIRO_CLI_BIN` | auto-detect | `kiro-cli` path |
| `kiroAgentEngine` | `KIRO_AGENT_ENGINE` | `v2` | `""`/`v2`/`v3` |
| `kiroAgent` | `KIRO_AGENT` | empty | `--agent <name>` |
| `kiroModel` | `KIRO_MODEL` | empty | `--model <id>` |
| `kiroSessionMode` | `KIRO_SESSION_MODE` | empty | `""`/`default`/`spec` (spec: V3 only) |
| `kiroTrustTools` | `KIRO_TRUST_TOOLS` | `read,grep,glob` | `--trust-tools=<csv>` |
| `kiroTrustAllTools` | `KIRO_TRUST_ALL_TOOLS` | empty | `true` uses `--trust-all-tools` |
| `kiroTimeoutMs` | `KIRO_TIMEOUT_MS` | `1800000` | per-turn timeout (30 min) |

The adapter **reads** `KIRO_API_KEY` only (to explain sign-in state); it never writes or prints it, and never writes user-level environment variables or the registry. Manager never starts or stops Kiro.

## Scan and UI

`scanKiroAgentAdapter` returns `installed` / `installCandidates` / `auth` / `projects` / `sessions` / `warnings`, plus:

- **CLI and IDE reported separately**: `installed` describes the CLI only; `installedIde` / `idePath` describe the IDE. IDE-without-CLI produces a warning that states they are two independent install lines.
- **`~/.kiro` config home**: `configHome` / `configHomeExists`; the directory existing without the CLI is called out.
- **Session source confidence**: `sessionListingReliable` says whether `--list-sessions` really yielded session IDs this scan. Kiro does not publish that output format, so the parser **only accepts lines containing a full session ID** and drops everything else — banner text can never become a session. When parsing is not possible, the UI says the candidates come from route bindings and the ledger.
- **Read-only status endpoint**: `GET /api/agent/kiro-status` (`manager.agent.kiro.status`) reports install, version, auth method, API key presence, the IDE boundary and the official install/login/update commands. It installs nothing, signs nothing in and creates no session.

Card order is fixed: executable path → working directory → session → engine/agent/model/mode/tool trust/timeout → install, sign-in, status → diagnostics. The scan button is always visible, the page scans once on entry, and anything further requires an explicit click.

## Not verified (honest list)

- Real `kiro-cli --version` / `whoami --format json` output shape (the parser probes JSON keys and also accepts the documented plain text; an unknown payload is reported as "cannot confirm" rather than "signed in").
- The real layout of `chat --list-sessions`.
- Two consecutive same-session deliveries with a real signed-in CLI.
- stdin delivery of long CJK messages through a Windows `.cmd`/`.ps1` shim.
- `stream-json` event names on V2 besides `runError` (the parser never depends on a specific type name).
- Re-scan after install (Manager must restart) and the Windows install directory per version (candidate list is best-effort; `where.exe` is authoritative).

## Acceptance once Kiro is installed

1. `irm 'https://cli.kiro.dev/install.ps1' | iex` (Windows 11 + PowerShell), then restart Manager.
2. Click "refresh status": expect `CLI installed` + version; when signed out it shows `kiro-cli login`.
3. Complete `kiro-cli login` in the browser, refresh again → `signed in`.
4. Pick/enter a working directory and click "scan projects and sessions".
5. Deliver a real message; check the diagnostics rows "current session ID / session source / last success / output log" (`<dataDir>/kiro-output.jsonl`).
6. Deliver a second message in the same session: the ledger session ID must not change and `kiro-output.jsonl` must show the same `sessionId`.
7. To reach `verified`, also cover: delivery while signed out, a session held by another process, a missing `--agent` (exit 4), a timeout, and independent cold starts of both RabiRoute and Kiro.

## Shared-layer changes required

This package only adds `src/plugins/io.rabiroute.agent.kiro/`. Two shared-layer steps are still required before Manager loads it (this package does not touch shared files):

1. Add an instance to `plugins/profiles/desktop.json`:
   ```json
   { "id": "agent:kiro", "package": "io.rabiroute.agent.kiro", "version": "0.1.0", "enabled": true, "config": {}, "grants": [] }
   ```
2. Run `node scripts/generate-agent-plugin-metadata.mjs` to regenerate `src/shared/agentAdapterManifests.generated.ts` (`isAgentAdapterType("kiro")` depends on it).

## Security boundaries

- No user-level environment variables, registry entries, Kiro launch arguments or global endpoints are written.
- `KIRO_API_KEY`, tokens and private message bodies never enter logs.
- The working directory must already exist.
- `--trust-all-tools` gives up per-action approval: off by default, and the UI states that a headless run rejects tool calls that need approval when no trust policy is configured.
- The instruction body never enters argv and is never written into Kiro's user configuration.
