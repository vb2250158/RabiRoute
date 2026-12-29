import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import { requestApiModel } from "./apiModelCatalog";
import { accountStatus, codexProxyMessage, type AccountStatus, type QuotaAccount } from "./modelQuotaPresentation";
import { confirmDialog } from "./ui/confirmDialog";

const path = "/api/model-services/codex-desktop-account";
type Verification = {
  transport: "pending" | "websocket" | "http" | "unconfirmed" | "rejected";
  modelResponded: boolean;
  previousTasks?: number;
  resumedTasks?: number;
};
type DesktopAccount = {
  currentId: string | null;
  currentRevision: string;
  identity: { applicationGenerationId: string; managerInstanceId: string };
  supported: boolean;
  busy: boolean;
  verification?: Verification;
};

type Label = (zh: string, en: string) => string;
const signIn = "MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED";
const uncertain = "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED";
const changed = "MODEL_SERVICE_CODEX_DESKTOP_CHANGED";

function sameService(a: DesktopAccount, b: DesktopAccount) {
  return a.identity.applicationGenerationId === b.identity.applicationGenerationId &&
    a.identity.managerInstanceId === b.identity.managerInstanceId;
}

function ready(account: DesktopAccount) {
  return account.supported && Boolean(/^[a-f0-9]{64}$/.test(account.currentRevision) &&
    account.identity?.applicationGenerationId && account.identity?.managerInstanceId);
}

function quotaWarning(status: AccountStatus, label: Label) {
  switch (status) {
    case "empty": return label("Codex 主额度剩余 0%，切换后可能无法继续任务。", "Codex has 0% left. Tasks may not be able to continue.");
    case "failed": return label("额度读取失败，暂时无法确认剩余额度。", "The quota check failed. Remaining quota is unknown.");
    case "stale": return label("额度记录已过期，实际余量可能已经变化。", "This quota reading is out of date. The balance may have changed.");
    case "unknown": return label("暂无 Codex 主额度数据。", "No main Codex quota data is available.");
    default: return "";
  }
}

function waitingForEvidence(check: Verification) {
  if (check.transport === "rejected" || check.transport === "unconfirmed") return false;
  return check.transport === "pending" || !check.modelResponded || (check.previousTasks ?? 0) > (check.resumedTasks ?? 0);
}

function connectionStatus(check: Verification, timedOut: boolean, label: Label) {
  const parts: string[] = [];
  switch (check.transport) {
    case "websocket": parts.push(label("WebSocket 已连接", "WebSocket connected")); break;
    case "http": parts.push(label("当前使用 HTTP", "Using HTTP")); break;
    case "rejected": return label("登录验证未通过，请在 Codex 中检查账号。", "Sign-in was rejected. Check the account in Codex.");
    case "pending":
      if (!timedOut) return label("正在检查连接…", "Checking connection…");
  }
  if (!parts.length) parts.push(label("连接尚未确认", "Connection unconfirmed"));
  if (check.modelResponded) parts.push(label("模型已响应", "Model responded"));
  else parts.push(label("尚未收到模型响应", "No model response yet"));
  if (check.previousTasks) {
    const count = check.resumedTasks;
    parts.push(count === undefined ? label("原任务状态待确认", "Previous tasks unconfirmed")
      : label(`原任务已继续 ${count}/${check.previousTasks}`, `${count}/${check.previousTasks} tasks resumed`));
  }
  return parts.join(" · ");
}

function readFailure(cause: unknown) {
  const { status, name, message } = (cause ?? {}) as { status?: number; name?: string; message?: string };
  if (status === 401 || status === 403 || message === "MODEL_SERVICE_ACCESS_DENIED") return "MODEL_SERVICE_ACCESS_DENIED";
  if (status === 404) return "desktopMissing";
  if (message === "MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE" || message === "MODEL_SERVICE_MANAGER_CHANGED") return message;
  if (name === "TimeoutError" || status === 408 || status === 504) return "desktopTimeout";
  if (name === "TypeError" || status === 502 || status === 503) return "desktopUnreachable";
  return "desktopReadFailed";
}

