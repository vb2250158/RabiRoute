<!-- docs-language-switch -->
<div align="center">
English | <a href="./agent-adapter-standard-requirements.md">简体中文</a>
</div>
<!-- /docs-language-switch -->

# Standard Agent Adapter Requirements

This document defines the product, architecture, interface, reliability, UI, security, and acceptance expectations for a RabiRoute handler adapter. It applies to Desktop owners, CLIs, background services, remote bridges, bot platforms, and manual handoff applications.

Not every handler has projects, persistent sessions, tools, streaming, or cancellation. The adapter must declare what it actually supports, and the UI must not present an unverified capability as available.

## Per-provider plugin delivery contract

Each Agent platform ships as an individual native package with `rabi.plugin.json`, `agent-adapter.json`, and Manager, Gateway and Web entries. Its descriptor owns capability, maturity and saved-field mappings. Runtime services and trusted configuration cards belong to the same plugin identity. A new platform connects its real owner rather than adding a name that delegates back to a monolithic factory.

Manager and Gateway use the same plugin Profile and enablement settings, publishing host-specific capabilities. Each package owns execution, discovery, sessions and platform management. Original shared owners retain Routes, creation reservations, source authorization, plans, memory and formal delivery ledgers. Disabling rejects new work and joins actual completion of accepted resources, without closing external applications or services.

The public session API dispatches through the active plugin capability. The host owns request validation, workspace authorization, common receipts, and version leases. The provider owns native target addressing, history interpretation, execution, and result verification. Extend the shared contract for new capabilities and keep platform behavior in the plugin. An unsupported action returns an actionable error for the selected provider.

