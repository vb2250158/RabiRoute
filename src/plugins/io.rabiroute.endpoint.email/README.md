# 邮件

[English](README_en.md)

用邮箱的 SMTP 发信、IMAP 收信，把邮件接进 RabiRoute 的消息路由。本包拥有配置卡片、Gateway 入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及外发端口。

当前为 `experimental`。QQ 邮箱网页版已用真实账号验收翻页和跨文件夹搜索。SMTP 和 IMAP 有离线测试，尚未用真实账号验收收发。

## 0.1.7 · 登录邮箱

打开「消息服务 → 邮件 → 实例配置」。输入邮箱地址，或点输入框右侧的箭头搜索邮箱后缀。Rabi 会按地址选择登录方式。每个账号单独保存。「已登录」表示 IMAP 已连接，SMTP 在发信时验证。

**QQ 邮箱**可以直接输入 QQ 号。Rabi 会补上 `@qq.com`。

- **扫码查看邮件**。输入数字 QQ 号，选择「扫码或密码 → 扫码或密码登录 QQ 邮箱」。在运行 Rabi 的电脑上，用手机 QQ 扫描独立窗口中的二维码，或直接在腾讯页面输入密码。地址一致后点「查看邮件」。保持窗口打开，可翻阅列表、查看摘要和搜索。全文可在腾讯窗口查看。此连接不启动收信规则，也不能发信。
- 每个账号使用单独的 Chrome 或 Edge 配置目录。浏览器自行管理登录状态。关闭窗口或点「断开并关闭邮箱窗口」可让 Rabi 停止访问；要退出腾讯登录，请先在该窗口退出。Rabi 重启后可从同一入口重新打开。若登录过期，请重新扫码。
- **同步到 Rabi**。选择「客户端授权码」。在 [QQ 邮箱网页版](https://mail.qq.com/) 打开「设置 → 账号与安全 → 安全设置」，开启 IMAP/SMTP，点「生成授权码」。验证后把 16 位授权码填入 Rabi。更改 QQ 密码后请重新生成授权码。[腾讯图解](https://help.mail.qq.com/detail/106/985)

- **邮箱密码**适用于允许第三方客户端使用密码的邮箱。自定义域名可展开「手动设置服务器」。
- **客户端授权码**也接受应用专用密码。网易邮箱请在设置中开启 IMAP/SMTP 并生成授权码。Gmail 可在开启两步验证后使用[应用专用密码](https://myaccount.google.com/apppasswords)，部分组织账号不提供此功能。iCloud、Yahoo 等按服务商要求生成应用专用密码。
- **官方授权**只显示本机已启用且与地址匹配的登录按钮。在运行 RabiRoute 的电脑上用相同的 Google 或 Microsoft 账号确认邮件访问权限。Outlook.com 和 Hotmail 需要 Microsoft 授权。切换账号或方式会清空正在输入的凭据。

手动设置时，收信使用 IMAP 直连 TLS，默认 993。发信默认使用 465 直连 TLS。587 请关闭直连，客户端要求 STARTTLS 成功才会继续。旧版仅支持明文的 SMTP 中继需要开启加密。

Gmail 支持 HTTPS_PROXY 或 Windows 系统设置中的本机免密 HTTP 代理，遵循 NO_PROXY 排除项，仍校验服务端 TLS 证书。

### 管理账号和邮件

在「实例配置」点「添加账号」，每个邮箱单独连接。点击「移除账号」并确认后，独立账号的本地连接和路由配置会被移除。共用其他消息端的路由只清空邮箱登录配置。服务商的邮件保留。需要撤销授权时请在服务商处操作。

**分享收件箱**可以粘贴来自 [icloud.mida.vip](https://icloud.mida.vip/docs) 的分享链接，也可直接粘贴到邮箱地址栏。核对地址后点「连接收件箱」。服务从首次成功访问开始计时。令牌由本机保护，分享收件箱只可读取，过期后只显示服务仍提供的历史邮件。

**查看邮件**可切换服务商公开的文件夹、翻阅旧信、打开纯文本正文。翻阅不会将邮件标记为已读或触发收信规则。IMAP 默认每页 20 封，正文读取原始邮件的前 512 KiB，截断时会提示。分享服务返回所有可见邮件，单次响应最多 16 MiB，单封最多显示 65,536 个字符。

**收信规则**适用于独立的本机邮箱。关联角色后，可用正则表达式匹配发件地址、主题、正文或附件占位符，选择记录、运行角色脚本或通知可用的 Agent。邮件内容可能来自陌生人，执行前请核对来源。

**搜索历史邮件**。在「查看邮件」点放大镜，输入关键词搜索当前文件夹。Rabi 搜索单选「邮件」并输入关键词时，Rabi 会用这些词向已连接的邮箱查询历史邮件。QQ 网页版使用腾讯高级搜索，IMAP 查询各可访问文件夹的邮件头与正文，分享收件箱只在本地查可见内容。服务商索引和可见文件夹决定搜索范围。未查完时结果标明部分覆盖。

普通跨来源搜索不会把查询词发给服务商。Rabi 在本机检索近期和已浏览的邮件，每个账号最多缓存 2,000 条邮件头和已打开正文的前 4,096 个字符。IMAP 收件箱每分钟至多刷新一次最近 50 封，网页版只用已加载内容。跨来源搜索也会复用最近 8 次完整邮件检索中同一关键词已命中的记录，包括仅在正文或地址中匹配的邮件。需要最新结果时，请单选「邮件」重新搜索。

### 配置官方授权

管理员在当前系统用户目录的 `.rabiroute/mail/clients.json` 中填写自有桌面应用注册信息。仅填写使用的服务商。Google 使用桌面客户端和 `https://mail.google.com/` 权限。Microsoft 使用公共客户端、委托的 IMAP.AccessAsUser.All、SMTP.Send 和 offline_access，注册回环重定向 `http://127.0.0.1`（动态端口）。用户或组织须允许对应的邮件协议。应用审核与组织授权由服务商控制。

```json
{"google":{"clientId":"YOUR_CLIENT_ID","clientSecret":"YOUR_CLIENT_SECRET"},"microsoft":{"clientId":"YOUR_APPLICATION_ID"}}
```

保护该文件，仅允许当前用户读取。浏览器授权在五分钟内完成。令牌使用本机密钥保护，路由仅保存引用。需要撤销时在对应服务商的账号安全设置移除应用授权。

## 运行方式

- 入站：每 30 秒一次 IMAP 轮询，每次都是一条短连接：`LOGIN` → `SELECT INBOX` → `UID SEARCH UID <lastUid+1>:*` → 对每个 UID `UID FETCH <uid> (UID RFC822.HEADER BODY.PEEK[TEXT])` → `LOGOUT`。
- 用 `BODY.PEEK[TEXT]` 取正文，**不把邮件标记成已读**。
- 出站：`EHLO rabiroute` → 配置了账号时 `AUTH LOGIN`（用户名、密码各一段 base64）→ `MAIL FROM` → `RCPT TO` → `DATA` → 正文 → `.` → `250` → `QUIT`。
- 启动时先跑一次轮询验证账号；成功后状态进入 `ready`。认证失败（SMTP `535`、IMAP `NO`）和 5xx 配置错误停在 `error` 不空转重试，其他网络错误 5 秒后重试。
- 运行状态写入 `<dataDir>/gateway-status.json` 的 `messageAdapters.email`（同时写顶层 `email`）。

## 邮件归一

| 邮件内容 | 归一正文 |
| --- | --- |
| `text/plain` 部分 | 原文 |
| 只有 `text/html` | 最简标签剥离：去 `<script>`/`<style>`、换行标签转换行、剥标签、还原 `&amp;` `&lt;` `&gt;` `&nbsp;` |
| `image/*` 附件 | `[image]` |
| 其他附件 | `[file]` |
| 无正文 | 丢弃前补 `[邮件无正文]`，不产生空消息 |

- 头部按 RFC 2047 解码（`=?...?B?...?=` 与 `Q` 编码都支持），中文主题和显示名不会被拆出多余空格。
- 正文按 `Content-Transfer-Encoding` 支持 `base64`、`quoted-printable`、`7bit`/`8bit`；字符集在 base64 与 QP 路径上按 `charset` 用 `TextDecoder` 解码（含 GBK），8bit 明文路径按 UTF-8 处理。
- 回复关系读 `In-Reply-To`，写入记录的 `repliedMessageId`。

## 会话与身份

- 会话键：`mail:<发件人地址小写>`。
- 发送人：`senderStableId = 发件人地址`，`senderIdentityTrusted = true`，`senderName = 显示名 || 地址`。
- 身份命名空间：`mailbox:<邮箱账号>`，避免多个邮箱账号串号。
- 防回环：发件人地址等于 `emailFrom` 或 `emailUsername` 时标记 `isSelf`，只留会话记录，不唤醒 Agent。
- 去重：按 `Message-ID`，内存表上限 500，超出丢最旧键；没有 `Message-ID` 时用「发件人 + 时间 + 主题」兜底。

## Agent 查信和发信

通过 `manager.email.mailbox`（`POST /api/message/email/mailbox`）调用。先传 `{"action":"accounts"}`，选择返回的 `routeId` 与 `account`，后续请求都带上这两个字段。`folders` 列出文件夹，`list` 默认打开 INBOX，`search` 用 `q` 在指定文件夹搜索。每页最多 50 封，续页保留搜索条件、`folder`、`uidValidity`，把上一页的 `nextBeforeUid` 原样作为 `beforeUid`。用同一文件夹、`uidValidity` 和 `uid` 调用 `read`，或访问搜索结果的 `detailUrl`。`previewOnly` 表示网页摘要。

跨文件夹使用 `GET /api/search?scope=email&q=project&budgetMs=60000`。检查 `coverage` 和 `nextCursor`。单次检索最多处理 12 个关键词，统一搜索和网页查询每个账号每个关键词最多读取 2,000 条匹配项。超限或未能完成时应检查覆盖状态。QQ 网页连接用 `POST /api/message/email/webmail`，传 `account` 和 `action`（`start`、`status`、`close`）。只有用户要求登录时才启动，返回 `ready` 后使用该次的 `routeId`。

- 发送形态 `email.text`，操作名 `sendEmailTextVariant`，已在 egress 服务里通过 `sendVariants` 声明；没有它 Agent 既不能主动发消息也不能回复邮件。
- 参数：`target` 为 `private` 或 `group`，`conversationId` 就是收件人邮箱地址；也接受入站记录里的 `mail:<地址>` 写法，两种都会归一成地址。
- 从 `agent.send` 选择已授权路由，使用 `channel=email`，以本人或其他收件人的具体地址作为目标。`data.text` 必填，可带单行 `subject`，默认 `RabiRoute`。共享收件箱不能发送。按 `deliveryId` 查原回执。返回的 `messageId` 表示 SMTP 接受了邮件，最终投递由服务商处理。
- 端点配置从与入站适配器同一处读取，账号与服务器设置不会出现两份。

## 协议取舍

- SMTP — AUTH LOGIN, PLAIN, XOAUTH2
- IMAP — LOGIN, XOAUTH2
- 非 ASCII 的 IMAP 用户名按 UTF-8 直接写进引号字符串，没有实现 IMAP 字面量登录。

## 限制

- 监听启动时以当前最新邮件为起点。停机期间的来信可在邮件列表查看，重启后不会补触发事件。
- 不下载附件，只用 `[image]` / `[file]` 占位。
- 不处理邮件线程合并，一个发件人地址就是一个会话。
- MIME 只解析一层 `multipart/*` 嵌套（上限 4 层），不处理 `message/rfc822` 内嵌邮件。

邮件插件 io.rabiroute.endpoint.email 0.1.8 按需检查 QQ 邮箱登录状态。关闭独立窗口时立即清理会话，等待登录仍有十分钟时限。
