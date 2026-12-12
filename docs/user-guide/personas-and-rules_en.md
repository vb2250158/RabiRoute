<!-- docs-language-switch -->
<div align="center">
English | <a href="./personas-and-rules.md">简体中文</a> | <a href="./personas-and-rules_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Roles and message rules

A Route decides how messages enter and which handler receives them. A role supplies identity, background, and decision guidance. They are stored separately and can be reused independently.

The Message connectors tab under Role settings configures message Routes. Message history has its own sidebar entry immediately below Plans & memory, and follows the computer and role selected in the top bar. It is no longer a tab inside Role settings.

In Message connectors, choose Add message endpoint or Add Agent, then select a type to open its connection or setup dialog. Each added connector has an on/off switch that preserves its settings when turned off. To reconnect or change settings, open Channel check and choose View settings.

Custom Route variables are maintained through internal configuration and code. WebGUI no longer exposes a variable editor; existing values and template references remain effective.

## Browse message history by channel

The QQ tab combines groups and private chats in one conversation list, ordered by their latest message. Drag the divider between the list and messages to resize it; the browser remembers the width. Focus the divider and use the arrow keys to resize, or double-click to restore the default. Groups additionally show members, owners and admins; private chats hide the member panel. Names come from the selected account’s existing QQ connection. Offline connections leave saved conversations and messages usable. Route, account and conversation identity keep identical numeric targets on different accounts separate. On phones, choose a conversation before viewing its history, with group members available from the header button. Online accounts read their available recent conversations and QQ history; offline accounts can browse saved role records. Conversation rows have two lines, with the most recently active conversation first. Messages run from oldest to newest; opening a conversation positions the page at its newest message, with earlier history above. This page adds no send action.

Conversation rows, message bubbles and group members display QQ avatars, with initials or icons when an image or sender identity is unavailable. Outgoing messages use the account reported by the selected QQ connection.

Mentions, quotes, emoji and forwarded messages show readable content or labels. Available images load thumbnails as they enter view; select one to enlarge or download it. Voice messages, videos and files support preview or download. Quote cards show the original message summary and open the full message when selected. Reads use the original account, conversation and message. An unavailable connection or missing message ID leaves a placeholder; failed reads can be retried. Forwarded messages retain their label.

If contacts or members cannot be updated, the current account retains loaded names, avatars and member snapshots. A compact notice offers Details and a retry button. Switching accounts reads information for the newly selected account.

New messages incrementally update the current conversation and its list entry. Reading at the bottom follows new messages; reading earlier messages preserves the current position. Select Back to latest messages to return to the latest page.

Open Message history in the sidebar to switch directly between system messages, Agent deliveries, and plan approvals and feedback. Open Automation message history for message rule, scheduled task, and Agent rule triggers, replies grouped by their source task, and configured automation delivery channels. Endpoint tabs use the name and icon from their configuration cards. Removing NapCat hides its tab. Adding it again restores access to retained records. [Review message history](../message-history_en.md)

Each channel loads and filters independently using browser-page scrolling. Switching tabs retains loaded messages, conversation filters and reading position. Load earlier messages continues backwards; Refresh returns to the channel’s latest page. Copy a Conversation ID from Conversation and source to filter it. Incoming and outgoing messages appear together. Endpoint history preserves original conversation and send/receive identities without inventing shared receipts.

An unavailable index leaves other tabs usable and displays a warning. Refresh channels discovers channels again. Rebuilding an index, changing archive layout or replacing a source expires its continuation; refresh the channel to start again.

## Open forwarded chat records

Select a merged-forward card in QQ history to view sender avatars, names, times, text and images. Select an image to enlarge it. Nested chat records can be opened in the same viewer; Back returns to the previous record and page. Each page displays up to 100 items, with Previous and Next for the rest. Unreadable individual items preserve other messages and the next-page action.

The sidebar keeps Message history and removes the duplicate Delivery records entry. Existing delivery data, message details and direct diagnostic links remain available.

## Switch computers and roles

Open the role menu in the top bar, choose Local PC or another computer, then select a role. The top bar displays the current role's avatar, name and source computer. Each role row shows its avatar, name and ID, with a checkmark on the current selection. Missing or unavailable images show the role's initial. Long names wrap, and narrow screens stack computers above roles. Browsing computers keeps the current selection until a role is chosen. Refresh remote PCs from the same menu.

