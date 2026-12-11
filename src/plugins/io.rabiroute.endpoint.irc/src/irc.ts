/**
 * IRC 协议切片：行解析、消息归一、会话键、字节分片、去重、握手与出站传输。
 *
 * 本模块不拥有长跑生命周期，只负责「一行怎么读、一条消息怎么归一、一条命令怎么写」，
 * 以及可以完全离线验证的纯函数；连接建立、重连与状态回写由适配器驱动。
 */
import net from "node:net";
import tls from "node:tls";
import { createHash } from "node:crypto";

export const DEFAULT_IRC_PORT = 6667;
export const DEFAULT_IRC_TLS_PORT = 6697;
/**
 * IRC 单行上限 512 字节（含 CRLF）。`PRIVMSG <target> :` 前缀最长占用约 100 字节，
 * 这里取 400 作为正文预算，避免拼装后越过服务器上限被截断或被断开。
 */
export const DEFAULT_IRC_MAX_BYTES = 400;
/** 注册（收到 001）的等待上限；超时说明服务器没回应 NICK/USER，重试也无意义。 */
export const DEFAULT_IRC_READY_TIMEOUT_MS = 15000;

const CTCP_DELIMITER = "\u0001";

export type IrcEndpoint = {
  host: string;
  port: number;
  tls: boolean;
  nick: string;
  /** 归一后的频道名，逗号分隔的 `ircChannels` 已拆开并去重。 */
  channels: string[];
  serverPassword?: string;
  nickPassword?: string;
};

export type IrcParsedLine = {
  raw: string;
  prefix?: string;
  nick?: string;
  user?: string;
  host?: string;
  command: string;
  params: string[];
  trailing?: string;
};

export type IrcSendParams = {
  /** 会话目标：频道名、对方昵称，或本端会话键（`channel:` / `dm:` 前缀）。 */
  target: string;
  text: string;
  maxBytes?: number;
};

export type IrcSendResult = {
  messageId?: string;
  raw?: unknown;
};

/** 归一后的入站消息。适配器把它直接当作宿主 `EndpointMessageRecord` 使用。 */
export type IrcMessageRecord = {
  time: number;
  rawMessage: string;
  messageId: string;
  adapterType: "irc";
  endpointType: "irc";
  instanceId?: string;
  conversationId: string;
  chatId?: string;
  groupId?: string;
  userId?: string;
  senderId?: string;
  senderStableId?: string;
  senderIdentityTrusted: boolean;
  senderName?: string;
  identityNamespace?: string;
  messageType: string;
  repliedMessageId?: string;
  isSelf: boolean;
  segments?: unknown[];
  raw?: unknown;
};

function text(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function byteLength(value: string): number {
  return Buffer.byteLength(value, "utf8");
}

/** 定时器句柄在浏览器与 Node 类型下形态不同，统一走这里避免 `unref` 类型报错。 */
export function unrefTimer(timer: unknown): void {
  const holder = timer as { unref?: () => void } | undefined;
  holder?.unref?.();
}

export function isIrcChannelTarget(target: unknown): boolean {
  const value = typeof target === "string" ? target.trim() : "";
  return value.startsWith("#") || value.startsWith("&");
}

/**
 * 频道走 `channel:`，其余按私聊 `dm:`。私聊的目标在 IRC 里是「我自己」，
 * 所以要得到稳定会话键，调用方必须传入对话方昵称而不是 PRIVMSG 的 target。
 */
export function sessionKeyFromIrcTarget(target: unknown): string {
  const value = typeof target === "string" ? target.trim() : "";
  if (!value) return "";
  return isIrcChannelTarget(value) ? `channel:${value}` : `dm:${value}`;
}

/** Agent 主动发送传进来的是会话键；也接受裸频道名或裸昵称，避免调用方必须懂前缀。 */
export function ircTargetFromConversationKey(value: unknown): string {
  const key = typeof value === "string" ? value.trim() : "";
  if (!key) return "";
  if (key.startsWith("channel:")) return key.slice("channel:".length).trim();
  if (key.startsWith("dm:")) return key.slice("dm:".length).trim();
  return key;
}

/**
 * IRC 昵称比较不看大小写；RFC 还规定 `[]\^` 与 `{|}` 等价，
 * 这里只做大小写折叠——真实服务器上的自回环检测够用，且不会误伤普通昵称。
 */
export function isSelfIrcNick(nick: unknown, ownNick: unknown): boolean {
  const left = typeof nick === "string" ? nick.trim().toLowerCase() : "";
  const right = typeof ownNick === "string" ? ownNick.trim().toLowerCase() : "";
  return Boolean(left) && Boolean(right) && left === right;
}

export function normalizeIrcTls(value: unknown): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isFinite(value) ? value !== 0 : false;
  if (typeof value === "string") {
    return ["1", "true", "yes", "on", "tls"].includes(value.trim().toLowerCase());
  }
  return false;
}

