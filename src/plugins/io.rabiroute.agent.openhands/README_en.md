[简体中文](./README.md) | English

# OpenHands

This package owns the Agent's settings card, scan and delivery implementation. Manager and Gateway use the same native plugin profile; disabling it rejects new work while accepted operations finish under their original lease, keeping the original conversation and the external execution owner. Capabilities and maturity are declared in this package's `agent-adapter.json`.

The Web entry declares `entries.web.module: "./web/client.mjs"` in the manifest. A full Web build produces that file and exports `activate` into this package's own `/assets/…` module, so the publisher pins the card assets to the same Web version. No extra `web.mjs` forwarder is needed.

## What it is

RabiRoute hands chat messages to a specific conversation on a local or self-hosted **OpenHands Agent Server**, and shows "install form / service health / auth / workspace / conversation / diagnostics" in the RibiWebGUI Agent route card.

Maturity: **experimental**. The address, auth, session scan and delivery paths follow the official REST contract and have unit tests, but **OpenHands is not installed on this machine**, so neither "deliver one real message" nor "deliver twice into the same conversation" has been proven here. Do not treat it as the default stable option until that is done.

## The three real paths (verified online)

| Form | Real contract | Usable as the message path |
| --- | --- | --- |
| npm Agent Canvas | `@openhands/agent-canvas` 1.51.0 (npm registry, queried 2026-12), binary `agent-canvas`, `engines.node >= 24`; `agent-canvas` starts the full local stack and prints `Main UI: http://localhost:8000/`; `--frontend-only` / `--backend-only` split it | Indirect: it **ships** the Agent Server, so pointing the card at it works |
| Python package | PyPI `openhands-ai` 1.11.0, `requires-python >=3.12,<3.14`; **the wheel has no `entry_points.txt`**, so `pip install openhands-ai` creates **no** `openhands` command; it ships `openhands/app_server` and `openhands/server/__main__.py` (a FastAPI app, not a CLI) | No |
| Agent Server REST | `openhands-agent-server` ([software-agent-sdk](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-agent-server)): `python -m openhands.agent_server --port 8000`, `--host` defaults to `127.0.0.1`; `GET /alive`, `GET /health`; conversation routes live under the `/api` prefix | **Yes — this package's only owner** |
| Docker | `ghcr.io/openhands/agent-canvas:1.51.0`, `-p 127.0.0.1:8000:8000`; the container exits when `/alive` stops answering for ~30 seconds, and it only injects the session key into the page when `AGENT_CANVAS_ALLOW_LAN_SESSION_KEY=true` | Indirect: runs the same Agent Server |

Conversation facts (read from `conversation_router.py`, `event_router.py`, `models.py`, `dependencies.py` and `__main__.py`):

- **There is a conversation concept**: each conversation is a `ConversationInfo` whose identity is the full UUID `id`, plus `title`, `workspace.working_dir`, `execution_status`, `created_at` / `updated_at`, `tags` and `runtime_info.available`.
- **Conversations can be listed**: `GET /api/conversations/search?limit=&page_id=&status=&sort_order=` returns `{items, next_page_id, broken_items}`; `limit` caps at 100. `GET /api/conversations?ids=` batch-reads and `GET /api/conversations/count` counts.
- **A given conversation accepts further messages**: `POST /api/conversations/{id}/events` with a `SendMessageRequest` (`role` / `content` / `run`); `run: true` starts the turn. A live gateway run answers **409 (message NOT saved)**; exhausted run capacity answers **429 (message IS saved, the run was refused)** — then call `POST /api/conversations/{id}/run` and **never resend the message**.
- **Conversations can be created**: `POST /api/conversations` with a `StartConversationRequest` (`conversation_id?` / `workspace.working_dir` / `initial_message` / `title` / `agent_settings`). A new conversation answers **201**; when the client supplies a `conversation_id` that already exists it answers **200** and does **not** resend the first message — that is exactly the contract this package uses so a retry cannot open a second conversation.
- **Results can be read**: `GET /api/conversations/{id}/agent_final_response`.
- **Auth**: header `X-Session-API-Key`; the server reads `SESSION_API_KEY` (v0) or `OH_SESSION_API_KEYS_0` (v1); with no key configured it accepts anonymous callers.
- **Default port is 8000.**

## The single real message path

```text
bound openhandsConversationId → POST {base}/api/conversations/{id}/events  {"role":"user","content":[{"type":"text","text":…}],"run":true}
unbound                       → POST {base}/api/conversations  {conversation_id: Rabi-generated UUID, workspace:{working_dir}, title?, initial_message:{…}}
```

