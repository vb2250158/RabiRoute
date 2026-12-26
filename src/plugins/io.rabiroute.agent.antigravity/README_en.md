[简体中文](./README.md) | English

# Google Antigravity

The Manager reads the conversation index through a scan worker so it can serve other requests while the local index is slow. Search, workspace filters and pagination use the same parameters. Reading the directory never creates a session or sends a message.

This package owns the Agent's settings card, discovery, session operations, and delivery implementation. Manager and Gateway use the same native plugin profile. Disabling rejects new work while admitted operations retain their original leases, sessions, and external execution owners. Package metadata declares supported capabilities and maturity.

After AgentAPI responds, RabiRoute checks the original conversation transcript. An AgentAPI response alone leaves the request submitted and awaiting confirmation. Check that conversation before deciding whether to resend.

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.
