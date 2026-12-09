[简体中文](./README.md) | English

# Zed

Hand RabiRoute messages to a human relay in the local **Zed editor**: write the prompt to a file, put it on the clipboard and open the editor, then paste it into the Agent Panel yourself. This package owns the Agent's settings card, scan, control actions and handoff implementation; capabilities and maturity are declared in `agent-adapter.json`.

Current maturity: **stub (placeholder / manual handoff)**. This is not "experimental, not yet verified" — Zed itself **does not accept** outside delivery: it is the ACP client that spawns agent sub-processes and hosts the session. The gap is a product capability, not our verification progress.

## Key finding: Zed is the ACP client, not the server

**Zed is an ACP client (host), not an ACP server, so RabiRoute cannot inject into it.**

- The ACP specification states that when the user connects to an agent, **the editor boots that agent as a sub-process** and all communication happens over stdin/stdout; one connection can carry several concurrent sessions.
  <https://agentclientprotocol.com/get-started/architecture>
- Zed's External Agents page says the same: External Agents run through **their own process**, and "Zed hosts the thread in the Agent Panel". Zed renders the thread; the agent owns its runtime, auth, models and tools.
  <https://zed.dev/docs/ai/external-agents>
- The only custom-agent configuration is `agent_servers` in settings.json, and its content is a **command for Zed to run** (`type: "custom"`, `command`, `args`, `env`) — the direction is always Zed → agent.
  <https://zed.dev/docs/ai/external-agents#custom-agents>
- Extension-provided agents were deprecated in Zed v1.5.0 in favour of the ACP Registry, so no extension seam exists either.
  <https://zed.dev/docs/extensions/agent-servers>
- All three agent paths (Zed Agent, External Agents, Terminal Threads) can only start threads inside the editor.
  <https://zed.dev/docs/ai/agents>, <https://zed.dev/docs/ai/terminal-threads>

Conclusion: **the only owner is the Zed editor process plus the user's own paste action.** RabiRoute can prepare the material and bring the editor to the foreground, and cannot enter that path.

> Reverse integration (letting Zed start RabiRoute as an ACP agent) is a different product direction: it requires RabiRoute to implement an ACP **server** and the user to register it under `agent_servers`, so Zed calls RabiRoute instead of RabiRoute delivering to Zed. This package neither implements nor claims it.

## Verified facts (2026-12-09)

| Question | Finding | Source |
| --- | --- | --- |
| Windows support, executable name, installation | **Native support**: Windows 11 22H2+, Windows 10 1903+, 64-bit. Install from the download page or `winget install -e --id ZedIndustries.Zed`. The CLI ships with the installer as `zed.exe` at `<install>\bin\zed.exe` (the packaging script moves `cli.exe` there); add the install directory to PATH or use the full path. | <https://zed.dev/docs/installation>, <https://zed.dev/docs/reference/cli> |
| Non-interactive agent entry (`zed --agent`, `zed acp`, MCP server mode)? | **None.** The complete option list is `-w/--wait`, `-n/--new`, `-a/--add`, `-r/--reuse`, `-e/--existing`, `--diff`, `--foreground`, `--user-data-dir`, `-v/--version`, `--completions`, `--uninstall`, `--zed`, plus `-` to open stdin in a temporary buffer. There is no agent, acp, headless or prompt sub-command. `zed: acp registry` is a command-palette action inside the editor, not a shell entry. In Zed, MCP is a tool source **for** agents, not a message inlet. | <https://zed.dev/docs/reference/cli>, <https://zed.dev/docs/ai/mcp> |
| Does the Agent Panel talk ACP, and on which side? | **Yes, and Zed is the client.** It starts agent sub-processes from `agent_servers` over stdin/stdout and hosts the thread UI; the agent is the child process (server). | <https://agentclientprotocol.com/get-started/architecture>, <https://zed.dev/docs/ai/external-agents> |
| Where do conversations/threads live? | Data directory: `%LOCALAPPDATA%\Zed` on Windows, `~/Library/Application Support/Zed` on macOS, `$XDG_DATA_HOME/zed` on Linux; local SQLite databases in `<data>\db` named `0-<channel>`; ACP Registry agents in `<data>\external_agents`; logs in `<data>\logs\Zed.log`. The config directory is separate: `%APPDATA%\Zed` on Windows (this is where `settings.json` lives), `~/.config/zed` on macOS/Linux. Paths come from the official troubleshooting page and upstream `crates/paths/src/paths.rs`; **the table schema is undocumented**, so this package only counts files — it never opens, parses or lists sessions. | <https://zed.dev/docs/troubleshooting>, <https://zed.dev/docs/reference/cli> (`--user-data-dir` defaults) |
| Authentication | **Signing in is not required** to use the editor. Sign-in (GitHub OAuth) only gates real-time collaboration and Zed-provided models; you can also bring provider API keys or run local models. The scan never claims a login state because no public local sign-in probe exists. | <https://zed.dev/docs/authentication>, <https://zed.dev/docs/ai/use-api-access>, <https://zed.dev/docs/ai/use-a-local-model> |

