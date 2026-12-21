# Automation scheduler

[简体中文](README.md)

Runs scheduled rules configured under the role's Automation section. It has no message-connector card, login entry, or scan item. The Gateway loads this package from enabled rules and their source Route scope. For rules explicitly addressed to DS Bot, this package's Manager entry consumes the Persona plugin's automation source without requiring a Route or primary session. Both entries share the timer calculation; Gateway task collection excludes DS Bot rules to prevent duplicate execution.

The Persona plugin owns configuration reads, change notifications and native role work leases; the Manager scheduler owns timers and in-flight delivery. Configuration changes refresh the source through the existing catalog lifecycle. Retirement unsubscribes, clears timers and awaits actual reads and deliveries. Executions reuse the original automation ledger, identifying receipts by role, original rule ID and planned firing time. Local connection references and remote bindings pass unchanged to existing Agent Thread routing. An invalid rule or unavailable target reports that item without stopping other rules. Native receipts distinguish DS Bot queue acceptance from unknown outcomes.

When a rule addressed to DS Bot fires, the scheduler stores its original execution ID, scheduled time and delivery fingerprint. It checks pending records at startup and when a remote instance reconnects. It also probes local DSH and peer Manager connections while deliveries are pending. Delivery resumes when the original role, rule text and destination still match. An attempt with an unknown outcome is checked against its original receipt only.

The scheduler checks up to eight pending receipts per batch and yields between batches. A confirmed connection outage triggers a shared probe for that destination. The retry delay starts at 30 seconds and doubles up to five minutes. Reconnecting the original instance prompts an earlier check. A problem with a single receipt delays only that record. Logs identify the original execution and distinguish lookup failures, delivery failures and pending outcomes. Consecutive identical errors for a record are logged once.

The internal `heartbeat` ID preserves the existing execution, delivery, and history contract without a second engine. The official persona configuration upgrade retains legacy task IDs, enabled states, and Route scopes. An inherited busy policy preserves differences between existing Routes. Configure new tasks directly in Automation.

During Gateway retirement, the scheduler closes admission and clears its timers. It hands over ownership after accepted scripts and deliveries finish writing their original receipts. A failed start uses the same cleanup. Once cleanup succeeds, the host can retry the plugin in the existing process.

A Gateway that supports `ownsScheduledAutomation` applies schedule edits while running. Enabling the first schedule loads the scheduler, and disabling or deleting the last schedule unloads it. Other endpoints keep running. The Route snapshot is acknowledged after startup or retirement completes. A Gateway that is stopped follows its usual startup procedure.

A daily rule can store several local times in `timeOfDays`, such as `10:00`, `14:00` and `18:00`. The scheduler runs the remaining points today and moves to the first point tomorrow after the final one; missed points retain the existing no-catch-up behavior. All points share one rule and runtime task, while the existing receipt key includes the planned firing time. Legacy `timeOfDay` remains supported. An invalid list stops only that schedule; other valid rules continue running.
