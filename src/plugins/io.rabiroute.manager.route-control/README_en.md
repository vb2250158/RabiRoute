<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.route-control

Built-in Manager plugin. Instance `manager:route-control` provides `manager.route-control@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

The independent Web entry registers Add route, Quick setup, and Open configuration directory actions. The Manager catalog declares their labels and placements. Add route remains available in the topbar when the route list is empty and reuses the existing creation and setup flow; disabling the plugin releases both its entry and actions. A full build synchronizes the entry into this package's `web/client.mjs`, without a separate creation button in the console.

An unsaved new route can be cancelled after the page confirms that the server has neither its ID nor its configuration name. A matching ID or configuration name retains the draft and reports a conflict without deleting the server route. The draft is also retained while a save remains unconfirmed, a read fails, or the Manager identity changes; confirmed saved routes use the managed deletion flow.

The Manager entry runs in its own child process and prepares a handle through an explicit asynchronous registration capability. Actual API handlers, registration and disposal remain with the original parent Manager scope. Unused native core/gateway dependencies retain ordering; attempting to read a non-transferable object fails locally. The native host service is not replaced with an asynchronous lookalike.

A successfully saved change to the Speech mode or URL asynchronously asks the current Speech owner to check and start the configured service. Unrelated saves do not restart Speech. Handoff joins accepted work and gates new work until completion; owned processes retire under their original ownership, while external services remain independently managed.

The Manager that owns the ADB bridge stores each APK installation receipt and publishes a bridge change when the receipt settles. WebGUI restores the current tab's upload or installation preview, then reads the original request on a change event or reconnect. The panel can still check the receipt manually on older bridge owners.
