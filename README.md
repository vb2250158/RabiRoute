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
  <img alt="Current version: 0.15.122" src="https://img.shields.io/badge/version-0.15.122-3178c6">  <img alt="Status: active development" src="https://img.shields.io/badge/status-active%20development-19bfc1">
  <a href="#community"><img alt="QQ community: 1130935416" src="https://img.shields.io/badge/QQ-1130935416-12b9bf?logo=qq&amp;logoColor=white"></a>
</p>

You're on your laptop, picking up yesterday's failed build. The discussion is in chat, the Codex session is on a test machine, and the GPU you need for rendering is on another PC. **RabiRoute gives you and your agents a place to find those records, machines and services.** You can return to the original conversation. An agent can look up what happened and operate the connected machine from its task.

[Get started](#get-started) · [Current role](#current-role) · [Local services](#local-services) · [Connected services](#connected-services) · [System](#system)

<p align="center"><img src="assets/diagrams/connected-work-en.svg" alt="You / Your agent → RabiRoute → Find records / Resume a task / Use a computer" width="660"></p>

## Get started

Try one Windows PC and an existing Codex Desktop task. You can verify delivery before connecting a chat account.

1. Follow the [installation guide](docs/getting-started_en.md) to install the Windows main application. Launch RabiRoute from Start and open the WebGUI from the system tray. The same guide covers running the current source.
2. Select or create a local role. Open **Role settings → Message connectors**. If the page offers **Add message Route**, create one first. Add Codex, select the existing task and its workspace, set it as the primary agent, and save.
3. Open **Channel check** and choose **Delivery test** on the Codex node. This sends a real test message. **When the same test ID appears in the original Codex conversation, delivery is working.** [First delivery walkthrough](docs/user-guide/first-route_en.md)

A role keeps plans, memories and skills together. Connect a chat input or configure a schedule for that role to deliver subsequent work to the agent you choose.

Next, [connect a second computer](docs/lan-rabi-agent-bootstrap_en.md), [configure chat or scheduled rules](docs/user-guide/personas-and-rules_en.md), or explore [mobile and voice clients](apps/README_en.md).

## Current role

### Role settings

Choose which messages or scheduled events a role receives and bind it to an agent, workspace and task. Send a delivery test to check where the message lands.

<p align="center"><img src="assets/feature-guide/role-settings-en.svg" alt="Release assistant · Role profile · Summarize test results · Message connector · Project chat · Existing Codex task · Automation rule · Daily at 17:00 · Ask for a progress report" width="660"></p>

[Configure a role and its rules](docs/user-guide/personas-and-rules_en.md)

### Plans and memory

Open a role’s plan to see its goal, progress and linked task. Keep decisions in memory so you can find them by topic the next time you need them.

<p align="center"><img src="assets/feature-guide/plans-memory-en.svg" alt="Current plan · Verify a release · Build the candidate · Test a clean install · Send feedback to the task · Role memory · Recent memory · This install passed. · Consolidated memory · Test a fresh install before release." width="660"></p>

[Manage plans, memories and task bindings](docs/plan-and-memory-model_en.md)

## Local services

### Roles

Browse roles by computer, including roles on connected hosts. The host name distinguishes roles with the same name and helps you open the right settings.

<p align="center"><img src="assets/feature-guide/roles-en.svg" alt="This computer · Connected workstation · Writer · Project assistant · Build assistant · Reviewer" width="660"></p>

[Find and switch roles](docs/user-guide/interface-and-status_en.md)

### Voice assistant

Speak into the microphone, send the transcript to the selected chat model and hear the reply. The assistant maintains its own conversation history.

<p align="center"><img src="assets/feature-guide/voice-en.svg" alt="Speak · Converse · Listen · Speech recognition · Selected chat model · Speech synthesis" width="660"></p>

[Set up voice conversations and models](src/plugins/io.rabiroute.manager.voice-assistant/README_en.md)

### Workbench

Connect assets, prompts and generation steps on a canvas, then preview the output in the project. Commands, agent tasks and human review can be part of the same workflow.

<p align="center"><img src="assets/feature-guide/workbench-en.svg" alt="Prompt · Reference · Generate · Output image" width="660"></p>

[Build and run a Workbench canvas](docs/workbench-canvas_en.md)

## Connected services

### Message history

Search a keyword across messages, plans and searchable sessions, then follow a match to its source. Browse a host’s original conversations or trace delivery receipts between tasks.

<p align="center"><img src="assets/feature-guide/history-en.svg" alt="test machine · Group chat · Agent session · Release plan" width="660"></p>

[Browse conversations and delivery history](docs/message-history_en.md) · [Search by source](docs/agent-search-architecture_en.md)

<details>
<summary>See the search results and delivery history (sample data)</summary>

![One keyword matches a sample group message, agent session and plan](assets/screenshots/readme-search-en.png)

![Sample exchanges between the release, installer and asset-check tasks (Chinese UI)](assets/screenshots/readme-history.png)

</details>

### Device control

See which machines are online and start manual control. An agent can find a device by name or tag and use the terminal, file or desktop operations that host supports.

<p align="center"><img src="assets/feature-guide/devices-en.svg" alt="Your computer · QA desktop · GPU workstation · Build machine · Online · Offline" width="660"></p>

[Select a device, start control and review its history](docs/user-guide/computer-control_en.md)

![Sample computers and their connection status](assets/screenshots/readme-devices.png)

*Sample devices: the GPU workstation and QA desktop are online. The Mac build machine is offline.*

### Connectivity settings

Bring a second computer online. Pair another RabiRoute host through RabiLink, or install a lightweight connector to expose computer operations. Manage connected devices and the services you share.

<p align="center"><img src="assets/feature-guide/connections-en.svg" alt="This host · Remote nodes · Install the lightweight connector · RabiPC peers · Pair a full host through RabiLink" width="660"></p>

[Connect another computer](docs/lan-rabi-agent-bootstrap_en.md) · [Pair RabiLink hosts](docs/rabilink-pc-pairing_en.md)

### Model services

Browse models by host and purpose, including chat, speech and media generation. Workbench can use a registered chat API or send generation to a host sharing a model and bring the result back to your project.

<p align="center"><img src="assets/feature-guide/models-en.svg" alt="Service host · Shared models · Speech synthesis · Image generation · Video generation" width="660"></p>

[Select a compute host and use shared models](docs/video-generation-plugin_en.md) · [Use remote speech services](docs/user-guide/speech-api_en.md)

<details>
<summary>See a host’s model catalog and inference workflow (sample data)</summary>

![Speech synthesis models shared by Studio GPU](assets/screenshots/readme-models-en.png)

<p align="center"><img src="assets/diagrams/remote-inference-en.svg" alt="Project and assets → Run the model → Preview locally" width="660"></p>

</details>

## System

### Log diagnostics

If a reply never arrives, follow the incoming event, the delivery receipt and the outgoing message to see which step needs attention.

<p align="center"><img src="assets/feature-guide/diagnostics-en.svg" alt="Message received · Source record · Agent reached · Task receipt · Reply sent · Outbound record · The first missing record tells you where to look." width="660"></p>

[Troubleshoot a delivery step by step](docs/user-guide/operations-and-troubleshooting_en.md)

### Settings

Set desktop shortcuts, storage locations and LAN access on the current host. When several computers are connected, check which host you are configuring.

<p align="center"><img src="assets/feature-guide/settings-en.svg" alt="Desktop · Hotkeys and selection · Storage · Data directories · LAN access · WebGUI access key · Timing · Request timeouts" width="660"></p>

[Review host configuration](docs/configuration_en.md) · [Themes and desktop shortcuts](docs/user-guide/interface-and-status_en.md)

### Plugins

Inspect installed plugins and their running versions. Switch an instance to an updated package, verify the active version and switch back if needed.

<p align="center"><img src="assets/feature-guide/plugins-en.svg" alt="Imported package · Select a version · Plugin instance · Keep its settings · Running version · Verify the switch · To roll back, select the previous package for the same instance." width="660"></p>

[Install, switch and roll back plugins](docs/user-guide/plugins_en.md)

## Support and extensions

The repository version is `0.15.122`. Windows installers are released separately. Check the version on the release asset when downloading.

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
