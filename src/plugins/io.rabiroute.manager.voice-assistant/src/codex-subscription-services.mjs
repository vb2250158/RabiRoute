import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CodexAppServerClient } from '../../remote-agent-rabiroute/codex-app-server-client.mjs';
import { discoverLocalCli } from '../../io.rabiroute.manager.video/workbenchCli.mjs';

import { discoverDshCodexModels, generateWithDshCodex } from './codex-dsh-http.mjs';

// The installed app-server owns sign-in, refresh and the account's model catalog.
// Each generation has a private stdio connection and an ephemeral thread.
export function codexSubscriptionServices({ lifecycleSignal, importedAccounts = async () => [] } = {}) {
  async function connected(operation, signal, onNotification, onExit) {
    const launcher = await discoverLocalCli('codex');
    if (!launcher) throw Error('MODEL_SERVICE_CODEX_NOT_INSTALLED');
    signal.throwIfAborted();
    const cwd = await mkdtemp(join(tmpdir(), 'rabi-subscription-'));
    const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
      /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|SYSTEMDRIVE|TEMP|TMP|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|CODEX_HOME|HTTPS?_PROXY|NO_PROXY)$/i.test(key)));
    const client = new CodexAppServerClient({ launcher, env, cwd, logDir: cwd, version: '1',
      clientName: 'rabiroute-model-service', requestTimeoutMs: 15000, onNotification, onExit });
    const close = () => client.close();
    signal.addEventListener('abort', close, {once:true});
    try {
      signal.throwIfAborted();
      const { account } = await client.request('account/read', { refreshToken: false });
      if (account?.type !== 'chatgpt') throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
      const identity = createHash('sha256').update(account.email || '').digest('hex');
      return await operation(client, cwd, identity);
    } finally {
      signal.removeEventListener('abort', close);
      close();
      await rm(cwd, {recursive:true, force:true, maxRetries:4});
    }
  }
  function deadline(ms, signal) {
    return AbortSignal.any([AbortSignal.timeout(ms), lifecycleSignal, signal].filter(Boolean));
  }
  const idFor = (identity, model) => 'codex-sub-'+createHash('sha256').update(identity+'\0'+model).digest('hex').slice(0,40);
  let cached = [], expires = 0, pending;
  let importedByService = new Map();
  function discover() {
    return connected(async (client, _cwd, identity) => {
      const rows = [], seen = new Set();
      let cursor;
      do {
        const page = await client.request('model/list', { cursor, limit:100 });
        for (const entry of page.data) {
          const model = entry.model || entry.id;
          if (entry.hidden || typeof model !== 'string' || seen.has(model)) continue;
          seen.add(model);
          rows.push({id:idFor(identity,model), name:'Codex · '+(entry.displayName || model), model,
            kind:'llm', provider:'codex-subscription', configured:true, credentialMode:'subscription', endpoint:'codex://app-server'});
        }
        cursor = page.nextCursor;
      } while (cursor);
      return rows;
    },deadline(15000));
  }
  async function discoverImported(account, index) {
    const models = new Map(account.models.map(({id,name})=>[id,name]));
    try {
      // The DSH account snapshot can contain models from a newer catalog protocol.
      for (const { id, name } of await discoverDshCodexModels(account, deadline(18000))) models.set(id,name);
    } catch (error) {
      if (error.message === 'MODEL_SERVICE_CODEX_SIGNIN_REQUIRED') throw error;
      if (!models.size) throw error;
    }
    return [...models].map(([model,label]) => ({id:idFor(account.id,model),
      name:'Codex · '+label+' · 订阅账号 '+(index+1), model, kind:'llm', provider:'codex-subscription',
      configured:true, credentialMode:'subscription', endpoint:'codex://subscription-api'}));
  }
  async function refresh() {
    const accounts = await importedAccounts().catch(() => []);
    const results = await Promise.allSettled([discover(), ...accounts.map(discoverImported)]);
    const byService = new Map(), rows = [];
    for (const [index,result] of results.entries()) {
      if (result.status !== 'fulfilled') continue;
      for (const row of result.value) {
        rows.push(row);
        if (index > 0) byService.set(row.id, accounts[index-1].id);
      }
    }
    importedByService = byService;
    cached = rows;
    expires = Date.now() + (rows.length ? 60000 : 10000);
    return rows;
  }
  async function list() {
    if (expires > Date.now()) return cached;
    if (pending) return pending;
    pending = refresh().finally(() => { pending = undefined; });
    return pending;
  }
  async function generate(id, prompt, parts, requestSignal, onPreview) {
    const row = (await list()).find(item => item.id === id);
    if (!row) throw Error('MODEL_SERVICE_LLM_UNAVAILABLE');
    if (parts.some(part => part.type !== 'image_url')) throw Error('MODEL_SERVICE_ATTACHMENT_UNSUPPORTED');
    const importedId = importedByService.get(id);
    if (importedId) {
      const account = (await importedAccounts()).find(entry=>entry.id===importedId);
      if (!account) throw Error('MODEL_SERVICE_CODEX_SIGNIN_REQUIRED');
      return generateWithDshCodex(account,row.model,prompt,parts,deadline(150000,requestSignal),onPreview);
    }
    const signal = deadline(150000,requestSignal);
    let threadId, lastText = '', previewItem, preview = '';
    const terminal = Promise.withResolvers();
    terminal.promise.catch(() => {});
    const fail = () => terminal.reject(Error('MODEL_SERVICE_CODEX_TURN_FAILED'));
    function onNotification({method, params}) {
      if (!threadId || params?.threadId !== threadId) return;
      if (onPreview && method === 'item/agentMessage/delta' && typeof params.delta === 'string') {
        if (previewItem !== params.itemId) { previewItem = params.itemId; preview = ''; }
        if (preview.length <= 24000) preview += params.delta;
        if (preview.length <= 24000) onPreview(preview);
      }
      if (method === 'item/completed' && params.item?.type === 'agentMessage') lastText = params.item.text;
      if (method === 'turn/completed') {
        if (params.turn?.status === 'completed' && lastText?.trim() && lastText.length <= 24000) terminal.resolve(lastText);
        else fail();
      }
    }
    signal.addEventListener('abort',fail,{once:true});
    try {
      return await connected(async (client, cwd, identity) => {
        if (idFor(identity,row.model) !== id) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        const {config} = await client.request('config/read', {includeLayers:false});
        const inactive = Object.fromEntries(Object.keys(config?.mcp_servers || {}).map(key => [key,{enabled:false}]));
        const start = await client.request('thread/start', {cwd,model:row.model,modelProvider:'openai',ephemeral:true,
          sandbox:'read-only',approvalPolicy:'never',config:{mcp_servers:inactive,web_search:'disabled',project_doc_max_bytes:0,
            features:{shell_tool:false,plugins:false,hooks:false,multi_agent:false,apps:false}},
          baseInstructions:'根据用户给出的输入和附件生成当前文本节点的正文。直接返回正文。'});
        threadId = start.thread.id;
        if (start.model !== row.model) throw Error('MODEL_SERVICE_CONNECTION_CHANGED');
        const input = [...(prompt ? [{type:'text',text:prompt,text_elements:[]}] : []),
          ...parts.map(part => ({type:'image',url:part.image_url.url}))];
        await client.request('turn/start', {threadId,input,model:row.model});
        return terminal.promise;
      },signal,onNotification,fail);
    } finally {signal.removeEventListener('abort',fail);}
  }
  return {list,generate};
}