The role configuration page opens directly with section tabs. The current-role, message-rule count, scheduled-task count, and role-directory overview cards have been removed. View role details under Profile and rules and scheduled tasks under Automation.

In Profile, choose the Primary Agent and select Primary Agent settings to edit its session, model, and other settings. Select Open session to open a bound Codex or DSH session. Add, enable, or disable Agent handlers in Message connectors.

Open the role folder from Profile. Add and edit rules under Automation, where confirming saves them to the current role configuration. You can also disable or delete the role panel message rule. When the destination is a DS Bot, incoming messages are routed according to the rule's trigger conditions.

## Add message rules and scheduled tasks

The Automation area starts with the Message rules / Agent Hook tabs, without a duplicate heading, description, or total rule count.

In Role → Automation → Message rules, choose a message type on the left to view its rules and count. Select Add message rule and choose Create from template or Create manually. Edit the preview and select Create to add the rule. Closing or cancelling discards the preview. Choose Scheduled tasks for an interval, daily time, or one-off time, then select Notify Agent or Run script. Select Confirm when editing an existing rule. Cancel or close discards those edits. Confirmed changes save in the background. On narrow screens, the type bar moves to the top and scrolls horizontally.

Select Message template settings to edit this role’s default message template. Rules without their own delivery instructions use this template. Clear the template and save to restore the standard message format.

Under the rule action, use **Type** to choose **Notify Agent**, **Run script**, or a delivery template. You can then edit the trigger, destination, and text. **Save as custom template** captures the current text and trigger type. Once saved, the template is available to other rules for this role.

**Trigger scenarios** shows the scenarios used by the rule. Use **Add scenario** to choose group replies, private messages, or other supported scenarios. Picking the first scenario from **All scenarios** narrows the rule to that scenario. Choose **All scenarios** in the same menu to restore all scenarios for the current channel. Use **Add restriction** to choose and configure a group, private contact, speaker, or message match as available.

The list only shows types with existing rules, including disabled rules. Deleting the last rule of a type hides that type and selects a remaining type. When no rules exist, Add message rule remains available; the editor offers every type.

## Select the receiving Agent

In an automation rule, choose **Delivery target** under **Notify Agent**. Select the primary role, plan secretary, message processing Agent, memory consolidation Agent, or **Custom**. Custom selection includes Agent instance and existing session dropdowns. Agent settings hold recipient bindings and parameters; the rule owns the delivery choice. See [Agent delivery targets](../automation-agent-delivery_en.md).

## Choose an Agent end for Hooks

In Role → Automation → Agent Hook, select an Agent card on the left to view and edit its settings; on narrow screens, the cards appear above the settings. Each card shows that Agent's enabled-item count. Choices come from the ends added to enabled local Routes bound to this role, filtered by lifecycle-hook capability. Add a missing end in Agent settings; installing or discovering software alone does not add a choice.

Each Agent is configured independently, and settings for multiple Agents can take effect at the same time. Switching cards only changes which settings you view. Click Triggers and context to the right of the selected Agent heading to edit session context, tool context refresh, completion notifications, and Agent message delivery through Rabi in a dialog. Select Confirm to apply the settings. Cancel or close discards the edits. Plan follow-up and event delivery rules each have their own editor and confirmation.

Existing role settings remain the default for ends without an override. Project and session conditions read only the selected end. Failed plan-status reads offer an explicit retry without replaying a save or delivery.

## Configure event delivery conditions

Under **Role → Automation → Agent Hook → Event delivery**, expand a rule and click **Add condition**. The dialog starts with **Condition type**, followed by its explanation and parameters. Use **Edit condition** to change an existing condition. Confirming updates the rule draft. Cancelling keeps the original condition. Select **Confirm** in the rule editor to submit the full rule.

