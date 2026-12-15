<!-- docs-language-switch -->
<div align="center">English | <a href="./agent-thread-api-contracts.md">简体中文</a></div>
<!-- /docs-language-switch -->

# Agent session control API contracts

This page is for Manager, plugin and Agent integration developers. `agentThreadControlOperations.ts` installs routes and publishes discovery from the same executable definitions. The functional owner in `agentThreadControlRoutes.ts` retains native orchestration. Original adapters/drivers still discover, read, create metadata, rename and execute messages; this migration adds no execution Runtime.

## Actual entry points and actions

### Check other Agent tasks

On computers connected through Rabi, use `manager.agent.list_threads` (`GET /api/agent/thread-directory?state=running`) to find tasks last observed running across Agents. Filter with `provider`, `deviceId`, and `q`, and continue with `nextOffset`. Search by title through `manager.search` with `scope=agent-threads`.

The Windows overlay and WebGUI subscribe to `agent_thread_directory_changed` and read the directory cache on changes and reconnects. The existing Codex activity scan also reports explicitly idle sessions in `idleSessionIds`. Only an observed idle state triggers the completion animation. A cache miss, offline source or unknown state never confirms completion.

Sources load asynchronously at startup. Each ready source is usable even while `ready=false`. The Agent sessions page first displays any saved local preview, then reads `GET /api/agent/thread-directory?view=overview` for all authorized sources. Expanding a computer uses that snapshot. A temporary failure keeps the list visible and schedules a retry. MCP, CLI and the Windows tray read the same Manager cache. Use `scope=local` for local sources only. Each available source returns up to 30 `items` in provider order and a `hasMore` flag. Codex hosts show only confirmed roots. When `items` is absent, keep the previous display until the page is available. Use the default view for search, state filters and cross-source pagination.

The local catalog includes Claude Code, CodeBuddy, Antigravity CLI, OpenCode and iFlow. Listing a session grants no permission to send or control it. The directory uses explicit execution states from WorkBuddy, OpenHands, Antigravity, Kilo Code and Roo Code. Other local adapters can report lifecycle events by session and turn. Missing signals preserve the last known state. Neither a recent timestamp nor a connected client establishes that a turn is running.

Pass the returned `sourceId` and `threadId` to `manager.agent.read_thread` (`GET /api/agent/thread-directory/read`). Metadata comes from memory. A cache miss returns 404. Add `historyLimit` to fetch messages. Pass its cursor back as `historyCursor`. Sessions with the same name remain distinct by source and original ID.

The Manager refreshes local Codex separately from the other local and authorized RabiLink sources. The other two scans each read up to four sources concurrently. Desktop events update the corresponding Codex task by ID. Background reconciliation covers missing events and other sources about every 15 seconds. Local Codex listing and activity each have a 30-second deadline. If either fails, the other result remains usable. Listing, search, and default details read memory. Codex adds tasks present in the activity feed beyond its recent list. DSH reports its own session state. Other adapters supply their supported data. Background scans read at most four pages per source and report capped coverage through `complete=false`. Check `ready`, `peerReady`, and `sources`. Offline, failed or over-60-second observations affect source coverage only. Sessions keep their last confirmed state and omit `state` until first observed. Local cache reads target 500 ms or less.

### Session operations

| Current operation ID | HTTP entry point | Behavior |
| --- | --- | --- |
| `manager.agent.threads.list` | `GET /api/agent/threads` | Original default adapter's `list`, accepting `query`, `limit` and `offset` |
| `manager.agent.threads.action` | `POST /api/agent/threads` | JSON `action` selects an existing native operation |

The original directory IDs `agent:GET:/api/agent/threads` and `agent:POST:/api/agent/threads` resolve as aliases without installing duplicate handlers. Responses retain their original top-level `code`, `action`, `threads/thread`, `communication`, `delivery` and error fields, without an extra `{data: ...}` envelope.

