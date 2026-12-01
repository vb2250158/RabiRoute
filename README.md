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

[Get started](#get-started) · [Connect another computer](docs/lan-rabi-agent-bootstrap_en.md) · [Check supported integrations](docs/current-capabilities_en.md)

## See your computers in one place

Open **Device control** to see which computer is local, which ones are remote and which are online. Start manual control from the list, or ask an agent to find a computer by name or tag and use the terminal, file or desktop operations available there. The control history records who acted, on which device, and what happened. [Device control guide](docs/user-guide/computer-control_en.md)

![Example device list with computer roles, platforms, availability and manual controls](assets/screenshots/readme-devices.png)

*Sample inventory: the GPU workstation and QA desktop are online. The Mac build machine is offline.*

## Pick up work from a clue

If all you remember is “yesterday's build failed,” start with those words. Search collects matches from available messages, plans, memories and devices. Each match identifies its source and points to the original record or an available action. The search view shows which sources it queried. [How search works](docs/agent-search-architecture_en.md)

![Keyword matches and their sources in the search interface, using sample records](assets/screenshots/readme-search-en.png)

The example uses fictional records. One query finds a group message, an agent session and a plan.

Once you know which computer you need, select it under **Message history → Agent sessions**. Browse the sessions that host exposes and send your follow-up to the original conversation. The agent delivery history shows which tasks exchanged a message and its delivery receipt. [Message history](docs/message-history_en.md)

<p align="center"><img src="assets/diagrams/connected-work-en.svg" alt="How a person or an agent can find a record, resume a task and reach a target device" width="720"></p>

<details>
<summary>View a sample exchange between agent tasks (Chinese UI)</summary>

The release task asks two other tasks to check the installer and its assets, then receives their reports.

![View a sample exchange between agent tasks (Chinese UI)](assets/screenshots/readme-history.png)

</details>

## Use a model on another computer

Create a project in the local Workbench, select an authorized computer that shares models, then choose a model it provides. For a video job, the input travels to that computer for inference. The finished video comes back to your project for preview and download. Text nodes can also use chat APIs registered under **Model services**. [Model sharing and media projects](docs/video-generation-plugin_en.md)

<p align="center"><img src="assets/diagrams/remote-inference-en.svg" alt="A local project sends inputs to a compute host and receives the finished media" width="720"></p>

Select a service computer under **Model services** to see what it shares. Here, the sample Studio GPU machine lists its speech synthesis models.

![Example model catalog showing the speech synthesis models on Studio GPU](assets/screenshots/readme-models-en.png)

A Workbench canvas can combine commands, agent tasks, generation and human review into a workflow you can run again. [Workbench canvas](docs/workbench-canvas_en.md)

## Get started

Try one Windows PC and an existing Codex Desktop task. You can verify delivery before connecting a chat account.

1. Follow the [installation guide](docs/getting-started_en.md) to install the Windows main application. Launch RabiRoute from Start and open the WebGUI from the system tray. The same guide covers running the current source.
2. Select or create a local role. Open **Role settings → Message connectors**. If the page offers **Add message Route**, create one first. Add Codex, select the existing task and its workspace, set it as the primary agent, and save.
3. Open **Channel check** and choose **Delivery test** on the Codex node. This sends a real test message. **When the same test ID appears in the original Codex conversation, delivery is working.** [First delivery walkthrough](docs/user-guide/first-route_en.md)

A role keeps plans, memories and skills together. Connect a chat input or configure a schedule for that role to deliver subsequent work to the agent you choose.

Next, [connect a second computer](docs/lan-rabi-agent-bootstrap_en.md), [configure chat or scheduled rules](docs/user-guide/personas-and-rules_en.md), or explore [mobile and voice clients](apps/README_en.md).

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
