import { randomUUID } from 'node:crypto';
import { openQqWindow, validQqAccount } from './qqWindow.mjs';

const empty = { type: 'object', additionalProperties: false };
const envelope = { type: 'object', additionalProperties: true };
const response = { mediaType: 'application/json', schema: envelope };
const noStore = { 'Cache-Control': 'private, no-store' };
const ok = data => ({ status: 200, headers: noStore, body: { code: 0, data } });
const fail = (status, message) => ({ status, headers: noStore, body: { code: -1, message } });

export function createQqWebmail(manager, lifetime, root, makeReader, openWindow = openQqWindow) {
  const accounts = new Map();
  function forget(session) {
    if (accounts.get(session.account) !== session) return;
    accounts.delete(session.account);
    clearTimeout(session.expiry);
    session.state = 'closed';
    session.controller.abort();
    session.reader?.clear();
  }
  function awaitLogin(session) {
    session.began = Date.now();
    session.expiry = setTimeout(() => forget(session), 600000);
    session.expiry.unref?.();
  }
  function prune() {
    for (const s of accounts.values()) {
      if (s.window?.closed || s.state !== 'ready' && Date.now() - s.began > 600000) forget(s);
    }
  }
  lifetime.addEventListener('abort', () => {
    for (const s of accounts.values()) forget(s);
  }, { once: true });

  async function status(s) {
    if (s.window) {
      s.pending ??= s.window.probe().catch(() => ({ state: s.window.closed ? 'closed' : 'waiting' }));
      const check = await s.pending;
      s.pending = undefined;
      if (accounts.get(s.account) !== s) return { state: 'closed' };
      if (s.state === 'ready' && check.state !== 'ready') {
        s.reader?.clear();
        s.routeId = 'mail-web-' + randomUUID();
        awaitLogin(s);
      }
      if (check.state === 'ready') clearTimeout(s.expiry);
      s.state = check.state;
      if (s.state === 'closed') forget(s);
    }
    if (accounts.get(s.account) !== s) return { state: 'closed' };
    return { state: s.state, routeId: s.routeId, account: s.account, readOnly: true };
  }

  const operation = {
    contract: { operationId: 'manager.email.webmail', contractVersion: '1.0.0', method: 'POST',
      pathTemplate: '/api/message/email/webmail', exposure: 'public', transport: 'http',
      description: '打开独立的 QQ 邮箱登录窗口，在腾讯页面验证后只读浏览邮件列表和搜索结果。',
      request: { path: empty, query: empty, headers: envelope,
        body: { kind: 'json', maxBytes: 1024, schema: { ...empty, required: ['account', 'action'], properties: {
          account: { type: 'string', maxLength: 32 }, action: { enum: ['start', 'status', 'close'] }
        } } } },
      responses: { '200': response, default: response },
      effects: { mode: 'credential-management', description: '打开或关闭本机专用的 QQ 邮箱窗口。',
        request: { bodyPath: ['action'], modes: { status: 'read' } } },
      recovery: { strategy: 'read-current-state', description: '使用同一邮箱查询 status。' },
      validators: [{ id: 'webmail-account', description: '核对已登录地址和专用浏览器窗口。' }] },
    discovery: { title: '扫码连接 QQ 邮箱网页版', summary: '用户要求连接时传 start 和 account。status 返回 ready 后用返回的 routeId、account 调用邮箱浏览接口。close 断开。仅查列表及搜索，不发送或启动收信规则。', tags: ['QQ 邮箱', '扫码', '网页登录'], provider: 'email' },
    async handler(input) {
      const { account, action } = input.body;
      const allowed = () => !lifetime.aborted && manager.access(input.request, input.url) && (!manager.readOnly || action === 'status');
      if (!allowed()) return fail(403, '没有邮箱访问权限。');
      if (!validQqAccount(account) || !['start','status','close'].includes(action)) return fail(400, '请输入 QQ 号对应的邮箱地址。');
      prune();
      let session = accounts.get(account);
      if (action === 'close') {
        if (session) forget(session);
        return ok({ state: 'closed' });
      }
      if (action === 'start' && !session) {
        if (accounts.size >= 6) return fail(409, '请先关闭不使用的邮箱窗口。');
        const controller = new AbortController();
        session = { controller, state: 'starting', account, routeId: 'mail-web-' + randomUUID() };
        accounts.set(account, session);
        awaitLogin(session);
        try {
          const win = await openWindow(root, account, controller.signal);
          if (controller.signal.aborted || !allowed()) { await win.close(); forget(session); return fail(409, '登录已取消。'); }
          session.window = win;
          win.onClosed?.(() => forget(session));
          session.reader = makeReader(win, account, controller.signal);
          session.state = 'waiting';
        } catch { forget(session); return fail(503, '无法打开独立的 QQ 邮箱窗口。请检查本机 Chrome 或 Edge。'); }
      }
      const result = session ? await status(session) : { state: 'closed' };
      return allowed() ? ok(result) : fail(403, '没有邮箱访问权限。');
    }
  };
  function active() {
    prune();
    return [...accounts.values()].filter(s => s.state === 'ready' && !s.window?.closed)
      .map(s => ({
        owner: { account: s.account, routeId: s.routeId, role: '', binding: s.routeId, readOnly: true, source: 'qq-web' },
        reader: s.reader, validate: async () => (await status(s)).state === 'ready'
      }));
  }
  return { operation, active };
}
