[简体中文](./README.md) | English

# Aider

Hands RabiRoute messages to the local **Aider CLI** (Python distribution `aider-chat`) as one-shot runs, and shows install, model credentials, working directory and diagnostics in the RibiWebGUI "Agent routes" page. This package owns the settings card, the read-only scan, the status endpoint and delivery for this Agent; capability and maturity are declared in its `agent-adapter.json`.

Current level: **experimental**. Aider is not installed on this machine and no model API key is configured, so **no real end-to-end smoke test has been completed**; when Aider is missing the scan downgrades runtime capability to **stub**.

## The single real owner

Aider is a terminal AI pair-programming tool with exactly one programmable entry point: the command line.

| Object | Fact (verified 2026-12-09, PyPI `aider-chat` 0.86.2) |
| --- | --- |
| CLI executable | `aider` (`pyproject.toml` `[project.scripts] aider = "aider.main:main"`), plus `python -m aider` |
| Non-interactive run | `--message/-m` (message in argv) and `--message-file/-f` (message from file); both process one message and exit without entering chat mode |
| Approval | `--yes-always` answers yes to every confirmation; `--no-auto-commits` disables automatic commits |
| Session | **Does not exist.** No `--resume`/`--session-id`, no session listing API; every run is a new conversation over the working directory |
| History files | `--chat-history-file` defaults to `.aider.chat.history.md`, `--input-history-file` to `.aider.input.history`; inside a git repository they default to the **git root**, otherwise to the current directory |
| Authentication | No login state. Credentials are provider API keys (environment variables / `.aider.conf.yml` `api-key` / `.env`) |

Sources:

- Installation: <https://aider.chat/docs/install.html>
- Official scripting contract (`--message`, `--message-file`, `--yes`, `--no-auto-commits`): <https://aider.chat/docs/scripting.html>
- Options reference (`--yes-always`, `--no-check-update`, `--no-git`, history files, `--restore-chat-history`): <https://aider.chat/docs/config/options.html>
- API keys: <https://aider.chat/docs/config/api-keys.html>
- Default history paths (`default_input_history_file` / `default_chat_history_file` in `args.py`): <https://github.com/Aider-AI/aider/blob/main/aider/args.py>
- `--message`/`--message-file` execution, `setup_git()`, `--check-update`: <https://github.com/Aider-AI/aider/blob/main/aider/main.py>
- `confirm_ask()` answering yes under `--yes-always`: <https://github.com/Aider-AI/aider/blob/main/aider/io.py>
- OpenRouter OAuth offered when no model/key exists: <https://github.com/Aider-AI/aider/blob/main/aider/onboarding.py>
- `--check-update` runs a PyPI upgrade install: <https://github.com/Aider-AI/aider/blob/main/aider/versioncheck.py>
- `aider-install` really runs `uv tool install ... aider-chat@latest`: <https://github.com/Aider-AI/aider-install>

## User-observable contract

| Requirement | Source of truth | Evidence | Forbidden substitute |
| --- | --- | --- | --- |
| One execution path | Manager/Gateway starts one `aider --message-file`; the prompt only travels in that file | Receipt ledger `data/aider-receipts.jsonl` records argv, cwd, model, git decision, exit code and output summary | No second runtime, no IDE/web handoff, no automatic replay |
| Working directory comes from the route | `aiderCwd` becomes the child cwd | Receipts record the actual cwd; a missing directory fails before spawn | Never silently fall back to the Manager directory |
| No session binding | `sessionBinding: {}` in `agent-adapter.json`, scan `sessions: []` | Card states "this Agent has no bindable session" | No session picker, no fabricated session id |
| Install and credentials are read-only | Scan/status only read launcher layout, `aider --version`, config and `.env` variable names | `/api/agent/aider-status`, `/api/agent-adapters/scan/aider` | No installing, no user-level env vars or registry writes |
| Unattended runs do not improvise | Delivery always adds `--no-check-update`, plus `--no-git` outside a repository | argv and `workspaceIsGitRepository` in the receipt | No `git init` in the user's directory, no self-upgrading aider |

Owner / lifecycle:

| Object | Owner | What RabiRoute may do | What it must not do |
| --- | --- | --- | --- |
| aider process | Started and reaped per delivery by this package | Start one run with the route's cwd/model/git mode | Stay resident, reuse a process, replay after timeout |
| aider install and Python environment | The user | Read-only probing plus copyable commands | `pip install` on the user's behalf, PATH edits |
| Model and API keys | The user | Read-only presence check per provider | Read or echo key values, write config files |
| Files in the working directory | The user | Hand them to aider under aider's own rules | Widen permissions, disable aider's approval mechanism |
| Session | Does not exist | — | Claim session capability, persist a session id |

