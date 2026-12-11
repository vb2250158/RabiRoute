# Mattermost

[English](README_en.md)

连接 Mattermost 团队协作服务器。本包拥有配置卡片、入口、协议、消息处理和运行生命周期。宿主只提供路由、历史、配置等通用端口。

## 接入步骤

1. 在 Mattermost 服务器上创建 Bot 账号或准备个人访问令牌，令牌至少要有发帖权限。
2. 在消息端卡片填写服务器地址、机器人令牌；团队 ID 可选，只用于身份命名空间。
3. 服务器地址可写 `https://mattermost.example.com`、`mattermost.example.com:8065` 或带子路径的 `https://example.com/mattermost`；末尾斜杠、`ws://` 前缀与重复的 `/api/v4` 会被归一。

## 协议要点

- 入站：`wss://<服务器>/api/v4/websocket`，连接后立刻发送首帧 `authentication_challenge`（`seq: 1`，`data.token` 为机器人令牌）；服务端回 `{"status":"OK","seq_reply":1}` 视为鉴权完成。全局 WebSocket 不能携带自定义请求头，所以令牌只走这一帧。
- 出站：`POST /api/v4/posts`，`Authorization: Bearer <令牌>`，正文 `{ "channel_id", "message" }`；需要发到线程时额外带 `root_id`。
- 正文归一：保留 `post.message` 的 Markdown 原文；`metadata.files`（或 `file_ids`）非空时追加 `[file]` 占位；`system_*` 系统消息直接丢弃。
- 会话键：频道消息为 `channel:<频道ID>`；带 `post.root_id` 的线程消息追加 `#<rootId>`，避免两条线程串会话。
- 身份：`senderStableId` 取 `post.user_id`；身份命名空间为 `team:<团队ID>`，未配置时用服务器 host；`senderIdentityTrusted` 为 `true`。
- 防回环：发送者用户名与机器人用户名一致，或 `post.user_id` 等于 `GET /api/v4/users/me` 返回的 id；自身消息只写记录，不唤醒 Agent。
- 去重：按 `post.id`，内存窗口最多 500 条。
- 断线自动重连，退避上限 30 秒；重连后重新发送鉴权帧。

## Agent 主动发送

本包声明了一个发送变体 `mattermost.text`（operation `sendMattermostTextVariant`），Agent 可据此主动向 Mattermost 发消息或回复。`paramsSchema.conversationId` 就是 Mattermost 的 `channel_id`；若传入适配器写入的线程会话键（`channel:<channelId>#<rootId>`），会还原成频道与线程根帖，可选用 `rootId` 显式指定线程。纯文本走 `POST /api/v4/posts`，凭据与入站适配器读同一份 Route 配置。

## 成熟度

协议完整，但尚未用真实 Mattermost 服务器做过连接与收发验收，`ownMessageEndpointScan` 标记为 `experimental`。
