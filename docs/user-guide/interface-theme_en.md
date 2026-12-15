<!-- docs-language-switch -->
<div align="center">
English | <a href="./interface-theme.md">简体中文</a> | <a href="./interface-theme_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# Interface theme

## Install and share themes

Open Theme Workshop under Interface theme in Settings. Choose a theme in the GitHub catalog, preview it and install it. Apply theme changes the active appearance. WebGUI uses the background and palette. Windows desktop surfaces share the palette. Installed keeps older versions for rollback. Switch to another theme before removing the active version.

Choose Create theme to import an image, animated image or HTML. Drag to position the artwork or adjust automatic color matching. Save it and use Share to export JSON. Upload the file to a public GitHub repository you control and verify its link in the share panel. Recipients can paste the link or choose a local file in Import theme. See the [author and submission guide](../../themes/README_en.md).

**Current guide.** The Settings page, WebGUI, tray menus, role panel, selected-text action bar, and screenshot windows use the same theme choice.

## Customize the startup screen

In Settings → Interface theme → Theme Workshop → Startup screen, choose or drop a PNG, JPG, WebP or ICO file up to 9 MB. A transparent PNG preserves the silhouette. The editor fits the image onto a transparent 256 × 256 canvas without stretching it. Choose Orbit, Aurora, Pulse or Still and preview both PC startup and Remote connection.

- Save on this PC applies to the next Windows app launch or desktop remote session. Your choice survives theme changes and stays out of theme exports.
- Restore default icon keeps the effect. Select Use theme settings and save to restore both. Themes without a startup design use the Rabi icon and Orbit. System reduced motion pauses animation.
- To share artwork, set it separately under Create theme → Startup screen, then save and export the theme.

## Use it

Choose one option on the WebGUI **Settings** page:

- **Follow system**: RabiRoute follows the current light or dark appearance of the browser and Windows.
- **Light**: always use the light interface.
- **Dark**: always use the dark interface.
- **Add custom theme**: clone every parameter from the current theme, then edit its name, light/dark base, semantic colors, corner radius, surface opacity, and shadow. Page, card, and input surfaces must match the selected base mode. **Save and apply** makes it active immediately and keeps it as a selectable theme.

Built-in choices are persisted by the page save action. A custom theme is persisted directly by **Save and apply**. The current WebGUI changes immediately. The tray changes on its next settings refresh, usually within ten seconds, and also reads the saved choice on restart.

## Page layout and motion

The role and computer switcher sits at the top of the sidebar. Navigation groups separate the current role, local services and system settings. Page titles, and refresh actions belong to the content area and scroll with it; there is no fixed application top bar. On narrow screens, use the navigation button beside the title to open the sidebar.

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