/** 端口缺失或非法时按 TLS 取平台默认值（明文 6667 / TLS 6697）。 */
export function normalizeIrcPort(value: unknown, isTls = false): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (Number.isFinite(numeric) && numeric > 0) return Math.min(Math.trunc(numeric), 65535);
  return isTls ? DEFAULT_IRC_TLS_PORT : DEFAULT_IRC_PORT;
}

/**
 * `ircChannels` 是逗号分隔的频道清单。只保留 `#`/`&` 开头的名字：
 * 用户误填昵称时 JOIN 会得到无意义的 403/442，提前过滤比事后排障便宜。
 */
export function normalizeIrcChannels(value: unknown): string[] {
  const raw = Array.isArray(value) ? value.join(",") : typeof value === "string" ? value : "";
  const seen = new Set<string>();
  const channels: string[] = [];
  for (const part of String(raw).split(",")) {
    const name = part.trim();
    if (!name || !isIrcChannelTarget(name)) continue;
    const key = name.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    channels.push(name);
  }
  return channels;
}

export function assertIrcEndpoint(endpoint: Partial<IrcEndpoint>): asserts endpoint is IrcEndpoint {
  if (!text(endpoint.host)) {
    throw new Error("Missing IRC server host (ircHost).");
  }
  if (!text(endpoint.nick)) {
    throw new Error("Missing IRC nick (ircNick).");
  }
}

