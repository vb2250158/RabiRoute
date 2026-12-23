import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import {
  assertEmailEndpoint,
  buildMimeMessage,
  createEmailDedupe,
  createEmailMessageId,
  createEmailTextVariantSender,
  decodeRfc2047,
  disposeEmailClients,
  dotStuff,
  emailConversationId,
  emailIdentityNamespace,
  emailSenderName,
  emailVariantRecipient,
  encodeRfc2047,
  escapeImapQuotedString,
  formatEmailDate,
  isFatalEmailError,
  isSelfEmail,
  normalizeEmailAddress,
  normalizeEmailBoolean,
  normalizeEmailEndpoint,
  normalizeEmailError,
  normalizeEmailMessage,
  normalizeEmailPort,
  parseEmailAddress,
  parseEmailHeaders,
  parseImapFetchResponse,
  parseImapSearchUids,
  readSmtpReply,
  redactEmailSecret,
  runImapPoll,
  runSmtpTransaction,
  selectEmailUidsToFetch,
  sendEmailMessage,
  stripHtml,
  textFromEmailEvent,
  createEmailLineReader,
  type EmailEndpoint,
  type EmailSocketFactory,
  type EmailSocketLike,
  type EmailSocketTarget
} from "./email.js";

/** 假套接字只做两件事：记录写入、按 handler 同步回包，测试完全不碰网络。 */
class FakeEmailSocket implements EmailSocketLike {
  private readonly emitter = new EventEmitter();
  readonly written: string[] = [];

  constructor(private readonly handler: (line: string, socket: FakeEmailSocket) => void) {}

  on(event: string, listener: (...args: unknown[]) => void): unknown {
    this.emitter.on(event, listener);
    return this;
  }

  removeListener(event: string, listener: (...args: unknown[]) => void): unknown {
    this.emitter.removeListener(event, listener);
    return this;
  }

  write(chunk: string): unknown {
    this.written.push(chunk);
    for (const line of chunk.split("\r\n")) {
      if (line === "") continue;
      this.handler(line, this);
    }
    return true;
  }

  end(): void {
    this.emitter.emit("close");
  }

  destroy(): void {
    this.emitter.emit("close");
  }

  /** 把服务器响应投进读取器。 */
  reply(text: string): void {
    this.emitter.emit("data", Buffer.from(text, "utf8"));
  }
}

function createFakeSmtp(options: { failAuth?: boolean } = {}): {
  commands: string[];
  factory: EmailSocketFactory;
  targets: EmailSocketTarget[];
  socket: FakeEmailSocket;
} {
  const commands: string[] = [];
  const targets: EmailSocketTarget[] = [];
  let inData = false;
  const username = Buffer.from("me@example.com", "utf8").toString("base64");
  const password = Buffer.from("s3cret", "utf8").toString("base64");
  const socket = new FakeEmailSocket((line, self) => {
    if (inData) {
      if (line === ".") {
        inData = false;
        self.reply("250 2.0.0 Ok: queued as ABC123\r\n");
      }
      return;
    }
    commands.push(line);
    if (line === "EHLO rabiroute") self.reply("250-smtp.example.com\r\n250-AUTH LOGIN PLAIN\r\n250 OK\r\n");
    else if (line === "AUTH LOGIN") self.reply("334 VXNlcm5hbWU6\r\n");
    else if (line === username) self.reply("334 UGFzc3dvcmQ6\r\n");
    else if (line === password) {
      self.reply(options.failAuth
        ? "535 5.7.8 Authentication credentials invalid\r\n"
        : "235 2.7.0 Authentication successful\r\n");
    } else if (line.startsWith("MAIL FROM:")) self.reply("250 2.1.0 Ok\r\n");
    else if (line.startsWith("RCPT TO:")) self.reply("250 2.1.5 Ok\r\n");
    else if (line === "DATA") {
      inData = true;
      self.reply("354 End data with <CR><LF>.<CR><LF>\r\n");
    } else if (line === "QUIT") self.reply("221 2.0.0 Bye\r\n");
  });
  queueMicrotask(() => socket.reply("220 smtp.example.com ESMTP\r\n"));
  return {
    commands,
    targets,
    socket,
    factory: target => {
      targets.push(target);
      return socket;
    }
  };
}

