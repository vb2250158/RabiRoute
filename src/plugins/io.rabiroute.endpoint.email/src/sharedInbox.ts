import { EmailAuthError, EmailProtocolError, redactEmailSecret, stripHtml } from './email.js';
import { sharedInboxOrigin, validSharedInboxAccess, type SharedInboxAccess } from './sharedInboxLink.js';

export { parseSharedInbox, type SharedInboxAccess } from './sharedInboxLink.js';

const MAX_RESPONSE_BYTES = 16 * 1024 * 1024;
const MAX_TEXT_CHARS = 64 * 1024;
const TIMEOUT_MS = 15_000;

export type SharedInboxEmail = {
  uid: number;
  from: string;
  to: string;
  subject: string;
  date: number;
  text: string;
  createdAt: string;
  truncated?: boolean;
};
type ReadOptions = {
  signal?: AbortSignal;
  range?: 'all' | 'latest';
  startTime?: string;
  fetch?: typeof fetch;
};

function isoTime(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d(?::\d\d(?:\.\d+)?)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) return '';
  return Number.isFinite(Date.parse(value)) ? value : '';
}

function field(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

function sender(name: string, address: string): string {
  return name && address && name !== address ? name + ' <' + address + '>' : address || name;
}

function projectEmail(row: Record<string, unknown>, token: string): SharedInboxEmail | undefined {
  if (row?.deletedAt || typeof row?.id !== 'number' || !Number.isSafeInteger(row.id) || row.id <= 0) return;
  const createdAt = isoTime(row.createdAt);
  const receivedAt = isoTime(row.receivedAt) || createdAt;
  const text = field(row.textContent) || stripHtml(field(row.htmlContent));
  const clean = (value: string) => redactEmailSecret(value, token);
  return {
    uid: row.id,
    from: clean(sender(field(row.fromName), field(row.fromAddress))),
    to: clean(sender(field(row.toName), field(row.toAddress))),
    subject: clean(field(row.subject)),
    date: receivedAt ? Math.floor(Date.parse(receivedAt) / 1000) : 0,
    createdAt,
    text: clean(text.slice(0, MAX_TEXT_CHARS)),
    ...(text.length > MAX_TEXT_CHARS && { truncated: true })
  };
}

// Count the decoded body as it arrives. Content-Length can be absent or refer to compressed bytes.
async function readResponse(response: Response, signal: AbortSignal) {
  const body = response.body;
  if (!response.ok || Number(response.headers.get('content-length')) > MAX_RESPONSE_BYTES) {
    void body?.cancel().catch(() => {});
    if (response.status === 401 || response.status === 403) {
      throw new EmailAuthError('分享邮箱授权无效，请更新分享链接。', response.status);
    }
    if (!response.ok) throw new EmailProtocolError('分享邮箱请求失败。', response.status);
    throw new EmailProtocolError('分享邮箱响应过大。');
  }
  if (!body) throw new EmailProtocolError('分享邮箱响应为空。');
  let bytes = 0;
  const bounded = body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      bytes += chunk.byteLength;
      if (bytes > MAX_RESPONSE_BYTES) throw new Error();
      controller.enqueue(chunk);
    }
  }), { signal });
  try {
    return await new Response(bounded).json();
  } catch {
    if (bytes > MAX_RESPONSE_BYTES) throw new EmailProtocolError('分享邮箱响应过大。');
    throw new EmailProtocolError('无法读取分享邮箱响应。');
  }
}

/** Read one share without cookies or redirects. Never propagate a URL, response body or raw fetch error. */
export async function readSharedInbox(access: SharedInboxAccess, options: ReadOptions = {}):
Promise<{ account: string; expired: boolean; emails: SharedInboxEmail[] }> {
  if (!validSharedInboxAccess(access)) throw new EmailAuthError('请检查邮箱分享链接。');
  const { account, token } = access;
  const url = new URL('/api/messages', sharedInboxOrigin);
  url.searchParams.set('alias_email', account);
  url.searchParams.set('token', token);
  url.searchParams.set('range', options.range === 'latest' ? 'latest' : 'all');
  if (options.startTime !== undefined) {
    if (!isoTime(options.startTime)) throw new EmailProtocolError('分享邮箱开始时间无效。');
    url.searchParams.set('start_time', options.startTime);
  }

  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  let result;
  try {
    signal.throwIfAborted();
    const response = await (options.fetch ?? fetch)(url, {
      method: 'GET', signal, redirect: 'error', credentials: 'omit', cache: 'no-store'
    }).catch(() => { throw new EmailProtocolError('无法连接分享邮箱服务。'); });
    result = await readResponse(response, signal);
    signal.throwIfAborted();
  } catch (error) {
    if (options.signal?.aborted) throw new DOMException('已取消读取分享邮箱。', 'AbortError');
    if (timeout.aborted) throw new EmailProtocolError('读取分享邮箱超时。');
    if (error instanceof EmailProtocolError) throw error;
    throw new EmailProtocolError('无法连接分享邮箱服务。');
  }

  const data = result?.data;
  if (result?.ok !== true || !Array.isArray(data?.emails) ||
      (data.shareStatus !== 'active' && data.shareStatus !== 'expired')) {
    throw new EmailProtocolError('分享邮箱响应格式无效。');
  }
  if (field(data.aliasEmail).toLowerCase() !== account.toLowerCase()) {
    throw new EmailProtocolError('分享邮箱返回的地址与请求不一致。');
  }
  const emails: SharedInboxEmail[] = [];
  for (const row of data.emails) {
    const email = projectEmail(row, token);
    if (email) emails.push(email);
  }
  emails.sort((a, b) => b.uid - a.uid);
  return { account, expired: data.shareStatus === 'expired', emails };
}