| Condition | Meaning and parameters |
| --- | --- |
| Restrict project | Enter an absolute project directory or load candidates from the selected Agent. The turn's working directory must match the selected project. Local Codex also checks the chat's saved project, so a turn that runs across projects cannot trigger this rule. Git worktrees can match when they refer to the same project directory within the repository. |
| Require a bound plan | The current task must be bound to a plan belonging to this role, matched by task ID. No extra parameters. |
| Include chat sessions | Select allowed sessions. Any selected ID matches; renaming a session does not change the match. |
| Exclude chat sessions | Select sessions whose results must not be delivered. Exclusion wins if an ID also appears in the include list. |
| Exclude heartbeat tasks | No extra parameters. Skip results consisting of a complete `<heartbeat>` control message, including `DONT_NOTIFY` and `NOTIFY`, for this rule's group delivery or speech output. Ordinary replies and quoted heartbeat examples are unaffected. |

All conditions in a rule must match; other rules are evaluated independently. Complete `DONT_NOTIFY` heartbeats always remain silent. The new exclusion also skips complete `NOTIFY` heartbeats. Classification applies to the current reply, never guesses from task names, and does not permanently exclude the session. Incomplete, invalid or quoted heartbeat text remains ordinary content.

## Configure follow-ups when a task ends

Open Role → Automation → Agent Hook, select the Agent, and expand Plan task follow-up. This is off by default. Add rules, select statuses from this role's catalog, enter the follow-up text, and save. The first matching enabled rule wins; empty status selections or prompts never trigger.

Only the uniquely bound plan task on the selected Agent end receives the follow-up. It does not contact anyone else or change plan status. Configure a cooldown between follow-ups; each turn receives at most one, and unchanged steps, next actions, waiting details and rules do not trigger again. The cooldown does not schedule a wake-up. Terminal or archived plans are excluded. When Manager is unavailable, report diagnostics without inventing follow-ups from cached configuration.

Install or update the Hook from the Agent page when first using this feature. Subsequent rule changes only require saving the persona. Independently installed local execution guards must use advisory output instead of fixed Stop blocks so they cannot override the role switch.

## Route and role boundaries

| Content | Owner |
| --- | --- |
| Sources, ports, handler, workspace, pipeline | Route |
| Selected role | Route `agentRoleId` |
| Role avatar, text, rules, plans, memory, skills | Role directory |
| Desktop-pet animation assets | Role `desktop-pet/` directory |
| Whether this PC shows the pet, plus its size, position, and window behavior | Current PC desktop settings |
| Route served by a rule | Rule `configName` |

One role can serve several Routes. Editing its text or rules affects every bound Route that matches the relevant `configName`.

## Configure a role

Open **Role Configuration**, select a computer and role in the top bar, then use the section tabs:

The character card describes identity, appearance, personality, motivations, likes and dislikes, relationships, voice, and boundaries, with example dialogue. A first greeting is optional. Workflows live in [role skills](persona-skills_en.md). Manage delivery rules in the role configuration.

- **Profile** includes the role binding, avatar, and a summary of the `persona.md` character card.
- **Message connectors**: choose a message Route and configure its endpoint and Agent.
- **Expression & voice**: language-style validation, role TTS settings, and speech wake-up keywords.
- **Virtual avatar**: desktop-pet animation assets for the current role and whether this PC displays the pet.
- **Identity relations**: recognized identities, unrecognized accounts, and voiceprint classification.
- **Message context**: recent-message limits per endpoint.
- **Automation**: message triggers, scheduled tasks, and available template variables.
- **Message history (sidebar)**: final replies captured by Hooks from this role's tasks and Agent-to-Agent messages sent through the managed thread interface, newest received first. Load earlier replies, see source task names and click to locate them in Codex, or refresh manually; new replies are inserted at the top while retaining loaded records, expanded details, and the reading position.

NapCat / QQ combines groups and private chats in one two-line conversation list, ordered by recent activity. Older conversations show yesterday or a date. Messages run from oldest to newest and open at the bottom, using the browser's page scrollbar. The conversation header stays visible; time separators mark gaps or a new day, and long messages can be expanded. Hover or focus a message and select **Message details**, or right-click it, to inspect its full time, source, and message ID. Group members appear in owner, administrator, then member order and can be searched by name or QQ ID. On narrow screens, open members using the conversation header button; private chats have no member panel.

When no role is selected, **Expression & voice**, **Virtual avatar**, **Identity relations**, and **Message history (sidebar)** are unavailable. Profile settings and default message rules remain accessible.