const SAMPLE_HEADER = [
  "From: =?UTF-8?B?5bCP5piO?= <alice@example.com>",
  "To: me@example.com",
  "Subject: =?UTF-8?B?5rWL6K+V6YKu5Lu2?=",
  "Date: Wed, 11 Dec 2026 09:30:00 +0800",
  "Message-ID: <abc123@example.com>",
  "In-Reply-To: <prev@example.com>",
  "MIME-Version: 1.0",
  "Content-Type: text/plain; charset=UTF-8",
  "Content-Transfer-Encoding: base64",
  "",
  ""
].join("\r\n");

const SAMPLE_BODY = Buffer.from("你好，这是一封测试邮件。", "utf8").toString("base64");

function createFakeImap(uids: readonly number[] = [7]): {
  commands: string[];
  factory: EmailSocketFactory;
} {
  const commands: string[] = [];
  const fetchResponses = new Map<number, string>();
  for (const uid of uids) {
    const headers = SAMPLE_HEADER;
    const body = SAMPLE_BODY;
    fetchResponses.set(uid, `* 1 FETCH (UID ${uid} RFC822.HEADER {${Buffer.byteLength(headers, "utf8")}}\r\n${headers} BODY[TEXT] {${Buffer.byteLength(body, "utf8")}}\r\n${body})\r\na4 OK FETCH completed\r\n`);
  }
  const socket = new FakeEmailSocket((line, self) => {
    commands.push(line);
    if (line.startsWith("a1 LOGIN ")) self.reply("a1 OK LOGIN completed\r\n");
    else if (line === "a2 SELECT INBOX") self.reply("* 1 EXISTS\r\n* 0 RECENT\r\na2 OK [READ-WRITE] SELECT completed\r\n");
    else if (line.startsWith("a3 UID SEARCH UID ")) self.reply(`* SEARCH ${uids.join(" ")}\r\na3 OK SEARCH completed\r\n`);
    else if (line.startsWith("a4 UID FETCH ")) {
      const uid = Number(line.split(" ")[3]);
      self.reply(fetchResponses.get(uid) ?? "a4 OK FETCH completed\r\n");
    } else if (line === "a5 LOGOUT") self.reply("* BYE\r\na5 OK LOGOUT completed\r\n");
  });
  queueMicrotask(() => socket.reply("* OK IMAP4rev1 ready\r\n"));
  return { commands, factory: () => socket };
}

const endpoint: EmailEndpoint = {
  smtpHost: "smtp.example.com",
  smtpPort: 465,
  smtpSecure: true,
  imapHost: "imap.example.com",
  imapPort: 993,
  username: "me@example.com",
  password: "s3cret",
  from: "me@example.com",
  displayName: "小明"
};

test("QQ 旧配置中的普通密码在建立客户端连接前被拒绝", () => {
  const qq = { ...endpoint, smtpHost: "smtp.qq.com", imapHost: "imap.qq.com", username: "test@qq.com" };
  assert.throws(() => assertEmailEndpoint({ ...qq, password: "test-only" }), /16 位授权码/);
  assert.doesNotThrow(() => assertEmailEndpoint({ ...qq, password: crypto.randomUUID().replaceAll("-", "").slice(0, 16) }));
});

