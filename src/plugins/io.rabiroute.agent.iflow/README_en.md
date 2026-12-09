[简体中文](./README.md) | English

# iFlow CLI (Xinliu command-line agent)

Hands chat messages to the local iFlow CLI (`@iflow-ai/iflow-cli`), running one turn in the selected project directory with non-interactive arguments. This package owns the iFlow settings card, scanning, session discovery, delivery and failure diagnosis; Manager and Gateway share one native plugin profile.

**Current level: experimental.** Scan rules, project-key folding, auth verdicts and session discovery follow the definitions found inside the published package, but **no iFlow CLI is installed on this machine**: the delivery path, two consecutive deliveries into one session, and real failure text have not been exercised end to end.

## Capabilities and maturity

| Capability | State | Notes |
| --- | --- | --- |
| Install detection | Verified locally | Nothing found on this machine (no npm global layout, no `PATH` shim), so the scan reports `installed=false` |
| Install guidance | Verified locally | Returns `npm install -g @iflow-ai/iflow-cli`, GitHub, npm and platform login entries |
| Auth detection | Implemented from the package contract | Reads `IFLOW_API_KEY`, `oauth_creds.json` and the auth type in `settings.json`; none exists locally |
| Project discovery | Implemented from the package contract | Reads `config/projects.json` and `projects/<project key>/` |
| Session discovery | Implemented from the package contract | Session identity is the `session-<uuid>.jsonl` file stem |
| Message delivery | **Unverified** | No CLI on this machine, process path has never run |
| Two deliveries into one session | **Unverified** | Depends on the real resume flag |
| Failure diagnosis | Partially verified | Not installed / not signed in / resume unverified / session missing / directory missing / timeout / raw CLI error all carry a classification and `repair`, but were not exercised against a real CLI |

The four unverified segments (real resume flag, two consecutive deliveries, non-interactive stdout shape, credential field names) are stated consistently in `agent-adapter.json` (`maturity`), this file, and the WebGUI card header, and are returned verbatim in the scan payload's `unverified` array.

## Verified official contract

Because no CLI is installed here, the contract was read from the **artifact actually published to npm**, not guessed from a documentation page:

