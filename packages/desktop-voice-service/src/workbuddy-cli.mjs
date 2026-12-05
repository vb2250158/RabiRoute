import { spawn } from 'node:child_process';
import { mkdtemp, mkdir, writeFile, rm, stat, readFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import { isAbsolute, join, dirname } from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { createHash } from 'node:crypto';
import {readLiveModelImage,snapshotModelContext} from './model-context.mjs';
import {workBuddyUsage} from './model-usage.mjs';

const outstanding = new Set();
const authorizedCatalogs = new WeakMap();
const nativeModelId = /^[a-z0-9][a-z0-9._-]{0,127}$/i;
const catalogSettleMs = 2300;
const maxCatalogRereads = 5;
const desktopAuthEnvironmentKeys = new Set([
  'APPDATA', 'COMSPEC', 'HOMEDRIVE', 'HOMEPATH', 'HOME', 'LOCALAPPDATA',
  'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'SYSTEMDRIVE',
  'SYSTEMROOT', 'TEMP', 'TMP', 'USERDOMAIN', 'USERNAME', 'USERPROFILE', 'WINDIR',
]);
let operationTail=Promise.resolve();
const unstructuredAuthErrors = new Set([
  'Authentication required. Please use /login command to sign in to your account',
  'Authentication failed. Please use /login command to sign in to your account',
]);

/** Catalog, model and search operations share one confirmed CLI owner. */
export function runWorkBuddyCli(options){
  const signal=options?.signal;if(signal?.aborted)return Promise.reject(Error('WORKBUDDY_REQUEST_CANCELLED'));
  let entered=false;
  const operation=operationTail.then(()=>{entered=true;signal?.throwIfAborted();return runWorkBuddyOperation(options)});
  operationTail=operation.catch(()=>{});
  if(!signal)return operation;
  return new Promise((resolve,reject)=>{
    const aborted=()=>{if(!entered)reject(Error('WORKBUDDY_REQUEST_CANCELLED'))};
    signal.addEventListener('abort',aborted,{once:true});
    operation.then(resolve,reject).finally(()=>signal.removeEventListener('abort',aborted));
    if(signal.aborted)aborted();
  });
}

async function runWorkBuddyOperation(options) {
  const { cli, executable, model, prompt, signal, spawnProcess, refresh = false } = options;
  if (outstanding.size) throw Error('WORKBUDDY_CLI_EXIT_UNCONFIRMED');
  if (!cli?.desktopAuth) return runOwnedWorkBuddyCli(options);
  const catalog = prompt === undefined;
  if (!catalog && (typeof model !== 'string' || !nativeModelId.test(model))) {
    throw Error('WORKBUDDY_CLI_AUTH_MODEL_UNAVAILABLE');
  }
  const command = executable || await cli.resolveLauncher();
  const token = await cli.desktopAuth(command);
  if (!token) throw Error('WORKBUDDY_CLI_AUTH_UNAVAILABLE');
  signal?.throwIfAborted();
  const fingerprint = createHash('sha256').update(token).digest('hex');
  let cached = authorizedCatalogs.get(cli);
  if (refresh || !cached || cached.fingerprint !== fingerprint || cached.expiresAt <= Date.now() ||
    (!catalog && !cached.models.some(item=>item.id===model))) {
    const models = await runOwnedWorkBuddyCli({ executable:command, signal, spawnProcess, timeoutMs:20000 },token);
    cached = { fingerprint, expiresAt:Date.now()+5*60*1000,
      models:models.filter(item=>nativeModelId.test(item.id)) };
    authorizedCatalogs.set(cli,cached);
  }
  if (catalog) return cached.models;
  if (!cached.models.some(item=>item.id===model)) throw Error('WORKBUDDY_CLI_AUTH_MODEL_UNAVAILABLE');
  return runOwnedWorkBuddyCli({...options,executable:command},token);
}

/** Official domestic login owns credentials. No application API keys are inherited. */
export async function resolveWorkBuddyCli(config = {}) {
  const node = process.env.ASSISTANT_WORKBUDDY_NODE || config.node || process.execPath;
  const entry = process.env.ASSISTANT_WORKBUDDY_CLI || config.entry || join(
    process.env.APPDATA || join(homedir(), 'AppData', 'Roaming'),
    'npm', 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy');
  for (const path of [node, entry]) {
    if (!isAbsolute(path)) throw Error('WORKBUDDY_CLI_PATH_INVALID');
    try { if (!(await stat(path)).isFile()) throw Error('invalid'); }
    catch { throw Error('WORKBUDDY_CLI_NOT_INSTALLED'); }
  }
  try {
    const manifest=JSON.parse(await readFile(join(dirname(entry),'..','package.json'),'utf8'));
    if(manifest.name!=='@tencent-ai/codebuddy-code'||typeof manifest.version!=='string'||!/^\d+\.\d+\.\d+/.test(manifest.version))throw Error('invalid');
  } catch { throw Error('WORKBUDDY_CLI_INSTALL_INVALID'); }
  return { node, entry };
}

function environment(desktopAuth) {
  const values = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    desktopAuth ? desktopAuthEnvironmentKeys.has(key.toUpperCase())
      : !/TOKEN|SECRET|PASSWORD|API_KEY|APIKEY|AUTHORIZATION|^CODEBUDDY_|^ANTHROPIC_/i.test(key)));
  values.CODEBUDDY_INTERNET_ENVIRONMENT = 'internal';
  return values;
}

