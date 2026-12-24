[简体中文](WIDGETS.md) · English

# Desktop widget UI guidelines

Use Settings → Desktop widgets to toggle Agent activity, Agent questions, Agent-to-Agent deliveries and Task completion notifications independently. Disabling a widget releases its window, timers and subscriptions. Reopening restores its preferences.

## Library and sharing

Open **Settings → Desktop widgets** and choose cards or the compact list. Search by name, author or type. Each batch contains up to 18 items and requests photos on demand. Pinning controls library order.

- Built-in widgets keep their instances and click settings across design changes. Select a new anchor or keep a position chosen by dragging.
- Save a clock, note, countdown or photo as a new widget. Importing a personal widget creates a separate, disabled instance. Review text and photos before sharing. [Format and catalog](../../widgets/README_en.md)
- Follow the desktop palette, lock the accent while following foreground and surface colors, or set an independent background and accent with a readable foreground. Sizes below are defaults. Verify both independent colors and built-in switches after changing themes.

## Remote control

[Remote control](../../docs/user-guide/computer-control_en.md) opens a session widget on demand. Its own process shares the tray theme, card and anchor controls. The widget opens in a regular window with the device name and stars orbiting the Rabi logo. When Windows animations are off, it shows a still image. The first video frame stops the animation and releases the cached background.

Hover over the top margin for controls. Mini is a draggable read-only preview with controls on hover. Collapse to a status bubble. Only exclusive full screen confines the pointer. Press Escape twice for a reminder of the exit shortcut.

Open the primary monitor by default. Show the monitor switch only for multi-display sessions. Hover over the status indicator for the rendering path and received and drawn frame rates. Label screenshot fallback separately. Count only actual frames when the screen is still.

Choose an icon and effect under [Theme Workshop → Startup screen](../../docs/user-guide/interface-theme_en.md) and preview Remote connection. The next session uses the saved design. The first video frame stops the animation and releases the background. Still and system reduced motion both disable animation.

## Position and clicks

Drag the activity strip or a session row, the heading of a question, or the completion capsule. The capsule pauses during dragging and stays for another 3 seconds after release. Dragging never activates the session.

The nine dots represent the four corners, four edge midpoints and center of the current screen's work area. A line shows the nearest matching pair of points on the widget and screen. Each widget saves the display, anchor and offset independently. A bottom-right anchor preserves both margins as content grows. If the monitor is disconnected, the widget uses the primary screen without forgetting its saved position.

### Anchored layout and motion

Keep the collapsed control near its anchor through expansion, content updates and collapse. During a drag, crossing an anchor boundary immediately updates the layout, transitions, arrows, resize handle and hit targets to match the highlighted dot. Preserve the expanded state and the pointer offset within the window. A small buffer prevents flicker near a boundary. Releasing the pointer saves the previewed anchor and position.

- At the top three anchors, Agent activity opens down from the strip. At the bottom three, the strip stays at the bottom, sessions open upward and the summary and resize handle sit above the list. Nearby rows appear first. Keep reading and scrolling order consistent. Scroll the list when space runs out.
- Left anchors expand right and right anchors expand left. Centered axes expand symmetrically. Collapse retraces the same path. Resizing holds the opposite edges in place and preserves the saved anchor.
- The completion capsule expands from its anchor and returns to it. Questions slide in gently from the anchored direction or fade in place at the center. Preserve the reading order of the question, options, input and submit button. Remote control keeps the anchor across bubble, preview and window modes while preserving image orientation and pointer coordinates.
- Check collapsed, intermediate and expanded frames at all nine anchors. Verify changes in content, cross-display dragging, resizing, scrolling, clicks and reopening.

In Settings → Desktop widgets, choose the click action separately for Agent activity and Task completion notifications. Clicking a session opens its original conversation by default. Choose the composer to continue with the same recipient preselected.

## Agent-to-Agent deliveries

Notifications are on by default. The sender's computer and task appear first. The message preview stays open for three seconds by default, folds into an envelope and travels along a line to the receiving task. The recipient returns to the center with a check mark before disappearing. Click to open the matched receiving session. Turning off system animations gives you a static preview.

