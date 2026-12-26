export const COMPUTER_HANDOFF_URI = 'ui://rabiroute/computer-handoff/v2.html';
export const COMPUTER_HANDOFF_MIME = 'text/html;profile=mcp-app';
export const computerHandoffTool = {
  name: 'rabi_computer_handoff',
  description: 'Show the user one known computer and its WebGUI device link when asking them to inspect it or perform a manual step. Use the exact instanceId and ownerDeviceId from the computer directory. Call before asking the user to act, and always include the returned Markdown link in your reply, even with the card. Explain that the user must start Remote control on the selected computer in WebGUI.',
  inputSchema: { type: 'object', additionalProperties: false, required: ['instanceId'], properties: {
    instanceId: { type: 'string', minLength: 1, maxLength: 256 },
    ownerDeviceId: { type: 'string', minLength: 1, maxLength: 256 }
  } },
  annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true },
  _meta: { ui: { resourceUri: COMPUTER_HANDOFF_URI, preferredModelDisplayMode: 'inline' } }
};

export async function readComputerHandoff(args, signal, { client, endpointSession, webGuiOrigin }) {
  const { instanceId, ownerDeviceId } = args;
  const validId = value => typeof value === 'string' && value.trim() === value && value.length > 0
    && value.length <= 256 && !/[\u0000-\u001f\u007f]/u.test(value);
  if (!validId(instanceId) || (ownerDeviceId !== undefined && !validId(ownerDeviceId))
    || Object.keys(args).some(key => key !== 'instanceId' && key !== 'ownerDeviceId')) {
    return { ok: false, message: 'Use the exact instanceId and optional ownerDeviceId from the computer directory.' };
  }
  const before = await endpointSession.ensure({ signal });
  const receipt = await client.operations.call('manager.lan-agent.computer-handoff.read', {
    pathParams: { instanceId }, query: ownerDeviceId ? { ownerDeviceId } : {}
  }, { signal });
  const after = await endpointSession.ensure({ signal });
  const card = receipt.data?.data;
  if (receipt.ok !== true || receipt.uncertain || card?.kind !== 'rabi.computer-handoff.v1'
    || card.instanceId !== instanceId || card.ownerDeviceId !== ownerDeviceId
    || before.meta.applicationGenerationId !== after.meta.applicationGenerationId
    || before.meta.managerInstanceId !== after.meta.managerInstanceId || before.managerUrl !== after.managerUrl) {
    return { ok: false, message: 'Rabi could not verify the computer handoff. Recheck the computer directory and Manager version.' };
  }
  const origin = new URL(webGuiOrigin || after.managerUrl);
  if (!['http:', 'https:'].includes(origin.protocol) || origin.username || origin.password
    || origin.pathname !== '/' || origin.search || origin.hash
    || typeof card.webPath !== 'string' || !card.webPath.startsWith('/#/device-link?')) {
    return { ok: false, message: 'Rabi could not build the WebGUI link.' };
  }
  const url = new URL(card.webPath, origin).href.replaceAll('(', '%28').replaceAll(')', '%29');
  const params = new URLSearchParams(url.slice(url.indexOf('?') + 1));
  if (params.get('instanceId') !== instanceId || params.get('view') !== 'remote'
    || params.get('deviceId') !== (ownerDeviceId ?? null)
    || params.size !== (ownerDeviceId ? 3 : 2)) {
    return { ok: false, message: 'Rabi could not verify the device link. Refresh the computer directory.' };
  }
  return { ok: true, card: { ...card, url }, markdown: `[打开设备页 / Open device page](${url})` };
}

