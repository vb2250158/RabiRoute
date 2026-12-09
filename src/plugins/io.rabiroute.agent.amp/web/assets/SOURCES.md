# Agent artwork

This icon identifies the Amp adapter in the Agent routing list. It is drawn locally and
displayed at its natural proportions.

| Asset | Source |
| --- | --- |
| amp.svg | Original vector drawn for this package (a bolt plus an orbit dot). It is **not** the Amp or Sourcegraph product logo and does not reproduce any vendor mark. |

License: MIT, same as this package. No third-party artwork is bundled here; if a vendor
logo is added later, record the exact upstream URL and license in this file first.

## Where the adapter facts come from

These are the sources of record for the behaviour this package claims. They are recorded
here because the adapter must not invent a protocol. Everything below was read on
2026-12-09; the package README repeats the same links.

| Fact | Source |
| --- | --- |
| Amp is Sourcegraph's terminal agent; the CLI installs from `https://ampcode.com/install.sh` into `~/.amp/bin` and is distributed as a single-file executable | https://ampcode.com/docs/cli · https://ampcode.com/install.sh |
| The npm package is `@ampcode/cli` (`@sourcegraph/amp` is a legacy alias removed after 2026-06-15); it publishes platform binaries such as `@ampcode/cli-win32-x64` | https://registry.npmjs.org/@ampcode/cli · https://ampcode.com/news/npm-package-changes |
| Execute mode `-x` / `--execute` sends one message, waits for the turn, prints the final message and exits; `-ox` runs the same prompt in a cloud orb instead | https://ampcode.com/docs/cli/execute-mode |
| `--stream-json` prints NDJSON and the last line of a failed run is a `result` message with `is_error: true`; exit status is 0 when the turn finished and 1 when the run failed | https://ampcode.com/docs/cli/execute-mode |
| Non-interactive credentials use `AMP_API_KEY` holding a `sgamp_` access token from Settings; the short-lived token stored by `amp login` cannot come from the environment | https://ampcode.com/docs/cli/execute-mode |
| `amp login`, `amp account list`, `amp account switch`, `amp logout` manage CLI accounts | https://ampcode.com/docs/cli |
| A thread is a conversation with a URL `https://ampcode.com/threads/T-…`, shared by the web app, the CLI and the desktop/mobile apps | https://ampcode.com/docs/threads |
| `amp threads continue T-…` attaches the CLI to a thread; `amp threads list/search/label/rename/archive/delete/markdown/export` operate on threads | https://ampcode.com/docs/threads |
| `amp threads continue <id> --execute --stream-json` (prompt on stdin) is exactly what the official SDK builds for `continue: "T-…"`; `continue: true` omits the id | `@ampcode/sdk` 0.1.0-20261209122252-g356eb05 `dist/index.js` `buildCliArgs` |
| `amp threads new [--visibility …]` creates an empty thread and prints its ID | `@ampcode/sdk` `newThread` |
| `--stream-json` message shapes (`system`/`assistant`/`user`/`result`, `session_id`, `result.subtype`, `is_error`, `permission_denials`) | `@ampcode/sdk` `dist/types.d.ts` |
| User settings live in `~/.config/amp/settings.json|jsonc` (`%USERPROFILE%\.config\amp` on Windows), honouring `XDG_CONFIG_HOME`; `amp config edit`, `--settings-file` | https://ampcode.com/docs/cli/settings |
| `--dangerously-allow-all` and `--no-archive-after-execute` exist and are opt-in flags | `@ampcode/sdk` `buildCliArgs` flag set |
| The docs route Windows support through WSL; the npm package nonetheless ships a win32-x64 binary | https://ampcode.com/docs/cli · https://registry.npmjs.org/@ampcode/cli |
