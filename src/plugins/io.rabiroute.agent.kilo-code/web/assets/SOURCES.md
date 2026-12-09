# Agent artwork and sources of record

This icon identifies the Kilo Code Agent adapter in the Agent routing list. It is
drawn locally and displayed at its natural proportions.

| Asset | Source |
| --- | --- |
| kilo-code.svg | Original vector drawn for this package (a terminal window with a bolt). It is **not** the Kilo Code product logo and does not reproduce any vendor mark. |

License: MIT, same as this package. No third-party artwork is bundled here; if a
vendor logo is added later, record the exact upstream URL and license in this file
first.

## Where the adapter facts come from

These are the sources of record for the behaviour this package claims. They are
recorded here because the adapter must not invent a protocol. All of them were
checked on 2026-12-09.

| Fact | Source |
| --- | --- |
| Official CLI package `@kilocode/cli` (MIT, repository `Kilo-Org/kilocode`, `bin` = `kilo` and `kilocode`) | https://www.npmjs.com/package/@kilocode/cli |
| `kilo run --help` (`--session`, `--format json`, `--dir`, `--model`, `--agent`, `--title`, `--auto`, `--attach`) and `kilo session list --help` (`--format json`, `-a/--all`, `-n`, `-s`) | https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/test/cli/help/__snapshots__/help-snapshots.test.ts.snap |
| An unknown `--session` id prints "Session not found" and exits 1; stdin is consumed as prompt input; `--format json` emits one `{type,timestamp,sessionID,...}` line per event; a headless run without `--auto` auto-rejects permission asks ("pass --auto for autonomous use") | https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/cli/cmd/run.ts |
| `session list` JSON row shape `{id,title,updated,created,projectId,directory,status,project?}`; `list()` is directory-scoped and `--all` uses `listGlobal()`; an empty list prints nothing | https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/cli/cmd/session.ts |
| Storage layout app name `kilo`: data `$XDG_DATA_HOME/kilo`, config `$XDG_CONFIG_HOME/kilo` or `KILO_CONFIG_DIR`, cache `$XDG_CACHE_HOME/kilo`, log `<data>/log` | https://github.com/Kilo-Org/kilocode/blob/main/packages/core/src/global.ts |
| Database `<data>/kilo.db` for the public channel, `<data>/kilo-<channel>.db` for dev channels, `KILO_DB` override, `KILO_DISABLE_CHANNEL_DB=true` | https://github.com/Kilo-Org/kilocode/blob/main/packages/core/src/database/database.ts |
| Provider credentials in `<data>/auth.json` (0600, `type` = `oauth` / `api` / `wellknown`); the Kilo account credential is excluded from that file | https://github.com/Kilo-Org/kilocode/blob/main/packages/opencode/src/auth/index.ts |
| `xdg-basedir` has no Windows special case, so on Windows the data directory is `<home>\.local\share\kilo` unless `XDG_DATA_HOME` is set | https://www.npmjs.com/package/xdg-basedir |
| VS Code extension identity `kilocode.kilo-code` | https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-vscode/package.json |
| The extension bundles the same CLI and runs `serve --port 0` with `KILO_DISABLE_CHANNEL_DB=true`, so the IDE and CLI share `kilo.db` and `auth.json` | https://github.com/Kilo-Org/kilocode/blob/main/packages/kilo-vscode/src/services/cli-backend/server-manager.ts |
