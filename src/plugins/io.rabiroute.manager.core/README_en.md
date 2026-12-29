<a href="./README.md">简体中文</a> | English

# io.rabiroute.manager.core

Role cards show a single line of plain text from the latest message. In role chats, questions and replies use Markdown. Expand or collapse long messages, or copy the original text. Attachments stay visible separately.

Switch roles within the chat page and return to continue editing unsent text and attachments. Roles with the same name on different computers keep separate drafts. Drafts live in memory for the current page. Leaving or reloading the page, changing accounts or removing a role clears the affected drafts.

The composer shortens long filenames for display and sends each file with its full name. The paperclip shows the file count when you attach several files. On a short screen, scroll the attachment strip sideways to review or remove files.

Press Enter for a new line and Ctrl+Enter or Command+Enter to send. While an input method is composing text, it keeps control of Enter. Chat shows a placeholder while loading and offers a retry if the page fails to load.

Turn on **Show progress** in the chat header and select the update count to expand a turn. While waiting for a reply, a collapsed turn shows the latest update. Replies remain visible separately. This switch defaults to off and applies to all role chats on this site in the same browser. Agent conversations have their own preference.

Updates come from a readable primary Codex or DSH session on the role's computer. Only public updates matching both the route and the original message ID appear. Use **Load earlier updates** to go further back. **Earlier messages** is unchanged.

**Model services → Services → Add account** lets you search platforms and saved accounts. **Add account** on the Codex row or in quota details opens ChatGPT sign-in directly. Choose **Use a device code** in the account panel when using a different computer. WorkBuddy matches local desktop accounts automatically and scans again when you return.

Built-in Manager plugin. Instance `manager:core` provides `manager.core@1`. Its implementation accesses host resources only through `@rabiroute/plugin-sdk` and versioned capabilities declared by the manifest.

Advanced connection settings select Rabi-managed Speech or an explicit service URL. Saving unrelated connection settings preserves that mode. Managed mode uses the running Speech owner’s dynamic endpoint.

## Model services

Open **Model services → Services** to search the selected computer by service, model or capability. Available services appear while subscriptions load. The model count opens the full list. For services with multiple accounts, select **View accounts** to filter by quota status and check individual windows and reset times. Last known readings are counted separately. Retry a failed read from the service row.

## Visual computer operation

Device cards group the name, status, version, and controls on the left, with the full desktop thumbnail or device cover on the right. When remote control ends, the current tab uses the last displayed frame as the thumbnail for an online computer with screen viewing enabled. Visible cards request one thumbnail on a cache miss. Refresh Status updates previews on demand. There is no periodic capture. Supported computers retain an activity record without showing a live viewing notice for list thumbnails. Older computers show the cached image or device icon. Phones, Android displays, and offline devices show covers.

Online devices sort by name and offline devices by most recent activity. Heartbeats leave online cards in place.

0.1.8 provides display discovery, display and region captures, source-bound images, input batches and operation feedback. Registered image responses ship with generic media support in Host 0.15.0. WebGUI reads actual images and activity phases through the same contract.

The same-machine WebGUI can probe or launch the Windows session widget via the local Manager. The optional [viewer installer](../../../desktop/tray-task-window/remote-control/install.ps1) installs the widget and its shared tray styles for this Windows account. The browser integration takes precedence when present.

All computers share [remote control settings](../../../docs/user-guide/computer-control_en.md) in the current browser. The optional local renderer exposes synchronous `isAvailable()` and `open({ ownerDeviceId, instanceId, fps, maxWidth, exitShortcut })` methods on `window.rabiRemoteDesktop`. It uses its own authorized local connection. Return true for an accepted launch and false only when no launch started. Check the desktop window if the result is unknown to avoid opening two sessions. Neither a remote executor nor a local tray app indicates renderer availability.

The global frame rate and maximum width default to Auto. The Manager sends the auto flags separately from the numeric values understood by older viewers. Windows prefers the installed 1.1.0 module and retains support for 1.0.0. Desktop widget 1.1.0 draws H.264 video through Qt Direct3D 11 with a CPU fallback.

The remote desktop status strip shows the transport protocol, active video route, actual and target frame rates, receive bitrate, round-trip time, frame processing time, packet loss, and resolution. Browser frame processing time runs from receipt of the first packet of a frame to completion of its decode. Encoder paths with duplicate-frame suppression usually send about two frames per second on a still desktop and send changed frames immediately. Screenshot mode reuses the preceding image when consecutive captures match.
