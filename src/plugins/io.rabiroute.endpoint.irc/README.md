# IRC

[English](README_en.md)

连接 IRC 服务器上的频道与私聊。本包拥有配置卡片、Gateway 入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及外发端口。

成熟度：`experimental`。协议已完整实现并通过离线单测，但尚未用真实 IRC 服务器与账号做收发验收。

## 首次接入

1. 在 RabiRoute 的路由页打开 IRC 卡片，填入「服务器地址」，例如 `irc.example.org`。
2. 「端口」默认 `6667`；打开「使用 TLS」后按需改成 `6697`（切换时若端口仍是另一档默认值会自动跟随）。
3. 填入「昵称」，这就是机器人在频道里的可见名字。
4. 「频道列表」用逗号分隔，例如 `#rabi,#general`；只保留 `#` 或 `&` 开头的目标，其他值会被忽略。
5. 服务器要求密码时填「服务器密码」；服务端用 NickServ 保护昵称时填「NickServ 密码」。
6. 保存并启用该消息端。

## 运行方式

- 传输：`node:net` 明文直连，`ircTls` 为真时改用 `node:tls`。不使用 WebSocket，也不提供「跳过证书校验」开关——那会把中间人风险写成默认配置。
- 连接流程：`PASS`（仅在有服务器密码时）→ `NICK` → `USER <nick> 0 * :RabiRoute` → 服务器 `PING` 回 `PONG` → 收到 `001` 后逐个 `JOIN` 频道，并在配置了 NickServ 密码时 `PRIVMSG NickServ :IDENTIFY ...`。
- 心跳：任何位置出现的 `PING` 都立即回 `PONG :<token>`，否则服务器会在超时后断开。
- 断开后 3 秒自动重连；断线时清空半行缓冲，避免残片拼进重连后的第一条消息。
- 运行状态写入 `<dataDir>/gateway-status.json` 的 `messageAdapters.irc`（同时写顶层 `irc`），四态依次为 `starting` → 传输 `connected` → 注册 `authenticated` + `ready` → 停止 `disabled`。

## 消息归一

| 平台内容 | 归一正文 |
| --- | --- |
| `PRIVMSG <target> :文本` | 原文 |
| CTCP `\x01ACTION 文本\x01` | `* <昵称> 文本` |
| CTCP `VERSION` / `TIME` / `PING` 等其他查询 | 不进消息流 |
| `NOTICE` | 不进消息流，只记适配器日志 |
| 空正文 | 丢弃 |

IRCv3 的 `@tags` 前缀会被丢弃；`PING` 出现在任何位置都能正确回应。

## 会话与身份

- 会话键：频道 `channel:#频道`（`&` 开头的本地频道同理），私聊 `dm:对方昵称`。
- 发送人：`senderStableId = 昵称`，`senderIdentityTrusted = true`。
- 身份命名空间：`server:<host>:<port>`，不含任何凭据。
- 防回环：昵称与本端 `ircNick` 相等（忽略大小写）时标记 `isSelf`，只留会话记录，不唤醒 Agent。
- 去重：IRC 没有消息 ID，用 `sha256(time|target|nick|text)` 前 16 位作消息标识，内存表上限 500，超出淘汰最旧键。

## Agent 主动发送

- 发送形态 `irc.text`，操作名 `sendIrcTextVariant`，已在 egress 服务里通过 `sendVariants` 声明；没有它 Agent 既不能主动发消息也不能回复 IRC。
- 参数：`target` 为 `private` 或 `group`，`conversationId` 是入站归一给出的会话键（`channel:#rabi` 或 `dm:alice`）；数据只有 `text`。
- 端点配置从与入站适配器同一处读取，服务器、昵称和口令不会出现两份。
- 返回 `{ messageId, conversationKey }`。IRC 没有服务端消息 ID，这里的 `messageId` 是由发送内容推导的本地标识，代表「命令已写入连接」，不代表服务器已确认投递。

## 出站连接与同名冲突

同一个 IRC 昵称不能同时存在两条连接。本端在同一个 Node 进程内会让出站复用适配器已经注册好的入站连接（连接表挂在 `globalThis` 上，gateway 与 manager 的构建产物因此能看到同一条连接）；没有可用入站连接时才自行建连并在 001 后 JOIN 频道。

如果 gateway 与 manager 运行在不同进程里，两边会各建一条同名连接，服务器通常会踢掉其中一个（433 或直接断开）。这种情况下请让两端共享进程，或者给其中一侧配置不同昵称。

## 出站长文本

单行按 UTF-8 字节预算切分，默认 `400` 字节（IRC 单行上限 512 字节，扣除 `PRIVMSG <target> :` 前缀与 CRLF 后留出的余量），绝不劈开多字节字符；换行处优先分段。

## 限制

- 只处理文本消息，不解析或发送 `DCC` 文件、图片和语音。
- 不做 SASL 认证，只支持传统 `PASS` 服务器密码与 NickServ `IDENTIFY`。
- 不跟踪频道成员、不响应邀请、不做 `WHOIS` 等查询。
- 去重键精度到秒：同一秒内同一发送者在同一目标重复同一句会被判为重复而丢弃。
- 去重表不落盘，进程重启后服务器重发的同一条消息会再次入站。
