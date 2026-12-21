<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.agent-thread-control

Built-in Manager plugin. Instance `manager:agent-thread-control` provides `manager.agent-thread-control@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

The directory tracks only active reads, clears timers on completion and cancels outstanding reads on shutdown.
