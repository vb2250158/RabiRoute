import assert from "node:assert/strict";
import test from "node:test";
import {
  assertIrcEndpoint,
  createIrcDedupe,
  createIrcTextVariantSender,
  DEFAULT_IRC_MAX_BYTES,
  DEFAULT_IRC_PORT,
  DEFAULT_IRC_TLS_PORT,
  disposeIrcClients,
  ircEndpointKey,
  ircHandshakeLines,
  ircIdentifyLine,
  ircIdentityNamespace,
  ircJoinLines,
  ircMessageId,
  ircPongLine,
  ircTargetFromConversationKey,
  isIrcChannelTarget,
  isSelfIrcNick,
  normalizeIrcChannels,
  normalizeIrcError,
  normalizeIrcPort,
  normalizeIrcTls,
  parseIrcLine,
  recordFromIrcPrivmsg,
  redactIrcText,
  registerIrcInboundTransport,
  sendIrcMessage,
  sessionKeyFromIrcTarget,
  splitIrcMessage,
  textFromIrcPrivmsg,
  unregisterIrcInboundTransport,
  type IrcEndpoint,
  type IrcTransport,
  type IrcTransportEvents,
  type IrcTransportFactory
} from "./irc.js";

const endpoint: IrcEndpoint = {
  host: "irc.example.org",
  port: DEFAULT_IRC_TLS_PORT,
  tls: true,
  nick: "RabiBot",
  channels: ["#rabi", "&local"],
  serverPassword: "server-secret",
  nickPassword: "nickserv-secret"
};

function configured(overrides: Partial<IrcEndpoint> = {}): IrcEndpoint {
  return { ...endpoint, ...overrides };
}

type FakeTransportHarness = {
  factory: IrcTransportFactory;
  written: string[];
  events(): IrcTransportEvents;
  endCount(): number;
};

/** 假传输只收集写入内容并暴露事件入口，单测全程不碰真实套接字。 */
function fakeTransport(): FakeTransportHarness {
  const written: string[] = [];
  let handlers: IrcTransportEvents | undefined;
  let closed = false;
  let ends = 0;
  const factory: IrcTransportFactory = (_endpoint, events) => {
    handlers = events;
    const transport: IrcTransport = {
      write(data) {
        written.push(data);
      },
      end() {
        ends += 1;
        closed = true;
      },
      get closed() {
        return closed;
      }
    };
    return transport;
  };
  return {
    factory,
    written,
    events() {
      assert.ok(handlers, "工厂必须先被调用");
      return handlers;
    },
    endCount: () => ends
  };
}

// ---------------------------------------------------------------------------
// 配置与错误归一
// ---------------------------------------------------------------------------

test("缺少主机或昵称时 assertIrcEndpoint 抛出带字段名的错误", () => {
  assert.throws(() => assertIrcEndpoint({}), /ircHost/);
  assert.throws(() => assertIrcEndpoint({ host: "   ", nick: "rabi" }), /ircHost/);
  assert.throws(() => assertIrcEndpoint({ host: "irc.example.org" }), /ircNick/);
  assert.throws(() => assertIrcEndpoint({ host: "irc.example.org", nick: "  " }), /ircNick/);
  assert.doesNotThrow(() => assertIrcEndpoint({ host: "irc.example.org", nick: "rabi" }));
});

test("端口按 TLS 取默认值，TLS 开关容忍字符串与数字", () => {
  assert.equal(normalizeIrcPort(undefined, false), DEFAULT_IRC_PORT);
  assert.equal(normalizeIrcPort(undefined, true), DEFAULT_IRC_TLS_PORT);
  assert.equal(normalizeIrcPort(0, true), DEFAULT_IRC_TLS_PORT);
  assert.equal(normalizeIrcPort("", false), DEFAULT_IRC_PORT);
  assert.equal(normalizeIrcPort(6669, false), 6669);
  assert.equal(normalizeIrcPort("70000", true), 65535);
  assert.equal(normalizeIrcPort(-1, false), DEFAULT_IRC_PORT);

  assert.equal(normalizeIrcTls(true), true);
  assert.equal(normalizeIrcTls(false), false);
  assert.equal(normalizeIrcTls("true"), true);
  assert.equal(normalizeIrcTls(" TLS "), true);
  assert.equal(normalizeIrcTls("false"), false);
  assert.equal(normalizeIrcTls(1), true);
  assert.equal(normalizeIrcTls(0), false);
  assert.equal(normalizeIrcTls(undefined), false);
});

