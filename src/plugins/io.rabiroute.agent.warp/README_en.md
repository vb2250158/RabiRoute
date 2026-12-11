[简体中文](./README.md) | English

# Warp

Hands RabiRoute messages to a manual relay inside the local **Warp** app: write the prompt
file, put it on the clipboard, open a Warp window, and paste it yourself. This package owns
the Agent's settings card, scan, control actions and handoff implementation; its capability
and maturity are declared by `agent-adapter.json`.

Agent Sessions reads the Warp Desktop and Warp Agent CLI `warp.sqlite` stores to list locally saved conversations. It pages user and assistant text from the original conversation's root task and derives titles from native messages when older versions have no saved summary. This read-only integration is **experimental**. Send in the original Warp conversation. [Warp storage source](https://github.com/warpdotdev/warp/blob/main/app/src/persistence/agent.rs)

Expand a parent conversation to see local child agents with saved transcripts in the same Warp profile. Each child opens its own history by original conversation ID. View remote children in Warp's native interface. [Warp child agent orchestration](https://docs.warp.dev/platform/orchestration/)

## Market position: why a manual handoff is the only option

Warp is an agentic terminal written in Rust; the vendor describes it as "the agentic
development environment". Findings verified on 2026-12-09 against the vendor documentation
and the public issue tracker:

