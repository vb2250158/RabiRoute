[简体中文](./README.md) | English

# Trae (ByteDance)

Hands RabiRoute messages to the local **TraeCode CLI 2.0 (`traecli`)** as a one-shot
`exec` run, and shows install, login, workspace and diagnosis state in the
RibiWebGUI "Agent routing" list. This package owns the card, the scan, the control
actions and the delivery implementation; capabilities and maturity are declared in
`agent-adapter.json`.

Current level: **experimental**. When only the Trae IDE is present — or nothing is
installed — the scan reports the runtime capability as **stub** and gives an
actionable next step.

## Three products, one owner

The ByteDance Trae family has three independent surfaces. Exactly one of them is the
real message owner here; there is no mode switch and no automatic fallback.

| Surface | Fact (verified 2026-12) | Role in this package |
| --- | --- | --- |
| Trae IDE (desktop IDE) | No documented headless, CLI or session-injection entry point | **View entry only**: "open Trae IDE" action; never receives messages |
| TraeCode CLI 2.0 (`traecli`) | Official terminal coding Agent with `exec`, `login status`, and `acp serve` | Route runs standalone work through `exec`. Agent Sessions reads and continues native sessions through ACP. |
| Open-source `trae-agent` (Python, `trae-cli`) | Separate research Agent with `run`/`interactive`, needs its own model API key, no session resume | **Not part of this package**; it is never used as a fallback |

Sources: <https://docs.trae.cn/cli_command-line-parameters>,
<https://docs.trae.cn/cli_agent-client-protocol>,
<https://docs.trae.cn/cli_get-started-with-trae-cli-2>,
<https://docs.trae.cn/cli_environment-variables>,
<https://docs.trae.cn/cli_config-file>,
<https://trae.cn/trae-cli/install_v2.ps1>,
<https://github.com/bytedance/trae-agent>.

## Observable contract

| Requirement | Source of truth | Evidence | Forbidden substitute |
| --- | --- | --- | --- |
| Standalone Route execution | Manager/Gateway launches `traecli exec --json` and passes the prompt on stdin | Receipt ledger `data/trae-receipts.jsonl` with argv, cwd, exit code and output summaries | No IDE hand-off |
| Workspace comes from the Route | `traeCwd` becomes `-C` | Receipt records the real cwd; a missing directory fails closed | Never silently substitutes the process directory |
| Agent Sessions | Native roster, history and submission through `traecli acp serve` | The handshake confirms listing and loading. Sends use the original native session ID. | No standalone `exec` fallback |
| Install/login are read-only | `traecli -V`, `current_version`, `traecli login status` | `/api/agent/trae-status` and the scan payload | No silent install, no login on the user's behalf, no user-level env writes |
| The IDE is a view entry | `POST /api/agent/trae-open-ide` only starts the app | Card states messages never enter the IDE | No claim of IDE thread injection |

## Route fields

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `traeCwd` | `TRAE_CWD` | Execution directory; defaults to the Route state root and is validated before delivery |
| `traeBin` | `TRAE_CLI_BIN` | Executable or launcher; wins over install dir and PATH |
| `traeProfile` | `TRAE_PROFILE` | `traecli --profile`, i.e. `$TRAE_HOME/<profile>.traecli.toml` |
| `traeModel` | `TRAE_MODEL` | `traecli -m` |
| `traeArgs` | `TRAE_CLI_ARGS` | JSON string array appended to argv, e.g. `["--skip-git-repo-check"]` |

Executable resolution order: `traeBin` → `TRAE_CLI_BIN` → installer `traex.exe` →
installer `traecli.cmd` → `traecli` on PATH. The installer directory defaults to
`%LOCALAPPDATA%\Programs\TraeCLI\bin` and honours `TRAECLI_INSTALL_DIR`.

## Delivery contract

```text
traecli exec --json --color never [--profile P] [-m M] [<traeArgs…>] -C <traeCwd>
stdin ← rendered Rabi message (UTF-8)
```

- The prompt never enters the command line: `exec` reads stdin when `PROMPT` is
  omitted, so Windows length limits and cmd.exe quoting never apply to message text.