| Item | Conclusion | Evidence |
| --- | --- | --- |
| Package / version | `@iflow-ai/iflow-cli`, latest `0.5.19` | `https://registry.npmjs.org/@iflow-ai%2Fiflow-cli/latest` |
| Executable | `iflow` → `bundle/entry.js` | same metadata, `bin` |
| Runtime | Node.js ≥ 20, MIT | same metadata, `engines` / `license` |
| Repository / docs | <https://github.com/iflow-ai/iflow-cli> | metadata `repository`, `homepage` |
| Install | `npm install -g @iflow-ai/iflow-cli` | package name + `bin` |
| Non-interactive | `-p, --prompt <text>` ("Prompt. Appended to input on stdin (if any)."); positional `query` is equivalent to `-p` | yargs definition inside `bundle/iflow.js` |
| Interactive | `-i, --prompt-interactive`, mutually exclusive with `-p` | same |
| Session resume | `-r, --resume <session>` ("Resume conversation from a specific session file. If no session ID is provided, shows interactive session selector.") | same |
| Most recent session | `-c, --continue`, non-interactive when combined with `-p` | same |
| Approval | `-y/--yolo`, `--default`, `--plan`, `--autoEdit` (boolean flags; there is no `--approval-mode=<value>`) | same |
| Model | `-m, --model <name>` | same |
| Output | **No** `--output-format`; `--stream` is a boolean; `-o/--output-file` saves execution info in non-interactive mode only | same |
| Service mode | **No** `serve`/`login`/`logout` subcommand; only `--experimental-acp` + `--port` (ACP protocol, marked experimental) | same; subcommands are limited to `mcp` / `workflow` / `skill` / `plugin` / `agent` / `bug` and similar |
| Data directory | `IFLOW_HOME` first, otherwise `~/.iflow` (`~/.iflow-aone` for the aone build) | `Tn()` in `bundle/iflow.js` |
| Session storage | `~/.iflow/projects/<project key>/<session id>.jsonl`, ids look like `session-<uuid>` | `getProjectDir()` / `loadSession()` / `getProjectSessions()` |
| Project index | `~/.iflow/config/projects.json`: `{<project key>: {name, path, sessions[], createdAt, lastActivity}}` | `updateProjectMetadata()` |
| Project-key rule | Absolute cwd with `\`, `/`, `:` and spaces folded to `-`, remaining non-`\w.-` folded to `-`, leading `-` added, runs of `-` collapsed | `ProjectNameGenerator.fromPath()` |
| Credentials | `IFLOW_API_KEY`; cached `~/.iflow/oauth_creds.json`; account file `~/.iflow/google_accounts.json`; auth type recorded in `~/.iflow/settings.json` | the `IFLOW_API_KEY` prompt text and `getOAuthCredsPath()` |
| Non-interactive rule | `-p` without `-i` and (no `--resume`, or `--resume` is a string), or `--experimental-acp`; approval then defaults to YOLO | `isNonInteractive` / `usageMode` assignment |

### What could not be confirmed

1. **The resume flag was never executed.** `-r/--resume` comes from the published bundle's own definition; no CLI exists here, so neither `iflow --help` nor a real resume has been observed.
2. **Two consecutive deliveries into one session** are unverified, so this package does not claim stable resumption.
3. **Non-interactive stdout shape** is unverified. The bundle exposes no JSON output mode; stdout is Ink-rendered text. This package records it as a text summary only and never infers success from it.
4. **The auth-type field name in `settings.json`** is attempted as `selectedAuthType`, `security.auth.selectedType` and `authType`; none was confirmed against a real file. Settings alone therefore report "configured, credentials unconfirmed", never "signed in".
5. **ACP / `--port` HTTP contract**: confirmed to exist and marked experimental, with no stable public HTTP delivery contract, so no service-mode adapter is implemented.

## Install and sign in

1. **Install the CLI** — either click "Install CLI (npm global)" on the card, which runs `npm install -g @iflow-ai/iflow-cli` once (180 s timeout, stderr shown on failure, never replayed automatically), or run the same command in a terminal. Scanning never installs anything and never writes user-level environment variables.
2. **Sign in** — iFlow's sign-in is interactive (browser / API key) and there is no scriptable `login` subcommand, so this package offers no automated login button: run `iflow` once and follow its prompt, or set `IFLOW_API_KEY` in the environment that runs Rabi (presence is checked, the value is never echoed).
3. Click "Scan" on the Agent route page and confirm the card shows installed / signed in together with projects and sessions.

## Projects and sessions

- **A project key is not a path.** iFlow derives it by folding the cwd (`D:\work\sample` → `-D-work-sample`). Drive colon, backslashes and spaces all become `-`, so the fold is **not reversible**. This package therefore never guesses a path: you pick the working directory, the runtime recomputes the key with the same function, and only that project's sessions are considered.
- In the scan payload, projects with `pathKnown=false` carry a key but no real directory (the CLI currently writes the key into `path`); they are never offered as a working directory.
- Session identity is the `session-<uuid>.jsonl` file stem (including the `session-` prefix). The dropdown shows "name · project key · last activity" and stores the full session ID.
- Display names come from the first readable text in the transcript. The CLI exposes no user-visible title, so unreadable names fall back to the short session ID and say so in `warnings`.

## Resume arguments (empty by default, fail closed)

When a session is bound but no resume template is configured, delivery **refuses** with `IFLOW_RESUME_UNVERIFIED` instead of quietly starting a new conversation:

- Configure route field `iflowResumeArgs` (env `IFLOW_RESUME_ARGS`), as a JSON array or shell-like text; `{sessionId}`, `{prompt}` and `{cwd}` are substituted.
- The card offers two presets, `["--resume","{sessionId}"]` and `["-r","{sessionId}"]`, taken from the verified bundle definition — but they still need your confirmation on a machine that actually has the CLI.
- How to confirm: `iflow --help`, or run `iflow -p "ping" --resume <session id>` once inside the target project.

## Delivery

There is exactly one real delivery path: one non-interactive iFlow process started in the selected working directory.

```text
iflow --prompt <body> [--resume <session>] [--yolo|--default|--plan|--autoEdit] [--model <name>]
```

- When the body exceeds 2000 characters, or the entry point is `.cmd` / `.bat`, the body is written to the per-delivery private UTF-8 file `<dataDir>/iflow-prompts/<id>.txt`; the command line only receives a fixed pickup instruction and the file path travels through the child environment variable `RABIROUTE_IFLOW_PROMPT_FILE`, never through cmd parsing.
- With a bound session, delivery first verifies that `<IFLOW_HOME>/projects/<project key from cwd>/<session id>.jsonl` exists, then records whether that file grew (`lastSessionRecordAppended`) as local evidence that the same session was continued.
- Approval defaults to `yolo`: the CLI already defaults to YOLO in non-interactive mode; passing `--yolo` avoids depending on that implicit rule.
- Without a bound session delivery is create-mode: every message starts a new conversation, which the card and scan warnings both state.

## Failure classes

| Code | Meaning | Next step |
| --- | --- | --- |
| `IFLOW_HOME_MISSING` | Nothing exists (not installed, no data directory) | Install the CLI and rescan |
| `IFLOW_CLI_MISSING` | Data directory present but no executable | Install the CLI or set `iflowCliBin` |
| `IFLOW_NOT_LOGGED_IN` | No usable credential | Run `iflow` once to sign in, or set `IFLOW_API_KEY` |
| `IFLOW_RESUME_UNVERIFIED` | Session bound, resume template missing | Confirm with `iflow --help`, then fill `iflowResumeArgs` |
| `IFLOW_WORKSPACE_MISSING` | No working directory | Choose the project directory in the route config |
| `IFLOW_WORKSPACE_NOT_FOUND` | Directory missing on this machine | Choose an existing directory |
| `IFLOW_SESSION_NOT_FOUND` | No transcript for that session under the project key | Check cwd vs. owning project, rescan and rebind |
| `IFLOW_SPAWN_FAILED` | Process failed to start | Check `iflowCliBin` and execute permission |
| `IFLOW_TIMEOUT` | Timed out, process tree terminated | Confirm the session state before retrying |
| `IFLOW_CANCELLED` | Terminated by a signal | Find the termination source, then retry |
| `IFLOW_EXIT_ERROR` | Non-zero exit | Follow the raw stderr (auth / session / model name) |

Results are written to `agentStates.iflow` and appended to `<dataDir>/iflow-output.jsonl`. The diagnostics block shows the data directory, CLI entry, bound session ID, project key, last success, source, state file, transcript path, plus the raw error and its `repair`.

## Scan triggers

The host scans once when the Agent settings page opens; afterwards only an explicit click on the card's "Scan" asks again. Expanding, typing, blur, saving and idle time never trigger a scan. Scanning is read-only: it does not install, does not sign in, does not start the CLI and does not write into `~/.iflow`.

## Verification

Package-local commands (no whole-repository build):

```powershell
# Unit tests (29)
node --import ./scripts/test-manager-runtime-env.mjs --import tsx --test "src/plugins/io.rabiroute.agent.iflow/src/*.test.ts"

