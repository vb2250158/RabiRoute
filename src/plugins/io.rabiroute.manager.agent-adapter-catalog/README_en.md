<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.agent-adapter-catalog

`GET /api/agent-adapters/setup?cached=1` reads the last installation snapshot for active adapters from `data/cache/agent-end-setup.json` for display only. Normal requests still perform live checks and atomically refresh the file on success.

WorkBuddy Hook script differences return `failed` with reason `script_mismatch`.

Built-in Manager plugin. Instance `manager:agent-adapter-catalog` provides `manager.agent-adapter-catalog@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

The plugin declares and registers `GET /api/scan/agents`, `GET /api/scan/agents/dsh`, and `GET /api/scan/agents/grokBot`. The dedicated Grok Bot scan reads native cloud sessions for the current account using explicit filters; it does not create a Bot, task, or replacement Runtime.

The full scan submits adapters one at a time to the shared Manager scan queue. An adapter failure is reported for that adapter and the remaining scans continue. Cancelling the request stops further submissions.

`GET /api/agent-adapters/setup` returns setup status for agents published by the current Manager: `{code:0,data:{presenceVersion:1,agents:{[type]:{installed?,hooks,mcp,quota}}}}`. The directory requires both an active adapter and `installed: true` from that computer. The provider's evidence takes precedence; legacy detection checks known launcher files without running them. Routes, sessions, settings folders and Hook status do not prove installation. Missing evidence does not prove absence. It does not scan sessions, query actual quota, or install anything. Each item has a `state`; `unsupported` means the adapter does not offer a read-only check for that item, not that it is missing. A check failure affects only the corresponding adapter or item. For `failed`, an optional allowlisted `reason` distinguishes not loaded, disabled, load failure, duplicate entries, authorization issues and unreadable inventories without exposing native errors or paths.

Adapters can publish `setupInspection: 1` in the active provider's `manifest.capabilities` and implement `setup.inspect`. This operation accepts an empty object and a cancellation signal; it returns only the items it can inspect (omitted items are `unsupported`). Only the owning adapter may inspect the minimum necessary state in its fixed configuration and installation records. It must not return contents, paths, or credentials, execute installed scripts, traverse arbitrary paths, read session files, or query external quota. An implemented check without recent evidence may report `unchecked`, which does not mean missing.

Only the directly connected local UI offers one-click setup for a verified client whose provider declares `setupInstallation: 1` and reports both `missing` and `canInstall: true` for MCP. The internal action accepts only `{"kinds":["mcp"]}`. It rechecks the same owner, access, client and gap before publication and reads back the result. No remote writes, automatic retry, approval or restart.

Candidate preparation creates only this instance's catalog service and hidden route registrations; it neither replaces the active pointer nor starts a scan. Publication switches the pointer with the active graph and restores the previous service on failure. Retirement stops only its own instance, begins route and service cleanup together, and awaits both actual completions. Repeated stop calls share one result, and old cleanup cannot clear a new instance's pointer.

Lifecycle behavior is verified with controlled native owners and real Plugin Kernel fixtures. The release workflow completes the combined build and target runtime acceptance. Scan, connection, and Hook operations retain their existing API and permission contracts.

Version `1.1.0`: Adds native Agent generation discovery while preserving existing catalog APIs.