test("缺少必填项时 assertEmailEndpoint 抛出带字段名的错误", () => {
  assert.throws(() => assertEmailEndpoint({}), /emailSmtpHost/);
  assert.throws(() => assertEmailEndpoint({ smtpHost: "smtp.example.com" }), /emailImapHost/);
  assert.throws(() => assertEmailEndpoint({ smtpHost: "s", imapHost: "i" }), /emailUsername/);
  assert.throws(() => assertEmailEndpoint({ smtpHost: "s", imapHost: "i", username: "u" }), /emailPassword/);
  assert.doesNotThrow(() => assertEmailEndpoint(endpoint));
});

test("端口、布尔与发件人字段按边界归一", () => {
  assert.equal(normalizeEmailPort(undefined, 465), 465);
  assert.equal(normalizeEmailPort("587", 465), 587);
  assert.equal(normalizeEmailPort(70000, 993), 993);
  assert.equal(normalizeEmailBoolean(undefined, true), true);
  assert.equal(normalizeEmailBoolean(false, true), false);
  assert.equal(normalizeEmailBoolean("false", true), false);
  assert.equal(normalizeEmailBoolean("1", false), true);

  const normalized = normalizeEmailEndpoint({ username: " me@example.com ", password: "p" });
  assert.equal(normalized.from, "me@example.com");
  assert.equal(normalized.smtpPort, 465);
  assert.equal(normalized.imapPort, 993);
  assert.equal(normalized.smtpSecure, true);

  assert.equal(normalizeEmailAddress("小明 <Me@Example.com>"), "Me@Example.com");
  assert.equal(normalizeEmailAddress("<me@example.com>"), "me@example.com");
  assert.deepEqual(parseEmailAddress("小明 <me@example.com>"), { name: "小明", address: "me@example.com" });
  assert.deepEqual(parseEmailAddress("me@example.com"), { name: "", address: "me@example.com" });
});

test("RFC 2047 编码与解码互为逆运算", () => {
  assert.equal(encodeRfc2047("Hello"), "Hello");
  const encoded = encodeRfc2047("测试邮件主题");
  assert.match(encoded, /^=\?UTF-8\?B\?/);
  assert.equal(decodeRfc2047(encoded), "测试邮件主题");

  const long = "这是一个很长的中文邮件主题用来验证分段编码不会切断 UTF-8 字符";
  const longEncoded = encodeRfc2047(long);
  assert.ok(longEncoded.includes("\r\n "), "长主题应按 RFC 2047 折叠");
  assert.equal(decodeRfc2047(longEncoded), long);

  // 相邻编码字之间的折叠空白必须吞掉，否则中文会被插入多余空格。
  assert.equal(decodeRfc2047("=?UTF-8?B?5L2g?= =?UTF-8?B?5aW9?="), "你好");
  assert.equal(decodeRfc2047("=?UTF-8?Q?=E4=BD=A0=E5=A5=BD?="), "你好");
});

test("MIME 头与正文符合最小合法形状", () => {
  const date = new Date(2026, 11, 11, 9, 30, 0);
  const message = buildMimeMessage({
    from: "me@example.com",
    fromName: "小明",
    to: "you@example.com",
    subject: "测试主题",
    text: "第一行\n第二行",
    date,
    messageId: "<fixed@example.com>"
  });

  const [headerBlock, body] = message.split("\r\n\r\n");
  assert.match(headerBlock, /^From: =\?UTF-8\?B\?/);
  assert.match(headerBlock, /\r\nTo: you@example\.com\r\n/);
  assert.match(headerBlock, /\r\nSubject: =\?UTF-8\?B\?/);
  assert.match(headerBlock, /\r\nDate: \w{3}, 11 Dec 2026 /);
  assert.match(headerBlock, /\r\nMessage-ID: <fixed@example\.com>\r\n/);
  assert.match(headerBlock, /\r\nMIME-Version: 1\.0\r\n/);
  assert.match(headerBlock, /\r\nContent-Type: text\/plain; charset=UTF-8\r\n/);
  assert.match(headerBlock, /\r\nContent-Transfer-Encoding: base64$/);
  assert.equal(Buffer.from(body.replace(/\r\n/g, ""), "base64").toString("utf8"), "第一行\r\n第二行");
  assert.ok(!/[^\r]\n/.test(message), "行尾必须统一为 CRLF");

  assert.match(formatEmailDate(date), /^[A-Z][a-z]{2}, 11 Dec 2026 \d{2}:\d{2}:\d{2} [+-]\d{4}$/);
  assert.match(createEmailMessageId("me@example.com", date, () => "abcdef"), /^<[0-9a-z]+\.abcdef@example\.com>$/);
});

