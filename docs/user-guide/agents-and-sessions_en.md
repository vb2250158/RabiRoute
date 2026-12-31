<!-- docs-language-switch -->
<div align="center">
English | <a href="./agents-and-sessions.md">简体中文</a> | <a href="./agents-and-sessions_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Agents, projects, and tasks

## Read sessions and message history

Messages run from oldest to newest, with new messages at the bottom. A thin scrollbar stays inside the message pane. Loading earlier messages preserves the reading position, while the conversation list and details remain independently accessible.

Open **Agent services → Agent sessions** to see the sessions you can access. You don’t need to select or create a role. Running sessions appear first. Within each group, pinned sessions come first, then sessions are ordered by most recent activity. Search by title or filter by status. Each row shows the computer, project and Agent. On a wide screen, the right pane lists subagents. On a narrow screen, use the back arrow to return to the list.

Open **Agent capabilities** to search by Agent name, type, feature or integration. For example, search for **Usage statistics** to find Agents that report session usage. On a narrow screen, use the checklist button beside the tabs. The **Agent directory** shows which Agents are installed on each computer.

**Resume** sends to an existing session without offering insert or queue controls. Claude Code and CodeBuddy Code accept text. OpenCode parent sessions also accept local images. If the ID or workspace differs, check the original session. If a delivery is unconfirmed, look for it there before sending again.

Windsurf, Warp and Zed show **Copy draft**. Write a draft, choose **Copy message**, then paste and send it in the original app. Enter adds a line break. If your browser blocks copying, copy the selected text manually. **Handoff** shows transfer progress only. Check the result in the original app.

Switching to **Usage statistics** or **Agent directory** keeps unsent text, attachments and pending receipts with the original conversation. Drafts stay in memory on the current page. Reloading clears them.

Sessions that accept direct messages show a send button at the bottom. For local Agents that accept attachments, choose files with the paperclip or paste them into the composer. Select **Send** or press Ctrl+Enter (Command+Enter on macOS). If delivery is unconfirmed, check the original receipt from the composer.

Turn on **Show progress** in the header of a supported Codex or DSH session. Select the number of updates to expand or collapse progress for that turn. Updates appear automatically while the session is open. During a turn, the latest update stays visible even when you collapse the list.

The final reply always appears separately. When it arrives, the list collapses by default. If you expanded it yourself, it stays open.

All supported conversations on this site in the same browser share the **Show progress** switch in the header, including conversations for different roles and subagents. Changes sync across tabs. Each turn still expands or collapses independently.

The switch is off by default, showing only user messages and final replies. When you upgrade, the switch starts on if the browser has a saved preference to show progress for any conversation on the current service.

Codex's automatically loaded `AGENTS.md` appears in the conversation as a centered **Injected prompt** notice. Select it to expand or collapse the full text.

The session list starts in a flat view. Each description previews its latest user input or final reply. Use the folder button above the list to switch to project folders. Each folder initially shows five sessions, with **Show more** for additional sessions. Project headings collapse or expand, and the browser remembers the selected view.

Codex main sessions appear on the left. Selecting one shows its working subagents in the **Subagents** panel on the right, using native parent-child relationships. Select a subagent to read its user inputs and final replies, then choose **Back to main session**. On narrow screens, open the roster with the **Subagents** information button.

**Agent sessions** reads the session directory and groups conversations by computer and Agent. You see only the sources you can access. A bookmark that names a role keeps the original role and source computer. The persona plugin checks access to that role. If the plugin is disabled, open **Agent services** to use the independent session list.

Each DSH service address appears separately. Codex and DSH load history in pages from the original app. Other Agents use the history support provided by their adapters. A temporary connection failure leaves previously loaded content visible. If access is denied, the page clears the affected preview.

The message adapter decides where an event enters. The Agent adapter decides which handler receives it. The handler owns answers, code, tools, and private task state.

## Current handlers

