/**
 * 邮件消息端协议切片：最小 SMTP 发送与最小 IMAP 接收。
 *
 * 这里不拥有定时器与运行生命周期，套接字由调用方注入，因此所有函数都能离线单测。
 * 传输层内部按字节保真（行与字面量都以 Buffer 计数），只有对外的文本字段才按字符集解码。
 */

import { randomBytes } from "node:crypto";
import net from "node:net";
import { gmailProxy, openTunnel } from "./mailProxy.js";
import { validQqCode } from "./providers.js";
import tls from "node:tls";

export const DEFAULT_EMAIL_SMTP_PORT = 465;
export const DEFAULT_EMAIL_IMAP_PORT = 993;
export const DEFAULT_EMAIL_TIMEOUT_MS = 30_000;
export const DEFAULT_EMAIL_IMAP_MAILBOX = "INBOX";
/** 监听器保留最近的去重键。 */
export const DEFAULT_EMAIL_DEDUPE_LIMIT = 500;

const CRLF = "\r\n";

export type EmailEndpoint = {
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  imapHost: string;
  imapPort: number;
  username: string;
  password: string;
  oauthRef?: string;
  authorize?: (endpoint: EmailEndpoint) => Promise<string | undefined>;
  from: string;
  displayName?: string;
};

export type EmailSendParams = {
  to: string;
  text: string;
  subject?: string;
  inReplyTo?: string;
};

export type EmailSendResult = {
  messageId: string;
};

/** 邮件服务器在协议层明确拒绝时带状态码，适配器据此区分「配置错」与「网络抖动」。 */
export class EmailProtocolError extends Error {
  readonly code?: number;

  constructor(message: string, code?: number) {
    super(message);
    this.name = "EmailProtocolError";
    if (code !== undefined) this.code = code;
  }
}

/** 认证失败单独成类：重试不会自愈，适配器要停在 error 而不是空转。 */
export class EmailAuthError extends EmailProtocolError {
  constructor(message: string, code?: number) {
    super(message, code);
    this.name = "EmailAuthError";
  }
}

/** 只描述本端真正用到的套接字能力，便于单测注入 EventEmitter。 */
export type EmailSocketLike = {
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  removeListener?(event: string, listener: (...args: unknown[]) => void): unknown;
  write(chunk: string): unknown;
  end?(): void;
  destroy(error?: Error): void;
};

export type EmailSocketTarget = {
  host: string;
  port: number;
  secure: boolean;
};

export type EmailSocketFactory = (target: EmailSocketTarget) => EmailSocketLike;

function isIpAddress(host: string): boolean {
  return /^\d{1,3}(\.\d{1,3}){3}$/.test(host) || host.includes(":");
}

/** SMTP 非直连模式先建立 TCP，再强制升级 TLS。 */
export function defaultEmailSocketFactory(target: EmailSocketTarget): EmailSocketLike {
  if (target.secure) {
    return tls.connect({
      host: target.host,
      port: target.port,
      // 用 IP 直连时不能提供 SNI，否则部分服务器会拒绝握手。
      ...(isIpAddress(target.host) ? {} : { servername: target.host })
    }) as unknown as EmailSocketLike;
  }
  return net.connect({ host: target.host, port: target.port }) as unknown as EmailSocketLike;
}

let connections = new AbortController();
async function mailSocket(target: EmailSocketTarget, signal = connections.signal): Promise<EmailSocketLike> {
  const proxy = target.secure ? await gmailProxy(target.host) : undefined;
  signal.throwIfAborted();
  if (!proxy) return connectEmailSocket(defaultEmailSocketFactory, target);
  const socket = await openTunnel(proxy, target.host, target.port, signal);
  return connectEmailSocket(() => tls.connect({ socket, servername: target.host }) as unknown as EmailSocketLike, target);
}

const activeEmailSockets = new Set<EmailSocketLike>();

function connectEmailSocket(factory: EmailSocketFactory, target: EmailSocketTarget): EmailSocketLike {
  const socket = factory(target);
  activeEmailSockets.add(socket);
  socket.on("close", () => {
    activeEmailSockets.delete(socket);
  });
  return socket;
}

/** 端点停止时统一回收在途套接字；单测可反复调用。 */
export function disposeEmailClients(): void {
  connections.abort();
  connections = new AbortController();
  for (const socket of [...activeEmailSockets]) {
    activeEmailSockets.delete(socket);
    try {
      socket.destroy();
    } catch {
      // 已关闭的套接字再销毁会抛错，清理路径不需要把错误继续放大。
    }
  }
}

export type EmailLineReader = {
  readLine(): Promise<string>;
  readBytes(length: number): Promise<string>;
  dispose(): void;
};

/**
 * 行读取器：SMTP 与 IMAP 都按 CRLF 分帧，IMAP 的字面量再按精确字节数读取。
 * 超时按「单次等待」计算，避免长时间轮询把一次连接拖成永不结束。
 */