export const computerHandoffHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark;--edge:var(--color-border-primary,GrayText);--corner:var(--border-radius-md,8px)}
*{box-sizing:border-box;min-width:0}
body{margin:0;font:14px/1.4 system-ui;color:var(--color-text-primary,CanvasText);overflow-wrap:anywhere}
section{display:grid;gap:8px;padding:12px;border:1px solid var(--edge);border-radius:var(--corner)}
header,.link{display:flex;gap:10px;align-items:center}
header>div,input{flex:1}
strong{display:block;font-size:15px}
small,#notice{display:block;font-size:13px;color:var(--color-text-secondary,inherit)}
[hidden],#notice:empty{display:none}
button,input{font:inherit;color:inherit;border-radius:var(--corner);padding:6px 10px;border:1px solid var(--edge);background:var(--color-background-secondary,ButtonFace)}
button{cursor:pointer;flex:none;max-width:100%}
button:disabled{cursor:progress}
button:enabled:hover,button:focus-visible,input:focus{outline:2px solid var(--color-text-primary,currentColor);outline-offset:1px}
input{font-size:13px;background:transparent;text-overflow:ellipsis}
input:focus{text-overflow:clip}
@media(max-width:320px){header{flex-wrap:wrap}header>div{flex-basis:100%}}
</style></head>
<body><section aria-labelledby="device">
<header><div><strong id="device"></strong><small id="details"></small></div>
<button id="open" type="button" hidden></button></header>
<div id="step" hidden></div>
<div class="link" id="fallback" hidden><input id="url" type="text" readonly><button type="button" id="copy"></button></div>
<div id="notice" role="status" aria-live="polite"></div>
</section>
<script>
const el = id => document.getElementById(id);
const openButton = el('open'), link = el('url');
let context, card, pending, timer, resize, lastHeight, feedback, nextId = 1, revision = 0;
const send = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
const messages = {
  waiting: ['正在请求打开设备页…', 'Requesting the device page…'],
  sent: ['已请求打开。若未看到网页，请复制链接到浏览器。', 'Open requested. If no page appears, copy the link into your browser.'],
  timeout: ['未收到应用回执。若网页没打开，请复制链接到浏览器。', 'No response. If no page appears, copy the link into your browser.'],
  failed: ['应用未能打开网页，请复制链接到浏览器。', 'The app could not open the page. Copy the link into your browser.'],
  invalid: ['设备链接不可用，请重新获取电脑卡片。', 'Device link unavailable. Request a new computer card.'],
  copied: ['已复制设备链接。', 'Device link copied.'],
  manual: ['请手动复制输入框中的链接。', 'Copy the URL from the field manually.']
};
function render() {
  const zh = (context?.locale || navigator.language).startsWith('zh');
  const states = zh ? { online: '在线', offline: '离线', unknown: '状态未知' } : { online: 'Online', offline: 'Offline', unknown: 'Status unknown' };
  el('device').textContent = card?.name || (zh ? '电脑远控' : 'Computer handoff');
  el('details').textContent = card ? [card.platform, states[card.status]].filter(Boolean).join(' · ') : '';
  openButton.textContent = zh ? '打开设备页' : 'Open device page';
  openButton.disabled = pending !== undefined;
  openButton.hidden = el('step').hidden = el('fallback').hidden = !card;
  el('step').textContent = zh ? '登录网页后，在这台电脑上点「远程控制」。' : 'Sign in, then choose Remote control for this computer on the page.';
  el('copy').textContent = zh ? '复制链接' : 'Copy link';
  link.setAttribute('aria-label', zh ? '设备页链接' : 'Device page URL');
  el('notice').textContent = messages[feedback]?.[zh ? 0 : 1] || '';
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  document.documentElement.style.colorScheme = ['dark','light'].includes(context?.theme) ? context.theme : '';
}
function finish(state) {
  clearTimeout(timer);
  pending = undefined;
  feedback = state;
  revision++;
  render();
}
openButton.addEventListener('click', () => {
  if (!card || pending !== undefined) return;
  const id = ++nextId;
  revision++;
  pending = id;
  feedback = 'waiting';
  render();
  timer = setTimeout(() => { if (pending === id) finish('timeout'); }, 4000);
  try { send({ id, method: 'ui/open-link', params: { url: card.url } }); }
  catch { finish('failed'); }
});
link.addEventListener('click', () => link.select());
el('copy').addEventListener('click', async () => {
  if (!card) return;
  const token = ++revision;
  try {
    await navigator.clipboard.writeText(card.url);
    if (token === revision) finish('copied');
  } catch {
    if (token !== revision) return;
    link.focus();
    link.select();
    finish('manual');
  }
});
function setResult(result) {
  card = undefined;
  if (result?.ok === true && result.card?.kind === 'rabi.computer-handoff.v1') {
    try {
      const url = new URL(result.card.url);
      if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
        && url.pathname === '/' && !url.search && url.hash.startsWith('#/device-link?')) {
        card = { ...result.card, url: url.href };
      }
    } catch {}
  }
  link.value = card?.url || '';
  finish(card ? undefined : 'invalid');
}
function reportHeight() {
  const height = Math.ceil(document.body.getBoundingClientRect().height);
  if (height !== lastHeight) {
    lastHeight = height;
    send({ method: 'ui/notifications/size-changed', params: { height } });
  }
}
function receive(event) {
  if (event.source !== parent || event.data?.jsonrpc !== '2.0') return;
  const message = event.data;
  if (message.method === 'ui/resource-teardown') {
    window.removeEventListener('message', receive);
    resize?.disconnect();
    clearTimeout(timer);
    revision++;
    card = undefined;
    link.value = '';
    send({ id: message.id, result: {} });
  } else if (message.id === 1 && message.result && !message.method) {
    context = message.result.hostContext;
    render();
    send({ method: 'ui/notifications/initialized' });
    reportHeight();
    resize = new ResizeObserver(reportHeight);
    resize.observe(document.body);
  } else if (pending !== undefined && message.id === pending && !message.method) {
    finish(message.error || message.result?.isError || !message.result ? 'failed' : 'sent');
  } else if (message.method === 'ui/notifications/tool-result') {
    setResult(message.params?.structuredContent);
  } else if (message.method === 'ui/notifications/host-context-changed') {
    context = { ...context, ...message.params };
    render();
  } else if (message.method === 'ui/notifications/tool-cancelled') setResult(null);
}
window.addEventListener('message', receive);
render();
send({ id: 1, method: 'ui/initialize', params: {
  appInfo: { name: 'RabiRoute computer handoff', version: '2.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26'
} });
</script></body></html>`;