function failure(code: string, label: Label) {
  const messages: Record<string, string> = {
    desktopMissing: label("当前账号服务不支持读取 Codex 桌面登录状态，请更新服务。", "Update the account service to check the Codex desktop sign-in."),
    desktopTimeout: label("读取 Codex 桌面登录状态超时，暂时无法切换。", "Checking the Codex desktop sign-in timed out. Switching is temporarily unavailable."),
    desktopUnreachable: label("暂时无法连接账号服务，无法切换 Codex 账号。", "Cannot reach the account service to switch Codex accounts."),
    desktopReadFailed: label("未能读取 Codex 桌面登录状态，暂时无法切换。", "Could not check the Codex desktop sign-in. Switching is temporarily unavailable."),
    [signIn]: label("请重新登录目标账号后再切换。", "Sign in to the selected account again before switching."),
    MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: label("该账号已移除，请刷新列表。", "This account was removed. Refresh the list."),
    MODEL_SERVICE_ACCESS_DENIED: label("当前连接没有管理账号的权限。", "This connection cannot manage accounts."),
    MODEL_SERVICE_MANAGER_CHANGED: label("服务已重启，请刷新列表。", "Service restarted. Refresh the list."),
    [changed]: label("当前登录已变化，请核对后再切换。", "The current login changed. Review it before switching."),
    quotaChanged: label("目标账号的额度状态已变化，请核对后再切换。", "The selected account’s quota changed. Review it before switching."),
    MODEL_SERVICE_CODEX_DESKTOP_BUSY: label("Codex 正在切换账号，请稍候。", "Codex is already switching accounts. Please wait."),
    MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE: label("暂时无法续期，请稍后重试。", "Could not renew the session. Try again later."),
    MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE: label("请检查 Windows 版 Codex 和本机登录文件。", "Check Codex for Windows and its local sign-in file."),
    MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED: label("未确认 Codex 已退出，账号未切换。", "Could not confirm Codex exited. The account was not switched."),
    MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK: label("切换失败，已恢复原登录。", "Could not switch accounts. The previous sign-in was restored."),
    [uncertain]: label("暂未确认重启或登录结果，请打开 Codex 核对。", "Open Codex to check whether it restarted and signed in."),
  };
  return messages[code] || codexProxyMessage(code, label) || messages[uncertain];
}

