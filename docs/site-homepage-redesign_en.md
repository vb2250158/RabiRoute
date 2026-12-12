English | [简体中文](site-homepage-redesign.md)

# Maintaining the RabiRoute website

The [website](https://rabiroute.cottongame.com/) shows what RabiRoute can do, what it connects and how to set it up, and links to Windows and Android downloads. The landing page source is in [`site/`](../site/).

## Homepage structure

| Section | Anchor | Content |
| --- | --- | --- |
| Hero | — | Slogan, introduction, download actions and the hero artwork |
| Compatible agent endpoints | — | A looping strip of every adapter in the release data |
| What it does | `#uses` | Four interactive scenario demos |
| What it connects | `#connect` | The net of message endpoints, Agent endpoints and devices, plus a Message services page capture |
| Setup | `#setup` | Four configuration steps |
| Why | — | Self-hosting, open source, devices, open API |
| Download | `#download` | Windows and Android downloads |
| Community | `#community` | QQ group QR code |

The styles follow the RibiWebGUI theme layering: [`site.css`](../site/site.css) goes from a foundation layer (type, geometry, motion) to theme tokens, components and responsive rules, and components only reference `--rr-*` semantic variables. The scripts are [`site.js`](../site/site.js) (language, demos, the net, downloads, navigation), [`motion.js`](../site/motion.js) (scroll reveal, pointer spotlight, tab indicator) and [`hero-motion.js`](../site/hero-motion.js) (hero motion). Copy lives in [`i18n.js`](../site/i18n.js), one entry each for Simplified Chinese, English and Japanese.

The hero headline has a separate size cap per language so the first line never wraps. After changing the copy, check it at both desktop and phone widths.

## What it does

| Scenario | Steps shown |
| --- | --- |
| Phone to multiple PCs | Two phone chats send messages to Codex on the work PC and DSH on the home PC. Each reply returns to its own chat. |
| Continue from another PC | Open the existing work PC session from the computer at hand, read its history, and type a follow-up. |
| Agent to agent | Codex hands a review to an existing DSH session, and DSH sends the result back to the original task. |
| Build a workflow | Add a change list to the Workbench canvas, generate release notes with a text node, and preview the draft. |

The demo draws the phone and the computers as devices, with RabiRoute on the link between them. During playback the four phases above it (you send, RabiRoute processes, the agent works, the reply comes back) light up, and an agent bubble shows a typing indicator until its reply arrives. The first conversation demo loops while visible and holds the full replies at the end of each round. It pauses out of view or in a background tab and resumes on return, and visitors can pause and resume it manually. On narrow screens the chats stack vertically. Reduced-motion mode displays the complete conversation. All demos use sample content and link to the relevant guides.

## What it connects

The net is an SVG drawn by [`site.js`](../site/site.js) from the release data, and it shows the topology of the actual feature: three computers and one phone on the inside, every device linked directly to the others with no central node. Each computer carries its own message services (outer left fan) and Agent services (outer right fan); the phone is only a client that connects, with no message adapter. Which service sits on which computer is illustrative; the routes decide that in practice.

Three cross-device transfers play in turn, each one going over, being handled and coming back: a message service delivers a message to an Agent on another computer; an Agent hands a task to an Agent on another computer; an Agent operates another computer directly. Every step gives feedback. A node flashes larger with an expanding ring when it sends or receives, and the node that receives a message grows and stays enlarged with an orbiting ring while it works. The moving message chip carries the icon of the endpoint it comes from (a message endpoint, an Agent endpoint or a device); it pops up above its origin and rests there so it can be read, slides along the link and is absorbed into the node on arrival. In the linked view below, the window that receives a message lifts and glows while the other dims, bubbles pop in with a ring of light, the agent shows a typing indicator before it replies, and a dot travels along the link between the two windows. Hovering or selecting a node shows what it can do (name, receive and reply, host, session behavior, maturity and capabilities). Narrow screens switch to a portrait layout.

Node positions come from the data alone: message endpoints and Agent endpoints follow the release data order and take turns across the three computers, where they settle into irregular clusters with fixed offsets. An endpoint keeps the same position every time, and the layout stays the same across page reloads and language switches. Devices are illustrative, do not come from data and are not laid out as a rectangle; device nodes show an icon only, with no operating system text, and the icon sources are listed in [`SOURCES.md`](../site/media/brands/SOURCES.md).

The Message services page capture comes from [`assets/readme-preview/`](../assets/readme-preview/), one image per language, and `site.js` switches it with the language. After the interface changes, capture the three images again.

## Data and icons

[`agents-data.js`](../site/agents-data.js) supplies both the message endpoint and Agent lists. Release membership comes from the desktop plugin profile at the published tag. To regenerate, run this command from the repository root.

```powershell
node site/generate-agent-data.mjs
```

The script also writes [`brand-assets.js`](../site/brand-assets.js). The page imports only that module and keeps no icon list in code. After adding an Agent endpoint or a message endpoint, rerun the script; no page code changes are needed:

- **Agent icons**: `web/assets/<adapter type>.(svg|png|jpg|jpeg|webp)` inside the plug-in directory is picked up automatically, and adapters ending in `-cli` or `-bot` reuse the artwork without that suffix. Artwork kept outside the plug-in directory is listed in [`agent-logos.json`](../site/media/brands/agent-logos.json). Without an icon, a node shows the first letter.
- **Message endpoint icons**: put `<endpoint type>.svg` in [`site/media/brands/endpoints/`](../site/media/brands/endpoints/). Endpoints that are not third-party brands are listed under `neutral` in [`endpoints.json`](../site/media/brands/endpoints/endpoints.json) and use a neutral glyph. Without an icon, a node shows `fallback.svg`.
- **Message endpoint copy**: localized names and descriptions live in `messageSourceCopy` in `i18n.js`; without an entry, the page uses the name and description from the plug-in manifest.
- **Icon sources and licences**: see [`SOURCES.md`](../site/media/brands/SOURCES.md).

The script lists adapters and endpoints that have no icon. Add `--source HEAD` to pin the input to the committed state, or `--release v0.15.175` with the appropriate tag to pin it to a published version. If GitHub is unavailable, it reuses the published tag recorded in the existing generated data.

The Windows download links use the published GitHub release for the installer, portable archive, and checksums. Android uses a separate release tag. Before updating an installed development build, check the application ID, signing certificate, and version code against the installed package to confirm an in-place upgrade can preserve app data.

## Setup

The four steps are install and open, enable a message endpoint, pick the agent and its session, and send a delivery test. Entry names match the current WebGUI, and each step links to its guide. When a WebGUI page is renamed, update this copy.

## Community

The Community link jumps to the join section. The website bundles the same [QQ group QR image](../assets/rabiroute-community-qq-qr.png) as the README. [`site.js`](../site/site.js) also imports that image explicitly, because the dev preview does not resolve page-relative paths that point at the repository root. Visitors can scan it or search by group ID, and clicking it opens the full-size image.

## Preview and deployment

```powershell
node node_modules/vite/bin/vite.js --config site/vite.config.ts --host 127.0.0.1 --port 4180
```

Check all three languages, scenario selection and playback, the four phases lighting up, the nodes, hints, three transfers and linked view of the net, the Message services page capture, the narrow layout with its navigation menu, and download links. Enable reduced motion and confirm that the hero keeps the still image, the demos show the complete conversation and the signals on the net stop.

On relevant pushes to `main`, the [Pages workflow](../.github/workflows/pages.yml) builds and uploads the website before a separate job deploys it. After deployment, check the public homepage, the assets it actually loads, and the download links.
