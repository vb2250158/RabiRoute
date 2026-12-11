import assert from "node:assert/strict";
import test from "node:test";
import {
  assertDingtalkEndpoint,
  buildDingtalkAck,
  buildDingtalkBatchSendBody,
  buildDingtalkTextPayload,
  createDingtalkDeduplicator,
  createDingtalkTextVariantSender,
  describeDingtalkMessage,
  dingtalkStreamOpenRequest,
  dingtalkStreamUrl,
  dingtalkTextVariant,
  interpretDingtalkFrame,
  isRoutableDingtalkMessage,
  isSelfDingtalkMessage,
  normalizeDingtalkError,
  openDingtalkStream,
  parseDingtalkFrame,
  resetDingtalkAccessTokens,
  sendDingtalkMessage,
  sessionKeyFromDingtalk,
  textFromDingtalkMessage,
  type DingtalkFetch,
  type DingtalkHttpResponse
} from "./dingtalk.js";

function response(body: unknown, status = 200): DingtalkHttpResponse {
  return {
    ok: status >= 200 && status < 300,
    status,
    statusText: "",
    json: async () => body
  };
}

type RecordedCall = { url: string; init: { method: string; headers: Record<string, string>; body?: string } };

/** 记录调用并按顺序回放响应；测试全程不联网。 */
function fakeFetch(responses: Array<() => DingtalkHttpResponse>): { fetch: DingtalkFetch; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const fetch: DingtalkFetch = async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (!next) throw new Error("测试用的假 fetch 收到了预期之外的请求。");
    return next();
  };
  return { fetch, calls };
}

const endpoint = () => ({
  clientId: "ding-client-id",
  clientSecret: ["ding", "client", "secret"].join("-"),
  robotCode: "ding-robot-code"
});

test("assertDingtalkEndpoint 在缺少凭据时报出字段名", () => {
  assert.throws(() => assertDingtalkEndpoint({}), /dingtalkClientId/);
  assert.throws(() => assertDingtalkEndpoint({ clientId: "id" }), /dingtalkClientSecret/);
  assert.throws(() => assertDingtalkEndpoint({ clientId: "   ", clientSecret: "secret" }), /dingtalkClientId/);
  assert.doesNotThrow(() => assertDingtalkEndpoint(endpoint()));
});

test("textFromDingtalkMessage 归一文本、附件、富文本与空事件", () => {
  assert.equal(textFromDingtalkMessage({ msgtype: "text", text: { content: "你好 钉钉" } }), "你好 钉钉");
  assert.equal(textFromDingtalkMessage({ msgtype: "picture", picture: { downloadCode: "x" } }), "[image]");
  assert.equal(textFromDingtalkMessage({ msgtype: "file", file: { fileName: "a.pdf" } }), "[file]");
  assert.equal(textFromDingtalkMessage({ msgtype: "audio" }), "[voice]");
  assert.equal(textFromDingtalkMessage({ msgtype: "video" }), "[video]");
  assert.equal(textFromDingtalkMessage({
    msgtype: "richText",
    content: { richText: [{ text: "第一段" }, { text: "第二段" }] }
  }), "第一段第二段");
  assert.equal(textFromDingtalkMessage({
    msgtype: "richText",
    content: { richText: [{ pictureDownloadCode: "img-1" }] }
  }), "[image]");
  assert.equal(textFromDingtalkMessage({ msgtype: "other" }), "");
  assert.equal(textFromDingtalkMessage(undefined), "");
  assert.equal(textFromDingtalkMessage(""), "");
});

test("sessionKeyFromDingtalk 区分群聊与单聊", () => {
  assert.equal(sessionKeyFromDingtalk({ conversationType: "2", conversationId: "cid-group" }), "group:cid-group");
  assert.equal(sessionKeyFromDingtalk({ conversationType: "1", conversationId: "cid-dm", senderStaffId: "staff-1" }), "dm:staff-1");
  assert.equal(sessionKeyFromDingtalk({ conversationType: "1", senderId: "sender-1" }), "dm:sender-1");
  assert.equal(sessionKeyFromDingtalk({ conversationType: "1" }), "");
  assert.equal(sessionKeyFromDingtalk({ conversationId: "cid-legacy" }), "group:cid-legacy");
  assert.equal(sessionKeyFromDingtalk({}), "");
});