- This is the only path. No CLI fallback, no second runtime, no local file injection.
- While unbound, Rabi generates a UUID as `conversation_id`; once accepted the id is written into runtime state and the card offers "Save conversation ID", which stores it in the route so later deliveries address it directly.
- Distinct unbound deliveries use distinct conversation IDs. Retrying the same delivery ID addresses the original conversation across RabiRoute restarts. HTTP 200 means the conversation already existed. Check the original conversation for the first message. The retry does not increment the accepted count.
- A timeout is reported as "result unknown" and explicitly **not** resent automatically; 409 and 429 map to different repairs ("not saved" vs "saved but not running").
- This package never installs, starts or restarts OpenHands, and never writes user-level environment variables or the registry.

## Three actionable states

Scan and card judge only proven facts, and **never treat "a port answers" as installation**:

| State | Test | Next step shown |
| --- | --- | --- |
| Not installed | No `agent-canvas` / `openhands` launcher and no `~/.openhands` | `npm install -g @openhands/agent-canvas` → `agent-canvas`; or `docker run … ghcr.io/openhands/agent-canvas:1.51.0` |
| Installed, service stopped | A launcher or the state directory exists but `/alive` fails | `agent-canvas`, or `python -m openhands.agent_server --port 8000` |
| Online and deliverable | `/alive` reports ok and auth passes | Pick a conversation, or leave it empty to let the first delivery create one |

`installed` is reported alongside `forms` (`cli` / `service` / `dockerCli` / `stateDir`). A detected `docker` binary only proves the client exists — **not** that a container runs — and `warnings` says so.

## Configuration

| Route field | Environment variable | Meaning |
| --- | --- | --- |
| `openhandsBaseUrl` | `OPENHANDS_BASE_URL` | Service address, default `http://127.0.0.1:8000`; http/https only |
| `openhandsConversationId` | `OPENHANDS_CONVERSATION_ID` | Full conversation UUID; empty means the first delivery creates one |
| `openhandsConversationName` | `OPENHANDS_CONVERSATION_NAME` | Display only, never an identity |
| `openhandsWorkspace` | `OPENHANDS_WORKSPACE` | Working directory for this delivery, sent as `workspace.working_dir` when creating |
| `openhandsSessionApiKey` | `OPENHANDS_SESSION_API_KEY` | Session API key, stored only in the local route config; never logged |
| `openhandsTimeoutMs` | `OPENHANDS_TIMEOUT_MS` | Per-request timeout, default 120 seconds |

## Diagnostics

The card shows the three-state label, the `/alive` result, install/auth/API-key chips, whether Node satisfies Agent Canvas, the last success time, the bound conversation, the failure class, whether the result is unknown, the source address and the state file.

Failures are classified as `not-installed`, `service`, `auth`, `session`, `protocol`, `timeout` or `turn`, each with an actionable repair. Runtime state is keyed `openhands`; prompts and delivery records go to the current route's `dataDir` (`openhands-prompts/`, `openhands-output.jsonl`).

## Known gaps (unverified parts)

- Measured on this machine: `Get-Command openhands` and `Get-Command agent-canvas` find nothing, `~/.openhands` does not exist and nothing listens on `127.0.0.1:8000`. There is therefore **no real delivery evidence**, and maturity stays `experimental`.
- "Two consecutive deliveries reuse one conversation" and "create then save the id" are not verified against a real server; that needs OpenHands installed or its Docker image running, which is a user-environment action outside this package.
- The behaviour of `POST /api/conversations` when the server has no default LLM profile is unverified: this package sends no `agent_settings` and relies on the server's existing default; a rejection surfaces as an actionable 412/422 error.
- There is no install or login button: OpenHands needs Node 24 + uv or Docker, and the session key is generated by the server. The card shows the command and the state instead of silently running a global install.
- `docker` is present on this machine, but this package neither lists containers nor starts one.
- `~/.openhands` is only evidence that a state directory exists; it does not prove the service works.

## References

- Upstream repository: [OpenHands/OpenHands](https://github.com/OpenHands/OpenHands)
- Agent Server (REST implementation and contract): [OpenHands/software-agent-sdk · openhands-agent-server](https://github.com/OpenHands/software-agent-sdk/tree/main/openhands-agent-server)
- Self-hosting and backend docs: <https://docs.openhands.dev/openhands/usage/agent-canvas/backends>
- PyPI: [openhands-ai](https://pypi.org/project/openhands-ai/)
- npm: [@openhands/agent-canvas](https://www.npmjs.com/package/@openhands/agent-canvas)

Configuration switching, shared task dependencies and onboarding requirements are covered by the [Agent adapter standard](../../../../docs/agent-adapter-standard-requirements.md); plugin lifecycle is covered by the [SDK](../../../contracts/plugin-sdk/README.md).
