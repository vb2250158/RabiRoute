<!-- docs-language-switch -->
<div align="center">
English | <a href="./agent-adapter-standard-requirements.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute Agent adapter requirements

Before integrating an Agent, establish where it receives messages, which session or service instance executes them, and where users see acceptance, execution, and results. Desktop sessions, CLIs, services, devices, and manual handoffs expose the interactions each platform actually supports. Use the [Agent adapter workflow](../skills/create-rabiroute-agent-adapter/SKILL.md) for implementation and review.

## Ownership, configuration, and publication

| Owner | Contract |
| --- | --- |
| RabiRoute host | Owns Routes, workspace constraints, source and target authorization, session creation reservations, shared business state, and the delivery ledger. Dispatches through active plugin capabilities. |
| Agent plugin | Owns its protocol, identity resolution, scan, native operations, interpretation of receipts, and provider-specific configuration and UI. Uses the public SDK for shared contracts. |
| Native Agent or service | Owns its sessions, execution, model, tools, approvals, permissions, and event stream. A promise of live desktop visibility requires the actual desktop task owner to execute the turn. |

Maintain the implementation in `src/plugins/<stable package ID>/`. The `rabi.plugin.json` manifest declares the package ID, version, and applicable Manager, Gateway, and Web entries. The `agent-adapter.json` descriptor declares the provider type, display name, transport, maturity, capabilities, and binding field mapping. Use `route-config.json` when the package owns Route fields and their mappings or compatibility reads. Use the actual product name for display and keep persisted IDs independent of names and versions.

Register providers through the SDK and declare workers and Web renderers where applicable. Verify Manager, Gateway, and Web adoption independently. Upgrade under the existing instance ID and settings. Stop admitting work before draining accepted operations and releasing resources. External applications own their own startup and shutdown. The plugin cleans up its own CLI children and workers. Exclusive resources wait for the original instance to retire. Verify independent initialization before enabling it. [Host boundaries](host-plugin-boundaries_en.md) · [Plugin lifecycle](plugin-publication-lifecycle_en.md) · [Independent builds](plugin-source-layout_en.md)

## Adding an Agent connector and configuring the primary Agent

- Agent Services → Agent directory lists an endpoint only if that computer has the corresponding active adapter and a verified launcher or native service. Previous bindings, sessions and Hooks do not prove installation. Offline or unverifiable computers keep their status without unverified rows. Installation does not imply sign-in or readiness; opening settings runs the supported checks. The shared Agent capabilities button shows supported adapters separately.
- Execution nodes report a configured endpoint under its original node and endpoint IDs only when both the active provider and a local launcher are verified on the current connection. Legacy, disconnected and expired reports cannot produce rows from settings alone. Viewing the list does not activate execution plugins. Unavailable per-node checks are labeled separately.
- Hook, MCP and quota checks are independent. Missing recent quota evidence shows Not checked; session usage is not a quota balance. One-click setup appears only for a confirmed gap that the local provider can safely fill. For example, an existing Copilot CLI profile file is never overwritten. Complete approvals and restarts in the original client.
- In a role's Message Connectors, select a device and an existing Agent endpoint to bind it. Enabling, disabling, or removing the binding changes only that role's access to the endpoint. It does not install software, change authorization, or remove the endpoint itself. The card links to Agent Endpoints for connection settings.
- When the user selects a primary Agent in Basic Info, check the role's saved binding against that Agent's native requirements. Apply the selection directly if its configuration is ready. If required settings are missing, open Primary Agent Configuration and apply the selection after it is saved. Closing the dialog keeps the previous primary Agent.
- Store the native session and execution directory with the binding that uses them. Primary Agent Configuration shows only the fields the provider needs or supports. Explicit deliveries, plans, and tasks choose their own session where applicable. Adding or browsing a connector and choosing a primary Agent do not create sessions or send messages.

## Delivery to an existing binding

