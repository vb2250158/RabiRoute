<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.rabilink-relay

Built-in Manager plugin. Instance `manager:rabilink-relay` provides `manager.rabilink-relay@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

Persona updates leave the Relay and HTML sharing connections in place. Relay reads device profile templates through the host service. Replacing Relay itself still waits for the previous activation to retire.

When the old instance stops accepting work, directory reads and connection probes can end early. Device selections that share a discovery request, accepted writes and native connections retain their own completion requirements.

Relay registers cleanup once before acquiring resources. If the deadline expires, the kernel keeps tracking the original cleanup and blocks takeover. Late completion can confirm retirement without reviving a failed startup. Applying the configuration again can then prepare a fresh instance.

Candidates prepare only their own Peer instance, video receiver, and routes. Publication uses the SDK's `context.publication.add`: synchronous `publish/rollback` switches or restores the Peer pointers and synchronization callback inside the same Manager. After publication, LAN discovery and Relay synchronization start only after the previous activation fully retires. Preparation or pointer publication failure preserves the previous instance; startup failure after publication follows kernel runtime-failure handling.

Retirement releases only the activation's own routes and native sessions, joining accepted requests, streams, connection attempts, and actual HTTP/WebSocket producers. Only the owner of the current synchronization callback may stop the shared Relay/LAN services; an old activation cannot close its replacement. This lifecycle does not change the public API capabilities available to authenticated remote connections.

When the shared LAN listener stops, Peer starts closing the upgraded connections it owns, and the listener waits for those sockets to close. Deadlines and cancellation for finite Relay and local HTTP requests remain active through the response body. The Relay event stream reconnects automatically after disconnect or heartbeat expiry. A fresh `ready` event restores online status.

Starting with 0.1.18, retiring a Relay instance cancels pending read-only peer discovery and model catalog probes. Accepted selections and writes keep their original requests. Check the original receipt if a result is uncertain. A pending or failed connection close keeps retirement unconfirmed until the connection actually closes.

Isolated verification: `node --import tsx --test --test-concurrency=1 src/peerTunnel/pluginRuntime.test.ts` covers candidate failure, publication rollback, successful replacement, old slow-request drain, native HEAD, and actual cancellation cleanup without connecting to real remote peers. Installed-runtime acceptance belongs to the coordinated publication workflow.

Version `2.0.0`: Device Agent management belongs to its independent Agent plugin; this package retains Relay/Peer transport and device configuration.

Speech capability checks and requests resolve the current Speech owner endpoint instead of caching its startup port. Unavailable Speech is isolated from Manager and resource tunneling, and subsequent requests use the new ready address. Connection settings use speechServiceMode=managed for Rabi ownership and configured for an explicit speechServiceUrl. Legacy configurations without a mode migrate the historical default to managed while retaining its URL; custom URLs remain configured. A URL-only patch explicitly selects configured mode.
