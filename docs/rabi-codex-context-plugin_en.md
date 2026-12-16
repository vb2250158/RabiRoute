<!-- docs-language-switch -->
<div align="center">
English | <a href="./rabi-codex-context-plugin.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Rabi Codex Context plugin

### Installation and trust

Codex Desktop uses 0.4.5 when MCP hooks are supported. After installation or an update, open `/hooks` and check `rabi-codex-context@rabiroute-local`, server `rabiroute_codex_hook` and tool `codex_event` for all five events. Review session start, prompt submission, both tool events and Stop individually. The plugin reuses a stdio server and avoids launching PowerShell for each callback. CLI 0.144 cannot read this declaration. To use both clients, give the older CLI its own `CODEX_HOME` and install command package 0.4.4 there. Use one version per home.

After the first installation, review the Rabi plugin in Codex with `/hooks`. Rabi checks registration, enablement and trust for all five events. Pending review or disabled entries keep their existing installation. An unavailable check leaves the result unverified. Open conversations can retain earlier settings. Confirm actual events in a conversation using the current configuration.

Codex, WorkBuddy, Google Antigravity and DSH ship event bridges independently of Manager releases. Update delivery conditions, templates and plan processing in Manager or its business plugins. Repeated installation reuses valid registrations. Choose either user settings or a native plugin for WorkBuddy. Check the loaded plugin in the DSH web profile separately. Other adapters retain their native capabilities.

Release a new bridge only for changes to code or declarations loaded by the native application. The build checks the independent package digests in `scripts/agent-hook-releases.json`. Review the event and file changes, update the affected package versions and digests, and follow the native application's review requirements. Rabi never writes trust approvals.


## Hook timing and adapter contract

Portable packages for Codex 0.4.4, WorkBuddy 0.4.5 and Antigravity 0.1.4 declare a one-second command timeout. The command reserves time for process startup and shutdown. Discovery, identity verification, the original request and reading its response share a single deadline. Embedded DSH and enrolled Agent transports have an 800 ms foreground budget. DSH can use previously verified context only when its binding owners permit it.

A late Stop does not confirm delivery. Check the original session and turn before taking further action. Codex uses the unique bound task and its owner even if the default thread folder differs from the plan execution directory. Fixed-workspace adapters still check the directory.

### Adding an adapter

Import `createAgentHook` from `dist/agent-hooks/bridge/agent-hook-bridge.mjs` after building. Create `const submit = createAgentHook(agentType)` once per adapter. Call `await submit({sessionId, turnId, eventName}, {signal})` with the original session identifiers and event fields. Command-only hosts can pipe a JSON event to `node dist/agent-hooks/bridge/agent-hook-bridge.mjs <agentType>`. Both return the Manager decision for the host to apply. Use the declared provider type. Missing sessions or conflicting aliases prevent dispatch. Map only real native events. A delivery receipt cannot stand in for Stop.

Map native events and full session and turn IDs to the Manager contract. Use `createHookClient` for standalone transport and `createCommandHook` for Codex-compatible decisions. Custom protocols translate their own output. Embedded transports use `hookSignal`, `withinHook` and `hookBody` from `apps/rabi-agent/lib/agent-hook-policy.mjs`. Keep tool authorization synchronous and completion receipt recovery with the original owner. Never cache permission decisions.

Register standalone packages in `scripts/sync-agent-hook-runtime.mjs`. Edit `scripts/lib/agent-hook-runtime.mjs` and the shared policy, then run `node scripts/sync-agent-hook-runtime.mjs` and `node --test scripts/agent-hook-runtime.test.mjs`. Packaging verifies generated copies. Test host-specific commands with delayed responses, large tool outputs, denial, continuation and uncertain delivery.

Manager delegates physical role-source and knowledge reads to the bounded storage process while preserving recall and viewed-time policies. Context requests run in order per session; after each asynchronous read, Manager rechecks session ownership and binding and rejects late results after changes or unbinding. Failed reads do not stamp successful context and can be retried after recovery. Health requests remain responsive during slow storage.

## Installation discovery and failures