test("dotStuff 只给行首的点加前缀并统一 CRLF", () => {
  assert.equal(dotStuff(".hello\nworld"), "..hello\r\nworld");
  assert.equal(dotStuff("a\r\n.b\r\nc"), "a\r\n..b\r\nc");
  assert.equal(dotStuff("no dots"), "no dots");
});

test("stripHtml 去掉标签与脚本并还原实体", () => {
  assert.equal(stripHtml("<p>你好</p><p>世界</p>"), "你好\n世界");
  assert.equal(stripHtml("<div>A &amp; B&nbsp;C</div>"), "A & B C");
  assert.equal(stripHtml("<style>.a{color:red}</style><b>正文</b>"), "正文");
  assert.equal(stripHtml("a<br>b"), "a\nb");
  assert.equal(stripHtml(""), "");
});

test("IMAP FETCH 响应按字面量切出头部与正文", () => {
  const response = `* 1 FETCH (UID 7 RFC822.HEADER {${Buffer.byteLength(SAMPLE_HEADER)}}\r\n${SAMPLE_HEADER} BODY[TEXT] {${Buffer.byteLength(SAMPLE_BODY)}}\r\n${SAMPLE_BODY})\r\na4 OK FETCH completed\r\n`;
  const messages = parseImapFetchResponse(response);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].uid, 7);
  assert.match(messages[0].headers, /Message-ID: <abc123@example\.com>/);
  assert.equal(messages[0].body, SAMPLE_BODY);

  // 正文里出现右括号与 tag 样式的文本不能被当成结构。
  const trickyBody = "line )\r\na4 OK not a tag";
  const tricky = `* 1 FETCH (UID 9 RFC822.HEADER {0}\r\n BODY[TEXT] {${Buffer.byteLength(trickyBody)}}\r\n${trickyBody})\r\na4 OK FETCH completed\r\n`;
  const [parsed] = parseImapFetchResponse(tricky);
  assert.equal(parsed.uid, 9);
  assert.equal(parsed.body, trickyBody);
});

test("UID 搜索与游标过滤：首次只取最近一封", () => {
  assert.deepEqual(parseImapSearchUids("* SEARCH 3 5 9\r\na3 OK SEARCH completed\r\n"), [3, 5, 9]);
  assert.deepEqual(parseImapSearchUids("* SEARCH\r\na3 OK SEARCH completed\r\n"), []);
  assert.deepEqual(selectEmailUidsToFetch([3, 5, 9], 0), [9]);
  assert.deepEqual(selectEmailUidsToFetch([3, 5, 6], 5), [6]);
  assert.deepEqual(selectEmailUidsToFetch([5], 5), []);
  assert.deepEqual(selectEmailUidsToFetch([6, 6, 7], 5), [6, 7]);
});