test("describeDingtalkMessage 汇总身份、时间与会话字段", () => {
  const fields = describeDingtalkMessage({
    msgId: "msg-1",
    msgtype: "text",
    text: { content: "在吗" },
    conversationType: "2",
    conversationId: "cid-1",
    conversationTitle: "研发群",
    senderId: "sender-1",
    senderStaffId: "staff-1",
    senderNick: "小王",
    robotCode: "robot-1",
    chatbotUserId: "bot-user-1",
    createAt: 1_700_000_000_000,
    originalMsgId: "msg-0"
  });
  assert.equal(fields.msgId, "msg-1");
  assert.equal(fields.text, "在吗");
  assert.equal(fields.sessionKey, "group:cid-1");
  assert.equal(fields.senderStaffId, "staff-1");
  assert.equal(fields.senderName, "小王");
  assert.equal(fields.createAt, 1_700_000_000_000);
  assert.equal(fields.repliedMessageId, "msg-0");
  assert.equal(describeDingtalkMessage(undefined).createAt, 0);
});

test("buildDingtalkAck 回显 messageId 并区分 ping 与业务回执", () => {
  const ping = buildDingtalkAck({ type: "SYSTEM", headers: { topic: "ping", messageId: "mid-1" } });
  assert.deepEqual(ping, { code: 200, headers: { messageId: "mid-1", topic: "ping" }, message: "OK", data: "{}" });
  const callback = buildDingtalkAck({ type: "CALLBACK", headers: { messageId: "mid-2" }, data: {} });
  assert.deepEqual(callback, {
    code: 200,
    headers: { messageId: "mid-2", contentType: "application/json" },
    message: "OK",
    data: "{}"
  });
  assert.equal(buildDingtalkAck({ type: "SYSTEM", headers: { topic: "disconnect", messageId: "mid-3" } }), undefined);
  assert.equal(buildDingtalkAck({ type: "CALLBACK", headers: {} }), undefined);
  assert.equal(buildDingtalkAck(undefined), undefined);
});

test("interpretDingtalkFrame 归类心跳、消息与断开通知", () => {
  const ping = interpretDingtalkFrame({ type: "SYSTEM", headers: { topic: "ping", messageId: "m1" } });
  assert.equal(ping.kind, "ping");
  assert.equal(ping.ack?.headers.topic, "ping");

  const message = interpretDingtalkFrame({ type: "CALLBACK", headers: { messageId: "m2" }, data: { msgId: "msg-1" } });
  assert.equal(message.kind, "message");
  assert.equal(message.data?.msgId, "msg-1");
  assert.equal(message.ack?.headers.contentType, "application/json");

  assert.equal(interpretDingtalkFrame({ type: "SYSTEM", headers: { topic: "disconnect" } }).kind, "disconnect");
  assert.equal(interpretDingtalkFrame({ type: "CALLBACK", headers: {} }).kind, "unknown");
  assert.equal(interpretDingtalkFrame("not json").kind, "unknown");
});

test("parseDingtalkFrame 同时接受 JSON 文本与已解析对象", () => {
  assert.deepEqual(parseDingtalkFrame('{"type":"SYSTEM"}'), { type: "SYSTEM" });
  assert.deepEqual(parseDingtalkFrame({ type: "CALLBACK" }), { type: "CALLBACK" });
  assert.equal(parseDingtalkFrame("{"), undefined);
  assert.equal(parseDingtalkFrame(Buffer.from('{"type":"SYSTEM"}').toString("utf8"))?.type, "SYSTEM");
});

