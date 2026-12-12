# Agent brand artwork

Every adapter listed in the "Agent adapters" section shows one brand mark. The marks are used only to state which products RabiRoute is compatible with. The trademarks and artwork belong to their respective owners; RabiRoute claims no ownership of them.

The artwork comes from three places, listed separately below so the origin of each file stays traceable.

## 1. Official brand packages

Taken directly from the product's own brand resources, because these are the official marks rather than a re-export of a plug-in file.

| Agent | Source |
| --- | --- |
| Cursor CLI | [Cursor brand kit](https://cursor.com/brand), `General Logos/Cube/SVG/CUBE_2D_DARK.svg` |
| OpenCode | [OpenCode brand resources](https://opencode.ai/brand), `opencode-logo-transparent-dark.svg` |
| Gemini CLI | [Gemini CLI website favicon](https://geminicli.com/favicon.ico), the original 48 px bitmap saved as PNG |

## 2. Artwork bundled with the Agent plug-ins

These are the plug-ins' own `web/assets/` files. The plug-in pages already ship the same files, so the origin and the licence notice travel with the plug-in (see `web/assets/SOURCES.md` in each plug-in). The site imports them directly instead of copying them, so a plug-in update is reflected on the site.

| Adapter type | Brand mark file |
| --- | --- |
| `aider` | `src/plugins/io.rabiroute.agent.aider/web/assets/aider.svg` |
| `amp` | `src/plugins/io.rabiroute.agent.amp/web/assets/amp.svg` |
| `antigravity` | `src/plugins/io.rabiroute.agent.antigravity/web/assets/antigravity.png` |
| `antigravity-cli` | `src/plugins/io.rabiroute.agent.antigravity/web/assets/antigravity.png` (the `antigravity-cli` plug-in bundles no icon, so it reuses the Antigravity artwork) |
| `astrbot` | `src/plugins/io.rabiroute.agent.astrbot/web/assets/astrbot.svg` |
| `claude-code` | `src/plugins/io.rabiroute.agent.claude-code/web/assets/claude-code.svg` |
| `cline` | `src/plugins/io.rabiroute.agent.cline/web/assets/cline.svg` |
| `codebuddy` | `src/plugins/io.rabiroute.agent.codebuddy/web/assets/codebuddy.svg` |
| `codex` | `src/plugins/io.rabiroute.agent.codex/web/assets/codex.png` |
| `copilot-cli` | `src/plugins/io.rabiroute.agent.copilot-cli/web/assets/copilot.svg` |
| `crush` | `src/plugins/io.rabiroute.agent.crush/web/assets/crush.svg` |
| `goose` | `src/plugins/io.rabiroute.agent.goose/web/assets/goose.svg` |
| `grok-bot` | `src/plugins/io.rabiroute.agent.grok-bot/web/assets/grok.jpg` |
| `iflow` | `src/plugins/io.rabiroute.agent.iflow/web/assets/iflow.svg` |
| `kilo-code` | `src/plugins/io.rabiroute.agent.kilo-code/web/assets/kilo-code.svg` |
| `kimi-cli` | `src/plugins/io.rabiroute.agent.kimi-cli/web/assets/kimi-cli.svg` |
| `kiro` | `src/plugins/io.rabiroute.agent.kiro/web/assets/kiro.svg` |
| `openclaw` | `src/plugins/io.rabiroute.agent.openclaw/web/assets/openclaw.svg` |
| `openhands` | `src/plugins/io.rabiroute.agent.openhands/web/assets/openhands.svg` |
| `qoder` | `src/plugins/io.rabiroute.agent.qoder/web/assets/qoder.svg` |
| `qwen-code` | `src/plugins/io.rabiroute.agent.qwen-code/web/assets/qwen-code.svg` |
| `roo-code` | `src/plugins/io.rabiroute.agent.roo-code/web/assets/roo-code.svg` |
| `trae` | `src/plugins/io.rabiroute.agent.trae/web/assets/trae.svg` |
| `warp` | `src/plugins/io.rabiroute.agent.warp/web/assets/warp.svg` |
| `windsurf` | `src/plugins/io.rabiroute.agent.windsurf/web/assets/windsurf.svg` |
| `workbuddy` | `src/plugins/io.rabiroute.agent.workbuddy/web/assets/workbuddy.png` |
| `zed` | `src/plugins/io.rabiroute.agent.zed/web/assets/zed.svg` |

## 3. Files kept in `site/media/brands/`

| File | Origin |
| --- | --- |
| `cursor.svg` | Cursor brand kit, see section 1 |
| `opencode.svg` | OpenCode brand resources, see section 1 |
| `gemini-cli.png` | Gemini CLI website favicon, see section 1 |
| `dsh.png` | The DeepSeek Harness plug-in artwork (`io.rabiroute.agent.dsh/web/assets/dsh.png`), re-exported at a size suited to the website |
| `marvis.png` | The Marvis plug-in artwork (`io.rabiroute.agent.marvis/web/assets/marvis.ico`), re-exported as PNG because the ICO source scales poorly in browsers |
| `device-agent.png` | RabiRoute's own mark: the repository's `assets/rabiroute-icon.png` (1254×1254, transparent) scaled down to 256×256. `device-agent` is RabiRoute's own device-side adapter, not a third-party brand, so it gets the RabiRoute mark rather than a borrowed logo |

The original assets have source notices in each plug-in. These marks identify compatible products and belong to their respective owners.

## 4. 消息端图标（`site/media/brands/endpoints/`）

消息端卡片和兼容区使用这些图标。有品牌的消息端用品牌图形和官方主色；Webhook、定时任务、邮件、短信、IRC、穿戴设备、RabiLink 和 RabiSpeech 不是第三方品牌，用与产品内相同的通用图形。`fallback.svg` 用于还没有登记图标的消息端。

图形来自 [Iconify](https://iconify.design/) 收录的以下开源图标集，下载后去掉固定尺寸并写入颜色：

| 图标集 | 许可 | 来源 |
| --- | --- | --- |
| Simple Icons | CC0-1.0 | [simple-icons](https://github.com/simple-icons/simple-icons) |
| TDesign Icons | MIT | [tdesign-icons](https://github.com/Tencent/tdesign-icons) |
| IconPark | Apache-2.0 | [IconPark](https://github.com/bytedance/IconPark) |
| Ant Design Icons | MIT | [ant-design-icons](https://github.com/ant-design/ant-design-icons) |
| Material Design Icons | Apache-2.0 | [materialdesignicons](https://github.com/mdi-icons/materialdesignicons) |

| 文件 | 消息端 | 图形 | 颜色 | 品牌说明 |
| --- | --- | --- | --- | --- |
| `napcat.svg`、`qqbot.svg` | QQ（NapCat / OneBot）、QQ 官方机器人 | Simple Icons `qq` | #1EBAFC | [QQ 品牌设计](https://qq.design/brand/BrandDesign/Logo) |
| `weixin.svg` | 微信机器人 | Simple Icons `wechat` | #07C160 | [微信品牌](https://wechat.design/brand/main-brand) |
| `wecom.svg` | 企业微信 | TDesign `logo-wecom` | #267EF0 | 企业微信官方主色 |
| `feishu.svg` | 飞书 | IconPark `lark` | #3370FF | 飞书官方主色 |
| `dingtalk.svg` | 钉钉 | Ant Design `dingtalk` | #0089FF | 钉钉官方主色 |
| `discord.svg` | Discord | Simple Icons `discord` | #5865F2 | [Discord branding](https://discord.com/branding) |
| `googlechat.svg` | Google Chat | Simple Icons `googlechat` | #34A853 | [Google Chat 帮助](https://support.google.com/chat/answer/9455386) |
| `line.svg` | LINE | Simple Icons `line` | #00C300 | [LINE logo](https://line.me/en/logo) |
| `matrix.svg` | Matrix | Simple Icons `matrix` | #000000 | [matrix.org](https://matrix.org) |
| `mattermost.svg` | Mattermost | Simple Icons `mattermost` | #0058CC | [Mattermost brand](https://www.mattermost.org/brand-guidelines/) |
| `signal.svg` | Signal | Simple Icons `signal` | #3B45FD | [Signal brand](https://signal.org/brand) |
| `slack.svg` | Slack | Simple Icons `slack` | #4A154B | [Slack brand](https://slack.com/brand-guidelines) |
| `teams.svg` | Microsoft Teams | Material Design Icons `microsoft-teams` | #5059C9 | Microsoft Teams 官方主色 |
| `telegram.svg` | Telegram | Simple Icons `telegram` | #26A5E4 | [telegram.org](https://telegram.org/tour/screenshots) |
| `whatsapp.svg` | WhatsApp | Simple Icons `whatsapp` | #25D366 | [WhatsApp brand](https://about.meta.com/brand/resources/whatsapp/whatsapp-brand) |
| `zulip.svg` | Zulip | Simple Icons `zulip` | #6492FE | [Zulip logo](https://github.com/zulip/zulip/blob/df9e40491dc77b658d943cff36a816d46e32ce1b/static/images/logo/zulip-org-logo.svg) |
| `xiaomi-home.svg` | 米家 | Simple Icons `xiaomi` | #FF6900 | [mi.com](https://www.mi.com/global) |
| `rabilink.svg`、`speech.svg`、`webhook.svg`、`heartbeat.svg`、`email.svg`、`sms.svg`、`irc.svg`、`wearable-companion.svg`、`fallback.svg` | RabiLink、语音、Webhook、定时任务、邮件、短信、IRC、穿戴健康事件、未登记图标的消息端 | Material Design Icons | #43D4D7 | 通用图形，不是品牌标识 |

这些图形只用于说明 RabiRoute 兼容哪些平台，商标和图形归各自所有者所有。

## 5. 设备图标（`site/media/brands/devices/`）

「一张网」里的设备节点只放图标，不标操作系统文字。图形来自 [Iconify](https://iconify.design/)，下载后去掉固定尺寸；手机图标写入颜色。

| 文件 | 设备 | 图形 | 颜色 | 许可 |
| --- | --- | --- | --- | --- |
| `windows.svg` | 办公电脑 | SVG Logos `microsoft-windows-icon` | 原色 | CC0-1.0 |
| `macos.svg` | 家里电脑 | SVG Logos `apple` | 原色 | CC0-1.0 |
| `linux.svg` | 工作站 | SVG Logos `tux` | 原色 | CC0-1.0 |
| `phone.svg` | 手机 | Fluent UI System Icons `phone-24-filled` | #16202E | MIT |

图标集：[SVG Logos](https://github.com/gilbarbara/logos)、[Fluent UI System Icons](https://github.com/microsoft/fluentui-system-icons)。系统图标只用于说明 RabiRoute 支持的电脑系统，商标归各自所有者所有。

## How icons follow the data

`site/generate-agent-data.mjs` rewrites `site/brand-assets.js` on every run, and the page imports only that module:

- Agent endpoints: by default `web/assets/<adapter type>.(svg|png|jpg|jpeg|webp)` inside the plug-in directory, with adapters ending in `-cli` or `-bot` reusing the artwork without that suffix. Exceptions are listed in `site/media/brands/agent-logos.json`.
- Message endpoints: `site/media/brands/endpoints/<endpoint type>.svg`. Endpoints that are not third-party brands are listed under `neutral` in `endpoints.json`.
- An agent without an icon shows its first letter; a message endpoint without an icon shows `fallback.svg`.
