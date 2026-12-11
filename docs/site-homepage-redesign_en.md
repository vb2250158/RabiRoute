English | [简体中文](site-homepage-redesign.md)

# Maintaining the RabiRoute website

The [website](https://rabiroute.cottongame.com/) introduces common RabiRoute tasks, lists compatible Agent clients, and links to Windows and Android downloads. The landing page source is in [`site/`](../site/).

## Homepage demos

| Scenario | Steps shown |
| --- | --- |
| Phone to multiple PCs | Two phone chats send messages to Codex on the work PC and DSH on the home PC. Each reply returns to its own chat. |
| Continue from another PC | Open the existing work PC session from the computer at hand, read its history, and type a follow-up. |
| Agent to agent | Codex hands a review to an existing DSH session, and DSH sends the result back to the original task. |
| Build a workflow | Add a change list to the Workbench canvas, generate release notes with a text node, and preview the draft. |

The first conversation demo loops while visible and holds the full replies at the end of each round. It pauses out of view or in a background tab and resumes on return. Visitors can also pause and resume it manually. Matching chat bubbles and moving signals show delivery and replies in the three chat demos. Reduced-motion mode displays the complete conversation. All demos use sample content and link to the relevant guides.

The hero first shows a still image. When motion is enabled, a WebP animation plays for about 4.5 seconds after the hero comes into view, then returns to the still image. Scrolling away, hiding the browser tab, or enabling reduced motion restores the still image. The same image is used for link previews. See [`hero-motion.js`](../site/hero-motion.js) and [`vite.config.ts`](../site/vite.config.ts).

## Compatibility and downloads

[`agents-data.js`](../site/agents-data.js) supplies both the message input and Agent catalogs. Release membership comes from the desktop plugin profile at the published tag. The page groups chat apps separately from voice, devices and triggers. Localized descriptions are in [`i18n.js`](../site/i18n.js). To regenerate the catalog, run this command from the repository root.

```powershell
node site/generate-agent-data.mjs --source HEAD
```

The generator uses the published GitHub Windows release tag to distinguish clients included in the release from clients on `main`. If GitHub is unavailable, it reuses the published tag recorded in the existing generated data. To pin the output to a specific published version, add `--release v0.15.175` and substitute the appropriate tag.

The Windows download links use the published GitHub release for the installer, portable archive, and checksums. Android uses a separate release tag. Before updating an installed development build, check the application ID, signing certificate, and version code against the installed package to confirm an in-place upgrade can preserve app data.

## Community

The Community link jumps to the join section. The website bundles the same [QQ group QR image](../assets/rabiroute-community-qq-qr.png) as the README. Visitors can scan it or search by group ID, and clicking it opens the full-size image.

## Preview and deployment

```powershell
node node_modules/vite/bin/vite.js --config site/vite.config.ts --host 127.0.0.1 --port 4180
```

Check all three languages, compatibility list expansion and filters, scenario selection and playback, the narrow layout, and download links. Enable reduced motion and confirm that the hero keeps the still image visible.

On relevant pushes to `main`, the [Pages workflow](../.github/workflows/pages.yml) builds and uploads the website before a separate job deploys it. After deployment, check the public homepage, the assets it actually loads, and the download links.