## Why there is no session: applicability of the P0 clauses

The standard Agent contract includes "two deliveries into the same session must not create a new session", "resolve or create a session by name + workspace" and "renaming must keep delivering into the same id". **Those clauses do not apply to Aider**, because the product has no session concept:

- `--restore-chat-history` replays messages from the local chat history file into a **new** conversation. It carries no session id, cannot select among sessions, and cannot be addressed later by the owner, so it is not a resume; this package does not use it.
- There is no `--resume`/`--session-id` and no session listing API, so "the second delivery reuses the same session" cannot hold, and this package does not claim `hasSession` / `canListSessions`.
- The controllable identity per run is the **working directory**: two deliveries into the same directory mean "run another instruction over the same file context", not "continue the previous conversation".

Accordingly `sessionBinding` is `{}`, scan `sessions` is always `[]`, the card renders no session picker, and all of this is also stated in the card and in scan warnings.

## Configuration fields

`route-config.json` declares these route fields (prefix `aider*`) with matching environment variables:

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `aiderBin` | `AIDER_CLI_BIN` | aider executable/launcher; wins over installer directories and PATH |
| `aiderCwd` | `AIDER_CWD` | Working directory for this run; validated before spawn, and it decides the git decision and history location |
| `aiderModel` | `AIDER_MODEL` | `aider --model`; same meaning as aider's own `AIDER_MODEL` |
| `aiderGitMode` | `AIDER_GIT_MODE` | `auto` (default) / `git` / `no-git` |
| `aiderExtraArgs` | `AIDER_EXTRA_ARGS` | JSON array of extra argv entries, e.g. `["--no-stream"]` |
| `aiderTimeoutMs` | `AIDER_CLI_TIMEOUT_MS` | Per-run timeout, default 900000 |

Launcher resolution: `aiderBin` → `AIDER_CLI_BIN` → uv/pipx tool bin directory (default `~/.local/bin`, overridable with `UV_TOOL_BIN_DIR`) → Python `Scripts`/`bin` directory → `%APPDATA%/Python/Python3xx/Scripts` (pip `--user`) → `aider` on PATH. If none exists but Python does, the adapter falls back to `python -m aider` (`AIDER_PYTHON` selects the interpreter).

Model resolution: `aiderModel` → `AIDER_MODEL` → `model` in `.aider.conf.yml`. Config files are read along aider's own search path: current directory, git root, home directory.

## Delivery contract

```text
aider --no-check-update --yes-always --no-auto-commits [--model M] [--no-git] [<extraArgs…>] --message-file <promptPath>
cwd   ← aiderCwd
stdin ← closed immediately (no interactive input can block the run)
```

- The prompt **only** travels in the file: `--message-file <path>` is a documented aider input, so Windows command-line limits, cmd.exe quoting and newline encoding never touch the message body.
- `--no-check-update` is mandatory here: `--check-update` is on by default, finds new releases and runs a PyPI upgrade, and `--yes-always` turns that confirmation into a yes. An unattended delivery must not upgrade the global Python environment.
- Outside a git repository `--no-git` is added: `setup_git()` asks "No git repo found, create one…?", and under `--yes-always` that really runs `git init` and writes `.aider*` into `.gitignore`. `aiderGitMode` can explicitly opt back into `git`.
- Credentials are checked before spawn: with no model or no recognizable credential the adapter **does not start** aider. Otherwise `select_default_model()` enters interactive model selection / OpenRouter OAuth, which would hang until the timeout.
- Every delivery writes `data/aider-prompts/<id>.md` (the raw prompt) and `data/aider-receipts.jsonl` (one receipt per delivery), and reports Agent state.
- Timeout (15 minutes by default) terminates that process tree and fails; the prompt file can be reused, but nothing is replayed automatically.
- The adapter injects no permission-widening flags beyond `--yes-always` (no `--no-verify`, no approval bypass, no `--dry-run` pretending success).

## Install and credentials

Official options (pick one; this package only offers copyable commands and never runs them):

```text
python -m pip install aider-install   →  aider-install
uv tool install --force --python python3.12 --with pip aider-chat@latest
pipx install aider-chat
python -m pip install -U --upgrade-strategy only-if-needed aider-chat
powershell -ExecutionPolicy ByPass -c "irm https://aider.chat/install.ps1 | iex"
```