History starts with Hook replies received after this feature becomes available; it does not import earlier conversations. Install Agent Hooks and bind the task to a role or its Route/plan. Tasks without an unambiguous role owner are not recorded under any persona. The complete body supplied by the Hook is retained and displayed as a Markdown preview, including headings, emphasis, lists, code blocks, and tables. Web links can be opened; local-path links remain text, and embedded HTML is not executed. Replayed callbacks appear once, while different later replies in the same turn are retained. The plan-task completion notification switch only controls notifications; it does not disable recording received final replies.

Message history shows both source and destination task names. Remote tasks also show **Remote node** and the computer name (or node ID when its name is unavailable), without a misleading local Codex link. Older rows use their original delivery ID to recover task names and node identity. Offline nodes retain recorded names; unknown names show the task ID and **Task name unavailable**. Expand ID to check the full task and node identities.

When you select **Submit and deliver** in plan feedback, user content sent to the bound task or plan secretary also appears in message history. The left side shows **From user** and the plan title; the right side shows the destination task, with a link for local Codex tasks. The body contains the submitted answers and attachment names. Save-only submissions are excluded. Unconfirmed deliveries show their status at recording time, and retries of the same feedback do not add duplicate entries.

After selecting a role, use the same configuration card to set or replace its avatar. PNG, JPEG, WebP, and GIF images up to 5 MB are supported. The avatar follows the role into selectors, the Route overview, speech role selection, and the local role panel; the first character of the role ID is used as the fallback. Because the image belongs to the role directory, it does not need to be uploaded again for each Route.

Use **Open role configuration** to edit the full text. Do not mechanically translate runtime-semantic files; language and wording changes can change Agent behavior.

## Configure a virtual avatar

Open **Virtual avatar**, select or import a GIF, PNG, or ZIP animation pack for the current role, then turn on **Enable on this PC**. The switch stays unavailable until a runnable pack is selected, and no empty window is shown. Each enabled role gets its own pet: enabling several roles displays several pets, while disabling one removes only that role's pet. Window names use role names.

Animation assets live under the current role's `desktop-pet/packs/` directory and are retained after synchronization retirement. Size, position, opacity, always-on-top, click-through, locking, fullscreen hiding, result bubbles, and frame rate are display preferences for this PC. A size of 100% means a 512-pixel canvas height, with the width adjusted proportionally. Existing sizes display as percentages of the new reference.

In **Expression & voice**, open **Text expression** to configure the role's language style and existing checks for outgoing messages. **Voice** shows the role's voice, models, and wake words. The PC-wide switch remains on the **Voice assistant** page.

**Companion mode** controls capture, the activity preset, and delivery. The PC tray follows the foreground window even when the role has no visible avatar. **Automatic delivery** uses the role's Agent. When the voice assistant module is available, **Link to voice assistant** sends periodic observations to the current voice conversation using the same activity preset. Work and quiet presets keep their silent behavior. A window change invalidates earlier observations and stale comments.

On Windows PCs with continuous capture support, starting companionship records the foreground window and its playback audio. Ending companionship seals the last fragment and stops recording. The clock continues across foreground window changes. Use **Review** to find pictures, video, and original audio by seconds since the activity began. The latest 60 seconds are available until one minute after recording ends. The review shows gaps and keeps original fragments available when transcription falls behind.