Machine check on this host (same session): `Get-Command zed` finds nothing; `%USERPROFILE%\.zed`, `%APPDATA%\Zed`, `%LOCALAPPDATA%\Zed`, `%LOCALAPPDATA%\Programs\Zed` and `%ProgramFiles%\Zed` all do not exist (Zed is not installed); `winget` is available. The real probe reports `installed=false`, `blocker=not-installed`, and every capability closed.

## Observable contract

| Requirement | Source of truth | Evidence | Forbidden substitute |
| --- | --- | --- | --- |
| A routed message never reaches the Agent Panel by itself | `deliver()` only does "write file + clipboard + open editor" | `data/zed/handoff-state.json` holds `handoffOnly: true` and `injectionConfirmed: false` | No thread-injection or automatic-delivery claims |
| Threads are not addressable | `sessionBinding: {}` in `agent-adapter.json`; scan returns `sessions: []` | Card shows "This Agent has no bindable session" | No session picker, no stored thread ID |
| Login state is never guessed | `auth` carries only `required` and a message, **never `loggedIn`** | `auth.message` explains the missing local probe | Never shows "signed in" |
| The ACP role is not overstated | `capabilities.acpRole: "client"`, `acceptsExternalInjection: false` | Scan detail and the `acp` field of `/api/agent/zed-status` | `agent_servers` is never described as an injection channel |
| This package never installs or signs in | The card only links the download page and docs | `/api/agent/zed-status` is read-only | No install, no user-level env vars, no `settings.json` writes |
| Local evidence is read-only | `<data>\db` and `<data>\external_agents` are counted only | Status endpoint and scan detail | No SQLite access, no thread content, no `agent_servers` `command`/`args`/`env` |

Owner / lifecycle:

| Object | Owner | What RabiRoute may do | Must not do |
| --- | --- | --- | --- |
| Agent Panel / Terminal Thread turns | Zed editor process + user | Prepare the prompt and open the editor | Start a thread, or touch model/tool/approval state |
| External agent sub-processes (ACP) | Zed (starts and stops them per `agent_servers`) | List entry names read-only | Start, stop or rewrite commands and env |
| Zed install and upgrade | User | Read install paths and `zed --version` | Install, upgrade or change launch arguments |
| Account and sign-in | User | Report "cannot be determined locally" | Sign in for the user, read credentials |
| `settings.json` | User | Parse `agent_servers` entry names read-only | Create, modify or write back |
| Threads | Zed (not exposed) | Count `0-*` files in `<data>\db` | List sessions, read content, bind IDs |

## Configuration

Declared by `route-config.json` (`zed*` prefix):

| Route field | Env var | Default | Purpose |
| --- | --- | --- | --- |
| `zedCwd` | `ZED_CWD` | Route state root | Passed as `zed <dir>` when opening; a missing directory fails with `workspace-missing` before launch |
| `zedExe` | `ZED_EXE` | empty | Prefer the `zed` CLI path; the GUI binary is accepted too (then no directory argument is passed). Wins over discovery |
| `zedCopyToClipboard` | `ZED_COPY_TO_CLIPBOARD` | `true` | Copy the prompt to the clipboard |
| `zedOpenOnNotify` | `ZED_OPEN_ON_NOTIFY` | `true` | Open the editor during the handoff |

Resolution order for the executable: `zedExe` → `ZED_EXE` → discovered CLI (Windows `%LOCALAPPDATA%\Programs\Zed\bin\zed.exe`, `%ProgramFiles%\Zed\bin\zed.exe`; macOS `/Applications/Zed.app/Contents/MacOS/cli`; Linux `<install>/bin/zed` or `zeditor`) → discovered GUI binary (`Zed.exe` / `zed`, **without a directory argument**) → `zed` on PATH → Windows `shell:AppsFolder\Zed` / macOS `open -a Zed`.

## Handoff contract

```text
1. Write data/zed-prompts/<id>.txt       (rendered Rabi message, UTF-8)
2. Optional: copy to the clipboard       (Windows Set-Clipboard / macOS pbcopy)
3. Optional: open the editor zed <cwd>   (detached, not awaited; only the CLI takes a directory)
4. Write data/zed/handoff-state.json and report Agent state
```

