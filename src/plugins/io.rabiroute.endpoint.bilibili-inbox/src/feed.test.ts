import assert from "node:assert/strict";
import test from "node:test";
import { pollInbox } from "./feed.js";

const owner = "123";
const since = 1_730_000_000_321;
const epoch = Math.floor(since / 1000);
const sessionMicros = epoch * 1_000_000;
const headers = { "content-type": "application/json" };

function success(data: unknown): Response {
  // Lossless numeric fixtures use deliberately unquoted decimal JSON tokens.
  const raw = JSON.stringify({ code: 0, data }).replace(/"raw:(\d+)"/g, "$1");
  return new Response(raw, { headers });
}

const emptyFeeds: Record<string, unknown> = {
  "/x/msgfeed/like": { total: { items: null, cursor: { is_end: true } } },
  "/x/msgfeed/reply": { items: [], cursor: { is_end: true } },
  "/x/msgfeed/at": { items: [], cursor: { is_end: true } }
};

function direct(peer: string, id: string, content: string, patch = {}) {
  return { sender_uid: peer, receiver_type: 1, receiver_id: owner, msg_type: 1, msg_status: 0,
    msg_key: id, timestamp: epoch, content: JSON.stringify({ content }), ...patch };
}

function configuredPeer(talker_id: string, name?: string, session_ts = sessionMicros) {
  return { talker_id, session_ts, session_type: 1, system_msg_type: 0,
    ...(name ? { account_info: { name } } : {}) };
}

test("polls multiple recent DMs and all interaction feeds through fixed read-only paths", async () => {
  const peer = "9007199254740993";
  const dmCursor = "9007199254741011";
  const replyCursor = "9007199254741091";
  const calls: URL[] = [];
  const fetcher: typeof fetch = async (request, options) => {
    const url = new URL(String(request));
    calls.push(url);
    assert.equal(options?.method, "GET");
    assert.equal(options?.redirect, "error");
    assert.equal(new Headers(options?.headers).get("cookie"), "SESSDATA=fixture%2C123%2Chash");
    assert.equal(url.protocol, "https:");
    assert.equal(url.hostname, url.pathname.startsWith("/x/") ? "api.bilibili.com" : "api.vc.bilibili.com");
    assert.equal(url.searchParams.has("csrf"), false);
    if (url.pathname.endsWith("/get_sessions")) {
      assert.equal(url.searchParams.get("begin_ts"), String(sessionMicros));
      return success({ session_list: [configuredPeer("raw:" + peer, "阿狸"),
        configuredPeer(owner), configuredPeer("80", "Old account", sessionMicros - 1000)], has_more: 0 });
    }
    if (url.pathname.endsWith("/fetch_session_msgs")) {
      assert.equal(url.searchParams.get("talker_id"), peer);
      const end = url.searchParams.get("end_seqno");
      if (!end) return success({ has_more: 1, min_seqno: "raw:" + dmCursor, messages: [
        direct("raw:" + peer, "raw:9007199254741113", "新的私信"),
        direct("raw:" + peer, "raw:9007199254741115", "已撤回的内容", { msg_status: 1 }),
        direct("raw:" + peer, "raw:9007199254741119", "被系统撤回的内容", { msg_status: 2 }),
        direct("raw:" + peer, "raw:9007199254741121", "撤回动作", { msg_type: 5 }),
        direct("raw:" + peer, "raw:9007199254741123", "其他账号的私信", { receiver_id: "100" }),
        direct(owner, "raw:9007199254741125", "我发出的消息", { receiver_id: peer })
      ] });
      assert.equal(end, dmCursor);
      return success({ has_more: 1, min_seqno: "9007199254741000", messages: [
        direct("raw:" + peer, "raw:9007199254741114", "", { msg_type: 2 }),
        direct("raw:" + peer, "raw:9007199254741139", "上一个秒的消息", { timestamp: epoch - 1 })
      ] });
    }
    if (url.pathname.endsWith("/like")) {
      return success({ total: { cursor: { is_end: true }, items: [{
        id: "raw:9007199254741141", like_time: epoch + 1,
        users: [{ mid: "raw:9007199254742001", nickname: "观众甲" }, { mid: "18", nickname: "观众乙" }],
        item: { title: "作品" }
      }] } });
    }
    if (url.pathname.endsWith("/reply")) {
      if (!url.searchParams.has("id")) return success({ cursor: { is_end: false, id: "raw:" + replyCursor, time: epoch + 2 }, items: [
        { id: "raw:" + replyCursor, reply_time: epoch + 2, user: { mid: 44, nickname: "创作者" },
          item: { source_content: "回复正文", target_reply_content: "原始评论" } }
      ] });
      assert.equal(url.searchParams.get("id"), replyCursor);
      assert.equal(url.searchParams.get("reply_time"), String(epoch + 2));
      return success({ cursor: { is_end: true }, items: [{ id: "71", reply_time: epoch - 1, user: { mid: 44 } }] });
    }
    assert.equal(url.pathname, "/x/msgfeed/at");
    return success({ cursor: { is_end: true }, items: [{ id: "81", at_time: epoch + 3,
      user: { mid: 47, nickname: "观众丙" }, item: { source_content: "新提及" } }] });
  };
  const result = await pollInbox({ uid: owner, sessdata: "fixture,123,hash", since, signal: new AbortController().signal, fetcher });
  assert.deepEqual(result.failures, []);
  assert.equal(calls.filter(url => url.pathname.endsWith("/fetch_session_msgs")).length, 2);
  assert.equal(calls.length, 8);
  assert.deepEqual(result.events.map(event => [event.kind, event.id, event.senderId, event.text]), [
    ["dm", "9007199254741113", peer, "新的私信"],
    ["dm", "9007199254741114", peer, "[图片]"],
    ["like", "9007199254741141:18", "18", "赞了你的内容 «作品»"],
    ["like", "9007199254741141:9007199254742001", "9007199254742001", "赞了你的内容 «作品»"],
    ["reply", replyCursor, "44", "回复正文"],
    ["at", "81", "47", "新提及"]
  ]);
  assert.equal(result.events[0]?.time, epoch * 1000);
  assert.equal(result.events[0]?.senderName, "阿狸");
});

