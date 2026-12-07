export const COMPUTER_HANDOFF_URI = 'ui://rabiroute/computer-handoff/v1.html';
export const COMPUTER_HANDOFF_MIME = 'text/html;profile=mcp-app';
export const computerHandoffTool = {
  name: 'rabi_computer_handoff',
  description: 'Show the user one known computer and its Remote control link when asking them to inspect it or perform a manual step. Use the exact instanceId and ownerDeviceId from the computer directory. Call before asking the user to act, and include returned markdown in your reply if the host does not show the card.',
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
  return { ok: true, card: { ...card, url }, markdown: `[远程控制 / Remote control](${url})` };
}

export const computerHandoffHtml = `<!doctype html>
<html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<style>
:root{color-scheme:light dark}
body{margin:0;padding:4px;font:14px system-ui;color:var(--color-text-primary,CanvasText)}
section{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:12px;padding:12px 14px;border:1px solid var(--color-border-primary,GrayText);border-radius:12px}
strong{display:block;font-size:15px;overflow-wrap:anywhere} small{display:block;margin-top:4px}
button{border:1px solid var(--color-border-primary,GrayText);border-radius:8px;padding:7px 12px;background:ButtonFace;color:ButtonText;font:inherit;cursor:pointer}
button[hidden],small:empty{display:none} #notice{margin-top:6px}
</style></head>
<body><section aria-labelledby="device"><div><strong id="device"></strong><small id="details"></small></div>
<button id="open" type="button" hidden></button></section><div id="notice" role="status"></div>
<script>
const device = document.getElementById('device');
const details = document.getElementById('details');
const open = document.getElementById('open');
const notice = document.getElementById('notice');
let destination, context, card;
const send = message => parent.postMessage({ jsonrpc: '2.0', ...message }, '*');
function render() {
  const zh = (context?.locale || navigator.language).startsWith('zh');
  device.textContent = card?.name || (zh ? '电脑远控' : 'Computer handoff');
  const states = zh ? { online: '在线', offline: '离线', unknown: '状态未知' } : { online: 'Online', offline: 'Offline', unknown: 'Status unknown' };
  details.textContent = card ? [card.platform, states[card.status]].filter(Boolean).join(' · ') : '';
  open.textContent = zh ? '远程控制' : 'Remote control';
  open.hidden = !destination;
  document.documentElement.lang = zh ? 'zh-CN' : 'en';
  document.documentElement.style.colorScheme = context?.theme === 'dark' ? 'dark' : context?.theme === 'light' ? 'light' : '';
}
let nextId = 1;
let openingId;
function showFailure() {
  notice.textContent = document.documentElement.lang === 'zh-CN' ? '请使用对话中的远控链接。' : 'Use the remote-control link in the conversation.';
}
open.addEventListener('click', () => {
  if (!destination) return;
  notice.textContent = '';
  openingId = ++nextId;
  send({ id: openingId, method: 'ui/open-link', params: { url: destination } });
});
window.addEventListener('message', event => {
  if (event.source !== parent || event.data?.jsonrpc !== '2.0') return;
  const message = event.data;
  if (message.id === 1 && message.result) {
    context = message.result.hostContext;
    render();
    send({ method: 'ui/notifications/initialized' });
    const resize = new ResizeObserver(() => send({ method: 'ui/notifications/size-changed', params: { height: document.body.offsetHeight } }));
    resize.observe(document.body);
  } else if (openingId && message.id === openingId && (message.error || message.result?.isError)) showFailure();
  else if (message.method === 'ui/notifications/tool-result') {
    const result = message.params?.structuredContent;
    card = undefined;
    destination = undefined;
    if (result?.ok === true && result.card?.kind === 'rabi.computer-handoff.v1') {
      try {
        const url = new URL(result.card.url);
        if (['http:', 'https:'].includes(url.protocol) && !url.username && !url.password
          && url.pathname === '/' && !url.search && url.hash.startsWith('#/device-link?')) {
          card = result.card;
          destination = url.href;
        }
      } catch { }
    }
    render();
    if (!card) showFailure();
  } else if (message.method === 'ui/notifications/host-context-changed') {
    context = { ...context, ...message.params };
    render();
  } else if (message.method === 'ui/notifications/tool-cancelled') showFailure();
  else if (message.method === 'ui/resource-teardown') send({ id: message.id, result: {} });
});
render();
send({ id: 1, method: 'ui/initialize', params: {
  appInfo: { name: 'RabiRoute computer handoff', version: '1.0.0' }, appCapabilities: {}, protocolVersion: '2026-01-26'
} });
</script></body></html>`;
