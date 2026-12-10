<!-- docs-language-switch -->
<div align="center">
English | <a href="./README_zh.md">简体中文</a> | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute mascot connecting communication, smart devices, and desktop automation to Agents](assets/rabiroute-hero-connections.webp)

<h2 align="center">Let Agents connect everything around us.</h2>

<p align="center">A self-hosted home for your agent sessions, computers and model services.</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="Current version: 0.15.190" src="https://img.shields.io/badge/version-0.15.190-3178c6">  <img alt="Status: active development" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#community"><img alt="QQ community: 1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

You're on your laptop, picking up yesterday's failed build. The discussion is in chat, the Codex session is on a test machine, and the GPU you need for rendering is on another PC. **RabiRoute gives you and your agents a place to find those records, machines and services.** You can return to the original conversation. An agent can look up what happened and operate the connected machine from its task.

[Get started](#get-started) · [Explore the interface](#explore-the-interface) · [Support and extensions](#support-and-extensions)

<img src="assets/diagrams/connected-work-en.svg" alt="You / Your agent → RabiRoute → Find records / Resume a task / Use a computer" width="100%">

## Get started

On the target computer, ask your agent to check the remote repository’s [install and update guide](INSTALL_en.md) and update Rabi. The guide covers both first installation and upgrades.

Try one Windows PC and an existing Codex Desktop task. You can verify delivery before connecting a chat account.

1. Follow the [installation guide](docs/getting-started_en.md) to install the Windows main application. Launch RabiRoute from Start and open the WebGUI from the system tray. The same guide covers running the current source.
2. Select or create a local role. Open **Role settings → Message connectors**. If the page offers **Add message Route**, create one first. Add Codex, select the existing task and its workspace, set it as the primary agent, and save.
3. Open **Channel check** and choose **Delivery test** on the Codex node. This sends a real test message. **When the same test ID appears in the original Codex conversation, delivery is working.** [First delivery walkthrough](docs/user-guide/first-route_en.md)

A role keeps plans, memories and skills together. Connect a chat input or configure a schedule for that role to deliver subsequent work to the agent you choose.

Next, [connect a second computer](docs/lan-rabi-agent-bootstrap_en.md), [configure chat or scheduled rules](docs/user-guide/personas-and-rules_en.md), or explore [mobile and voice clients](apps/README_en.md).

## Explore the interface

Screenshots use the Chinese interface with fictional data. Open any image for a full-size view.

**Current role**　[Role settings](#role-settings) · [Plans and memory](#plans-and-memory)

**Connected services**　[Role services](#role-services) · [Workbench](#workbench) · [Message history](#message-history) · [Device control](#device-control) · [Connectivity settings](#connectivity-settings) · [Model services](#model-services)

**System**　[Log diagnostics](#log-diagnostics) · [Settings](#settings) · [Plugins](#plugins)

## Current role

### Role settings

Choose which messages or scheduled events a role receives and bind it to an agent, workspace and task. Send a delivery test to check where the message lands.

[Configure a role and its rules](docs/user-guide/personas-and-rules_en.md) · [How it works](assets/feature-guide/role-settings-en.svg)

[![Role settings in the WebGUI with sample data](assets/screenshots/guide-role-settings.png)](assets/screenshots/guide-role-settings.png)

### Plans and memory

Open a role’s plan to see its goal, progress and linked task. Keep decisions in memory so you can find them by topic the next time you need them.

[Manage plans, memories and task bindings](docs/plan-and-memory-model_en.md) · [How it works](assets/feature-guide/plans-memory-en.svg)

[![Plans and memory in the WebGUI with sample data](assets/screenshots/guide-plans-memory.png)](assets/screenshots/guide-plans-memory.png)

## Connected services

### Role services

Open Role services to switch between the Roles and Voice assistant tabs.

#### Roles

Browse roles by computer, including roles on connected hosts. The host name distinguishes roles with the same name and helps you open the right settings.

[Find and switch roles](docs/user-guide/interface-and-status_en.md) · [How it works](assets/feature-guide/roles-en.svg)

[![Roles in the WebGUI with sample data](assets/screenshots/guide-roles.png)](assets/screenshots/guide-roles.png)

#### Voice assistant

Speak into the microphone, send the transcript to the selected chat model and hear the reply. The assistant maintains its own conversation history.

[Set up voice conversations and models](src/plugins/io.rabiroute.manager.voice-assistant/README_en.md) · [How it works](assets/feature-guide/voice-en.svg)

[![Voice assistant in the WebGUI with sample data](assets/screenshots/guide-voice.png)](assets/screenshots/guide-voice.png)

### Workbench

Connect assets, prompts and generation steps on a canvas, then preview the output in the project. Commands, agent tasks and human review can be part of the same workflow.

[Build and run a Workbench canvas](docs/workbench-canvas_en.md) · [How it works](assets/feature-guide/workbench-en.svg)

[![Workbench in the WebGUI with sample data](assets/screenshots/guide-workbench.png)](assets/screenshots/guide-workbench.png)

### Message history

Search a keyword across messages, plans and searchable sessions, then follow a match to its source. Browse a host’s original conversations or trace delivery receipts between tasks.

[Browse conversations and delivery history](docs/message-history_en.md) · [Search by source](docs/agent-search-architecture_en.md) · [How it works](assets/feature-guide/history-en.svg)

[![Message history in the WebGUI with sample data](assets/screenshots/guide-history.png)](assets/screenshots/guide-history.png)

### Device control

See which machines are online and start manual control. An agent can find a device by name or tag and use the terminal, file or desktop operations that host supports.

[Select a device, start control and review its history](docs/user-guide/computer-control_en.md) · [How it works](assets/feature-guide/devices-en.svg)

[![Device control in the WebGUI with sample data](assets/screenshots/guide-devices.png)](assets/screenshots/guide-devices.png)

### Connectivity settings

Bring a second computer online. Pair another RabiRoute host through RabiLink, or install a lightweight connector to expose computer operations. Manage connected devices and the services you share.

[Connect another computer](docs/lan-rabi-agent-bootstrap_en.md) · [Pair RabiLink hosts](docs/rabilink-pc-pairing_en.md) · [How it works](assets/feature-guide/connections-en.svg)

[![Connectivity settings in the WebGUI with sample data](assets/screenshots/guide-connections.png)](assets/screenshots/guide-connections.png)

### Model services

Browse models by host and purpose, including chat, speech and media generation. Workbench can use a registered chat API or send generation to a host sharing a model and bring the result back to your project.

[Select a compute host and use shared models](docs/video-generation-plugin_en.md) · [Use remote speech services](docs/user-guide/speech-api_en.md) · [How it works](assets/feature-guide/models-en.svg)

[![Model services in the WebGUI with sample data](assets/screenshots/guide-models.png)](assets/screenshots/guide-models.png)

## System

### Log diagnostics

If a reply never arrives, follow the incoming event, the delivery receipt and the outgoing message to see which step needs attention.

[Troubleshoot a delivery step by step](docs/user-guide/operations-and-troubleshooting_en.md) · [How it works](assets/feature-guide/diagnostics-en.svg)

[![Log diagnostics in the WebGUI with sample data](assets/screenshots/guide-diagnostics.png)](assets/screenshots/guide-diagnostics.png)

### Settings

Set desktop shortcuts, storage locations and LAN access on the current host. When several computers are connected, check which host you are configuring.

[Review host configuration](docs/configuration_en.md) · [Themes and desktop shortcuts](docs/user-guide/interface-and-status_en.md) · [How it works](assets/feature-guide/settings-en.svg)

[![Settings in the WebGUI with sample data](assets/screenshots/guide-settings.png)](assets/screenshots/guide-settings.png)

### Plugins

Inspect installed plugins and their running versions. Switch an instance to an updated package, verify the active version and switch back if needed.

[Install, switch and roll back plugins](docs/user-guide/plugins_en.md) · [How it works](assets/feature-guide/plugins-en.svg)

[![Plugins in the WebGUI with sample data](assets/screenshots/guide-plugins.png)](assets/screenshots/guide-plugins.png)

## Support and extensions
The repository version is `0.15.190`. Windows installers are released separately. Check the version on the release asset when downloading.

| Use case | Current scope |
| --- | --- |
| Chat delivery | The core QQ (NapCat / OneBot) to Codex Desktop path is verified. See the [capability matrix](docs/current-capabilities_en.md) for WeChat, WeCom, Feishu and other agent backends. |
| Devices and models | Available actions depend on the target platform, connected services and model readiness. The [client guide](apps/README_en.md) and [capability matrix](docs/current-capabilities_en.md) cover Linux Host, mobile and wearable support. |
| Extensions | Rabi manages connections, role context and delivery records. Agent hosts execute tasks and govern tool permissions. Plugins publish operations in a shared catalog that agents can access through HTTP, CLI or MCP. [API guide](docs/api-reference_en.md) · [Architecture](docs/architecture_en.md) |

[User guide](docs/user-guide/README_en.md) · [Documentation index](docs/README_en.md) · [Changelog](版本更新日志_en.md) · [Contributing](CONTRIBUTING.md)

## Community

Join **Rabi的信件整理站** (Rabi’s Letter Station) on QQ: **1130935416**. Share setups, ask questions and discuss RabiRoute. Scan with mobile QQ, or search for the group number. Click the card to open the full-size code.

[![RabiRoute community card — QQ group 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## License

[MIT License](LICENSE).
