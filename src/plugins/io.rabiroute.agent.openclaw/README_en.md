[简体中文](./README.md) | English

# OpenClaw

Deliver chat messages to the OpenClaw runtime bundled with QClaw on this machine, addressed to a specific OpenClaw session. This package owns the Agent card, discovery, session listing and delivery implementation; Manager and Gateway share one native plugin profile.

**Maturity: `experimental`.** Verified: discovery, runtime location, gateway health probing, device pairing state, session list parsing and failure classification. **Not verified:** bind → two messages into the same session → observe result. The local OpenClaw has no approved device pairing and the agent has no model credentials. Evidence is listed below.

## Dependencies

| Dependency | Notes |
| --- | --- |
| QClaw desktop app | Provides the bundled OpenClaw runtime and Node. This package never installs, starts or upgrades it. |
| OpenClaw runtime | `<QClaw>/v<version>/resources/openclaw/node_modules/openclaw/openclaw.mjs`. If the installer left `openclaw_*.tar` shards, QClaw must unpack them first. |
| Bundled Node | `<QClaw>/v<version>/resources/node/node.exe`; `openclaw.mjs` requires Node ≥ 22.12. |
| OpenClaw gateway | Defaults to `ws://127.0.0.1:18789`, or `gateway.port` from `~/.openclaw/openclaw.json`. |
| Device pairing | The gateway must approve this device's higher scopes, otherwise delivery is refused. |
| Model credentials | The agent's `auth-profiles.json`. Without it the gateway accepts the message but cannot finish the turn. |

## Ownership

| Object | Owner | Notes |
| --- | --- | --- |
| QClaw desktop app | User / QClaw | Read-only discovery; never started or stopped here. |
| OpenClaw gateway process | User / QClaw | Health checks only. The user runs `openclaw gateway`. |
| Runtime (real turn) | OpenClaw gateway | The only owner. No second runtime is created. |
| Transport | Official `openclaw agent` CLI → gateway WebSocket | One real message path. |
| Session | `sessionId` in `~/.openclaw/agents/<agent>/sessions/sessions.json` | The full UUID is the session identity. |
| Turn / Tool / Approval | OpenClaw gateway | Tools and approvals stay with OpenClaw. |
| `~/.openclaw` user data | OpenClaw | Read-only here; no config writes, no pairing approval. |

## The single real message path

```text
RabiRoute delivery → openclaw agent --agent <id> --session-id <uuid> --message <text> --json
                   → OpenClaw gateway → the turn of that session
```

Three hard rules:

1. **Explicit addressing** — every delivery carries `--session-id` (or at least `--agent`), never "the most recent session".
2. **Embedded fallback is refused** — when the gateway is unavailable the official CLI falls back to an embedded runtime and prints `Gateway agent failed; falling back to embedded`. This package reports that as a failure even at exit code 0, so a local run can never masquerade as gateway delivery.
3. **Serial delivery** — deliveries for one route queue in-process, avoiding concurrent starts on the same session key.

## Scan and status

`GET /api/agent-adapters/scan/openclaw` (alias `/api/scan/agents/openclaw`) returns:

- `installed` — QClaw installation or an explicit runtime root was found.
- `runtime` — `appVersion`, `runtimeVersion`, `versionDir`, `runtimeRoot`, `cliEntry`, `nodeBinary`, `pendingArchives`, `configFile`, `deviceAuth`, `deviceIdentity`.
- `endpoints[]` — gateway URL and `healthy`.
- `auth.loggedIn` — the gateway is online and no pairing request is pending.
- `sessions[]` — the local session store snapshot first (`~/.openclaw/agents/<agent>/sessions/sessions.json`, milliseconds), falling back to `openclaw sessions --json --all-agents` (12–17 s CLI cold start on this host). `id` is the full `sessionId`, `ownerId` the agent id.
- `sessionsSource` — `store` / `cli` / `none`, so diagnostics can tell where the list came from.
- `warnings[]` — the next action for each state plus the unverified scope.
- `hasProject: false` — OpenClaw has no Rabi project concept, so no project picker is shown.

The scan is read-only: it creates no session, runs no turn, starts no process and writes nothing under `~/.openclaw`. When nothing listens on the gateway port a TCP probe short-circuits the CLI work, so the measured scan takes ~11 ms; only a listening gateway adds `health` and `devices list` (5–6 s each, OpenClaw CLI cold start).

## Failure classes

