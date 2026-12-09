# Agent artwork

This icon identifies the Roo Code Agent adapter in the Agent routing list. It is drawn
locally and displayed at its natural proportions.

| Asset | Source |
| --- | --- |
| roo-code.svg | Original vector drawn for this package (a terminal frame with code chevrons and a small mascot face). It is **not** the Roo Code product logo and does not reproduce any vendor mark. |

License: MIT, same as this package. No third-party artwork is bundled here; if a vendor
logo is added later, record the exact upstream URL and license in this file first.

## Where the adapter facts come from

These are the sources of record for the behaviour this package claims. They are recorded
here because the adapter must not invent a protocol.

| Fact | Source |
| --- | --- |
| Official CLI `@roo-code/cli` 0.1.17, `bin: {roo: dist/index.js}`, `"private": true` (not published to npm) | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/package.json |
| Installer: `~/.roo/cli` + `~/.local/bin/roo`, Node 20+, macOS arm64 / Linux only, refuses Windows | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/install.sh |
| `--print`, `--output-format`, `--stdin-prompt-stream`, `-w/--workspace`, `--prompt-file`, provider env vars | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/README.md |
| Full flag/subcommand surface: `--session-id`, `-c/--continue`, `--create-with-session-id`, `list sessions\|modes\|models\|commands`, `upgrade` | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/index.ts |
| Resume refuses a prompt: `cannot use prompt or --prompt-file with --session-id/--continue`; resume-with-message only through stdin stream | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/run.ts |
| NDJSON control protocol (`start`/`message`/`cancel`/`ping`/`shutdown`, per-command `taskId`) | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/commands/cli/stdin-stream.ts |
| CLI task store `~/.vscode-mock/global-storage/tasks`, workspace-scoped listing, `resolveWorkspaceResumeSessionId` | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/task-history/index.ts |
| Task entries `tasks/_index.json` + `tasks/<id>/history_item.json` with `id`/`task`/`ts`/`workspace`/`status` | https://github.com/RooCodeInc/Roo-Code/blob/main/packages/core/src/task-history/index.ts |
| CLI config dir `~/.roo` (`cli-settings.json`, `cli-history.json`); settings hold no API key | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/storage/config-dir.ts |
| Provider → env var map; no interactive login | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/utils/provider.ts |
| Session id must be a UUID | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/cli/src/lib/utils/session-id.ts |
| Extension id `RooVeterinaryInc.roo-cline` | https://github.com/RooCodeInc/Roo-Code/blob/main/src/package.json |
| Extension tasks under `<globalStorage>/tasks`, overridable by `roo-cline.customStoragePath` | https://github.com/RooCodeInc/Roo-Code/blob/main/src/utils/storage.ts |
| Roo Code is an MCP **client** (it connects out to MCP servers) | https://github.com/RooCodeInc/Roo-Code/blob/main/apps/docs/docs/features/mcp/overview.md |
| Published CLI assets: `roo-cli-darwin-arm64` / `linux-arm64` / `linux-x64` only (every `cli-v*` release) | https://github.com/RooCodeInc/Roo-Code/releases |
| Internal `@roo-code/ipc` node-ipc bus used by the extension host (not a public entry) | https://github.com/RooCodeInc/Roo-Code/blob/main/packages/ipc/src/ipc-server.ts |

## Name collision warning

npm's unrelated `roo-cli` package (roo.land database tooling) also installs a `roo` bin.
This adapter confirms identity with `roo --help` (expects the "Roo Code CLI" banner) before
it accepts a binary; a same-named foreign `roo` is reported as not detected.
