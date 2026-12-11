# 邮件

[English](README_en.md)

用邮箱的 SMTP 发信、IMAP 收信，把邮件接进 RabiRoute 的消息路由。本包拥有配置卡片、Gateway 入口、协议、消息处理和运行生命周期；宿主只提供路由、历史、配置及外发端口。

成熟度：`experimental`。SMTP 与 IMAP 的最小协议已完整实现并通过离线单测，但尚未用真实邮箱账号做收发验收。

## 首次接入

1. 在邮箱服务商后台确认 SMTP 与 IMAP 地址，常见的组合：

   | 服务 | SMTP | IMAP |
   | --- | --- | --- |
   | QQ 邮箱 | `smtp.qq.com:465` | `imap.qq.com:993` |
   | 163 邮箱 | `smtp.163.com:465` | `imap.163.com:993` |
   | Gmail | `smtp.gmail.com:465` | `imap.gmail.com:993` |
   | Outlook | `smtp.office365.com:587` | `outlook.office365.com:993` |

2. 打开 RabiRoute 的路由页，在「邮件」卡片里填 SMTP 服务器、IMAP 服务器和端口。
3. 「邮箱账号」填完整邮箱地址；「邮箱密码或授权码」填服务商生成的授权码（QQ、163、Gmail 等都要求授权码，不是登录密码）。
4. 发件人地址可以留空，默认使用邮箱账号；需要时补一个显示名。
5. 保存并启用该消息端。

> **当前不支持 STARTTLS。** `SMTP 直连 TLS` 打开时用 `tls.connect` 直连 465 端口；关闭时是**明文**连接，不做 `STARTTLS` 升级。使用 587 端口的服务商（例如 Outlook）在当前版本**无法直接使用**，请改用支持 465 直连 TLS 的端口或线路。明文传输会暴露账号与正文，只建议在完全可信的内网使用。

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

- 自实现最小 SMTP/IMAP 客户端，只用 `node:net`、`node:tls`、`node:crypto`，不引入任何 npm 依赖。
- SMTP 只支持 `AUTH LOGIN`，不支持 `PLAIN`、`CRAM-MD5` 或 `XOAUTH2`；需要 OAuth2 的账号暂时无法使用。
- IMAP 只支持 `LOGIN`（明文口令走 TLS 通道），不做 `STARTTLS`，IMAP 始终直连 TLS。
- 非 ASCII 的 IMAP 用户名按 UTF-8 直接写进引号字符串，没有实现 IMAP 字面量登录。

## 限制

- **不支持 STARTTLS**：只能用 465 直连 TLS 或明文。
- `lastUid` 游标只存在进程内存，不落盘。进程重启后会重新扫描最近一封邮件，靠 `Message-ID` 去重兜底，因此重启后可能出现一次「重扫但被去重」的情况，不会重复投递。
- 首次连接只取当前邮箱里 UID 最大的一封，避免把整个邮箱历史灌进消息流。
- 不下载附件，只用 `[image]` / `[file]` 占位。
- 不处理邮件线程合并，一个发件人地址就是一个会话。
- MIME 只解析一层 `multipart/*` 嵌套（上限 4 层），不处理 `message/rfc822` 内嵌邮件。