| code | Meaning |
| --- | --- |
| `OPENCLAW_NOT_INSTALLED` | QClaw / runtime not found |
| `OPENCLAW_RUNTIME_NOT_UNPACKED` | QClaw present but `openclaw.mjs` not unpacked |
| `OPENCLAW_GATEWAY_UNCONFIGURED` | `openclaw.json` has no gateway block |
| `OPENCLAW_GATEWAY_UNREACHABLE` | Port silent (`gateway closed (1006 …)`, `ECONNREFUSED`) |
| `OPENCLAW_PAIRING_REQUIRED` | Pairing not approved / insufficient scope |
| `OPENCLAW_AUTH_REJECTED` | Gateway rejected the token or password |
| `OPENCLAW_MODEL_AUTH_MISSING` | Gateway got the message, the agent has no model credentials |
| `OPENCLAW_EMBEDDED_FALLBACK_REFUSED` | CLI fell back to the embedded runtime |
| `OPENCLAW_SESSION_REQUIRED` | Neither session id nor agent id was provided |
| `OPENCLAW_PROTOCOL_ERROR` | Exit 0 without a parseable JSON result |
| `OPENCLAW_DELIVERY_TIMEOUT` | Delivery timed out; the gateway may still be running |

Classes with `mayHaveCreatedSession: true` (embedded fallback, timeout, missing model auth) mean the target may already hold a local session record — inspect the session list before retrying.

## Limits

- **No gateway auto-start**: starting `openclaw gateway` rewrites `~/.openclaw/openclaw.json` and regenerates `identity/device-auth.json` (measured on this host). That is user data, so the card only offers the command and the docs link.
- **No pairing approval**: `openclaw devices approve` widens this device's scopes and must be run by the user.
- **Local only**: targets a `127.0.0.1` gateway.
- **No project concept**: `hasProject=false`.
- **The session store is internal**: `sessions.json` is OpenClaw-internal. Field names are read through candidates (`sessionId`/`id`, `updatedAt`/`updatedAtMs`) and the CLI list is the fallback; re-check that file after an OpenClaw upgrade.
- **No `agentThreads` capability**: no thread bridge is declared, so Plan and memory consolidation cannot bind an unverified session surface.
- **Long messages use a file**: above 6000 characters the text is written under `<dataDir>/openclaw-prompts/` and the agent is given the path, avoiding Windows argv limits.
- **`openclaw.cmd` is not invoked directly**: it requires Electron-injected `QCLAW_CLI_NODE_BINARY` / `QCLAW_CLI_OPENCLAW_MJS`; this package runs the bundled Node with `openclaw.mjs`.

## Install and start

1. Install QClaw and start it at least once so the bundled runtime unpacks.
2. Enable the OpenClaw gateway in QClaw (or run `openclaw gateway`) and confirm `health` reports the agent and session store.
3. Approve this device's scopes in the pairing prompt; check `openclaw devices list` for `Pending (0)`.
4. Configure model credentials for the agent (QClaw UI or `openclaw agents add <id>`).
5. In RibiWebGUI → Agent routing, add OpenClaw, press "Refresh OpenClaw", pick a session and save.
6. Send a test message, confirm the same session received it, and confirm a second delivery did not create a new session.

## Verified scope

Measured on 2026-12-09 on this host (QClaw `0.2.23.532`, OpenClaw `2026.4.21`):

- ✅ Runtime location: `...\resources\openclaw\node_modules\openclaw\openclaw.mjs`; `package.json` reports `name=openclaw`, `version=2026.4.21`.
- ✅ `openclaw --version` → `OpenClaw 2026.4.21 (f788c88)`.
- ✅ `openclaw sessions --json --all-agents` returns the store path plus `sessionId` / `agentId` / `updatedAt`.
- ✅ CLI cold-start cost measured: `--version` 12.8 s, `sessions --json --all-agents` 16.5 s, `devices list` 3.6 s, `health` 5.2 s. The session list therefore reads the local store first; an offline scan takes ~11 ms.
- ✅ `openclaw gateway` listens on `127.0.0.1:18789`; `openclaw health` reports agent and session store.
- ✅ Unpaired state rejects `gateway call status` and `agent` with `pairing required: device is asking for more scopes than currently approved (requestId: …)`.
- ✅ Gateway down: `gateway closed (1006 abnormal closure (no close frame)): no close reason`.
- ✅ Embedded fallback marker: `Gateway agent failed; falling back to embedded`.
- ✅ Missing model credentials: `No API key found for provider "openai". Auth store: …auth-profiles.json`.
- ❌ Not done: two real same-session deliveries with approved pairing and model credentials.

## Configuration

| Field | Default | Meaning |
| --- | --- | --- |
| `openclawAgentId` | `main` | OpenClaw agent id |
| `openclawSessionId` | empty | Full session UUID; the delivery identity |
| `openclawSessionName` | `OpenClaw` | Display name |
| `openclawGatewayUrl` | empty | Empty reads `gateway.port`, then `ws://127.0.0.1:18789` |
| `openclawRuntimeRoot` | empty | Overrides runtime discovery |
| `openclawTimeoutMs` | `600000` | CLI turn timeout (the process watchdog adds 30 s) |

Environment projections use the `RABIROUTE_OPENCLAW_*` prefix so they never collide with OpenClaw's own `OPENCLAW_*` variables.

See the [Agent adapter standard](../../../../docs/agent-adapter-standard-requirements_en.md) and the [plugin SDK](../../../contracts/plugin-sdk/README.md).
