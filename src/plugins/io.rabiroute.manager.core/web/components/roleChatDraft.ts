import { onScopeDispose, shallowReactive, shallowRef, watch } from "vue";
import { browserUuid } from "../../../../../ribiwebgui/src/browserUuid";

type RoleChatApi = <T>(suffix: string, init: RequestInit) => Promise<T>;
export type RoleChatDraft = ReturnType<typeof createRoleChatDraft>;

export function createRoleChatDraft() {
  const state = shallowReactive({
    text: "", files: [] as File[], sending: false, error: "", unconfirmed: false, receipt: ""
  });
  const lifetime = new AbortController();
  let revision = 0;
  // Files are immutable within a retry. Removing one must release its File reference.
  let retry: { id: string; text: string } | undefined;

  function edit(text: string) {
    if (state.text === text) return;
    state.text = text;
    revision++;
  }

  function addFiles(files: FileList | File[]) {
    if (!files.length || state.files.length >= 8) return;
    state.files = [...state.files, ...Array.from(files)].slice(0, 8);
    retry = undefined;
  }

  function removeFile(index: number) {
    if (state.sending) return;
    state.files = state.files.filter((_, i) => i !== index);
    retry = undefined;
  }

  function discard() {
    lifetime.abort();
    retry = undefined;
    state.text = state.error = state.receipt = "";
    state.files = [];
    state.sending = state.unconfirmed = false;
  }

  async function send(api: RoleChatApi) {
    const { signal } = lifetime;
    const text = state.text.trim(), files = state.files, submitted = revision;
    if (signal.aborted || state.sending || (!text && !files.length)) return;
    state.sending = true;
    state.error = "";
    state.unconfirmed = false;
    try {
      // Compare on submit so an edit followed by undo still retries the original message.
      if (retry?.text !== text) retry = { id: `web-${browserUuid()}`, text };
      const message = retry;
      const attachments = [];
      for (const file of files) {
        const { id } = await api<{ id: string }>("/attachments", { method: "POST", signal,
          headers: { "Content-Type": "application/octet-stream" }, body: file });
        signal.throwIfAborted();
        attachments.push({ id, name: file.name,
          kind: file.type.startsWith("image/") ? "image" : file.type.startsWith("audio/") ? "voice" : "file" });
      }
      const result = await api<{ delivery: string }>("", { method: "POST", signal,
        headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ...message, attachments }) });
      signal.throwIfAborted();
      // The user can keep typing or paste more files while this role awaits its receipt.
      if (submitted === revision) state.text = "";
      if (files.length) state.files = state.files.slice(files.length);
      retry = undefined;
      state.unconfirmed = result.delivery === "unconfirmed";
      state.receipt = message.id;
    } catch (error) {
      if (!signal.aborted) state.error = error instanceof Error ? error.message : String(error);
    } finally {
      state.sending = false;
    }
  }

  return { key: Symbol("role-chat"), state, edit, addFiles, removeFile, send, discard };
}

/** The role catalog supplies keys that include the source device. No drafts survive this workspace. */
export function useRoleChatDrafts(
  roles: () => readonly { key: string }[],
  selectedKey: () => string | undefined,
  accountId: () => string | null | undefined
) {
  const drafts = new Map<string, RoleChatDraft>();
  const current = shallowRef<RoleChatDraft>();
  function select(key: string | undefined) {
    if (!key) { current.value = undefined; return; }
    if (!drafts.has(key)) drafts.set(key, createRoleChatDraft());
    current.value = drafts.get(key);
  }
  function clear() {
    for (const draft of drafts.values()) draft.discard();
    drafts.clear();
    current.value = undefined;
  }
  watch(selectedKey, select, { immediate: true });
  watch(() => roles().map(role => role.key), keys => {
    const retained = new Set(keys);
    for (const [key, draft] of drafts) {
      if (retained.has(key)) continue;
      draft.discard();
      drafts.delete(key);
    }
  });
  watch(accountId, (_, previous) => {
    // The first account snapshot may arrive while the user is already typing.
    if (previous === undefined) return;
    clear();
    select(selectedKey());
  }, { flush: "sync" });
  onScopeDispose(clear);
  return current;
}
