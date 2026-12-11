<!-- docs-language-switch -->
<div align="center">
English | <a href="./README.md">简体中文</a> | <a href="./README_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# RabiRoute User Guide

Start in the RabiRoute WebGUI to connect message sources, bind an Agent, and verify delivery.

> Applies to RabiRoute 0.4.x. The project is under active development. “Experimental” means an integration exists, but its external platform or real-device path still needs validation in your environment.

## How a message reaches an Agent

RabiRoute receives messages, applies rules, and sends the message and its context to an Agent such as Codex. The Agent replies, writes code, and uses tools.

A **Route** defines which sources to listen to, which rules apply, and which Agent receives a message.

- A **message source** decides where messages enter, such as NapCat / QQ, Heartbeat, Webhook, or RabiLink.
- A **role and its rules** decide which messages match and what instructions accompany them.
- **Agent handler** is where you select the receiving Agent, working directory, and session. Codex Desktop calls its sessions tasks.
- **Log diagnostics** show where a message stopped.

## The best first-run path

Test your first delivery with an existing Codex Desktop task. You can do this without a QQ account.

1. Select a local role or choose **Create role** at the bottom of the sidebar.
2. Open **Role settings → Message connectors**. Add a message Route if prompted.
3. Choose **Add Agent**, select Codex and the existing task, verify the working directory, set Codex as the **Primary Agent**, and save.
4. Open **Channel check** and choose **Delivery test** on the Codex node. Verify the same test ID in the original Codex task.

See [Run your first Route](first-route_en.md) for the full procedure. When you are ready for QQ, continue with [Routes and message adapters](routes-and-adapters_en.md).

## Find a guide by goal

| What you want to do | Start here |
| --- | --- |
| Configure and verify the first delivery | [Run your first Route](first-route_en.md) |
| Understand navigation, states, and save notices | [Interface and status](interface-and-status_en.md) |
| Distinguish PCs and repair a copied instance identity | [Reset instance ID](instance-identity_en.md) |
| Connect QQ, Weixin, WeCom, or Feishu | [Communication and message inputs](routes-and-adapters_en.md) |
| Inspect home devices and test actions | [Smart devices](home-devices_en.md) |
| Trigger work with schedules or webhooks | [Routes and message inputs](routes-and-adapters_en.md) |
| Call TTS / ASR on the target PC from another device | [Call TTS and ASR remotely](speech-api_en.md) |
| Bind Codex or another handler | [Agents, projects, and tasks](agents-and-sessions_en.md) |
| Read a persona's saved skill catalog and bodies | [View persona skills](persona-skills_en.md) |
| Configure personas, matching rules, and schedules | [Personas and message rules](personas-and-rules_en.md) |
| Diagnose or review missing messages and errors | [Operations, logs, and troubleshooting](operations-and-troubleshooting_en.md) |
| Understand reply permissions, drafts, and local data | [Safety, replies, and data](safety-and-data_en.md) |
| Check common questions or prepare a report | [FAQ and support](faq-and-support_en.md) |

## User guide versus developer documentation

This guide explains how to use the product and verify outcomes. It mentions files or technical boundaries only when they materially help with troubleshooting.

For adapter development, routing internals, or APIs, use the [project documentation index](../README_en.md). The [current capabilities and maturity](../current-capabilities_en.md) page is the source of truth for feature status.

In the documentation page, select **API reference (developers)** to search operations from the running service, inspect requests and responses, and download OpenAPI. See the [API reference guide](../api-reference_en.md).

## Reading conventions

- Paths, task names, rule names, tokens, and logs remain unchanged when the UI language changes.
- Save configuration writes local configuration; some changes also synchronize or restart the current Route.
- Manual trigger enters the real delivery path. It is not a side-effect-free preview.
- Outbound results can be `sent`, `draft`, `blocked`, or `failed`. There is no general WebGUI approval center for external actions. The Plans page shows Approved after saving approval feedback and Analyzing only after confirmed delivery. This does not authorize every option, outbound delivery, or automatic implementation. Guidance does not change status.

## Next step

Continue with [Run your first Route](first-route_en.md). If you already have a running Route, jump to [Interface and status](interface-and-status_en.md) or [Operations, logs, and troubleshooting](operations-and-troubleshooting_en.md).
