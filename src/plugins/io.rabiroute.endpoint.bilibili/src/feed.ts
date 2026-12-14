export type InboxEvent = {
  kind: "dm" | "like" | "reply" | "at";
  id: string;
  senderId: string;
  senderName: string;
  text: string;
  time: number;
};

type PollInput = {
  uid: string;
  sessdata: string;
  since: number;
  signal: AbortSignal;
  fetcher?: typeof fetch;
};

type JsonObject = Record<string, unknown>;
type Params = Readonly<Record<string, string>>;
type ReadBili = (endpoint: URL, params: Params) => Promise<JsonObject>;
type StreamResult = { events: InboxEvent[]; failures: string[] };

class FeedReadError extends Error {}

const sessionsEndpoint = new URL("https://api.vc.bilibili.com/session_svr/v1/session_svr/get_sessions");
const messagesEndpoint = new URL("https://api.vc.bilibili.com/svr_sync/v1/svr_sync/fetch_session_msgs");
const interactions = [
  { kind: "like", endpoint: new URL("https://api.bilibili.com/x/msgfeed/like"), timeParam: "like_time" },
  { kind: "reply", endpoint: new URL("https://api.bilibili.com/x/msgfeed/reply"), timeParam: "reply_time" },
  { kind: "at", endpoint: new URL("https://api.bilibili.com/x/msgfeed/at"), timeParam: "at_time" }
] as const;
type Interaction = (typeof interactions)[number];

const pageSize = "20";
const pageLimit = 6;
const dmConcurrency = 4;
const networkTimeoutMs = 6_000;
const pollTimeoutMs = 22_000;
const maxResponseBytes = 2 * 1024 * 1024;
const webParams = { build: "0", mobi_app: "web" } as const;
const messageLabels = new Map([
  [2, "[图片]"], [6, "[表情]"], [7, "[分享]"], [9, "[小程序]"],
  [11, "[视频分享]"], [12, "[专栏分享]"], [13, "[图片卡片]"], [14, "[分享]"]
]);

function object(value: unknown): JsonObject | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value as JsonObject : undefined;
}

function integerId(value: unknown): string | undefined {
  const candidate = typeof value === "number" && Number.isSafeInteger(value) ? String(value) : value;
  return typeof candidate === "string" && /^[1-9]\d{0,19}$/.test(candidate) ? candidate : undefined;
}

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function timestamp(value: unknown, multiplier: number): number | undefined {
  const numeric = integerId(value);
  if (!numeric) return;
  const scaled = multiplier === 0.001 ? Number(BigInt(numeric) / 1000n) : Number(numeric) * multiplier;
  return Number.isSafeInteger(scaled) && scaled > 0 ? scaled : undefined;
}

function objects(value: unknown): JsonObject[] {
  if (value === null) return [];
  if (!Array.isArray(value)) throw new FeedReadError("平台未返回所需列表");
  return value.flatMap(item => {
    const row = object(item);
    return row ? [row] : [];
  });
}

function more(value: unknown): boolean {
  if (value === true || value === 1) return true;
  if (value === false || value === 0) return false;
  throw new FeedReadError("平台未返回可验证的分页状态");
}

function readLosslessJson(raw: string): unknown {
  return JSON.parse(raw, (_key: string, value: unknown, context?: { source?: string }) => {
    if (typeof value !== "number" || Number.isSafeInteger(value)) return value;
    // Node 24 exposes the literal before Number rounding. Keep large unsigned
    // identifiers as decimal strings for equality and cursor serialization.
    const source = context?.source;
    return source && /^\d+$/.test(source) ? source : value;
  });
}

async function readResponse(response: Response): Promise<unknown> {
  if (!response.body) throw new FeedReadError("平台未返回响应正文");
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let count = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      count += next.value.byteLength;
      if (count > maxResponseBytes) {
        await reader.cancel().catch(() => {});
        throw new FeedReadError("平台响应超过读取上限");
      }
      chunks.push(Buffer.from(next.value));
    }
  } finally {
    reader.releaseLock();
  }
  try {
    return readLosslessJson(Buffer.concat(chunks, count).toString("utf8"));
  } catch {
    throw new FeedReadError("平台响应不是有效 JSON");
  }
}

function createReader(input: PollInput, pollSignal: AbortSignal): ReadBili {
  const fetcher = input.fetcher ?? fetch;
  const cookie = `SESSDATA=${input.sessdata.replaceAll(",", "%2C")}`;
  return async (endpoint, params) => {
    const url = new URL(endpoint);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    // Only the constant API endpoints receive the manually configured cookie.
    // A response may never supply an origin, a path, or a redirect target.
    const signal = AbortSignal.any([pollSignal, AbortSignal.timeout(networkTimeoutMs)]);
    signal.throwIfAborted();
    let response: Response;
    try {
      response = await fetcher(url, {
        method: "GET", redirect: "error", signal,
        headers: { accept: "application/json", cookie }
      });
    } catch {
      throw new FeedReadError(signal.aborted ? "读取中断或超时" : "平台网络读取失败");
    }
    if (!response.ok || response.redirected) {
      await response.body?.cancel().catch(() => {});
      throw new FeedReadError(response.redirected || (response.status >= 300 && response.status < 400)
        ? "平台返回了重定向" : `平台返回 HTTP ${response.status}`);
    }
    const decoded = object(await readResponse(response));
    if (decoded?.code !== 0) {
      const code = typeof decoded?.code === "number" && Number.isSafeInteger(decoded.code) ? decoded.code : undefined;
      throw new FeedReadError(code === undefined ? "平台未返回有效结果" : `平台返回代码 ${code}`);
    }
    const data = object(decoded.data);
    if (!data) throw new FeedReadError("平台未返回数据");
    return data;
  };
}

