简体中文 | [English](site-homepage-redesign_en.md)

# RabiRoute 官网维护

[官网](https://rabiroute.cottongame.com/)展示 RabiRoute 能做什么、能连什么、怎么配置，并提供 Windows 和 Android 下载。首页源码位于 [`site/`](../site/)。

## 首页结构

| 区块 | 锚点 | 内容 |
| --- | --- | --- |
| 首屏 | `#windows-download` | 品牌语、正式版本、安装包、便携包、Android 和安装指南 |
| 支持数量 | `#agents` | 可暂停的徽标循环带，点击数量进入目录 |
| 场景演示 | `#uses`、`#scenarios` | 四个场景的交互演示 |
| 支持列表 | `#connect`、`#message-endpoints` | 搜索 Agent 或消息端，查看适配详情和设备连接图 |
| 快速开始 | `#setup` | 首次投递测试和可放大的消息服务截图 |
| 为什么 | — | 自托管、开源、跨设备、开放接口 |
| 下载 | `#download` | Windows 与 Android 下载 |
| 社区 | `#community` | QQ 群入群二维码 |

样式按 RibiWebGUI 的主题分层组织：[`site.css`](../site/site.css) 依次是基础层（字体、几何、动效）、主题变量、组件和响应式，组件只引用 `--rr-*` 语义变量。脚本分为 [`site.js`](../site/site.js)（语言、演示、一张网、下载、导航）、[`motion.js`](../site/motion.js)（滚动显现、指针高光、标签指示器）和 [`hero-motion.js`](../site/hero-motion.js)（首屏动效）。文案在 [`i18n.js`](../site/i18n.js)，简中、英文、日文各一份。

首屏标题的字号按三语文案分别设上限，保证第一行不折行。改文案后在桌面和手机宽度下各看一次。

默认日景采用 [Rabi 与纸飞机](../site/media/rabi-day.webp)，构建时同时生成分享图 `hero.webp`。顶栏月亮按钮切到原夜景，太阳按钮切回日景。主题与语言分别保存在浏览器的 `rabiroute-theme` 和 `rabiroute-lang` 中。夜景动画仅在夜间主题可见且允许动态效果时加载。

## 能做什么

| 场景 | 访客看到的步骤 |
| --- | --- |
| 手机聊多台电脑 | 手机上的两条聊天分别投给办公电脑的 Codex 和家里电脑的 DSH，分别收到回复。 |
| 电脑接着聊 | 用手边的电脑打开办公电脑的原会话，读取已有消息后直接输入下一句。 |
| Agent 之间接力 | Codex 将一项核对工作交给已有 DSH 会话，DSH 主动把结果发回原任务。 |
| 把步骤串成流程 | 在工作台放入修改清单，由文本节点生成发布说明，预览草稿。 |

演示把手机和电脑画成设备外形，RabiRoute 在两者之间的连线上。播放时上方的四个阶段（你发消息、RabiRoute 处理、Agent 执行、回复回到聊天）跟着点亮；Agent 还没回复时，气泡里显示正在输入。首个对话演示进入视口后循环播放，每轮会停留片刻显示完整回复；移出视口或切到后台会暂停，回到演示时继续，也可以手动暂停和继续。窄屏下对话改为上下排列。启用「减少动态效果」时直接显示完整对话。演示使用示例内容，链接通往操作指南。

## 能连什么

[适配目录](../site/directory.js)与连接图共用发布数据。可用三种语言的名称、类型、宿主搜索，点开条目查看所需应用、会话续接、成熟度与指定版本的收录情况。没有匹配项时可清空搜索。适配器数量包含实验支持和人工接力，实际能力以详情为准。`#agents` 和 `#message-endpoints` 分别选中 Agent 与消息端。

「一张网」是 [`site.js`](../site/site.js) 用发布数据画的 SVG，画的是实际功能的拓扑：里层是三台电脑和一个手机，设备两两直连，没有中心节点。每台电脑外面挂它自己的消息服务（外侧左扇）和 Agent 服务（外侧右扇）；手机只是连进来的客户端，没有消息适配器。哪个服务挂在哪台电脑上是示意，实际由路由决定。

网里交替播放三种跨设备传递，每种都是「过去 → 对方处理 → 回来」：消息服务把消息送到另一台电脑上的 Agent；Agent 把任务交给另一台电脑上的 Agent；Agent 直接操作另一台电脑。传递的每一步都有反馈。发出和收回时，节点放大一下再弹回并扩散一圈光环；收到消息的节点放大并保持，执行期间环绕一圈。移动的消息标签带上发出它的那个端的图标（消息端、Agent 端或设备），先在起点上方弹出并停一下，让人看清写了什么，再沿连线滑过去，到达时收进节点。下方的联动画面里，收到消息的窗口抬起并发光，另一边暗下去；气泡弹入时带一圈光，Agent 回复前显示正在输入，两个窗口之间有一个光点沿连线移动。悬停或点开节点会显示它能做什么（名称、接收与回发、宿主、会话续接、成熟度和能力）。窄屏改用竖版布局。启用「减少动态效果」时不播放传递。

节点位置只由数据决定：消息端和 Agent 端按发布数据的顺序轮流挂到三台电脑上，落位时带固定偏移，排成不规则的簇。同一个端每次都在同一位置，页面刷新或切换语言时布局不变。设备是示意，不来自数据，不排成矩形；设备节点只放图标，不标操作系统文字，图标来源见 [`SOURCES.md`](../site/media/brands/SOURCES.md)。

消息服务页面截图使用 [`assets/readme-preview/`](../assets/readme-preview/) 里按语言拍摄的当前版本截图，由 `site.js` 按语言切换。更新界面后需要重新拍摄并替换这三张图。

## 数据与图标

[`agents-data.js`](../site/agents-data.js) 提供消息端与 Agent 清单，发布状态由桌面插件清单与正式发行标签生成。更新时从仓库根目录运行：

```powershell
node site/generate-agent-data.mjs
```

脚本同时写出 [`brand-assets.js`](../site/brand-assets.js)，页面只导入这个模块，不在代码里维护图标名单。新增 Agent 端或消息端后重新运行脚本即可，页面代码不用改：

- **Agent 端图标**：插件目录里的 `web/assets/<适配器类型>.(svg|png|jpg|jpeg|webp)` 自动识别，带 `-cli`、`-bot` 后缀的适配器沿用去掉后缀的图形。不在插件目录里的图形登记在 [`agent-logos.json`](../site/media/brands/agent-logos.json)。没有图标时显示首字母。
- **消息端图标**：把 `<消息端类型>.svg` 放进 [`site/media/brands/endpoints/`](../site/media/brands/endpoints/)。不是第三方品牌的入口登记在 [`endpoints.json`](../site/media/brands/endpoints/endpoints.json) 的 `neutral` 里，用通用图形。没有图标时显示 `fallback.svg`。
- **消息端文案**：三语名称和说明在 `i18n.js` 的 `messageSourceCopy`；不补则用插件清单里的名称和说明。
- **图标来源与许可**：见 [`SOURCES.md`](../site/media/brands/SOURCES.md)。

脚本会列出没有图标的适配器和消息端。需要固定到已提交状态时加 `--source HEAD`；需要固定到已发布的指定版本时加 `--release v0.15.175`，并换成当次对应标签。GitHub 暂不可用时，沿用上次生成内容中的正式标签。

Windows 下载区从 GitHub 正式发行版取得安装包、便携包和校验文件。Android 下载指向独立的正式发行标签。开发 APK 覆盖安装前应对照已安装包的应用 ID、签名和版本代码，确认可以原位更新并保留应用数据。

## 怎么配置

安装并打开 RabiRoute，选择本机角色，绑定已有的 Codex Desktop 任务，再到通道检查发出投递测试。原会话收到同一测试编号即成功。首次测试无需登录聊天平台。接入真实聊天时，再参考[消息端指南](user-guide/routes-and-adapters.md)。

## 社区入口

官网顶部的「社区」跳到入群区块。页面通过构建直接使用 README 同一张 [QQ 群二维码](../assets/rabiroute-community-qq-qr.png)。[`site.js`](../site/site.js) 同时显式引入这张图，开发预览不处理页面里指向仓库根目录的相对路径，靠这次引入才能显示。可扫描或按群号搜索，点击二维码可打开原图。

## 预览与发布

```powershell
node node_modules/vite/bin/vite.js --config site/vite.config.ts --host 127.0.0.1 --port 4180
```

预览时检查三种语言、场景切换和播放、四个阶段的点亮、一张网的节点、提示、三种传递和联动画面、消息服务页面截图、窄屏布局与导航菜单及下载链接。启用「减少动态效果」后，确认首屏继续显示静态图、演示直接显示完整对话、网线上的信号停止。

[Pages 工作流](../.github/workflows/pages.yml)在变更推送到 `main` 后构建并发布[镜像](https://vb2250158.github.io/RabiRoute/)。[正式域名](https://rabiroute.cottongame.com/)由 Caddy 独立提供静态文件。发布时保留可恢复版本，先校验新资源，再切换分享图和首页。分别回读两站首页、脚本、样式和下载链接，检查两种主题、目录搜索与详情、窄屏菜单和减少动态效果。