export function useCodexDesktopAccount(enabled: Ref<boolean>, label: Label, accounts?: Ref<readonly QuotaAccount[]>) {
  const state = ref<DesktopAccount>();
  const pending = ref<string>();
  const authorization = ref<{ id: string; before: DesktopAccount }>();
  const checking = ref(false);
  const targetName = ref("");
  const recovered = ref(false);
  let missingReceipt: { id: string; before: DesktopAccount } | undefined;
  const error = ref("");
  const retryLogin = ref<string>();
  const lifetime = new AbortController();
  let reading: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let deadline = 0;
  let view = 0;
  const timedOut = ref(false);

  const desktop = computed(() => {
    if (!enabled.value) return;
    const current = state.value;
    const busy = Boolean(pending.value || current?.busy || checking.value);
    const supported = current && ready(current);
    const check = current?.verification;
    let warning = Boolean(error.value);
    let message = "";
    if (checking.value) {
      message = label("正在核对桌面授权和额度…", "Checking desktop sign-in and quota…");
    } else if (busy) {
      message = pending.value ? label(`正在切换到 ${targetName.value} 并重启 Codex…`, `Switching to ${targetName.value} and restarting Codex…`)
        : label("正在切换账号并重启 Codex…", "Switching accounts and restarting Codex…");
    } else if (error.value) {
      message = (retryLogin.value ? targetName.value + " · " : "") + failure(error.value, label);
    } else if (!current) {
      message = label("正在读取 Codex 桌面登录状态…", "Checking the Codex desktop sign-in…");
    } else if (!supported) {
      warning = true;
      message = current.supported ? label("请更新账号服务后再切换。", "Update the account service before switching.")
        : label("本机暂不支持切换 Codex 桌面账号。", "Codex desktop account switching is unavailable on this computer.");
    } else if (current.currentId === null) {
      message = label("当前登录未匹配到 RabiRoute 中的账号。", "The current login does not match a saved RabiRoute account.");
    } else {
      if (recovered.value) message = label(`已核对本地登录 ${targetName.value}。`, `Local login verified for ${targetName.value}. `);
      else if (targetName.value) message = label(`已切换到 ${targetName.value}。`, `Switched to ${targetName.value}. `);
      if (check) {
        message += connectionStatus(check, timedOut.value, label);
        warning = timedOut.value || ["http", "rejected", "unconfirmed"].includes(check.transport);
      } else if (targetName.value) {
        message += label("连接尚未确认。", "Connection unconfirmed.");
        warning = true;
      }
    }
    return { supported, currentId: current?.currentId,
      busy, pending: pending.value, message, error: warning, retryLogin: retryLogin.value };
  });

  // Observe the desktop without blocking a new action or generating model traffic.
  function scheduleRead() {
    clearTimeout(timer);
    if (!enabled.value || lifetime.signal.aborted) return;
    const current = state.value;
    if (current?.busy) {
      timer = setTimeout(() => refreshDesktop(true), 2500);
      return;
    }
    if (!current?.verification || !waitingForEvidence(current.verification)) {
      timedOut.value = false;
      return;
    }
    deadline ||= Date.now() + 35_000;
    const remaining = deadline - Date.now();
    if (remaining <= 0) timedOut.value = true;
    else timer = setTimeout(() => refreshDesktop(true, true), Math.min(3000, remaining));
  }

  async function refreshDesktop(keepError = false, observing = false) {
    if (!enabled.value || pending.value || lifetime.signal.aborted) return;
    clearTimeout(timer);
    if (observing && Date.now() >= deadline) {
      timedOut.value = true;
      return;
    }
    reading?.abort();
    const controller = reading = new AbortController();
    if (!keepError) {
      error.value = "";
      targetName.value = "";
      missingReceipt = undefined;
      recovered.value = false;
      retryLogin.value = undefined;
      deadline = 0;
      timedOut.value = false;
    }
    try {
      const timeout = observing ? Math.max(1, Math.min(5000, deadline - Date.now())) : 15_000;
      const read = () => requestApiModel<DesktopAccount>(path, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(timeout)]),
      });
      // Only the initial status GET may retry. Receipt and verification reads have their own schedule.
      const result = await read().catch(async cause => {
        const issue = readFailure(cause);
        if (controller.signal.aborted || keepError || state.value || checking.value ||
          (issue !== "desktopTimeout" && issue !== "desktopUnreachable")) throw cause;
        await new Promise<void>(resolve => setTimeout(resolve, 750));
        controller.signal.throwIfAborted();
        return read();
      });
      if (controller.signal.aborted) return;
      if (!result) throw Error("EMPTY_DESKTOP_STATE");
      if (observing && state.value && (state.value.currentId !== result.currentId ||
        state.value.currentRevision !== result.currentRevision || !sameService(state.value, result) || result.busy)) {
        targetName.value = "";
        recovered.value = false;
        deadline = 0;
      }
      state.value = result;
      // The backend only publishes evidence for the exact login it restarted.
      if (missingReceipt && ready(result) && !result.busy && result.verification &&
        missingReceipt.id === result.currentId && sameService(missingReceipt.before, result)) {
        recovered.value = true;
        missingReceipt = undefined;
        error.value = "";
      }
      if (error.value === "MODEL_SERVICE_CODEX_DESKTOP_BUSY") {
        error.value = "";
        targetName.value = "";
      }
      scheduleRead();
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (observing) { scheduleRead(); return; }
      state.value = undefined;
      error.value ||= readFailure(cause);
    }
  }

  function requestSwitch(account: QuotaAccount) {
    if (!account.desktopLoginRequired && !account.authorizationRequired) return switchDesktop(account);
    const before = state.value;
    if (!before || !desktop.value?.supported || desktop.value.busy || !account.id ||
      account.id === before.currentId || !accounts?.value.some(item => item.id === account.id)) return;
    authorization.value = { id: account.id, before };
  }

  // Only a completed, target-bound login can resume the switch. A successful
  // sign-in never constitutes consent to restart the desktop app.
  async function authorized(id: string, reload: () => Promise<boolean>) {
    const intent = authorization.value;
    if (!intent || intent.id !== id || !enabled.value || lifetime.signal.aborted) return;
    authorization.value = undefined;
    const openedIn = view;
    checking.value = true;
    let loaded = false;
    try {
      [loaded] = await Promise.all([reload(), refreshDesktop()]);
    } finally { checking.value = false; }
    if (openedIn !== view || !enabled.value || lifetime.signal.aborted) return;
    const current = state.value;
    if (!current || !desktop.value?.supported || desktop.value.busy) return;
    const { before } = intent;
    if (!sameService(before, current)) { error.value = "MODEL_SERVICE_MANAGER_CHANGED"; return; }
    if (current.currentRevision !== before.currentRevision || current.currentId !== before.currentId) {
      error.value = changed;
      return;
    }
    if (!loaded) { error.value = "quotaChanged"; return; }
    const target = accounts?.value.find(item => item.id === id);
    if (!target) { error.value = "MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND"; return; }
    if (target.authorizationRequired || target.desktopLoginRequired) {
      targetName.value = target.username || label("账号 ", "Account ") + target.number;
      retryLogin.value = id;
      error.value = signIn;
      return;
    }
    await switchDesktop(target);
  }

  async function switchDesktop(account: QuotaAccount) {
    const before = state.value;
    const id = account.id;
    if (!desktop.value?.supported || desktop.value.busy || !before || !id || before.currentId === id ||
      account.authorizationRequired || account.desktopLoginRequired) return;
    const openedIn = view;
    const name = account.username || label("账号 ", "Account ") + account.number;
    const status = accountStatus(account, true);
    const warning = codexProxyMessage(account.quotaIssue, label) || quotaWarning(status, label);
    const confirmed = await confirmDialog({
      title: label("切换 Codex 账号？", "Switch Codex account?"),
      message: [
        label(`即将切换到 ${name}。`, `Switch to ${name}.`),
        warning,
        before.currentId === null && label("当前登录未收录，无法从此列表直接切回。", "The current login is not saved in this list. You cannot switch back here."),
        label("本机 Codex 将自动重启，进行中的任务可能中断。", "Codex will restart on this computer. Running tasks may be interrupted."),
      ].filter(Boolean).join("\n"),
      confirmText: warning ? label("仍要切换并重启", "Switch and restart anyway") : label("切换并重启", "Switch and restart"),
    });
    if (!confirmed || lifetime.signal.aborted || !enabled.value || openedIn !== view) return;
    const current = state.value;
    // A background read may have replaced the object with the very same login.
    if (!current || !ready(current) || desktop.value.busy) return;
    if (!sameService(before, current) || before.currentRevision !== current.currentRevision || before.currentId !== current.currentId) {
      error.value = sameService(before, current) ? changed : "MODEL_SERVICE_MANAGER_CHANGED";
      return;
    }
    const latest = accounts ? accounts.value.find(item => item.id === id) : account;
    if (!latest) { error.value = "MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND"; return; }
    const latestStatus = accountStatus(latest, true);
    if (latestStatus === "auth" || latest.desktopLoginRequired) {
      targetName.value = name;
      retryLogin.value = id;
      error.value = signIn;
      return;
    }
    if (latestStatus !== status && latestStatus !== "remaining") {
      error.value = "quotaChanged";
      return;
    }
    clearTimeout(timer);
    deadline = 0;
    timedOut.value = false;
    reading?.abort();
    pending.value = id;
    missingReceipt = undefined;
    recovered.value = false;
    targetName.value = name;
    error.value = "";
    retryLogin.value = undefined;
    try {
      const result = await requestApiModel<DesktopAccount>(path, {
        method: "POST", cache: "no-store", signal: AbortSignal.any([lifetime.signal, AbortSignal.timeout(180_000)]),
        headers: {
          "content-type": "application/json",
          "x-rabiroute-expected-application-generation-id": before.identity.applicationGenerationId,
          "x-rabiroute-expected-manager-instance-id": before.identity.managerInstanceId,
        },
        body: JSON.stringify({ id, expectedCurrentId: before.currentId, expectedCurrentRevision: before.currentRevision, confirmRestart: true }),
      });
      if (result.currentId !== id || result.busy || !sameService(before, result) || !ready(result)) throw Error(uncertain);
      state.value = result;
      scheduleRead();
    } catch (cause) {
      // A disconnected client may have missed the restart receipt. Re-read, never replay.
      state.value = undefined;
      error.value = cause instanceof Error && cause.message.startsWith("MODEL_SERVICE_") ? cause.message : uncertain;
      if (error.value === uncertain) missingReceipt = { id, before };
      if (error.value === signIn) retryLogin.value = id;
    } finally {
      pending.value = undefined;
      if (error.value) await refreshDesktop(true);
    }
  }

  watch(enabled, (open, _, onCleanup) => {
    if (!open) return;
    void refreshDesktop();
    onCleanup(() => {
      view++;
      authorization.value = undefined;
      reading?.abort();
      clearTimeout(timer);
      state.value = undefined;
    });
  }, { immediate: true });
  onScopeDispose(() => lifetime.abort());
  return { desktop, refreshDesktop, switchDesktop, requestSwitch, authorization, authorized };
}

export type DesktopAccountView = ReturnType<typeof useCodexDesktopAccount>["desktop"]["value"];