test("邮件归一：纯文本、HTML 降级与附件占位", () => {
  const plain = normalizeEmailMessage({ headers: SAMPLE_HEADER, body: SAMPLE_BODY });
  assert.equal(plain.from.address, "alice@example.com");
  assert.equal(plain.from.name, "小明");
  assert.equal(plain.subject, "测试邮件");
  assert.equal(plain.messageId, "abc123@example.com");
  assert.equal(plain.inReplyTo, "prev@example.com");
  assert.equal(plain.text, "你好，这是一封测试邮件。");
  assert.equal(textFromEmailEvent(plain), "你好，这是一封测试邮件。");

  const htmlOnly = [
    "From: bob@example.com",
    "Subject: html",
    "Message-ID: <h1@example.com>",
    "Content-Type: text/html; charset=UTF-8",
    "",
    "",
    "<p>HTML 正文</p>"
  ].join("\r\n");
  assert.equal(normalizeEmailMessage(htmlOnly).text, "HTML 正文");

  const multipart = [
    "From: bob@example.com",
    "Subject: mixed",
    "MIME-Version: 1.0",
    'Content-Type: multipart/mixed; boundary="X"',
    "",
    "",
    "--X",
    "Content-Type: text/plain; charset=UTF-8",
    "",
    "正文",
    "--X",
    "Content-Type: image/png",
    "Content-Transfer-Encoding: base64",
    "",
    "iVBORw0KGgo=",
    "--X",
    'Content-Type: application/pdf; name="a.pdf"',
    "Content-Disposition: attachment; filename=\"a.pdf\"",
    "",
    "JVBERi0=",
    "--X--",
    ""
  ].join("\r\n");
  const parsed = normalizeEmailMessage(multipart);
  assert.equal(parsed.text, "正文");
  assert.deepEqual(parsed.attachments, ["[image]", "[file]"]);
  assert.equal(textFromEmailEvent(parsed), "正文 [image] [file]");

  assert.deepEqual(parseEmailHeaders("Subject: a\r\n B"), { subject: "a B" });
  assert.equal(textFromEmailEvent(undefined), "");
  assert.equal(textFromEmailEvent({}), "");
});

test("会话键、身份命名空间与发件人姓名", () => {
  assert.equal(emailConversationId("Alice@Example.com"), "mail:alice@example.com");
  assert.equal(emailConversationId(""), "");
  assert.equal(emailIdentityNamespace("me@example.com"), "mailbox:me@example.com");
  assert.equal(emailIdentityNamespace("  "), undefined);
  assert.equal(emailSenderName({ name: "小明", address: "a@b.c" }), "小明");
  assert.equal(emailSenderName({ address: "a@b.c" }), "a@b.c");
  assert.equal(emailSenderName(undefined), undefined);
});

test("自己发出的邮件标记 isSelf", () => {
  assert.equal(isSelfEmail("me@example.com", ["me@example.com", "alias@example.com"]), true);
  assert.equal(isSelfEmail({ address: "ME@example.com" }, ["me@example.com"]), true);
  assert.equal(isSelfEmail("alias@example.com", ["me@example.com", "alias@example.com"]), true);
  assert.equal(isSelfEmail("other@example.com", ["me@example.com"]), false);
  assert.equal(isSelfEmail("", ["me@example.com"]), false);
});

test("Message-ID 去重表有容量上限并淘汰最旧键", () => {
  const dedupe = createEmailDedupe(2);
  assert.equal(dedupe.admit("a"), true);
  assert.equal(dedupe.admit("a"), false);
  assert.equal(dedupe.admit("b"), true);
  assert.equal(dedupe.admit("c"), true);
  assert.equal(dedupe.size(), 2);
  assert.equal(dedupe.admit("a"), true, "最旧的键被淘汰后可以重新入站");
  assert.equal(dedupe.admit(undefined), true);
  assert.equal(dedupe.admit(""), true);
});

test("错误归一与致命错误判定", () => {
  assert.equal(normalizeEmailError(new Error("boom")), "boom");
  assert.equal(normalizeEmailError({ code: "ECONNREFUSED", message: "refused" }), "ECONNREFUSED: refused");
  assert.equal(normalizeEmailError("plain"), "plain");
  assert.equal(isFatalEmailError({ code: 535 }), true);
  assert.equal(isFatalEmailError({ code: 421 }), false);
  assert.equal(isFatalEmailError(new Error("network")), false);
  assert.equal(escapeImapQuotedString('a"b\\c'), 'a\\"b\\\\c');
  assert.equal(redactEmailSecret("auth failed for s3cret", "s3cret"), "auth failed for <redacted>");
  assert.equal(redactEmailSecret("plain", ""), "plain");
});

