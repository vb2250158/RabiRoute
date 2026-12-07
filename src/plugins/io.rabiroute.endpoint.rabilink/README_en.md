# 手机 / RabiLink

[中文](README.md)

This endpoint package owns its settings card, transport, protocol and lifecycle. Shared routing, history, configuration and API listener owners are host ports.

During an update, the retiring Relay worker stops claiming new tasks and finishes sending results it has already produced. If Relay offers an accepted task again, the replacement in the same Gateway process can acknowledge the original task ID.

If the Manager prepared a phone text delivery and confirmed it has not started, the worker briefly waits and retries the same delivery ID. If the target remains unavailable, the Gateway reads the original receipt during its retention period. Agent acceptance updates the message and clears its exclamation icon. A message whose receipt remains unavailable shows Delivery unconfirmed.