Codex, WorkBuddy and Antigravity Hooks share one Host discovery implementation; standalone plugin packages contain generated copies. Explicit Manager URLs still verify `/meta`. Otherwise discovery uses `RABIROUTE_HOST_EXE`, the Host-published `RABIROUTE_HOST_EXECUTABLE`, or the standard installation, and can read `RABIROUTE_MANAGER_ENDPOINT_FILE`. When no installation was explicitly selected and the standard entry is unavailable, an exact Host process-name lookup obtains its executable path. Discovery waits for complete `status --json` output and checks generation, instance and `/meta`. It never scans ports or starts or stops services.

Discovery failure reports that Host availability is unconfirmed and identifies the Host/endpoint-file settings. A missing standard path is not evidence of a stopped Host. An explicitly selected installation is never silently replaced by another. Source regression covers custom installations; acceptance on the target computer remains necessary after upgrading the plugin.

## Persona-configured Stop follow-ups

A persona-bound Stop checks recovery and discovers plan follow-ups, file-change reminders, and completion notifications only for that persona. An unrelated persona's recovery failure does not block it; an unrecovered bound persona still returns `PLAN_STORAGE_STARTUP_UNAVAILABLE` before writes. An unbound session still waits for global plan recovery before discovering task bindings across personas.

`personaConfig.json.codexHooks.planFollowup` owns `enabled` (default false), `cooldownSeconds` (default 300), and ordered `rules`. Each rule has a stable `id`, `enabled`, `statusKeys`, and `prompt`. Status keys reference the persona's catalog; no business-state trigger list is built in. Manager matches the first rule for the uniquely bound business task and returns `followup: { decision: "block", reason }`. The thin plugin converts this to Codex Stop output. Persona Repository persists settings from Automation → Agent Hook.

Existing Hook runtime records store the rule/plan-step fingerprint, turn and timestamp. Same-turn, unchanged-fingerprint, cooldown and `stop_hook_active` guards prevent repeated prompts. Terminal, archived or ambiguous bindings and unavailable Manager do not trigger. Completion delivery is deferred while a follow-up is issued. This never changes the business plan, grants authority or schedules a future wake-up. Independently installed local fixed Stop guards must be retired to advisory output separately; the plugin does not rewrite other hooks.

> Status: 0.4 unified-context and plan-task completion Hook version. Completion reminders remain experimental. Source lives in `plugins/rabi-codex-context/`.

The plugin registers and executes only hooks under its own `PLUGIN_ROOT`. Installation, upgrades, and runtime do not rewrite another plugin's `hooks.json`, marketplace entry, or enabled state, so an independent language-style hook can load alongside it.

## Persona chat history

Plan feedback sent to a bound task or plan secretary is appended to the same file as `user_delivery`. Entries retain the actual `deliveryId`, `feedbackId`, plan title and destination task, deduplicated by plan, feedback and destination. User sources are not resolved as Codex tasks; destination names and links are resolved per page. Save-only submissions, Agent feedback and failed deliveries do not create user entries. Unconfirmed sends preserve their status at recording time. Appends trigger the same incremental update event.

When `Stop` supplies a nonempty `last_assistant_message` (or `lastAssistantMessage`) and `turn_id` (or `turnId`), Manager appends the full reply to `chat-history/final-replies.jsonl` under its unique owning persona. Ownership reuses explicit Hook bindings and Route, plan, secretary, and message-processing task bindings. Missing or conflicting ownership produces no record. Codex and DSH replies reported through the same Hook API use this entry point; desktop chat databases and historical messages are not imported.

`GET /api/roles/:roleId/chat-history?limit=50&cursor=<byte-offset>` returns `entries` and `nextCursor` in reverse append order. Omitting the cursor starts at the newest position; `nextCursor=null` means the beginning was reached. Reply bodies are not truncated. Pages allow up to 100 records and return early with a cursor after approximately 1 MiB. A digest of `sessionId + turnId + body` deduplicates replayed callbacks. A successful append publishes `persona_chat_history_changed`; WebGUI reads only while the chat-history tab is active and incrementally prepends replies by ID after events or reconnects without clearing existing records. Catch-up follows multiple pages when needed and retains the older cursor, expanded details, and reading position. Events arriving during a request coalesce into a subsequent catch-up. Manual pagination and catch-up remain available; only switching personas resets the list. Recording is independent of the plan-completion notification switch and retains the existing startup recovery gate.