test("SMTP 会话按标准顺序完成发送", async () => {
  const fake = createFakeSmtp();
  const result = await sendEmailMessage(endpoint, { to: "you@example.com", text: "你好" }, {
    socketFactory: fake.factory,
    date: new Date("2026-12-11T09:30:00+08:00"),
    messageId: "<sent@example.com>"
  });

  assert.deepEqual(result, { messageId: "<sent@example.com>" });
  const base64Password = Buffer.from("s3cret", "utf8").toString("base64");

  assert.deepEqual(fake.commands, [
    "EHLO rabiroute",
    "AUTH LOGIN",
    Buffer.from("me@example.com", "utf8").toString("base64"),
    base64Password,
    "MAIL FROM:<me@example.com>",
    "RCPT TO:<you@example.com>",
    "DATA",
    "QUIT"
  ]);
  assert.deepEqual(fake.targets, [{ host: "smtp.example.com", port: 465, secure: true }]);

  const dataWrite = fake.socket.written.find(chunk => chunk.startsWith("From: "));
  assert.ok(dataWrite, "DATA 必须写入 MIME 正文");
  assert.match(dataWrite, /^From: .*\r\nTo: you@example\.com\r\n/);
  assert.ok(fake.socket.written.some(chunk => chunk.endsWith("\r\n.\r\n")), "正文必须以单独的 . 行结束");
});

test("SMTP 认证失败抛 EmailAuthError", async () => {
  const fake = createFakeSmtp({ failAuth: true });
  await assert.rejects(
    () => sendEmailMessage(endpoint, { to: "you@example.com", text: "hi" }, { socketFactory: fake.factory }),
    (error: unknown) => {
      assert.equal(isFatalEmailError(error), true);
      return /SMTP 认证失败/.test(normalizeEmailError(error));
    }
  );
});

test("SMTP 缺收件人或正文时不建立连接", async () => {
  let connected = 0;
  const factory: EmailSocketFactory = () => {
    connected += 1;
    return createFakeSmtp().socket;
  };
  await assert.rejects(() => sendEmailMessage(endpoint, { to: "", text: "hi" }, { socketFactory: factory }), /recipient/);
  await assert.rejects(() => sendEmailMessage(endpoint, { to: "you@example.com", text: "   " }, { socketFactory: factory }), /text/);
  assert.equal(connected, 0);
});

test("SMTP 多行回复按最后一行判定状态", async () => {
  const socket = new FakeEmailSocket(() => { /* 手动回包 */ });
  const reader = createEmailLineReader(socket, 1000);
  const pending = readSmtpReply(reader);
  socket.reply("250-smtp.example.com\r\n250-SIZE 10240000\r\n250 OK\r\n");
  const reply = await pending;
  assert.equal(reply.code, 250);
  assert.equal(reply.lines.length, 3);
  reader.dispose();
});

test("IMAP 轮询按 LOGIN → SELECT → SEARCH → FETCH → LOGOUT 执行", async () => {
  const fake = createFakeImap([7]);
  const result = await runImapPoll({ endpoint, socketFactory: fake.factory });

  assert.equal(result.lastUid, 7);
  assert.equal(result.messages.length, 1);
  assert.deepEqual(fake.commands, [
    'a1 LOGIN "me@example.com" "s3cret"',
    "a2 SELECT INBOX",
    "a3 UID SEARCH UID 1:*",
    "a4 UID FETCH 7 (UID RFC822.HEADER BODY.PEEK[TEXT])",
    "a5 LOGOUT"
  ]);
  const parsed = normalizeEmailMessage(result.messages[0]);
  assert.equal(parsed.subject, "测试邮件");
  assert.equal(parsed.text, "你好，这是一封测试邮件。");
});

