<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.message-adapter-control

Use Role configuration → Message connectors to add, enable, disable, and check message endpoints and Agent connections. Select a card's gear to open its connection settings. Set the primary Agent's session, working directory, model, and reasoning effort under Profile → Primary Agent settings. Configure message delivery rules under Automation. Cards show “Initializing” during startup and health checks, and the enable switch returns after the connection recovers.

Use the DSH card's gear under Message connectors to manage the service address and authorization. Primary Agent settings use that connection to read sessions and models.

Select Add message endpoint or Add Agent to open the picker. Browse message endpoints by purpose or search by name or purpose. Browse Agents by device or search by device or Agent name. Selecting a connector opens its connection settings.

Agent plugins can publish connection controls in `route.adapters.agent-connection-settings`. Message connectors match the controls by Agent type and published instance.

This built-in Manager plugin uses the original scan service and message-adapter probes through `host.manager.message-adapter-control@1`, and provides `manager.message-adapter-control@1`. Page and navigation entries remain plugin contributions.

`createMessageAdapterControlOperations` installs `GET /api/scan/message-adapters` from the same executable contract, with operation ID `manager.message-adapters.scan`. Results include adapters, independent health, scan diagnostics, NapCat instance observations and the original gateway summary. Optional `gatewayId` is returned as request metadata and does not filter probes. The first repeated value wins; an empty value means absent. Unknown query fields and request bodies remain ignored.

Message Connectors saves the last observed card statuses by route and view. When the page opens, it reads the Manager's disk cache and checks connections in the background. Successful checks update each card, and temporary failures retain the previous status. The cache stores status labels in `.runtime/connector-status-previews.json` under the Manager data directory.

The remote primary Agent in Profile shows the device and Agent names saved in the browser while it reads the current directory. Device directory changes and reconnection refresh the visible page. The cache holds names scoped to the route, device, and Agent instance. A permission failure clears the affected names.

Scanning reuses the native provider registry, parallel bounded scans and health summarizer. A timeout is not evidence that an adapter is offline or logged out. The operation does not install adapters, change configuration, launch processes, log in or repair anything. Authenticated remote connections use the same public contract and existing explicit user disables, without another per-adapter permission layer.

Native probes may read local material, inspect processes or contact configured endpoints. The scan deadline bounds response waiting only. Actual adapter and NapCat probes share the service tracking set. Retirement stops admission, joins registered operations and real probes, then unregisters providers. HTTP 200 and scan observations do not prove physical-device, login or messaging acceptance.
