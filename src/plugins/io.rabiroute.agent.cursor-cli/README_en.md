[简体中文](./README.md) | English

# Cursor CLI

Delivers RabiRoute messages to a specific session of the local **Cursor CLI** (`cursor-agent`). This package owns the adapter's settings card, scan, status and delivery implementation. Manager and Gateway share the same native plugin profile; disabling the package rejects new work and keeps the original sessions and external execution owner.

## Maturity

`experimental`. Verified locally:

- The official installer entry points, launcher names, install roots and per-version layout.
- Real output of `cursor-agent --version`, `--help`, `status --format json` and `about --format json`.
- The real signed-out error: `Error: Authentication required. Please run 'agent login' first, or set CURSOR_API_KEY environment variable.`
- `create-chat` prints a chat UUID.

**Not verified**, which is why the adapter stays experimental: continuing a real `--resume` turn after sign-in, two real model responses in the same chat, long Chinese messages through the Windows `.cmd`/`.ps1` shims, and a delivery against a real installation. The test suite covers "mint one chat, reuse it for two deliveries, classify failures" with a mock CLI.

## Verified upstream contract

Sources: [Cursor CLI docs](https://cursor.com/docs/cli), the Windows installer at `https://cursor.com/install?win32=true`, the POSIX installer at `https://cursor.com/install`, and the `--help` output of Cursor CLI 2026.12.04-3564be9.

| Item | Fact |
| --- | --- |
| Windows install | `irm 'https://cursor.com/install?win32=true' \| iex` |
| macOS/Linux install | `curl https://cursor.com/install -fsS \| bash` |
| Windows install root | `%LOCALAPPDATA%\cursor-agent` with `cursor-agent.exe\|.cmd\|.ps1`, `agent.*` aliases and `versions\<build>` |
| POSIX install root | `~/.local/share/cursor-agent/versions/<build>/cursor-agent`, linked to `~/.local/bin/cursor-agent` and `agent` |
| Executable | `cursor-agent` (`agent` is the same program) |
| Headless | `-p\|--print` plus `--output-format text\|json\|stream-json` |
| Sessions | `--resume [chatId]`, `--continue`; `create-chat` mints and prints an id |
| Workspace | `--workspace <path-or-name>` (no `--cwd`); defaults to the process cwd |
| Auto-approval | `--force`/`--yolo`, `--trust` (used by default for unattended runs) |
| Auth state | `status --format json` → `{ "isAuthenticated": boolean, "status": "unauthenticated" \| ... }` |
| Login | `cursor-agent login` (`NO_OPEN_BROWSER=1` prints the URL), or `CURSOR_API_KEY` |
| CLI config | `~/.cursor/cli-config.json` (override with `CURSOR_CONFIG_DIR`) |

Scanning probes the **CLI and the desktop editor separately**: the desktop app usually lives in `%APPDATA%\Cursor` / `%LOCALAPPDATA%\Programs\cursor`, `~/Library/Application Support/Cursor` on macOS and `~/.config/Cursor` on Linux. The desktop app's workspaces, history and login belong to the desktop app; this adapter only drives the CLI.

## Session model

`cursor-agent ls` and `resume` are interactive pickers with no machine-readable listing, so session truth is this adapter's **chat ledger** plus a chat id already bound on the route:

1. Route field `cursorChatId` set → `--resume=<cursorChatId>`.
2. Otherwise look up `dataDir/cursor-cli/chats.json` by the normalized workspace and reuse the hit.
3. Otherwise mint one id with `create-chat`, persist it, then deliver; a second delivery from the same workspace reuses that id.
4. If `--resume` reports a missing or expired chat, keep the original ID and ask the user to choose a session before submitting again.

The chat UUID is the identity; `cursorThreadName` is display text and ambiguity resolution only.

## Configuration

| Field | Environment | Meaning |
| --- | --- | --- |
| `cursorThreadName` | `CURSOR_THREAD_NAME` | Display name, default `Cursor CLI` |
| `cursorChatId` | `CURSOR_CHAT_ID` | Bound chat UUID, may stay empty |
| `cursorCwd` | `CURSOR_CWD` | Workspace used as child cwd and `--workspace` |
| `cursorCliBin` | `CURSOR_CLI_BIN` | Executable path, auto-discovered when empty |

`CURSOR_CLI_ARGS` overrides the default arguments (JSON array or shell-like string, default `-p --output-format json --force --trust`); `CURSOR_CLI_TIMEOUT_MS` and `CURSOR_CLI_CHAT_TIMEOUT_MS` override timeouts.

## Delivery and failure classes

One `cursor-agent` process per admitted delivery, serialized. Failure classes: `not-installed`, `not-logged-in`, `session-not-found`, `workspace-missing`, `timeout`, `cli-error`. Raw CLI text is preserved beside the actionable message.

Windows `.cmd`/`.ps1` shims cannot carry a long UTF-8 argv safely, so a shim launcher only receives a fixed pickup instruction; the original message stays in that delivery's private UTF-8 prompt file whose path travels only in `RABIROUTE_CURSOR_PROMPT_FILE` for the same child. Native executables on macOS/Linux receive the message argument directly.

## After installing

Restart Manager: executable discovery and the login probe run inside the Manager process. The card offers one-click copy of the official install command, the docs link and the login command; it does not run the vendor installer itself (the Windows installer writes a user PATH entry, which stays the user's own action).

## Verification

```text
npx tsc --noEmit -p tsconfig.json
node --import tsx --test src/plugins/io.rabiroute.agent.cursor-cli/src/*.test.ts src/plugins/io.rabiroute.agent.cursor-cli/src/agentAdapters/*.test.ts
```

See [Agent adapter requirements](../../../../docs/agent-adapter-standard-requirements.md) for shared lifecycle and delivery rules.