test("normalizeDingtalkError 归一 Error、字符串与带 code 的对象", () => {
  assert.equal(normalizeDingtalkError(new Error("boom")), "boom");
  const coded = Object.assign(new Error("socket closed"), { code: "ECONNRESET" });
  assert.equal(normalizeDingtalkError(coded), "ECONNRESET: socket closed");
  assert.equal(normalizeDingtalkError("plain"), "plain");
  assert.equal(normalizeDingtalkError({ code: "Forbidden.AccessDenied", message: "无权限" }), "Forbidden.AccessDenied: 无权限");
  assert.equal(normalizeDingtalkError({ errcode: 310000, errmsg: "invalid token" }), "310000: invalid token");
});

test("isSelfDingtalkMessage 只认机器人自身，不把普通消息当回显", () => {
  const self = { clientId: "ding-client-id", robotCode: "ding-robot-code" };
  assert.equal(isSelfDingtalkMessage({ senderId: "ding-robot-code" }, self), true);
  assert.equal(isSelfDingtalkMessage({ senderStaffId: "ding-client-id" }, self), true);
  assert.equal(isSelfDingtalkMessage({ robotCode: "ding-robot-code" }, self), true);
  assert.equal(isSelfDingtalkMessage({ chatbotUserId: "bot-user-1", senderId: "bot-user-1" }, self), true);
  // 真实用户消息带 senderStaffId，即使 robotCode 命中也不能判为回显。
  assert.equal(isSelfDingtalkMessage({ robotCode: "ding-robot-code", senderStaffId: "staff-1" }, self), false);
  assert.equal(isSelfDingtalkMessage({ chatbotUserId: "bot-user-1", senderId: "sender-1" }, self), false);
  assert.equal(isSelfDingtalkMessage({ senderId: "sender-1", senderStaffId: "staff-1" }, self), false);
  assert.equal(isSelfDingtalkMessage({}, self), false);
});

test("isRoutableDingtalkMessage 过滤自身与低信号类型", () => {
  assert.equal(isRoutableDingtalkMessage({ msgType: "text", isSelf: false }), true);
  assert.equal(isRoutableDingtalkMessage({ msgType: "richText", isSelf: false }), true);
  assert.equal(isRoutableDingtalkMessage({ msgType: "picture", isSelf: false }), true);
  assert.equal(isRoutableDingtalkMessage({ msgType: "file", isSelf: false }), true);
  assert.equal(isRoutableDingtalkMessage({ msgType: "audio", isSelf: false }), false);
  assert.equal(isRoutableDingtalkMessage({ msgType: "video", isSelf: false }), false);
  assert.equal(isRoutableDingtalkMessage({ msgType: "text", isSelf: true }), false);
});

test("createDingtalkDeduplicator 按 msgId 去重并按容量淘汰最旧一条", () => {
  const gate = createDingtalkDeduplicator(3);
  assert.equal(gate("msg-1"), true);
  assert.equal(gate("msg-1"), false);
  assert.equal(gate("msg-2"), true);
  assert.equal(gate("msg-3"), true);
  assert.equal(gate.size(), 3);
  // 超出容量后最旧的 msg-1 被淘汰，可以重新入站；新消息仍然拦截重复。
  assert.equal(gate("msg-4"), true);
  assert.equal(gate.size(), 3);
  assert.equal(gate("msg-1"), true);
  assert.equal(gate("msg-4"), false);
  // 没有消息 ID 时不拦截，由上层决定是否入站。
  assert.equal(gate(""), true);
  assert.equal(gate(undefined), true);
  const bounded = createDingtalkDeduplicator();
  for (let index = 0; index < 500; index += 1) bounded(`bulk-${index}`);
  assert.equal(bounded.size(), 500);
  bounded("bulk-new");
  assert.equal(bounded.size(), 500);
});