function authorizationError(message) {
  const errors=Array.isArray(message.errors_info)?message.errors_info:[];
  if(errors.some(error=>/^login_required$/i.test(error?.code||''))) return 'WORKBUDDY_LOGIN_REQUIRED';
  if(errors.some(error=>Number(error?.status)===401||
    /^(?:unauthorized|authentication_error|invalid_token)$/i.test(error?.code||''))) {
    return 'WORKBUDDY_AUTH_REJECTED';
  }
  if(Array.isArray(message.errors)&&message.errors.some(error=>unstructuredAuthErrors.has(error))) {
    return 'WORKBUDDY_CLI_AUTH_UNAVAILABLE';
  }
}

/** One owned CLI operation. Output is projected to text/models, never account payloads. */
async function runOwnedWorkBuddyCli({ model, prompt, systemPrompt = '', signal, onText = () => {}, onUsage,
  timeoutMs = 120000, spawnProcess = spawn, executable, directory, cli, nativeWebSearch = false, readCompanionImage, readToolImage }, token) {
  if (outstanding.size) throw Error('WORKBUDDY_CLI_EXIT_UNCONFIRMED');
  signal?.throwIfAborted();
  const command = executable || (cli?.resolveLauncher ? await cli.resolveLauncher() : await resolveWorkBuddyCli(cli));
  const node = command.executable || command.node;
  const prefix = command.prefix || [command.entry];
  const catalog = prompt === undefined;
  if (!catalog && (typeof model !== 'string' || !model.trim())) throw Error('ASSISTANT_MODEL_REQUIRED');
  const work = directory || join(tmpdir(), 'rabi-assistant-workbuddy');
  await mkdir(work, { recursive: true });
  const temporary = await mkdtemp(join(tmpdir(), 'rabi-workbuddy-prompt-'));
  const imageInput = Boolean(readToolImage || readCompanionImage?.());
  const args = [...prefix, '--print', '--output-format', 'stream-json', '--verbose',
    '--setting-sources', '', '--permission-mode', 'dontAsk', '--tools', nativeWebSearch ? 'WebSearch' : '',
    '--strict-mcp-config', '--no-session-persistence'];
  if(nativeWebSearch)args.push('--allowedTools','WebSearch','--max-turns','3');
  if (catalog || token) args.push('--settings', '{"disableAllHooks":true,"enabledPlugins":{}}', '--mcp-config', '{"mcpServers":{}}');
  if (catalog || imageInput) args.push('--input-format', 'stream-json');
  if (!catalog) {
    if (!token) args.push('--include-partial-messages');
    args.push('--model', model);
    const file = join(temporary, 'system.txt');
    await writeFile(file, systemPrompt, { mode: 0o600 });
    args.push('--system-prompt-file', file);
  }
  let child, timer, cancelTimer, catalogTimer, buffer = '', bytes = 0, emitted = '', result, models, failure;
  let startupCatalogIds, catalogRereads = 0, catalogRequestId;
  const searchCalls=new Set(),searchResults=[];
  const decoder = new StringDecoder('utf8');
  const askCatalog = id => {
    catalogRequestId = id;
    child.stdin.write(JSON.stringify({ type: 'control_request', request_id: id,
      request: { subtype: 'initialize', hasPrompt: false } }) + '\n');
  };
  const cancel = () => {
    failure ||= Error(signal?.aborted ? 'WORKBUDDY_REQUEST_CANCELLED' : 'WORKBUDDY_REQUEST_TIMEOUT');
    clearTimeout(catalogTimer);
    // This child has no tools and no durable CLI transcript. EOF does not
    // cancel a running turn; terminate only our owned child and await close.
    child?.stdin.end();
    try { child?.kill('SIGTERM'); } catch { /* Keep ownership until close is observed. */ }
    cancelTimer ||= setTimeout(() => rejectOperation(Error('WORKBUDDY_CLI_EXIT_UNCONFIRMED')), 10000);
  };
  let rejectOperation;
  const operation = new Promise((resolve, reject) => {
    rejectOperation = reject;
    const fail = error => { failure ||= error; cancel(); };
    const withoutCredential = value => token ? value.replaceAll(token,'[redacted]') : value;
    const receive = message => {
      if(message.type==='error'){
        const detail=typeof message.error==='string'?message.error:'';
        failure ||= Error(/Agent template is unavailable|Cannot find module|MODULE_NOT_FOUND/i.test(detail)?'WORKBUDDY_CLI_INSTALL_INVALID':'WORKBUDDY_CLI_FAILED');
        child.stdin.end();return;
      }
      if (message.type === 'control_request') {
        child.stdin.write(JSON.stringify({ type: 'control_response', response: {
          subtype: 'error', request_id: message.request_id, error: 'No client tools are available',
        } }) + '\n');
      }
      if (catalog && message.type === 'control_response') {
        const response = message.response;
        if (!catalogRequestId || response?.request_id !== catalogRequestId) return;
        catalogRequestId = undefined;
        if (response.subtype !== 'success') {
          fail(Error(authorizationError(response) ?? 'WORKBUDDY_CATALOG_INVALID')); return;
        }
        const values = response.response?.models;
        if (!Array.isArray(values)) { fail(Error('WORKBUDDY_CATALOG_INVALID')); return; }
        if (token) {
          const ids = JSON.stringify(values.map(item => item?.id || item?.value).sort());
          startupCatalogIds ??= ids;
          // Account models may arrive several seconds after the startup response.
          if (ids === startupCatalogIds && catalogRereads < maxCatalogRereads) {
            if (!catalogTimer) {
              catalogRereads++;
              catalogTimer = setTimeout(() => {
                catalogTimer = undefined;
                askCatalog('models-ready');
              }, catalogSettleMs);
            }
            return;
          }
        }
        models = values.filter(item => item && typeof item === 'object').map(item => ({ id: item.id || item.value,
          label: withoutCredential(String(item.displayName || item.name || item.id || item.value)).slice(0, 256) }))
          .filter(item => typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 256 && (!token || !item.id.includes(token)));
        child.stdin.end();
      }
      if (message.type === 'system' && message.subtype === 'init' && !catalog && message.model !== model) {
        fail(Error('WORKBUDDY_MODEL_MISMATCH')); return;
      }
      if(nativeWebSearch){
        const blocks=message.type==='assistant'?message.message?.content:message.type==='stream_event'?[message.event?.content_block]:[];
        for(const block of blocks||[])if(block?.type==='tool_use'){
          if(block.name!=='WebSearch'){fail(Error('WORKBUDDY_SEARCH_TOOL_INVALID'));return;}
          searchCalls.add(block.id);
        }
        if(message.type==='user')for(const block of message.message?.content||[])if(block.type==='tool_result'&&searchCalls.has(block.tool_use_id)){
          if(block.is_error){fail(Error('WORKBUDDY_SEARCH_FAILED'));return;}
          const content=typeof block.content==='string'?block.content:(block.content||[]).filter(item=>item.type==='text').map(item=>item.text).join('\n');
          if(typeof content==='string'&&content.length<=128000)searchResults.push(withoutCredential(content));
        }
      }
      const delta = message.type === 'stream_event' && message.event?.type === 'content_block_delta'
        && message.event.delta?.type === 'text_delta' ? message.event.delta.text : '';
      if (!nativeWebSearch && !token && typeof delta === 'string' && delta && !failure) {
        emitted += delta;
        if (emitted.length > 128000) { fail(Error('ASSISTANT_MODEL_RESPONSE_LIMIT')); return; }
        onText(delta);
      }
      if (message.type === 'result') {
        // The final per-turn receipt is cumulative. Do not add intermediate usage events.
        const success=message.subtype==='success'&&message.is_error===false;
        result = { success, authError:success?undefined:authorizationError(message),
          text: typeof message.result === 'string' ? withoutCredential(message.result) : '', usage: onUsage ? workBuddyUsage(message,model) : undefined };
      }
    };
    try {
      const env = environment(Boolean(token));
      if (command.bundled) env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = '1';
      if (token) {
        env.CODEBUDDY_AUTH_TOKEN = token;
        env.CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS = '1';
      }
      child = spawnProcess(node, args, { cwd: work, env, windowsHide: true,
        stdio: ['pipe', 'pipe', 'pipe'] });
      outstanding.add(child);
      child.stdin.on('error', () => fail(Error('WORKBUDDY_INPUT_FAILED')));
      child.stderr.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) fail(Error('WORKBUDDY_OUTPUT_LIMIT'));
      });
      child.stdout.on('data', chunk => {
        bytes += chunk.length;
        if (bytes > 8 * 1024 * 1024) { fail(Error('WORKBUDDY_OUTPUT_LIMIT')); return; }
        buffer += decoder.write(chunk);
        let newline;
        while ((newline = buffer.indexOf('\n')) !== -1) {
          const line = buffer.slice(0, newline); buffer = buffer.slice(newline + 1);
          if (!line.trim()) continue;
          try { receive(JSON.parse(line)); }
          catch { fail(Error('WORKBUDDY_PROTOCOL_INVALID')); }
        }
      });
      child.on('error', () => { failure ||= Error('WORKBUDDY_CLI_START_FAILED'); });
      child.on('close', (code, exitSignal) => {
        outstanding.delete(child);
        clearTimeout(timer); clearTimeout(cancelTimer); clearTimeout(catalogTimer);
        signal?.removeEventListener('abort', cancel);
        if (failure) { reject(failure); return; }
        if (code !== 0 || exitSignal) { reject(Error(result?.authError ?? 'WORKBUDDY_CLI_FAILED')); return; }
        if (catalog) {
          if (!models?.length) reject(Error(result?.authError ?? 'WORKBUDDY_CATALOG_EMPTY'));
          else resolve(models);
          return;
        }
        if (result?.success || (result?.usage && Object.values(result.usage).some(value=>value!==undefined))) onUsage?.(result.usage);
        if (!result?.success || !result.text) { reject(Error(result?.authError ?? 'WORKBUDDY_REPLY_FAILED')); return; }
        if(nativeWebSearch){
          if(!searchResults.length){reject(Error('WORKBUDDY_SEARCH_NOT_EXECUTED'));return;}
          resolve({results:searchResults});return;
        }
        if (!result.text.startsWith(emitted)) { reject(Error('WORKBUDDY_STREAM_MISMATCH')); return; }
        if (result.text.length > emitted.length) onText(result.text.slice(emitted.length));
        resolve(result.text);
      });
      timer = setTimeout(cancel, timeoutMs);
      signal?.addEventListener('abort', cancel, { once: true });
      if (signal?.aborted) cancel();
      else if (catalog) askCatalog('models');
      else if (imageInput) {
        const frame=readLiveModelImage(readCompanionImage,readToolImage);
        child.stdin.end(JSON.stringify({type:'user',message:{role:'user',content:[
          {type:'text',text:prompt},...(frame?[{type:'image',source:{type:'base64',media_type:frame.mimeType,data:frame.data}}]:[])
        ]}})+'\n');
      }
      else child.stdin.end(prompt);
    } catch { reject(Error('WORKBUDDY_CLI_START_FAILED')); }
  });
  try { return await operation; }
  finally { await rm(temporary, { recursive: true, force: true }); }
}

