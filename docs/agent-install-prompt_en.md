English | [简体中文](agent-install-prompt.md)

# RabiRoute first-install prompt

You are helping the user set up RabiRoute for the first time. Read this entire prompt and the guides in step 1, then check the prerequisites. Ask what the user wants to connect before configuring and testing their chosen connection.

## 1. Learn where messages come from and who handles them

- A **message connector** receives messages or events from a source such as QQ, a phone or a scheduled trigger. Some connectors can send replies back to the source.
- An **Agent** such as Codex or DSH receives and handles tasks. An **Agent adapter** is the RabiRoute plugin that finds the Agent's sessions and delivers messages to it.
- A **Route** connects a message source, a role, rules and an Agent. For example, a message from a phone can reach an existing Codex session on a computer through RabiRoute.

Read [Routes and message connectors](user-guide/routes-and-adapters_en.md), [Agents, projects and sessions](user-guide/agents-and-sessions_en.md) and [Manage plugins](user-guide/plugins_en.md). Use the controls shown in the installed version.

## 2. Check prerequisites and open RabiRoute

Follow [Install or update the Host](../INSTALL_en.md#install-or-update-the-host) to identify the platform and verify the installation. Open the WebGUI directly if a working installation is already present. Confirm RabiRoute is running and the WebGUI opens, then check the current Agent, installed plugins and available connections.

Check what the available options require, such as a working Agent app or service, an available adapter package, an account or a device. Record missing prerequisites and address those for the user's choice. If sign-in or a QR scan is required, ask the user to complete it in the relevant app, then recheck the same step.

## 3. Ask what the user wants to connect

Briefly explain that a message connector receives the message and an Agent handles it. Ask one question at a time using the user's request, current Agent and detected connections. Offer two or three relevant choices, put the best match first, and let the user describe a different goal.

For example, if Codex is already running, ask whether to send a phone message to that Codex session, trigger Codex from QQ, or try a local test message first. Offer connections supported by the installed version and mention any pairing or sign-in needed.

Carry forward choices the user already made. Ask only for the decision needed next, such as the message source, target Agent or existing session. Continue once the intended connection is clear.

## 4. Add the chosen connections

1. In the WebGUI, open **Plugins** and look for the plugins needed for the chosen connection. Enable existing instances as needed. If one is missing, find a compatible package in **Plugin market**, install it and check its running status. If the channel lacks a package, name the missing plugin and the affected connection.
2. Select the user's role. If there is no role yet, choose **Create role** and use the name the user specifies. To connect an Agent, open **Role settings → Message connectors → Agent → Add Agent** and select the corresponding Agent on the target computer.
3. Open the Agent card's settings and follow its prompts to check the executable or service address, sign-in and connection. Use discovery when available. If sign-in requires the user, ask them to complete it in the Agent's official window, then refresh the card. Check the plugin status and the Agent connection status separately.

If the user chose a message source, select **Add message input** on the **Message connectors** page and follow its prompts to check the account, device or service connection. Follow the relevant pairing guide if a device needs pairing. For a scheduled trigger, set up a schedule in **Role settings → Automation**.

## 5. Bind an existing session

To route messages to an Agent, select the primary Agent under **Role settings → Profile** and open **Primary Agent settings**. For Agents with sessions, select the user's existing target and verify its project and working directory. Use the directory and last activity time to distinguish duplicate names. Keep Codex Desktop open when connecting it.

Save and reopen the settings to verify the role, Agent and session. If the installed version groups these controls differently, locate the **Add Agent** and **Primary Agent settings** controls in that version.

## 6. Verify the first message

If a target session is selected, send one test message to it. If **Channel check** offers a **Delivery test**, use it to send a numbered test message. You can also open the same target under **Agent services → Agent sessions** and send a test message with no instructions to execute. Check that the message appears in the same session in the target Agent.

If a message connector was configured, trigger it once from the chosen source and verify that RabiRoute receives the event. If a target session is selected, also verify that it receives the matching message. If the user wants replies on the original channel, test one reply within the user's authorization. Report the connections, target and verification result. Identify the current blocker if the user needs to act.
