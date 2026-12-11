<!-- docs-language-switch -->
<div align="center">
English | <a href="./README_zh.md">简体中文</a> | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute](assets/rabiroute-hero-connections.webp)

**Connect your Agents to the tools and devices you already use.**

<p>
  <img alt="Current version: 0.15.199" src="https://img.shields.io/badge/version-0.15.199-3178c6">
  <a href="./LICENSE"><img alt="MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
</p>

The repository version is 0.15.199.

RabiRoute is a self-hosted gateway for your Agents. It connects QQ, phones, and other message sources to Agents such as Codex, routes instructions to the session you choose, and returns results through a configured channel.

[Download for Windows](https://github.com/vb2250158/RabiRoute/releases/latest) · [Open the user guide](docs/user-guide/README_en.md) · [Watch the product demos](https://rabiroute.cottongame.com/#scenarios)

## From a QQ message to an Agent session

Ask “Can you finish checking the build?” in a QQ group. NapCat brings the message into RabiRoute. A matching rule delivers it to your selected Codex task. The conversation stays available in QQ and the WebGUI. With replies enabled, the result can go back to the same group.

[![QQ Message services preview with chats on the left, conversation history in the middle, and group members on the right](assets/readme-preview/message-services-en.webp)](assets/readme-preview/message-services-en.webp)

This is the WebGUI’s QQ (NapCat) view with sample accounts, groups, and messages. [Browse QQ conversations and see what the connection can read](docs/user-guide/message-services_en.md)

## Get started

1. [Install RabiRoute](https://github.com/vb2250158/RabiRoute/releases/latest) and open the WebGUI from the Windows tray. Keep an existing Codex Desktop task open.
2. Select or create a local role. Under **Role settings → Message connectors**, bind the task as the primary Agent, confirm its working directory, and save.
3. Open **Channel check** and click **Test delivery** on the Codex node. **The first delivery succeeds when the same test ID appears in the original task.**

The first test works without signing into QQ. [First delivery and troubleshooting](docs/user-guide/first-route_en.md) · [Run from source](docs/getting-started_en.md) · [Ask an Agent to install it](INSTALL_en.md)

## Find the page for your task

| Task | Start here |
| --- | --- |
| Connect QQ or another endpoint and browse chats | [Message services](docs/user-guide/message-services_en.md) |
| Find Agent projects and continue an existing session | [Agent services](docs/user-guide/agents-and-sessions_en.md) |
| Route messages to the right Agent and track progress | [Roles and rules](docs/user-guide/personas-and-rules_en.md) · [Plans and memory](docs/plan-and-memory-model_en.md) |
| Connect a computer or phone and use supported terminal, file, and desktop controls | [Device Connectivity and computer control](docs/user-guide/computer-control_en.md) |
| Build generation workflows, view models, or add integrations | [Workbench](docs/workbench-canvas_en.md) · [Model Services](docs/model-service-api_en.md) · [Plugins](docs/user-guide/plugins_en.md) |
| Check connection status and trace a delivery | [Interface and status](docs/user-guide/interface-and-status_en.md) · [Logs and troubleshooting](docs/user-guide/operations-and-troubleshooting_en.md) |

QQ (NapCat / OneBot) to Codex Desktop is a verified integration path. See the [capability matrix](docs/current-capabilities_en.md) for other platforms, devices, and Agents. The source version is `0.15.199`. [Release packages](https://github.com/vb2250158/RabiRoute/releases) · [Changelog](版本更新日志_en.md)

## Develop and extend

Manager owns configuration and plugin lifecycle. Gateway routes messages and records deliveries. The Agent host owns the session and executes the work. HTTP, CLI, and MCP share the same operation catalog.

| Directory | Source |
| --- | --- |
| [`src/`](src/) · [`src/plugins/`](src/plugins/) · [`plugins/`](plugins/) | Manager, Gateway, plugin kernel, integration implementations, SDK, and package configuration |
| [`ribiwebgui/`](ribiwebgui/) · [`desktop/`](desktop/) | Web console, Windows Host, tray, and launcher |
| [`apps/`](apps/README_en.md) · [`packages/`](packages/README_en.md) | RabiLink mobile, remote Rabi Agent, the Rabi MCP server, shared SDKs, and API contracts |
| [`site/`](site/) · [`docs/`](docs/README_en.md) · [`examples/`](examples/README_en.md) | Public website, user and developer documentation, and reusable configurations |

[Architecture](docs/architecture_en.md) · [Source map](docs/project-function-map_en.md) · [API reference](docs/api-reference_en.md) · [Contributing](CONTRIBUTING.md)

## Community

Join **Rabi的信件整理站** (Rabi’s Letter Station) on QQ: **1130935416**. Share setups, ask questions and discuss RabiRoute. Scan with mobile QQ, or search for the group number. Click the card to open the full-size code.

[![RabiRoute community card — QQ group 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## License

[MIT License](LICENSE).