test("dingtalkStreamOpenRequest 构造开放连接请求，ticket 完整编码", () => {
  const request = dingtalkStreamOpenRequest(endpoint());
  assert.equal(request.url, "https://api.dingtalk.com/v1.0/gateway/connections/open");
  assert.equal(request.init.headers.clientId, "ding-client-id");
  assert.equal(request.init.headers.clientSecret, "ding-client-secret");
  assert.deepEqual(JSON.parse(request.init.body), {
    clientId: "ding-client-id",
    clientSecret: ["ding", "client", "secret"].join("-"),
    subscriptions: [{ type: "CALLBACK", topic: "/v1.0/im/bot/messages/get" }],
    ua: "rabiroute-dingtalk/0.1.1"
  });
  assert.equal(
    dingtalkStreamUrl("wss://wss-open-connection.dingtalk.com/connect", "a+b/c="),
    "wss://wss-open-connection.dingtalk.com/connect?ticket=a%2Bb%2Fc%3D"
  );
  assert.equal(dingtalkStreamUrl("wss://host/path?x=1", "t"), "wss://host/path?x=1&ticket=t");
});

test("openDingtalkStream 取回 endpoint 与 ticket，失败时报出状态码", async () => {
  const ok = fakeFetch([() => response({ endpoint: "wss://wss-open-connection.dingtalk.com/connect", ticket: "ticket-1" })]);
  assert.deepEqual(await openDingtalkStream(endpoint(), { fetch: ok.fetch }), {
    endpoint: "wss://wss-open-connection.dingtalk.com/connect",
    ticket: "ticket-1"
  });
  assert.equal(ok.calls.length, 1);

  const failing = fakeFetch([() => response({ code: "Forbidden.AccessDenied", message: "无权限" }, 403)]);
  await assert.rejects(() => openDingtalkStream(endpoint(), { fetch: failing.fetch }), /HTTP 403/u);

  const empty = fakeFetch([() => response({ endpoint: "wss://host/connect" })]);
  await assert.rejects(() => openDingtalkStream(endpoint(), { fetch: empty.fetch }), /ticket/u);
});

test("外发请求体：Webhook 用 msgtype/text，机器人接口用 sampleText 与字符串 msgParam", () => {
  assert.deepEqual(buildDingtalkTextPayload("嗨"), { msgtype: "text", text: { content: "嗨" } });
  const body = buildDingtalkBatchSendBody({ robotCode: "robot-1", userId: "staff-1", content: "嗨" });
  assert.equal(body.robotCode, "robot-1");
  assert.deepEqual(body.userIds, ["staff-1"]);
  assert.equal(body.msgKey, "sampleText");
  assert.equal(typeof body.msgParam, "string");
  assert.equal(body.msgParam, JSON.stringify({ content: "嗨" }));
});

test("sendDingtalkMessage 配置了会话 Webhook 时优先走 Webhook", async () => {
  const fake = fakeFetch([() => response({ errcode: 0, errmsg: "ok" })]);
  const result = await sendDingtalkMessage(
    { ...endpoint(), webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=fixture" },
    { text: "  群消息  " },
    { fetch: fake.fetch }
  );
  assert.equal(result.method, "webhook");
  assert.equal(fake.calls[0].url, "https://oapi.dingtalk.com/robot/send?access_token=fixture");
  assert.equal(fake.calls[0].init.method, "POST");
  assert.equal(fake.calls[0].init.body, JSON.stringify({ msgtype: "text", text: { content: "群消息" } }));

  const rejected = fakeFetch([() => response({ errcode: 310000, errmsg: "keywords not in content" })]);
  await assert.rejects(
    () => sendDingtalkMessage({ ...endpoint(), webhookUrl: "https://example.invalid/robot" }, { text: "无关键词" }, { fetch: rejected.fetch }),
    /310000.*keywords not in content/u
  );
});

test("sendDingtalkMessage 走机器人接口时换 token、发消息并复用缓存", async () => {
  resetDingtalkAccessTokens();
  const fake = fakeFetch([
    () => response({ accessToken: "token-1", expireIn: 7200 }),
    () => response({ processQueryKey: "query-1" }),
    () => response({ processQueryKey: "query-2" })
  ]);
  const first = await sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "第一条" }, { fetch: fake.fetch, now: () => 1_000 });
  assert.deepEqual(first, { method: "robot", messageId: "query-1", raw: { processQueryKey: "query-1" } });

  assert.equal(fake.calls[0].url, "https://api.dingtalk.com/v1.0/oauth2/accessToken");
  assert.equal(fake.calls[0].init.body, JSON.stringify({ appKey: "ding-client-id", appSecret: "ding-client-secret" }));
  assert.equal(fake.calls[1].url, "https://api.dingtalk.com/v1.0/robot/oToMessages/batchSend");
  assert.equal(fake.calls[1].init.headers["x-acs-dingtalk-access-token"], "token-1");
  assert.deepEqual(JSON.parse(fake.calls[1].init.body!), {
    robotCode: "ding-robot-code",
    userIds: ["staff-1"],
    msgKey: "sampleText",
    msgParam: JSON.stringify({ content: "第一条" })
  });

  // 第二次在同一时钟下必须命中缓存，只发业务请求。
  await sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "第二条" }, { fetch: fake.fetch, now: () => 1_000 });
  assert.equal(fake.calls.length, 3);
  assert.equal(fake.calls[2].init.headers["x-acs-dingtalk-access-token"], "token-1");
});