test("retains partial results and reports only local errors for redirected or failed requests", async () => {
  const cookie = "should-never-appear-in-errors";
  const fetcher: typeof fetch = async request => {
    const url = new URL(String(request));
    if (url.pathname.endsWith("/get_sessions")) {
      if (url.searchParams.get("session_type") === "2") return success({ session_list: null, has_more: false });
      if (url.searchParams.has("end_ts")) return new Response(JSON.stringify({ code: -101, message: cookie }));
      return success({ session_list: [configuredPeer("456")], has_more: true });
    }
    if (url.pathname.endsWith("/fetch_session_msgs")) {
      return success({ messages: [direct("456", "577", "部分成功")], has_more: false });
    }
    if (url.pathname.endsWith("/reply")) return new Response("", { status: 302, headers: { location: "https://outside.example/" } });
    if (url.pathname.endsWith("/at")) throw new Error(cookie);
    return success(emptyFeeds[url.pathname]);
  };
  const result = await pollInbox({ uid: owner, sessdata: cookie, since, signal: new AbortController().signal, fetcher });
  assert.deepEqual(result.events.map(item => item.id), ["577"]);
  assert.deepEqual(result.failures, ["私信列表：平台返回代码 -101", "回复我的：平台返回了重定向", "提到我的：平台网络读取失败"]);
  assert.equal(JSON.stringify(result).includes(cookie), false);
});

test("returns a failure when a feed never reaches its cutoff and caps page requests", async () => {
  let likeCalls = 0;
  const fetcher: typeof fetch = async request => {
    const url = new URL(String(request));
    if (url.pathname.endsWith("/get_sessions")) return success({ session_list: null, has_more: 0 });
    if (url.pathname.endsWith("/like")) {
      likeCalls++;
      if (likeCalls > 1) assert.equal(url.searchParams.get("id"), String(likeCalls - 1));
      return success({ total: { cursor: { is_end: false, id: likeCalls, time: epoch }, items: [
        { id: likeCalls, like_time: epoch, users: [{ mid: 77 }] }
      ] } });
    }
    return success(emptyFeeds[url.pathname]);
  };
  const result = await pollInbox({ uid: owner, sessdata: "fixture", since, signal: new AbortController().signal, fetcher });
  assert.equal(likeCalls, 6);
  assert.equal(result.events.length, 6);
  assert.deepEqual(result.failures, ["收到的赞：B 站分页互动达到本轮上限"]);
});

test("invalid cookie and pre-aborted polls finish before network access", async () => {
  const input = { uid: owner, sessdata: "fake; injected=1", since, signal: new AbortController().signal,
    fetcher: async () => { assert.fail("no network expected"); } };
  assert.equal((await pollInbox(input)).failures.length, 1);
  assert.equal((await pollInbox({ ...input, sessdata: "fake", signal: AbortSignal.abort() })).failures.length, 1);
});
