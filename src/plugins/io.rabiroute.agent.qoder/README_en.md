[简体中文](./README.md) | English

# Qoder

Hands chat messages to the local Qoder command-line tool, continuing the selected Qoder session in the selected project directory. This package owns the Qoder settings card, the scan, session discovery and the delivery implementation; Manager and Gateway share one native plugin profile.

**Current level: experimental.** Scanning and login state have been read successfully on a real machine; the delivery chain is not end-to-end verified.

## Capabilities and maturity

| Capability | Status | Notes |
| --- | --- | --- |
| Installation probe (IDE + CLI) | Verified | Both distributions probed separately, real paths returned |
| Login state | Verified | Reads `.qoder-app-status.json`; shows the account name only, never the address |
| Project discovery | Verified | Uses the real `project_root` recorded in the session log |
| Session discovery | Verified | Reads `logs/sessions/<project>/<session>/segments/*.jsonl`, returns full opaque session ids |
| IDE running state | Verified | Requires both a live `mcp-router.json` PID and a reachable router |
| Message delivery | **Unverified** | No CLI is installed on this machine |
| Two deliveries into the same session | **Unverified** | Depends on the CLI's real session-resume flag |
| Failure diagnostics | Partially verified | Missing CLI / signed out / missing directory / timeout / exit code are classified with original text, but not exercised against a real CLI |

The three unverified pieces (resume flag, repeated delivery into one session, CLI-side failure text) are stated consistently in `agent-adapter.json` (`maturity`), this file, and the warning at the top of the WebGUI card.

## The two distributions

Qoder keeps separate data directories, command names and installer entries for its global and China builds. Reading only one makes users of the other see "not signed in", so every scan is variant-scoped and results always name their origin.

| Item | Global | China (cn) |
| --- | --- | --- |
| User data directory | `%USERPROFILE%\.qoder` | `%USERPROFILE%\.qoder-cn` |
| Status file `product` | `qoder` | `qodercn` |
| Command | `qodercli` | `qoderclicn` |
| CLI environment variable | `QODER_CLI_BIN` | `QODERCN_CLI_BIN` |
| CLI fallback path | `~/.qoder/bin/qodercli/qodercli.exe` | `~/.qoder-cn/bin/qoderclicn/qoderclicn.exe` |
| Dispatcher entry | `~/.qoder/entry/qoder.cmd` | `~/.qoder-cn/entry/qodercn.cmd` |
| IDE install location | `%ProgramFiles%\Qoder\Qoder.exe` | `%LOCALAPPDATA%\Programs\Qoder CN\Qoder CN.exe` |
| Download / CLI docs | <https://qoder.com> | <https://qoder.cn> |

Candidate data directories are resolved as: route field `qoderHome` → environment (`QODER_HOME` / `QODERCN_HOME`) → the defaults above. `qoderVariant` decides which distribution a delivery uses:

- `auto` (default): probe both, prefer the one with a data directory, a signed-in snapshot and a CLI.
- `global`: global only.
- `cn`: China build only.

When `qoderVariant` changes and the bound session belongs to the other distribution, the card clears that session id and asks for a new selection, so a message never lands in the wrong build's session.

## Install and sign in

1. Install the Qoder IDE (global or China build). RabiRoute only probes it: it never starts, stops or reconfigures the IDE.
2. Start the IDE and sign in. The IDE then writes `<data dir>\.qoder-app-status.json`, which the scan reads for login state and account name.
3. Install that build's command-line tool. The concrete install method is owned by the vendor's page; this package resolves the CLI exactly like the dispatcher Qoder ships: `QODER_CLI_BIN` (`QODERCN_CLI_BIN` for the China build) → `qodercli` on PATH (`qoderclicn`) → the per-user `bin` fallback.
4. Click "Scan" on the Agent route page and confirm the card shows "installed / CLI available / signed in" for that build.

With an IDE but no CLI, the scan states plainly that the IDE is installed but there is no deliverable CLI. Inside the IDE, `Qoder.exe <obf worker> --print …` is the IDE's own internal worker, not a published message contract, so this package never presents it as the CLI.

## Sessions and projects

Agent Sessions reads the original distribution's transcript for each session ID, working directory, and message history. Sending through this page starts the matching Qoder CLI with `--resume <ID> --print` and passes the message over standard input. It confirms delivery when the CLI returns a successful result for that session. Saved transcripts are readable on their own. Sending requires the matching CLI installation. [Qoder CLI options](https://docs.qoder.com/cli/cli-reference) · [Qoder output reference](https://docs.qoder.com/cli/sdk/references-typescript)

Subagent conversations are read from the owning session's native storage and are read-only. Send follow-up messages to the parent session. [Qoder SDK session management](https://docs.qoder.com/cli/sdk/references-typescript#session-management-functions)

The route settings page keeps the following discovery behavior.

