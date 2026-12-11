# Discord

[English](README_en.md)

连接 Discord 服务器频道与私信。本包拥有配置卡片、Gateway 入口、协议实现、消息归一和运行生命周期；宿主只提供 Route、消息记录、投递和配置文件等通用端口。

成熟度：`experimental`。协议按 Discord 官方 Gateway v10 与 REST v10 实现，尚未使用真实机器人凭据做收发验收。

## 首次成功路径

1. 在 Discord 开发者后台创建应用，添加 Bot 并复制 **Bot Token** 与 **Application ID**。
2. 在 Bot 页面打开 **MESSAGE CONTENT INTENT**（特权 intent，未打开时正文为空）。
3. 在「路由 → 消息端 → Discord」卡片填入 Token 与 Application ID；API 地址留空即用 `https://discord.com/api/v10`。
4. 保存后 Gateway 按 `GET /gateway/bot` 取 `url` 建连，收到 `READY` 时卡片显示「已鉴权」。
5. 把机器人邀请进服务器（或直接私信机器人）并发一条消息，运行日志出现 `inbound_message` 即接入成功。

## 配置字段

| 字段 | 说明 |
| --- | --- |
| `discordBotToken` | Bot Token，REST 与 Gateway 共用，日志中不落盘 |
| `discordApplicationId` | 应用 ID；发送人身份命名空间固定为 `bot:<Application ID>` |
| `discordApiBaseUrl` | REST 基地址，默认 `https://discord.com/api/v10` |

## 协议要点

- **入站**：Gateway WebSocket。`HELLO` 启动心跳（每拍 `{op:1,d:seq}`，`op 11` 为 ACK），`READY` 记录 `session_id` 与 `resume_gateway_url`，`MESSAGE_CREATE` 转成 `endpoint_message` 记录。
- **重连**：断线按 1s 倍增退避、上限 30 秒；有会话时发 `RESUME`（op 6），否则 `IDENTIFY`（op 2，`intents: 33281`）。心跳超时视为僵尸连接主动关闭；关闭码 4004/4010-4014 视为不可恢复，直接报错不再重连；4007/4009 丢弃会话后重新鉴权。
- **出站**：`POST /channels/{channel_id}/messages`，`Authorization: Bot <token>`，正文带 `allowed_mentions: { parse: [] }`，避免 Agent 文本里的 `@everyone` 触发真实提醒。
- **会话键**：服务器消息 `guild:<guild_id>#<channel_id>`；私信 `dm:<channel_id>`。
- **身份**：`senderStableId = author.id`，`identityNamespace = bot:<Application ID>`，`senderIdentityTrusted = true`，`senderName = global_name || username`。
- **防回环**：`author.bot === true` 视为自身消息（`isSelf`），只记上下文不唤醒 Agent；同时按 `message.id` 去重，内存上限 500 条。
- **归一占位**：`attachments[]` 按 `content_type` 映射 `[image]` / `[video]` / `[file]`（音频按文件处理）；`sticker_items` 映射 `[sticker]`；回复引用取 `message_reference.message_id`。

## 明确限制

- 未实现 `shard_count > 1` 的分片；`GET /gateway/bot` 返回的分片数仅用于日志。单机机器人绝大多数场景为 0 分片。
- 未实现附件下载与重上传：附件只保留平台 ID、文件名、MIME 与大小。
- 未实现 Discord 斜杠命令注册与消息编辑/删除事件。

## Agent 主动发送

本端点声明了一个最小文本形态 `discord.text`（operation `sendDiscordTextVariant`）：

- `params`：`target`（`private` / `group`）与 `conversationId`（即 Discord 频道 ID）。
- `data`：`text` 为纯文本正文；`readText` 返回完整正文供宿主做长度与风格校验。
- 端点凭据与 Gateway 入口读同一组 `discordBotToken` / `discordApiBaseUrl` 配置。