# Type-check this directory only
node node_modules/typescript/bin/tsc -p src/plugins/io.rabiroute.agent.iflow/tsconfig.check.json
```

Measured on this machine (2026-12-09):

- `tsc`: exit code 0, no output.
- `node --test`: `tests 29 / pass 29 / fail 0`.
- Coverage: not installed plus both npm layouts, PATH shim, project-key folding, project/session discovery (registry-only sessions, unreadable names falling back to short IDs), four auth states, argument templates, approval mapping, fail-closed resume, missing directory, missing transcript, exact resume argv, `.cmd` pickup instruction, over-long message, failure classification, actionable `repair`.

## Local evidence while uninstalled

- `Get-Command iflow` returns nothing and `~/.iflow` does not exist, so the scan returns `installed=false`, `auth.loggedIn=false`, `projects=[]`, `sessions=[]`, and the first warning carries the install command plus "restart RabiRoute after installing".
- This package therefore **cannot** complete a delivery smoke test here and stays `experimental`.

## Limitations

- No delivery, and no end-to-end smoke test, until the CLI is installed.
- No service-mode delivery: `--experimental-acp` is an ACP protocol marked experimental and is not a stable HTTP message contract.
- Project keys are not reversible; the real cwd must be chosen by the user and is only matched through the fold rule.
- Session display names are not official titles (the CLI exposes none).

See the [Agent adapter standard](../../../../docs/agent-adapter-standard-requirements.md), the [integration lessons](../../../../docs/agent-adapter-integration-lessons.md) and the [plugin SDK](../../../contracts/plugin-sdk/README.md).
