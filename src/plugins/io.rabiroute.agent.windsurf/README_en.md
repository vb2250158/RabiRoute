[简体中文](./README.md) | English

# Windsurf (Codeium)

**Agent sessions** shows conversations exported by the Cascade transcript hook. Write a draft and choose **Copy message**, then paste and send it in the original conversation. Enter adds a line break. Each draft stays with its session until you reload the page. Copying makes no request to Windsurf.

Hands RabiRoute messages to a **manual handoff** inside the local **Windsurf editor**: write the prompt to a file, put it on the clipboard, open the IDE, and let the human paste it into the Cascade panel and confirm. This package owns the Agent's settings card, discovery, control actions and handoff implementation; metadata declares the real capability and maturity.

Agent Sessions reads exported user and assistant text from Windsurf's `~/.windsurf/transcripts/{trajectory_id}.jsonl` files and pages it by the original trajectory ID. This read-only integration is **experimental**. The user-installed `post_cascade_response_with_transcript` hook creates the files. Send in the original Cascade conversation. [Windsurf Cascade Hooks](https://docs.windsurf.com/de/windsurf/cascade/hooks)

## Why a manual handoff is the only honest option

Windsurf is a VS Code-derived editor from Codeium (now part of Cognition) with the built-in Cascade agent. Findings, verified against the vendor documentation on 2026-12-09:

| Question | Finding | Source |
| --- | --- | --- |
| Is there an official CLI (`windsurf` / `codeium` binary) that can run a prompt headless? | **No agent CLI exists.** "Windsurf Command" is the in-editor Cmd/Ctrl+I inline edit; "Terminal Command" is the same keybinding inside the integrated terminal. Neither is a shell entry point. | <https://docs.windsurf.com/command/windsurf-overview>, <https://docs.windsurf.com/command/plugins-overview> |
| What does `windsurf` on PATH mean? | At most an editor launcher (the uninstall guide mentions adding Windsurf to PATH). It is not an agent, and its argument semantics are undocumented. | <https://docs.windsurf.com/windsurf/advanced> |
| Does Cascade expose a non-interactive entry or a local HTTP/WS endpoint? | **No.** The Cascade panel, the Agent Command Center Kanban and Spaces are all in-IDE surfaces; there is no local port that accepts a prompt. | <https://docs.windsurf.com/windsurf/cascade/cascade>, <https://docs.windsurf.com/windsurf/agent-command-center>, <https://docs.windsurf.com/windsurf/spaces> |
| What direction does Cascade MCP support run? | Cascade **consumes** MCP servers (`mcp_config.json`): Cascade → external tools. It is not an injection channel. | <https://docs.windsurf.com/windsurf/cascade/mcp> |
| Can Cascade Hooks be used as an entry point? | **No.** Hooks are shell commands fired on Cascade events; a pre-hook exit code 2 only **blocks** an action. They observe after the fact (`post_cascade_response`, `post_cascade_response_with_transcript`). | <https://docs.windsurf.com/windsurf/cascade/hooks> |
| Where are readable transcripts? | Native Cascade hook exports are written to ~/.windsurf/transcripts/{trajectory_id}.jsonl. The editor maintains the private conversation store. | [Cascade Hooks](https://docs.windsurf.com/de/windsurf/cascade/hooks) |
| How does authentication work? | Account OAuth or enterprise SSO, performed **inside the IDE**. There is no public local login-state query; the Analytics API uses a server-side team service key for admin reporting, not session control. | <https://docs.windsurf.com/windsurf/accounts/sso-scim>, <https://docs.windsurf.com/windsurf/accounts/api-reference/api-introduction> |

For context: `docs.windsurf.com` is now served by the Devin documentation site. Windsurf 2.0's **Devin Local** agent shares its harness with **Devin CLI**, but Devin CLI is a **separate product** (<https://cli.devin.ai>) and is not an interface exposed by the Windsurf editor. This package does not use it as a fallback; if it is needed, that belongs in a separate `devin` adapter.

Conclusion: the **only owner** is the Windsurf editor process plus the user's own paste action. RabiRoute can prepare the material and bring the editor forward, and cannot enter that chain.

## User-observable contract

| Requirement | Source of truth | Evidence | Forbidden substitute |
| --- | --- | --- | --- |
| A routed message never enters Cascade by itself | `deliver()` only writes a file, copies the clipboard and opens the editor | `data/windsurf/handoff-state.json` keeps `handoffOnly: true` and `injectionConfirmed: false` | Do not claim thread injection or automatic delivery |
| Sessions are not addressable | `sessionBinding: {}` in `agent-adapter.json`; scan returns `sessions: []` | The card states there is no bindable session | Do not render a session picker or store a session ID |
| Login state is never guessed | Scan `auth` reports `required` plus an explanation and **omits `loggedIn`** | `auth.message` names the missing local query | Do not show "signed in" |
| Install and login stay with the user | The card only links the download page and docs | `/api/agent/windsurf-status` is read-only | Do not install, write user-level env vars, or touch `hooks.json` / `mcp_config.json` |
| Reading is read-only | Cascade exports supply user and assistant text | Agent Sessions reads by trajectory ID | Send in the original Cascade conversation |

Owner / lifecycle:

| Object | Owner | RabiRoute may | RabiRoute may not |
| --- | --- | --- | --- |
| A Cascade turn | Windsurf editor process + the user | Prepare a prompt and open the editor | Start a turn or change model, tools, approvals |
| Windsurf install/upgrade | User | Probe documented paths read-only | Install, upgrade, change launch parameters |
| Account and login | User | Report "cannot be determined locally" | Log in, read credentials |
| `hooks.json` / `mcp_config.json` | User | Report whether the file exists | Create or modify it |
| Sessions | Windsurf | Read native exports | Send in the original Cascade conversation |

## Configuration fields

`route-config.json` declares (prefix `windsurf*`):

| Route field | Environment variable | Default | Meaning |
| --- | --- | --- | --- |
| `windsurfCwd` | `WINDSURF_CWD` | Route state root | Passed to the editor as a folder argument; a missing directory fails with `workspace-missing` before any launch |
| `windsurfExe` | `WINDSURF_EXE` | empty | Editor executable; wins over discovery. It **only** launches the editor |
| `windsurfCopyToClipboard` | `WINDSURF_COPY_TO_CLIPBOARD` | `true` | Copy the prompt to the clipboard |
| `windsurfOpenOnNotify` | `WINDSURF_OPEN_ON_NOTIFY` | `true` | Open the editor during a handoff |

Executable resolution: `windsurfExe` → `WINDSURF_EXE` → discovered install candidates (`%LOCALAPPDATA%\Programs\Windsurf`, `%ProgramFiles%\Windsurf`, `%ProgramFiles(x86)%\Windsurf`; macOS `/Applications/Windsurf.app/Contents/MacOS/Windsurf`) → Windows `shell:AppsFolder\Windsurf` → macOS `open -a Windsurf`.

## Handoff contract

```text
1. write data/windsurf-prompts/<id>.txt        (rendered Rabi message, UTF-8)
2. optional: write the clipboard               (Windows Set-Clipboard / macOS pbcopy)
3. optional: open <exe> [<windsurfCwd>]        (detached, not awaited)
4. write data/windsurf/handoff-state.json and report Agent state
```

- An error is raised only when the handoff cannot be prepared: `not-installed` when no editor exists, `workspace-missing` for a bad directory, `clipboard-unavailable` when the copy fails.
- The state file always carries `handoffOnly: true`, `injectionConfirmed: false` and `lastHandoffNextStep`.
- There is no `deliveryId` idempotency key: no message crosses this boundary, so a replay only rewrites a prompt file and copies the clipboard again.

## What the scan returns

The scan runs in an isolated worker and is read-only: it does not install, log in, open the editor or create tasks.

- `installed`: whether a Windsurf editor was found (executable or user-data directory)
- `installCandidates`: executable paths, install directories, PATH launcher, download page and docs
- `auth`: `required: true`, **no `loggedIn`**, explanation only
- `projects`: the Route workspace (Cascade exposes no discoverable workspace index)
- `sessions`: **always empty**
- `warnings`: placeholder notice, missing install, Hooks/MCP direction notes, no end-to-end smoke test
- `windsurf`: structured `ide` / `codeium` / `capabilities` / `blocker` / `failures` / `install` detail for this package's card

## Failure classes

| `kind` | Trigger | Action |
| --- | --- | --- |
| `not-installed` | No editor or executable found | Install from the download page, then rescan |
| `not-logged-in` | Login cannot be determined locally; the user confirms in the IDE | Check the account inside Windsurf |
| `no-injection-entry` | No programmable prompt entry exists (always true here) | Accept the manual handoff or use another adapter |
| `workspace-missing` | `windsurfCwd` is not an existing directory | Choose another directory or leave it empty |
| `open-failed` (including timeout) | The editor failed to launch or timed out | Start Windsurf manually and paste |

## Known limits

1. **No delivery entry**: Windsurf offers no agent CLI, local prompt API or injectable session interface. This is a product gap, not a verification gap.
2. **Reading scope**: Session listing covers the Cascade hook exports the editor has retained. Private storage, expired transcript files and sessions predating hook installation are outside that coverage.
3. **Login cannot be determined**: there is no local login-state query.
4. **No smoke test on a real install**: Windsurf is not installed on the development machine (`Get-Command windsurf` empty; `~/.codeium`, `~/.windsurf`, `%APPDATA%\Windsurf` all absent), so probes follow the documented locations only.
5. **Clipboard supports Windows and macOS only**: Linux writes the file and reports a warning.

## Future upgrade path (not implemented now)

- If the vendor publishes a programmable Cascade entry (CLI or local API), move `experimental` → `verified` only after session discovery, two same-session deliveries and failure diagnostics pass.
- Using Hooks for after-the-fact observation requires the **user** to install `post_cascade_response_with_transcript` in `~/.codeium/windsurf/hooks.json`. This package never writes that file and never treats a transcript as a delivery receipt.
- Cascade MCP runs Cascade → external tools. Letting Cascade call Rabi capabilities would be an MCP-server integration in the opposite direction and needs separate design.

## Version-sensitive points

- Windsurf install and configuration folders are vendor-private layouts, centralised in `windsurfInstallDirectories` / `resolveWindsurfHome` and overridable via `WINDSURF_HOME` / `CODEIUM_HOME`.
- The names `~/.codeium/windsurf/cascade` and `~/.windsurf/transcripts` come from the official docs; a rename would only zero the counts and never break the handoff.

## Related documentation

- [Standard Agent adapter requirements](../../../docs/agent-adapter-standard-requirements_en.md)
- [Agent integration lessons](../../../docs/agent-adapter-integration-lessons.md)
- [Plugin SDK](../../../plugins/contracts/plugin-sdk/README_en.md)
