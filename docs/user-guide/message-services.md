<!-- docs-language-switch -->
<div align="center">
<a href="./message-services_en.md">English</a> | 简体中文 | <a href="./message-services_ja.md">日本語</a>
</div>
<!-- /docs-language-switch -->

# 消息服务与 QQ 聊天记录

在「消息服务」按消息平台和连接实例查看记录。QQ（NapCat / OneBot）连接提供群、好友、消息历史和群成员视图，同一台电脑上的多个 QQ 账号可以分别切换。

## 连接一个 QQ 实例

1. 打开左侧「消息服务」，点击「添加消息端」，选择 **NapCat / OneBot**。
2. 按面板提示选择已发现的 NapCat，或填写你已配置的 OneBot HTTP 地址和访问令牌。完成 QQ 登录时，按 NapCat 的提示确认。
3. 保存后切换到 **NapCat / OneBot**，选中刚保存的实例。点击「消息端配置」管理账号。看到「QQ 未登录」时，点击「去登录」可在当前会话中登录这个账号。

要让指定消息触发 Agent，在「角色配置 → 消息连接器」配置目标任务和路由规则。 [消息路由与接入条件](routes-and-adapters.md)

## 查看群聊、私聊和转发内容

1. 在 QQ 实例内选择一个群或好友。可以按群名、好友名或编号查找。
2. 中间会显示会话消息。向上读取更早的记录，或者点击刷新读取最新内容。QQ 消息可显示文本、@、引用、转发标记及可读附件。
3. 群聊右侧显示可读取的成员。窄屏时先打开会话，再打开成员信息。

[![QQ 消息服务示例，显示多个 QQ 实例、群聊、私聊、转发消息和群成员](../../assets/readme-preview/message-services-zh.webp)](../../assets/readme-preview/message-services-zh.webp)

图中是 QQ（NapCat）的正式组件，账号、群、成员、文件名和消息均为演示数据。

### 打开合并转发

点击聊天里的「合并转发」卡片，查看这一组消息的发送者、时间和内容。转发里还有一组转发时可以继续点开，再返回上一组。可读条目按页显示。

[![打开 QQ 合并转发后的示例消息列表](../../assets/readme-preview/qq-forward-zh.webp)](../../assets/readme-preview/qq-forward-zh.webp)

## 能看到哪些记录

| 来源 | 可查看的内容 |
| --- | --- |
| QQ 在线 | 该登录账号可以访问的群和好友，以及 NapCat／QQ 实际返回的历史页。更早的消息按页读取。 |
| RabiRoute 本机记录 | 该连接已接收或保存的消息。连接离线时，已保留记录仍可用，覆盖范围取决于采集开始时间、归档和保留设置。 |

QQ 历史可能早于 RabiRoute 接入时间。看到某条 QQ 消息，只说明当前连接可以读取它。该消息是否命中路由或送达 Agent，要在「日志诊断」核对同一条消息的回执。媒体和转发内容的可读范围取决于 QQ 返回及资源是否还可读取。

[QQ 登录与恢复](../napcat-unattended.md) · [消息排障](operations-and-troubleshooting.md) · [回传与数据](safety-and-data.md)
