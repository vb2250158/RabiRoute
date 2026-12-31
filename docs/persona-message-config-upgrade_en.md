English | [简体中文](persona-message-config-upgrade.md)

# Persona message configuration upgrades

Connect accounts in **Message services**. A route keeps the endpoint, Agent, session and working directory. To edit rules for a role, enable **Roles and personas**, select the role in **Role services → Roles**, then open **Role settings → [Automation](automation-agent-delivery_en.md)** to set triggers, actions and recipients. Review the links under **Role settings → Message connectors**. You can manage standalone accounts with the role plugin turned off.

## Editing a message account

A message account can connect independently. Editing it in Message Services retains existing templates and its activation setting. Link a role explicitly when the account needs a role identity, memory or role-specific rules. Old bookmarks resolve the role and source computer from the original connection. If the binding is missing, the page prompts you to check the connection and keeps the previous role editor closed.

Older Managers can misread double underscores in account names or reset existing automation rules while saving a connection. If a warning appears, keep the page open and update the Manager. WebGUI retains the draft and stops before sending the affected save or delete request. Earlier requests awaiting confirmation are still checked by their original operation ID.

When editing a legacy connection, opening the source PC or role picker loads its directory. A saved reference stays visible if the directory is unavailable. After changing the source PC, select a role on that PC again.

With **Message input discovery** and a compatible Host and WebGUI, open **Message services** to view accounts and chat history. You can manage accounts without creating a role. Turning off **Roles and personas** leaves **Connection overview**, **Message services** and any enabled Voice Assistant available in the sidebar.

Choose **View history** in **Message services**, then select an account and a conversation. Switching accounts reloads the list for the new account. If access is denied, check your sign-in and permissions before choosing **Retry**. If an account was removed, select an available one from the list. If a QQ connection changes accounts, select a conversation again. Live summaries and member details from the previous account are cleared. Archives you can still access remain available.

An existing `#/message-services` bookmark still uses its original page when available. If that page is off, an account link can open `#/message-accounts` instead. A `#/roles/<id>/message-history` link retains its role and source computer. Restore the role plugin to reopen it.

Routes connect message endpoints, handlers and sessions. Automation rules determine triggers, actions and recipients. Clearing or disabling rules leaves legacy default delivery off. Before applying an upgrade, review the source, template and status of rules with matching IDs. Each account keeps its own settings. Migrating another account does not activate a schedule on a connection that had it turned off. When ownership of a legacy rule is unclear, saving an account leaves delivery paused. Detaching a role from an account with message endpoints does not start forwarding to the primary Agent. Check the recipients and enabled automations before resuming delivery. If several connections use different wake words for one role, confirm a single keyword list for that role before upgrading.

Selecting the current message endpoint again keeps your event filters and private chat recipient. If you switch to Run workflow and then switch back, the original source accounts remain selected. Saving a workflow clears the source selection. Editing the name or port keeps paused QQ accounts paused.

When updating role preferences, keep the current automations. Set `automationRules` to `[]` to turn off all rules. If removing this field would reactivate old entries in `notificationRules` or `configs`, the Manager rejects the change and retains the saved configuration. Read the current revision and submit the intended rule list.

## Configuration ownership

| File | Contents |
| --- | --- |
| `data/roles/<RoleId>/personaConfig.json` | Automation, message rules, recent-message context, wake words, language style and Hooks |
| `data/roles/<RoleId>/connections.json` | Endpoints and Agent settings moved to this role, with the original runtime ID if it differs from the role ID |
| `data/route/<ConfigName>/adapterConfig.json` | Message service account or legacy Route connections, sessions, working directory, activation settings and optional role reference |
| `data/manager.json` | Global settings and custom `rolesDir` / `routeDir` |

`agentRoleId` and `agentRoleDeviceId` identify the role and its source computer. Several accounts can link to one role. Each message service account keeps its own configuration. A required data upgrade offers to move a legacy connection only if the local role has one eligible connection and no `connections.json` yet. Confirming moves the settings into the role directory and preserves the runtime ID, session bindings and logs.