During play, ask which option to pick or ask the role to circle it. The role checks the target monitor for a fresh view before explaining or drawing. If a pop-up hides the target, move it aside first. Template tracking can follow a moving card when dynamic annotations are enabled. With tracking off, the role can refresh the view and circle the currently visible position. You still click to claim or confirm. If you cannot see the circle, ask the role to check the monitor again. See [Screen annotations](computer-control_en.md#screen-annotations).

When the PC voice assistant is enabled and idle, any configured role can wake by name. A phrase shared by multiple roles is skipped. An active voice session or companion activity prevents other wake words from switching roles. Waking a linked role also starts or resumes its companionship. The first PC voice turn uses a fresh frame captured after wake, when one is ready.

During linked companionship, ask the role to end the activity or rest. After the farewell plays, the role ends its companionship and live voice. Wake-word standby follows the PC-wide switch.

**Virtual avatar** groups the controls into **Animation settings**, **Bubble settings**, **Action assets**, and **Display on this PC**. Under **Animation settings**, set the frame rate and choose ordinary mode or a companion mode to see its playback rules. Each rule puts its controls next to its animations. The random playback switch applies across modes. Choose a mode, then set the random trigger and its range on the same row. Use elapsed seconds or the number of completed idle animation loops. Ordinary mode also supports a draw after each loop. Ordinary mode also lets you choose random and click actions and control automatic rest.

**Movement and teleporting** shows the wandering switch, wait range, and movement actions. Wandering pauses during companionship.

In **Action assets**, select a card to preview it. The duration on a card is the clip length. A card's rule link opens its playback scene. The desktop pet's **Companion mode** menu controls the same activity as the role settings.

**Agent task activity** displays and edits the animations for each task phase. A role-bound Agent session can trigger feedback through Hook events in ordinary mode and work companionship. Task animations and status bubbles have separate switches. The pet returns to its companion idle after the task animation.

Under **Bubble settings**, use **Behavior** to choose which sources show bubbles and to set their duration and maximum count. Companion notices include openings, reactions, and failures. System notices include Manager connection status. Role messages and voice captions, and task feedback, each have a switch. **Show bubbles** controls all sources. Use **Style** to change the appearance, font, size, and colors.

Under **Task bubbles**, show the current checklist step, show only the work phase, or hide progress. Without a checklist, the pet shows the phase. Completion and failure notices stay for 10 seconds by default. Choose 0–60 seconds, with 0 to hide them. Enable opening the original session to click a bubble marked ↗ and return to its local Codex or DSH session.

The action gallery shows all cards by default. Use the category filters to narrow the grid. PNG sequences use their middle frame as a cover, and GIF and WebP files have still covers. Hover over an animation card and click to play it in place. Click again to stop. PNG sequences follow the pack's frame rate and loop settings. GIF and WebP follow the file's own settings. Playback is confined to the page and stops when you switch actions, categories, packs, or personas.

## Let roles contact each other

After the relevant Routes are enabled, an Agent can discover which roles can receive messages and explicitly send a one-way message to another persona. You do not need to copy the target into local rules or add another network adapter. RabiRoute verifies that the message comes from the role bound to the current Route and reports success only after the target handler accepts it.

The target role's ordinary reply does not return to the source automatically. To answer, it must explicitly send another cross-persona message. RabiRoute keeps correlation for that exchange and limits repeated back-and-forth hops. After a timeout, the Agent checks the result under the original delivery ID instead of blindly resending under a new one, preventing one lost response from creating duplicate target work.

User-facing copy uses **role**. Existing `roleId`, `/api/roles/*`, and `data/roles/` names remain compatibility internals; no directory migration is required.

## Access a role on another PC

Role data synchronization is retired: the feature is removed, not disabled by default. **Multi-PC role sync**, Changed Files, **Pull and synchronize**, and the conflict-resolution workspace are no longer operating entry points. No background persona-file merge remains.

Use [Device Connectivity](interface-and-status_en.md#device-connectivity) to access roles, Agents, and data on the target PC without creating a synchronized copy. Remote access remains subject to target permissions and connection state; it does not authorize arbitrary writes.

Existing roles, plans, memories, conversations, pet assets, historical synchronization archives, and conflict evidence are retained. Retirement requires no deletion or relocation of user data. See [Synchronization retirement and data retention](../persona-data-sync_en.md). This describes source boundaries, not an installed update or completed physical-device acceptance.

## Recognize a person across endpoint accounts

After selecting a role, **Identity positioning** is divided into two cards:

- **Recognized identities** is organized by person. One person's name and confirmed QQ, Weixin, voice, and other endpoint accounts appear on the same person card. Selecting the whole card opens one identity workspace where basic details, endpoint accounts, speaking habits, and relations can be viewed and edited without separate three-dot-menu dialogs.
- **Unrecognized identities** is organized by endpoint type. An account stays here when its people are unknown, its candidates do not yet point to recognized people, or its evidence conflicts. Matching display names do not merge accounts automatically.

The **Relations** section uses one relation model for people, organizations, and projects; it does not split records into long-term and short-term types. Temporary roles in the current message, such as who proposed an idea or who is replying to whom, remain in automatically created Situation records instead of becoming another manually maintained relation type. Basic details and speaking habits save together, while accounts and relations save inside their own sections so a partial failure is not presented as a successful all-at-once update.

When an endpoint supplies an account identifier that does not change with its display name and the message matches a rule for the current role, an unfamiliar account appears automatically as a “getting to know” candidate. This means only that the role can accumulate clues for the account. It does not mean RabiRoute already knows the person. The account moves to a person card only after confirmation.

A self-reported name, another person's claim, a temporary display name, or long-term consistency in vocabulary, sentence patterns, and response rhythm may help review a candidate, but none can confirm identity alone. If a claim exists only in forwarded, quoted, or attached content, or the endpoint cannot supply a stable account identifier, the system keeps the account unrecognized instead of attaching it automatically to an existing person.

Several people may use one account. Once the allowed user set is known, attach the account to every relevant person card and mark it **Shared**. This identifies who may use the account, not who wrote the current message. The system may combine explicit self-identification, reply chains, task continuity, and speaking-habit consistency for per-message attribution, while retaining confidence and uncertainty. Recent activity by one person must not turn the whole account into their permanent account. When correcting an identity, retain the real endpoint account and retire any fictional person record created from its nickname so the history remains traceable.

## Classify voice accounts under Identity positioning

After a role is selected, **Identity positioning** presents text accounts such as QQ and WeCom together with **Voice endpoint accounts**. Each processing-host and voiceprint-ID pair is one voice account, and a recording with several speakers may reference several accounts. The voice section shows the latest 24-hour classification coverage, speech attributed to the user, speech attributed to other people, unknown/conflicting segments, and relationships already stored by this persona. **This is me** is only the current role's explicit interpretation of a voiceprint on its processing host. Neither RabiSpeech nor the RabiRoute host decides who a person is or assigns any voiceprint to the user by default.

For an unresolved voiceprint, choose:

- **This is me**: mark the current `sourceHostId + voiceprintId` relationship as the user according to this persona.
- **Another person**: explicitly mark it as not the user.
- **Clear decision**: retain the relationship event while removing the `isUser` conclusion, returning it to unknown.

The page requests only statistics, abbreviated voiceprints, duration, last-seen time, and relationships; it neither requests nor displays transcript text. New recordings and local relationship corrections each trigger one event-driven refresh. Reconnecting the event stream performs one catch-up query instead of fixed-interval coverage polling. The current version keeps existing voice classifications in the role's `voice/voice-identities.jsonl` while presenting them inside Identity relations. A later unified-data migration must preserve those classifications. Historical voice-classification conflicts remain visible until a later explicit confirmation converges the branches.

On first use, an opaque voiceprint ID may be impossible to recognize. Select **Mark the next recording**, then speak one continuous sentence by yourself through the PC, phone, or glasses you want to classify, preferably in a quiet environment. When the next recording event completes, unresolved voiceprints newly observed during that attempt move to the front and receive an **Observed this time** marker. This only narrows the candidates: it starts no second recorder, performs no automatic identification, and never assigns the user merely because one candidate appeared. If other people spoke at the same time, confirm only a voiceprint you can identify confidently or capture again.

## How role automation is composed

Each rule answers two questions: when it runs, and what happens next.

Triggers are:

- **When a message arrives**: select one or more message sources, with optional text, group, and speaker filters.
- **Scheduled task**: use a fixed interval, a daily time, or a one-off date and time.

Actions are:

- **Notify Agent**: send the current message or scheduled task to this role, with optional extra decision guidance.
- **Run script**: run a `.cmd`, `.bat`, or `.py` file from the current role's `scripts/` directory.

The same model therefore covers message-to-Agent, schedule-to-Agent, message-to-script, and schedule-to-script rules. New trigger or action types can extend this model without creating another independent rules screen.

The interface separates **When a message arrives** from **Scheduled tasks**. Message rules are then grouped into chat, voice and devices, manual and system, and other sources. The editor asks for the trigger first and the action second, showing only fields relevant to the current choices.

## Common Route kinds

| Kind | Use it for |
| --- | --- |
| `private` | QQ private messages |
| `direct_at` | A direct group mention |
| `direct_reply` | A direct reply to the account or role conversation |
| `indirect_reply` | Wider reply-chain observation; potentially noisy |
| `group_message` | Ambient group messages, normally with a narrow regex |
| `heartbeat` | Schedules and manual validation |
| `manual_trigger` | Explicit UI or API triggers only |
| `role_panel_message` | Built-in role messages shared by local role panel and cross-persona delivery |
| `plan_feedback` | Independent plan-approval system events without recent messages |
| `voice_transcript` | FenneNote, XiaoAI, and related transcripts |
| `wecom_message` | WeCom group events |
| `rabilink` | RabiLink events |

The interface groups available kinds by adapters on the current Route. A message rule with no selected source matches every received message, and the page displays a warning. Start with private messages, direct replies, or narrow keywords before adding broader group-message matches.

## Keep regex focused

Do not forward every ambient group message with an empty regex. Begin with terms that express the intended work, for example:

```text
requirement|error|build failed|reminder|please record
```

Regex decides whether the rule matches, not whether the Agent must reply. The role guidance should still distinguish new facts, tasks, risks, acknowledgements, and polite responses.

## Conversation avatars and history

The QQ group and private contact pickers show avatars in the list and beside the current selection. Search groups by name or number, or enter a group number directly. Private-message rules match the selected contact's QQ number. Clear the selection to remove the restriction.

Rule cards show the avatar and name of a single group or private contact. Loaded avatars stay visible during background refresh. Cards without conversation details show the channel icon. Contacts come from QQ connections configured for the current role.

History channels share a two-line conversation list. Drag either separator to resize the conversation list or the task/group-member rail; each remembers its width. Focus a separator to use arrow keys, or double-click to reset it. Narrow windows preserve wider preferences. Conversations with recent activity appear first; messages retain conversation order, with the latest at the bottom. Long messages collapse according to their displayed height and can be expanded. Source, delivery status, and identifiers remain available in message details.

## Scheduled tasks

Schedule triggers support:

- recurring intervals;
- a daily time;
- a one-off date and time.

Configure and enable a rule under **Automation → Scheduled tasks**; no timed-trigger message connector is required. Each task has its own interval, daily time or one-time date, optional interval time window, action, destination, and **Skip this run while the Agent is busy** setting. Migration preserves previous disabled states and source Route scopes. Agent actions carry the current task, persona/plan/memory indexes, and required paths without automatic chat history. Script actions go directly to the local script executor instead of passing through the Agent.

## Script restrictions

Configured local scripts run without another Route permission switch and remain in their owning role's scripts directory. Remote role scripts execute on their owning PC.

- A script must remain physically inside the current role's `scripts/` directory; links and `..` cannot escape it.
- Only `.cmd`, `.bat`, and `.py` are accepted. Arbitrary command text is not.
- Manager tokens, passwords, and message bodies are not exposed as script environment variables.
- The same rule cannot overlap on the same Route, and a timeout stops its process tree.
- Script execution and Agent delivery keep separate results; one cannot impersonate the other's success.

Enter paths relative to the role `scripts/` directory, such as `daily-check.py` or `tools/check.cmd`. Enter one argument per line. Validate non-destructive scripts with a test role before using tasks that modify files or call external systems.

## What belongs in the template

Use the template for decision guidance, not to reconstruct the whole event. RabiRoute already injects the event, role and log paths, knowledge indexes, and reply context. Ordinary endpoints may also receive their configured recent context; Heartbeat never does.

A concise work template can say:

```text
Classify this as information, question, task, risk, or decision.
Act only when facts, blockers, or next actions changed.
Use the injected RabiRoute reply interface for external output.
```

Conversational wording alone cannot grant send permission. Pipeline and message-adapter policy still gate real output.

## Confirm and validate

Select **Confirm** in the rule dialog. The list updates immediately and the change is sent in the background. Once accepted by the service, the next matching message or scheduled event uses the updated rule. Legacy message-template rules appear automatically in the new interface; after saving, the role file uses the new `automationRules` structure.

The current WebGUI has no side-effect-free RouteDecision or AgentPacket preview. Use manual trigger for validation only when you intend to enter the real delivery path.

## Continue

- Validate rules and delivery: [Operations, logs, and troubleshooting](operations-and-troubleshooting_en.md).
- Understand reply permission: [Safety, replies, and data](safety-and-data_en.md).


