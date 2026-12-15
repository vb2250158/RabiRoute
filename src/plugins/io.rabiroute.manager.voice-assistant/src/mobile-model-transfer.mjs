import { constants, createCipheriv, createHash, createPublicKey, publicEncrypt, randomBytes } from 'node:crypto';

const path = '/api/model-services/transfer/mobile';
const headers = { 'cache-control': 'no-store' };
const empty = { type: 'object', additionalProperties: false };
const json = { mediaType: 'application/json', schema: { type: 'object' } };
const selection = /^[a-f0-9]{64}$/;
const denied = 'MODEL_SERVICE_ACCESS_DENIED';
const invalid = 'MODEL_SERVICE_MOBILE_REQUEST_INVALID';
const unpaired = 'MODEL_SERVICE_MOBILE_PHONE_NOT_PAIRED';
const unavailable = 'MODEL_SERVICE_MOBILE_DIRECTORY_UNAVAILABLE';
const changed = 'MODEL_SERVICE_MANAGER_CHANGED';
const failed = 'MODEL_SERVICE_TRANSFER_FAILED';
const errors = new Map([[denied, 403], [invalid, 400], [unpaired, 403], [unavailable, 503], [changed, 409],
  ['MODEL_SERVICE_TRANSFER_CHANGED', 409], ['MODEL_SERVICE_SHARING_DISABLED', 403], [failed, 409]]);
const generationHeader = 'x-rabiroute-expected-application-generation-id';
const managerHeader = 'x-rabiroute-expected-manager-instance-id';

function relayBase(config) {
  if (!config?.enabled || !config.token || !config.deviceId) throw Error(denied);
  const url = URL.parse(config.url);
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) throw Error(denied);
  return url.href.replace(/\/+$/, '');
}

// The configured application and the signed-in PC have different credentials. Only the
// account's portable directory can establish that the paired application belongs to it.
async function phoneDirectory(config, signal) {
  try {
    const response = await fetch(relayBase(config) + '/api/rabilink/peers?includePortable=phone', {
      headers: { 'x-rabilink-token': config.token, accept: 'application/json' }, redirect: 'error', signal,
    });
    if (!response.ok) { await response.body?.cancel(); throw Error(unavailable); }
    const result = await response.json();
    if (result?.code !== 0 || result.ok !== true || !result.appId || !Array.isArray(result.peers)) throw Error(unavailable);
    return result;
  } catch { throw Error(unavailable); }
}

async function authorize(input, identity, ports, sharing) {
  const { request, signal } = input;
  const app = { ...ports.rabiLinkRelayConfigForMeta() };
  const account = { ...ports.rabiLinkHostAccount.relay() };
  const base = relayBase(app);
  if (!account.accountId || relayBase(account) !== base || !identity.applicationGenerationId || !identity.managerInstanceId)
    throw Error(denied);
  const source = request.headers['x-rabilink-tunnel-device-id'];
  if (typeof source !== 'string' || !/^rabi-phone-[a-z0-9]{1,89}$/.test(source) ||
      request.headers['x-rabiroute-peer-proxy'] !== '1' || request.headers['x-rabilink-computer-webgui'] !== undefined ||
      request.headers.origin !== undefined || request.headers['sec-fetch-mode'] !== undefined) throw Error(denied);
  const current = (saved, live) => saved.token === live?.token && saved.deviceId === live?.deviceId && relayBase(live) === base;
  function guard() {
    signal?.throwIfAborted();
    const host = ports.rabiLinkHostAccount.relay();
    // The host validates the signed, single-request hop and checks that the original
    // encrypted session still owns its pinned key. A claimed phone ID alone is insufficient.
    const principal = ports.rabiLinkAgentDevicePrincipal(request, app, identity.applicationGenerationId);
    if (ports.managerReadOnly || !principal?.deviceOwner || principal.sourceDeviceId !== source ||
        !ports.hasAuthenticatedConnectionRequest(request) || !current(app, ports.rabiLinkRelayConfigForMeta()) ||
        !current(account, host) || account.accountId !== host.accountId) throw Error(denied);
    if (request.method === 'POST' && (request.headers[generationHeader] !== identity.applicationGenerationId ||
        request.headers[managerHeader] !== identity.managerInstanceId)) throw Error(changed);
  }
  guard();
  const allowed = sharing?.(request);
  if (typeof allowed !== 'function') throw Error(denied);
  const timeout = AbortSignal.timeout(8_000);
  const budget = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const [paired, owned] = await Promise.all([phoneDirectory(app, budget), phoneDirectory(account, budget)]);
  guard();
  // Match accountHostTargets' stable alias for a phone in a linked application.
  const alias = 'legacy-' + createHash('sha256').update(JSON.stringify([paired.appId, source, ''])).digest('hex').slice(0, 32);
  const phone = (row, id) => row?.id === id && row.appId === paired.appId && row.guid === '' &&
    row.deviceKind === 'phone' && row.online === true;
  if (!paired.peers.some(row => phone(row, source)) || !owned.peers.some(row => phone(row, alias))) throw Error(unpaired);
  return { allowed, guard };
}

