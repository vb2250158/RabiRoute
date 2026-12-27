import { onScopeDispose, ref } from "vue";
import { requestApiModel } from "./apiModelCatalog";
import type { QuotaAccount } from "./modelQuotaPresentation";
import { loginPlatforms } from "./subscriptionPlatforms";
import { subscriptionWriteOptions, type Roster } from "./subscriptionRoster";
import { confirmDialog } from "./ui/confirmDialog";

const path = "/api/model-services/" + loginPlatforms.codex.accounts;
type NoticeType = "success" | "info" | "warning" | "error";

export function useCodexAccountRemoval(
  canRemove: (account: QuotaAccount) => boolean,
  removed: (id: string) => void,
  label: (zh: string, en: string) => string,
) {
  const removing = ref<string>();
  const removalNotice = ref<{ message: string; type: NoticeType }>();
  function notify(message: string, type: NoticeType = "success") {
    removalNotice.value = { message, type };
  }
  const controller = new AbortController();
  const { signal } = controller;
  onScopeDispose(() => controller.abort());
  const read = () => requestApiModel<Roster>(path, {
    cache: "no-store", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });

  async function remove(account: QuotaAccount) {
    const id = account.id;
    if (!id || removing.value || signal.aborted || !canRemove(account)) return;
    removing.value = id;
    removalNotice.value = undefined;
    let submitted = false;
    try {
      // Quota previews can be stale. Bind the confirmation to the live roster.
      const before = await read();
      if (signal.aborted || !canRemove(account)) return;
      if (!before.writable) {
        notify(label("此服务的账号列表为只读。", "Accounts on this service are read-only."), "warning");
        return;
      }
      const target = before.accounts.find(item => item.id === id);
      if (!target) {
        removed(id);
        notify(label("该账号已不在列表中。", "This account is no longer listed."), "info");
        return;
      }
      const name = target.username || account.username || label("账号 ", "Account ") + account.number;
      const confirmed = await confirmDialog({
        title: label("删除账号？", "Remove account?"),
        message: label(
          `${name}\n\n删除后，本机 RabiRoute 将停止使用该账号的模型。保留账号备注，不影响 Codex 桌面登录或 OpenAI 账号。`,
          `${name}\n\nRabiRoute will stop using this account’s models on this computer. Notes, the Codex desktop sign-in and the OpenAI account are unaffected.`,
        ),
        tone: "danger", confirmText: label("确认删除", "Remove account"),
      });
      if (!confirmed || signal.aborted || !canRemove(account)) return;
      submitted = true;
      let after: Roster;
      try {
        after = await requestApiModel<Roster>(path + "/" + encodeURIComponent(id),
          subscriptionWriteOptions(before.identity, signal, "DELETE"));
      } catch (cause) {
        // A lost receipt is not permission to repeat a destructive request.
        if (signal.aborted || (cause as { status?: number }).status === 403) throw cause;
        after = await read();
      }
      if (signal.aborted) return;
      if (after.identity.applicationGenerationId !== before.identity.applicationGenerationId ||
          after.identity.managerInstanceId !== before.identity.managerInstanceId ||
          after.accounts.some(item => item.id === id)) {
        notify(label("未确认删除，请刷新账号列表。", "Removal unconfirmed. Refresh the account list."), "warning");
        return;
      }
      removed(id);
      notify(label("已从 RabiRoute 删除 ", "Removed from RabiRoute · ") + name);
    } catch (cause) {
      if (signal.aborted) return;
      const denied = (cause as { status?: number }).status === 403;
      notify(denied ? label("当前连接没有管理账号的权限。", "This connection cannot manage accounts.")
        : submitted ? label("未确认删除，请刷新账号列表。", "Removal unconfirmed. Refresh the account list.")
        : label("无法读取账号列表，请重试。", "Could not read accounts. Try again."), "error");
    } finally {
      removing.value = undefined;
    }
  }

  return { removing, remove, removalNotice };
}