Only new, confirmed deliveries recorded in local role history appear. Each delivery appears once. Starting the widget skips past messages. The check mark means the receiving session got the message. Task completion is a separate notification. The two notifications take turns. Use the widget editor to hide computer names, task names and message text or to change the reading time.

## Task completion notifications

The computer name appears above the task title. Turn on **Hide computer and task names** to show only **Task complete**.

Under Settings → Desktop widgets, choose **Open original session** or **Open message composer**. Notifications are enabled by default. The first action opens a local Codex thread in Codex Desktop and other sessions in Rabi using the original source and thread IDs. The second opens the screenshot message composer without a screenshot. Check the selected recipient and press Send. An existing draft keeps its recipient. For attachments on another machine, use the original session.

The capsule appears at the top of the screen under the pointer without taking focus. After expanding, it stays for 3 seconds, then retracts. Each task gets a separate turn. Agent activity and notifications share one directory subscription. Only tasks observed running during this subscription and later confirmed idle qualify. Waiting, disconnection, missing entries and restored history never trigger a notification by themselves.

## Agent questions

Check the Agent icon and session title. Use the arrows to move between questions with separate drafts. Select a row or type an answer, then press the up arrow. The clock snoozes for five minutes. The × button or Esc in the window dismisses the local reminder permanently. The original question remains in the session. Dismissing sends no answer or approval.

| Capability | Availability |
| --- | --- |
| Async | Local Codex Desktop root sessions using request_user_input_async. The tray starts with the last hour and up to 4 MiB from the end of each log, then reads appended records. Use the original window for approvals and blocking questions. |
| Local server | For OpenCode or Kilo Code, set RABIROUTE_OPENCODE_QUESTION_PORT or RABIROUTE_KILO_QUESTION_PORT in the tray process environment to the trusted server port. Optionally set QUESTION_DIRECTORY with the same prefix for the workspace. Restart the tray. This requires an unauthenticated service on 127.0.0.1 with /question and native reply support. CLI-only sessions lack this endpoint. |
| — | This adapter has no desktop question declaration. |

Replies go directly to the original session without installing or restarting Codex Desktop. While waiting, you can switch questions, snooze, or dismiss the reminder. Dismissing does not cancel an outgoing request. If the widget reports that the answer was never sent, retry with the original answer. The widget checks the same delivery ID again and resumes only if delivery still has not started. After reopening the widget, select or type the original answer again. The files in data/desktop/question-receipts store hashed question identities and delivery IDs only.

## Shared visual design

- **Follow theme** uses the desktop background and text. **Accent only** keeps your chosen hue. **Custom** derives the title, secondary text, status icons and progress line from the card background. Switching the desktop theme keeps the existing widget in place.
- Cards use theme corners, opacity and shadow unless the widget pack sets its own corners or opacity. Photos retain their source colors. With Windows animations off, pets turn immediately, and the activity list changes state immediately. Questions and completion notices still show feedback.
- Derive widgets from DesktopSurface in [widget_style.py](rabiroute_tray/widget_style.py). Call pad for each rounded card. Register factories in [desktop_widgets.py](rabiroute_tray/desktop_widgets.py). Share fonts, colors, opacity, edges and motion timing.
- Follow the Rabi application palette for light, dark and custom themes. Default to an 18 px radius or half the height for pills. Use a 1 px edge, 12–18 px padding and 8–12 px group spacing in logical pixels. Reserve accents for selection, primary actions and progress.
- Keep the host transparent and avoid window-wide blur. By default, apply a gradient at 84–89% opacity and subtle static grain inside each card. Use solid surfaces with Windows transparency off or high contrast on. Keep text and icons clear and leave gaps between cards.
- Use 15–16 px headings, 14 px body text and 12–13 px metadata. Give icons tooltips, accessible names and targets of at least 30 × 30 px. Wrap questions and answers. Scroll only overflowing content and keep actions in reach.
- Open without taking focus. Use about 170 ms for selection, 220 ms for entry and 140 ms for collapse. Preserve position, drafts and focus on unchanged refreshes. Indicate pending submissions and allow retries after confirmed failures.
- Check both themes, long text, paging, external replies, repeated clicks, reopening and shutdown. Compare the composited window against a striped background. Check for unchanged pixels between cards, outside corners and beside footer controls. Check readability and button targets.
