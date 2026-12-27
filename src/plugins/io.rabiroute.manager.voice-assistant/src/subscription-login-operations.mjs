const empty = { type: 'object', additionalProperties: false };
const id = { type: 'string', pattern: '^[a-f0-9]{64}$' };
const generation = 'x-rabiroute-expected-application-generation-id';
const manager = 'x-rabiroute-expected-manager-instance-id';
const text = { type: 'string', minLength: 1 };
const response = { mediaType: 'application/json', schema: { type: 'object', additionalProperties: true } };
const headers = { 'cache-control': 'no-store' };
const errors = {
  MODEL_SERVICE_ACCESS_DENIED: 403, MODEL_SERVICE_MANAGER_CHANGED: 409, MODEL_SERVICE_LOGIN_INVALID: 400,
  MODEL_SERVICE_LOGIN_EXPIRED: 409, MODEL_SERVICE_LOGIN_FAILED: 409, MODEL_SERVICE_LOGIN_BUSY: 409,
  MODEL_SERVICE_LOGIN_SAVE_FAILED: 503, MODEL_SERVICE_CODEX_CLI_UNAVAILABLE: 503,
  MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_MISMATCH: 409, MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: 409,
  MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED: 409, MODEL_SERVICE_SUBSCRIPTION_MANAGEMENT_UNAVAILABLE: 503,
  MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE: 503,
  MODEL_SERVICE_CODEX_DESKTOP_BUSY: 409, MODEL_SERVICE_CODEX_DESKTOP_CHANGED: 409,
  MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE: 503, MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED: 409,
  MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK: 409, MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED: 503,
};
const login = {
  ...empty, required: ['provider', 'action'], properties: {
    provider: { enum: ['codex', 'workbuddy'] }, action: { enum: ['start', 'poll', 'cancel'] },
    mode: { enum: ['browser', 'device'], description: 'Codex start only. Defaults to browser. Use device when signing in from another computer.' },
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

export function subscriptionLoginOperations(owner, run, identity, checkAccess) {
  const routes = [
    ['subscription-login', 'update', '登录并添加订阅账号', 'Start, poll or cancel an interactive Codex or WorkBuddy sign-in on this computer.', login],
    ['workbuddy-accounts', 'read', '读取 WorkBuddy 账号', 'List saved WorkBuddy accounts and the active selection.'],
    ['workbuddy-accounts', 'update', '管理 WorkBuddy 账号', 'Select or remove a saved WorkBuddy account.', accountUpdate],
    ['codex-desktop-account', 'read', '读取 Codex 桌面当前账号', 'Read currentId and currentRevision together, including when the current login is not in the saved list.'],
    ['codex-desktop-account', 'switch', '切换账号并重启 Codex', 'After confirmation, close Codex Desktop, switch the local ChatGPT login and reopen Codex. Running tasks may be interrupted.', desktopSwitch],
  ];
  return routes.map(([name, action, title, description, schema]) => ({
    discovery: { title, category: { id: 'model-services', title: '模型服务' }, provider: 'voice-assistant' },
    contract: {
      operationId: 'manager.model-services.' + name + '.' + action,
      contractVersion: schema === desktopSwitch ? '2.0.0' : '1.0.0', method: schema ? 'POST' : 'GET',
      pathTemplate: '/api/model-services/' + name, exposure: 'public', transport: 'http', description,
      request: {
        path: empty, query: empty, headers: schema ? {
          type: 'object', required: [generation, manager], properties: { [generation]: text, [manager]: text },
        } : { type: 'object' },
        body: schema ? { kind: 'json', maxBytes: 512, schema } : { kind: 'none' },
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
            if (body.action === 'start' ? body.loginId !== undefined : !body.loginId || body.accountId !== undefined)
              throw Error('MODEL_SERVICE_LOGIN_INVALID');
            if (body.mode !== undefined && (body.provider !== 'codex' || body.action !== 'start' || !login.properties.mode.enum.includes(body.mode)))
              throw Error('MODEL_SERVICE_LOGIN_INVALID');
            data = await owner.subscriptionLogin(body, guard, input.signal);
          } else {
            const roster = name === 'codex-desktop-account'
              ? await owner.codexDesktopAccount(schema ? body : undefined, guard)
              : await owner.workBuddyAccounts(schema ? body : undefined, guard);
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
