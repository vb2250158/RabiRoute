<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.persona

While a role message is waiting, a replaced gateway, an archived persona or a revoked recipient rule stops dispatch. Check cross-persona messages using the original delivery ID. If the selected gateway is invalid, select the account again.

In **Agent sessions**, you can read cached messages while a recently opened session refreshes. Earlier messages load as you scroll toward the top. Use the down arrow above the composer to return to the latest message. Codex questions and answers appear in pairs in their original order.

Search Agent capabilities by feature to find supported agents. For sessions with manual copying, Enter adds a new line. Copy the draft and paste it into the original app to send it. Each session keeps its own draft as you switch. If the browser blocks clipboard access, the text is selected for you to copy.

Agent chats show “Not delivered” when the destination confirms that the message was never sent. Once the connection is restored, choose “Retry original message” to reuse the message and its ID. If the outcome is unknown, check the receipt. The page never resends automatically.

0.1.176 uses the [Email plugin sign-in card](../io.rabiroute.endpoint.email/README_en.md) for account login and provider sign-in.

The directory shows previous results while refreshing in the background. Cached entries are read-only. Once local checks finish, install or update Hooks and Skills or configure supported MCP servers. The directory checks the result after each action.

The Agent directory shows confirmed installations per computer. A dash means the check is unavailable. Agent capabilities shows the features declared by Rabi plugins without checking any device. Hook and MCP Apps tags describe supported features. The MCP check covers Rabi server configuration. Remaining quota and usage history are separate.

In **Message services → Message endpoint settings**, scroll horizontally through independent account cards or select **+** to add an account. Sign in to QQ with a QR code, quick sign-in or a password to see your avatar and nickname. Weixin and QQ Bot use their own authorization steps. Rabi manages local ports and connections in the background.

**Agent Sessions** shows local sessions as each provider responds while the computer directory updates in the background. On a return visit, a local preview can appear before providers confirm the latest state.

When you return to a recent conversation on the same page, the latest messages appear while the page checks for updates. If the messages do not fill the pane, it loads up to two earlier pages automatically. Scroll to the top or select **Load earlier messages** to continue.

The conversation header shows the current status, target computer, project and Agent. Open session information to see the full working directory. Collapse the subagent panel to give messages more room. Click an image in a Codex conversation to preview, zoom or download it. Turn on progress updates to see images from intermediate steps. In a group preview, use the on-screen arrows or the left and right arrow keys to switch images.

Daily schedules support adding or removing several times while keeping one rule, action and enable switch. Incomplete times stay in the draft and prevent saving; valid times are deduplicated and sorted. The [configuration API](../../../docs/role-configuration-api-contracts_en.md) uses the same daily list.

Personal Bot destinations select DSH, then DS Bot and a real Bot without requiring a primary-role session. Only explicitly addressed rules appear in that Bot's schedule list; their storage role can differ from its bound persona. Existing primary-role rules retain their destinations. See [DS Bot automation destinations](../../../docs/role-configuration-api-contracts_en.md#ds-bot-automation-destinations) for catalog reads, source-configuration revisions and native delivery receipts.

Built-in Manager plugin. Instance `manager:persona` provides `manager.persona@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

In **Agent Services → Agent Sessions**, select **Agent Capabilities** in the top right to see which plugins declare support for browsing sessions, reading message history, sending messages, viewing subagents, and reporting usage.

Send a message at the bottom of a session and start typing the next one as soon as your message appears. By default, Enter sends and Alt+Enter inserts a line break. Drafts stay with their session. When reading older messages, choose **Back to latest messages** to jump to new replies.

- **Received** confirms delivery. Agents that report queue progress also show when a message is queued, in progress or interrupted. Choose **Check progress** to refresh the history.
- If delivery is unconfirmed, choose **Check delivery receipt**. **Retry original message** appears only after a confirmed delivery failure. Reloading the page never resends a message. If you need to retry an upload after a reload, select the files again.

## Persona Skills

`GET /api/roles/:roleId/skills`, `/skills/:skillId` and `/download` retain the native catalog, content and complete archive reads. Editing uses `GET /api/roles/:roleId/skills/:skillId/source`, which returns the full `document`, supporting-file index and a strong ETag.

Create with `POST /api/roles/:roleId/skills` and `{id,content,files?}`. `content` is the full `SKILL.md`; `files` maps relative paths inside that Skill to UTF-8 text. Update with `PUT /api/roles/:roleId/skills/:skillId` and `{content?,files?,deleteFiles?}`. Unspecified resources stay intact. `DELETE` at the same path removes the active catalog entry and preserves an owned recovery copy in role state.

Writes carry the original `Idempotency-Key`. Updates and deletion carry the exact source ETag as `If-Match`. The same key and intent return the original result, conflicting intent returns409, and a stale revision returns412. `GET /api/roles/:roleId/skill-operations/:requestId` reads the original command receipt. Operations retain the original role directory, connection and role lock.

Before replacement, the owner verifies the complete original revision after moving it into its recovery location. An external edit returns 412 and restores the original contents. An unconfirmed replacement or restore returns `SKILL_REQUEST_UNCERTAIN` with the original request ID and retains the prepared receipt and recovery copy.

## Automation delivery templates

Adding automation offers Create from template and Create manually. Preview the rule, then choose Create to add it to the list. Under **Type**, choose **Notify Agent**, **Run script**, a built-in or plugin template, or a custom template for the current role. The template fills an ordinary rule. You can edit its schedule, target Agent, busy policy and message, and the existing automation scheduler executes it.

**Save as custom template** copies the current trigger type, message text and extra instructions. Save the role configuration to use it in other rules for that role. Updating or deleting a template changes the template list.

Defaults cover memory consolidation and Skill maintenance, work review and memory capture, plan progress, message summaries, runtime status and blank delivery. The memory task reads related memories and existing Skills, updates an existing method or creates a reusable Skill, then saves, reads back and summarizes actual results.

`GET /api/automation/templates?limit=20&query=...&cursor=...` returns paged summaries. `GET /api/automation/templates/:templateId` reads one complete editable action. Plugins declare templates in the existing operation's `discovery.automationTemplates`. The catalog caches the active snapshot and reports malformed entries locally. Delivery targets use the existing Agent target format. A failed template application preserves the previous rule draft.

## Message history performance

Opening history, switching tasks and automatic updates read saved message summaries, task names and original peer relationships directly. Pagination retains the native index and cursors. Manual refresh also queries task owners for current names and links. The first event connection reuses the initial page read, while reconnects still catch up.

`chat-history` and `chat-history/tasks` accept `metadata=recorded`, retaining the original connection and persona-directory checks while using only ledger and saved delivery metadata. Omitting this parameter retains live task-name lookup.

Select a tag in Agent capabilities to see what it does. The ellipsis opens the first hidden item. Switch features in the same dialog. Hook details list registered events, context and automation settings for the selected agent.

In **Hook → Events & context**, pick a stage to see how Rabi selects information, what it adds or sends, and what you can change. Expand the examples and binding instructions as needed. **Open agent rules** goes to that agent in **Automation → Agent rules** for the current role. The guide describes capabilities. Check actual switches on the rules page.

Role refresh preserves local edits. A transient skill refresh error keeps the last list available for retry. When sign-in expires or access is revoked, the list clears and the page explains whether to sign in again or check permissions.
