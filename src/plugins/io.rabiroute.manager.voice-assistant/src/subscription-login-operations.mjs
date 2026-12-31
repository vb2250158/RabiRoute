import { codexProxyStatuses } from './codex-authorization.mjs';
import { checkAppleRequest } from './codex-apple-login.mjs';

const empty = { type: 'object', additionalProperties: false };
const id = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const generation = 'x-rabiroute-expected-application-generation-id';
const manager = 'x-rabiroute-expected-manager-instance-id';
const text = { type: 'string', minLength: 1 };
const response = { mediaType: 'application/json', schema: { type: 'object', additionalProperties: true } };
const headers = { 'cache-control': 'no-store' };
const errors = {
  ...codexProxyStatuses,
  MODEL_SERVICE_ACCESS_DENIED: 403, MODEL_SERVICE_MANAGER_CHANGED: 409, MODEL_SERVICE_LOGIN_INVALID: 400,
  MODEL_SERVICE_LOGIN_EXPIRED: 409, MODEL_SERVICE_LOGIN_FAILED: 409, MODEL_SERVICE_LOGIN_BUSY: 409,
  MODEL_SERVICE_LOGIN_SAVE_FAILED: 503, MODEL_SERVICE_CODEX_CLI_UNAVAILABLE: 503,
  MODEL_SERVICE_LOGIN_BROWSER_UNAVAILABLE: 503, MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_EXISTS: 409,
  MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH: 409, MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: 409,
  MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED: 409, MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE: 503,
  MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE: 503,
  MODEL_SERVICE_CODEX_DESKTOP_BUSY: 409, MODEL_SERVICE_CODEX_DESKTOP_CHANGED: 409, MODEL_SERVICE_CODEX_DESKTOP_INVALID: 400,
  MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE: 503, MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED: 409,
  MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK: 409, MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED: 503,
};
const login = {
  ...empty, required: ['provider', 'action'], properties: {
    provider: { enum: ['codex', 'workbuddy'] }, action: { enum: ['start', 'poll', 'cancel'] },
    mode: { enum: ['browser', 'device', 'apple'], description: 'Codex start only. Default browser. Device returns a code. Apple opens the official page on this PC for the user to select Apple and authenticate.' },
    email: { type: 'string', minLength: 5, maxLength: 254, description: 'Only for apple. One expected email address. Never send passwords, codes, or links.' },
    reopenConfirmation: { type: 'boolean', const: true, description: 'Only on a Codex Apple poll after step=confirmationTimedOut. Reopen the local review once when the user is ready. This does not approve it.' },
    loginId: { type: 'string', pattern: '^[a-f0-9-]{36}$' }, accountId: id,
  },
};
const accountUpdate = {
  ...empty, required: ['action', 'id'], properties: { action: { enum: ['activate', 'remove'] }, id },
};
const desktopSwitch = {
  ...empty, required: ['id', 'expectedCurrentId', 'expectedCurrentRevision', 'confirmRestart'], properties: {
    id, expectedCurrentId: { ...id, type: ['string', 'null'] },
    expectedCurrentRevision: { ...id, description: 'Opaque currentRevision from the confirmed desktop account read.' },
    confirmRestart: { type: 'boolean', const: true },
  },
};
const accountIds = { type: 'array', items: id, maxItems: 128, uniqueItems: true };
const autoSwitch = {
  ...empty,
  required: ['expectedRevision', 'enabled', 'targetIds', 'order', 'expectedCurrentId', 'expectedCurrentRevision', 'resume', 'confirmRestart'],
  properties: {
    expectedRevision: { type: 'string', pattern: '^(?:0|[a-f0-9]{32})$' },
    enabled: { type: 'boolean' },
    targetIds: { ...accountIds, description: 'Only selected accounts, in priority order.' },
    thresholdPercent: { type: 'integer', minimum: 0, maximum: 99,
      description: 'Trigger when the remaining main quota percentage is at or below this value. Omit to retain the saved setting.' },
    order: { ...accountIds, description: 'Display order, including unselected accounts.' },
    expectedCurrentId: { ...id, type: ['string', 'null'] },
    expectedCurrentRevision: { ...id, type: ['string', 'null'] },
    resume: { type: 'boolean' },
    confirmRestart: { type: 'boolean' },
  },
  if: { properties: { enabled: { const: true } } },
  then: { properties: {
    targetIds: { type: 'array', minItems: 1 }, confirmRestart: { const: true },
    expectedCurrentId: id, expectedCurrentRevision: id,
  } },
};

