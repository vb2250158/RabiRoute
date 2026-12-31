<!-- docs-language-switch -->
<div align="center">
English | <a href="./README_zh.md">简体中文</a> | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute

![RabiRoute connects Agent conversations, computers and model services](assets/rabiroute-hero-connections.webp)

<h2 align="center">Let Agents connect everything around us.</h2>

<p align="center">A self-hosted hub that connects the Agents, computers and model services you already use.</p>

<p align="center">
  <a href="https://github.com/vb2250158/RabiRoute/commits/main"><img alt="Last commit" src="https://img.shields.io/github/last-commit/vb2250158/RabiRoute?color=19bfc1"></a>
  <a href="./LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-f2c744"></a>
  <img alt="Current version: 0.15.273" src="https://img.shields.io/badge/version-0.15.273-3178c6">
  <img alt="Status: active development" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#community"><img alt="QQ community: 1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

**[Official website](https://rabiroute.cottongame.com/)** · [Download for Windows](https://github.com/vb2250158/RabiRoute/releases/latest) · [Send your first message](#get-started) · [Watch the demos](https://rabiroute.cottongame.com/#scenarios) · [Documentation](docs/README_en.md)

Send “continue checking the build” from your phone, and RabiRoute delivers it to the Codex conversation already handling the build on your PC. With a reply channel configured, the result comes back to your phone.

## Get started

Use one Windows PC and an existing Codex Desktop task. The delivery test works without a chat account.

1. Download the Windows x64 setup `*.exe` from the [latest release](https://github.com/vb2250158/RabiRoute/releases/latest). Launch RabiRoute from Start and open the WebGUI from its tray menu.
2. Leave Codex Desktop open. Under **Agent services**, select an authorized computer and open an existing Codex conversation. Check the working directory and the most recent message.
3. Send a short test message with a unique number. **The first delivery succeeds when that number appears in the original Codex conversation.**

To forward messages from a chat platform, connect an account in **Message services** and set up automation rules. Enable roles when you want a persona to participate. The [role delivery guide](docs/user-guide/first-route_en.md) covers primary Agent selection and channel checks.

[First delivery and troubleshooting](docs/user-guide/first-route_en.md) · [Update Center](docs/update-center_en.md) · [Run from source](docs/getting-started_en.md) · [Agent-assisted installation](INSTALL_en.md)

## Everyday tasks

Home lets you resume the last conversation, answer a waiting question or connect to a PC under My devices. The original computer and Agent keep running the task. Press **Ctrl+K** to find conversations, projects, devices and features.

| I want to… | Start here |
| --- | --- |
| Pick up where I left off | [Home and sidebar](docs/user-guide/interface-and-status_en.md) · [Agent conversations](docs/user-guide/agents-and-sessions_en.md) |
| Give an existing Agent task another instruction | [Connect a chat channel or schedule](docs/user-guide/personas-and-rules_en.md) |
| Find a conversation or check a task on another computer | [Browse messages and Agent conversations](docs/message-history_en.md) |
| Use another computer’s terminal, files or desktop | [Connect a second computer](docs/lan-rabi-agent-bootstrap_en.md) · [Control a connected computer](docs/user-guide/computer-control_en.md) |
| Build a workflow with prompts, models and generated assets | [Run a Workbench canvas](docs/workbench-canvas_en.md) |
| Personalize my workspace | [Home card and desktop widgets](docs/user-guide/interface-theme_en.md) · [Share themes](themes/README_en.md) · [Share widgets](widgets/README_en.md) |

## Support and extensions

The repository version is `0.15.273`. Check the release page for the version of the downloadable installer. [Windows releases](https://github.com/vb2250158/RabiRoute/releases/latest)

- **Chat platforms and Agent hosts.** The project has verified the QQ (NapCat / OneBot) to Codex Desktop path. Check each integration’s maturity and setup requirements for other platforms and hosts. [Capability matrix](docs/current-capabilities_en.md) · [Agent compatibility list](https://rabiroute.cottongame.com/#agents)
- **Other devices.** Available actions depend on the host platform and connected services. [Linux, mobile and wearable clients](apps/README_en.md)
- **Develop an extension.** RabiRoute routes messages and records delivery. The selected Agent host runs the task and manages tool permissions. Plugins expose operations to Agents through HTTP, CLI and MCP. [API reference](docs/api-reference_en.md) · [Architecture](docs/architecture_en.md) · [Parallel QA](docs/parallel-qa_en.md) · [Contributing](CONTRIBUTING.md)

[User guide](docs/user-guide/README_en.md) · [Documentation index](docs/README_en.md) · [Changelog](版本更新日志_en.md)

## Find a feature

Daily contains Home, Agent services, Workbench and Connected devices. Services contains Role services, Message services and Model services. System groups diagnostics, Settings and Plugins. Customize the sidebar next to **All features**. Hidden links remain available in that list.

<details>
<summary>Show WebGUI screenshots and feature guides</summary>

These examples use fictional data and a Chinese-language interface. Select an image to view it at full size.

### Daily

#### Home and Agent services

Choose a card and reorder Home sections. Filter the conversation list by status. Each row shows the computer, project and Agent. Open a row to read, reply or continue the original task.

[Resume a conversation](docs/user-guide/agents-and-sessions_en.md) · [Personalize Home](docs/user-guide/interface-theme_en.md)

#### Workbench

Connect the scene description and color notes to an image generation node, then add a human review step. Choose **Run** to see the options. Once the image is ready, preview it in the project. You can also add commands and Agent tasks to the canvas.

[Build and run a Workbench canvas](docs/workbench-canvas_en.md) · [How it works](assets/feature-guide/workbench-en.svg)

[![Workbench canvas in Chinese with two inputs for a cover illustration, followed by image generation and human review](assets/screenshots/guide-workbench.png)](assets/screenshots/guide-workbench.png)

#### Connected devices

See which machines are online and start manual control. An Agent can find a device by name or tag and use the terminal, file or desktop operations that host supports.

[Select a device, start control and review its history](docs/user-guide/computer-control_en.md) · [How it works](assets/feature-guide/devices-en.svg)

[![Device control in the WebGUI with sample data](assets/screenshots/guide-devices.png)](assets/screenshots/guide-devices.png)

##### Connect another computer

Bring a second computer online. Pair another RabiRoute host through RabiLink, or install a lightweight connector to expose computer operations. Manage connected devices and the services you share.

[Connect another computer](docs/lan-rabi-agent-bootstrap_en.md) · [Pair RabiLink hosts](docs/rabilink-pc-pairing_en.md) · [How it works](assets/feature-guide/connections-en.svg)

[![Connectivity settings in the WebGUI with sample data](assets/screenshots/guide-connections.png)](assets/screenshots/guide-connections.png)

### Services

#### Role services

Switch between Roles, Chat, Voice assistant, Role settings and Plans & memory. You can chat with a new role before connecting any channels or Agents.

##### Roles

Browse roles by computer, including roles on connected hosts. The host name distinguishes roles with the same name and helps you open the right settings.

[Find and switch roles](docs/user-guide/interface-and-status_en.md) · [How it works](assets/feature-guide/roles-en.svg)

[![Roles in the WebGUI with sample data](assets/screenshots/guide-roles.png)](assets/screenshots/guide-roles.png)

##### Voice assistant

Select a role and check the chat model, speech recognition and speech playback under **Current conversation**. Choose **Start voice** and speak into the microphone to hear the reply. The voice assistant keeps its own conversation history.

[Set up voice conversations and models](src/plugins/io.rabiroute.manager.voice-assistant/README_en.md) · [How it works](assets/feature-guide/voice-en.svg)

[![Voice assistant in Chinese with Rabi selected, the conversation settings visible and Start voice ready](assets/screenshots/guide-voice.png)](assets/screenshots/guide-voice.png)

##### Role settings

Choose which messages or scheduled events a role receives and bind it to an Agent, workspace and task. Send a delivery test to check where the message lands.

[Configure a role and its rules](docs/user-guide/personas-and-rules_en.md) · [How it works](assets/feature-guide/role-settings-en.svg)

[![Role settings in the WebGUI with sample data](assets/screenshots/guide-role-settings.png)](assets/screenshots/guide-role-settings.png)

##### Plans and memory

Open a role’s plan to see its goal, progress and linked task. Keep decisions in memory so you can find them by topic the next time you need them.

[Manage plans, memories and task bindings](docs/plan-and-memory-model_en.md) · [How it works](assets/feature-guide/plans-memory-en.svg)

[![Plans and memory in the WebGUI with sample data](assets/screenshots/guide-plans-memory.png)](assets/screenshots/guide-plans-memory.png)

#### Message services

Manage endpoints and browse conversations in Message services. Open a search result to return to its source. After forwarding a message to an Agent, check the receipt in diagnostics.

[Browse conversations and delivery history](docs/message-history_en.md) · [Search by source](docs/agent-search-architecture_en.md) · [How it works](assets/feature-guide/history-en.svg)

[![Message history in the WebGUI with sample data](assets/screenshots/guide-history.png)](assets/screenshots/guide-history.png)

#### Model services

Browse models by host and purpose, including chat, speech and media generation. Workbench can use a registered chat API or send generation to a host sharing a model and bring the result back to your project.

[Select a compute host and use shared models](docs/video-generation-plugin_en.md) · [Use remote speech services](docs/user-guide/speech-api_en.md) · [How it works](assets/feature-guide/models-en.svg)

[![Model services in the WebGUI with sample data](assets/screenshots/guide-models.png)](assets/screenshots/guide-models.png)

### System

#### Log diagnostics

If a reply never arrives, follow the incoming event, the delivery receipt and the outgoing message to see which step needs attention.

[Troubleshoot a delivery step by step](docs/user-guide/operations-and-troubleshooting_en.md) · [How it works](assets/feature-guide/diagnostics-en.svg)

[![Log diagnostics in the WebGUI with sample data](assets/screenshots/guide-diagnostics.png)](assets/screenshots/guide-diagnostics.png)

#### Settings

Choose desktop shortcuts, storage locations and LAN access for the current host. Use **Desktop** to customize Home and the sidebar, **Appearance** to match colors to your wallpaper, and **Theme workshop** to preview, install or share themes. Under Desktop widgets, edit built-in notifications or add a note, clock, countdown or photo frame.

[Themes and desktop widgets](docs/user-guide/interface-theme_en.md) · [Widget examples](widgets/README_en.md)

[Review host configuration](docs/configuration_en.md) · [Themes and desktop shortcuts](docs/user-guide/interface-and-status_en.md) · [How it works](assets/feature-guide/settings-en.svg)

[![Settings in the WebGUI with sample data](assets/screenshots/guide-settings.png)](assets/screenshots/guide-settings.png)

#### Plugins

Inspect installed plugins and their running versions. Switch an instance to an updated package, verify the active version and switch back if needed.

[Install, switch and roll back plugins](docs/user-guide/plugins_en.md) · [How it works](assets/feature-guide/plugins-en.svg)

[![Plugins in the WebGUI with sample data](assets/screenshots/guide-plugins.png)](assets/screenshots/guide-plugins.png)

</details>

## Community

Join **Rabi的信件整理站** (Rabi’s Letter Station) on QQ: **1130935416**. Share setups, ask questions and discuss RabiRoute. Scan with mobile QQ, or search for the group number. Click the card to open the full-size code.

[![RabiRoute community card — QQ group 1130935416](assets/rabiroute-community-qq.png)](assets/rabiroute-community-qq-qr.png)

## License

[MIT License](LICENSE).
