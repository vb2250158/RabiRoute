import { execFile } from 'node:child_process';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'node:fs';
import os from 'node:os';
import { pathToFileURL } from 'node:url';

import { configureTimeouts, getTimeoutMs } from './timeout-settings.mjs';
import { hookSignal, withinHook, hookBody } from './agent-hook-runtime.mjs';
const execute = promisify(execFile);

function hasIdentity(value) {
  return value && ['applicationGenerationId', 'managerInstanceId'].every(key =>
    typeof value[key] === 'string' && value[key].trim().length > 0);
}

async function verifyManager(baseUrl, descriptor, options, env) {
  const url = new URL(baseUrl);
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Invalid RabiRoute Manager endpoint.');
  }
  const discoveryTimeout = AbortSignal.timeout(getTimeoutMs("hooks.manager.discovery", 8000, env));
  const signal = AbortSignal.any([options.signal, discoveryTimeout]);
  signal.throwIfAborted();
  const response = await (options.fetch ?? fetch)(`${baseUrl}/meta`, { signal, redirect: 'error' });
  const meta = await response.json();
  if (!response.ok || !hasIdentity(meta) || (descriptor && !hasIdentity(descriptor)) || meta.health?.live !== true || !['healthy', 'degraded'].includes(meta.health?.state)
      || (descriptor && (meta.applicationGenerationId !== descriptor.applicationGenerationId || meta.managerInstanceId !== descriptor.managerInstanceId))) {
    throw new Error('RabiRoute Manager generation is not ready.');
  }
  return meta;
}

// The default local Host publishes its current identity beside the executable.
// Re-read and verify it on every event. Never cache a route, replay a POST or
// substitute this hint for an explicitly selected Host's status command.
async function defaultManagerHint(host, options, env) {
  const file = path.join(path.dirname(host), 'manager-endpoint.json');
  try {
    const raw = await (options.readFile ?? fs.promises.readFile)(file, { encoding: 'utf8', signal: options.signal });
    if (raw.length > 65536) return;
    const descriptor = JSON.parse(raw.replace(/^\uFEFF/, ''));
    if (descriptor?.schemaVersion !== 1 || !hasIdentity(descriptor)) return;
    const url = new URL(descriptor.managerBaseUrl);
    if (!['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) || url.username || url.password) return;
    const meta = await verifyManager(url.origin, descriptor, options, env);
    return { baseUrl: url.origin, meta };
  } catch {
    options.signal.throwIfAborted();
    // A missing or stale descriptor has no authority. Fall back to Host status.
  }
}

function instanceHelper() {
  const directory = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'RabiAgent') : process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'RabiAgent') : path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'RabiAgent');
  return path.join(directory, 'hook-client.mjs');
}

/** Explicit endpoints and enrolled Agent instances retain their own transport. */
export function hasConfiguredHookRoute(hostExecutable) {
  return Boolean(hostExecutable || process.env.RABI_MANAGER_URL || process.env.RABIROUTE_HOST_EXE || fs.existsSync(instanceHelper()));
}

export async function requestHook(input, options = {}) {
  let dispatched = false;
  try {
    const signal = hookSignal(options.signal);
    const event = input?.agentType === 'dsh' ? input : { ...input, agentType: 'dsh' };
    return await withinHook(signal, () => runHook(event, { ...options, signal }, value => { dispatched = value; }));
  } catch (cause) {
    const error = cause instanceof Error ? cause : new Error(String(cause));
    if (error.uncertain === undefined) error.uncertain = dispatched;
    throw error;
  }
}

async function runHook(input, options, markDispatched) {
  options.signal?.throwIfAborted();
  const hostExecutable = options.hostExecutable?.trim();
  if (!hostExecutable && !options.env) {
    const helper = instanceHelper();
    if (fs.existsSync(helper)) {
      const { requestInstanceHook } = await import(pathToFileURL(helper).href);
      options.signal.throwIfAborted();
      const fetcher = options.fetch ?? fetch;
      const instanceFetch = options.signal ? (url, init = {}) => fetcher(url, { ...init,
        signal: init.signal ? AbortSignal.any([options.signal, init.signal]) : options.signal }) : fetcher;
      const event = JSON.parse(hookBody(input));
      options.signal.throwIfAborted();
      // The installed helper owns dispatch and may have sent before reporting a transport failure.
      markDispatched(true);
      const result = await requestInstanceHook(event, path.join(path.dirname(helper), 'config.json'), instanceFetch);
      options.signal?.throwIfAborted();
      markDispatched(false);
      if (result !== undefined) return result;
    }
  }
  const env = options.env ?? process.env;
  let descriptor, meta;
  let baseUrl = hostExecutable ? undefined : env.RABI_MANAGER_URL;
  if (!baseUrl) {
    const host = hostExecutable || env.RABIROUTE_HOST_EXE || (env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'RabiRoute', 'RabiRouteHost.exe'));
    if (!host) throw new Error('RabiRoute Host is unavailable.');
    const hint = !hostExecutable && !env.RABIROUTE_HOST_EXE && await defaultManagerHint(host, options, env);
    if (hint) {
      ({ baseUrl, meta } = hint);
    } else {
      options.signal.throwIfAborted();
      const { stdout } = await (options.execute ?? execute)(host, ['--command', 'status', '--json'], { windowsHide: true, signal: options.signal, timeout: getTimeoutMs("hooks.dsh.discovery", 3000, env) });
      descriptor = JSON.parse(String(stdout).replace(/^\uFEFF/, ''));
      baseUrl = descriptor.managerBaseUrl;
    }
  }
  if (!baseUrl) throw new Error('RabiRoute Host has no active Manager.');
  baseUrl = String(baseUrl).replace(/\/+$/, '');
  const fetcher = options.fetch ?? fetch;
  meta ??= await verifyManager(baseUrl, descriptor, options, env);
  options.signal.throwIfAborted();
  configureTimeouts(meta.timeoutOverrides);
  const requestSignal = AbortSignal.any([...(options.signal ? [options.signal] : []), AbortSignal.timeout(getTimeoutMs("hooks.manager.request", 8000, env))]);
  const payload = hookBody(input);
  requestSignal.throwIfAborted();
  markDispatched(true);
  const result = await fetcher(`${baseUrl}/api/codex-hook/context`, {
    method: 'POST', headers: { 'content-type': 'application/json',
      'x-rabiroute-expected-application-generation-id': meta.applicationGenerationId,
      'x-rabiroute-expected-manager-instance-id': meta.managerInstanceId }, body: payload, signal: requestSignal, redirect: 'error'
  });
  const body = await result.json();
  markDispatched(false);
  if (!result.ok || body.code !== 0) throw new Error(body.message || 'RabiRoute Hook failed.');
  return body.data;
}
