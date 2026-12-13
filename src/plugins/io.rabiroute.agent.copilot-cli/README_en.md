[简体中文](./README.md) | English

# Copilot CLI

Local one-click setup requires a verified client and runtime, an existing profile directory and an absent MCP file. Clicking creates only the Rabi registration. Existing files are never replaced and approval and trust settings are not changed. The result is checked again. Inspect conflicts or failed checks in Copilot CLI instead of repeating the action.

The Agent directory checks the [Copilot CLI user configuration](https://docs.github.com/en/copilot/how-tos/copilot-cli/customize-copilot/add-mcp-servers) (`mcp-config.json` under `COPILOT_HOME` or `~/.copilot`). Configured means that `mcpServers.rabi` points to the current installation's Node and `apps/rabi-mcp/knowledge-mcp.mjs`. A missing file or an explicit server map without that key means not configured. Invalid data, conflicting names and stale paths fail the check; unsupported transports such as HTTP do not imply absence. The check never executes commands, queries servers or changes settings. It does not attest to project overrides, session enablement or tool approval.

This package owns the Agent's settings card, discovery, session operations, and delivery implementation. Manager and Gateway use the same native plugin profile. Disabling rejects new work while admitted operations retain their original leases, sessions, and external execution owners. Package metadata declares supported capabilities and maturity.

Choose a locally discovered Copilot CLI session in the settings card to save its full ID. Delivery resumes it with `--resume=<full ID>`. A legacy name-only binding must match a unique session in its working directory. Refresh and choose the intended target if the name is ambiguous. Clear the binding to start a new session. Omit session selection flags from `COPILOT_CLI_ARGS` when a route has a binding. [GitHub Copilot CLI command reference](https://docs.github.com/en/copilot/reference/copilot-cli-reference/cli-command-reference)

The manifest declares `entries.web.module: "./web/client.mjs"` directly. The complete Web build generates this file, re-exporting `activate` from the package's independent `/assets/…` module. The publisher pins the card assets to the same Web release; no additional `web.mjs` forwarding file is needed.

Windows `.cmd` / `.bat` launchers receive a fixed English pickup instruction. The original message stays in the delivery's existing private UTF-8 prompt file; only its path is supplied through that child's `RABIROUTE_COPILOT_PROMPT_FILE` environment variable. Copilot reads that file to perform the original task, so quotes, newlines and command characters in a message are not interpreted by cmd. Native executables continue to receive independent arguments. User-managed `COPILOT_CLI_ARGS`, working directories and sessions remain available. Custom arguments that omit `{prompt}` retain stdin mode; a script launcher's stdin likewise receives only the fixed pickup instruction.

See the [Agent integration requirements](../../../../docs/agent-adapter-standard-requirements_en.md) for configuration switching and shared-task dependencies, and the [SDK](../../../contracts/plugin-sdk/README_en.md) for lifecycle contracts.

Gateway replacement waits for the previous CLI request's process and output streams to close. On Windows, a timeout stops that delivery's process tree and waits for the original close before releasing the lease. A signal, launch failure, or timeout produces a failed delivery result.
