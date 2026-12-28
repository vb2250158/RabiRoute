import { computed, onScopeDispose, ref, type Ref } from "vue";
import { requestApiModel } from "./apiModelCatalog";
import { accountStatus, codexProxyMessage, codexQuotaWindows, type QuotaAccount } from "./modelQuotaPresentation";
import { subscriptionWriteOptions, type Roster } from "./subscriptionRoster";
import { confirmDialog } from "./ui/confirmDialog";

const path = "/api/model-services/codex-desktop-auto-switch";
const repairPath = "/api/agent-adapters/codex-desktop-repair";
type RepairOffer = { id: string; restartRequired: boolean; version: string };
export type AutoSwitchRule = {
  identity: Roster["identity"];
  revision: string;
  currentId: string | null;
  currentRevision: string | null;
  supported: boolean;
  enabled: boolean;
  sourceId: string | null;
  targetId: string | null;
  targetIds: string[];
  order: string[];
  resume: boolean;
  thresholdPercent?: number;
  recoveryReady?: boolean;
  status: "off" | "watching" | "checking" | "waiting" | "target_unavailable" | "source_changed" |
    "switching" | "switched" | "unconfirmed" | "failed";
  checkedAt: number | null;
  remainingPercent: number | null;
  lastEventAt: number | null;
  resumed?: number;
  pending?: number;
};

type Label = (zh: string, en: string) => string;

export function completedSource(before: AutoSwitchRule | undefined, after: AutoSwitchRule) {
  return before?.enabled && before.sourceId && before.sourceId === after.sourceId &&
    before.identity.managerInstanceId === after.identity.managerInstanceId &&
    before.identity.applicationGenerationId === after.identity.applicationGenerationId &&
    !after.enabled && after.status === "switched" && after.targetId && after.currentId === after.targetId &&
    after.targetId !== before.sourceId && before.targetIds.includes(after.targetId) ? before.sourceId : null;
}

// Keep unlisted, deleted and duplicate records out of the update. Newly
// discovered accounts join at the end, without opting into the switch.
export function orderedAccounts(accounts: readonly QuotaAccount[], order: readonly string[]) {
  const byId = new Map<string, QuotaAccount>();
  for (const account of accounts) if (account.id && !byId.has(account.id)) byId.set(account.id, account);
  return [...new Set([...order, ...byId.keys()])].flatMap(id => {
    const account = byId.get(id);
    return account ? [{ id, account }] : [];
  });
}

// Keep hidden matches in their original slots while a search filter is active.
export function moveAccount(order: string[], visible: string[], from: string, to: string) {
  const first = visible.indexOf(from), last = visible.indexOf(to);
  if (first === last || first < 0 || last < 0) return order;
  const ids = new Set(visible);
  const next = order.filter(id => ids.has(id));
  if (next.length !== visible.length || next.some((id, index) => id !== visible[index])) return order;
  next.splice(last, 0, ...next.splice(first, 1));
  let i = 0;
  return order.map(id => ids.has(id) ? next[i++] : id);
}

function validThreshold(value: number) {
  return Number.isInteger(value) && value >= 0 && value <= 99;
}

function valid(rule: AutoSwitchRule) {
  const value = (field: unknown) => typeof field === "string" && field.length > 0;
  return value(rule?.identity?.applicationGenerationId) && value(rule.identity.managerInstanceId) &&
    value(rule.revision) && typeof rule.supported === "boolean" &&
    (rule.currentId === null || value(rule.currentId)) && (rule.currentRevision === null || value(rule.currentRevision)) &&
    typeof rule.enabled === "boolean" && typeof rule.resume === "boolean" &&
    (rule.thresholdPercent === undefined || validThreshold(rule.thresholdPercent)) &&
    Array.isArray(rule.order) && rule.order.every(value) && Array.isArray(rule.targetIds) && rule.targetIds.every(value);
}

