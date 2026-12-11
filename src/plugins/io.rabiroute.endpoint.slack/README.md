# Slack

[English](README_en.md)

连接 Slack 工作区的频道与私聊。本包拥有配置卡片、入口、协议、消息处理和运行生命周期。宿主只提供路由、历史、配置及 API 监听器等通用端口。

## 前提

在 Slack 应用里准备两项凭据：

- **Bot Token**（`xoxb-`）：用于 `chat.postMessage` 发消息，需要 `chat:write` 等发送权限。
- **App-Level Token**（`xapp-`）：用于 Socket Mode，需要 `connections:write` 权限。

同时开启 Socket Mode，并订阅消息事件（`message.channels`、`message.im`，需要群内消息时再加 `message.groups`）。Socket Mode 由本机主动连出，不需要公网回调地址。

## 接收

入站走 Socket Mode：先用 App-Level Token 调 `apps.connections.open` 取一次性 WSS 地址，再连上该地址。收到 `hello` 帧后才算就绪；每条 `events_api` 信封先回 `{ envelope_id, payload: {} }` 再处理正文，避免超过 3 秒被 Slack 重投。服务端发来 `disconnect`（`warning` 或 `refresh_requested`）时丢弃旧连接、重新取地址并重连。

只把普通用户消息作为入站：`event.type` 为 `message`、没有 `bot_id`、没有 `subtype` 才算；机器人消息与带 `subtype` 的系统事件丢弃。正文取 `event.text`，附件按 MIME 类型映射为 `[image]` 或 `[file]` 占位。`event.thread_ts` 与 `event.ts` 不同时记为回复引用。

## 会话与身份

会话键按频道类型区分：私聊（`channel_type` 为 `im`）用 `dm:<channel>`，其余用 `channel:<channel>`；线程消息再追加 `#<thread_ts>`，避免线程内容和主频道上下文混在一起。身份命名空间用 `workspace:<team_id>`，发送人稳定 ID 用 Slack 的 `event.user`，并标记为可信来源。

## 发送

出站走 `chat.postMessage`，Bearer 使用 Bot Token，请求体为 `{ channel, text }`，在线程内回复时附加 `thread_ts`。Slack 用 HTTP 200 加 `ok:false` 表达业务失败，所以响应 `ok` 不为 `true` 时按失败处理并带上平台 `error` 文本。

## 字段

| 字段 | 说明 |
| --- | --- |
| `slackBotToken` | Bot Token（`xoxb-`），发消息用 |
| `slackAppToken` | App-Level Token（`xapp-`），Socket Mode 用 |
| `slackApiBaseUrl` | Web API 地址，默认 `https://slack.com/api` |

两项 Token 缺任意一项时，端点写入 `status: "error"` 的中文状态并停止，不抛出异常，也不影响 Gateway 上的其它端点。

## 生命周期

换版时旧版本停止接收新消息，关闭自己的 Socket Mode 连接，并等待已接收的消息完成直接路由或交给宿主的消息分组队列。清理完成后新版本在同一 Gateway 建立连接；启动失败沿用同一个清理动作，清理成功后可原地重试。

## 成熟度

`experimental`：协议已实现并有纯函数与连接时序单测，但尚未用真实 Slack 凭据做过收发验收。
