English | [简体中文](site-homepage-redesign.md)

# Maintaining the RabiRoute website

The [website](https://rabiroute.cottongame.com/) introduces common RabiRoute tasks, lists compatible Agent clients, and links to Windows and Android downloads. The landing page source is in [`site/`](../site/).

## Homepage demos

| Scenario | Steps shown |
| --- | --- |
| Continue on your phone | Send a message from your phone, hand it to the original Codex chat, then receive the reply on your phone. |
| Check progress from another device | Select the office PC, open the original chat, and read the latest progress. |
| Turn steps into a workflow | Add a change list to the Workbench canvas, generate release notes with a text node, and preview the draft. |

Each scenario opens with all steps visible. Switch scenarios with the mouse or keyboard. The play control highlights each step in order and supports pausing and replaying. The demos use examples and link to guides for the actual tasks.

The hero first shows a still image. When motion is enabled, a WebP animation plays for about 4.5 seconds after the hero comes into view, then returns to the still image. Scrolling away, hiding the browser tab, or enabling reduced motion restores the still image. The same image is used for link previews. See [`hero-motion.js`](../site/hero-motion.js) and [`vite.config.ts`](../site/vite.config.ts).

## Compatibility and downloads

[`agents-data.js`](../site/agents-data.js) supplies the compatibility list and counts. To regenerate it, run this command from the repository root.

```powershell
node site/generate-agent-data.mjs --source HEAD
```

The generator uses the published GitHub Windows release tag to distinguish clients included in the release from clients on `main`. If GitHub is unavailable, it reuses the published tag recorded in the existing generated data. To pin the output to a specific published version, add `--release v0.15.175` and substitute the appropriate tag.

The Windows download links use the published GitHub release for the installer, portable archive, and checksums. Android uses a separate release tag. Before updating an installed development build, check the application ID, signing certificate, and version code against the installed package to confirm an in-place upgrade can preserve app data.

## Preview and deployment

```powershell
node node_modules/vite/bin/vite.js --config site/vite.config.ts --host 127.0.0.1 --port 4180
```

Check all three languages, compatibility list expansion and filters, scenario selection and playback, the narrow layout, and download links. Enable reduced motion and confirm that the hero keeps the still image visible.

On relevant pushes to `main`, the [Pages workflow](../.github/workflows/pages.yml) builds and uploads the website before a separate job deploys it. After deployment, check the public homepage, the assets it actually loads, and the download links.
