简体中文 | [English](README_en.md)

# RabiLink iOS

面向 iOS 16 或更高版本。底部有「消息」「Agent 服务」「设置」三个标签。会话按来源电脑和路由汇总，支持文字收发和回答 Agent 提问。

打开「设置 → 模型服务 → 添加 API 模型」，选择 Chat Completions、Responses 或 Anthropic Messages，填写完整的 HTTPS 接口地址、模型 ID 和 API Key，点「保存到手机」。点「试用」后，iPhone 会直接把问题发给模型供应商。电脑关机后仍能使用，供应商可能按用量收费。

也可以点「从电脑导入」，从在线电脑选一个文本模型。iOS 只读取公开配置，核对地址后请在手机上填写 API Key。密钥保存在这台 iPhone 的钥匙串里。更改地址或协议时需重新输入密钥。移除手机上的服务会一并删除本机密钥，电脑上的配置保持不变。

Android 和 iOS 从同一份源码打包会话列表、聊天正文、时间分组和 Agent 提问。iOS 通过钥匙串保存令牌，按连接保存草稿、消息、回应与待发队列。文字发送绑定原电脑、路由和消息 ID，再核对原送达回执。[共用界面](../shared/resources/web/) · [Relay 接口](../../../docs/rabilink-relay-server.md)

启动时可先进入设置，消息列表会在本机读取完成后自动显示，离线也可恢复。若手机暂时无法读取消息，可点「重新读取本机消息」。切换连接后显示该连接自己的消息和待发队列。

使用支持回执事件的 Relay 时，发送状态随回执变化更新。重连后会补查仍待确认的消息。在升级前发送的消息，可在「消息」页点「刷新会话」核对。

从底部「Agent 服务」选择在线电脑，可查看该电脑的 Agent 会话和用量。缓存目录先显示电脑名称，打开前核对当前连接及电脑实例。切换连接后，返回电脑列表重新选择。此入口需要支持设备 ID 与 GUID 核对的 RabiLink Relay。

在会话输入框旁点「附件」，从系统文件选择器添加一个不超过 64 MiB 的文件，选填说明后点「发送」。文件和原会话一起进入待发队列。重连后会继续上传，上传成功后沿原消息 ID 核对送达。收到的文件可用系统预览打开。[Apple 文件预览接口](https://developer.apple.com/documentation/swiftui/view/quicklookpreview(_:))

点「录音」可查看本会话的录音。第一次开始录音时，系统会请求麦克风权限。停止后可以预览，点「添加」放入当前草稿，再点「发送」。录音仅在前台进行，切到后台或被系统打断时会结束并保留已录内容。iOS 候选仍待 Xcode 构建和真机验收，语音通话、后台采集与转写、健康和 Rokid 接入待迁移。

## 在打包 Mac 上构建

保留同级 `shared/`，在 `apps/rabi-mobile/ios/` 目录运行以下命令。Xcode 会把共享界面随应用打包。

```sh
xcodebuild -project RabiLinkPhone.xcodeproj -scheme RabiLinkPhone \
  -configuration Release -destination 'generic/platform=iOS' \
  -derivedDataPath build/DerivedData CODE_SIGNING_ALLOWED=NO build
open RabiLinkPhone.xcodeproj
```

首条命令验证真机 SDK 的 Release 编译。需要签名归档时，在 Xcode 选择 `RabiLinkPhone` target，在 **Signing & Capabilities** 选用 RabiLink 的 Apple Developer Team 并核对 Bundle ID `com.rabiroute.ios.phone`。选择 `RabiLinkPhone` Scheme 和通用 iOS 真机目标，再执行 **Product → Archive**。使用打包机上的签名身份。[Apple 打包指引](https://developer.apple.com/documentation/xcode/preparing-your-app-for-distribution)

## 真机检查

在「设置 → 连接与电脑」用测试 Relay 账号登录。验证角色目录和同名跨电脑会话，再打开一个没有历史记录的会话发送文字。断网录入草稿并发送文件，恢复网络后核对每条原消息只入队一次，且文件可在原电脑读取。检查附件取消、无说明发送、文件过大与系统预览。录音需覆盖权限拒绝、停止、取消、锁屏或来电中断、返回会话后预览、离线发送和删除。检查 Agent 提问的选项、自填和跳过。切换清透青和夜幕青检查聊天与提问卡。授予定位权限后，在应用前台核对定位结果。