test("频道清单只保留 #/& 目标并去重", () => {
  assert.deepEqual(normalizeIrcChannels("#rabi, &local ,#rabi"), ["#rabi", "&local"]);
  assert.deepEqual(normalizeIrcChannels("rabi,#chat"), ["#chat"]);
  assert.deepEqual(normalizeIrcChannels(["#a", "#a", "bob"]), ["#a"]);
  assert.deepEqual(normalizeIrcChannels(""), []);
  assert.deepEqual(normalizeIrcChannels(undefined), []);
});

test("错误归一覆盖 Error、字符串和带错误码对象", () => {
  assert.equal(normalizeIrcError(new Error("boom")), "boom");
  const coded = Object.assign(new Error("ECONNREFUSED"), { code: "ECONNREFUSED" });
  assert.equal(normalizeIrcError(coded), "ECONNREFUSED: ECONNREFUSED");
  assert.equal(normalizeIrcError("plain failure"), "plain failure");
  assert.equal(normalizeIrcError({ code: "ETIMEDOUT", message: "connect timed out" }), "ETIMEDOUT: connect timed out");
  assert.equal(normalizeIrcError({ message: "shaped" }), "shaped");
  assert.equal(normalizeIrcError(null), "null");
});

test("日志脱敏遮蔽已知口令与 PASS/IDENTIFY 后的任意内容", () => {
  const redacted = redactIrcText(
    `PASS server-secret NICK rabi IDENTIFY nickserv-secret trailing server-secret`,
    endpoint.serverPassword,
    endpoint.nickPassword
  );
  assert.equal(redacted.includes("server-secret"), false);
  assert.equal(redacted.includes("nickserv-secret"), false);
  // 未登记口令时仍按命令遮蔽，避免换配置后漏出。
  assert.equal(redactIrcText("PASS other-secret"), "PASS <secret>");
  assert.equal(redactIrcText("PRIVMSG NickServ :IDENTIFY 12345"), "PRIVMSG NickServ :IDENTIFY <secret>");
});

// ---------------------------------------------------------------------------
// 行解析
// ---------------------------------------------------------------------------

test("解析带前缀的 PRIVMSG，trailing 保留内部空格", () => {
  const parsed = parseIrcLine(":alice!user@example.org PRIVMSG #rabi :hello there friend\r\n");
  assert.ok(parsed);
  assert.equal(parsed.command, "PRIVMSG");
  assert.equal(parsed.nick, "alice");
  assert.equal(parsed.user, "user");
  assert.equal(parsed.host, "example.org");
  assert.equal(parsed.prefix, "alice!user@example.org");
  assert.deepEqual(parsed.params, ["#rabi"]);
  assert.equal(parsed.trailing, "hello there friend");
});

test("解析去掉 IRCv3 tags、大写化命令并保留多个参数", () => {
  const parsed = parseIrcLine("@time=2026-01-01T00:00:00Z :srv 001 rabi :Welcome");
  assert.ok(parsed);
  assert.equal(parsed.command, "001");
  assert.equal(parsed.host, "srv");
  assert.deepEqual(parsed.params, ["rabi"]);
  assert.equal(parsed.trailing, "Welcome");

  const multi = parseIrcLine(":srv MODE #rabi +o alice");
  assert.ok(multi);
  assert.deepEqual(multi.params, ["#rabi", "+o", "alice"]);
  assert.equal(multi.trailing, undefined);
});

test("空行与只有前缀的行不产生解析结果", () => {
  assert.equal(parseIrcLine(""), null);
  assert.equal(parseIrcLine("   "), null);
  assert.equal(parseIrcLine(":only-prefix"), null);
  assert.equal(parseIrcLine("@only-tags"), null);
});

