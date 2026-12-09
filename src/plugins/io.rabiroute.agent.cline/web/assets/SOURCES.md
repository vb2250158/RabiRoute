# Agent artwork

This icon identifies the Cline Agent adapter in the Agent routing list. It is drawn
locally and displayed at its natural proportions.

| Asset | Source |
| --- | --- |
| cline.svg | Original vector drawn for this package (a terminal robot face plus an online dot). It is **not** the Cline Bot Inc. product logo and does not reproduce any vendor mark. |

License: MIT, same as this package. No third-party artwork is bundled here; if a
vendor logo is added later, record the exact upstream URL and license in this file
first.

## Where the adapter facts come from

These are the sources of record for the behaviour this package claims. They are
recorded here because the adapter must not invent a protocol.

| Fact | Source |
| --- | --- |
| Official CLI package `cline` (Apache-2.0, repository `cline/cline`, maintainers on `@cline.bot`) | https://www.npmjs.com/package/cline |
| Install, one-shot, `--json` NDJSON, `--cwd`, `--id`, `cline history`, hub dashboard | https://github.com/cline/cline/blob/main/apps/cli/README.md |
| `--id <session-id>` means "Resume an existing session by ID" | https://github.com/cline/cline/blob/main/apps/cli/src/commands/program.ts |
| `cline history [--json] [--limit N] [--config dir]` | https://github.com/cline/cline/blob/main/apps/cli/src/commands/history-command.ts |
| `listSessions(limit)` returns `SessionHistoryRecord[]` | https://github.com/cline/cline/blob/main/apps/cli/src/commands/history.ts |
| Data dir `~/.cline/data`, `CLINE_DATA_DIR`, `db/sessions.db`, `settings/providers.json` | https://github.com/cline/cline/blob/main/sdk/packages/shared/src/storage/paths.ts |
| VS Code extension tasks live under `globalStorageFsPath/tasks/<taskId>` | https://github.com/cline/cline/blob/main/apps/vscode/src/core/storage/disk.ts |
| `SessionHistoryRecord` field names (`sessionId`, `workspaceRoot`, `updatedAt`, `metadata.title`) | `@cline/core` 0.2.2 `dist/types/sessions.d.ts` |