function recipient(body) {
  if (!body || Object.keys(body).length !== 3 || typeof body.id !== 'string' || !selection.test(body.id) ||
      typeof body.nonce !== 'string' || body.nonce.length !== 24 || typeof body.publicKey !== 'string' ||
      body.publicKey.length > 1024) throw Error(invalid);
  const nonce = Buffer.from(body.nonce, 'base64');
  const der = Buffer.from(body.publicKey, 'base64');
  if (nonce.length !== 16 || nonce.toString('base64') !== body.nonce || der.toString('base64') !== body.publicKey) throw Error(invalid);
  try {
    const key = createPublicKey({ key: der, type: 'spki', format: 'der' });
    if (key.asymmetricKeyType !== 'rsa' || ![2048, 3072, 4096].includes(key.asymmetricKeyDetails.modulusLength) ||
        !key.export({ type: 'spki', format: 'der' }).equals(der)) throw Error(invalid);
    return { key, id: body.id, nonce: body.nonce };
  } catch { throw Error(invalid); }
}

function seal(service, target) {
  const endpointUrl = typeof service?.endpoint === 'string' && URL.parse(service.endpoint);
  if (service?.kind !== 'llm' || service.provider !== 'compatible' || !endpointUrl || endpointUrl.protocol !== 'https:' ||
      endpointUrl.username || endpointUrl.password ||
      ![service.name, service.model, service.apiKey].every(value => typeof value === 'string' && value.trim())) throw Error(denied);
  const { kind, provider, endpoint, name, model, apiKey } = service;
  const key = randomBytes(32);
  try {
    const iv = randomBytes(12);
    const cipher = createCipheriv('aes-256-gcm', key, iv);
    cipher.setAAD(Buffer.from(target.id + '\n' + target.nonce, 'utf8'));
    const ciphertext = Buffer.concat([cipher.update(JSON.stringify({ kind, provider, endpoint, name, model, apiKey }), 'utf8'),
      cipher.final(), cipher.getAuthTag()]);
    const wrappedKey = publicEncrypt({ key: target.key, padding: constants.RSA_PKCS1_OAEP_PADDING, oaepHash: 'sha256' }, key);
    return { wrappedKey: wrappedKey.toString('base64'), iv: iv.toString('base64'), ciphertext: ciphertext.toString('base64') };
  } finally { key.fill(0); }
}

export function mobileModelTransferOperations(owner, run, identity, peerPorts, modelSharingForRequest) {
  return ['GET', 'POST'].map(method => {
    const send = method === 'POST';
    const title = send ? '向已配对手机加密发送 API 模型' : '列出手机可导入的 API 模型';
    return {
      discovery: { title, summary: title, category: { id: 'model-services', title: '模型服务' }, provider: 'voice-assistant' },
      contract: {
        operationId: 'manager.model-services.transfer.mobile.' + (send ? 'send' : 'list'), contractVersion: '1.0.0',
        pathTemplate: path, method, transport: 'http', exposure: 'internal', description: title,
        request: { path: empty, query: empty, headers: { type: 'object' }, deadlineMs: 30_000,
          body: send ? { kind: 'json', maxBytes: 2048, schema: { ...empty, required: ['id', 'publicKey', 'nonce'], properties: {
            id: { type: 'string', pattern: selection.source }, publicKey: { type: 'string', maxLength: 1024, writeOnly: true },
            nonce: { type: 'string', minLength: 24, maxLength: 24, writeOnly: true },
          } } } : { kind: 'none' } },
        responses: { 200: json, 400: json, 403: json, 409: json, 503: json },
        effects: { mode: send ? 'native-model-service-transfer' : 'read', description: title },
        validators: [{ id: 'mobile-pairing', description: 'Validate a native phone session and the same account before disclosure.' }],
        recovery: { strategy: 'read-back', description: 'Check the phone before starting a new transfer.' },
      },
      async handler(input) {
        try {
          const data = await run(async () => {
            if (input.request.method !== method || input.request.url !== path) throw Error(denied);
            const { allowed, guard } = await authorize(input, identity, peerPorts, modelSharingForRequest);
            if (!send) {
              const rows = await owner.transferableServices('llm', allowed, { mobile: true });
              guard();
              return { services: rows.flatMap(row => {
                if (row?.provider !== 'compatible' || typeof row.id !== 'string' || !selection.test(row.id) ||
                    typeof row.name !== 'string' || typeof row.model !== 'string') return [];
                const { id, name, model, provider } = row;
                return [{ id, name, model, provider }];
              }) };
            }
            const target = recipient(input.body);
            const payload = await owner.prepareModelTransfer('llm', target.id, allowed, { mobile: true });
            guard();
            return seal(payload?.service, target);
          });
          return { status: 200, headers, body: { code: 0, data } };
        } catch (error) {
          const message = errors.has(error?.message) ? error.message : failed;
          return { status: errors.get(message), headers, body: { code: -1, message } };
        }
      },
    };
  });
}