On each history read, Codex sidebar names are resolved in a batch for the task IDs on that page without rewriting recorded replies. Clicking a task name uses the same Codex task deep link as the plan panel. Full task and turn IDs remain in expandable details. If Desktop metadata is unavailable or the task no longer exists, the ID and reply remain visible without a navigation link.

Starting with this version, Agent-to-Agent `send` deliveries through the managed thread interface append to the same history file, deduplicated by the actual delivery ID. Records retain the plain message body and source/target task IDs. Cards show the source on the left and target on the right in one row; Codex names and navigation links are resolved per page. Each uniquely owning persona can see the message, with one record when both tasks share a persona; missing or ambiguous ownership is not guessed. Failed sends are not recorded. Unconfirmed sends are explicitly marked as unconfirmed when recorded, rather than claiming a current receipt status. Historical deliveries are not backfilled, and Hook final replies are not inferred to be deliveries. The existing `chat-history/final-replies.jsonl` path is retained for compatibility with stored replies and byte cursors; there is no second history store.

## Single ownership boundary

Rabi PC / RabiRoute Manager is the sole owner of persona configuration, Codex session bindings, plans, recent and consolidated memory, role skills, recall scoring, `viewedAt`, plan archival, memory edit windows, and consolidation.

The Codex plugin is a thin forwarder. It sends `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PostToolUse`, and `Stop` to Manager. Context events inject Manager's `additionalContext`; `Stop` forwards only the official `session_id`, `turn_id`, `cwd`, and `last_assistant_message`. The plugin does not scan role directories, parse plans or memories, score keywords, store bindings, or keep an offline knowledge cache.

```text
Codex hook event
  -> POST /api/codex-hook/context
  -> Rabi PC Manager session binding
  -> RabiContextManager trigger policy, recall, and side effects
  -> sole roleKnowledgeSnapshot() call site
  -> shared RoleKnowledgeContextView
  -> additionalContext
  -> Codex hook injection

RabiRoute message delivery
  -> normalized message_delivery trigger
  -> the same RabiContextManager
  -> AgentPacket

Codex Stop
  -> Manager matches the exact plan taskBinding
  -> role-panel timeline
  -> Forwarding / AgentPacket
  -> the reminder persona Route's exact handler session
```

## Unified trigger policy

| Normalized trigger | Source | Context shape | Lifecycle |
|---|---|---|---|
| `session_start` | Codex `SessionStart` | full entry context | normal archival; persona resent when needed |
| `user_prompt` | Codex `UserPromptSubmit` | full entry context | normal recall and matched-memory refresh |
| `reasoning_pre_tool` | Codex `PreToolUse` | newly relevant turn delta | no repeated archival; new hits refresh `viewedAt` |
| `reasoning_post_tool` | Codex `PostToolUse` | newly relevant turn delta | same, including knowledge created or changed by a tool |
| `message_delivery` | normal RabiRoute delivery | full entry context | existing plan, memory, and consolidation rules |
| `preview` | Manager or UI caller | full preview | no archival, `viewedAt` refresh, or consolidation run |

Reasoning hooks do not copy every tool input or output into the model context. Manager scores bounded text against the same ID, title, and `keywords` metadata and returns nothing when no role knowledge or explicit Rabi knowledge path matches. A `turn_id` ledger deduplicates by item type, ID, and revision time, so Pre/Post do not repeatedly inject or refresh the same item.

## WebGUI Hook management

Persona → Automation → Agent Hook owns the switches and explains when each fires; the Agent page only installs or updates the Hook:

| Switch | Codex Hook | Trigger time | Default |
|---|---|---|---|
| Task-entry context | `SessionStart` / `UserPromptSubmit` | When a task starts, resumes, clears, or compacts, and when the user submits a new message | On |
| Reasoning-time context refresh | `PreToolUse` / `PostToolUse` | Before and after Codex calls a tool; only newly matched plan, memory, or skill context for the turn is injected | On |
| Plan-task completion notification | `Stop` | After the plan-bound execution task outputs its final answer for the turn; Rabi delivers to the task bound to that persona Route | On |

