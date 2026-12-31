<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.agent-thread-control

Built-in Manager plugin. Instance `manager:agent-thread-control` provides `manager.agent-thread-control@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

The directory tracks only active reads, clears timers on completion and cancels outstanding reads on shutdown.

The directory refreshes each group of sources independently. When a refresh takes at least 15 seconds, that group waits another 15 seconds before scanning again. The next scan includes intervening catalog changes. Cached lists stay readable and activity events for known sessions still update immediately.

In a Web client with the standalone session entry, enable the session management plugin to open Agent services from Home or the sidebar. Persona is optional. Role-bound links still require verification by the Persona plugin. If it is off, retry once the original page is available.