test("IMAP 增量轮询只请求游标之后的 UID", async () => {
  const fake = createFakeImap([7, 8]);
  const result = await runImapPoll({ endpoint, lastUid: 7, socketFactory: fake.factory });
  assert.equal(result.lastUid, 8);
  assert.deepEqual(fake.commands.slice(2, 4), [
    "a3 UID SEARCH UID 8:*",
    "a4 UID FETCH 8 (UID RFC822.HEADER BODY.PEEK[TEXT])"
  ]);
});

test("IMAP LOGIN 失败抛致命认证错误", async () => {
  const socket = new FakeEmailSocket((line, self) => {
    if (line.startsWith("a1 LOGIN ")) self.reply("a1 NO [AUTHENTICATIONFAILED] Invalid credentials\r\n");
  });
  queueMicrotask(() => socket.reply("* OK IMAP4rev1 ready\r\n"));
  await assert.rejects(
    () => runImapPoll({ endpoint, socketFactory: () => socket }),
    (error: unknown) => {
      assert.equal(isFatalEmailError(error), true);
      return /IMAP LOGIN 失败/.test(normalizeEmailError(error));
    }
  );
});

test("Agent 主动发送缺收件人或正文时抛明确错误", async () => {
  const sends: unknown[] = [];
  const sender = createEmailTextVariantSender({
    endpoint: () => endpoint,
    send: async (...args) => {
      sends.push(args);
      return { messageId: "should-not-be-used" };
    }
  });

  await assert.rejects(() => sender({ target: { conversationId: "   " }, data: { text: "你好" } }), /Missing email recipient address/);
  await assert.rejects(() => sender({ target: { conversationId: "you@example.com" }, data: { text: "   " } }), /Missing email message text/);
  assert.equal(sends.length, 0, "参数不合法时不得发起发送");
});

test("Agent 主动发送接受地址或 mail: 会话键并返回 messageId", async () => {
  const sent: Array<{ endpoint: EmailEndpoint; params: unknown }> = [];
  const sender = createEmailTextVariantSender({
    endpoint: () => endpoint,
    send: async (target, params) => {
      sent.push({ endpoint: target, params });
      return { messageId: "<variant@example.com>" };
    }
  });

  assert.equal(emailVariantRecipient({ target: { conversationId: "mail:You@Example.com" }, data: {} }), "You@Example.com");
  const result = await sender({ target: { conversationId: "mail:you@example.com" }, data: { text: "回复正文" } });
  assert.deepEqual(result, { messageId: "<variant@example.com>", conversationKey: "you@example.com" });
  assert.deepEqual(sent, [{ endpoint, params: { to: "you@example.com", text: "回复正文" } }]);
});

test("disposeEmailClients 可重复调用且不影响后续发送", async () => {
  disposeEmailClients();
  disposeEmailClients();
  const fake = createFakeSmtp();
  const result = await sendEmailMessage(endpoint, { to: "you@example.com", text: "hi" }, {
    socketFactory: fake.factory,
    messageId: "<after-dispose@example.com>"
  });
  assert.equal(result.messageId, "<after-dispose@example.com>");
});

test("runSmtpTransaction 可独立驱动协议步骤", async () => {
  const fake = createFakeSmtp();
  await runSmtpTransaction({
    endpoint,
    to: "you@example.com",
    message: "Subject: test\r\n\r\nbody",
    socketFactory: fake.factory
  });
  assert.ok(fake.commands.includes("MAIL FROM:<me@example.com>"));
  assert.ok(fake.commands.includes("RCPT TO:<you@example.com>"));
});


import { mailProfile, oauthServers, passwordSettings } from "./providers.js";