export function normalizeIrcError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const label = code === undefined || code === "" ? "" : `${String(code)}: `;
    return `${label}${error.message}`;
  }
  if (error && typeof error === "object") {
    const shaped = error as { message?: unknown; code?: unknown };
    const detail = typeof shaped.message === "string" ? shaped.message : "";
    if (detail) return shaped.code === undefined ? detail : `${String(shaped.code)}: ${detail}`;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/**
 * 日志脱敏双保险：既按已知口令原文遮蔽，又把 `PASS` / `IDENTIFY` 后面的
 * 任意内容打成占位，避免口令换了配置却漏进 adapter 日志。
 */
export function redactIrcText(value: string, ...secrets: Array<string | undefined>): string {
  let redacted = typeof value === "string" ? value : String(value ?? "");
  for (const secret of secrets) {
    const trimmed = typeof secret === "string" ? secret.trim() : "";
    if (trimmed) redacted = redacted.split(trimmed).join("<secret>");
  }
  return redacted
    .replace(/(\bPASS\s+)\S+/gi, "$1<secret>")
    .replace(/(\bIDENTIFY\s+)\S+/gi, "$1<secret>");
}

/**
 * 解析一行 IRC 消息（已去掉 CRLF）。
 *
 * `:prefix` / `@tags` / 命令 / 参数 / `:trailing` 的次序由 RFC 1459 与 IRCv3 共同决定，
 * trailing 里的空格必须原样保留，所以不能先按空格切完再拼回去。
 */
export function parseIrcLine(line: string): IrcParsedLine | null {
  const raw = typeof line === "string" ? line.replace(/[\r\n]+$/, "") : "";
  if (!raw.trim()) return null;

  let rest = raw;
  // IRCv3 message tags 永远在行首（早于 prefix），只是元数据，丢掉不影响语义。
  while (rest.startsWith("@")) {
    const space = rest.indexOf(" ");
    if (space < 0) return null;
    rest = rest.slice(space + 1).trimStart();
  }
  let prefix: string | undefined;
  if (rest.startsWith(":")) {
    const space = rest.indexOf(" ");
    if (space < 0) return null;
    prefix = rest.slice(1, space);
    rest = rest.slice(space + 1).trimStart();
  }
  if (!rest.trim()) return null;

  const commandMatch = /^(\S+)/.exec(rest);
  if (!commandMatch) return null;
  const command = commandMatch[1].toUpperCase();
  let cursor = rest.slice(commandMatch[1].length).trimStart();

  const params: string[] = [];
  let trailing: string | undefined;
  while (cursor.length > 0) {
    if (cursor.startsWith(":")) {
      trailing = cursor.slice(1);
      break;
    }
    const match = /^(\S+)/.exec(cursor);
    if (!match) break;
    params.push(match[1]);
    cursor = cursor.slice(match[1].length).trimStart();
  }

  const parsed: IrcParsedLine = { raw, command, params };
  if (prefix) parsed.prefix = prefix;
  if (trailing !== undefined) parsed.trailing = trailing;

  if (prefix) {
    const bang = prefix.indexOf("!");
    if (bang >= 0) {
      parsed.nick = prefix.slice(0, bang);
      const afterNick = prefix.slice(bang + 1);
      const at = afterNick.indexOf("@");
      if (at >= 0) {
        parsed.user = afterNick.slice(0, at);
        parsed.host = afterNick.slice(at + 1);
      } else {
        parsed.user = afterNick;
      }
    } else {
      // 没有 `!` 的前缀是服务器名（或裸昵称），只作排障用途保留。
      parsed.host = prefix;
    }
  }

  return parsed;
}

/**
 * 只把 PRIVMSG 的正文当消息。CTCP `ACTION` 转成 `* nick text`，
 * 其他 CTCP（VERSION / PING / TIME 等）是查询元数据，不进消息流。
 */
export function textFromIrcPrivmsg(parsed: IrcParsedLine | null | undefined): string {
  if (!parsed || parsed.command !== "PRIVMSG") return "";
  const body = typeof parsed.trailing === "string" ? parsed.trailing : "";
  if (!body) return "";
  if (body.startsWith(CTCP_DELIMITER)) {
    const inner = body.replace(/^\u0001/, "").replace(/\u0001$/, "");
    const action = /^ACTION(?:\s+([\s\S]*))?$/.exec(inner);
    if (!action) return "";
    const spoken = (action[1] ?? "").trim();
    const nick = text(parsed.nick);
    if (!spoken) return nick ? `* ${nick}` : "";
    return nick ? `* ${nick} ${spoken}` : `* ${spoken}`;
  }
  return body.trim();
}

/**
 * IRC 没有消息 ID，只能由内容推导去重键。
 * 同一秒内同一发送者在同一目标重复同一句会被判为重复——这是本端已知取舍。
 */
export function ircMessageId(time: number, target: string, nick: string, body: string): string {
  const stamp = Number.isFinite(time) ? Math.trunc(time) : 0;
  const digest = createHash("sha256")
    .update(`${stamp}|${target ?? ""}|${nick ?? ""}|${body ?? ""}`, "utf8")
    .digest("hex");
  return `irc-${digest.slice(0, 16)}`;
}

/** 身份命名空间用「服务器 + 端口」，不含任何凭据，可安全写进历史与身份记录。 */
export function ircIdentityNamespace(endpoint: Pick<IrcEndpoint, "host" | "port" | "tls">): string {
  const host = text(endpoint.host).toLowerCase();
  return `server:${host}:${normalizeIrcPort(endpoint.port, endpoint.tls)}`;
}

/**
 * 把一条 PRIVMSG 归一成入站记录。
 * 频道会话用频道名做键；私聊会话用对话方昵称（PRIVMSG 的 target 是自己）。
 */
export function recordFromIrcPrivmsg(
  parsed: IrcParsedLine | null | undefined,
  endpoint: IrcEndpoint,
  now = new Date()
): IrcMessageRecord | null {
  if (!parsed || parsed.command !== "PRIVMSG") return null;
  const nick = text(parsed.nick);
  if (!nick) return null;
  const target = text(parsed.params[0]);
  if (!target) return null;
  const body = textFromIrcPrivmsg(parsed);
  if (!body) return null;

  const isChannel = isIrcChannelTarget(target);
  const time = Math.floor(now.getTime() / 1000);
  const conversationId = isChannel ? sessionKeyFromIrcTarget(target) : sessionKeyFromIrcTarget(nick);
  const record: IrcMessageRecord = {
    time,
    rawMessage: body,
    messageId: ircMessageId(time, target, nick, body),
    adapterType: "irc",
    endpointType: "irc",
    conversationId,
    chatId: isChannel ? target : nick,
    senderId: nick,
    senderStableId: nick,
    senderIdentityTrusted: true,
    senderName: nick,
    identityNamespace: ircIdentityNamespace(endpoint),
    messageType: "text",
    isSelf: isSelfIrcNick(nick, endpoint.nick),
    segments: [{ type: "text", data: { text: body } }],
    raw: parsed
  };
  if (isChannel) record.groupId = target;
  record.userId = nick;
  return record;
}

/**
 * 按 UTF-8 字节预算切分正文，绝不把一个多字节字符劈成两半。
 * 先按换行切段，避免把上面那条自然的语义边界也压进同一个字节流。
 */
export function splitIrcMessage(value: string, maxBytes = DEFAULT_IRC_MAX_BYTES): string[] {
  const input = typeof value === "string" ? value : "";
  const limit = Number.isFinite(maxBytes) && maxBytes > 0
    ? Math.trunc(maxBytes)
    : DEFAULT_IRC_MAX_BYTES;
  const lines: string[] = [];
  for (const paragraph of input.split(/\r\n|\r|\n/)) {
    const trimmed = paragraph.replace(/\s+$/, "");
    if (!trimmed) continue;
    let current = "";
    let currentBytes = 0;
    for (const char of trimmed) {
      const charBytes = byteLength(char);
      if (current && currentBytes + charBytes > limit) {
        lines.push(current);
        current = "";
        currentBytes = 0;
      }
      current += char;
      currentBytes += charBytes;
    }
    if (current) lines.push(current);
  }
  return lines;
}

export type IrcDedupe = {
  admit(key: string | undefined): boolean;
  size(): number;
};

/** 内存去重，超过上限丢最旧键，长跑进程不会无界增长。 */
export function createIrcDedupe(limit = 500): IrcDedupe {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : 500;
  const seen = new Map<string, true>();
  return {
    admit(key) {
      if (!key) return true;
      if (seen.has(key)) return false;
      seen.set(key, true);
      while (seen.size > capacity) {
        const oldest = seen.keys().next();
        if (oldest.done) break;
        seen.delete(oldest.value);
      }
      return true;
    },
    size: () => seen.size
  };
}

/** 注册三行：服务器密码（可选）→ NICK → USER。 */
export function ircHandshakeLines(endpoint: IrcEndpoint): string[] {
  assertIrcEndpoint(endpoint);
  const nick = endpoint.nick.trim();
  const lines: string[] = [];
  const serverPassword = text(endpoint.serverPassword);
  if (serverPassword) lines.push(`PASS ${serverPassword}`);
  lines.push(`NICK ${nick}`);
  lines.push(`USER ${nick} 0 * :RabiRoute`);
  return lines;
}

export function ircJoinLines(channels: readonly string[]): string[] {
  return channels
    .filter(channel => isIrcChannelTarget(channel))
    .map(channel => `JOIN ${String(channel).trim()}`);
}

/** 001 之后才发 NickServ IDENTIFY：注册前通道未开，PRIVMSG 会被服务器丢弃。 */
export function ircIdentifyLine(nickPassword?: string): string | undefined {
  const secret = text(nickPassword);
  return secret ? `PRIVMSG NickServ :IDENTIFY ${secret}` : undefined;
}

/** PING 可能出现在任意位置，token 可能在参数位也可能在 trailing 位。 */
export function ircPongLine(parsed: IrcParsedLine | null | undefined): string | undefined {
  if (!parsed || parsed.command !== "PING") return undefined;
  const token = parsed.trailing ?? parsed.params[0] ?? "";
  return `PONG :${token}`;
}

/** 稳定连接键：同一 host/port/TLS/昵称视为同一条会话，出站可复用入站连接。 */
export function ircEndpointKey(endpoint: Pick<IrcEndpoint, "host" | "port" | "tls" | "nick">): string {
  const host = text(endpoint.host).toLowerCase();
  const port = normalizeIrcPort(endpoint.port, endpoint.tls);
  return `${endpoint.tls ? "tls" : "tcp"}://${host}:${port}/${text(endpoint.nick).toLowerCase()}`;
}

// ---------------------------------------------------------------------------
// 传输层
// ---------------------------------------------------------------------------

export type IrcTransportEvents = {
  onConnect(): void;
  onData(chunk: string): void;
  onClose(reason: string): void;
  onError(error: unknown): void;
};

export type IrcTransport = {
  /** data 必须自带行结束符；本层不做缓冲与拼装。 */
  write(data: string): void;
  end(): void;
  readonly closed: boolean;
};

export type IrcTransportFactory = (endpoint: IrcEndpoint, events: IrcTransportEvents) => IrcTransport;

/**
 * 默认传输：明文用 `node:net`，`ircTls` 为真时用 `node:tls`。
 * 不提供「跳过证书校验」开关——那会把中间人风险写成默认配置。
 */
export function createIrcTransport(endpoint: IrcEndpoint, events: IrcTransportEvents): IrcTransport {
  assertIrcEndpoint(endpoint);
  const host = endpoint.host.trim();
  const port = normalizeIrcPort(endpoint.port, endpoint.tls);
  let closed = false;

  // IP 地址不能当 SNI，否则 Node 会告警或握手失败。
  const looksLikeIp = /^\d{1,3}(?:\.\d{1,3}){3}$/.test(host) || host.includes(":");
  const socket = endpoint.tls
    ? tls.connect(looksLikeIp ? { host, port } : { host, port, servername: host })
    : net.connect({ host, port });
  socket.setEncoding("utf8");

  socket.on(endpoint.tls ? "secureConnect" : "connect", () => {
    if (!closed) events.onConnect();
  });
  socket.on("data", chunk => {
    if (!closed) events.onData(String(chunk));
  });
  socket.on("error", error => {
    if (!closed) events.onError(error);
  });
  socket.on("close", () => {
    if (closed) return;
    closed = true;
    events.onClose("closed");
  });

  return {
    write(data) {
      if (!closed) socket.write(data);
    },
    end() {
      if (closed) return;
      closed = true;
      socket.end();
    },
    get closed() {
      return closed;
    }
  };
}

// ---------------------------------------------------------------------------
// 出站连接池
// ---------------------------------------------------------------------------

type OutboundSession = {
  readonly endpointKey: string;
  readonly transport: IrcTransport;
  readonly ready: Promise<void>;
};

const outboundSessions = new Map<string, OutboundSession>();

/**
 * 同一个 IRC 昵称不能同时存在两条连接，所以出站优先复用适配器已经注册好的入站连接。
 * 共享表挂在 `globalThis` 上：gateway 与 manager 的构建产物各有自己的模块实例，
 * 只有 symbol 键的全局表能让它们在同一进程里看到同一条连接。
 */
const SHARED_TRANSPORTS_KEY = Symbol.for("rabiroute.endpoint.irc.inbound");

type SharedTransportTable = Map<string, IrcTransport>;

function sharedTransportTable(): SharedTransportTable {
  const holder = globalThis as unknown as { [key: symbol]: SharedTransportTable | undefined };
  const current = holder[SHARED_TRANSPORTS_KEY];
  if (current) return current;
  const created: SharedTransportTable = new Map();
  holder[SHARED_TRANSPORTS_KEY] = created;
  return created;
}

export function registerIrcInboundTransport(
  endpoint: Pick<IrcEndpoint, "host" | "port" | "tls" | "nick">,
  transport: IrcTransport
): void {
  sharedTransportTable().set(ircEndpointKey(endpoint), transport);
}

export function unregisterIrcInboundTransport(
  endpoint: Pick<IrcEndpoint, "host" | "port" | "tls" | "nick">,
  transport?: IrcTransport
): void {
  const table = sharedTransportTable();
  const key = ircEndpointKey(endpoint);
  const current = table.get(key);
  // 只注销自己登记的那一条，避免重连窗口里把新连接抹掉。
  if (!transport || current === transport) table.delete(key);
}

export function disposeIrcClients(): void {
  for (const session of outboundSessions.values()) {
    try {
      session.transport.end();
    } catch {
      // 关闭失败只影响资源回收，不阻断其他会话。
    }
  }
  outboundSessions.clear();
}

export type IrcSendOptions = {
  transportFactory?: IrcTransportFactory;
  readyTimeoutMs?: number;
  now?: () => Date;
};

function createOutboundSession(
  endpoint: IrcEndpoint,
  options: IrcSendOptions
): OutboundSession {
  const key = ircEndpointKey(endpoint);
  let settled = false;
  let settleReady!: (error?: unknown) => void;
  const ready = new Promise<void>((resolve, reject) => {
    settleReady = error => {
      if (settled) return;
      settled = true;
      if (error === undefined) resolve();
      else reject(error instanceof Error ? error : new Error(normalizeIrcError(error)));
    };
  });
  // 调用方不一定立刻 await，先挂一个空 catch 避免未处理的拒绝事件。
  void ready.catch(() => {});

  let buffer = "";
  // 用 ref 承接工厂返回值：事件回调可能在工厂返回前被触发，直接引用 const 会踩 TDZ。
  let transportRef: IrcTransport | undefined;

  const timeoutMs = Number.isFinite(options.readyTimeoutMs) && Number(options.readyTimeoutMs) > 0
    ? Math.trunc(Number(options.readyTimeoutMs))
    : DEFAULT_IRC_READY_TIMEOUT_MS;
  const timer = setTimeout(() => {
    settleReady(new Error(`IRC 服务器在 ${timeoutMs} 毫秒内没有完成注册（未收到 001）。`));
  }, timeoutMs);
  unrefTimer(timer);

  const factory = options.transportFactory ?? createIrcTransport;
  const transport = factory(endpoint, {
    onConnect() {
      for (const line of ircHandshakeLines(endpoint)) transportRef?.write(`${line}\r\n`);
    },
    onData(chunk) {
      buffer += chunk;
      let index = buffer.indexOf("\n");
      while (index >= 0) {
        const line = buffer.slice(0, index).replace(/\r$/, "");
        buffer = buffer.slice(index + 1);
        const parsed = parseIrcLine(line);
        if (parsed) {
          if (parsed.command === "PING") {
            const pong = ircPongLine(parsed);
            if (pong) transportRef?.write(`${pong}\r\n`);
          } else if (parsed.command === "001") {
            for (const join of ircJoinLines(endpoint.channels)) transportRef?.write(`${join}\r\n`);
            const identify = ircIdentifyLine(endpoint.nickPassword);
            if (identify) transportRef?.write(`${identify}\r\n`);
            settleReady();
          } else if (parsed.command === "433" || parsed.command === "432") {
            settleReady(new Error(`IRC 昵称 ${endpoint.nick} 已被占用或无效（${parsed.command}）。`));
          } else if (parsed.command === "464") {
            settleReady(new Error("IRC 服务器拒绝了服务器密码（464）。"));
          } else if (parsed.command === "ERROR") {
            settleReady(new Error(`IRC 服务器关闭连接：${parsed.trailing ?? ""}`));
          }
        }
        index = buffer.indexOf("\n");
      }
    },
    onClose(reason) {
      outboundSessions.delete(key);
      settleReady(new Error(`IRC 连接已关闭：${reason}`));
    },
    onError(error) {
      settleReady(error);
    }
  });

  transportRef = transport;
  const session: OutboundSession = { endpointKey: key, transport, ready };
  void ready.then(
    () => clearTimeout(timer),
    () => {
      clearTimeout(timer);
      outboundSessions.delete(key);
      try {
        transport.end();
      } catch {
        // 连接失败路径上的关闭错误没有额外价值。
      }
    }
  );
  return session;
}

async function acquireIrcOutboundSession(
  endpoint: IrcEndpoint,
  options: IrcSendOptions
): Promise<OutboundSession> {
  const key = ircEndpointKey(endpoint);
  const shared = sharedTransportTable().get(key);
  if (shared && !shared.closed) {
    return { endpointKey: key, transport: shared, ready: Promise.resolve() };
  }
  const cached = outboundSessions.get(key);
  if (cached && !cached.transport.closed) {
    await cached.ready;
    return cached;
  }
  const created = createOutboundSession(endpoint, options);
  outboundSessions.set(key, created);
  await created.ready;
  return created;
}

/** 超长正文按字节预算切分后逐行发送，返回本地生成的消息标识（IRC 没有服务端消息 ID）。 */
export async function sendIrcMessage(
  endpoint: IrcEndpoint,
  params: IrcSendParams,
  options: IrcSendOptions = {}
): Promise<IrcSendResult> {
  assertIrcEndpoint(endpoint);
  const target = ircTargetFromConversationKey(params.target);
  if (!target) {
    throw new Error("Missing IRC target.");
  }
  const body = typeof params.text === "string" ? params.text : "";
  if (!body.trim()) {
    throw new Error("Missing IRC message text.");
  }
  const lines = splitIrcMessage(body, params.maxBytes);
  if (lines.length === 0) {
    throw new Error("Missing IRC message text.");
  }

  const session = await acquireIrcOutboundSession(endpoint, options);
  for (const line of lines) session.transport.write(`PRIVMSG ${target} :${line}\r\n`);

  const now = options.now?.() ?? new Date();
  return {
    messageId: ircMessageId(Math.floor(now.getTime() / 1000), target, endpoint.nick, body),
    raw: { target, lines }
  };
}

// ---------------------------------------------------------------------------
// Agent 主动发送
// ---------------------------------------------------------------------------

export type IrcVariantSenderInput = {
  target: Readonly<Record<string, unknown>>;
  data: Readonly<Record<string, unknown>>;
};

export type IrcVariantSenderResult = {
  messageId: string;
  conversationKey: string;
};

/**
 * 会话 ID 优先读 `target.conversationId`；也接受扁平的同级字段，
 * 避免调用方按扁平参数传参时静默丢目标。
 */
export function ircVariantConversationId(input: IrcVariantSenderInput): string {
  const target = input.target as unknown;
  const nested = target && typeof target === "object"
    ? (target as { conversationId?: unknown }).conversationId
    : undefined;
  const flat = (input as unknown as { conversationId?: unknown }).conversationId;
  return String(nested ?? flat ?? "").trim();
}

/**
 * Agent 主动发送的纯逻辑：参数校验 + 结果归一。
 * 依赖以参数注入，单测可以完全不碰宿主配置和网络。
 */
export function createIrcTextVariantSender(dependencies: {
  endpoint: () => IrcEndpoint;
  send: typeof sendIrcMessage;
}): (input: IrcVariantSenderInput) => Promise<IrcVariantSenderResult> {
  return async input => {
    const conversationId = ircVariantConversationId(input);
    const body = String(input.data?.text ?? "");
    if (!conversationId) {
      throw new Error("Missing irc conversation id.");
    }
    if (!body.trim()) {
      throw new Error("Missing irc message text.");
    }
    const endpoint = dependencies.endpoint();
    const target = ircTargetFromConversationKey(conversationId);
    const result = await dependencies.send(endpoint, { target, text: body });
    const messageId = String(result.messageId ?? "").trim();
    if (!messageId) {
      throw new Error("irc returned no message ID.");
    }
    return { messageId, conversationKey: conversationId };
  };
}
