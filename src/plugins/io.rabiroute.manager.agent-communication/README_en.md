<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.agent-communication

Built-in Manager plugin. Instance `manager:agent-communication` provides `manager.agent-communication@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

Version `1.1.0` adds original-receipt reconciliation and cancellation through the existing delivery and state owners; capability majors remain `@1`.

A recent QQ group reply returns 409 and the original delivery ID for ordinary new attempts. Concurrent identical message-processing requests that share a send each retain a durable receipt. History lookup builds a temporary index asynchronously and verifies matches against the original JSON.

Full API help can reuse the completed response for the same immutable catalog. Operation, path, method and page filters still run separately. Changes to the catalog or its identity require a new read. Cancellation never caches a partial response.
