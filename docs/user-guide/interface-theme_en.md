<!-- docs-language-switch -->
<div align="center">
English | <a href="./interface-theme.md">简体中文</a> | <a href="./interface-theme_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Interface theme

## Match colors to your wallpaper

Under **Settings → Appearance**, select **Choose image** or **Import HTML**. Drag an image to frame it. Turn on **Match wallpaper colors** to adjust the strength of the palette. Switch between **Interface preview** and **Startup screen** to check the result, then choose **Apply theme**. WebGUI uses the wallpaper and colors. The Windows desktop app uses the same palette.

Applying another edit to the same draft keeps the previous version. To switch back, open **Settings → Theme workshop → Installed**, select the earlier version and apply it.

## Install and share themes

1. Open **Settings → Theme workshop → Discover**. Search the GitHub catalog by theme or author and select a card to preview it. If GitHub is unavailable, you can still browse the local catalog. Some previews require a download.
2. Choose **Install** to add the theme to the local library. Choose **Apply theme** when you want to switch. To remove the active version, switch to another theme first.
3. To make your own, choose **Create theme**, then **Save to installed themes**. Open **Share → Export package** in the theme details. The JSON includes author information and original assets. Check the images, HTML and usage rights before publishing.

For private sharing, send the JSON file directly. The recipient can open it in **Import theme**. Packages can be up to 12 MB. To create a public link, upload the unchanged file to a public GitHub repository, paste its HTTPS file URL into the sharing panel and choose **Verify and create share link**. The workshop checks the file and adds a SHA-256 checksum to the link. If verification fails, ask the author for a matching link. To list a theme in the public catalog, [submit a separate catalog entry](../../themes/README_en.md).

## Personalize Home and the sidebar

On first use, Home shows three setup steps once the local service is ready and confirms there are no roles, message routes, conversations or saved Home layout. Choose **Get started** to open the role list. You can also follow the [first delivery guide](first-route_en.md).

- On Home, choose **Edit card**, or open **Settings → Desktop → Customize Home → Featured card**. New cards use Starlight courier, with a paper plane in light mode and a glowing route in dark mode. Existing saved cards keep their design. You can also select Mountain lake, follow the theme, or use a picture, GIF, video or HTML. Images can be up to 16 MB and videos up to 64 MB. HTML can contain static markup and CSS animations up to 96 KB. Scripts and external assets are disabled. Leave the title empty to use the conversation name, or choose another destination for the card.
- In **Customize Home → Home sections**, reorder the card, recent conversations, pending replies and devices. Keep at least one section and choose **Save changes**.
- Choose **Customize menu** under **Settings → Desktop** or next to **All features**. Rename groups, drag links between them or hide links, then choose **Save menu**. Home stays visible. Hidden links remain in **All features**.
- **Reset card** restores the background, text and click action. **Reset layout** restores the order and visibility of Home sections. **Reset menu** restores the sidebar. Save to apply a change or cancel to keep your previous settings.
- When you drag a menu item, a line shows where it will land. To reorder items with the keyboard, press Tab to reach Move up or Move down, then press Enter. Focus stays on the moved item.
- This browser stores the layout, media and sidebar preferences. Keep the original media before clearing site data or moving browsers. The host saves its theme and widgets separately.

## Edit, create and share desktop widgets

1. Open **Settings → Desktop widgets**. Search by name, type or author, filter by enabled, pinned or user-created widgets, or switch to the compact list.
2. Edit Agent activity, pending questions or completion notifications. You can also add a clock, note, countdown or photo frame. In the widget’s **Appearance** panel, **Follow app theme** uses the host palette. **Override accent only** keeps your accent while other colors follow the host. **Custom colors** gives the widget its own palette. To restore automatic updates, select **Follow app theme** and save. Pick a nine-point anchor under Position. Save and enable the widget, then check the Windows desktop running the tray. Notifications need a matching event.
3. Browse examples or import a local JSON file or public GitHub file link. Imported personal widgets start as disabled copies. Saving an imported built-in design updates its appearance and keeps the local position and click behavior.
4. In **Share**, review the text, date, author and photo for private information. Export the JSON, put the original file in a public GitHub repository, paste its file URL and copy the link with its checksum. The recipient can open that link in **Import**. Visibility, click actions, device and position stay on your PC. If verification fails, ask the author for a link that matches the file.

The host theme covers the WebGUI, standard plugin controls, tray and desktop windows. Widgets can override individual colors. Remote video, photos, QR codes, screenshots and annotations keep their original colors.

A highlight identifies the card you pinned, toggled or saved. With reduced motion enabled, the result stays readable without animation. The library only updates visible clock and countdown previews. Compact list view pauses the previews while clocks on your desktop keep running.

On Windows, changing the theme preserves your draft and caret in an Agent question card. You can retry a failed reply there. The card shows Delivered only after a delivery receipt arrives.

## Change themes while working

- Apply a theme in **Settings → Desktop → Interface theme**. The tray menu, paw bubbles and open tools update together. The role panel keeps your approval draft, caret and scroll position. Capture selections, sampled colors, pinned image zoom and unfinished annotations stay in place.
- If one card looks different, check its appearance under **Desktop widgets**. A custom card derives text and icon colors from its own background. Its corner radius and opacity take precedence when set. To restore the pet’s theme color, select **Restore theme text** in the bubble settings.
- Audio selections, timeline ticks, chart labels and map controls use the page palette. Photos, screen contents and map artwork keep their original colors.
- On Windows, the remote viewer, standalone voice client and desktop assistant read your local theme. The viewer updates its controls while keeping your connection and remote content intact. The voice windows keep your input and connection settings. If a standalone window was open during a software update, reopen it once after finishing your work.