function settledFailure(source: string, error: unknown): string {
  // Fetch failures, provider payloads and HTTP errors must not disclose cookies
  // or arbitrary upstream diagnostics. Only local failure reasons are surfaced.
  return `${source}：${error instanceof FeedReadError ? error.message : "读取失败"}`;
}

type Session = { peer: string; name: string };

async function readSessions(read: ReadBili, sessionType: "1" | "2", since: number): Promise<{ sessions: Session[]; failure?: string }> {
  const result = new Map<string, Session>();
  let end: string | undefined;
  const start = String(since * 1000);
  try {
    for (let index = 0; index < pageLimit; index++) {
      const data = await read(sessionsEndpoint, {
        ...webParams, session_type: sessionType, group_fold: "1", unfollow_fold: "0",
        sort_rule: "2", size: pageSize, begin_ts: start, ...(end ? { end_ts: end } : {})
      });
      const sessions = objects(data.session_list);
      let oldest: string | undefined;
      for (const session of sessions) {
        const micros = integerId(session.session_ts);
        if (micros && (!oldest || BigInt(micros) < BigInt(oldest))) oldest = micros;
        const peer = integerId(session.talker_id);
        const time = timestamp(micros, 0.001);
        if (session.session_type !== 1 || session.system_msg_type || !peer || time === undefined || time < since) continue;
        result.set(peer, { peer, name: text(object(session.account_info)?.name) || peer });
      }
      if (!more(data.has_more) || (oldest && BigInt(oldest) < BigInt(start))) return { sessions: [...result.values()] };
      if (!oldest || (end && BigInt(oldest) >= BigInt(end))) throw new FeedReadError("B 站分页会话游标未继续");
      end = oldest;
    }
    throw new FeedReadError("B 站分页会话达到本轮上限");
  } catch (error) {
    return { sessions: [...result.values()], failure: settledFailure(sessionType === "1" ? "私信列表" : "未关注人私信列表", error) };
  }
}

function directEvent(row: JsonObject, owner: string, session: Session, time: number): InboxEvent | undefined {
  // The platform can include withdrawn records. Never parse or surface their
  // content, nor process a native retraction or system notification as a DM.
  if (row.msg_status !== 0 || row.receiver_type !== 1 || integerId(row.receiver_id) !== owner
    || integerId(row.sender_uid) !== session.peer || session.peer === owner) return;
  const id = integerId(row.msg_key);
  if (!id) return;
  let body = messageLabels.get(Number(row.msg_type)) || "";
  if (row.msg_type === 1 && typeof row.content === "string") {
    try { body = text(object(JSON.parse(row.content))?.content); }
    catch { return; }
  }
  if (!body) return;
  return { kind: "dm", id, senderId: session.peer, senderName: session.name, text: body, time };
}

async function readChat(read: ReadBili, owner: string, session: Session, since: number): Promise<StreamResult> {
  const events: InboxEvent[] = [];
  let end: string | undefined;
  try {
    for (let index = 0; index < pageLimit; index++) {
      const data = await read(messagesEndpoint, {
        ...webParams, session_type: "1", talker_id: session.peer, size: pageSize, sender_device_id: "1",
        ...(end ? { end_seqno: end } : {})
      });
      let crossedWatermark = false;
      for (const row of objects(data.messages)) {
        const time = timestamp(row.timestamp, 1000);
        if (time === undefined) continue;
        if (time < since) { crossedWatermark = true; continue; }
        const event = directEvent(row, owner, session, time);
        if (event) events.push(event);
      }
      if (crossedWatermark || !more(data.has_more)) return { events, failures: [] };
      const next = integerId(data.min_seqno);
      if (!next || (end && BigInt(next) >= BigInt(end))) throw new FeedReadError("B 站分页私信游标未继续");
      end = next;
    }
    throw new FeedReadError("B 站分页私信达到本轮上限");
  } catch (error) {
    return { events, failures: [settledFailure("私信会话", error)] };
  }
}