export function useCodexDesktopAutoSwitch(accounts: Ref<readonly QuotaAccount[]>, t: Label) {
  const rule = ref<AutoSwitchRule>();
  const selected = ref(new Set<string>());
  const order = ref<string[]>([]);
  const resume = ref(false);
  const thresholdInput = ref("0");
  const thresholdPercent = computed(() => {
    const value = Number(thresholdInput.value);
    return /^\d+$/.test(thresholdInput.value) && validThreshold(value) ? value : null;
  });
  const loading = ref(false);
  const stale = ref(false);
  const repairing = ref(false);
  const saving = ref<"enable" | "disable">();
  const error = ref("");
  const lifetime = new AbortController();
  let reading: AbortController | undefined;
  onScopeDispose(() => { lifetime.abort(); reading?.abort(); });

  const rows = computed(() => orderedAccounts(accounts.value, order.value).map(({ account, id }, index) => {
    const current = id === rule.value?.currentId;
    const status = accountStatus(account, true);
    const remaining = status === "empty" || status === "remaining"
      ? Math.min(...codexQuotaWindows(account).map(window => window.remainingPercent)) : null;
    const low = remaining !== null && remaining <= (thresholdPercent.value ?? rule.value?.thresholdPercent ?? 0);
    const name = account.username || t("账号 ", "Account ") + account.number;
    return { account, name, id, current, status, rank: index + 1, remaining, low,
      eligible: !current && status !== "auth" && !account.desktopLoginRequired && !low };
  }));
  const targetIds = computed(() => rows.value.filter(row => row.eligible && selected.value.has(row.id)).map(row => row.id));
  const source = computed(() => rows.value.find(row => row.current));
  const mayRestart = computed(() => {
    const threshold = thresholdPercent.value, state = rule.value;
    if (threshold === null || !source.value || !state?.supported) return false;
    if (source.value.remaining !== null && source.value.remaining <= threshold) return true;
    return state.sourceId === source.value.id && state.enabled && !!state.checkedAt &&
      state.remainingPercent != null && state.remainingPercent >= 0 && state.remainingPercent <= threshold;
  });
  const canSaveOrder = computed(() => !!rule.value && rule.value.status !== "switching" &&
    thresholdPercent.value !== null && !loading.value && !saving.value && !repairing.value && !stale.value);
  const canEnable = computed(() => !!(canSaveOrder.value && rule.value?.supported &&
    rule.value.currentRevision && source.value && targetIds.value.length));

  function apply(value: AutoSwitchRule, preserveDraft = false) {
    if (!valid(value)) throw Error("INVALID_RESPONSE");
    const before = preserveDraft && rule.value;
    // Refreshing a connection must not undo edits. Unedited fields follow the
    // service, and changing Managers always clears the previous Manager's draft.
    const keep = before && before.identity.applicationGenerationId === value.identity.applicationGenerationId &&
      before.identity.managerInstanceId === value.identity.managerInstanceId;
    if (!keep || JSON.stringify(order.value) === JSON.stringify(before.order)) order.value = [...value.order];
    if (!keep || resume.value === before.resume) resume.value = value.resume;
    if (!keep || thresholdPercent.value === (before.thresholdPercent ?? 0)) {
      thresholdInput.value = String(value.thresholdPercent ?? 0);
    }
    if (!keep || (selected.value.size === before.targetIds.length && before.targetIds.every(id => selected.value.has(id)))) {
      selected.value = new Set(value.targetIds);
    }
    rule.value = value;
    stale.value = false;
  }

  function failure(cause: unknown) {
    const code = cause instanceof Error ? cause.message : "";
    const proxy = codexProxyMessage(code, t);
    if (proxy) return proxy;
    const status = (cause as { status?: number })?.status;
    if (status === 404) return t("请更新账号服务以使用自动切换。", "Update the account service to use automatic switching.");
    if (status === 403) return t("当前连接没有管理账号的权限。", "This connection cannot manage accounts.");
    if (code === "MODEL_SERVICE_CODEX_DESKTOP_BUSY") return t("Codex 正在切换账号，请稍后再试。", "An account switch is in progress. Try again later.");
    if (status === 409) return t("登录或设置已变化，请重新核对。", "The sign-in or settings changed. Check them again.");
    if (status === 400) return t("请检查阈值、目标账号和排序。", "Check the threshold, accounts and priority order.");
    return t("暂时无法读取自动切换设置。", "Cannot read automatic switching settings right now.");
  }

  const read = (signal: AbortSignal) => requestApiModel<AutoSwitchRule>(path, {
    cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  async function refresh(preserveDraft = false) {
    if (lifetime.signal.aborted || saving.value || repairing.value) return;
    reading?.abort();
    const request = reading = new AbortController();
    loading.value = true;
    error.value = "";
    // A fresh dialog must never display the discarded draft while waiting
    // for its own read, even when the last dialog was refreshing on close.
    if (!preserveDraft && rule.value) apply(rule.value);
    try {
      const value = await read(request.signal);
      if (!request.signal.aborted) apply(value, preserveDraft);
    } catch (cause) {
      if (request.signal.aborted) return;
      if (!preserveDraft) rule.value = undefined;
      stale.value = true;
      error.value = failure(cause);
    } finally {
      if (!request.signal.aborted) loading.value = false;
    }
  }

  // Use the same local, single-offer API as CodexDesktopRepairGuide. The
  // settings panel must never solicit or approve an installation on mount.
  async function repair(active: () => boolean) {
    const { signal } = lifetime;
    const allowed = () => !signal.aborted && active() && resume.value && rule.value?.recoveryReady === false;
    if (!canSaveOrder.value || !allowed()) return false;
    repairing.value = true;
    let requested = false;
    try {
      const accepted = await confirmDialog({
        title: t("修复 Codex 直连", "Repair Codex connection"),
        message: t("安装 RabiRoute 直连补丁需要立即重启 Codex，正在运行的任务会中断。请先保存工作，然后在本机窗口确认安装。",
          "Installing the RabiRoute connection patch will restart Codex now and interrupt running tasks. Save your work, then confirm in the local window."),
        confirmText: t("安装并重启 Codex", "Install and restart Codex"), tone: "danger",
      });
      if (!accepted || !allowed()) return false;
      const offer = await requestApiModel<RepairOffer | null>(repairPath, {
        cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(26_000)]),
      });
      if (!allowed()) return false;
      if (offer?.id && offer.version && typeof offer.restartRequired === "boolean") {
        requested = true;
        await requestApiModel(repairPath, {
          method: "POST", cache: "no-store", headers: { "content-type": "application/json" },
          signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
          body: JSON.stringify({ id: offer.id, install: true, restart: offer.restartRequired }),
        });
      }
    } catch { /* A lost receipt calls for a status check, never a repeated restart. */ }
    finally { repairing.value = false; }
    if (signal.aborted) return false;
    await refresh(true);
    if (!error.value && rule.value?.recoveryReady !== true) {
      error.value = requested
        ? t("直连尚未确认，请核对本机安装结果。", "Connection unconfirmed. Check the local installation.")
        : t("当前无法安装直连补丁，请从本机检查 Codex。", "The connection patch is unavailable. Check Codex on this computer.");
    }
    return requested;
  }

  async function save(enabled: boolean) {
    const before = rule.value;
    if (!before || lifetime.signal.aborted || !canSaveOrder.value || (enabled && !canEnable.value)) return false;
    const body = {
      enabled, targetIds: targetIds.value, order: rows.value.map(row => row.id), resume: resume.value,
      thresholdPercent: thresholdPercent.value,
      expectedRevision: before.revision, expectedCurrentId: before.currentId,
      expectedCurrentRevision: before.currentRevision, confirmRestart: enabled,
    };
    saving.value = enabled ? "enable" : "disable";
    error.value = "";
    const { signal } = lifetime;
    try {
      let result: AutoSwitchRule;
      try {
        result = await requestApiModel<AutoSwitchRule>(path, subscriptionWriteOptions(before.identity, signal, body));
      } catch (cause) {
        if (signal.aborted) return false;
        const status = (cause as { status?: number })?.status;
        if (status && status < 500) {
          if (status === 409) apply(await read(signal));
          error.value = failure(cause);
          return false;
        }
        // A dropped response must never arm the rule a second time.
        result = await read(signal);
      }
      if (signal.aborted) return false;
      apply(result);
      if (result.identity.applicationGenerationId !== before.identity.applicationGenerationId ||
          result.identity.managerInstanceId !== before.identity.managerInstanceId ||
          result.enabled !== body.enabled || (enabled && result.sourceId !== before.currentId) ||
          (result.thresholdPercent ?? 0) !== body.thresholdPercent ||
          result.resume !== body.resume || JSON.stringify(result.order) !== JSON.stringify(body.order) ||
          JSON.stringify(result.targetIds) !== JSON.stringify(body.targetIds)) {
        error.value = t("设置结果与预期不一致，请核对最新状态。", "The settings changed. Check the latest status.");
        return false;
      }
      return true;
    } catch {
      rule.value = undefined;
      error.value = t("保存结果待确认，请重新读取。", "Save unconfirmed. Read the settings again.");
      return false;
    } finally {
      saving.value = undefined;
    }
  }
  return { rule, order, selected, resume, rows, source, targetIds, canEnable, canSaveOrder,
    thresholdInput, thresholdPercent, mayRestart,
    loading, saving, repairing, error, refresh, save, repair };
}