Credentials (aider has no login flow):

| Provider | Environment variable |
| --- | --- |
| OpenAI | `OPENAI_API_KEY` |
| Anthropic | `ANTHROPIC_API_KEY` |
| DeepSeek | `DEEPSEEK_API_KEY` |
| Gemini | `GEMINI_API_KEY` |
| Groq / xAI / OpenRouter / Azure / Cohere / Vertex / Bedrock | `GROQ_API_KEY` / `XAI_API_KEY` / `OPENROUTER_API_KEY` / `AZURE_API_KEY` / `COHERE_API_KEY` / `VERTEXAI_PROJECT` / `AWS_ACCESS_KEY_ID` |
| Local inference (ollama / lm_studio) | No hosted key, only a local endpoint |

They can also live in `.aider.conf.yml` under `api-key:` (as `- provider=key`) or in the git root `.env`. The scan reports only **whether** a provider key exists; it never reads or echoes the value.

## Diagnostics and failure classes

| Class | Symptom | Action |
| --- | --- | --- |
| Not installed | scan `installed: false`, runtime capability `stub` | Copy the install command, restart RabiRoute, rescan |
| No model / no credential | scan `credentials.configured: false` naming the missing variable | Set the provider key or write `.aider.conf.yml` |
| No launcher | delivery fails with "no aider executable entry" | Set `aiderBin`, or install and rescan |
| Missing working directory | delivery fails before spawn | Pick an existing working directory |
| CLI error | exit code plus stderr/stdout summary, classified as install/args/config/git/credential/rate-limit/network | Follow the repair text in that class |
| Timeout | reported after terminating the process tree | Narrow the task or raise `aiderTimeoutMs` |
| Missing session | not applicable: no session concept | Do not try to bind a session id |

Status and evidence: `/api/agent/aider-status` (read-only), `/api/agent-adapters/scan/aider` (read-only scan), `data/aider-receipts.jsonl` (delivery receipts).

## What the scan returns

The scan runs in its own worker and is read-only: no install, no config writes, no creation, no prompt execution.

- `installed`: whether aider was found (launcher or usable `python -m aider`)
- `installCandidates`: launcher candidates, install docs, API-key docs
- `auth`: `loggedIn` means "a credential for the resolved model's provider was detected"; `message` states this is a presence check, not a login state
- `projects`: candidate working directories, with directories that contain `.aider.chat.history.md` first and sorted by recency — that file is the evidence aider really ran there
- `sessions`: **always empty** — there is no bindable session
- `warnings`: no session concept, single delivery path, why `--no-check-update` / `--no-git`, credentials are presence-only, not end-to-end verified
- `aider`: structured detail (CLI, credentials, model, git mode, config/env files, projects, install commands) consumed by this package's card

Project aggregation: candidates come from the route's `aiderCwd`, the Manager state root and its sibling directories (bounded). History location follows aider's own rule — the git root's `.aider.chat.history.md` when the working directory is inside a repository, otherwise the directory's own file.

## Known gaps (why this stays experimental)

1. Aider is not installed on this machine and no model API key is configured, so **no real end-to-end smoke test** has been completed (scan → save → two real deliveries → failure diagnostics).
2. Real delivery is verified against a local stand-in process (transport-level: `--message-file`, argv, receipts, exit-code classification), not against a real model call or real repository behaviour.
3. "Two deliveries into the same session" does not apply: aider has no session, and the adapter must not pretend to satisfy that P0 clause.
4. Model-name → provider inference is heuristic (prefix table); custom/private model names may not resolve, in which case the scan asks for an explicitly configured known provider key.
5. `--yes-always` answers yes to **every** aider confirmation, including ones that widen aider's own approval prompts in some contexts. This package does not disable aider's approval mechanism, but users should know the semantics.

## Version-sensitive points

- `--yes-always`, `--no-check-update`, `--no-git` and `--message-file` are part of the current CLI contract (0.86.2); older builds may only know `--yes`. Rescan and run one real delivery after upgrading aider.
- Default history locations depend on `args.py` internals (git root first). A change there only affects project aggregation, never delivery.
- Launcher layout depends on the install method (uv tool / pipx `~/.local/bin`, pip `Scripts`); rescan after changing install method.
- Interactive onboarding for a missing model/key is aider-internal behaviour; this adapter avoids it with a pre-flight check instead of depending on its error text.