test("sendDingtalkMessage 在 token 过期前 5 分钟重新换取", async () => {
  resetDingtalkAccessTokens();
  const fake = fakeFetch([
    () => response({ accessToken: "token-old", expireIn: 600 }),
    () => response({ processQueryKey: "query-old" }),
    () => response({ accessToken: "token-new", expireIn: 600 }),
    () => response({ processQueryKey: "query-new" })
  ]);
  // expireIn 600 秒，扣掉 300 秒余量后有效期为 300 秒。
  await sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "早" }, { fetch: fake.fetch, now: () => 0 });
  await sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "晚" }, { fetch: fake.fetch, now: () => 300_000 });
  assert.equal(fake.calls[2].url, "https://api.dingtalk.com/v1.0/oauth2/accessToken");
  assert.equal(fake.calls[3].init.headers["x-acs-dingtalk-access-token"], "token-new");
});

test("sendDingtalkMessage 的错误路径与必填校验", async () => {
  resetDingtalkAccessTokens();
  await assert.rejects(() => sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "   " }), /正文/u);
  await assert.rejects(() => sendDingtalkMessage(endpoint(), { text: "缺接收人" }), /userId/u);
  await assert.rejects(() => sendDingtalkMessage({ clientId: "id", clientSecret: "secret" }, { userId: "staff-1", text: "x" }), /dingtalkRobotCode/u);

  resetDingtalkAccessTokens();
  const failing = fakeFetch([
    () => response({ accessToken: "token-1", expireIn: 7200 }),
    () => response({ code: "Forbidden.AccessDenied", message: "无权限" }, 403)
  ]);
  await assert.rejects(
    () => sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "x" }, { fetch: failing.fetch }),
    /HTTP 403/u
  );

  // 每个用例独立时钟与缓存，避免上一个用例的 token 命中缓存后打乱请求顺序。
  resetDingtalkAccessTokens();
  const invalidStaff = fakeFetch([
    () => response({ accessToken: "token-1", expireIn: 7200 }),
    () => response({ invalidStaffIdList: ["staff-404"], processQueryKey: "query-1" })
  ]);
  await assert.rejects(
    () => sendDingtalkMessage(endpoint(), { userId: "staff-404", text: "x" }, { fetch: invalidStaff.fetch }),
    /staff-404/u
  );
});

test("群 Webhook 与缺 processQueryKey 的机器人响应都回本地消息 ID", async () => {
  resetDingtalkAccessTokens();
  const webhook = fakeFetch([() => response({ errcode: 0, errmsg: "ok" })]);
  const webhookResult = await sendDingtalkMessage(
    { ...endpoint(), webhookUrl: "https://oapi.dingtalk.com/robot/send?access_token=fixture" },
    { text: "群消息" },
    { fetch: webhook.fetch }
  );
  assert.equal(webhookResult.method, "webhook");
  // 群自定义机器人只回 errcode/errmsg，本地 ID 用于让上层回执仍有可引用标识。
  assert.match(webhookResult.messageId, /^dingtalk-webhook-/u);

  resetDingtalkAccessTokens();
  const robot = fakeFetch([
    () => response({ accessToken: "token-1", expireIn: 7200 }),
    () => response({})
  ]);
  const robotResult = await sendDingtalkMessage(endpoint(), { userId: "staff-1", text: "单聊" }, { fetch: robot.fetch });
  assert.equal(robotResult.method, "robot");
  assert.match(robotResult.messageId, /^dingtalk-robot-/u);
});