export function subscriptionLoginOperations(owner, run, identity, checkAccess) {
  const routes = [
    ['subscription-login', 'update', '登录并添加订阅账号（支持 Codex 通过 Apple 登录）', 'Start, poll or cancel an interactive Codex or WorkBuddy sign-in. For Apple, start with provider=codex, mode=apple and email only, without accountId. Ask the user to choose Apple in the browser. Poll by loginId until connected. A hidden address needs local confirmation. Existing accounts stay unchanged.', login],
    ['workbuddy-accounts', 'read', '读取 WorkBuddy 账号', 'List saved WorkBuddy accounts and the active selection.'],
    ['workbuddy-accounts', 'update', '管理 WorkBuddy 账号', 'Select or remove a saved WorkBuddy account.', accountUpdate],
    ['codex-desktop-account', 'read', '读取 Codex 桌面当前账号', 'Read currentId and currentRevision together, including when the current login is not in the saved list.'],
    ['codex-desktop-account', 'switch', '切换账号并重启 Codex', 'After confirmation, close Codex Desktop, switch the local ChatGPT login and reopen Codex. Running tasks may be interrupted.', desktopSwitch],
    ['codex-desktop-auto-switch', 'read', '读取 Codex 自动切换设置', 'Read the saved priorities, active sign-in and most recent desktop switch status.'],
    ['codex-desktop-auto-switch', 'update', '设置 Codex 自动切换账号', 'Save account priorities and a remaining main quota threshold. Enabling authorizes one desktop restart at or below the threshold.', autoSwitch],
  ];
  return routes.map(([name, action, title, description, schema]) => ({
    discovery: { title, category: { id: 'model-services', title: '模型服务' }, provider: 'voice-assistant' },
    contract: {
      operationId: 'manager.model-services.' + name + '.' + action,
      contractVersion: schema === desktopSwitch ? '2.0.0' : schema === login ? '1.2.0' : name === 'codex-desktop-auto-switch' ? '1.1.0' : '1.0.0', method: schema ? 'POST' : 'GET',
      pathTemplate: '/api/model-services/' + name, exposure: 'public', transport: 'http', description,
      request: {
        path: empty, query: empty, headers: schema ? {
          type: 'object', required: [generation, manager], properties: { [generation]: text, [manager]: text },
        } : { type: 'object' },
        body: schema ? { kind: 'json', maxBytes: schema === autoSwitch ? 32 * 1024 : 512, schema } : { kind: 'none' },
      },
      responses: { 200: response, 400: response, 403: response, 409: response, 503: response },
      effects: { mode: schema ? 'native-model-account-update' : 'read', description },
      recovery: { strategy: 'read-back', description: 'Check the same login or reload the account list before starting again.' },
      validators: [{ id: 'subscription-login-access', description: 'Require model settings access and bind changes to this Manager.' }],
    },
    async handler(input) {
      const guard = () => {
        checkAccess(input);
        if (schema && (!identity?.applicationGenerationId || !identity.managerInstanceId ||
          input.request.headers[generation] !== identity.applicationGenerationId ||
          input.request.headers[manager] !== identity.managerInstanceId)) throw Error('MODEL_SERVICE_MANAGER_CHANGED');
      };
      try {
        return await run(async () => {
          guard();
          const body = input.body;
          let data;
          if (schema === login) {
            checkAppleRequest(body);
            if (body.action === 'start' ? body.loginId !== undefined : !body.loginId || body.accountId !== undefined)
              throw Error('MODEL_SERVICE_LOGIN_INVALID');
            if (body.mode !== undefined && (body.provider !== 'codex' || body.action !== 'start' || !login.properties.mode.enum.includes(body.mode)))
              throw Error('MODEL_SERVICE_LOGIN_INVALID');
            data = await owner.subscriptionLogin(body, guard, input.signal);
          } else {
            const change = schema ? body : undefined;
            let roster;
            if (name === 'codex-desktop-auto-switch') roster = await owner.codexDesktopAutoSwitch(change, guard);
            else if (name === 'codex-desktop-account') roster = await owner.codexDesktopAccount(change, guard);
            else roster = await owner.workBuddyAccounts(change, guard);
            data = { ...roster, identity: { applicationGenerationId: identity.applicationGenerationId, managerInstanceId: identity.managerInstanceId } };
          }
          guard();
          return { status: 200, headers, body: { code: 0, data } };
        });
      } catch (error) {
        if (input.signal?.aborted) throw error;
        const message = Object.hasOwn(errors, error.message) ? error.message : 'MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE';
        return { status: errors[message], headers, body: { code: -1, message } };
      }
    },
  }));
}