The fields are `codexHooks.sessionContextEnabled`, `codexHooks.reasoningContextEnabled`, and `codexHooks.planTaskCompletionEnabled`. These switches control only whether Manager responds to each Hook. The plugin registration remains unchanged, so re-enabling a Hook does not require reinstalling the plugin. If no Route is bound exactly to a plan execution task, Manager keeps the default-on value for that source task so standalone plan tasks can still report `Stop`; a reminder target Route that disables completion notifications fails closed.

## Plan-task completion Hook

A plan may use `taskBinding` to bind one exact Codex execution session. When `taskBinding` exists and `completionHook` is omitted, completion notification defaults to enabled; set `completionHook.enabled=false` to disable it for one plan. After that session finishes a turn, the `Stop` Hook sends the official `last_assistant_message` to Manager. The plan file is the source of truth for plan-to-execution-session binding; the Route/gateway is the source of truth for the reminder persona's target session. Delivery reuses the existing role-panel, Forwarding, AgentPacket, and Agent-adapter path.

- A persisted `sessionId + turnId` key deduplicates delivery. Top-level paused plans ignore completion reminders so the bound task is not re-driven while paused.
- The Hook does not inspect transcripts or automatically update plan status, steps, or memory.
- A Codex target must have an exact task binding and must differ from the execution session. Workspace, persona, or gateway conflicts fail closed.
- Without a matching persona follow-up, successful completion delivery emits no Stop output and delivery failure returns a non-blocking `systemMessage`. An enabled matching follow-up returns one Stop block as described above.
- Completion state is private runtime data under `data/codex-hook/sessions.json` and must not be committed.

## Codex-only mode

A Codex-only user still runs the Rabi Manager context service, but may disable automatic gateway startup:

```powershell
$env:RABIROUTE_MANAGER_AUTOSTART = "0"
npm run manager
```

This mode does not start Route-config polling. Persona, plan, memory, and skill data is still read from Manager's current `rolesDir` for each Hook request, and an explicit Manager-config change takes effect immediately. This keeps the knowledge service stable on NAS workspaces without repeatedly scanning or migrating Route configuration for Gateways that are not running.

Manage `rolesDir` through Rabi PC / Manager configuration. The plugin no longer supports `source add` or a private plugin-owned `roles/` directory.

### Migrating from plugin 0.1

Role-root registrations and session bindings stored in the plugin user directory by version 0.1 are not migrated automatically. After upgrading to 0.4, start Rabi PC Manager and bind each persona again with the exact complete `session_id`; never infer it from a task title, workspace, or recent timestamp. The former implementation remains only as a read-only migration reference under `archive/plugins/rabi-codex-context-v0.1.0-local-context/` and must not return to the active call path.

New bindings live in Manager-private runtime data at `data/codex-hook/sessions.json`. Do not commit that file, the old plugin user directory, or any real persona data.

## Session controls

Use strict markers inside a task:

```text
[rabi:use YeYu]
[rabi:status]
[rabi:refresh]
[rabi:off]
```

Manager interprets the markers. Ordinary prose never changes a binding. Rabi PC may also bind proactively with the exact complete session ID:

```text
PUT    /api/codex-hook/sessions/{sessionId}  { "roleId": "YeYu" }
GET    /api/codex-hook/sessions/{sessionId}
DELETE /api/codex-hook/sessions/{sessionId}
```

Never infer a session ID from a task title, workspace, or timestamp.

## Manager API

| Method | Path | Purpose |
|---|---|---|
| POST | `/api/codex-hook/context` | Accept a raw Hook event and build unified context |
| GET | `/api/codex-hook/roles` | List Manager-owned personas |
| GET | `/api/codex-hook/sessions` | List Manager-owned Codex bindings |
| GET/PUT/DELETE | `/api/codex-hook/sessions/{sessionId}` | Inspect, proactively bind, or remove a binding |
| GET | `/api/codex-hook/doctor` | Inspect rolesRoot, roles, and bindings |

Binding state lives in private RabiRoute runtime data at `data/codex-hook/sessions.json`. It is not plugin data and must not be committed.