test("PING token 在参数位或 trailing 位都能回 PONG", () => {
  assert.equal(ircPongLine(parseIrcLine("PING :abc123")), "PONG :abc123");
  assert.equal(ircPongLine(parseIrcLine("PING abc123")), "PONG :abc123");
  assert.equal(ircPongLine(parseIrcLine("PING")), "PONG :");
  assert.equal(ircPongLine(parseIrcLine(":srv NOTICE rabi :hi")), undefined);
  assert.equal(ircPongLine(null), undefined);
});

// ---------------------------------------------------------------------------
// 消息归一
// ---------------------------------------------------------------------------

test("普通 PRIVMSG 归一保留正文", () => {
  assert.equal(
    textFromIrcPrivmsg(parseIrcLine(":alice!u@h PRIVMSG #rabi : 你好 ")),
    "你好"
  );
});

test("CTCP ACTION 归一为 * nick 正文，其他 CTCP 不进消息流", () => {
  assert.equal(
    textFromIrcPrivmsg(parseIrcLine(":alice!u@h PRIVMSG #rabi :\u0001ACTION waves hello\u0001")),
    "* alice waves hello"
  );
  assert.equal(
    textFromIrcPrivmsg(parseIrcLine(":alice!u@h PRIVMSG #rabi :\u0001ACTION\u0001")),
    "* alice"
  );
  for (const ctcp of ["\u0001VERSION\u0001", "\u0001TIME\u0001", "\u0001PING 12345\u0001"]) {
    assert.equal(textFromIrcPrivmsg(parseIrcLine(`:alice!u@h PRIVMSG #rabi :${ctcp}`)), "");
  }
});

test("NOTICE 与空正文不产生消息文本", () => {
  assert.equal(textFromIrcPrivmsg(parseIrcLine(":srv NOTICE rabi :motd")), "");
  assert.equal(textFromIrcPrivmsg(parseIrcLine(":alice!u@h PRIVMSG #rabi :")), "");
  assert.equal(textFromIrcPrivmsg(undefined), "");
  assert.equal(textFromIrcPrivmsg(null), "");
});

test("频道与私聊的会话键、目标还原互相对应", () => {
  assert.equal(isIrcChannelTarget("#rabi"), true);
  assert.equal(isIrcChannelTarget("&local"), true);
  assert.equal(isIrcChannelTarget("alice"), false);
  assert.equal(isIrcChannelTarget(""), false);

  assert.equal(sessionKeyFromIrcTarget("#rabi"), "channel:#rabi");
  assert.equal(sessionKeyFromIrcTarget("&local"), "channel:&local");
  assert.equal(sessionKeyFromIrcTarget("alice"), "dm:alice");
  assert.equal(sessionKeyFromIrcTarget("   "), "");

  assert.equal(ircTargetFromConversationKey("channel:#rabi"), "#rabi");
  assert.equal(ircTargetFromConversationKey("dm:alice"), "alice");
  assert.equal(ircTargetFromConversationKey("#rabi"), "#rabi");
  assert.equal(ircTargetFromConversationKey(""), "");
});

test("自回环按昵称大小写不敏感判定", () => {
  assert.equal(isSelfIrcNick("RabiBot", "rabibot"), true);
  assert.equal(isSelfIrcNick("rabibot", "RabiBot"), true);
  assert.equal(isSelfIrcNick("alice", "RabiBot"), false);
  assert.equal(isSelfIrcNick("", "RabiBot"), false);
  assert.equal(isSelfIrcNick(undefined, "RabiBot"), false);
  assert.equal(isSelfIrcNick("RabiBot", ""), false);
});

test("频道 PRIVMSG 归一成频道会话记录", () => {
  const parsed = parseIrcLine(":alice!user@example.org PRIVMSG #rabi :hello");
  const record = recordFromIrcPrivmsg(parsed, endpoint, new Date("2026-01-01T00:00:00Z"));
  assert.ok(record);
  assert.equal(record.adapterType, "irc");
  assert.equal(record.endpointType, "irc");
  assert.equal(record.conversationId, "channel:#rabi");
  assert.equal(record.chatId, "#rabi");
  assert.equal(record.groupId, "#rabi");
  assert.equal(record.senderId, "alice");
  assert.equal(record.senderStableId, "alice");
  assert.equal(record.senderName, "alice");
  assert.equal(record.senderIdentityTrusted, true);
  assert.equal(record.identityNamespace, "server:irc.example.org:6697");
  assert.equal(record.rawMessage, "hello");
  assert.equal(record.messageType, "text");
  assert.equal(record.isSelf, false);
  assert.equal(record.time, 1767225600);
  assert.deepEqual(record.segments, [{ type: "text", data: { text: "hello" } }]);
});