| Handler | Status | Actual boundary |
| --- | --- | --- |
| Codex | Verified | Delivers through Desktop IPC to the selected Codex/ChatGPT Desktop task |
| Copilot CLI | Experimental | Invokes the local CLI with its own session name and workspace |
| AstrBot | Experimental | Binds a Dashboard/ChatUI project and session; needs environment acceptance |
| Marvis | Manual handoff | Writes a prompt, copies it, and opens the app; no reliable automatic send |

Maturity in the selector comes from the current scan. Installed does not mean authenticated, and authenticated does not mean bound to the correct task.

On desktop, press **Ctrl+K** to open global search. Choose **Retry** to reload only the incomplete lists of sessions, shared sessions or devices. Your query stays in place and available matches remain selectable. When you switch accounts, search clears the previous results and loads the sessions and devices available to the current account. Interrupted lists reload when the connection returns, even if you switched roles while offline. If access is denied, the old preview for that role is removed.

## Shared workspaces

Open **Agent services → Shared workspaces**. Sign in with separate accounts on the same RabiLink server. Computers providing sessions must stay online and run a version that supports sharing. The existing Workbench and personal session view remain available.

1. Select **+** to create a workspace. Create several and use the searchable selector to switch between them. On a phone, tap the workspace name to switch, create or join.
2. The creator selects **Invite** to generate a single-use code and sends it to a friend. On a phone, use **Manage** to invite someone. The friend selects **Join**, pastes the code and verifies the workspace and creator before confirming. Each workspace has one outstanding code. Using, revoking or replacing it invalidates the old code.
3. Any member can choose **Add sources** and select a computer and Agent endpoint from their own account. Combine multiple workspaces, endpoints and individual sessions on one computer in one selection. Repeat for other computers.
4. Access starts as view only. Enable **Allow members to send messages** when appropriate. A message instructs the Agent on the original computer and may use the tools, credentials and quota available to that session. Review its history and execution privileges before granting access to trusted members.
5. Search within the workspace or use the original **Agent sessions** search field to find titles, projects, computers, Agent endpoints and shared workspace names. Desktop global search also opens shared results. Search covers session metadata. Message bodies are excluded.

| Source | What members can access |
| --- | --- |
| Workspace | Existing and future sessions at the selected endpoint with the exact normalized working directory. Identically named folders and subdirectories remain separate. |
| Single session | Only the selected session. Other sessions in its project and separate subagents stay outside this grant. |
| Entire Agent endpoint | All current and future sessions the endpoint can list and expose as readable history. |

Overlapping grants produce one result per original session. Members can send if any applicable grant allows it. Check for overlapping grants before revoking access. Choosing a folder scopes sessions and grants no file browser, desktop or terminal access.

The shared view includes past and future user messages, Agent replies and verified sender names. Earlier messages without reliable attribution are labeled **Original session user**. Text messages continue the original conversation. For an uncertain delivery, use **Check receipt** or wait for history to refresh before sending again. Check **Manage** when the source computer is offline or the session leaves the selected scope.

Creators can remove members and sources or dissolve a workspace. Members can withdraw their own sources or leave. Leaving withdraws that member’s contributions and invalidates the outstanding invitation. Revocation blocks further requests. Previously viewed data, submitted messages and original files remain intact. Manage tasks that have already started at their original Agent.

## Select the Primary Agent

To continue a conversation, select the original computer and session under **Agent services**. To automate delivery for a message account, check its rules in **Message services** first. The settings below apply when a rule uses a Route’s default target.

A Route can store local Codex, DSH and several remote Codex targets together. When a rule uses the default target, only one Primary Agent receives each message. Choose the local or remote Agent above the handler list. RabiRoute keeps the other project, task and service settings. Adding a remote target preserves the local card and the current primary.