test("dingtalkTextVariant 声明 dingtalk.text 主动发送形态", () => {
  assert.equal(dingtalkTextVariant.type, "dingtalk.text");
  assert.equal(dingtalkTextVariant.contractVersion, 1);
  assert.equal(dingtalkTextVariant.operation, "sendDingtalkTextVariant");
  const params = dingtalkTextVariant.paramsSchema as {
    required: string[];
    properties: Record<string, unknown>;
  };
  assert.deepEqual(params.required, ["target", "conversationId"]);
  assert.ok(params.properties.userId, "userId 必须作为可选参数声明");
  assert.equal(params.required.includes("userId"), false);
  const data = dingtalkTextVariant.dataSchema as { required: string[] };
  assert.deepEqual(data.required, ["text"]);
  // readText 必须返回完整待发文本，宿主用它做长度与风格校验。
  assert.equal(dingtalkTextVariant.readText({ text: " 你好 " }), " 你好 ");
  assert.equal(dingtalkTextVariant.readText({}), "");
});

test("sendDingtalkTextVariant 缺 conversationId 或 text 时抛明确错误", async () => {
  const calls: unknown[] = [];
  const sender = createDingtalkTextVariantSender({
    endpoint,
    send: async (_endpoint, params) => {
      calls.push(params);
      return { method: "robot", messageId: "query-1" };
    }
  });
  await assert.rejects(
    () => sender({ target: { target: "private", userId: "staff-1" }, data: { text: "你好" } }),
    /conversationId/u
  );
  await assert.rejects(
    () => sender({ target: { target: "private", conversationId: "cid-1" }, data: { text: "   " } }),
    /text/u
  );
  assert.deepEqual(calls, [], "校验失败时不应调用发送函数");
});

test("sendDingtalkTextVariant 正常输入返回 messageId 与回执目标", async () => {
  const sent: Array<Record<string, unknown>> = [];
  const sender = createDingtalkTextVariantSender({
    endpoint,
    send: async (_endpoint, params) => {
      sent.push(params as Record<string, unknown>);
      return { method: "robot", messageId: "query-1" };
    }
  });
  const direct = await sender({
    target: { target: "private", conversationId: "cid-1", userId: "staff-1" },
    data: { text: "你好" }
  });
  assert.deepEqual(direct, {
    messageId: "query-1",
    conversationKey: "cid-1",
    target: { targetType: "private", userId: "staff-1" }
  });
  // conversationId 同时作为 chatId 传给发送层，userId 透传给机器人接口。
  assert.deepEqual(sent[0], { conversationId: "cid-1", chatId: "cid-1", userId: "staff-1", text: "你好" });

  const webhookSender = createDingtalkTextVariantSender({
    endpoint,
    send: async () => ({ method: "webhook", messageId: "dingtalk-webhook-x" })
  });
  const group = await webhookSender({
    target: { target: "group", conversationId: "cid-group" },
    data: { text: "群消息" }
  });
  assert.deepEqual(group, {
    messageId: "dingtalk-webhook-x",
    conversationKey: "cid-group",
    target: { targetType: "group", groupId: "cid-group" }
  });
});

test("sendDingtalkTextVariant 发送结果缺少 messageId 时报错", async () => {
  const sender = createDingtalkTextVariantSender({
    endpoint,
    send: async () => ({ method: "robot", messageId: "" })
  });
  await assert.rejects(
    () => sender({ target: { target: "private", conversationId: "cid-1", userId: "staff-1" }, data: { text: "你好" } }),
    /messageId/u
  );
});