## Customize the startup screen

In **Settings → Theme workshop → Startup screen**, choose or drop a PNG, JPG, WebP or ICO file up to 9 MB. A transparent PNG preserves the silhouette. The editor fits the image onto a transparent 256 × 256 canvas without stretching it. Choose Orbit, Aurora, Pulse or Still and preview both PC startup and Remote connection.

- Save on this PC applies to the next Windows app launch or desktop remote session. Your choice survives theme changes and stays out of theme exports.
- Restore default icon keeps the effect. Select Use theme settings and save to restore both. Themes without a startup design use the Rabi icon and Orbit. System reduced motion pauses animation.
- To share artwork, set it separately under Create theme → Startup screen, then save and export the theme.

## Use it

Open **Settings → Desktop** and select a preview under **Interface theme**. If you have more themes than the row can show, search **Installed themes**.

- **System** follows the light or dark mode of your browser and Windows.
- **Light**: always use the light interface.
- **Dark**: always use the dark interface.
- **Add custom theme**: clone every parameter from the current theme, then edit its name, light/dark base, semantic colors, corner radius, surface opacity, and shadow. Page, card, and input surfaces must match the selected base mode. **Save and apply** makes it active immediately and keeps it as a selectable theme.

Built-in choices save automatically. For a custom palette, choose **Save and apply**. WebGUI and the tray keep your choice when you reopen them.

## Page layout and motion

The sidebar groups Daily, Services and System. Use Home to resume a conversation, reply or connect to an online PC. Press Ctrl+K to find features, projects, conversations or devices. On a narrow screen, open navigation beside the page title.

Save appears on editable pages or while drafts remain. Unsaved changes, saving, an unconfirmed result and a confirmed save have distinct feedback. Failed saves retain drafts; an unknown result is never shown as success. Page entrances, navigation selection, pressed buttons and loading skeletons share motion tokens. The system reduced-motion preference removes movement, breathing and looping animation without changing functionality or adding a delay.

The media workbench and performance pages use the selected theme's text, surfaces, borders and status colors rather than forcing a dark palette. Media files retain their original colors. Custom themes inherit their light/dark base's control state-layer defaults so tonal button labels remain readable.

## Scrollbars

Internal WebGUI sidebars, chat lists, documents, plans and memory, popup menus, and remote terminals share transparent tracks and thin, borderless thumbs. Desktop Chromium uses a 6px style, with stronger hover/focus visibility. Colors follow light, dark, and custom themes. Remote terminal canvas, cursor, and selection colors update with the theme too. The outer browser page scrollbar retains browser settings. The native tray task window and dialogue bubble also use 6px transparent tracks without arrow buttons. Native colors follow the selected theme; a bubble keeps its configured text color, skin, and opacity.

## Single source of truth

The theme is a host-level desktop setting stored in `data/desktop/settings.json`:

```json
{
  "theme": "custom:night-rain-green",
  "webTheme": "custom:night-rain-green",
  "customThemes": [
    {
      "id": "custom:night-rain-green",
      "name": "Night Rain Green",
      "baseTheme": "dark",
      "colors": { "success": "#16a34a" },
      "styles": { "cornerRadius": 8, "shadow": "soft", "glassOpacity": 94 }
    }
  ]
}
```

`theme` stores the Desktop-compatible selection. `webTheme` stores the WebGUI selection and may also reference a trusted Web-only plugin theme. Older settings without `webTheme` inherit `theme`; dangling `custom:*` values fall back to an available theme. Manager's `GET` and `PATCH /api/desktop/settings` are the common interface for WebGUI and Windows Desktop. The legacy browser key is migrated once and removed, so it cannot become a second source of truth.

## Module responsibilities

| Module | Responsibility |
| --- | --- |
| `src/shared/interfaceThemeContract.ts` and `desktopSettingsContract.ts` | Built-in templates, custom fields and bounds, selected theme, and input validation. |
| Manager | Read and write the host setting, and return it through `/api/desktop/settings`. |
| WebGUI | Load built-in CSS tokens and Vuetify palettes from `ribiwebgui/src/themes/light/` or `dark/`; update both CSS semantic tokens and the Vuetify control palette for custom themes; pair status text with its semantic surface; and make every switch use theme-owned off-track, thumb, and green on-state colors. |
| Windows tray | Load built-ins from `desktop/tray-task-window/rabiroute_tray/themes/`; generate a Qt palette, menu stylesheet, and existing-window color replacements from the same custom declaration. |

The theme controls appearance colors and system color preference only. It does not change routing, messages, plans, permissions, or data handling.

## Verification

1. Change the theme, refresh WebGUI, and confirm the choice remains.
2. Open the tray menu and role panel. Their background, text, borders, and buttons use the same light or dark mode as WebGUI.
3. Enable the selected-text menu and screenshot feature. Their action bar and screenshot windows change with the tray theme.
4. Choose Follow system, switch the system color mode, and confirm that both WebGUI and tray update.
5. Check switches on different pages: the off state fits the current theme, while the on state consistently uses the green supplied by that theme.
6. Clone the current theme, change the Success / On color, and save it. Confirm WebGUI switches, the tray menu, and the role panel update, and that the theme remains selectable after refreshing.
7. Enter an invalid color, make surface brightness conflict with the selected light/dark base, or reduce body, heading, or small secondary text below `4.5:1` against the card surface. Saving must be blocked with a correction message on the affected field.
8. Check success, warning, error, information, and accent states. Text must use the matching semantic foreground and surface in light, dark, and custom themes.
9. Refresh a non-Settings page while a custom theme is selected. Regular WebGUI content and Vuetify buttons, chips, and alerts must use the same palette.
