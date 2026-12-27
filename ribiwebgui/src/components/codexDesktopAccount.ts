import { computed, onScopeDispose, ref, watch, type Ref } from "vue";
import { requestApiModel } from "./apiModelCatalog";
import type { QuotaAccount } from "./modelQuotaPresentation";
import { confirmDialog } from "./ui/confirmDialog";

const path = "/api/model-services/codex-desktop-account";
type DesktopAccount = {
  currentId: string | null;
  identity: { applicationGenerationId: string; managerInstanceId: string };
  supported: boolean;
  busy: boolean;
};

type Label = (zh: string, en: string) => string;
const signIn = "MODEL_SERVICE_SUBSCRIPTION_SIGNIN_REQUIRED";
const uncertain = "MODEL_SERVICE_CODEX_DESKTOP_UNCONFIRMED";

function failure(code: string, label: Label) {
  const messages: Record<string, string> = {
    [signIn]: label("请重新登录目标账号后再切换。", "Sign in to the selected account again before switching."),
    MODEL_SERVICE_SUBSCRIPTION_ACCOUNT_NOT_FOUND: label("该账号已移除，请刷新列表。", "This account was removed. Refresh the list."),
    MODEL_SERVICE_ACCESS_DENIED: label("当前连接没有管理账号的权限。", "This connection cannot manage accounts."),
    MODEL_SERVICE_MANAGER_CHANGED: label("服务已重启，请刷新列表。", "Service restarted. Refresh the list."),
    MODEL_SERVICE_CODEX_DESKTOP_CHANGED: label("Codex 或当前账号已变更，请核对后再切换。", "Codex or its account changed. Check the current account before switching."),
    MODEL_SERVICE_CODEX_DESKTOP_BUSY: label("Codex 正在切换账号，请稍候。", "Codex is already switching accounts. Please wait."),
    MODEL_SERVICE_CODEX_REFRESH_UNAVAILABLE: label("暂时无法续期，请稍后重试。", "Could not renew the session. Try again later."),
    MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE: label("请检查 Windows 版 Codex 和本机登录文件。", "Check Codex for Windows and its local sign-in file."),
    MODEL_SERVICE_CODEX_DESKTOP_EXIT_FAILED: label("未确认 Codex 已退出，账号未切换。", "Could not confirm Codex exited. The account was not switched."),
    MODEL_SERVICE_CODEX_DESKTOP_ROLLED_BACK: label("切换失败，已恢复原登录。", "Could not switch accounts. The previous sign-in was restored."),
    [uncertain]: label("暂未确认重启或登录结果，请打开 Codex 核对。", "Open Codex to check whether it restarted and signed in."),
  };
  return messages[code] ?? messages[uncertain];
}

export function useCodexDesktopAccount(enabled: Ref<boolean>, label: Label) {
  const state = ref<DesktopAccount>();
  const pending = ref<string>();
  const targetName = ref("");
  const error = ref("");
  const retryLogin = ref<string>();
  const lifetime = new AbortController();
  let reading: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const desktop = computed(() => {
    if (!enabled.value) return;
    const busy = Boolean(pending.value || state.value?.busy);
    const message = busy ? (targetName.value ? label(`正在切换到 ${targetName.value} 并重启 Codex…`, `Switching to ${targetName.value} and restarting Codex…`)
      : label("正在切换账号并重启 Codex…", "Switching accounts and restarting Codex…"))
      : error.value ? (retryLogin.value ? targetName.value + " · " : "") + failure(error.value, label)
      : targetName.value ? label(`Codex 已重启，当前使用 ${targetName.value}。`, `Codex restarted with ${targetName.value}.`)
      : state.value?.supported === false ? label("本机暂不支持切换 Codex 桌面账号。", "Codex desktop account switching is unavailable on this computer.")
      : state.value?.currentId === null ? label("当前 Codex 登录未匹配到已保存的账号。", "No saved account matches the current Codex sign-in.")
      : "";
    return { supported: state.value?.supported, currentId: state.value?.currentId,
      busy, pending: pending.value, message, error: Boolean(error.value), retryLogin: retryLogin.value };
  });

  async function refreshDesktop(keepError = false) {
    if (!enabled.value || pending.value || lifetime.signal.aborted) return;
    clearTimeout(timer);
    reading?.abort();
    const controller = reading = new AbortController();
    if (!keepError) {
      error.value = "";
      targetName.value = "";
      retryLogin.value = undefined;
    }
    try {
      const result = await requestApiModel<DesktopAccount>(path, {
        cache: "no-store", signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      });
      if (controller.signal.aborted) return;
      state.value = result;
      if (error.value === "MODEL_SERVICE_CODEX_DESKTOP_BUSY") {
        error.value = "";
        targetName.value = "";
      }
      if (result.busy) timer = setTimeout(() => refreshDesktop(true), 2500);
    } catch {
      if (controller.signal.aborted) return;
      state.value = undefined;
      error.value ||= "MODEL_SERVICE_CODEX_DESKTOP_UNAVAILABLE";
    }
  }

  async function switchDesktop(account: QuotaAccount) {
    const before = state.value;
    const id = account.id;
    if (!desktop.value || desktop.value.busy || !before?.supported || !id || before.currentId === id || account.authorizationRequired) return;
    const name = account.username || label("账号 ", "Account ") + account.number;
    const confirmed = await confirmDialog({
      title: label("切换 Codex 账号？", "Switch Codex account?"),
      message: label(`即将切换到 ${name}。\n本机 Codex 将退出并自动重启，进行中的任务可能会中断。`,
        `Codex will quit on this computer, switch to ${name}, then restart automatically.\nRunning tasks may be interrupted.`),
      confirmText: label("切换并重启", "Switch and restart"),
    });
    if (!confirmed || lifetime.signal.aborted || !enabled.value || before !== state.value) return;
    reading?.abort();
    pending.value = id;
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
        body: JSON.stringify({ id, expectedCurrentId: before.currentId, confirmRestart: true }),
      });
      if (result.currentId !== id || result.busy) throw Error(uncertain);
      state.value = result;
    } catch (cause) {
      // A disconnected client may have missed the restart receipt. Re-read, never replay.
      state.value = undefined;
      error.value = cause instanceof Error ? cause.message : uncertain;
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
      reading?.abort();
      clearTimeout(timer);
      state.value = undefined;
    });
  }, { immediate: true });
  onScopeDispose(() => lifetime.abort());
  return { desktop, refreshDesktop, switchDesktop };
}

export type DesktopAccountView = ReturnType<typeof useCodexDesktopAccount>["desktop"]["value"];