- Each delivery writes `data/trae-prompts/<id>.txt` and appends one receipt to
  `data/trae-receipts.jsonl`, then reports Agent state.
- Timeout defaults to 15 minutes (`TRAE_CLI_TIMEOUT_MS` overrides) and terminates
  that delivery's process tree; the prompt file is reusable but nothing is retried
  automatically.
- Delivery failures preserve the exit code or native JSONL error. If the CLI exits zero without a recognizable event, check the attempt receipt to confirm what happened.
- The adapter never injects `-y/--yolo` or `--dangerously-bypass-*`. Approval and
  sandbox policy belong to `approval_policy` / `default_permissions` in
  `traecli.toml`, or to arguments the user adds explicitly.

## Install and login

1. Install (Windows PowerShell): `irm https://trae.cn/trae-cli/install_v2.ps1 | iex`
2. Login: `traecli login`; for automation set `TRAECLI_PERSONAL_ACCESS_TOKEN` and
   run `traecli login --with-trae-pat`
3. Verify: `traecli login status`, `traecli doctor`, `traecli -V`

The card only offers copy buttons and documentation links — it never runs install or
login. Per the official docs, TRAE CLI 2.0 targets the TRAE Enterprise flagship plan;
without that entitlement `exec` fails at the login/entitlement check and the error is
reported as-is.

## Failure classes

| Class | Symptom | Action |
| --- | --- | --- |
| Not installed | `installed: false`, runtime capability `stub` | Copy the install command from the card |
| Not signed in | `auth.loggedIn: false` with the evidence in `auth.source` | `traecli login` or a PAT |
| Missing executable | Delivery reports "TraeCode CLI failed to start" | Check `traeBin` / PATH |
| Missing workspace | Delivery fails before spawn | Pick an existing workspace |
| Timeout | Reported after the process tree is terminated | Narrow the task or raise `TRAE_CLI_TIMEOUT_MS` |
| Unknown session | The native ACP roster does not contain the requested ID | Refresh the roster and select the target again |
| Bad configuration | `TRAE_CLI_ARGS` is not a JSON string array | Fix it as the card describes |

## Scan payload

The scan runs in an isolated worker and is read-only: it never installs, logs in,
creates a task or executes a prompt.

- `installed`: whether `traecli` was found
- `installCandidates`: executable candidates, install docs and the download page
- `auth`: login state plus its evidence (`login-status` / `pat-env` / `none`)
- `projects`: `[projects."…"]` entries from `traecli.toml` and the Route workspace
- The Route scan returns an empty `sessions` list. Agent Sessions loads the separate native ACP roster.
- `warnings`: one-shot execution, no `--resume`, IDE-is-view-only, no end-to-end proof
- `trae`: structured CLI/IDE/auth/capability/path/install detail for this card

## Known gaps (why this stays experimental)

1. No TraeCode CLI and no usable account on this machine, so the real end-to-end smoke
   test (scan → save → two deliveries → failure diagnosis) is **not** done.
2. Agent Sessions requires an installed CLI that advertises ACP listing and loading.
   Acceptance on a configured account is still required.
3. The vendor recommends WSL2 on Windows and requires a sandbox-initialisation step in
   the UI on first native launch; this package does neither for the user.
4. The `exec --json` event schema is not documented field by field, so parsing stays
   conservative (line/event counts and error text) and the final answer never depends
   on those fields.

## Version sensitivity

- `traecli` subcommands and `exec` options are an official CLI contract and may change;
  rescan and run one real delivery after upgrading.
- The installer directory and `current_version` file are installer-private layout,
  covered by the `TRAECLI_INSTALL_DIR` / `TRAE_HOME` overrides.
- Login detection uses `login status` wording; when no explicit wording matches, the
  state is reported as "not confirmed" instead of claiming success.

## Related documents

- [Agent adapter standard requirements](../../../docs/agent-adapter-standard-requirements.md)
- [Agent adapter integration lessons](../../../docs/agent-adapter-integration-lessons.md)
- [Plugin SDK](../../../plugins/contracts/plugin-sdk/README.md)