1. Use the stable identities for the source device, Agent instance, and complete native session ID, as applicable. Names are for display or an explicitly supported lookup. Validate workspaces against the native contract. For Codex, the full task ID addresses the original Desktop task; the Route's execution directory may differ from the task's remembered default. For workspace-bound providers, validate native workspace ownership.
2. Prefer exact lookup or a verifiable, fresh owner index. Sending to an existing ID should avoid fetching the entire session catalog. Measure native lookups and execution attempts with a large catalog, cancellation, a lost receipt, and retries. [Exact lookup example](agent-adapter-integration-lessons_en.md)
3. Preserve a binding if its target is temporarily unreadable, offline, or has an uncertain receipt. Check the original owner, delivery ID, and execution phase. For a confirmed missing target, follow the provider's documented recovery contract and the user's binding settings. Keep instance, runtime, and session changes explicit.
4. Resolving by name, replacing archived sessions, and creating sessions are optional. When the chosen binding mode permits one of these actions, use the provider's workspace and disambiguation rules. Automatic creation must make resolution, reservation, persistence of the native ID, and first delivery recoverable. Reuse a created ID if first delivery fails. Reading or browsing cannot create sessions.
5. Providers without sessions bind an appropriate service instance, device, or command configuration. State whether execution starts new work or addresses an existing target. Represent open and copy actions as a manual handoff.

For the configured local primary Agent, the active adapter declares `managedTasks.configuredSessionRecovery`. Its `binding.lookup` verifies the original session and can start the configured owner through the native launcher. After the native owner confirms deletion or archival, the host calls `binding.recover` with a stable reservation ID. Once the adapter confirms an initialized session under the same owner, the host updates the route under its original revision and uses the existing delivery path. Connection, authorization, workspace and uncertain-result failures preserve the original binding. Existing message records are reconciled using their original receipts.

Mobile direct chat waits briefly for the persona knowledge index, then can deliver the original message using the configured persona. Optional recall is deferred while the index warms. Persona, device and authorization checks still follow the original route.

### Receipts and permissions

Distinguish launched, accepted, completed, rejected, and uncertain outcomes. Report a stage only when supported by the native receipt, target history, or process-exit contract. Preserve the original delivery ID and content identity when an outcome is uncertain. Use the declared recovery surface to check it. Replaying an unknown delivery can duplicate it. Report async identifiers and terminal status where supported. Manual handoff reports only the manual action.

Preserve both the RabiRoute and native authorization boundaries. Each owner protects credentials, sessions, and logs. Diagnostics retain only the necessary identities and sanitized errors. For remote delivery, verify the combined device, instance, authorization revision, and native session. For file inputs, validate the workspace, paths, and transfer limits at the applicable boundary. [Delivery and response contract](rabi-agent-interfaces_en.md)

## Capabilities, discovery, and UI

Agent adapters declare Rabi-specific integrations in `agent-adapter.json` under `rabiEnhancements`. Each entry has a stable `id` and a display `label`. The Manager entry publishes them as `manifest.capabilities.rabiEnhancements` on its own `agent-adapter` registration in `GET /api/plugins/catalog?host=web`. The dialog shows the first three tags in declaration order. Select the ellipsis to see any remaining tags. The adapter's Web module owns label translations.

WorkBuddy and Google Antigravity use this field to declare Hook support. Verify installation and invocation through the adapter operations and runtime events.

The Agent Services capability table reads active `agent-adapter` registrations from `GET /api/plugins/catalog?host=web`. Each adapter declares `agentServices` in its own `agent-adapter.json` and publishes it with its Manager provider as `manifest.capabilities.agentServices`. The keys are `listSessions`, `readMessageHistory`, `sendMessages`, `viewSubagents`, and `usageStatistics`. Set a key to `true` when the feature is integrated into Agent Services. Usage additionally requires the usage module and collected records. Feature requests still reach their native owners through the [unified Agent API](unified-agent-api_en.md).

Agent Sessions discovers providers from the current device's active registrations. Session listings and history use `threads.list`, `threads.read`, and `threads.history` with the original session ID. Text history returns `entries` in conversation order with a `sequence` and a `record` containing the message role, text, and any timestamp or ID supplied by the native provider. Providers that start at the newest page return `direction: "older"` and a `nextCursor` for older messages. Verify both `threads.send` and the page's `/api/agent/webchat` path through `endpoint.execute`. Return a native receipt identifier as `nativeReceiptId` when available and retain the Rabi delivery ID for lookup and recovery.