- A missing editor fails with `not-installed`, a missing directory with `workspace-missing`, a clipboard failure with `clipboard-unavailable`, and a launch timeout folds into `open-failed`.
- The state file always records `handoffOnly: true` and `injectionConfirmed: false`, plus `lastHandoffNextStep` describing what the user does next.
- There is no `deliveryId` idempotency key: no message crosses this boundary, so a replay only rewrites a prompt file and copies the clipboard again.

## What the scan returns

The scan runs in its own worker and is read-only: it never installs, signs in, opens the editor or creates a thread.

- `installed`: a Zed CLI, GUI binary or data directory was found
- `installCandidates`: CLI paths, GUI paths, install directories, PATH launcher, download page and docs
- `auth`: `required: true`, **no `loggedIn`**, message only
- `projects`: the Route working directory (Zed exposes no public project index)
- `sessions`: **always empty**
- `warnings`: placeholder notice, not-installed hint, missing-CLI hint, `agent_servers` direction note, count-only note, unverified end-to-end
- `zed`: structured `cli` / `editor` / `layout` / `agentServers` / `capabilities` / `blocker` / `failures` / `install` detail for this card

The Manager additionally publishes `GET /api/agent/zed-status` (read-only) and `POST /api/agent/zed-open` (opens the editor only). There is no delivery, thread or turn endpoint.

## Failure classes

| `kind` | Trigger | Action |
| --- | --- | --- |
| `not-installed` | No editor, GUI binary or data directory found | Install from the download page and rescan |
| `not-logged-in` | Sign-in cannot be determined locally | Confirm the account, API key or local model in the editor |
| `no-injection-entry` | No programmable prompt entry (always true here) | Accept the manual handoff or use another Agent end |
| `cli-missing` | Only the GUI binary was found | Add the install directory to PATH or set the CLI path |
| `workspace-missing` | `zedCwd` is not an existing directory | Change the directory or leave it empty |
| `clipboard-unavailable` | Clipboard write failed or is unimplemented | Open the prompt file and copy manually |
| `open-failed` (incl. timeout) | Launch failed or timed out | Start Zed manually, then paste |

## Known gaps (why this stays `stub`)

1. **No delivery entry**: Zed is the ACP client and exposes no local port, socket, CLI sub-command or extension seam that accepts a prompt. This is a product gap, not verification progress.
2. **Threads cannot be listed**: the Agent Panel owns them and the `<data>\db` schema is undocumented, so this package counts files only.
3. **Sign-in cannot be detected**: no public local probe exists.
4. **No end-to-end smoke test on a real install**: Zed is not installed on this machine, so the probe paths follow the official docs and upstream `crates/paths` only.
5. **Clipboard is implemented for Windows and macOS only**: Linux writes the file and warns.
6. **The GUI binary gets no directory argument**: `Zed.exe` / `zed` argv semantics are undocumented, so the workspace is only passed to the CLI.

## Future upgrade path (not done now)

- If the vendor ships a programmable prompt entry (local API, non-interactive CLI sub-command), promote from `experimental` to `verified` by adding thread discovery, two deliveries into the same thread and failure diagnosis.
- To let Zed use RabiRoute, the correct direction is implementing an ACP **server** and letting the user register it under `agent_servers`; that is "Zed calls RabiRoute", the opposite direction, and this package never writes that file.
- `agent_servers.env` is a legitimate place for provider credentials; this package reads entry names only.

## Version-sensitive points

- Windows install directories (per-user `%LOCALAPPDATA%\Programs\Zed`, machine-wide `%ProgramFiles%\Zed`) and the CLI location (`bin\zed.exe`) come from upstream's Inno Setup and packaging scripts; they live in `zedInstallDirectories` / `zedCliExecutableCandidates`.
- `%APPDATA%\Zed` (config) and `%LOCALAPPDATA%\Zed` (data) come from upstream `crates/paths/src/paths.rs`; `ZED_CONFIG_DIR` / `ZED_USER_DATA_DIR` override them.
- The `0-<channel>` database naming and the `external_agents` directory also come from upstream source; a rename only zeroes the counters and does not affect the handoff.
- If the ACP direction ever changes (for example Zed adds a local inlet for outside deliveries), the capability declaration must be updated in the same change — delivery must never be enabled silently behind the old declaration.

## Related docs

- [Standard Agent adapter requirements](../../../docs/agent-adapter-standard-requirements.md)
- [Agent adapter integration: lessons and verification](../../../docs/agent-adapter-integration-lessons.md)
- [Plugin SDK](../../../plugins/contracts/plugin-sdk/README.md)
