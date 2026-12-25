简体中文 | [English](README_en.md)

# RabiLink iOS

面向 iOS 16 或更高版本。构建 33 首次打开时显示登录页。输入账号和密码，账号有多个可用应用时再选一个。验证通过后可使用「首页」「消息」「Agent」「设置」。

默认连接 `https://rabiroute.cottongame.com`。点「服务器设置」可改用自己的 HTTPS 地址，点「恢复默认」可切回官方服务器。登录成功后保留所选地址。更换地址后请重新填写密码。

点首页头像或进入「设置 → 连接与电脑」。选择「断开连接」可离线查看本机消息，选择「退出登录」会返回登录页并移除登录凭据。要切换账号或服务器，请先退出。旧版连接会先核对应用和账号归属，服务器拒绝当前登录后会要求重新登录。

会话按来源电脑和路由汇总，支持文字收发和回答 Agent 提问。

在「设置 → 模型服务」里添加 MiniMax 或其他 API，也可以从在线电脑导入文本 API 的公开配置，再在手机填写密钥。每条服务可提供多个模型。进入「模型库」按用途筛选，点「试用」就能直接请求供应商。电脑关机后仍可用，供应商可能按用量收费。

「Codex 登录文件」通过系统文件选择器导入自己的 Codex 或 DSH 登录。访问凭据保存在此 iPhone 的钥匙串里，过期后需重新导入。删除服务会一并移除本机凭据，电脑上的配置保持不变。[查看添加服务、管理模型和登录文件的步骤](../README.md)

Android 和 iOS 从同一份源码打包会话列表、聊天正文、时间分组和 Agent 提问。iOS 通过钥匙串保存令牌，按连接保存草稿、消息、回应与待发队列。文字发送绑定原电脑、路由和消息 ID，再核对原送达回执。[共用界面](../shared/resources/web/) · [Relay 接口](../../../docs/rabilink-relay-server.md)

已登录时可先进入设置，消息列表会在本机读取完成后自动显示，离线也可恢复。若手机暂时无法读取消息，可点「重新读取本机消息」。切换连接后显示该连接自己的消息和待发队列。

使用支持回执事件的 Relay 时，发送状态随回执变化更新。重连后会补查仍待确认的消息。在升级前发送的消息，可在「消息」页点「刷新会话」核对。

## 在手机上使用电脑 Agent

从底部「Agent」选择在线电脑。缓存目录先显示电脑名称，打开前核对当前连接及电脑实例。切换连接后，返回电脑列表重新选择。此入口需要支持设备 ID 与 GUID 核对的 RabiLink Relay。

会话、Agent 列表和用量都在原生界面打开，只请求当前电脑的数据。可在已加载的会话里搜索标题、Agent 或项目，点「加载更多会话」继续查找。用量按今天、近 7 天或近 30 天查看。切换范围时，30 秒内可复用同一电脑、日期和时区的统计，点刷新可立即更新。管理插件或跨电脑配置时，手动打开「高级网页版」才会下载网页。

打开会话可直接阅读 Markdown。点「查看过程」展开支持该功能的会话进展。代码块和宽表格可左右滑动。查看更早的消息时按页读取。前台等待回复时，支持倒序读取的电脑优先返回最近几条记录。

从 iOS 0.1.9（构建 31）起，连接支持图片预览的电脑后，Codex 会话直接显示图片附件。点「查看过程」还可以看到 Codex 查看过的图片。构建 32 按原比例显示缩略图，每行最多三张，图片边缘直接显示圆角。轻点缩略图打开完整大图，双击放大或还原。加载失败时点「重试」单独读取该图。「图片已失效」表示电脑没有可用的图片。

选择「新建会话」后，可使用默认工作区或从已加载的会话中选择工作区。Codex 和 DSH 新建后进入会话，写好内容再发送。WorkBuddy 在点「新建并发送」时发送第一条消息。支持附件的电脑 Agent 可添加一个不超过 10 MiB 的文件。发送结果待确认时点「核对回执」，手机会核对原消息，不会自动重发。

## 在「消息」中发送文件和录音

在会话输入框旁点「附件」，从系统文件选择器添加一个不超过 64 MiB 的文件，选填说明后点「发送」。文件和原会话一起进入待发队列。重连后会继续上传，上传成功后沿原消息 ID 核对送达。收到的文件可用系统预览打开。[Apple 文件预览接口](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:))

点「录音」可查看本会话的录音。第一次开始录音时，系统会请求麦克风权限。停止后可以预览，点「添加」放入当前草稿，再点「发送」。录音仅在前台进行，切到后台或被系统打断时会结束并保留已录内容。iOS 候选仍待 iPhone 真机验收，语音通话、后台采集与转写、健康和 Rokid 接入待迁移。

## 在打包 Mac 上构建

保留同级 `shared/`，在 `apps/rabi-mobile/ios/` 目录运行以下命令。Xcode 会把共享界面随应用打包。

```sh
xcodebuild -project RabiLinkPhone.xcodeproj -scheme RabiLinkPhone \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
open RabiLinkPhone.xcodeproj
```

首条命令验证真机 SDK 的 Release 编译。需要签名归档时，在 Xcode 选择 `RabiLinkPhone` target，在 **Signing & Capabilities** 选用 RabiLink 的 Apple Developer Team 并核对 Bundle ID `com.rabiroute.ios.phone`。选择 `RabiLinkPhone` Scheme 和通用 iOS 真机目标，再执行 **Product → Archive**。使用打包机上的签名身份。[Apple 打包指引](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution)

在同一目录运行以下命令，可单独验证请求、分页、图片读取、Markdown 分块、进展、用量和回执。测试使用本地样例，不连接电脑服务。

```sh
swiftc -D PHONE_AGENT_CONTRACT_TEST RabiLinkPhone/RelayPhoneContract.swift \
  RabiLinkPhone/PhoneAgent{API,History,Delivery,Markdown,Tools}.swift \
  tests/phone-agent.swift -o /tmp/rabilink-phone-agent-tests
/tmp/rabilink-phone-agent-tests
```

## 真机检查

用测试电脑在慢网下打开 Agent 会话、列表和用量，检查默认路径只请求数据，手动打开「高级网页版」才下载页面。验证窄屏、两种外观、Markdown 表格与代码、进展折叠、上翻时收到新消息、切后台、恢复连接和切换电脑。模拟发送后断网，核对原 ID 且只收到一条消息。

用测试账号验证错误密码、应用选择、退出后重启、拒绝旧凭据和自定义服务器地址。验证角色目录和同名跨电脑会话，再打开一个没有历史记录的会话发送文字。断网录入草稿并发送文件，恢复网络后核对每条原消息只入队一次，且文件可在原电脑读取。检查附件取消、无说明发送、文件过大与系统预览。录音需覆盖权限拒绝、停止、取消、锁屏或来电中断、返回会话后预览、离线发送和删除。检查 Agent 提问的选项、自填和跳过。切换清透青和夜幕青检查聊天与提问卡。授予定位权限后，在应用前台核对定位结果。
