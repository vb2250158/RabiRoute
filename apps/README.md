<!-- docs-language-switch -->
<div align="center">
<a href="./README_en.md">English</a> | 简体中文
</div>
<!-- /docs-language-switch -->

# 客户端应用

`apps/` 保存可以独立构建、验收和发布的 RabiRoute 客户端。应用可以使用 Manager、Relay 或共享 SDK，但不拥有 PC 端 Route、Persona、Agent 会话或 Action Gate 的最终状态。

| 目录 | 平台 | 职责 |
| --- | --- | --- |
| [`rabi-mobile-android/`](./rabi-mobile-android/README.md) | Android 手机 + Rokid 眼镜 | 会话列表与单聊、持续消息、远程配置、可穿戴健康入口，以及随手机构建的眼镜前端。 |
| [`rabi-mobile/`](./rabi-mobile/README.md) | Android 和 iOS | 统一移动端候选。两端共用会话列表、聊天正文和提问交互，由平台工程分别打包。 |
| [`rabilink-aiui/`](./rabilink-aiui/README.md) | Rokid AIUI | 眼镜前台 Agent 消息端、配置助手、AIX 打包和验收。宿主没有 SSE/WS/分块回调，因此为保证主动下行保留受控长等待；新原生主链优先使用 Android companion 事件流。 |
| [`bilibili-history-bridge/`](./bilibili-history-bridge/README.md) | Chrome | 一次安装后以浏览器登录态执行 Bilibili 历史只读长分页，把断点与聚合信号交给本机 Manager，并把逐条记录按日期写入指定角色的私有运行目录。 |
| [`rabi-agent/`](./rabi-agent/README.md) | Windows/macOS/Linux | 无界面局域网工作进程；接收 Manager 任务并只投递到已配置的 Codex Desktop 任务 owner。 |

共享 Android 通讯契约位于 [`packages/android-sdk/`](../packages/android-sdk/README.md)。可复制 Route/Persona 与 Relay 样板仍位于 [`examples/`](../examples/README.md)。
