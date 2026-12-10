简体中文 | [English](README_en.md)

# RabiLink 移动端

这里是 RabiLink 的统一移动端工程候选。会话列表、设置入口、聊天正文和提问交互在 `shared/` 开发，两端把同一份文件打进安装包。平台宿主负责应用启动、凭据、本机持久化、媒体和系统权限。

| 目录 | 用途 |
| --- | --- |
| [`shared/`](shared/resources/web/) | 共用会话列表、搜索、消息输入、时间分组、送达状态显示和 Agent 提问卡片。 |
| [`android/`](android/README.md) | Android 手机应用，以及随 APK 构建的眼镜配套应用。Gradle 入口在此目录。 |
| [`ios/`](ios/README.md) | iOS 原生应用、资源和 Xcode 工程。 |

Android 保留完整 APK 的眼镜配套应用、录音、语音通话、附件、设备健康与配置能力。iOS 候选已接入会话目录、文字收发、提问回答、消息回执、附件收发与预览、会话内前台录音和前台定位。通话、后台采集与转写、健康和眼镜接入仍需补齐 iOS 实现。

Android 在原提问卡片显示回答的送达状态。发送失败时，可以在卡片内检查并重试原队列中的回答。送达待确认的回答继续等待原回执。

共用时间规则用 `node --test apps/rabi-mobile/shared/tests/chat-timeline.test.mjs` 验证。双端构建、Android 覆盖安装、功能对照和 iOS 真机验收通过后，切换仓库入口并撤掉旧项目路径。
