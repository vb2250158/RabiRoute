<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.diagnostics

In WebGUI, open Logs & diagnostics → Runtime logs. Search and select one or more modules or plugins to filter the current role's latest 30 logs. When both filters are set, an entry must match both. Use Source not marked to find entries without a plugin source. Select a long entry's preview to expand its full message.

Instance `manager:diagnostics` provides `manager.diagnostics@1`. `operations.mjs` owns the HTTP contract and handler for `/api/gateways`; changing this query does not require changing the host business provider table.

The plugin reads existing Gateway state through `host.manager.gateway-status@1.readStatuses()`, without copying runtime state, configuration, or caches. It registers operations through the SDK's `host.manager.operations@1`; registration disposal follows the plugin effect lifecycle. The common API ingress retains authentication ownership. Owner failures propagate to the existing API error handler rather than becoming empty success responses.

The core plugin owns `/meta` independently of this plugin's lifecycle. The runtime logs page uses the existing Gateway diagnostics API and ships with the diagnostics plugin.