export function createEmailLineReader(socket: EmailSocketLike, timeoutMs = DEFAULT_EMAIL_TIMEOUT_MS,
  maxBytes = Infinity): EmailLineReader {
  const budget = Number.isFinite(timeoutMs) && timeoutMs > 0 ? Math.trunc(timeoutMs) : DEFAULT_EMAIL_TIMEOUT_MS;
  let remaining = maxBytes;
  let buffer = Buffer.alloc(0);
  let failure: Error | undefined;
  let closed = false;
  const waiters: Array<() => void> = [];

  const notify = (): void => {
    const pending = waiters.splice(0, waiters.length);
    for (const resolve of pending) resolve();
  };

  const onData = (chunk: unknown): void => {
    if (chunk === undefined || chunk === null) return;
    const bytes = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk), "utf8");
    remaining -= bytes.length;
    if (remaining < 0) {
      failure = new EmailProtocolError("邮件服务器响应过大。");
      notify();
      return;
    }
    buffer = Buffer.concat([buffer, bytes]);
    notify();
  };
  const onError = (error: unknown): void => {
    failure = error instanceof Error ? error : new Error(String(error));
    notify();
  };
  const onClose = (): void => {
    closed = true;
    notify();
  };

  socket.on("data", onData);
  socket.on("error", onError);
  socket.on("close", onClose);

  function waitForChange(deadline: number): Promise<void> {
    const remain = deadline - Date.now();
    if (remain <= 0) return Promise.reject(new EmailProtocolError("等待邮件服务器响应超时。"));
    return new Promise<void>((resolve, reject) => {
      let settled = false;
      const waiter = (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        const index = waiters.indexOf(waiter);
        if (index >= 0) waiters.splice(index, 1);
        reject(new EmailProtocolError("等待邮件服务器响应超时。"));
      }, remain);
      waiters.push(waiter);
    });
  }

  async function readLine(): Promise<string> {
    const deadline = Date.now() + budget;
    for (;;) {
      const index = buffer.indexOf(CRLF);
      if (index >= 0) {
        const line = buffer.subarray(0, index).toString("utf8");
        buffer = buffer.subarray(index + CRLF.length);
        return line;
      }
      if (failure) throw failure;
      if (closed) throw new EmailProtocolError("邮件服务器在响应途中关闭了连接。");
      await waitForChange(deadline);
    }
  }

  async function readBytes(length: number): Promise<string> {
    if (length > maxBytes) throw new EmailProtocolError("邮件服务器响应过大。");
    const want = Number.isFinite(length) ? Math.max(0, Math.trunc(length)) : 0;
    const deadline = Date.now() + budget;
    for (;;) {
      if (buffer.length >= want) {
        const chunk = buffer.subarray(0, want).toString("utf8");
        buffer = buffer.subarray(want);
        return chunk;
      }
      if (failure) throw failure;
      if (closed) throw new EmailProtocolError("邮件服务器在响应途中关闭了连接。");
      await waitForChange(deadline);
    }
  }

  return {
    readLine,
    readBytes,
    dispose() {
      socket.removeListener?.("data", onData);
      socket.removeListener?.("error", onError);
      socket.removeListener?.("close", onClose);
      waiters.splice(0, waiters.length);
    }
  };
}

function cleanText(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

export function normalizeEmailPort(value: unknown, fallback: number): number {
  const numeric = typeof value === "number" ? value : Number(value);
  if (!Number.isFinite(numeric)) return fallback;
  const port = Math.trunc(numeric);
  return port > 0 && port <= 65535 ? port : fallback;
}

export function normalizeEmailBoolean(value: unknown, fallback: boolean): boolean {
  if (typeof value === "boolean") return value;
  if (typeof value === "number") return value !== 0;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (["1", "true", "yes", "on"].includes(text)) return true;
    if (["0", "false", "no", "off"].includes(text)) return false;
  }
  return fallback;
}

/** 从 `Name <a@b.c>` 里取地址；纯地址原样返回。 */
export function normalizeEmailAddress(value: unknown): string {
  const text = cleanText(value);
  if (!text) return "";
  const match = /<([^<>]+)>/.exec(text);
  if (match) return cleanText(match[1]);
  return cleanText(text.replace(/^<|>$/g, ""));
}

export function isEmailAddress(value: unknown): boolean {
  const address = normalizeEmailAddress(value);
  return /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(address);
}

export function normalizeEmailEndpoint(endpoint: Partial<EmailEndpoint>): EmailEndpoint {
  const smtpPort = normalizeEmailPort(endpoint.smtpPort, DEFAULT_EMAIL_SMTP_PORT);
  const username = cleanText(endpoint.username);
  const from = normalizeEmailAddress(endpoint.from) || username;
  return {
    smtpHost: cleanText(endpoint.smtpHost),
    smtpPort,
    // 465 直连 TLS，587 先协商 STARTTLS。
    smtpSecure: normalizeEmailBoolean(endpoint.smtpSecure, true),
    imapHost: cleanText(endpoint.imapHost),
    imapPort: normalizeEmailPort(endpoint.imapPort, DEFAULT_EMAIL_IMAP_PORT),
    username,
    oauthRef: endpoint.oauthRef,
    authorize: endpoint.authorize,
    password: typeof endpoint.password === "string" ? endpoint.password : "",
    from,
    displayName: cleanText(endpoint.displayName) || undefined
  };
}

export function assertEmailEndpoint(endpoint: Partial<EmailEndpoint>): asserts endpoint is EmailEndpoint {
  if (!cleanText(endpoint.smtpHost)) {
    throw new Error("Missing email SMTP host (emailSmtpHost).");
  }
  if (!cleanText(endpoint.imapHost)) {
    throw new Error("Missing email IMAP host (emailImapHost).");
  }
  if (!cleanText(endpoint.username)) {
    throw new Error("Missing email account username (emailUsername).");
  }
  if (/[\0\r\n]/.test(endpoint.username + (endpoint.password ?? ""))) throw new EmailAuthError("Invalid email credentials.");
  if (!endpoint.oauthRef && !cleanText(endpoint.password)) {
    throw new Error("Missing email account password (emailPassword).");
  }
  if (!endpoint.oauthRef && (endpoint.imapHost?.toLowerCase() === "imap.qq.com" || endpoint.smtpHost?.toLowerCase() === "smtp.qq.com")
      && !validQqCode(endpoint.password ?? "")) {
    throw new EmailAuthError("在 Rabi 同步 QQ 邮箱需要 16 位授权码。");
  }
}

export function normalizeEmailError(error: unknown): string {
  if (error instanceof Error) {
    const code = (error as Error & { code?: unknown }).code;
    const label = code === undefined || code === "" ? "" : `${String(code)}: `;
    return `${label}${error.message}`;
  }
  if (error && typeof error === "object") {
    const shaped = error as { message?: unknown; code?: unknown; response?: unknown };
    const detail = typeof shaped.message === "string" ? shaped.message : typeof shaped.response === "string" ? shaped.response : "";
    if (detail) return shaped.code === undefined ? detail : `${String(shaped.code)}: ${detail}`;
    try {
      return JSON.stringify(error);
    } catch {
      return String(error);
    }
  }
  return String(error);
}

/** 错误文本进日志与状态文件前先抹掉口令，避免服务器把认证原文回显到磁盘。 */
export function redactEmailSecret(text: string, secret?: string): string {
  const value = String(text ?? "");
  const hidden = typeof secret === "string" ? secret : "";
  if (!hidden) return value;
  return value.split(hidden).join("<redacted>");
}

/** 认证失败与 5xx 配置错误重试不会自愈，适配器要立即停下。 */
export function isFatalEmailError(error: unknown): boolean {
  if (error instanceof EmailAuthError) return true;
  const code = (error as { code?: unknown } | undefined)?.code;
  return typeof code === "number" && code >= 500;
}

/* ------------------------------------------------------------------ *
 * RFC 2047 头部编码
 * ------------------------------------------------------------------ */

