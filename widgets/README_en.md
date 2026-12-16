English · [简体中文](README.md)

# Make and share a desktop widget

Open **Settings → Desktop widgets** and choose the note in the catalog. You can also download [the note](pocket-note.json) and import it as a file. Preview its text and colors, then select **Add widget**. Find the new item in **Created & imported** and enable it. The note appears on the Windows computer running the tray.

## Start with an example

| Design | File | What to edit |
| --- | --- | --- |
| Clock | [still-time.json](still-time.json) | Time format, type size and alignment |
| Note | [pocket-note.json](pocket-note.json) | Text, width and accent |
| New Year countdown | [first-day.json](first-day.json) | Target date |
| Focused Agent activity | [quiet-agent.json](quiet-agent.json) | Content visibility and appearance of the built-in widget |

Create a photo frame from the templates or save a copy at a different size. Export a built-in design before applying a replacement if you want the option to restore it. Use the [theme workshop](../themes/README_en.md) for backgrounds and colors across the app.

## Share through GitHub

1. In **Share**, enter an author and version. Review the note, photo and name before making them public. Export the widget pack. It contains the design and content. Visibility, pins, click actions, devices and position remain local.
2. Upload the original JSON file to a public GitHub repository. Paste the HTTPS file page or raw file URL into the editor and copy the share link. The link includes a SHA-256 checksum of the current design.
3. The recipient pastes the link into **Import** and reviews the preview before saving. Personal widgets start disabled. Built-in designs update the corresponding widget. If verification fails, check the version, file and line endings and use a link for that exact file.

The [catalog](marketplace.json) checks file content, name, kind, author and version. Catalog maintainers can submit a JSON file with its listing. Use LF line endings and compute SHA-256 over the final file. Run this PowerShell command from the repository root to verify the example.

```powershell
(Get-FileHash -Algorithm SHA256 -LiteralPath ./widgets/pocket-note.json).Hash.ToLowerInvariant()
```

## Format and host state

- Packs use `rabiroute-widget-v1` and three numeric version components. The supported kinds are `clock`, `note`, `countdown`, `photo` and three built-in designs. Packs are data only. See the [shared format](../src/plugins/io.rabiroute.manager.desktop/src/widgetPackage.ts) for fields and ranges.
- Set `style.theme` to `follow`, `accent` or `custom` to follow the theme, fix only the accent or use independent colors. Opacity ranges from 50 to 100 and corner radius from 0 to 32. The editor resizes photos and embeds them in the file.
- Files can contain up to 420,000 bytes. The host stores up to 256 records and 8 MiB in `data/desktop/widget-library.json`. If another window saved changes, reload and review your edits. See [tray widgets](../desktop/tray-task-window/WIDGETS_en.md) for placement, click actions and notification behavior.