Verify a plugin version switch and rollback with the host and external client processes held fixed. Check the configured version, running version, connector version, and original session result independently. Give the persistent connection and replaceable business operations independent lifecycles. Reconcile accepted work using its original version and request ID. See [Host and plugin boundaries](host-plugin-boundaries_en.md#agent-sessions-and-desktop-connectors).

An individual scan loads the package implementation in its isolated execution boundary. Aggregation settles each provider separately so a broken package or data item affects only its own result. Page entry scans automatically once; further scans require explicit refresh. Card loading, expansion, input, health queries and saving do not scan. Missing plugins preserve saved fields, complete task IDs, remote-instance identity and primary Agent selection, without borrowing another platform's task or retargeting a delivery.

## Base integration and optional host enhancements

RabiRoute owns the common binding, resolution, delivery and receipt contracts; each adapter translates only the session interface owned by its host. DSH uses its owner API. An additional Rabi tool plugin, pinned plugin version or enhancement status is not a prerequisite for base discovery/delivery. Scanning does not request the retired `rabirouteAgent/status` endpoint or recommend installing retired plugin collections.

Host enhancements are separate and optional. A DSH sidebar displaying a bound plan is accepted against the actual host and extension versions; Codex and other Agents need not reproduce that UI. Enhancements read authoritative plans through public Rabi APIs. Base connectivity, API calls and delivery work independently of their enablement. Lifecycle Hooks are installed, diagnosed and accepted as needed, retaining existing host permissions and explicit user configuration.

Migration does not automatically uninstall extensions, change existing task bindings or roll back DSH profiles. First remove extension dependencies from base scanning, then independently verify host discovery, same-task continuation and enhancements. Passing source tests does not prove deployment in the running Manager; real delivery requires separate acceptance.

## Feature ownership: Rabi first, host extensions only where necessary

This section defines feature ownership across Rabi, DSH, Codex and other Agents; it is not a deployed-feature inventory. Business behavior and policies that Rabi can implement centrally belong in Rabi and must be exposed through shared contracts. Host enhancements only fill gaps that supported interfaces cannot address directly and that require access inside the host. A missing Rabi API is not a reason to move business logic into DSH; evaluate extending the Rabi API first.

### Responsibilities

- **Rabi owns business behavior and policies**: persona definitions, context selection, memory management and consolidation scheduling, plan state, secretary and business-task bindings, message routing, reply requests, channel sending and receipts. Rabi may delegate reasoning or tool execution to DSH, Codex or another handler; results return to Rabi without transferring policy or authoritative business state to the handler.
- **Agents own actual execution**: model calls, answers, file and tool operations, host session lifecycle and local permission enforcement remain with the actual owner. Rabi business authorization neither expands host permissions nor replaces host approval or sandbox rules.
- **Adapters translate and transmit**: Rabi-to-Agent delivery, native sessions/history and DSH-native plugin management use a platform adapter to reach the real owner. Codex Desktop delivery retains the exact Desktop task owner. Agent-to-Rabi business calls share one catalog, schema and execution owner; hosts only adapt protocols and present results. Lifecycle Hooks report host events and apply context or decisions returned by Manager.
- **Host enhancements address host-specific gaps only**: examples include capturing DSH internal events, injecting context through supported extension points, enforcing tool interception and displaying bound plans in local UI. These are ownership examples, not claims that every feature exists. Displays and temporary storage must not become authoritative business state; enhancements must not duplicate the Rabi plan engine, memory store, router or cross-Agent scheduler.

### Decisions required before implementation

Record the following in the design or task description before implementation:

1. **Business ownership**: does the capability also apply to Codex or another Agent? Rabi owns shared business rules and state. DSH tool names or UI structure must not define the common business model.
2. **API gap**: identify reusable Rabi APIs and any shared capability they need. Retain only the minimum host implementation that genuinely requires internal events, permissions or UI, and explain why Rabi cannot perform that part directly.
3. **Minimum division**: list Rabi decisions and state, adapter protocol translation, and host actions and temporary state separately. Do not introduce a second plan, persona, memory, binding or reply queue for integration convenience. Necessary caches must declare their authority, invalidation and recovery rules.
4. **Cross-Agent behavior and degradation**: identify the shared contract and actual capability differences across DSH, Codex and other Agents. Agents without optional enhancements still follow their base integration contract. Report missing host capabilities honestly; do not fabricate parity, silently switch Runtime or weaken security.
5. **Acceptance evidence**: verify shared business behavior, host adaptation and the actual target session separately. Shared behavior should cover applicable DSH and Codex paths; mark any untested Agent as unverified rather than substituting another Agent's success. Report tool registration, Hook loading, Manager health and real delivery separately.

### Ownership examples

- Memory consolidation, plan progression, secretary selection and cross-Agent reply scheduling: Rabi owns policy, scheduling and state; handlers execute authorized delegated work.
- Capturing a DSH pre-tool event and enforcing Manager's denial: the DSH Hook handles the local event and enforcement, Rabi owns business policy, and the host retains its permission restrictions.
- Displaying a Rabi plan in the DSH sidebar: DSH may provide optional UI backed by Manager's authoritative state, accepted against its actual version. Codex need not reproduce that UI; public plan capabilities remain independently available.
- Giving the model access to Rabi APIs: this is tool integration, not an independent DSH plan, memory or messaging system.

### Public capability integration and acceptance

CLI and MCP share the operation SDK. Standard MCP exposes six shared tools. A host with generic HTTP, CLI or MCP tools forwards the same public contracts without registering six native tools mechanically or rebuilding business interfaces. The DSH HTTP bridge can read `/api/agent/categories`, `/api/agent/operations` and a single-operation description, then invoke the described business endpoint. Short host hints come from that same catalog and follow its updates.

Public capabilities declare business titles, summaries, Chinese and English keywords, parameter sources (`inputSources`), related operations (`relatedOperations`) and optional `examples` in the original `ApiOperationDefinition.discovery`. Registration with the original handler publishes the active catalog. New plugins use this declaration to reach each host automatically. See [Plugin declarations and host integration](unified-agent-api_en.md#plugin-declarations-and-host-integration). Host hints provide the stable discovery workflow; actual capabilities and inputs come from the current catalog.

Configured, authenticated connections expose all public functions by default. Explicit user restrictions are explained by their visible, editable configuration. Platform session adaptation and public business calls preserve their original target owner, request ID and receipt.

The catalog lists API capabilities, not computers, messages or plans; `total` counts operations. Discover and call the actual resource directory before reporting computer counts or online status. An empty search or terminal-session list describes only that query result.

Acceptance records the current host tools, loaded hints and adapter version. Scenario queries such as “computer list” and “group history” must find real APIs and read their business resources. A Host version, HTTP 200, tool registration or source build alone does not establish that scenario. See [Unified CLI and MCP API](unified-agent-api_en.md) for discovery and input rules.

Representative task acceptance starts with the user’s wording and covers unified search, describe, parameter acquisition, the actual business call and readback. Record the host’s actual tools, loaded hints and current Manager identity. Verify automatic registration using a new plugin capability whose name and keywords are absent from the core. Continue through other available entries when one source or operation fails. If discovery, connectivity or the retrieval tool is unavailable, record the failure once and continue the original task. Record the actual capability gap when choosing host-specific tools under current authorization.

## One-sentence standard

> A user should be able to discover the handler, bind the correct project/session, deliver a message reliably, and understand real status and results without learning ports, processes, or UUIDs. Failure must identify the broken layer and must not silently change Runtime, session, owner, or permissions.

## P0 contract

Every adapter must satisfy these rules before advanced features matter:

1. For Codex, reuse the bound task when its immutable ID exists and the owner record is not archived, then deliver with the currently configured workspace. The task's saved default cwd, owner title, and SQLite `title` must not participate in identity. Other adapters with fixed workspace ownership still enforce their own contract. If the saved ID is archived, do not reuse another same-name task. At a real delivery or save commit point, idempotently create a new task, persist its ID, and deliver there. If Desktop wake-and-retry has completed and the exact ID can no longer be read from local state, create a replacement scoped to the old ID, deliver there, and return a warning.
2. Only when the ID is empty, invalid, or actually missing, search by the Manager-saved name plus normalized workspace. Rebind the unique most recently updated match when one or more candidates exist, create once only when there is no match, and ask the user only when the maximum update time is tied or unusable.
3. Deliver to the real owner that provides the user-visible task and tool context. Sharing a database, title, or session ID with a second Runtime is not unified ownership.
4. Saving settings completes the binding transaction and persists visible name, full session ID, and workspace together.
5. A Desktop/owner rename, saved-cwd drift, or stale title metadata must not change a Codex target: the full ID remains authoritative and the current workspace controls only that delivery. When the user explicitly types a new name in Rabi, the UI clears the old ID before the same lookup/create flow persists a new binding.
6. Scan once when the settings surface opens, then only on explicit refresh. Input, blur, save, health polling, and timers must not create an uncontrolled scan loop.

If a handler cannot reach the product's real owner through an official or verified bridge, mark it `experimental` and say that user-visible session delivery is not guaranteed.

## User-observable contract

The user must be able to answer:

- Is the handler installed and authenticated?
- Which project/workspace and session are bound?
- Is that binding verified or inferred?
- Was the last message accepted by the real owner?
- Is the owner idle, active, unavailable, or ambiguous?
- Which layer failed: discovery, authentication, project, session, transport, owner, turn, result, or output policy?
- What is the safest next action?

Status must come from the actual handler/owner whenever possible, not from a locally fabricated “connected” flag.

## Shared vocabulary

| Term | Meaning |
| --- | --- |
| ModelProvider | Vendor providing accounts, models or cloud services |
| Catalog provider | Capability-provider identity in the public catalog; the wire field remains `provider` |
| Handler/Agent | Product or service that understands and performs the task |
| Host | User-facing application or interface |
| Runtime | Process/service that executes turns |
| Owner | The component that owns the real task, events, tools, model, and permissions |
| Transport | Channel used to communicate with that owner |
| Adapter | RabiRoute boundary that translates packets into the handler protocol |
| Workspace/Project | Safety and context scope for a session |
| Session/Task/Thread | Handler-owned conversation identity |
| Turn | One execution inside a session |
| Tool/Capability | Function registered by the actual owner/runtime |

Do not use “same product” as evidence of “same Runtime,” and do not use “same session ID” as evidence of “same owner.”

## Architecture boundaries

```mermaid
flowchart LR
    R["RabiRoute AgentPacket"] --> A["Handler adapter"]
    A --> O["Real handler owner"]
    O --> S["Session / turn / tools / results"]
    R --> X["RabiRoute Outbox policy"]
```

- RabiRoute owns routing context and external-output gates.
- The handler owner owns task execution, tools, model, sandbox, and internal approvals.
- The adapter translates and reports; it does not become a second owner.
- Handler runtime approval does not authorize QQ, documents, devices, or other RabiRoute external outputs.

## Maturity levels

### `stub`

Manual handoff only: open an application, copy a prompt, or generate a file. Do not claim persistent-session injection or reliable result tracking.

### `experimental`

Some discovery/delivery code exists, but real owner continuity, repeated same-session delivery, external compatibility, or recovery is not fully accepted.

### `verified`

The adapter has real owner-level delivery, configuration/diagnostics, automated contract tests, and environment-specific acceptance evidence. “The process started” or “the API returned 200” is not enough.

## Capability checklist

### Discovery and environment

- Detect installation/version and the exact executable/service being used.
- Distinguish “not installed,” “not running,” “not authenticated,” and “unsupported version.”
- Do not mutate user-level environment, registry, or host startup arguments just to make the integration work.

### Authentication and authorization

- Report credential presence without printing secrets.
- Keep authentication ownership with the handler product.
- Separate handler permissions from RabiRoute external-action policy.

### Workspace/project

- List or validate workspaces where the handler supports them.
- Normalize paths and reject workspace mismatch.
- Do not silently switch to another project because it has a similar name.

### Session discovery and display

- Use full IDs internally. For Codex, validate the exact ID and archived state; treat the saved name and default cwd as metadata, and the current workspace as the delivery context.
- Show a human-readable name and last activity in the UI.
- Support complete listing or reliable pagination.
- For same-name sessions in one workspace, sort by parseable `updatedAt` and bind the unique maximum; do not depend on database return order. Preserve ambiguity only when the maximum time is tied or all candidate times are unusable.

### Session resolution and controlled creation

- Read the saved complete ID first. Keep a valid owner binding through a display rename.
- Fall back to name plus workspace only when the saved ID is absent, invalid, or confirmed missing. An explicit target change clears the old ID and uses the bind flow. An archived ID follows the replacement rules above.
- When one or more exact name/workspace matches exist, bind the unique latest `updatedAt`; create only when the match count is zero. A tied or unusable maximum requires explicit selection.
- Create idempotently and serialize concurrent first deliveries.
- Treat delayed indexing as “wait for the same session,” not “create again.”
- Persist the new ID before sending later messages.

### Delivery

- Deliver to the real owner and expose whether the message was started, steered, queued, or rejected.
- Serialize messages where concurrent delivery would corrupt session order.
- Fail closed when the intended owner is unavailable.
- Do not add a hidden fallback Runtime or permission expansion.

#### Delivery to an existing binding

1. **Address the complete identity.** Use the saved provider, owner instance, and session ID with a native exact read or an owner-maintained keyed index. Catalog discovery, pagination, name matching, and UI enrichment belong to discovery or binding. Use binding recovery only after the owner confirms the ID is missing or archived. Preserve the binding on connection, authentication, timeout, cancellation, and transient index failures. If a legacy owner ignores the exact selector, match the complete ID and document the full-catalog cost and the condition for retiring compatibility.
2. **Validate facts at their owner.** Preparation reads identity and the fields required for execution. The send boundary confirms current authority, target, and owner-specific execution constraints. Perform a fresh exact check only when authority, instance, session ownership, workspace, or mode can change and affects correctness. In a peer delivery, the receiver verifies its instance and session, and the sender validates the receipt against the original delivery identity. Display titles, sidebars, activity, and catalog cache are outside admission for an existing binding.
3. **Honor the request budget.** Propagate cancellation to owner reads and sends that support it. Bound each phase by the overall deadline. Measure target resolution, native preflight, owner acceptance, receipt persistence, and RPC count during acceptance. The Gateway’s Manager deadline covers connection, response, and closure. Partial response bytes leave that deadline in place.
4. **Confirm against the original owner receipt.** Relay, Gateway, HTTP, and local queue acknowledgments record their respective stages. Mark acceptance after the exact owner confirms the same delivery and session. A positively proven no-send failure preserves the reservation so the same intent can resume. A disconnect after sending or incomplete evidence stays unconfirmed and is reconciled by the original delivery ID. Return an already committed receipt under current authorization, including when the owner is offline, the session is archived, or its catalog is unavailable.
5. **Exercise the normal send entry point.** Prove that an existing binding uses no full-catalog request with many unrelated sessions. Cover missing and unreadable targets, cancellation, revocation, failure before the write, lost response after acceptance, and duplicate requests. Assert exact-read and execution counts. Temporary tasks, webhooks, bots, and manual handoffs report only the stage supported by their owner's acknowledgment.

### Status, events, and results

- Report binding, owner readiness, active turn, last accepted delivery, and last error separately.
- Prefer owner events over polling; use bounded polling where events are unavailable.
- Do not report a message as delivered merely because it was written to a local file or queue.

### Tools, model, sandbox, and approvals

- Treat these as owner capabilities.
- Do not promise a tool because its name appears in a prompt.
- Do not let route configuration silently override the model or sandbox of an already-owned Desktop task.
- Show unavailable capability explicitly.

### Diagnostics

Errors should identify the layer and include a safe remediation. Never print tokens, cookies, passwords, raw IPC payloads containing secrets, or private conversation content.

### Lifecycle and upgrades

- Handler and RabiRoute must start, stop, and upgrade independently unless the product explicitly defines otherwise.
- Version-sensitive private bridges require detection, regression tests, and fail-closed behavior.
- Remove retired scripts, UI entries, environment variables, and fallbacks rather than leaving hidden dual implementations.

## Recommended capability model

```json
{
  "maturity": "verified",
  "discovery": { "installed": true, "version": "..." },
  "authentication": { "ready": true },
  "workspace": { "supported": true, "selected": "..." },
  "sessions": {
    "list": true,
    "read": true,
    "resolve": true,
    "create": true,
    "rename": true,
    "pagination": true
  },
  "delivery": {
    "owner": "desktop-task",
    "start": true,
    "steer": true,
    "stream": true,
    "cancel": false,
    "fallback": false
  },
  "capabilities": {
    "modelOwnedByTarget": true,
    "toolsOwnedByTarget": true,
    "sandboxOwnedByTarget": true,
    "approvalsOwnedByTarget": true
  }
}
```

Unsupported fields should be false or absent—not simulated.

## Recommended Manager API semantics

- `scan`: explicit discovery with maturity, requirements, warnings, and endpoints.
- `list`: paginated session/project listing.
- `read`: read exact immutable ID.
- `resolve`: for Codex, validate the full ID and archived state first without comparing saved cwd or mutable title metadata; only then fall back to name plus workspace and optional idempotent creation.
- `create`: controlled creation with a returned immutable ID.
- `send`: deliver through the real owner.
- `status`: owner/binding/turn/result state, not just process existence.

Mutating APIs must be explicit. Health scans remain read-only.

## WebGUI requirements

- Show maturity next to the handler name.
- Separate install/auth, workspace, session binding, owner readiness, and last delivery.
- Display names for people; retain full IDs internally.
- Make “scan,” “select,” “save binding,” “initialize,” and “send test message” distinct actions.
- Warn before a real test that can create a session or start a turn.
- Do not claim “connected” when only configuration exists.

## Required test matrix

At minimum, cover:

- installation/authentication states;
- valid Codex ID reuse across saved-cwd or title changes, archived-binding replacement and persistence, plus fixed-workspace mismatch behavior for adapters that own workspaces;
- unique/latest same-name rebind, tied-latest ambiguity, and zero-match creation;
- delayed indexing and concurrent single-flight creation;
- Desktop-side rename continuity and explicit Rabi-side target switching;
- complete pagination beyond 100 sessions;
- bounded scan count;
- exact-ID delivery with a large unrelated catalog, with native lookup and send counts and total elapsed time;
- cancellation before the write and disconnection after acceptance, with one actual send across original-ID recovery;
- owner unavailable with no fallback;
- start versus steer behavior;
- status and error transitions;
- independent cold start and shutdown;
- secret redaction and repository hygiene;
- real owner-level acceptance in the target product.

## New-adapter documentation template

Every public integration guide should state:

1. Product boundary and maturity.
2. Real owner and transport.
3. Supported discovery/auth/workspace/session operations.
4. Delivery and result behavior.
5. Tool/model/sandbox/approval ownership.
6. Failure and no-fallback rules.
7. Configuration and public-safe examples.
8. Acceptance matrix and remaining environment checks.

## Red lines

- Do not replace the intended owner with a convenient background Runtime.
- Do not use display names as immutable identity.
- Do not create duplicates after temporary read/index failure.
- Do not scan continuously from UI reactivity or health polling.
- Do not report `verified` from a scan-only or process-only test.
- Do not leak credentials or runtime data.
- Do not let a handler adapter redefine RabiRoute's router or Outbox boundary.

For the Codex-specific release gate, see [Codex Desktop Integration and Acceptance Contract](codex-desktop-agent-acceptance_en.md). For historical failures and design lessons, see [Agent Adapter Integration Lessons](agent-adapter-integration-lessons_en.md).
