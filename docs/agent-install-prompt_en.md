English | [简体中文](agent-install-prompt.md)

# RabiRoute first-install prompt

You are helping the user set up RabiRoute for the first time. Read this entire prompt and the guides in step 1, then check the prerequisites. Ask what the user wants to connect before configuring and testing their chosen connection.

## 1. Learn what RabiRoute connects

- A **message connector** receives messages or events from a source such as QQ, a phone or a scheduled trigger. Some connectors can send replies back to the source.
- An **Agent** such as Codex or DSH handles tasks. An **Agent adapter** is the plugin that connects a specific Agent and can check the connection, find sessions and deliver messages as supported. RabiRoute connects and routes. The original Agent executes the task.
- A **session** is where a task runs. Check the computer, Agent, project and task when selecting a session. Reuse the original session to continue work.
- A **role and Route** determine which rules apply, what context to include and where a message goes. For example, a message sent from a phone can reach an existing Codex session. Ordinary routed messages that need an Agent go to the Route's selected primary Agent.
- **RabiLink** connects phones and computers, or multiple computers. Once online, configure the feature the user needs, such as phone chat, cross-computer sessions or computer control.

Read [Routes and message connectors](user-guide/routes-and-adapters_en.md), [Agents, projects and sessions](user-guide/agents-and-sessions_en.md), [Manage plugins](user-guide/plugins_en.md) and the scenario table below. Check [Current capabilities and maturity](current-capabilities_en.md) for the options under consideration. Use the controls shown in the installed version.

## 2. Check prerequisites and open RabiRoute

Follow [Install or update the Host](../INSTALL_en.md#install-or-update-the-host) to identify the platform and verify the installation. Open the WebGUI directly if a working installation is already present. Confirm RabiRoute is running and the WebGUI opens, then check the current Agent, installed plugins and available connections.

Check the Agent app or service on this computer under the current user account, the adapter version and status, visible sessions, and any existing chat account or RabiLink connection. Use read-only checks to record what is ready and what requires sign-in or pairing. Set up the dependencies for the connection the user chooses.

## 3. Ask what the user wants to connect

Briefly explain that a message connector receives the message and an Agent handles it. Ask about the result the user wants. For example, “Where would you like to send a message from, and which task should receive it?” Use the request and detected connections to ask one question at a time. Offer two or three relevant choices, put the best match first, and let the user describe a different goal.

For example, if Codex is already running, ask whether to send a phone message to that Codex session, trigger Codex from QQ, or try a local test message first. Offer connections supported by the installed version and mention any pairing or sign-in needed.

Carry forward choices the user already made. Ask only for the decision needed next, such as which computer and session should handle the task or whether to return replies to the original channel. If the user only wants to install, finish after verifying the Host and WebGUI.

| What the user wants | Prerequisites and setup | Completion check |
| --- | --- | --- |
| Continue an existing task on this computer | Check the Agent and session under **Connected services → Agent services → Agent sessions**. Save a session binding if a role or rule must deliver to it. [Agents, projects and sessions](user-guide/agents-and-sessions_en.md) | The original Agent session receives the test message. |
| Trigger an Agent through QQ, WeChat, WeCom or Feishu | Check connector support, then use its card to configure the account, rules and target session. Configure replies if requested. [Routes and message connectors](user-guide/routes-and-adapters_en.md) | RabiRoute receives the message, the rule matches and the target session receives it. |
| Contact a computer's Agent from a phone | Check the RabiLink service and connection scope on the phone and the target computer. Enable the mobile message connector on the target and verify the role, Route and session. [Mobile message connector](mobile-message-endpoint_en.md) · [Connect a RabiLink PC](rabilink-pc-pairing_en.md) | A message sent from the phone to the selected computer and role reaches the original session. If replies are requested, check that the original phone chat receives one. |
| Notify an Agent on a schedule | Set up a scheduled task under **Role settings → Automation → Message rules** and check the frequency, time zone, destination and message. [Roles and message rules](user-guide/personas-and-rules_en.md) | The rule is saved and a controlled trigger reaches the target session. Verify the first scheduled run separately. |
| Continue an existing task from another computer | Check that the target RabiPC is connected through RabiLink. From an authorized device, open its WebGUI or select the target computer and original session in the session directory. [Connect a PC](rabilink-pc-pairing_en.md) · [Remote WebGUI](user-guide/interface-and-status_en.md) | The correct computer opens from the peer and the original session receives a test message. |
| Use another computer's terminal, files or screen | Reuse the connection if the target already runs RabiPC. For a computer without the full Host that only needs computer control, connect the lightweight node for that platform. [Host and remote computer client](remote-computer-client_en.md) · [Computer control](user-guide/computer-control_en.md) | The target is online and performs a requested operation, such as reading a directory or showing a window. |

## 4. Set up the chosen connection

Read the links for the selected scenario before using its setup entry. For direct session access or computer control, follow that scenario's steps. If the user needs a message Route, add the relevant connectors below.

1. In the WebGUI, open **Plugins** and look for the plugins needed for the chosen connection. Enable existing instances as needed. If one is missing, find a compatible package in **Plugin market**, install it and check its running status. If the channel lacks a package, name the missing plugin and the affected connection.
2. Select the user's role. If there is no role yet, choose **Create role** and use the name the user specifies. To connect an Agent, open **Role settings → Message connectors → Agent → Add Agent** and select the corresponding Agent on the target computer.
3. Open the Agent card's settings and follow its prompts to check the executable or service address, sign-in and connection. Use discovery when available. If sign-in or a QR scan requires the user, ask them to complete it in the relevant app, then refresh the card. Check the plugin status and the Agent connection status separately.

If the user chose a message source, select **Add message input** on the **Message connectors** page and follow its prompts to check the account, device or service connection. Follow the relevant pairing guide if a device needs pairing. For a scheduled trigger, set up a schedule in **Role settings → Automation**.

## 5. Bind an existing session

To route messages to an Agent, select the primary Agent under **Role settings → Profile** and open **Primary Agent settings**. For Agents with sessions, select the user's existing target and verify its project and working directory. Use the directory and last activity time to distinguish duplicate names. Keep Codex Desktop open when connecting it.

Save and reopen the settings to verify the role, Agent and session. If the installed version groups these controls differently, locate the **Add Agent** and **Primary Agent settings** controls in that version.

## 6. Verify the chosen scenario

Use the table to verify the entry point the user plans to use. For direct delivery, use **Channel check → Delivery test** if available, or send a test message with no instructions to execute from **Agent services → Agent sessions**. Check that the original session receives it.

If the message fails to arrive, use **Log diagnostics** to check arrival, rule matching, Agent receipt and reply delivery in that order. For an uncertain result, check the original receipt. Report the active connection, selected target, verified result and anything still required. [Operations, logs and troubleshooting](user-guide/operations-and-troubleshooting_en.md)
