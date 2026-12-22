[简体中文](./README.md) | English

# DeepSeek Harness

This package owns the Agent's settings card, discovery, session operations, and delivery implementation. Manager and Gateway use the same native plugin profile. Disabling rejects new work while admitted operations retain their original leases, sessions, and external execution owners. Package metadata declares supported capabilities and maturity.

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.

Gateways with scoped handover can adopt a message-processing session binding in place. The existing pool finishes its pending writes before the replacement opens the same store using the latest binding. Shared consumers such as memory consolidation keep their existing lifecycle.

Use `dshBaseUrl` for an initial address. If omitted, Rabi uses `DSH_WEB_URL` or the local startup log. Discovery never scans ports or falls back to a fixed port.

For an existing local binding, Rabi checks the latest launch in the current DSH Home when only the port changes. It authenticates at the new address and verifies the original session ID and any bound workspace, or the original DSBot scope and bot ID. If verification fails, delivery stops. Rabi never forwards the old cookie or replays a write after a lost receipt.

In Agent services → Agent directory, the Windows adapter reads the running plugin list with the existing authorization for the exact local service. It does not refresh login or install anything. Only one enabled, active `rabi-dsh-context` is reported as installed. Not loaded, disabled, load failure, duplicate registration and authorization problems are distinct; absence from the runtime list does not prove the package is missing.

## Native DSH sessions and plugins

Under Primary Agent settings, choose a DSH session or a local DSBot as the destination. Role panel messages, voice transcripts, and automation messages addressed to the primary Agent share this setting. DSBot uses its own model and conversation. Messages with images include the local file paths.

Single-session reads and deliveries to a bound session request its native ID from DSH. The delivery validates the workspace and requires an acceptance result from DSH. If an older DSH owner returns the full catalog, RabiRoute matches the original session by its complete ID.

When recovering a configured local session, the adapter waits for readiness through the managed DSH launcher, then checks the original session ID. If the original session is archived or the original trusted connection confirms deletion, the adapter initializes a replacement under the ID reserved by RabiRoute. It rechecks that ID after an uncertain creation result and uses the title and mode from the binding. DSBot uses its own delivery API.

The session list shows top-level sessions that can be bound independently. Subagent records are available through their parent session. Discovery reports unbindable top-level sessions in a single notice.

A scan without a selected address prefers the discovered local DSH service. If a selected address fails to respond, the scan reports that address and any discovered local address that responded. The scan suggests creating a session only after successfully reading an empty catalog.

This package publishes native DSH session listings, metadata and `sessions/:sessionId/history` under `/api/agent/providers/dsh`. History calls the current DSH `session/events` owner and preserves native records, message/tool IDs, `seq`, `cursor` and `hasMore`. Queries accept `beforeSeq/throughSeq/maxMessages`. Subagent history accepts its original `parentSessionId` and `mode`; DSH verifies the durable parent/child address. Native history and Rabi delivery correspondence remain separately discoverable.

`plugins` and `bundles` read DSH runtime plugins and installed bundles. `plugin-market` lists market sources and `POST plugin-market/search` takes native `url/query`. `POST plugins/install` takes `spec/options`, `POST plugins/:name/update` takes `version/options`, and `DELETE plugins/:name` removes the original bundle. Encode a scoped package name as one URL segment. All operations use the existing authenticated DSH RPC to its original `pluginManager` / `pluginMarket`. DSH owns installation, dependencies, configuration, activation and the native result. Preserve `options.requestId` for native progress and cancellation; it does not imply idempotent installation. Reconcile an uncertain result against the original bundle/request before any manual retry.
