[简体中文](./README.md) | English

# Amp agent adapter

Hands Rabi messages to the local [Amp](https://ampcode.com/) CLI (Sourcegraph's terminal AI
coding agent) and runs one turn inside a specific Amp thread.

- Package: `io.rabiroute.agent.amp`
- Capability: `agent.adapter.amp@1`
- Maturity: **experimental** — the Amp CLI is not installed on this machine, so install
  detection, login detection, thread continuation and failure classification have **not** been
  proven end to end against a real Amp account
- Kind: CLI / process (`transport.protocol = process`, `mode = amp-cli-execute`)

## Facts first (this machine, 2026-12-09)

| Item | Fact | Evidence |
| --- | --- | --- |
| Installed? | **No.** `Get-Command amp` and `where.exe amp` return nothing, `~/.amp` and `~/.config/amp` do not exist, `AMP_API_KEY` is unset | Local PowerShell probe |
| Official package | npm package `@ampcode/cli` (`@sourcegraph/amp` is a legacy alias removed after 2026-06-15); published as a compiled single-file executable | <https://registry.npmjs.org/@ampcode/cli> · <https://ampcode.com/news/npm-package-changes> |
| Install | `curl -fsSL https://ampcode.com/install.sh \| bash` (into `~/.amp/bin`), or `npm install -g @ampcode/cli`; the executable name stays `amp` | <https://ampcode.com/docs/cli> · <https://ampcode.com/install.sh> |
| Non-interactive run | `amp -x` / `--execute`: send one message, wait for the turn, print the final message, exit; `--stream-json` prints NDJSON | <https://ampcode.com/docs/cli/execute-mode> |
| Threads | `amp threads continue <T-…>`, `amp threads new`, `amp threads list/search/label/rename/archive/delete` | <https://ampcode.com/docs/threads> |
| Auth | `amp login` (browser/terminal flow owned by Amp); non-interactive use `AMP_API_KEY` with a `sgamp_` access token from Settings — the short-lived token saved by `amp login` cannot come from the environment | <https://ampcode.com/docs/cli/execute-mode> |
| Settings | `~/.config/amp/settings.json\|jsonc` (`%USERPROFILE%\.config\amp` on Windows), honouring `XDG_CONFIG_HOME`. This is **not** `~/.amp`, which is the installer home | <https://ampcode.com/docs/cli/settings> |
| Where it runs | **Local by default**: `-x` runs the turn in the local `amp` process; `-ox` runs it in a cloud orb. This adapter **only uses `--execute` and never passes `--orb-execute`** | Same |
| Where threads live | **Amp's cloud**: a thread is `https://ampcode.com/threads/T-…`, opened by the web app, the CLI and the desktop/mobile apps. No documented local thread store | <https://ampcode.com/docs/threads> |

Because threads are cloud records, this adapter only claims that it "hands the message to the
local `amp` process for that thread". It does **not** promise that the message becomes visible in
any Amp window in real time and does **not** claim local desktop-owner semantics (unlike Codex
Desktop, where the desktop task owner must execute the turn).

## Ownership

| Object | Owner | RabiRoute may | RabiRoute must not |
| --- | --- | --- | --- |
| Thread (Session) | Amp (cloud record; `T-…` is opaque) | continue it, create it, read this turn's `--stream-json` | parse or rebuild the ID, guess thread content, treat a name as identity |
| Turn / Runtime | the local `amp` process (`--execute`) | spawn one child, write stdin, wait for exit, judge by the documented exit status | switch to a cloud orb via `-ox`, or pretend a second runtime is the owner |
| Credentials / settings | Amp CLI and the user | read-only probes (`--version`, `amp account list`, settings-file presence) | run `amp login`, write `~/.config/amp`, write user-level env vars |
| Tools and permissions | whatever this turn registered | report the `system.init` tool list and `permission_denials` | add `--dangerously-allow-all` just to make a delivery succeed |
| Working directory | route field `ampCwd` | use it as the child's cwd | assume a thread has its own local directory |
| Thread ledger | this package (`data/route/<route>/amp/threads.json`) | record threads that really received a delivery | become a second source of truth for Amp, or let scans write |

## What one delivery does