test("私聊 PRIVMSG 用对话方昵称做会话键，自己发的标记 isSelf", () => {
  const inbound = recordFromIrcPrivmsg(
    parseIrcLine(":alice!user@example.org PRIVMSG RabiBot :hi rabi"),
    endpoint
  );
  assert.ok(inbound);
  assert.equal(inbound.conversationId, "dm:alice");
  assert.equal(inbound.chatId, "alice");
  assert.equal(inbound.groupId, undefined);
  assert.equal(inbound.isSelf, false);

  const echo = recordFromIrcPrivmsg(
    parseIrcLine(":rabibot!bot@example.org PRIVMSG #rabi :my own line"),
    endpoint
  );
  assert.ok(echo);
  assert.equal(echo.isSelf, true);
  assert.equal(echo.conversationId, "channel:#rabi");

  assert.equal(recordFromIrcPrivmsg(parseIrcLine(":srv NOTICE rabi :motd"), endpoint), null);
  assert.equal(recordFromIrcPrivmsg(null, endpoint), null);
  assert.equal(recordFromIrcPrivmsg(parseIrcLine(":alice!u@h PRIVMSG"), endpoint), null);
});

test("身份命名空间只含服务器与端口，不含凭据", () => {
  assert.equal(ircIdentityNamespace({ host: "IRC.Example.ORG", port: 6667, tls: false }), "server:irc.example.org:6667");
  assert.equal(ircIdentityNamespace({ host: "irc.example.org", port: 0, tls: true }), "server:irc.example.org:6697");
});

// ---------------------------------------------------------------------------
// 去重与分片
// ---------------------------------------------------------------------------

test("消息标识由 time/target/nick/text 决定，同样的输入得到同样的键", () => {
  const first = ircMessageId(1767225600, "#rabi", "alice", "hello");
  const second = ircMessageId(1767225600, "#rabi", "alice", "hello");
  const other = ircMessageId(1767225600, "#rabi", "alice", "hello!");
  assert.equal(first, second);
  assert.notEqual(first, other);
  assert.match(first, /^irc-[0-9a-f]{16}$/);
});

test("去重表重复仅首次准入，超过上限淘汰最旧键", () => {
  const dedupe = createIrcDedupe(500);
  assert.equal(dedupe.admit("a"), true);
  assert.equal(dedupe.admit("a"), false);
  assert.equal(dedupe.size(), 1);
  assert.equal(dedupe.admit(undefined), true, "无键的消息不被去重");

  const small = createIrcDedupe(2);
  assert.equal(small.admit("a"), true);
  assert.equal(small.admit("b"), true);
  assert.equal(small.admit("c"), true);
  assert.equal(small.size(), 2);
  assert.equal(small.admit("a"), true, "最旧键被淘汰后可以重新准入");
  assert.equal(small.admit("c"), false);
});

test("长文本按字节预算切分且不劈开多字节字符", () => {
  assert.equal(DEFAULT_IRC_MAX_BYTES, 400);
  // 每个汉字 3 字节，10 字节预算只能放 3 个。
  assert.deepEqual(splitIrcMessage("一二三四", 10), ["一二三", "四"]);
  assert.deepEqual(splitIrcMessage("abc", 10), ["abc"]);
  assert.deepEqual(splitIrcMessage("  ", 10), []);
  assert.deepEqual(splitIrcMessage("", 10), []);

  const lines = splitIrcMessage("第一行\n第二行");
  assert.deepEqual(lines, ["第一行", "第二行"]);

  const long = splitIrcMessage("a".repeat(950));
  assert.equal(long.length, 3);
  for (const line of long) {
    assert.ok(Buffer.byteLength(line, "utf8") <= DEFAULT_IRC_MAX_BYTES);
  }
  assert.equal(long.join(""), "a".repeat(950));
});

// ---------------------------------------------------------------------------
// 握手命令
// ---------------------------------------------------------------------------

