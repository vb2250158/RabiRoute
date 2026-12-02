English | [简体中文](message-history.md)

# Review message history

In the sidebar, open **Message history** under **Connected services**. **Agent sessions** is the first tab and opens by default. Tabs use a list on the left, a timeline in the center and related information on the right.

- **Agent sessions** reads sessions per node instead of the selected role. Nodes include this PC, remote PCs in the same RabiLink application, and Agent instances enrolled on those remote PCs. Each node lists the Agent endpoints it can actually read, keeping search, project grouping, pagination, history, sub-Agents and sending. Remote reads and sends go through that PC's Manager, so a message lands in the original remote session instead of creating a local one.
  A running session shows a spinner at the end of its row. The timestamp returns when the session reports that its turn has ended.
- **Agent deliveries** lists each task once, including tasks that only received messages. Selecting a task shows all its incoming and outgoing records in recorded write order. The right pane lists tasks that exchanged messages with it; selecting one changes the task perspective. Messages retain their actual sender, recipient and recorded receipt. Unconfirmed deliveries remain unconfirmed.
- **Plan approvals and feedback** groups users’ approval responses, clarifications, and requested changes by receiving task. The right pane shows the receiving task’s details.
- **Automation message history** moves to the far left with a back arrow when opened. Switch between Message rules, Scheduled tasks, Agent rules and Task replies on the same row. Configured automation delivery channels, including QQ Bot, WeChat and speech, also appear here. Select the group label to return to the main tabs. Rule history records actual triggers from Role configuration → Automation, organized by rule. Task replies are grouped by their source task and retain the original task link. Existing scheduled messages and task replies remain readable. Message and Agent rule history starts collecting attributable records with this version.
- **Connected services → Device control → Control history** shows device calls received by this host. Unified search also indexes these records. The controller, controlled device and action type filters default to All and can be combined. Scroll down to load older records under a fixed header. Operation details shows the intent when recorded and the action name for older entries without an intent. Each row shows the time, parties, purpose, status and video preview. Click the preview to play from the time of the operation. The details and ordered input batch appear below the video. Cleared recordings show Video deleted. Use an Agent to download clips over the 128 MiB web replay limit. See [call history](agent-call-history_en.md) and [computer replay and quota](remote-computer-client_en.md).
- **NapCat / OneBot** retains groups, private chats, members, quoted messages and media previews.
- **System and other plugin channels** open directly and use conversation identities from the original ledger. The right pane shows channel and source details.

Equal task names with different IDs or hosts remain separate. Lists come from history indexes rather than the currently loaded messages. **More conversations**, **More tasks** and **Load earlier messages** continue reading the original history. Task lists follow the index's latest write order.

Task search uses indexed name snapshots. Other endpoint searches filter loaded conversation rows; more conversations remain available through pagination. Message bodies retain Markdown, code, expanded long text and existing attachment information. Switching tabs retains the selected item. Task bodies cache the most recent 12 views, and older content can always be loaded again.

Agent sessions expose the node selector to the left of the Agent tabs. Remote PCs are listed by their RabiLink tunnel identity, Agent instances are grouped under their computer, and offline nodes stay visible but cannot be selected. Switching nodes clears the selected session while keeping the search term and the project/flat preference. A failed node read keeps this PC and the current conversation content, and shows the real error in the node menu or the session pane. A remote node only returns its real session catalog; a same-named local session is never substituted.

On narrower windows, the right pane moves into a details dialog. Phones first show the list; selecting a row opens its history and Back returns to the list. Drag the list divider to resize it, or focus it and use the left and right arrow keys.

Read failures preserve loaded content and offer retry in the affected region. Damaged records retain diagnostics while valid records remain readable. Browsing history never resends messages.

See [Rabi Agent interfaces](rabi-agent-interfaces_en.md) for API and pagination contracts. This page describes the source candidate; installed behavior depends on the deployed version.