const ENCODED_WORD = /=\?([^?\s]+)\?([BbQq])\?([^?\s]*)\?=/;

function decodeBytesWithCharset(bytes: Buffer, charset?: string): string {
  const label = cleanText(charset).toLowerCase();
  if (!label || label === "utf-8" || label === "utf8" || label === "us-ascii" || label === "ascii") {
    return bytes.toString("utf8");
  }
  try {
    return new TextDecoder(label).decode(bytes);
  } catch {
    return bytes.toString("utf8");
  }
}

function decodeQuotedPrintableBytes(value: string): Buffer {
  const source = value.replace(/=\r?\n/g, "");
  const bytes: number[] = [];
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (char === "=") {
      const hex = source.slice(index + 1, index + 3);
      if (/^[0-9A-Fa-f]{2}$/.test(hex)) {
        bytes.push(Number.parseInt(hex, 16));
        index += 2;
        continue;
      }
    }
    if (char === "_") {
      bytes.push(0x20);
      continue;
    }
    const encoded = Buffer.from(char, "utf8");
    for (const byte of encoded) bytes.push(byte);
  }
  return Buffer.from(bytes);
}

function decodeEncodedWord(token: string): string {
  const match = ENCODED_WORD.exec(token);
  if (!match) return token;
  const charset = match[1].split("*")[0];
  const encoding = match[2].toUpperCase();
  const payload = match[3];
  const bytes = encoding === "B" ? Buffer.from(payload, "base64") : decodeQuotedPrintableBytes(payload);
  return decodeBytesWithCharset(bytes, charset);
}

/**
 * 解码 RFC 2047 编码字。相邻编码字之间的折叠空白必须一并吞掉，
 * 否则中文主题会被拆成多个字并在中间插入多余空格。
 */
export function decodeRfc2047(text: unknown): string {
  const source = typeof text === "string" ? text : String(text ?? "");
  if (!source) return "";
  const unfolded = source.replace(/\r?\n[ \t]+/g, " ");
  const sequence = /=\?[^?\s]+\?[BbQq]\?[^?\s]*\?=(?:[ \t]+(?==\?[^?\s]+\?[BbQq]\?[^?\s]*\?=))?/g;
  return unfolded.replace(sequence, token => decodeEncodedWord(token.trimEnd()));
}

/** RFC 2047 要求每个编码字不超过 75 字符，因此按字符边界切分后再 base64。 */
export function encodeRfc2047(text: unknown): string {
  const value = typeof text === "string" ? text : String(text ?? "");
  if (!value) return "";
  if (/^[\x20-\x7E]*$/.test(value) && !value.includes("=?")) return value;
  const chunks: string[] = [];
  let current = "";
  let bytes = 0;
  for (const char of value) {
    const size = Buffer.byteLength(char, "utf8");
    if (current && bytes + size > 45) {
      chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
      current = "";
      bytes = 0;
    }
    current += char;
    bytes += size;
  }
  if (current) chunks.push(`=?UTF-8?B?${Buffer.from(current, "utf8").toString("base64")}?=`);
  return chunks.join(`${CRLF} `);
}

