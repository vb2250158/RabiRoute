# 邮件

[English](README_en.md)

用邮箱的 SMTP 发信、IMAP 收信，把邮件接进 RabiRoute 的消息路由。本包拥有配置卡片、Gateway 入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及外发端口。

成熟度：`experimental`。SMTP 与 IMAP 的最小协议已完整实现并通过离线单测，但尚未用真实邮箱账号做收发验收。

## 0.1.4 · 登录邮箱

打开「消息服务 → 邮件 → 实例配置」。输入邮箱地址，或点输入框右侧的箭头搜索邮箱后缀。Rabi 会按地址选择登录方式。每个账号单独保存。「已登录」表示 IMAP 已连接，SMTP 在发信时验证。

**QQ 邮箱**可以直接输入 QQ 号。Rabi 会补上 `@qq.com`。

- **登录原账号**。选择「邮箱密码 → 登录 QQ 邮箱网页版」，在腾讯页面输入密码或扫码。如果打开了其他邮箱，点击头像 → 添加账号。网页登录只在当前浏览器生效，Rabi 不会因此开始收信。
- **同步到 Rabi**。选择「客户端授权码」。在 [QQ 邮箱网页版](https://mail.qq.com/) 打开「设置 → 账号与安全 → 安全设置」，开启 IMAP/SMTP，点「生成授权码」。验证后把 16 位授权码填入 Rabi。登录后 Rabi 按已启用的规则处理最近一封邮件和新来信。更改 QQ 密码后请重新生成授权码。[腾讯图解](https://help.mail.qq.com/detail/106/985)

- **邮箱密码**适用于允许第三方客户端使用密码的邮箱。自定义域名可展开「手动设置服务器」。
- **客户端授权码**也接受应用专用密码。网易邮箱请在设置中开启 IMAP/SMTP 并生成授权码。Gmail 可在开启两步验证后使用[应用专用密码](https://myaccount.google.com/apppasswords)，部分组织账号不提供此功能。iCloud、Yahoo 等按服务商要求生成应用专用密码。
- **官方授权**只显示本机已启用且与地址匹配的登录按钮。在运行 RabiRoute 的电脑上用相同的 Google 或 Microsoft 账号确认邮件访问权限。Outlook.com 和 Hotmail 需要 Microsoft 授权。切换账号或方式会清空正在输入的凭据。

手动设置时，收信使用 IMAP 直连 TLS，默认 993。发信默认使用 465 直连 TLS。587 请关闭直连，客户端要求 STARTTLS 成功才会继续。旧版仅支持明文的 SMTP 中继需要开启加密。

Gmail 支持 HTTPS_PROXY 或 Windows 系统设置中的本机免密 HTTP 代理，遵循 NO_PROXY 排除项，仍校验服务端 TLS 证书。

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

## Agent 主动发送

- 发送形态 `email.text`，操作名 `sendEmailTextVariant`，已在 egress 服务里通过 `sendVariants` 声明；没有它 Agent 既不能主动发消息也不能回复邮件。
- 参数：`target` 为 `private` 或 `group`，`conversationId` 就是收件人邮箱地址；也接受入站记录里的 `mail:<地址>` 写法，两种都会归一成地址。
- 数据只有 `text`；主题默认 `RabiRoute`，返回 `{ messageId, conversationKey }`，`messageId` 是本端生成的 `Message-ID`。
- 端点配置从与入站适配器同一处读取，账号与服务器设置不会出现两份。

## 协议取舍

- SMTP — AUTH LOGIN, PLAIN, XOAUTH2
- IMAP — LOGIN, XOAUTH2
- 非 ASCII 的 IMAP 用户名按 UTF-8 直接写进引号字符串，没有实现 IMAP 字面量登录。

## 限制

- `lastUid` 游标只存在进程内存，不落盘。进程重启后会重新扫描最近一封邮件，靠 `Message-ID` 去重兜底，因此重启后可能出现一次「重扫但被去重」的情况，不会重复投递。
- 首次连接只取当前邮箱里 UID 最大的一封，避免把整个邮箱历史灌进消息流。
- 不下载附件，只用 `[image]` / `[file]` 占位。
- 不处理邮件线程合并，一个发件人地址就是一个会话。
- MIME 只解析一层 `multipart/*` 嵌套（上限 4 层），不处理 `message/rfc822` 内嵌邮件。