test("账号登录只采用当前域名的配置，官方授权不接受旧密码", () => {
  const qq = passwordSettings(" person@QQ.COM ", "code");
  assert.equal(qq?.emailImapHost, "imap.qq.com");
  assert.equal(qq?.emailSmtpHost, "smtp.qq.com");
  assert.equal(qq?.emailOAuthRef, "");
  assert.equal(passwordSettings("person@gmail.com", "abcd efgh ijkl mnop")?.emailPassword, "abcdefghijklmnop");
  assert.equal(passwordSettings("person@outlook.com", "code"), undefined);
  assert.equal(oauthServers("microsoft", "person@outlook.com").emailSmtpPort, 587);
  assert.equal(oauthServers("microsoft", "person@corp.example").emailSmtpHost, "smtp.office365.com");
  assert.equal(passwordSettings("person@gmail.com.other", "code"), undefined);
  assert.equal(passwordSettings("me@custom.example", "code", { ...qq!, emailSmtpPort: 65536 }), undefined);
  assert.equal(passwordSettings("me@custom.example", "code", { ...qq!, emailSmtpHost: "custom.example" })?.emailSmtpHost, "custom.example");
  for (const domain of ["foxmail.com","163.com","126.com","yeah.net","icloud.com","yahoo.com","aol.com","gmx.com","zoho.com","fastmail.com","139.com","189.cn"]) {
    const settings = mailProfile("me@" + domain)?.settings;
    assert.equal(settings?.emailImapPort, 993);
    assert.equal(settings?.emailSmtpSecure, settings?.emailSmtpPort === 465);
  }
});

test("SMTP 拒绝未提供 STARTTLS 的服务器，绝不继续认证", async () => {
  const fake = createFakeSmtp();
  await assert.rejects(runSmtpTransaction({ endpoint: { ...endpoint, smtpSecure: false, smtpPort: 587 },
    message: "test", to: "you@example.com", socketFactory: fake.factory, timeoutMs: 250 }), /STARTTLS/);
  assert.deepEqual(fake.commands, ["EHLO rabiroute"]);
});

test("OAuth 失效不回退密码，拒绝换服务器前发送凭据", async () => {
  await assert.rejects(runImapPoll({
    endpoint: { ...endpoint, oauthRef: "invalid", authorize: async () => { throw new Error("private"); } },
    socketFactory: () => { throw new Error("unexpected socket"); }
  }), /重新授权/);
});

test("IMAP 和 SMTP 仅使用 XOAUTH2，不发送旧密码", async () => {
  const oauth = { ...endpoint, oauthRef: "test", authorize: async () => "test-response" };
  const imap = new FakeEmailSocket((line, self) => {
    if (line === "a1 AUTHENTICATE XOAUTH2") self.reply("+ \r\n");
    if (line === "test-response") self.reply("a1 OK authenticated\r\n");
    if (line === "a2 SELECT INBOX") self.reply("a2 OK selected\r\n");
    if (line.startsWith("a3 UID SEARCH")) self.reply("* SEARCH\r\na3 OK done\r\n");
    if (line === "a4 LOGOUT") self.reply("a4 OK done\r\n");
  });
  await runImapPoll({ endpoint: oauth, timeoutMs: 250, socketFactory: () => {
    queueMicrotask(() => imap.reply("* OK ready\r\n")); return imap;
  } });
  assert.ok(!imap.written.join("").includes(endpoint.password));
  const smtp = new FakeEmailSocket((line, self) => {
    if (line === "EHLO rabiroute") self.reply("250 AUTH XOAUTH2\r\n");
    if (line === "AUTH XOAUTH2 test-response") self.reply("535 refused\r\n");
  });
  await assert.rejects(runSmtpTransaction({ endpoint: oauth, to: "you@example.com", message: "test", timeoutMs: 250,
    socketFactory: () => { queueMicrotask(() => smtp.reply("220 ready\r\n")); return smtp; } }), /OAuth/);
  assert.ok(!smtp.written.join("").includes("AUTH LOGIN"));
});