```
Rabi message
  └─ gateway reads route values (AMP_THREAD_ID / AMP_THREAD_NAME / AMP_CWD / GATEWAY_ID)
      └─ resolve the target thread
          ├─ bound: use it
          └─ unbound: amp threads new [--visibility <v>] → write the ledger → then use the new ID
              └─ amp threads continue <T-…> --execute --stream-json --no-archive-after-execute
                   [--mode <m>] [--model <p/n>] [--dangerously-allow-all]
                   ← the message goes to stdin, never to argv
                       └─ parse NDJSON: system.init / assistant / result
                           └─ exit 0 with result.is_error=false → success; else raise a classified error
```

Notes:

- **The message only travels on stdin.** argv carries configuration only, so the Windows 32767
  character command line and `.cmd` re-parsing cannot corrupt a message.
- **`--no-archive-after-execute` is always added.** Execute mode archives new threads by default,
  and an archived thread stops receiving messages; a bound thread has to stay active.
- **`--orb-execute` never appears.** It would move the turn to a cloud orb and break the
  "executes locally" boundary.
- **`--dangerously-allow-all` is only added when the route explicitly enables
  `ampAllowAllTools`.** Otherwise a tool that needs approval ends the turn with exit status 1 and
  is classified as `approval-required`.

## Thread identity and resolution

The identity is the full `T-…` ID (a pasted `https://ampcode.com/threads/T-…` link works; the
`.md` / `.json` export suffix is stripped). Names are for display and for ID-less lookup only.

Resolution order (only at the real delivery commit point; scans never create):

1. A valid saved `ampThreadId` → continue it (`reason=id`).
2. Otherwise the saved name plus normalized workspace inside this route's ledger → the single
   newest match (`reason=name`); a tie in the newest timestamp is an **error asking the user to
   choose**, never a silent pick.
3. Otherwise the newest thread this Gateway process recorded (`reason=gateway-latest`).
4. Otherwise the newest thread in this route's own ledger (`reason=route-latest`) — ledgers are
   per-route `dataDir`, so routes never borrow each other's thread.
5. Otherwise `amp threads new`, **write the ledger, then run the turn**
   (`reason=no-id / name-missing / gateway-missing`). A failed first turn keeps the ID, so a retry
   cannot create a second thread.

## Route fields

| Field | Env | Default | Meaning |
| --- | --- | --- | --- |
| `ampThreadName` | `AMP_THREAD_NAME` | empty | display name and ID-less lookup key |
| `ampThreadId` | `AMP_THREAD_ID` | empty | full thread ID (`T-…`) or a thread link |
| `ampCwd` | `AMP_CWD` | stateRoot | working directory of the local `amp` child |
| `ampCliBin` | `AMP_CLI_BIN` | auto-detected | full path of `amp` / `amp.cmd` / `amp.exe` |
| `ampMode` | `AMP_MODE` | empty | `low` / `medium` / `high` / `ultra`; empty uses Amp's default |
| `ampModel` | `AMP_MODEL` | empty | `provider/name` for `--model` |
| `ampVisibility` | `AMP_VISIBILITY` | `private` | applies only to threads this adapter creates |
| `ampAllowAllTools` | `AMP_ALLOW_ALL_TOOLS` | `false` | `true` adds `--dangerously-allow-all` |
| `ampTimeoutMs` | `AMP_TIMEOUT_MS` | 900000 | per-delivery timeout |

New threads default to `private`: forwarded chat content should not become workspace-visible by
default. That differs from Amp's own default (`workspace`) on purpose and can be switched to
`workspace` / `unlisted` / `group` in the card.

## Failure classes

| kind | Trigger | What the user does |
| --- | --- | --- |
| `not-installed` | executable missing / `ENOENT` / `is not recognized` | install with the official script or npm, or fill in the CLI path |
| `not-logged-in` | text matches `amp login` / `not logged in` / `unauthorized` / `401` / `api key` | run `amp login`, or set `AMP_API_KEY` for the Rabi environment |
| `thread-not-found` | text says the thread is missing/expired | paste the thread link again, or clear the binding so a new thread is minted |
| `workspace-missing` | `ampCwd` does not exist | choose the working directory again |
| `approval-required` | approval text / `permission_denials` | adjust `amp.mcpPermissions` / `amp.tools.disable`, or opt into "allow all tools" |
| `timeout` | the process tree was terminated after the timeout | check whether the thread waits for approval; raise the timeout if needed |
| `cli-error` | any other non-zero exit, with Amp's own text | read the receipt's stdout/stderr |

