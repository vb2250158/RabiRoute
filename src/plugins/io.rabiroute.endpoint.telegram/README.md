# Telegram

[English](README_en.md)

连接 Telegram 机器人（Bot API）。本包拥有配置卡片、Gateway 入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及外发端口。

成熟度：`experimental`。协议已完整实现并通过离线单测，但尚未用真实机器人令牌做收发验收。

## 首次接入

1. 在 Telegram 里找 `@BotFather`，用 `/newbot` 创建机器人，得到形如 `<bot id>:<token>` 的令牌。
2. 在 RabiRoute 的路由页打开 Telegram 卡片，填入「Telegram 机器人令牌」。
3. 接口地址默认 `https://api.telegram.org`；使用自建 Bot API 网关时才需要修改。
4. 长轮询超时默认 30 秒，可用范围 1–50 秒。
5. 保存并启用该消息端。

长轮询要求这个机器人没有设置 webhook；已设置 webhook 时 Telegram 会拒绝 `getUpdates`（409），卡片状态会显示 `409` 和平台原文。

## 运行方式

- 入站：Bot API `getUpdates` 长轮询，维护 `offset = 最大 update_id + 1`，每批入站后立即推进；停止时用 `AbortController` 中止在途请求，停止后不再发请求。
- 出站：`POST {接口地址}/bot{token}/sendMessage`，请求体只有 `chat_id`、`text` 和可选的 `parse_mode`。
- 启动用 `getMe` 校验令牌，成功后状态进入 `ready`。启动和长轮询遇到临时网络错误时，1 秒后自动重试。启动重试期间保持 `running`，停用会取消等待。401/404/409 视为配置错误，状态停在 `error`。
- 运行状态写入 `<dataDir>/gateway-status.json` 的 `messageAdapters.telegram`（同时写顶层 `telegram`）。

## 消息归一

| 平台内容 | 归一正文 |
| --- | --- |
| `message.text` | 原文 |
| `message.caption` | 原文；同时有附件时保留说明并追加占位 |
| `photo`（取最大尺寸） | `[image]` |
| `document` | `[file]` |
| `voice`、`audio` | `[voice]` |
| `video` | `[video]` |
| `sticker` | `[sticker]` |
| `location` | `[location]` |

回复引用读 `message.reply_to_message.message_id`。只处理新消息更新，编辑消息和其他 update 类型不进入消息流。

## 会话与身份

- 会话键：私聊 `private:<chat.id>`，群组/超级群 `group:<chat.id>`。
- 发送人：`senderStableId = String(from.id)`，`senderIdentityTrusted = true`。
- 身份命名空间：`bot:<机器人用户名>`；拿不到用户名时退回 `instance:<实例 ID>`。不使用令牌前缀，避免密钥进入历史与身份记录。
- 防回环：`from.is_bot === true` 或 `from.id` 等于自身机器人 ID 的消息标记为 `isSelf`，只留会话记录，不唤醒 Agent。
- 去重：`update_id:message_id` 为键，内存表上限 500，超出淘汰最旧键；只在本进程内有效。

## Agent 主动发送

- 发送形态 `telegram.text`，操作名 `sendTelegramTextVariant`，已在 egress 服务里通过 `sendVariants` 声明；没有它 Agent 既不能主动发消息也不能回复 Telegram。
- 参数：`target` 为 `private` 或 `group`，`conversationId` 是确切的聊天 ID（群为负数）；数据只有 `text`。
- 端点配置从与入站适配器同一处读取，令牌和接口地址不会出现两份。
- 返回 `{ messageId, conversationKey }`；平台没回消息 ID 时报错，不做假成功。

## 限制

- 不发送媒体、不支持回复参数和格式化自动降级，`parse_mode` 由调用方显式给出。
- `offset` 与去重表都不落盘，进程重启后 Telegram 可能重发最近未确认的更新。
- 未实现 webhook 模式，只用长轮询。