/** Same model port as compatible providers, with bounded in-memory conversation. */
export function createWorkBuddyModel({ model, initialPrompts = [], signal, runner = runWorkBuddyCli,cli,initialHistory=[],onHistoryChange=()=>{},projectAssistantHistory=raw=>raw,onUsage }) {
  const lifetime = new AbortController();
  const systemPrompt = initialPrompts.filter(item => item.role === 'system').map(item => item.content).join('\n\n');
  const seed = initialPrompts.filter(item => item.role !== 'system');
  let history = snapshotModelContext(initialHistory), busy = false;
  return {
    async promptStreaming(input, {retainHistory=true,readCompanionImage,readToolImage}={}) {
      if (busy) throw Error('ASSISTANT_MODEL_BUSY');
      busy = true;
      const abort = new AbortController();
      const requestSignal = AbortSignal.any([lifetime.signal, abort.signal, ...(signal ? [signal] : [])]);
      const queue = [];
      let wake, done = false, failure;
      const notify = () => { wake?.(); wake = undefined; };
      const prompt = JSON.stringify({ messages: [...seed, ...history, ...input] });
      const operation = runner({ model, prompt, systemPrompt, cli, signal: requestSignal, onUsage, readCompanionImage,readToolImage,
        onText: text => { queue.push(text); notify(); } }).then(text => {
        if(retainHistory){
          history=snapshotModelContext([...history,...input,{role:'assistant',content:projectAssistantHistory(text,input)}]);
          onHistoryChange(snapshotModelContext(history));
        }
      }).catch(error => { failure = error; }).finally(() => { done = true; busy = false; notify(); });
      return {
        async read() {
          while (!done && !queue.length) await new Promise(resolve => { wake = resolve; });
          if (failure) throw failure;
          if (queue.length) return { done: false, value: queue.shift() };
          return { done: true };
        },
        async cancel() { abort.abort(); await operation; },
      };
    },
    destroy() { lifetime.abort(); history = []; },
  };
}