Every delivery appends one receipt to `dataDir/amp-receipts.jsonl` (argv, exit status, parsed
result, stdout/stderr excerpt), keeps the prompt in `dataDir/amp-prompts/<id>.txt`, and reports
state through `reportAgentState` (`monitorThreadId`, `monitorThreadUrl`, `threadReason`,
`toolCount`, error excerpt, receipt path).

## Scan and install entry points

- `GET /api/agent-adapters/scan/amp` — read-only: `installed`, `installCandidates`, `auth`,
  `projects`, `sessions` (full `T-…` + name + `updatedAt`), `warnings`.
- `GET /api/agent/amp-status` — read-only status (executable, version, auth evidence, settings
  directory, installer home, install commands, doc links).
- `POST /api/agent/amp-install` — runs `npm install -g @ampcode/cli` once after an explicit user
  click (180 s timeout, waits for real process exit, never auto-replayed).

The session list does **not** come from a CLI text table: Amp publishes no machine-readable
`amp threads list` output, so this adapter lists only its own delivery ledger plus thread IDs
already bound on a route, and says so in `warnings`. Ledgers are per route; cross-route entries are
display-only.

Scan deliberately avoids the shared `collectAgentCwdOptions` helper: it walks every sibling of the
state root, which on this machine's temporary directory (155k entries) turns one scan into 47 s of
`stat` calls. This adapter derives candidates from bound `ampCwd` values, workspaces recorded in
the ledger, and the state root only.

## Unconfirmed (nothing invented)

1. The stdout text of `amp threads new` / `amp threads continue` is not documented. The thread ID
   is validated by the documented `T-` prefix and charset; `threads new` is read as "a whole line
   that is an ID", and anything else is an explicit error, not a guess.
2. Whether `--stream-json`'s `session_id` always equals the thread ID is unverified. A mismatch is
   recorded as `reportedThreadId` plus a `threadIdMismatch` warning; the bound `T-…` stays the
   identity.
3. `amp account list` output is undocumented; login detection treats it as **text evidence** and
   says so in `warnings`.
4. Windows: the docs route CLI support through WSL, while npm still publishes a
   `@ampcode/cli-win32-x64` native binary. This adapter treats "the executable exists" as usable;
   native Windows stays unverified.
5. Real-time visibility in any Amp UI is unverified and not promised.

## Local verification

```powershell
cd src\plugins\io.rabiroute.agent.amp
node ..\..\..\node_modules\typescript\bin\tsc -p tsconfig.typecheck.json      # package typecheck
node --import tsx --test "src/**/*.test.ts"                                    # package tests
```

The tests cover thread-ID normalization, argv construction, `--stream-json` parsing, failure
classification, `amp threads new` arguments, executable discovery, `AMP_API_KEY` evidence,
`account list` reading, ledger persistence and resolution order, **two consecutive deliveries into
the same thread without creating another**, retry-after-failed-first-turn, and the scan payload.

Not verified (hence `experimental`): a real install, a real `amp login`, two real deliveries into a
real thread, real failure classification, and the two-way cold-start check.

## Safety boundaries

- No user-level env vars, no registry, no Amp settings files, no Amp startup flags.
- Never runs `amp login`; never reads the `AMP_API_KEY` value (only presence and the `sgamp_`
  prefix), and the value never reaches logs, state or the web UI.
- Never adds `--dangerously-allow-all` by default; an approval gate makes the turn fail with a
  repair suggestion instead of widening permissions.
- Message bodies stay in this route's `dataDir` (`amp-prompts/`, `amp-receipts.jsonl`).

## Related docs

- [Standard agent adapter requirements](../../../../docs/agent-adapter-standard-requirements.md)
- [Integration lessons](../../../../docs/agent-adapter-integration-lessons.md)
- Sibling packages: `io.rabiroute.agent.gemini-cli` (not installed + install guidance),
  `io.rabiroute.agent.cline` (official CLI + session continuation),
  `io.rabiroute.agent.cursor-cli` (session ledger)