function formatMailbox(address: string, name?: string): string {
  const mailbox = normalizeEmailAddress(address);
  const display = cleanText(name);
  if (!display) return mailbox;
  const encoded = encodeRfc2047(display);
  if (encoded !== display) return `${encoded} <${mailbox}>`;
  if (/[,;:<>@"\\]/.test(display)) return `"${display.replace(/(["\\])/g, "\\$1")}" <${mailbox}>`;
  return `${display} <${mailbox}>`;
}

const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

function padTwo(value: number): string {
  return String(value).padStart(2, "0");
}

/** RFC 5322 日期必须带本地时区偏移，`toUTCString` 的 GMT 写法在部分客户端显示不友好。 */
export function formatEmailDate(date: Date): string {
  const offsetMinutes = -date.getTimezoneOffset();
  const sign = offsetMinutes >= 0 ? "+" : "-";
  const absolute = Math.abs(offsetMinutes);
  const zone = `${sign}${padTwo(Math.floor(absolute / 60))}${padTwo(absolute % 60)}`;
  return [
    `${DAY_NAMES[date.getDay()]},`,
    padTwo(date.getDate()),
    MONTH_NAMES[date.getMonth()],
    String(date.getFullYear()),
    `${padTwo(date.getHours())}:${padTwo(date.getMinutes())}:${padTwo(date.getSeconds())}`,
    zone
  ].join(" ");
}

export function createEmailMessageId(
  from: string,
  date: Date,
  random: () => string = () => randomBytes(8).toString("hex")
): string {
  const domain = (normalizeEmailAddress(from).split("@")[1] || "rabiroute.local").replace(/[^A-Za-z0-9.-]/g, "");
  return `<${date.getTime().toString(36)}.${random()}@${domain || "rabiroute.local"}>`;
}

export function normalizeCrlf(text: string): string {
  return String(text ?? "").replace(/\r\n|\r|\n/g, CRLF);
}

/** SMTP 透明传输：行首的点要复制一份，否则服务器会把正文里的点当成结束标记。 */
export function dotStuff(body: string): string {
  return normalizeCrlf(body)
    .split(CRLF)
    .map(line => (line.startsWith(".") ? `.${line}` : line))
    .join(CRLF);
}

function base64Body(text: string): string {
  const encoded = Buffer.from(text, "utf8").toString("base64");
  const lines: string[] = [];
  for (let index = 0; index < encoded.length; index += 76) {
    lines.push(encoded.slice(index, index + 76));
  }
  return lines.join(CRLF);
}

export type EmailMimeParams = {
  from: string;
  fromName?: string;
  to: string;
  subject?: string;
  text: string;
  date?: Date;
  messageId?: string;
  inReplyTo?: string;
};

/** 只产出 UTF-8 base64 单一分段的纯文本邮件，避免引入 MIME 库。 */
export function buildMimeMessage(params: EmailMimeParams): string {
  const from = normalizeEmailAddress(params.from);
  if (!from) throw new Error("Missing email sender address (emailFrom).");
  const to = normalizeEmailAddress(params.to);
  if (!to) throw new Error("Missing email recipient address.");
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) throw new Error("Missing email message text.");
  const date = params.date ?? new Date();
  const messageId = cleanText(params.messageId) || createEmailMessageId(from, date);
  const headers = [
    `From: ${formatMailbox(from, params.fromName)}`,
    `To: ${formatMailbox(to)}`,
    `Subject: ${encodeRfc2047(cleanText(params.subject) || "RabiRoute")}`,
    `Date: ${formatEmailDate(date)}`,
    `Message-ID: ${messageId}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=UTF-8",
    "Content-Transfer-Encoding: base64"
  ];
  const inReplyTo = cleanText(params.inReplyTo);
  if (inReplyTo) headers.push(`In-Reply-To: ${inReplyTo}`);
  return normalizeCrlf(`${headers.join(CRLF)}${CRLF}${CRLF}${base64Body(normalizeCrlf(text))}`);
}

/* ------------------------------------------------------------------ *
 * SMTP 发送
 * ------------------------------------------------------------------ */

export type SmtpReply = {
  code: number;
  lines: string[];
  text: string;
};

/** 读一个完整 SMTP 回复：多行回复以 `nnn ` 结尾，`nnn-` 表示后续还有行。 */
export async function readSmtpReply(reader: EmailLineReader): Promise<SmtpReply> {
  const lines: string[] = [];
  for (;;) {
    const line = await reader.readLine();
    lines.push(line);
    const match = /^(\d{3})([ -])/.exec(line);
    if (!match) continue;
    if (match[2] === " ") {
      return { code: Number(match[1]), lines, text: lines.join("\n") };
    }
  }
}

function expectSmtpCode(reply: SmtpReply, accepted: readonly number[], stage: string): void {
  if (accepted.includes(reply.code)) return;
  const detail = reply.lines[reply.lines.length - 1] ?? "";
  throw new EmailProtocolError(`SMTP ${stage} 失败（${reply.code}）：${detail}`, reply.code);
}

async function resolveOAuth(endpoint: EmailEndpoint) {
  if (!endpoint.oauthRef) return;
  const value = await endpoint.authorize?.(endpoint).catch(() => undefined);
  if (!value) throw new EmailAuthError("邮箱授权不可用，请重新授权。");
  return value;
}

export type SmtpTransactionOptions = {
  endpoint: EmailEndpoint;
  to: string;
  message: string;
  socketFactory?: EmailSocketFactory;
  timeoutMs?: number;
};

/**
 * 一次完整的 SMTP 会话：欢迎语 → EHLO → 可选 AUTH LOGIN → MAIL FROM → RCPT TO → DATA → QUIT。
 * 非直连模式必须完成 STARTTLS 后才允许认证。
 */
export async function runSmtpTransaction(options: SmtpTransactionOptions): Promise<void> {
  const endpoint = options.endpoint;
  assertEmailEndpoint(endpoint);
  const to = normalizeEmailAddress(options.to);
  if (!isEmailAddress(to)) throw new Error("Missing email recipient address.");

  const auth = endpoint.oauthRef ? await resolveOAuth(endpoint) : undefined;
  const target = { host: endpoint.smtpHost, port: endpoint.smtpPort, secure: endpoint.smtpSecure };
  let socket = options.socketFactory ? connectEmailSocket(options.socketFactory, target) : await mailSocket(target);
  let reader = createEmailLineReader(socket, options.timeoutMs);

  const write = (line: string): void => {
    socket.write(`${line}${CRLF}`);
  };

  try {
    expectSmtpCode(await readSmtpReply(reader), [220], "读取欢迎响应");

    write("EHLO rabiroute");
    let hello = await readSmtpReply(reader);
    expectSmtpCode(hello, [250], "EHLO");
    if (!endpoint.smtpSecure) {
      if (!hello.lines.some(line => /^250[ -]STARTTLS\b/i.test(line))) throw new EmailProtocolError("SMTP 服务器不支持 STARTTLS。");
      write("STARTTLS");
      expectSmtpCode(await readSmtpReply(reader), [220], "STARTTLS");
      reader.dispose();
      const raw = socket;
      socket = connectEmailSocket(() => tls.connect({
        socket: raw as net.Socket, host: endpoint.smtpHost,
        ...(isIpAddress(endpoint.smtpHost) ? {} : { servername: endpoint.smtpHost })
      }) as unknown as EmailSocketLike, { host: endpoint.smtpHost, port: endpoint.smtpPort, secure: true });
      reader = createEmailLineReader(socket, options.timeoutMs);
      write("EHLO rabiroute");
      hello = await readSmtpReply(reader);
      expectSmtpCode(hello, [250], "EHLO");
    }

    if (auth) {
      write("AUTH XOAUTH2 " + auth);
      const reply = await readSmtpReply(reader);
      if (reply.code !== 235) throw new EmailAuthError("SMTP OAuth 授权失败。", reply.code);
    } else if (hello.lines.some(line => /^250[ -]AUTH\b.*\bPLAIN\b/i.test(line) && !/\bLOGIN\b/i.test(line))) {
      write("AUTH PLAIN " + Buffer.from("\0" + endpoint.username + "\0" + endpoint.password).toString("base64"));
      const reply = await readSmtpReply(reader);
      if (reply.code !== 235) throw new EmailAuthError("SMTP 认证失败。", reply.code);
    } else if (endpoint.username) {
      write("AUTH LOGIN");
      let reply = await readSmtpReply(reader);
      if (reply.code === 334) {
        write(Buffer.from(endpoint.username, "utf8").toString("base64"));
        reply = await readSmtpReply(reader);
      }
      if (reply.code === 334) {
        write(Buffer.from(endpoint.password, "utf8").toString("base64"));
        reply = await readSmtpReply(reader);
      }
      if (reply.code !== 235) {
        throw new EmailAuthError("SMTP 认证失败（" + reply.code + "）", reply.code);
      }
    }

    write(`MAIL FROM:<${endpoint.from}>`);
    expectSmtpCode(await readSmtpReply(reader), [250], "MAIL FROM");

    write(`RCPT TO:<${to}>`);
    expectSmtpCode(await readSmtpReply(reader), [250, 251], "RCPT TO");

    write("DATA");
    expectSmtpCode(await readSmtpReply(reader), [354], "DATA");

    const stuffed = dotStuff(options.message);
    socket.write(stuffed.endsWith(CRLF) ? `${stuffed}.${CRLF}` : `${stuffed}${CRLF}.${CRLF}`);
    expectSmtpCode(await readSmtpReply(reader), [250], "提交正文");

    write("QUIT");
    try {
      expectSmtpCode(await readSmtpReply(reader), [221], "QUIT");
    } catch {
      // 正文已被 250 接受，QUIT 阶段断链不影响发送结果。
    }
  } finally {
    reader.dispose();
    try {
      socket.end?.();
    } catch {
      // end 在已关闭的套接字上会抛错，清理以 destroy 为准。
    }
    try {
      socket.destroy();
    } catch {
      // 忽略销毁阶段的错误。
    }
  }
}

export type EmailSendOptions = {
  socketFactory?: EmailSocketFactory;
  timeoutMs?: number;
  date?: Date;
  messageId?: string;
};

export async function sendEmailMessage(
  endpoint: EmailEndpoint,
  params: EmailSendParams,
  options: EmailSendOptions = {}
): Promise<EmailSendResult> {
  assertEmailEndpoint(endpoint);
  const to = normalizeEmailAddress(params.to);
  if (!isEmailAddress(to)) throw new Error("Missing email recipient address.");
  const text = typeof params.text === "string" ? params.text : "";
  if (!text.trim()) throw new Error("Missing email message text.");
  const date = options.date ?? new Date();
  const messageId = cleanText(options.messageId) || createEmailMessageId(endpoint.from, date);
  const message = buildMimeMessage({
    from: endpoint.from,
    fromName: endpoint.displayName,
    to,
    subject: params.subject,
    text,
    date,
    messageId,
    inReplyTo: params.inReplyTo
  });
  await runSmtpTransaction({
    endpoint,
    to,
    message,
    socketFactory: options.socketFactory,
    timeoutMs: options.timeoutMs
  });
  return { messageId };
}

/* ------------------------------------------------------------------ *
 * IMAP 接收
 * ------------------------------------------------------------------ */

export type FetchedEmailMessage = {
  uid?: number;
  headers: string;
  body: string;
};

export function quoteImapString(value: string): string {
  if (/[\0\r\n]/.test(value)) throw new EmailProtocolError("IMAP 参数不能包含换行符或空字符。");
  return `"${String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

export function escapeImapQuotedString(value: string): string {
  return String(value).replace(/\\/g, "\\\\").replace(/"/g, '\\"');
}

function isImapTaggedLine(line: string, tag: string): boolean {
  return line.toLowerCase().startsWith(`${tag.toLowerCase()} `);
}

/** 读一个以指定 tag 结束的 IMAP 响应，字面量按 `{n}` 精确取字节。 */
export async function readImapResponse(reader: EmailLineReader, tag: string,
  replaceLiteral?: (value: string) => string): Promise<string> {
  let text = "";
  for (;;) {
    const line = await reader.readLine();
    const literal = /\{(\d+)\+?\}\s*$/.exec(line);
    if (literal) {
      const chunk = await reader.readBytes(Number(literal[1]));
      // 浏览时将正文单独保存，字面量中的 UID、标记行和换行均不参与协议解析。
      text += replaceLiteral ? line.slice(0, literal.index) + replaceLiteral(chunk) : line + CRLF + chunk;
      continue;
    }
    text += line + CRLF;
    if (isImapTaggedLine(line, tag)) return text;
  }
}

export function imapResponseStatus(text: string, tag: string): string {
  const prefix = tag.toLowerCase();
  for (const line of String(text ?? "").split(/\r?\n/)) {
    if (!line.toLowerCase().startsWith(`${prefix} `)) continue;
    return (line.slice(tag.length).trim().split(/\s+/)[0] ?? "").toUpperCase();
  }
  return "";
}

function assertImapOk(text: string, tag: string, stage: string, auth = false): void {
  const status = imapResponseStatus(text, tag);
  if (status === "OK" || status === "PREAUTH") return;
  const detail = String(text ?? "").split(/\r?\n/).filter(Boolean).pop() ?? "";
  const message = `IMAP ${stage} 失败（${status || "无响应状态"}）：${detail}`;
  if (auth) throw new EmailAuthError("IMAP LOGIN 失败，请检查授权码和收信服务。");
  throw new EmailProtocolError(message);
}

/** `* SEARCH 1 2 3` 只取 UID 列表，不依赖 IMAP 序列号。 */
export function parseImapSearchUids(text: string): number[] {
  const uids: number[] = [];
  for (const line of String(text ?? "").split(/\r?\n/)) {
    const match = /^\*\s+SEARCH\b(.*)$/i.exec(line.trim());
    if (!match) continue;
    for (const token of match[1].trim().split(/\s+/)) {
      const uid = Number(token);
      if (Number.isInteger(uid) && uid > 0) uids.push(uid);
    }
  }
  return uids;
}

/**
 * `UID SEARCH UID <lastUid+1>:*` 在游标之后没有新邮件时，部分服务器会回最后一封，
 * 所以结果必须再按游标过滤；首次连接只取最近一封。
 */
export function selectEmailUidsToFetch(uids: readonly number[], lastUid: number): number[] {
  const cursor = Number.isFinite(lastUid) && lastUid > 0 ? Math.trunc(lastUid) : 0;
  const normalized = [...new Set(uids.filter(uid => Number.isInteger(uid) && uid > cursor))].sort((left, right) => left - right);
  if (normalized.length === 0) return [];
  if (cursor === 0) return [normalized[normalized.length - 1]];
  return normalized;
}

function fieldNameBeforeLiteral(line: string): string {
  const index = line.lastIndexOf("{");
  const before = index < 0 ? line : line.slice(0, index);
  const tokens = before.trim().split(/\s+/);
  return tokens[tokens.length - 1] ?? "";
}

/**
 * 解析 `UID FETCH (UID n RFC822.HEADER {a}... BODY[TEXT] {b}...)` 的响应文本。
 * 头部与正文都按字面量长度切分，正文里出现的括号不会被误认成结构。
 */
export function parseImapFetchResponse(text: string): FetchedEmailMessage[] {
  const source = String(text ?? "");
  const messages: FetchedEmailMessage[] = [];
  let current: FetchedEmailMessage | undefined;
  let index = 0;

  const flush = (): void => {
    if (current && (current.headers || current.body || current.uid !== undefined)) messages.push(current);
    current = undefined;
  };

  while (index < source.length) {
    const lineEnd = source.indexOf(CRLF, index);
    const line = lineEnd < 0 ? source.slice(index) : source.slice(index, lineEnd);
    index = lineEnd < 0 ? source.length : lineEnd + CRLF.length;
    if (!line) continue;

    // tag 行（`a4 OK ...`）结束当前 FETCH；`*` 开头的 untagged 行不算。
    if (/^(?!\*)[A-Za-z][\w.-]*\s+(OK|NO|BAD)\b/i.test(line)) {
      flush();
      continue;
    }

    if (!current) current = { headers: "", body: "" };
    const uidMatch = /\bUID\s+(\d+)\b/i.exec(line);
    if (uidMatch) current.uid = Number(uidMatch[1]);

    const literal = /\{(\d+)\}\s*$/.exec(line);
    if (!literal) {
      if (/^\s*\)\s*$/.test(line)) flush();
      continue;
    }

    const length = Number(literal[1]);
    const chunk = source.slice(index, index + length);
    index += length;
    if (source.startsWith(CRLF, index)) index += CRLF.length;

    const field = fieldNameBeforeLiteral(line);
    if (/HEADER/i.test(field)) current.headers = chunk;
    else if (/BODY/i.test(field)) current.body = chunk;
  }
  flush();
  return messages;
}

export type ImapConnectionOptions = {
  socketFactory?: EmailSocketFactory;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type EmailImapPollOptions = ImapConnectionOptions & {
  endpoint: EmailEndpoint;
  lastUid?: number;
  initialized?: boolean;
  mailbox?: string;
};

export type EmailImapPollResult = {
  messages: FetchedEmailMessage[];
  lastUid: number;
};

export type ImapCommand = (text: string, replaceLiteral?: (value: string) => string, literal?: string) => Promise<string>;

/** 浏览和轮询共用登录、供应商要求及连接清理。浏览额外限制整次会话的时间和字节数。 */
export async function withImapSession<T>(
  endpoint: EmailEndpoint, options: ImapConnectionOptions & { maxBytes?: number }, run: (execute: ImapCommand) => Promise<T>
): Promise<T> {
  assertEmailEndpoint(endpoint);
  const signal = options.signal ? AbortSignal.any([options.signal, connections.signal]) : connections.signal;
  signal.throwIfAborted();
  const auth = endpoint.oauthRef ? await resolveOAuth(endpoint) : undefined;
  signal.throwIfAborted();
  const target = { host: endpoint.imapHost, port: endpoint.imapPort, secure: true };
  const socket = options.socketFactory ? connectEmailSocket(options.socketFactory, target) : await mailSocket(target, signal);
  const reader = createEmailLineReader(socket, options.timeoutMs, options.maxBytes);
  const abort = () => socket.destroy();
  signal.addEventListener("abort", abort, { once: true });
  let counter = 0;
  const command = (text: string): string => {
    signal.throwIfAborted();
    if (/[\0\r\n]/.test(text)) throw new EmailProtocolError("IMAP 命令包含非法字符。");
    counter += 1;
    const tag = `a${counter}`;
    socket.write(`${tag} ${text}${CRLF}`);
    return tag;
  };

  try {
    signal.throwIfAborted();
    const greeting = await reader.readLine();
    if (!/^\*\s+(OK|PREAUTH)\b/i.test(greeting)) {
      throw new EmailProtocolError(`IMAP 欢迎响应异常：${greeting}`);
    }

    const preauthenticated = /^\*\s+PREAUTH\b/i.test(greeting);
    if (!preauthenticated && auth) {
      const tag = command("AUTHENTICATE XOAUTH2");
      if (!(await reader.readLine()).startsWith("+")) throw new EmailAuthError("IMAP 不支持 OAuth 登录。");
      socket.write(auth + CRLF);
      for (;;) {
        const line = await reader.readLine();
        if (line.startsWith("+")) socket.write(CRLF);
        if (!isImapTaggedLine(line, tag)) continue;
        if (imapResponseStatus(line, tag) !== "OK") throw new EmailAuthError("IMAP OAuth 授权失败。");
        break;
      }
    } else if (!preauthenticated) {
      const loginTag = command("LOGIN " + quoteImapString(endpoint.username) + " " + quoteImapString(endpoint.password));
      assertImapOk(await readImapResponse(reader, loginTag), loginTag, "LOGIN", true);
    }
    if (/^imap\.(163\.com|126\.com|yeah\.net)$/i.test(endpoint.imapHost)) {
      const id = command('ID ("name" "RabiRoute" "version" "1")');
      await readImapResponse(reader, id);
    }

    const result = await run(async (text, replaceLiteral, literal) => {
      // IMAP4rev1 quoted strings are ASCII. UTF-8 searches use a synchronizing literal.
      const tag = command(literal === undefined ? text : text + ' {' + Buffer.byteLength(literal) + '}');
      if (literal !== undefined) {
        for (;;) {
          const line = await reader.readLine();
          if (line.startsWith('+')) break;
          if (!line.startsWith('* ') || /^\* BYE\b/i.test(line)) throw new EmailProtocolError('IMAP 拒绝搜索参数。');
        }
        signal.throwIfAborted();
        socket.write(literal + CRLF);
      }
      const response = await readImapResponse(reader, tag, replaceLiteral);
      assertImapOk(response, tag, text.split(" ")[0]);
      return response;
    });
    try {
      await readImapResponse(reader, command("LOGOUT"));
    } catch {
      // 服务器可能在返回 BYE 后立刻断开，轮询结果已经拿到。
    }

    return result;
  } finally {
    signal.removeEventListener("abort", abort);
    reader.dispose();
    try {
      socket.end?.();
    } catch {
      // 同上，清理阶段不放大错误。
    }
    try {
      socket.destroy();
    } catch {
      // 忽略销毁阶段的错误。
    }
  }
}

/** 已启动的监听器以最近 UID 为基线。未指定 initialized 的旧调用仍返回最近一封。 */
export async function runImapPoll(options: EmailImapPollOptions): Promise<EmailImapPollResult> {
  const mailbox = cleanText(options.mailbox) || DEFAULT_EMAIL_IMAP_MAILBOX;
  const lastUid = Number.isFinite(options.lastUid) && Number(options.lastUid) > 0 ? Math.trunc(Number(options.lastUid)) : 0;
  return withImapSession(options.endpoint, options, async execute => {
    const selected = await execute(`SELECT ${mailbox}`);
    if (options.initialized === false && !lastUid) {
      // 以 SELECT 响应为界，避免连接之后到达的第一封被下一条 SEARCH 计入历史。
      const next = Number(/\[UIDNEXT\s+(\d+)\]/i.exec(selected)?.[1]);
      if (Number.isInteger(next) && next > 0 && next <= 0xffffffff) return { messages: [], lastUid: next - 1 };
      const total = /^\* (\d+) EXISTS\b/im.exec(selected)?.[1];
      if (total === "0") return { messages: [], lastUid: 0 };
      const latest = await execute("UID SEARCH UID *");
      const uids = parseImapSearchUids(latest);
      if (total && !uids.length) throw new EmailProtocolError("未能确定邮箱初始 UID。");
      return { messages: [], lastUid: uids.at(-1) ?? 0 };
    }
    const searchText = await execute(`UID SEARCH UID ${lastUid + 1}:*`);
    const found = parseImapSearchUids(searchText);
    const uids = options.initialized && !lastUid
      ? [...new Set(found)].sort((a, b) => a - b)
      : selectEmailUidsToFetch(found, lastUid);
    const messages: FetchedEmailMessage[] = [];
    for (const uid of uids) {
      const fetchText = await execute(`UID FETCH ${uid} (UID RFC822.HEADER BODY.PEEK[TEXT])`);
      for (const item of parseImapFetchResponse(fetchText)) {
        messages.push({ ...item, uid: item.uid ?? uid });
      }
    }
    return { messages, lastUid: uids.at(-1) ?? lastUid };
  });
}

/* ------------------------------------------------------------------ *
 * 邮件归一
 * ------------------------------------------------------------------ */

export type NormalizedEmail = {
  from: { name: string; address: string };
  subject: string;
  messageId: string;
  inReplyTo?: string;
  date?: number;
  text: string;
  attachments: string[];
};

type MimeContent = {
  text: string[];
  html: string[];
  attachments: string[];
};

function splitHeaderBlock(raw: string): { headerText: string; body: string } {
  const index = raw.indexOf(`${CRLF}${CRLF}`);
  if (index >= 0) return { headerText: raw.slice(0, index), body: raw.slice(index + 4) };
  const single = raw.indexOf("\n\n");
  if (single >= 0) return { headerText: raw.slice(0, single), body: raw.slice(single + 2) };
  return { headerText: raw, body: "" };
}

/** 折叠的续行先合回一行，同名头部（如 Received）再按出现顺序拼接。 */
export function parseEmailHeaders(headerText: string): Record<string, string> {
  const headers: Record<string, string> = {};
  const unfolded = String(headerText ?? "").replace(/\r?\n[ \t]+/g, " ");
  for (const line of unfolded.split(/\r?\n/)) {
    const index = line.indexOf(":");
    if (index <= 0) continue;
    const name = line.slice(0, index).trim().toLowerCase();
    if (!name) continue;
    const value = line.slice(index + 1).trim();
    headers[name] = headers[name] ? `${headers[name]}, ${value}` : value;
  }
  return headers;
}

function parseContentType(value?: string): { mime: string; params: Record<string, string> } {
  const text = cleanText(value);
  const [rawMime, ...rest] = text.split(";");
  const mime = (rawMime || "text/plain").trim().toLowerCase();
  const params: Record<string, string> = {};
  for (const item of rest) {
    const index = item.indexOf("=");
    if (index <= 0) continue;
    const key = item.slice(0, index).trim().toLowerCase();
    let paramValue = item.slice(index + 1).trim();
    if (paramValue.startsWith('"') && paramValue.endsWith('"')) {
      paramValue = paramValue.slice(1, -1).replace(/\\(.)/g, "$1");
    }
    if (key) params[key] = paramValue;
  }
  return { mime, params };
}

function decodeTransferEncoding(body: string, encoding: string, charset?: string): string {
  const kind = cleanText(encoding).toLowerCase();
  if (kind === "base64") {
    const compact = String(body).replace(/\s+/g, "");
    return decodeBytesWithCharset(Buffer.from(compact, "base64"), charset);
  }
  if (kind === "quoted-printable") {
    return decodeBytesWithCharset(decodeQuotedPrintableBytes(String(body)), charset);
  }
  // 7bit / 8bit 的正文在传输层已按 UTF-8 解码，非 UTF-8 字符集只支持 base64 与 QP 路径。
  return String(body);
}

function splitMultipart(body: string, boundary: string): string[] {
  const parts: string[] = [];
  for (const segment of String(body).split(`--${boundary}`)) {
    if (!segment.trim() || segment.startsWith("--")) continue;
    parts.push(segment.replace(/^\r?\n/, ""));
  }
  return parts;
}

function collectMimeContent(raw: string, depth: number, out: MimeContent): void {
  if (depth > 4) return;
  const { headerText, body } = splitHeaderBlock(raw);
  const headers = parseEmailHeaders(headerText);
  const { mime, params } = parseContentType(headers["content-type"]);

  if (mime.startsWith("multipart/")) {
    if (!params.boundary) return;
    for (const part of splitMultipart(body, params.boundary)) collectMimeContent(part, depth + 1, out);
    return;
  }

  const encoding = headers["content-transfer-encoding"] ?? "";
  if (mime === "text/plain") {
    const decoded = decodeTransferEncoding(body, encoding, params.charset);
    if (decoded.trim()) out.text.push(decoded);
    return;
  }
  if (mime === "text/html") {
    const decoded = decodeTransferEncoding(body, encoding, params.charset);
    if (decoded.trim()) out.html.push(decoded);
    return;
  }
  if (mime.startsWith("image/")) {
    out.attachments.push("[image]");
    return;
  }
  const disposition = (headers["content-disposition"] ?? "").toLowerCase();
  if (disposition.includes("attachment") || params.name || disposition.includes("filename")) {
    out.attachments.push("[file]");
  }
}

/** 最简 HTML 降级：去脚本与样式、换行标签转为换行、剥标签、还原常见实体。 */
export function stripHtml(text: unknown): string {
  const source = typeof text === "string" ? text : String(text ?? "");
  if (!source) return "";
  return source
    .replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/(p|div|tr|li|h[1-6]|table)>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&nbsp;/gi, " ")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/gi, "&")
    .replace(/\r\n/g, "\n")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function joinHeaderAndBody(headers: string, body: string): string {
  const head = String(headers ?? "").replace(/[\r\n]+$/, "");
  const content = String(body ?? "");
  if (!head) return content;
  return `${head}${CRLF}${CRLF}${content}`;
}

export function parseEmailAddress(value: unknown): { name: string; address: string } {
  const text = cleanText(value);
  if (!text) return { name: "", address: "" };
  const match = /^(.*?)<([^<>]+)>\s*$/.exec(text);
  if (match) {
    return { name: decodeRfc2047(match[1].trim().replace(/^"|"$/g, "")), address: cleanText(match[2]) };
  }
  return { name: "", address: normalizeEmailAddress(text) };
}

/** 把 IMAP 取回的头部与正文拼成完整 MIME 并归一，纯函数便于离线验证。 */
export function normalizeEmailMessage(input: { headers?: string; body?: string } | string): NormalizedEmail {
  const raw = typeof input === "string" ? input : joinHeaderAndBody(input?.headers ?? "", input?.body ?? "");
  const { headerText } = splitHeaderBlock(raw);
  const headers = parseEmailHeaders(headerText);
  const content: MimeContent = { text: [], html: [], attachments: [] };
  collectMimeContent(raw, 0, content);

  const text = content.text.length > 0
    ? content.text.join("\n").trim()
    : content.html.length > 0 ? stripHtml(content.html.join("\n")) : "";
  const messageId = cleanText(headers["message-id"]).replace(/^<|>$/g, "");
  const inReplyTo = cleanText(headers["in-reply-to"]).replace(/^<|>$/g, "");
  const parsedDate = headers.date ? Date.parse(headers.date) : Number.NaN;

  return {
    from: parseEmailAddress(headers.from),
    subject: decodeRfc2047(cleanText(headers.subject)),
    messageId,
    inReplyTo: inReplyTo || undefined,
    date: Number.isFinite(parsedDate) ? Math.floor(parsedDate / 1000) : undefined,
    text,
    attachments: content.attachments
  };
}

/** 正文取纯文本，HTML 走最简剥离；附件用方括号占位，空邮件返回空串由适配器丢弃。 */
export function textFromEmailEvent(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const message = event as Partial<NormalizedEmail>;
  const body = typeof message.text === "string" ? message.text.trim() : "";
  const attachments = Array.isArray(message.attachments) ? message.attachments.filter(item => typeof item === "string") : [];
  if (body && attachments.length > 0) return `${body} ${attachments.join(" ")}`;
  return body || attachments.join(" ");
}

export function emailConversationId(address: string): string {
  const normalized = normalizeEmailAddress(address).toLowerCase();
  return normalized ? `mail:${normalized}` : "";
}

export function emailIdentityNamespace(username: string): string | undefined {
  const value = cleanText(username);
  return value ? `mailbox:${value}` : undefined;
}

/** 发件人显示名优先，其次退回地址；两者都空时不留姓名。 */
export function emailSenderName(from: { name?: string; address?: string } | undefined): string | undefined {
  const name = cleanText(from?.name);
  if (name) return name;
  const address = cleanText(from?.address);
  return address || undefined;
}

/** 自己发出的邮件（含发信人别名）必须标记 isSelf，否则会自己唤醒自己。 */
export function isSelfEmail(from: unknown, ownAddresses: readonly string[]): boolean {
  let address = "";
  if (typeof from === "string") address = normalizeEmailAddress(from);
  else if (from && typeof from === "object") address = normalizeEmailAddress((from as { address?: unknown }).address);
  if (!address) return false;
  const target = address.toLowerCase();
  return ownAddresses.some(item => normalizeEmailAddress(item).toLowerCase() === target);
}

export type EmailDedupe = {
  admit(key: string | undefined): boolean;
  size(): number;
};

/** 按 Message-ID 去重，超过上限丢最旧的键，长跑进程不会无界增长。 */
export function createEmailDedupe(limit = DEFAULT_EMAIL_DEDUPE_LIMIT): EmailDedupe {
  const capacity = Number.isFinite(limit) && limit > 0 ? Math.trunc(limit) : DEFAULT_EMAIL_DEDUPE_LIMIT;
  const seen = new Map<string, true>();
  return {
    admit(key) {
      const normalized = cleanText(key);
      if (!normalized) return true;
      if (seen.has(normalized)) return false;
      seen.set(normalized, true);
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

/** 邮件没有平台消息 ID 时用 Message-ID 复用，两者都缺才用时间兜底。 */
export function emailDedupeKey(message: NormalizedEmail): string | undefined {
  const id = cleanText(message.messageId);
  if (id) return id;
  const parsed = message.date;
  return parsed === undefined ? undefined : `${message.from.address || "unknown"}:${parsed}:${message.subject}`;
}

/* ------------------------------------------------------------------ *
 * Agent 主动发送
 * ------------------------------------------------------------------ */

export type EmailVariantSenderInput = {
  target: Readonly<Record<string, unknown>>;
  data: Readonly<Record<string, unknown>>;
};

export type EmailVariantSenderResult = {
  messageId: string;
  conversationKey: string;
};

/**
 * 会话键在入站记录里是 `mail:<地址>`，Agent 也可能直接给地址；
 * 两种写法都在这里归一成收件人地址，避免因前缀差异静默丢目标。
 */
export function emailVariantRecipient(input: EmailVariantSenderInput): string {
  const target = input.target as unknown;
  const nested = target && typeof target === "object"
    ? (target as { conversationId?: unknown }).conversationId
    : undefined;
  const flat = (input as unknown as { conversationId?: unknown }).conversationId;
  const raw = cleanText(String(nested ?? flat ?? ""));
  const withoutPrefix = raw.toLowerCase().startsWith("mail:") ? raw.slice("mail:".length) : raw;
  return normalizeEmailAddress(withoutPrefix);
}

/**
 * Agent 主动发送的纯逻辑：参数校验 + 结果归一。
 * 依赖以参数注入，单测可以完全不碰宿主配置和网络。
 */
export function createEmailTextVariantSender(dependencies: {
  endpoint: () => EmailEndpoint;
  send: (endpoint: EmailEndpoint, params: EmailSendParams) => Promise<EmailSendResult>;
}): (input: EmailVariantSenderInput) => Promise<EmailVariantSenderResult> {
  return async input => {
    const recipient = emailVariantRecipient(input);
    const text = String(input.data?.text ?? "");
    if (!recipient) {
      throw new Error("Missing email recipient address.");
    }
    if (!text.trim()) {
      throw new Error("Missing email message text.");
    }
    const subject = input.data?.subject;
    if (subject !== undefined && (typeof subject !== "string" || !subject.trim() || /[\0\r\n]/.test(subject))) {
      throw new Error("Invalid email subject.");
    }
    const result = await dependencies.send(dependencies.endpoint(), { to: recipient, text, ...(subject && { subject: subject.trim() }) });
    const messageId = String(result.messageId ?? "").trim();
    if (!messageId) {
      throw new Error("email returned no message ID.");
    }
    return { messageId, conversationKey: recipient };
  };
}