- Sessions come from `logs/sessions/<project key>/<session id>/segments/*.jsonl`. The `session.config.loaded` record inside each segment carries `project_root`, the working directory Qoder actually resolved.
- Qoder exposes no user-visible session title, so the dropdown shows "project directory name · short session id"; the full opaque session id and its distribution are stored in the route.
- `projects/<project key>/` only holds project memory and possibly one `<session id>.jsonl` transcript. It contributes project candidates, never the sole source of sessions.
- A project key is a path with both `:` and `\` collapsed into `-`, which is not injective. It is decoded only when no session log exists, and the scan warns about it.

## Route session resume arguments

Delivery is addressed by session, but **the Qoder CLI's concrete resume flag is unverified on this machine** (no `qodercli` is installed, so `qodercli --help` cannot be run). This package does not guess a flag name:

- With no bound session, the message is passed as a positional argument.
- With a bound session and no configured resume arguments, delivery **fails** with the next step instead of silently opening a new session.
- Configure it with `qoderResumeArgs` (`QODER_RESUME_ARGS`) as a JSON array or shell-like text. A bound route requires `{sessionId}` in the resume arguments so the CLI receives the full session ID. After confirming `--resume` in the installed CLI, set `["--resume","{sessionId}"]`.
- `QODER_PROMPT_ARGS` changes the prompt shape; it defaults to `["{prompt}"]`.

Confirm on a machine that has the CLI:

```powershell
qodercli --help
# China build
qoderclicn --help
```

## Delivery and failure classification

There is exactly one real path: start that build's CLI in the selected working directory and address the session. When the message exceeds 2000 characters, or the entry point is a `.cmd` / `.bat`, the body is written to this delivery's private UTF-8 prompt file (`<dataDir>/qoder-prompts/<id>.txt`) and the command line receives only a fixed pickup instruction; the path travels in the child's `RABIROUTE_QODER_PROMPT_FILE` environment variable, never through cmd parsing.

| Code | Meaning | Next step |
| --- | --- | --- |
| `QODER_HOME_MISSING` | No Qoder data directory | Install Qoder and rescan |
| `QODER_CLI_MISSING` | Data directory but no CLI | Install that build's command line |
| `QODER_CLI_NOT_SIGNED_IN` | No readable login state | Start Qoder and sign in, or run CLI login |
| `QODER_WORKSPACE_MISSING` | No working directory | Pick a project directory in the route |
| `QODER_RESUME_UNVERIFIED` | Bound session with no `{sessionId}` in the resume arguments | Confirm with `--help`, then set `qoderResumeArgs` |
| `QODER_PROMPT_UNWRITABLE` | Prompt file cannot be written | Check disk space and data directory permissions |
| `QODER_SPAWN_FAILED` | Process could not start | Check `qoderCliBin` |
| `QODER_TIMEOUT` | Timed out, process tree terminated | Inspect the session before retrying |
| `QODER_EXIT_ERROR` | Non-zero exit or signal | Act on the original stderr |

Results are reported to `agentStates.qoder` and appended to `<dataDir>/qoder-output.jsonl`. The diagnostics area shows the last success, the source, the state file path, the original error and the next step.

## Scan triggers

The host scans once when the Agent settings page opens; afterwards only an explicit "Scan" click requests again. Expanding, typing, blurring, saving and idling never trigger a scan. Scans are read-only: no login, no session creation, no CLI launch, no writes into either Qoder data directory.

## Verification

Commands scoped to this directory (no whole-repo build):

```powershell
# Unit tests (39 cases)
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.qoder/src/*.test.ts"

# Type check limited to this package
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.qoder/tsconfig.check.json
```

The tests cover the four environments (global only, China only, both, neither — including the install guidance), session log parsing, directory-name fallback, login snapshot redaction, product mismatch, CLI resolution order, argument templates and delivery failure classes.

## Verified scope on the real machine

- Both distributions are recognised: IDE path, dispatcher entry, signed-in account name, client version, snapshot time.
- 13 sessions / 5 projects for the global build and 7 sessions / 5 projects for the China build, with ids and real project directories taken from session logs.
- Neither build has a CLI, so `delivery.cliAvailable` is `false` and the card shows "cannot deliver" with install guidance.
- The PID recorded in `mcp-router.json` had exited and `127.0.0.1:3514` refused connections, so the IDE is correctly reported as not running.

## Limitations

- Without a CLI there is no delivery and no end-to-end smoke test; the level stays `experimental`.
- No IDE message injection is offered: `ipc/` is empty, `host-actions/result-index` only stores results the IDE produced, and `mcp-router` is the IDE's own MCP router. None of them is a delivery contract.
- Session names are not official Qoder titles; Qoder exposes no such field.
- Project-key decoding is ambiguous and is used only as a fallback, with an explicit warning.

See the [Agent adapter standard](../../../../docs/agent-adapter-standard-requirements.md) and the [plugin SDK](../../../contracts/plugin-sdk/README.md).