| Question | Verified answer | Source |
| --- | --- | --- |
| Is Windows supported? How is it installed, and what is the executable called? | **Yes**, Windows x64 and ARM64 (Win10 1903+ / ConPTY). Install with the installer or `winget install Warp.Warp`; it then appears in the Start menu. The vendor **publishes no Windows executable path**, so this package does not guess where `Warp.exe` lives. | <https://docs.warp.dev/getting-started/quickstart/installation-and-setup> |
| Is there a **non-interactive** agent entry? | **Not in `warp`.** `warp` is an interactive TUI. Its flags are `--api-key`, `--auto-approve`, `--clear-provider-api-key`, `--help`, `--resume <CONVERSATION_TOKEN>`, `--set-provider-api-key`, `--version`. The docs say flags either change how the CLI starts "or make it perform a one-off action and exit", and the only one-off actions are version/help/provider-key management — **there is no "run a prompt and exit" flag**. `--resume` merely reopens the TUI session. | <https://docs.warp.dev/agents/cli/reference/>, <https://docs.warp.dev/agents/cli/quickstart/> |
| Then what is `oz`? | The **Oz CLI** (binary `oz`, previously `warp-cli`), which Warp labels "a supported legacy interface" for its cloud platform. It does have `oz agent run --prompt "..."`, but each invocation **starts a fresh run** and never enters the conversation you see in Warp; there is no standalone Windows package either — it ships with the Warp app. This package does **not** adopt it; see "Future upgrade path". | <https://docs.warp.dev/agents/cli/oz-cli/> |
| A local HTTP/WebSocket API? | **None.** Warp exposes no local port that accepts a prompt. The requests for pane input and stable session IDs are still open, and a Warp triager confirms API keys cover cloud agent runs "in the opposite direction" with no chat-completions surface for external harnesses. | <https://github.com/warpdotdev/warp/issues/8741>, <https://github.com/warpdotdev/warp/issues/13375> |
| Can the `warp://` deep link deliver a message? | **No.** The vendor states it does **not** "Run a shell command, script, or agent prompt in the new tab or window" and cannot "Target or control an already-open tab or pane". It opens windows, tabs, Tab Configs, Settings and Drive objects only. | <https://docs.warp.dev/terminal/more-features/uri-scheme/> |
| Can MCP be an injection channel? | **No, the direction is reversed.** The Warp Agent *consumes* MCP servers (`~/.warp/.mcp.json`), i.e. Agent → external tools. | <https://docs.warp.dev/agents/capabilities/mcp/> |
| Are there lifecycle hooks? | **No.** A Warp contributor confirms there is no equivalent user-defined lifecycle hook API for the native Oz agent, and the string "hook" does not occur anywhere in the agents documentation set. | <https://github.com/warpdotdev/warp/issues/15673> |
| Where do native conversations live? | The desktop app and Warp Agent CLI each maintain a local warp.sqlite, with indexed native conversations and persisted task records. | [Warp storage source](https://github.com/warpdotdev/warp/blob/main/app/src/persistence/agent.rs) |
| How does authentication work? | A Warp account (browser + verification link / device code sign-in), or `WARP_API_KEY` (equivalent to `--api-key`) for automation. Warp owns the login state; there is **no public local login probe**, so this package neither guesses it nor shows "signed in". | <https://docs.warp.dev/agents/cli/quickstart/>, <https://docs.warp.dev/agents/cli/reference/> |

Conclusion: **the only real owner is the Warp app (or the interactive `warp` TUI) plus the
user's own paste action.** RabiRoute can only prepare the material and bring Warp forward; it
cannot enter that path.

## Key determination

| Candidate entry | Can it hand one Rabi message to the Warp Agent? | Verdict |
| --- | --- | --- |
| `warp` CLI | No: an interactive TUI with no one-shot prompt flag | Human input only |
| `warp --resume <token>` | No: still opens a TUI waiting for input | Not delivery |
| `warp://action/new_window` | No: the vendor states it runs no command or prompt and cannot target open panes | Used only to open a window |
| Oz CLI `oz agent run --prompt` | It would execute a run, but always a fresh one, on the legacy cloud CLI | **Not adopted** (see below) |
| `oz run message send` | Needs sender/recipient run IDs; a cloud orchestration inbox between runs | Not delivery into the conversation the user sees |
| MCP / hooks | Reversed direction / does not exist | Unavailable |

## User-observable contract

| Requirement | Source of truth | Evidence | Forbidden substitute |
| --- | --- | --- | --- |
| A routed message never enters the Warp Agent by itself | `deliver()` only writes a file, copies the clipboard and opens Warp | `handoffOnly: true` and `injectionConfirmed: false` in `data/warp/handoff-state.json` | No thread-injection or automatic-delivery claims |
| Route delivery is manual | `sessionBinding: {}` in `agent-adapter.json` | The route card has no bindable delivery target. Agent Sessions reads history by original ID | Send in the original Warp conversation |
| Login state is never guessed | The scan's `auth` carries `required` and a message only, **no `loggedIn`** | `auth.message` explains the missing local probe | Never show "signed in" |
| A CLI on PATH is not a delivery channel | `warp` / `oz` are reported as discoveries; capabilities stay `canDeliverPrompt: false` | `warp.cli.interactiveOnly: true`, `warp.surfaces.*` | Never treat `warp` on PATH as a delivery path |
| Install and login stay outside this package | The card only links the download page and docs | `/api/agent/warp-status` is read-only | No installs, no user-level env vars, no writes to `settings.toml` / `.mcp.json` |
| Local traces are read-only | Original app and CLI databases | Agent Sessions reads saved user and assistant text | Browsing leaves Warp state untouched |

Owner / lifecycle:

| Object | Owner | What RabiRoute may do | What it must not do |
| --- | --- | --- | --- |
| Warp Agent turn | The Warp app pane or interactive `warp` TUI, plus the user | Prepare the prompt and open Warp | Start a turn, touch model/tools/approvals |
| Warp install and upgrade | The user / each installer (winget, install script, brew, apt) | Read-only probing of documented paths and launchers | Install, upgrade, change startup configuration |
| Account and login | The user | Report "cannot be determined locally" | Sign in on the user's behalf, read `WARP_API_KEY` or credentials |
| `settings.toml` / `.mcp.json` / `skills` | The user | Check existence only | Create or modify |
| Conversations | Warp | List and read locally retained conversations | Send in the original Warp conversation |

## Configuration fields

Declared by `route-config.json` (prefix `warp*`):

| Route field | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `warpCwd` | `WARP_CWD` | Route state root | Passed as the folder when opening Warp; a missing folder fails with `workspace-missing` before any launch |
| `warpExe` | `WARP_EXE` | empty | App executable; takes precedence over discovery. It **only starts Warp** |
| `warpCopyToClipboard` | `WARP_COPY_TO_CLIPBOARD` | `true` | Copy the prompt to the clipboard |
| `warpOpenOnNotify` | `WARP_OPEN_ON_NOTIFY` | `true` | Open Warp automatically on handoff |

> `WARP_*` are this package's route field names and are unrelated to Warp's own
> `WARP_API_KEY` / `WARP_TUI_DISABLE_AUTOUPDATE`, which this package never reads or writes.

Launch order (`planWarpLaunch`, shared by the Gateway handoff and the Manager action):

1. `warpExe` exists → launch it, passing the workspace as an argument
2. Windows → documented `Start-Process` on `warp://action/new_window?path=<encodeURIComponent(cwd)>`
3. macOS → `open -a Warp [cwd]`
4. Linux → `xdg-open <warp://…>`

**Every branch only opens a window**: the deep link carries no command and no prompt, and
`$args[0]` keeps the workspace path out of the command string.

## Handoff contract

```text
1. Write data/warp-prompts/<id>.txt          (the rendered Rabi message, UTF-8)
2. Optional: copy to the clipboard           (Windows Set-Clipboard / macOS pbcopy)
3. Optional: open Warp (order above)         (detached, not awaited)
4. Write data/warp/handoff-state.json and report Agent state
```

- Only a failure of all three reports an error: a missing app is `not-installed`, a missing
  folder is `workspace-missing`, and a clipboard failure is `clipboard-unavailable`.
- The state file always records `handoffOnly: true`, `injectionConfirmed: false` and a
  `lastHandoffNextStep` describing what the user must do next.
- There is no `deliveryId` idempotency key: no message crosses this boundary, so a replay only
  rewrites a prompt file and copies the clipboard again.
- Every spawn attaches an `error` listener, so a missing PowerShell or `xdg-open` cannot
  surface as an uncaught exception in the host process.

## What the scan returns

The scan runs in an isolated worker and is read-only: no installs, no login, no Warp launch,
no task creation.

- `installed`: whether Warp was found (executable, documented folder or the Agent CLI)
- `installCandidates`: app executable, documented folders, CLI launcher, `warp`/`oz` on PATH,
  download page and docs
- `auth`: `required: true`, **no `loggedIn`**, message only
- `projects`: the route workspace (Warp has no discoverable workspace index)
- `sessions`: **always empty**
- `warnings`: stub notice, not-installed notice, CLI-without-app, missing Windows path,
  MCP/settings direction notes, and no end-to-end smoke test
- `warp`: structured `app` / `cli` / `surfaces` / `capabilities` / `blocker` / `failures` /
  `install` detail for this card

`surfaces` pins every "looks usable" entry as data:

```json
{
  "agentCli": "interactive-tui-only",
  "uriScheme": "launcher-only",
  "hooks": "unavailable",
  "mcp": "consumed-by-agent",
  "localApi": "unavailable",
  "legacyOzCli": "documented-but-not-adopted"
}
```

## Failure classes

| `kind` | Trigger | Action |
| --- | --- | --- |
| `not-installed` | No Warp app found | Install from the download page, then rescan |
| `not-logged-in` | Login cannot be determined locally | Confirm the account inside Warp |
| `no-injection-entry` | No programmable prompt entry exists (always true here) | Accept the manual handoff, or use another Agent |
| `workspace-missing` | `warpCwd` is not an existing folder | Pick another folder or leave it empty |
| `clipboard-unavailable` | Clipboard write failed | Open the prompt file and copy manually |
| `open-failed` (incl. timeout) | Warp launch failed | Start Warp manually and paste |

## Known limits

1. **No delivery entry**: the Warp agent TUI is interactive only, `warp://` explicitly runs no
   prompt, and there is no local HTTP surface or hook. This is a product gap, not verification
   progress.
2. **Reading scope**: The list covers locally retained conversations. Cloud-only conversations enter that scope when Warp restores and persists them locally.
3. **No login detection**: there is no local login-state probe.
4. **No smoke test on a real install**: Warp is not installed on this machine
   (`Get-Command warp` empty, neither `~/.warp` nor `%APPDATA%\Warp` exists), so the probes
   follow documented locations only.
5. **Unknown Windows executable path**: the vendor publishes only "Start menu" and winget, so
   launching uses the `warp://` deep link instead of guessing an install directory.
6. **Clipboard implemented for Windows and macOS only**: Linux writes the file and warns.

## Future upgrade path (not done now)

- **Oz CLI `oz agent run --prompt`**: genuinely non-interactive, but (a) the vendor labels it a
  legacy interface, (b) every invocation starts a new run with no entry that continues "the
  conversation you see in Warp", and (c) on Windows it depends on the Warp app install. If it
  is ever adopted it should be a **separate cloud/automation adapter** (for example `warp-oz`)
  starting at `experimental` — not a second path inside this package, which would violate
  "one adapter, one real message execution path".
- If the vendor ships a non-interactive Warp Agent entry (for example a one-shot prompt flag on
  `warp`), follow `experimental` → `verified` and add session discovery, two deliveries into the
  same conversation, and failure diagnostics.
- Letting the Warp Agent call Rabi capabilities through MCP is MCP-server-side integration,
  the opposite direction from this adapter, and needs its own design.
- Remote Control only publishes *third-party* CLI agent sessions (Claude Code, Codex, OpenCode)
  to the cloud, requires a manual `/remote-control` click, has no public programmatic API, and
  cannot publish Warp's own Agent conversations.

## Version-sensitive points

- Documented paths and CLI launcher locations are vendor-private layout, centralised in
  `warpRootSets` / `warpAgentCliPaths`; a rename after an upgrade only makes probing miss and
  never breaks the handoff.
- The `warp` flag table is this adapter's key premise. If Warp adds a non-interactive prompt
  flag, update the notes in `warpDiscovery.ts`, `surfaces.agentCli` and this README together
  instead of only changing code.
- The vendor gives no example of how the `warp://action/new_window?path=` query should be
  encoded; this package uses standard `encodeURIComponent`, so a version that rejects percent
  encoding only needs `warpHandoffUri` changed.

## Related documentation

- [Standard Agent adapter requirements](../../../docs/agent-adapter-standard-requirements_en.md)
- [Agent integration: history, correct boundaries and verification manual](../../../docs/agent-adapter-integration-lessons_en.md)
- [Plugin SDK](../../../plugins/contracts/plugin-sdk/README.md)