Added Agents start enabled. Use the switch on a card to pause or resume deliveries from this Route while keeping the settings and session binding. Changes save automatically. Turning off the primary pauses its deliveries until you turn it on again. Open the gear menu to view connection diagnostics or remove the Agent.

An older Route without a saved primary keeps its original first entry. An existing remote primary retains the same target. After removing the primary, select a new one to resume default Agent deliveries.

If Primary Agent delivery fails, RabiRoute records the failure and does not switch to another Agent. This prevents two handlers from replying or performing the same external action.

Role automations can select a message-processing task on the Route's Primary Agent. Agent-to-Agent deliveries name the exact handler and session, so an existing task can continue on a secondary Agent.

Plans continue to use their bound execution session. To change it, open the plan details, choose **Change execution session** under **Plan Agents**, then select the Agent and an existing session and save. Later plan feedback goes to the new session.

Check the target in the automation rule first. If the rule uses the primary, find the Route ID in the message and check the Primary Agent for that Route.

## Three requirements for Codex

Check these three items when resuming an existing task or choosing Codex as an automation target.

1. Codex/ChatGPT Desktop is running.
2. The workspace on the selected computer matches the task.
3. You selected the original task. For delivery through a Route, save the exact task ID and workspace for the next turn.

Codex Desktop receives the message in the selected task. Open that task to check the message and follow its progress.

## Scan projects and tasks

Open **Message connectors**, expand **Agent handler**, select Codex, and run Scan or Rescan.

The scan lists available workspaces and unarchived tasks. The selector shows task name and last activity time instead of exposing internal IDs for recognition.


## Select the workspace

The workspace is used to:

- validate that a saved task belongs to the expected project;
- distinguish same-named tasks;
- choose where a new task is created;
- prevent delivery to another repository's task.

Enter an absolute path when no candidate appears, then save. Do not publish private usernames or machine paths in examples, issues, or screenshots.

## Select an existing task

Prefer an existing item from the selector. RabiRoute stores its complete task ID; you may still choose the next-turn workspace independently of the task's saved default cwd.

While the ID remains valid and the requested workspace is allowed, these changes do not create a task:

- a Desktop title change;
- a temporarily stale local index title;
- a completed task goal;
- a rescan that observes the new title.

If the fixed target is archived, the next real delivery creates a new task and automatically persists the replacement binding. The message does not enter archived history and RabiRoute does not reuse another same-name task. If the target was deleted, moved, or belongs to another account, select a valid task and save again.

## Create a task

Enter a new name in the selector, then save. The project-pinned app-server only creates and names the empty task. Real prompts still go to the Desktop owner.

When several tasks share the exact name and workspace, RabiRoute automatically binds the one with the unique latest activity time. If the maximum time is tied or unavailable, use the selector's activity time and workspace to choose, or organize names in Desktop first. This ambiguous case never creates another task.

## Automatic persona initialization

If **Initialize task automatically** is available, it first saves the stable binding and then sends persona material through the formal AgentPacket path to the same Desktop task.

Initialization failure does not create a second task. Repair the binding or Desktop state before retrying.

## Models, tools, and approvals

The target Desktop task owns its model, tools, sandbox, file access, and network approval. The compatibility `agentModel` field does not override them.

Desktop command approval authorizes Agent execution only. It does not authorize writes to QQ, documents, devices, or external APIs; RabiRoute Outbox policy still gates those actions.

## No handler delivery

Check in order:

1. Does `agent-packets.jsonl` contain the delivery? If not, inspect rules first.
2. Does Log Diagnostics report Codex Desktop IPC?
3. Is Desktop open and able to enter the task?
4. Is the requested workspace the project you intend to handle now?
5. Does the last error mention `no-client-found` or a missing task?

See [Operations, logs, and troubleshooting](operations-and-troubleshooting_en.md) for the full path.

## Continue

- Define role behavior: [Personas and message rules](personas-and-rules_en.md).
- Understand output and permission gates: [Safety, replies, and data](safety-and-data_en.md).