| POST action | Actual owner | Meaning |
| --- | --- | --- |
| `list` / `read` | Original adapter discovery/exact read | Full IDs, visible names and session metadata |
| `read` + `history` | The same provider's `threads.history` | Returns native cursor pages in `history`, retaining the original Agent and remote instance identity |
| `open` | Original host's session-opening function | Retains actual host support; does not prove prompt execution |
| `resolve` / `create` | Original resolver and durable creation reservation | Existing name/ID/workspace, archive and idempotency rules |
| `rename` | Original owner's metadata API | Changes the display name without replacing full task identity |
| `send` | Original owner, endpoint delivery and ledger | Distinguishes `delivered`, `delivery_unconfirmed` and tracking failures |
| `reconcile_delivery` | Original delivery reservation and receipt recovery | Reconciles the original delivery without sending again |

Each adapter retains its actual protocol support. This owner has no `delete` or `cancel` action; discovery does not invent business capabilities. Real Codex messages still enter only the Desktop task owner. Metadata bootstrap never executes a real prompt, and absent Desktop never creates a fallback Runtime. Model, tools, approvals and host lifecycle keep their original ownership; see the [Desktop contract](./codex-desktop-agent-acceptance_en.md).

## Preparation, provenance and execution

Preparation captures the original trusted connector/device before body parsing, then rechecks the admitted lease, source node/connector/provider and device identity. Context, personas, Routes, Skills and saved sessions do not grant individual features. An authenticated empty node can list and manage sessions; sends still require provable original source identity.

A remote Agent may explicitly attribute an unsaved `sourceThreadId` and display its canonical `messageSource.sessionName`. Node and connector identity always come from authenticated ingress. Body fields named `remoteSource`, `trustedDeviceSource` or `callerExecutionOptions` cannot create provenance or replace the internal snapshot. An application connection cannot stand in for a real Desktop Agent or device source.

Caller-selected `cwd/model/reasoningEffort/sandbox/dshDeliveryMode` form a frozen snapshot before Route defaults apply. Execution still calls the same native `handleAgentThreadRequest` and options. Contracts do not implement another resolver, model selector, tool system or delivery engine.

## Parameters, receipts and lifetime

GET retains the first value from `URLSearchParams.get`. Native listing defaults to 100, caps at 200, floors finite values and clamps their range; invalid limits use the default and invalid/negative offsets become zero. Follow `nextOffset` for later pages instead of treating the first 100/200 sessions as the complete inventory. Original drivers validate adapter-specific full IDs and workspaces.

POST describes the public DTO structure while the original driver/ledger retains semantic checks for actions, path roots, sources, prompt/images, models, creation reservations and idempotency. Native null/default/coercion and extension-field behavior remains; an empty JSON body defaults to `{}` with no added application byte cap. Unknown actions fail without switching hosts.

Handoffs still update the same `AgentRequestStore` and message-processing board before publishing original events and refreshing reminders. An accepted answer with failed return tracking retains `delivered_tracking_failed` and its warning; this does not authorize resending. Provenance is rechecked after native completion. If a mutating call has returned but its source becomes invalid, retain an uncertain result and the original delivery ID for reconciliation.

Unloading stops new admission and joins accepted body/native-driver work through actual completion. HTTP close or cancellation does not mean the native owner has stopped. Retirement waits for cleanup; cancellation fences later work and tracking without pretending an executing driver already finished.

## Verification boundary

Isolated tests cover successful authenticated empty-node calls, 205-session pagination, complete names/IDs, forged and explicitly unsaved sources, device revocation, caller snapshots, source/generation replacement, actual drain after disconnect and original-ledger reconciliation from both language documentation examples. Controlled drivers and temporary stores send no tasks to real Desktop, devices or other users and do not raise host maturity. Full builds, installed-runtime and physical two-computer acceptance remain gates of the [overall architecture](./api-contract-discovery-target-architecture_en.md).
