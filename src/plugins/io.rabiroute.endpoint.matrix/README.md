# Matrix

[English](README_en.md)

连接 Matrix 聊天室。本包拥有配置卡片、入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及消息端端口。

## 首次成功路径

1. 在 Matrix 服务器上准备好一个账号，记下 homeserver 地址（如 `https://matrix.org`）和用户 ID（如 `@rabi:matrix.org`）。
2. 在 RabiRoute 的 Route 页打开 Matrix 卡片，填写服务器地址与用户 ID。
3. 填写访问令牌；没有令牌时改填密码，启动时用 `POST /_matrix/client/v3/login`（`m.login.password`）换取令牌，令牌只保存在内存。
4. 保存后查看状态行：`已启用`、`传输已连接`、`已鉴权`、`可外发` 四项分别代表配置、长轮询连接、令牌有效与出站可用。
5. 在该账号已加入的房间里发一条消息，确认 Agent 收到并回复。

## 字段

| 字段 | 用途 |
| --- | --- |
| `matrixHomeserverUrl` | homeserver 地址，可省略协议，保存时补 `https://` 并去掉尾部斜杠 |
| `matrixUserId` | 当前登录账号，用于身份命名空间与自身消息过滤 |
| `matrixAccessToken` | 首选凭据；留空时使用密码登录 |
| `matrixPassword` | 仅用于登录换令牌，不落盘 |

## 协议

- 入站：`GET /_matrix/client/v3/sync?timeout=30000&since={next_batch}` 长轮询，Bearer 令牌鉴权。首次同步带 `filter={"room":{"timeline":{"limit":20}}}` 限制历史窗口，之后沿用服务端游标。
- 出站：`PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}`，正文 `{ "msgtype": "m.text", "body": ... }`。`txnId` 形如 `rabi-<时间戳>-<随机>`，同一条消息重试复用同一 `txnId`，由服务端去重。
- 归一：只处理 `m.room.message`；`m.text` 取正文，`m.image`/`m.file`/`m.audio`/`m.video` 分别记为 `[image]`/`[file]`/`[voice]`/`[video]`，`m.emote` 记为 `* 正文`。回复引用读 `content["m.relates_to"].m.in_reply_to.event_id`。
- 会话键：`room:<roomId>`；Matrix 的私聊本身也是房间，不另设键。
- 自身消息：`sender` 等于当前账号时标记 `isSelf`，只记入消息上下文，不唤醒 Agent。

## Agent 主动发送

本包声明一个发送形态 `matrix.text`（`operation: sendMatrixTextVariant`），Agent 可主动向指定房间发纯文本，也可用它回复 Matrix 对话。参数需要确切的会话 ID（房间 ID，`!xxx:server` 或 `#xxx:server`）与 `text`；端点配置从与入站同步相同的 `config` 读取，避免回复从另一个账号发出。没有该声明时 Agent 只能收消息、不能回。

## 已知限制

- 只支持明文房间。加密房间（`m.room.encrypted`）未实现端到端解密，事件会被忽略；与加密房间的会话目前不可用。
- 只发送文本。图片、文件等媒体外发未实现。
- 房间邀请不会自动接受，需要先在 Matrix 客户端加入房间。
- 成熟度为 `experimental`：协议完整，但尚未用真实 homeserver 凭据完成收发验收。