## Recall and consolidation

Manager routes every normalized trigger through `RabiContextManager`, the sole caller of the existing `roleKnowledgeSnapshot()`. This preserves the same ID/title/keyword scoring, active-item boosts, required-read protocol, memory `viewedAt` refresh, plan archival, edit windows, validation, and consolidation APIs used by normal RabiRoute Agent packets.

The Hook does not embed full matched items. Codex must read every Manager GET path in `[处理前上下文确认]`, then use the existing plan and memory APIs for changes. It must not edit JSON directly and claim that the Manager lifecycle succeeded.

## Installation and acceptance

```bash
codex plugin marketplace add .
codex plugin add rabi-codex-context@rabiroute-local
```

After first installation or a bridge change, review the affected commands in `/hooks` and verify them in a new task. Verify Manager outages never trigger plugin-local knowledge fallback, unbound sessions emit no context, marker binding injects in the same turn, keyword matches refresh memory `viewedAt`, sessions remain isolated, Rabi PC can bind exact sessions proactively, `SessionStart` reinjects after startup/resume/clear/compaction, Pre/Post reasoning hooks emit only relevant deltas, same-turn duplicates stay silent, and normal message delivery uses the same context manager.

For completion reminders, verify one bound Stop turn reaches only the selected persona Route, repeated turns stay deduplicated, and workspace/persona/gateway conflicts plus a source-equals-target Codex task fail closed. Successful Stop handling must emit no stdout; failures may emit only a non-blocking system warning. Until the reminder is observed between two real Codex Desktop tasks, this capability remains experimental even when local tests pass.


## Completion message content and configuration

Complete heartbeat control replies (`heartbeat` containing `automation_id`, `decision`, then `message`) are processed before delivery: `DONT_NOTIFY` suppresses the notification, while `NOTIFY` sends only the message body. Empty bodies are also suppressed. The original Hook content remains available to other consumers. Ordinary replies, fenced examples and unrecognized formats are not subject to generic tag stripping, preventing loss of business content.

Completion notifications use only explicit destinations in persona `codexHooks.completionDeliveries` and bound-plan `messageChannels`; private project paths or issue records never imply a destination. Matching destinations are deduplicated per task turn. The source task name is read from Desktop by the full task ID; unavailable names display “未命名任务” (unnamed task), never an old plan binding label. The complete final reply is preserved without appending a stale plan next action. Long QQ messages are split into at most 3000 UTF-16 units, preserving newlines and Unicode characters. Each part has its own persistent Outbox receipt; a failed part stops subsequent sends.

The former business-specific summary sender has been removed. Confirm notification destinations in the relevant persona or plan before upgrading. Private project paths, group IDs and business rules belong only in Git-ignored persona data. Upgrading does not replay historical replies.

Windows x64 builds with MSVC and the Windows SDK share a native launcher for Codex, WorkBuddy and Antigravity. Use `node scripts/build-agent-hook-packages.mjs --hooks-only` to build just the Hook packages. Codex selects the launcher through `commandWindows` in the built marketplace. Review the five changed commands in `/hooks` and open a new session. Direct source installs and builds without the toolchain retain the portable Node command.

Concurrent cold starts of the same Windows entry elect one worker. The launcher normally waits up to 460 ms. After scheduling delays it can reserve up to 80 ms for an existing worker. A worker has at most 340 ms and will not start an expired event. WorkBuddy user settings give the host three seconds. System scheduling and shell startup also count against host deadlines. Delays can leave a turn without fresh context. Check the original receipt for late notifications. The client never replays uncertain requests.

Export `processEvent(input, signal)` in an adapter and skip stdin handling in `--rabi-worker` mode. Empty stdin warms the worker without sending an event. Workers expire after 15 idle minutes and isolate installations, logins and endpoint settings. Each event checks Manager identity, bindings and permissions.

A global skills index can opt into `--static-context SessionStart` or `--static-context UserPromptSubmit`. Prepare a UTF-8 text file named `<entry>.index`, up to 64 KiB and less than 24 hours old. The launcher escapes the text as additional context if the worker is late or unavailable. Exclude prompts, project and session data, credentials and decisions. Rabi persona hooks leave this option off.