async function pollDirect(read: ReadBili, owner: string, since: number, signal: AbortSignal): Promise<StreamResult> {
  const listed = await Promise.all([readSessions(read, "1", since), readSessions(read, "2", since)]);
  const sessions = new Map<string, Session>();
  const failures: string[] = [];
  for (const result of listed) {
    if (result.failure) failures.push(result.failure);
    for (const session of result.sessions) {
      if (session.peer !== owner && (!sessions.has(session.peer) || session.name !== session.peer)) sessions.set(session.peer, session);
    }
  }
  const queue = [...sessions.values()];
  let position = 0;
  const worker = async (): Promise<StreamResult> => {
    const received: StreamResult = { events: [], failures: [] };
    while (position < queue.length && !signal.aborted) {
      const session = queue[position++]!;
      const result = await readChat(read, owner, session, since);
      received.events.push(...result.events);
      received.failures.push(...result.failures);
    }
    return received;
  };
  const batches = await Promise.all(Array.from({ length: Math.min(queue.length, dmConcurrency) }, worker));
  if (position < queue.length) failures.push("私信会话：本轮读取超时，仍有会话待查");
  return { events: batches.flatMap(batch => batch.events), failures: [...failures, ...batches.flatMap(batch => batch.failures)] };
}

function interactionEvents(kind: Interaction["kind"], row: JsonObject, owner: string, time: number): InboxEvent[] {
  const id = integerId(row.id);
  if (!id) return [];
  const item = object(row.item);
  const users = kind === "like" && Array.isArray(row.users) ? row.users : [row.user];
  const raw = text(item?.source_content) || text(object(row.content)?.message);
  const liked = text(item?.title) || text(item?.desc);
  const body = kind === "like" ? (liked ? `赞了你的内容 «${liked}»` : "赞了你的内容")
    : raw || (kind === "reply" ? "回复了你的内容" : "提到了你");
  return users.flatMap(candidate => {
    const user = object(candidate);
    const senderId = integerId(user?.mid);
    if (!senderId || senderId === owner) return [];
    // Like results are grouped by the liked item. A visible actor keeps a
    // stable key as the aggregate is updated by additional people.
    return [{ kind, id: kind === "like" ? `${id}:${senderId}` : id,
      senderId, senderName: text(user?.nickname) || senderId, text: body, time }];
  });
}

async function pollInteraction(read: ReadBili, feed: Interaction, owner: string, since: number): Promise<StreamResult> {
  const events: InboxEvent[] = [];
  let cursor: { id: string; time: string } | undefined;
  try {
    for (let index = 0; index < pageLimit; index++) {
      const data = await read(feed.endpoint, {
        ...webParams, platform: "web", ...(cursor ? { id: cursor.id, [feed.timeParam]: cursor.time } : {})
      });
      const page = (feed.kind === "like" ? object(data.total) : data);
      if (!page) throw new FeedReadError("平台未返回互动清单");
      let crossedWatermark = false;
      for (const row of objects(page.items)) {
        const time = timestamp(row[feed.timeParam], 1000);
        if (time === undefined) continue;
        if (time < since) { crossedWatermark = true; continue; }
        events.push(...interactionEvents(feed.kind, row, owner, time));
      }
      const next = object(page.cursor);
      if (crossedWatermark || (next && more(next.is_end))) return { events, failures: [] };
      const id = integerId(next?.id);
      const time = integerId(next?.time);
      if (!id || !time || (cursor?.id === id && cursor.time === time)) throw new FeedReadError("B 站分页互动游标未继续");
      if (Number(time) * 1000 < since) return { events, failures: [] };
      cursor = { id, time };
    }
    throw new FeedReadError("B 站分页互动达到本轮上限");
  } catch (error) {
    const labels = { like: "收到的赞", reply: "回复我的", at: "提到我的" };
    return { events, failures: [settledFailure(labels[feed.kind], error)] };
  }
}

export async function pollInbox(input: PollInput): Promise<{ events: InboxEvent[]; failures: string[] }> {
  if (!integerId(input.uid) || !/^[\x21-\x7e]{1,4096}$/.test(input.sessdata) || /[;"]/.test(input.sessdata)
    || !Number.isSafeInteger(input.since) || input.since < 0 || input.since > Math.floor(Number.MAX_SAFE_INTEGER / 1000)) {
    return { events: [], failures: ["B 站账号或读取检查点无效"] };
  }
  if (input.signal.aborted) return { events: [], failures: ["B 站读取已中断"] };
  // Bilibili message and interaction event timestamps have second precision.
  // Revisit the boundary second and let the caller's durable IDs deduplicate it.
  const since = Math.floor(input.since / 1000) * 1000;
  const signal = AbortSignal.any([input.signal, AbortSignal.timeout(pollTimeoutMs)]);
  const read = createReader(input, signal);
  const results = await Promise.all([pollDirect(read, input.uid, since, signal),
    ...interactions.map(feed => pollInteraction(read, feed, input.uid, since))]);
  const unique = new Map<string, InboxEvent>();
  for (const result of results) for (const event of result.events) unique.set(`${event.kind}:${event.id}`, event);
  const failures = [...new Set(results.flatMap(result => result.failures))];
  if (signal.aborted && failures.length === 0) failures.push("B 站读取已中断");
  return { events: [...unique.values()].sort((a, b) => a.time - b.time || a.id.localeCompare(b.id)), failures };
}