test("握手行按 PASS/NICK/USER 次序构造，无服务器密码时省略 PASS", () => {
  assert.deepEqual(ircHandshakeLines(endpoint), [
    "PASS server-secret",
    "NICK RabiBot",
    "USER RabiBot 0 * :RabiRoute"
  ]);
  assert.deepEqual(ircHandshakeLines(configured({ serverPassword: undefined })), [
    "NICK RabiBot",
    "USER RabiBot 0 * :RabiRoute"
  ]);
  assert.throws(() => ircHandshakeLines(configured({ nick: "  " })), /ircNick/);
});

test("JOIN 与 NickServ IDENTIFY 只在确有目标时产生", () => {
  assert.deepEqual(ircJoinLines(["#rabi", "&local"]), ["JOIN #rabi", "JOIN &local"]);
  assert.deepEqual(ircJoinLines(["alice"]), []);
  assert.equal(ircIdentifyLine("nickserv-secret"), "PRIVMSG NickServ :IDENTIFY nickserv-secret");
  assert.equal(ircIdentifyLine("   "), undefined);
  assert.equal(ircIdentifyLine(undefined), undefined);
});

test("连接键把 host 折叠大小写并体现在协议上", () => {
  assert.equal(ircEndpointKey(endpoint), "tls://irc.example.org:6697/rabibot");
  assert.equal(
    ircEndpointKey({ host: "IRC.Example.ORG", port: 6667, tls: false, nick: "RabiBot" }),
    "tcp://irc.example.org:6667/rabibot"
  );
});

// ---------------------------------------------------------------------------
// 出站
// ---------------------------------------------------------------------------

test("组包失败时抛错并保持错误消息明确", async () => {
  const harness = fakeTransport();
  await assert.rejects(
    () => sendIrcMessage(configured({ host: "   " }), { target: "#rabi", text: "hi" }, { transportFactory: harness.factory }),
    /ircHost/
  );
  await assert.rejects(
    () => sendIrcMessage(endpoint, { target: "   ", text: "hi" }, { transportFactory: harness.factory }),
    /IRC target/
  );
  await assert.rejects(
    () => sendIrcMessage(endpoint, { target: "#rabi", text: "   " }, { transportFactory: harness.factory }),
    /IRC message text/
  );
  assert.deepEqual(harness.written, [], "参数不合法时不得写入任何命令");
});

test("注册完成后按 PRIVMSG 逐行写出并返回消息标识", async () => {
  disposeIrcClients();
  const harness = fakeTransport();
  const target = configured({ nick: "RabiBotSend1", channels: ["#rabi"] });

  const pending = sendIrcMessage(target, { target: "channel:#rabi", text: "你好 IRC" }, { transportFactory: harness.factory });
  const events = harness.events();
  events.onConnect();
  assert.deepEqual(harness.written.slice(0, 3), [
    "PASS server-secret\r\n",
    "NICK RabiBotSend1\r\n",
    "USER RabiBotSend1 0 * :RabiRoute\r\n"
  ]);

  events.onData(":srv 001 RabiBotSend1 :Welcome\r\n");
  const result = await pending;

  assert.deepEqual(harness.written.slice(3, 5), ["JOIN #rabi\r\n", "PRIVMSG NickServ :IDENTIFY nickserv-secret\r\n"]);
  assert.equal(harness.written[5], "PRIVMSG #rabi :你好 IRC\r\n");
  assert.ok(result.messageId);
  assert.match(result.messageId, /^irc-[0-9a-f]{16}$/);
  assert.deepEqual(result.raw, { target: "#rabi", lines: ["你好 IRC"] });

  disposeIrcClients();
  assert.equal(harness.endCount(), 1);
});

