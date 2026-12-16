<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a> | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute user guide

Deliver a test message to a selected task, then connect the chat platforms or devices you use. The WebGUI shows the connection, target session, and delivery result.

## First use

1. Open the WebGUI from the tray and check for **Service connected** in the lower left.
2. Bind an existing Codex Desktop task under **Role services → Role settings → Message connectors**.
3. Run a delivery test and look for the same test ID in the original task. [Complete walkthrough](first-route_en.md)

## Find the page you need

| Task | WebGUI page and guide |
| --- | --- |
| Resume a conversation, connect to a PC, personalize Home or create a widget | **Home / Settings** · [Navigation](interface-and-status_en.md) · [Themes and widgets](interface-theme_en.md) |
| Manage QQ and other connections, browse group chats, direct messages, and forwarded messages | **Message services** · [Message services and QQ history](message-services_en.md) |
| Decide which messages should go to a particular task | **Role settings → Message connectors / Automation** · [Routes and message endpoints](routes-and-adapters_en.md) · [Roles and rules](personas-and-rules_en.md) |
| Find Agent projects, sessions, and replies, or continue a task | **Agent services** · [Agents, projects, and sessions](agents-and-sessions_en.md) |
| Switch between local and remote roles and find their plans, memories, and skills | **Role services → Plans & memory** · [Role skills](persona-skills_en.md) · [Plans and memory](../plan-and-memory-model_en.md) |
| Connect another PC and use its screen, terminal, or files | **Device Connectivity** · [Computer control](computer-control_en.md) |
| Change themes, add plugins, or connect home devices | **Settings / Plugins** · [Themes](interface-theme_en.md) · [Manage plugins](plugins_en.md) · [Home devices](home-devices_en.md) |

## Connection or delivery problems

- For a disconnected service, stale status, or unsaved changes, see [Interface and status](interface-and-status_en.md).
- When QQ shows a message and the Agent has not received it, trace the matching rule, target task, and receipt in [Logs and troubleshooting](operations-and-troubleshooting_en.md).
- Before sending to external platforms or collecting a diagnostic report, see [Safety and data](safety-and-data_en.md) and [Get help](faq-and-support_en.md).

The WebGUI’s **API reference (developers)** tab reads the running host’s catalog. See the [project docs](../README_en.md) for source, architecture, and maintenance, and the [capability matrix](../current-capabilities_en.md) for platform maturity.
