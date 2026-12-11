# Zulip

[English](README_en.md)

连接 Zulip 团队聊天。本包拥有配置卡片、入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及消息端端口。

## 首次成功路径

1. 在 Zulip 的「设置 → 机器人」新建一个 Generic bot（或复用已有 bot），记下**机器人邮箱**、**API Key** 和站点地址（如 `https://chat.example.com`）。
2. 把该 bot 订阅到需要接收的频道。Zulip 只向 bot 推送它已订阅频道的事件。
3. 在 RabiRoute 的 Route 页打开 Zulip 卡片，填写站点地址、机器人邮箱、API Key 与默认话题（默认 `RabiRoute`）。
4. 保存后查看状态行：`已启用`、`传输已连接`、`已鉴权`、`可外发` 四项分别代表配置、事件队列、凭据有效与出站可用。
5. 在 bot 已订阅的频道或私聊里发一条消息，确认 Agent 收到并回复。

## 字段

| 字段 | 用途 |
| --- | --- |
| `zulipSiteUrl` | 站点地址，可省略协议；保存时补 `https://`，去掉尾部斜杠，误粘的 `/api/v1` 也会被去掉 |
| `zulipBotEmail` | 机器人邮箱，作为 HTTP Basic 的用户名 |
| `zulipApiKey` | 机器人 API Key，作为 HTTP Basic 的口令；日志与状态里会脱敏 |
| `zulipDefaultTopic` | 频道消息的默认话题，默认 `RabiRoute` |

## 协议

- 鉴权：HTTP Basic `base64(bot_email:api_key)`，入站与出站共用同一份凭据。
- 入站：先 `POST /api/v1/register`（JSON 体 `{"event_types":["message"]}`）取 `queue_id`、`last_event_id` 与机器人自己的 `user_id`；随后循环 `GET /api/v1/events?queue_id=...&last_event_id=...` 长轮询（不传 `dont_block`），每轮推进 `last_event_id`。
- 失败处理：`result !== "success"` 即失败。队列过期（`BAD_EVENT_QUEUE_ID` 或 HTTP 400）立即重建队列；连续 3 次网络失败也重建；401/404/无效 API Key 视为不可自愈，停在 `error` 状态等用户改配置。
- 归一：只处理 `type === "message"` 的事件；`message.sender_email` 等于机器人邮箱的消息直接丢弃，避免回复触发回环。正文去掉 Zulip Markdown：`**粗体**`、`*斜体*`、反引号与代码围栏，`@**名字**`/`@_**名字**_` 变成 `@名字`；`[文件名](/user_uploads/...)` 按扩展名换成 `[image]`/`[file]`/`[video]`/`[voice]`。空正文写 `[消息]` 占位。
- 会话键：频道 `stream:<stream_id>`（缺 `stream_id` 时退回频道名），私聊 `dm:<对方 user_id 升序拼接>`。私聊键剔除机器人自己；只给自己发消息时没有「对方」，退回全部收件人。
- 身份：`senderStableId` 取 `sender_id`（缺失时用 `sender_email`），`senderName` 取 `sender_full_name`，`identityNamespace` 为 `realm:<站点 host>`，`senderIdentityTrusted` 为 `true`。
- 去重：按 `message.id`，内存上限 500，超出丢最旧键。
- 出站：`POST /api/v1/messages`，`application/x-www-form-urlencoded`。频道消息 `type=stream&to=<频道>&topic=<话题>&content=<正文>`；私聊 `type=direct&to=<用户 ID>`（多人私聊写成 JSON 数组）。
- 状态：写 `<dataDir>/gateway-status.json` 的 `messageAdapters.zulip`，同时写顶层 `zulip`。

## Agent 主动发送

本包声明一个发送形态 `zulip.text`（`operation: sendZulipTextVariant`），Agent 可主动向指定频道或私聊发纯文本，也可用它回复 Zulip 对话。参数需要 `target`（`private`/`group`）与确切的 `conversationId`（即上面的会话键），数据需要 `text`；端点配置从与入站轮询相同的 `config` 读取，避免回复从另一个账号或另一个站点发出。没有该声明时 Agent 只能收消息、不能回。

## 已知限制

- 只发文本。图片、文件等媒体外发未实现。
- 频道主动发送把会话键里的频道标识直接写进 `to`。`stream:<stream_id>` 时就是数字 ID，服务端是否接受频道 ID（而不只是频道名）取决于 Zulip 版本，本次未做真实版本分界验证；失败时 Zulip 会返回 `STREAM_DOES_NOT_EXIST` 一类的错误码。
- Zulip 没有逐条消息的「回复引用」，话题（topic）本身就是线程，因此记录里不填 `repliedMessageId`。
- 只接收 bot 已订阅的频道；未订阅频道不会推送事件，需要先在 Zulip 里订阅。
- 长轮询依赖服务端自身的返回周期，没有额外的客户端超时看门狗；断开由停止时的 AbortController 负责。
- 成熟度为 `experimental`：协议完整，但尚未用真实站点凭据完成收发验收。

## 单测

```bash
cd <repo>
npx --no-install tsx --test src/plugins/io.rabiroute.endpoint.zulip/src/zulip.test.ts
```

单测只覆盖纯函数与注入的假传输，不联网。