test("超长正文按预算切成多条 PRIVMSG，私聊目标还原为昵称", async () => {
  disposeIrcClients();
  const harness = fakeTransport();
  const target = configured({ nick: "RabiBotSend2" });

  const pending = sendIrcMessage(
    target,
    { target: "dm:alice", text: `${"a".repeat(300)}${"b".repeat(300)}`, maxBytes: 300 },
    { transportFactory: harness.factory }
  );
  const events = harness.events();
  events.onConnect();
  events.onData(":srv 001 RabiBotSend2 :Welcome\r\n");
  const result = await pending;

  const messages = harness.written.filter(line => line.startsWith("PRIVMSG alice :"));
  assert.equal(messages.length, 2);
  assert.equal(messages[0], `PRIVMSG alice :${"a".repeat(300)}\r\n`);
  assert.equal(messages[1], `PRIVMSG alice :${"b".repeat(300)}\r\n`);
  assert.match(result.messageId ?? "", /^irc-[0-9a-f]{16}$/);

  disposeIrcClients();
});

test("注册失败（昵称被占用）时发送抛错且不写消息", async () => {
  disposeIrcClients();
  const harness = fakeTransport();
  const target = configured({ nick: "RabiBotSend3" });

  const pending = sendIrcMessage(target, { target: "#rabi", text: "hi" }, { transportFactory: harness.factory });
  const events = harness.events();
  events.onConnect();
  events.onData(":srv 433 * RabiBotSend3 :Nickname is already in use.\r\n");
  await assert.rejects(() => pending, /433|已被占用/);
  assert.equal(harness.written.some(line => line.startsWith("PRIVMSG #rabi")), false);

  disposeIrcClients();
});

test("同进程内优先复用已注册的入站连接，不再另起一条同名连接", async () => {
  disposeIrcClients();
  const inbound: string[] = [];
  const shared: IrcTransport = {
    write(data) {
      inbound.push(data);
    },
    end() {
      // 入站连接不归出站所有，这里不该被关闭。
    },
    closed: false
  };
  const target = configured({ nick: "RabiBotShared" });
  registerIrcInboundTransport(target, shared);

  let factoryCalls = 0;
  const harness = fakeTransport();
  const guarded: IrcTransportFactory = (endpointArg, events) => {
    factoryCalls += 1;
    return harness.factory(endpointArg, events);
  };

  const result = await sendIrcMessage(target, { target: "channel:#rabi", text: "复用连接" }, { transportFactory: guarded });

  assert.equal(factoryCalls, 0, "复用共享连接时不得再建立新连接");
  assert.deepEqual(inbound, ["PRIVMSG #rabi :复用连接\r\n"]);
  assert.ok(result.messageId);

  unregisterIrcInboundTransport(target, shared);
  disposeIrcClients();
});

// ---------------------------------------------------------------------------
// Agent 主动发送
// ---------------------------------------------------------------------------

test("Agent 主动发送缺会话 ID 或正文时抛明确错误", async () => {
  const sends: unknown[] = [];
  const sender = createIrcTextVariantSender({
    endpoint: () => configured(),
    send: async (...args) => {
      sends.push(args);
      return { messageId: "should-not-be-used" };
    }
  });

  await assert.rejects(
    () => sender({ target: { conversationId: "   " }, data: { text: "你好" } }),
    /Missing irc conversation id/
  );
  await assert.rejects(
    () => sender({ target: { conversationId: "channel:#rabi" }, data: { text: "   " } }),
    /Missing irc message text/
  );
  assert.equal(sends.length, 0, "参数不合法时不得发起发送");
});

test("Agent 主动发送把会话键还原为 IRC 目标并返回 messageId", async () => {
  const sent: Array<{ endpoint: IrcEndpoint; params: unknown }> = [];
  const sender = createIrcTextVariantSender({
    endpoint: () => configured(),
    send: async (endpointArg, params) => {
      sent.push({ endpoint: endpointArg, params });
      return { messageId: "irc-0123456789abcdef" };
    }
  });

  const result = await sender({ target: { conversationId: "channel:#rabi" }, data: { text: "发给频道" } });

  assert.deepEqual(result, { messageId: "irc-0123456789abcdef", conversationKey: "channel:#rabi" });
  assert.deepEqual(sent, [{ endpoint: configured(), params: { target: "#rabi", text: "发给频道" } }]);

  const dm = await sender({ target: { conversationId: "dm:alice" }, data: { text: "私聊" } });
  assert.deepEqual(dm, { messageId: "irc-0123456789abcdef", conversationKey: "dm:alice" });
  assert.deepEqual(sent[1]?.params, { target: "alice", text: "私聊" });
});