Remote roles keep their configuration on the source computer. The same ID on two computers identifies two roles. Authorized remote roles use the same editor as local roles. Configuration, avatars, identities, virtual characters, chat history, all-day recording and companion activities use the source computer’s Manager. Opening a configuration file runs on that computer too. Each source has its own cache. A failed connection leaves the original source selected. To create a role, use the button at the top right of **Role services → Roles**.

### Choose an upgrade mode

Normal startup reads saved rules. Editing an account or moving a connection during a required data upgrade does not call for a full upgrade. If older rules need conversion, preview the chosen mode and use that same mode when applying it.

- The default `--mode full` handles older connections, notifications and embedded schedules. The role’s `automationRules` take precedence, followed by its top-level `notificationRules`. Only when both fields are absent does the upgrade import `roleMessageConfig.json` and `routes.json` for that role. Empty lists stay empty. Repair invalid lists before applying the upgrade. Review the preview first. Applying removes the old files and keeps their originals in the recovery snapshot.
- If only schedules need updating and roles already use automation lists, add `--mode scheduled_automation` to both commands. If asked to use `--mode full`, preview that mode first. Review the affected files and bindings if the tool reports unclear ownership, duplicate runtime IDs, missing roles, invalid JSON or unknown fields in legacy rule files.

### How automation rules migrate

Independent message accounts keep their own notifications and schedules. Connections moved to a role keep their original runtime ID and schedule sources. If the role already has a configuration, its rules take precedence and older copies in the connection stay inactive.

The full upgrade checks each legacy Route and each entry in `routeProfiles` separately. An existing `automationRules` list takes precedence, including an empty list (`[]`) or disabled rules. Only entries without that list use legacy `notificationRules`. Other independent sources merge by rule ID.

Rules already added to an automation list by an earlier upgrade are retained. Check trigger times and recipients under **Role settings → Automation** and disable any rules you no longer need.

## Upgrade

Use the script in the new release package, or install dependencies and run `npm run build` in a source checkout first. The script needs Node.js without `tsx` or developer tools. It requires no running Manager or network connection. `--root` is the application's data root containing `data/manager.json`. Unless overridden, directory settings come from that file and then the defaults above.

1. Preview first. The default only reports file counts and does not modify source configuration:

   ```powershell
   node scripts/upgrade-persona-message-config.mjs --root "<application-root>"
   ```

2. Exit the Host normally and stop every instance using these shared directories. Then apply offline:

   ```powershell
   node scripts/upgrade-persona-message-config.mjs --root "<application-root>" --apply --offline
   ```

   Override directories with `--roles-root "<personas>" --route-root "<routes>"`. Backups go to `data/config-upgrade-backups/<unique-id>` under the application root, or a private directory specified by `--backup-dir`. Configurations and backups may contain connection credentials; keep them private and do not upload them to public repositories or issue attachments.

3. Success returns `applied:true` and `snapshot`. The script runs existing runtime migrations in temporary staging, generates the complete candidate, backs up original bytes, checks for concurrent changes, replaces files atomically and verifies every result. A repeated preview returns `changedFiles:0`; an unchanged apply returns `applied:false`.
4. Start the application normally. Check independent accounts in **Message services** and role endpoints, Agents and sessions in **Role settings → Message connectors**. Existing connection links remain available. Accounts without a role can keep working independently.

## Replies to remote tasks

To return a result to the original account, update the Host and the Remote Agent plugin together on the initiating computer. If the plugin lacks the original-account check, the new Host requests an update before sending the task.

Use the original task ID to check a submitted task. A `callbackStatus` of `blocked` means the original account or recipient is no longer available. `not_configured` means no Agent callback was configured. Read `status` and `events` for the task outcome instead of creating the task again.

## Failure and restore

On failure, files already written by this attempt are restored if nobody changed them. If the result says `recovery_required`, stop further operations and review the returned snapshot; concurrent edits are preserved. Temporary preview files are removed; permanent backups are retained.

Restore a completed or interrupted migration while the application is stopped. Interrupted snapshots restore only files written by that attempt and leave untouched originals in place:

```powershell
node scripts/upgrade-persona-message-config.mjs --restore "<snapshot-directory>" --apply --offline
```

Restore verifies snapshot integrity and current files first. It refuses to overwrite configuration edited since migration and creates its own recovery snapshot. Older programs may run their own startup migrations; before downgrading, exit the new program, restore the configuration and then use the matching old program.