Declare `workspace: "none"` in `sessionOperations` when the service resolves its own context and needs no Manager-side execution directory. In this case, project paths returned by the native provider are session metadata. The provider handles any explicit execution path according to its own contract. Local CLI and fixed-project providers continue to validate the original session directory.

When a provider integrates a native subagent index, a `list` request with the complete `parentThreadId` calls `threads.members` and returns the native parent-child relationships. Child sessions can be read by their original IDs. Mark view-only sessions with `readOnly: true` and reject sends at the native owner.

- Derive supported behavior from active registration and the native owner. See the [Agent capability type](../src/shared/agentAdapterCapabilities.ts). Verify `managedTasks.agentThreads`, plan and memory tasks, hooks, attachments, and receipt recovery independently. `nativeThreadOperations` denotes the provider's native thread operation. `sessionOperations` denotes the shared list/read/send contract, with creation and receipt observation when declared. A single HTTP acknowledgement does not establish recoverable history.
- Use the [unified Agent API](unified-agent-api_en.md) to discover, describe, and call actual operations. External clients resolve the current Manager through the Host or READY report and verify its identity with `/meta`. Register the schema, `discovery`, and parameter sources with the native handler. Host hooks and enhancements cover internal events, tool injection, permission enforcement, or UI. Plans, memory, and routing use the shared owners.
- Expose installation, sign-in, projects, sessions, health, and repair as supported. Scans provide bounded discovery. Aggregation reports each provider's result separately. Reuse observations scoped to the Route, Agent instance, and owner; initial need, target changes, explicit refresh, or paging can request a scan. Typing, blur, save, and polling must avoid repeated full scans or implicit sign-in, creation, or message delivery.
- Shared pages read the active catalog. Providers register instance-scoped renderers and translations. Verify Agent settings and the role's Message Connectors according to the renderer each uses. Offer searchable selection when discovery exists. For manual input, explain the complete ID or endpoint format and what can be verified. Distinguish configured, active, signed in, reachable, deliverable, and unknown. Preserve existing settings and targets when a plugin or scan is unavailable and show the applicable recovery action. [WebGUI guidelines](../skills/rabiroute-ui-design/SKILL.md)

## Maturity and acceptance

| Declaration | Evidence |
| --- | --- |
| `stub` | Placeholder or manual open/copy interaction. No automatic delivery receipt. |
| `experimental` | Automated implementation exists. Relevant live environment, target, outcome, or recovery evidence is incomplete. |
| `verified` | The declared scope was accepted against the actual host and target session or endpoint. Record source tests, mocks, catalog loading, and live acceptance separately. |

| Where applicable | Acceptance evidence |
| --- | --- |
| Registration and configuration | Selecting an Agent adds its connector in one step. Choosing an unconfigured primary Agent opens configuration, a ready binding switches directly, and closing the dialog keeps the previous primary Agent. Read back the catalog, instance, and saved fields. Verify missing packages, inactive instances, and existing data. |
| Delivery and continuation | Verify the native target, input, accepted/completed stage, and original identifier through the real entry. Use two distinct test messages to verify continuation in the same session. Cover unavailable owners, incorrect instances, bad IDs, timeouts, and recovery. |
| Session listing or creation | Check paging, filtering, duplicates, and path semantics. Exercise concurrent saves, first delivery failure, and retry. Keep reading and browsing side-effect free. |
| Desktop, hooks, permissions, or enhancements | Verify the actual owner, visible events, and tool permissions. Confirm the native host and RabiRoute can start on their own. Accept baseline and enhancements separately. |
| Resources or independent publication | Verify failed initialization, disable, drain, and rollback. Record active versions, package hashes, and Web assets. Verify original receipts remain queryable. |

Use isolated processes, configuration, and test sessions. Record the evidence level, active version, and outstanding criteria for each capability. See [Codex Desktop acceptance](codex-desktop-agent-acceptance_en.md), [Device Agent](device-agent-adapter_en.md), and plugin documentation for platform-specific contracts.
