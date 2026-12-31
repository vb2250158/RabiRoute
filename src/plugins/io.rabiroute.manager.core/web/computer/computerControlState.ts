import { writeField, stableComputerRows, type ComputerTarget } from "./computerControlPresentation";
export type ComputerSettingsSnapshot = { settings: Record<string, unknown>; etag: string; schema: Record<string, unknown>; [key: string]: unknown };
export type ComputerDraft = { saved: ComputerSettingsSnapshot; value: Record<string, unknown>; changes: Map<string, unknown>; saving: boolean; error: string; conflict: boolean; revision: number; readbackUnconfirmed?:boolean; application?:{revision:string;state:string;issue?:string;readbackIssue?:string} };
export type ComputerDirectorySnapshot = {computers:ComputerTarget[];latestVersion?:string;sourceErrors?:Array<{ownerDeviceId:string;message:string}>};
type ComputerDirectoryRead = (signal: AbortSignal) => Promise<ComputerTarget[] | ComputerDirectorySnapshot>;
export type ComputerControlViewState = { rows: ComputerTarget[]; latestVersion?: string; loading: boolean; error: string; accessDenied: boolean; drafts: Map<string, ComputerDraft> };
/** One ephemeral draft per stable computer. Refreshes never replace dirty fields. */
export function createComputerControlState(observe: (value: ComputerControlViewState) => ComputerControlViewState = value => value) {
  let disposed = false; let readSequence = 0; let controller: AbortController | undefined;
  const state = observe({ rows: [] as ComputerTarget[], loading: false, error: "", accessDenied: false, drafts: new Map<string, ComputerDraft>() });
  function retireIfDenied(error: unknown) {
    const status = (error as { status?: number } | undefined)?.status;
    if (status !== 401 && status !== 403) return false;
    state.accessDenied = true;
    state.rows = [];
    state.latestVersion = undefined;
    state.drafts.clear();
    return true;
  }
  return { state,
    async refresh(load: ComputerDirectoryRead, loadLocal?: ComputerDirectoryRead) {
      const sequence = ++readSequence; controller?.abort(); controller = new AbortController(); state.loading = true; state.error = "";
      const { signal } = controller;
      let fullApplied = false;
      let previewApplied = false;
      if (loadLocal && !state.accessDenied && !state.rows.length) {
        // Local rows can arrive first. Any current rows from the full read take precedence.
        void loadLocal(signal).then(result => {
          if (disposed || sequence !== readSequence || fullApplied) return;
          state.rows = Array.isArray(result) ? result : result.computers;
          state.latestVersion = Array.isArray(result) ? undefined : result.latestVersion;
          previewApplied = true;
        }).catch(error => {
          if (!disposed && sequence === readSequence && !fullApplied) retireIfDenied(error);
        });
      }
      try { const result = await load(signal); if (!disposed && sequence === readSequence) {
        fullApplied = true;
        const directory: ComputerDirectorySnapshot = Array.isArray(result) ? { computers: result } : result; const fresh = new Map(directory.computers.map(row=>[row.id,row]));
        state.latestVersion = directory.latestVersion;
        const errors = new Map((directory.sourceErrors || []).map(value=>[value.ownerDeviceId,value.message]));
        for (const previous of state.rows) if (!fresh.has(previous.id) && errors.has(previous.ownerDeviceId || "")) fresh.set(previous.id,{...previous,status:"unknown",issue:errors.get(previous.ownerDeviceId || "")});
        state.rows = stableComputerRows(state.rows,[...fresh.values()]);
        state.accessDenied = false;
      } }
      catch (error) {
        if (disposed || sequence !== readSequence) return;
        if (retireIfDenied(error)) {
          // A local preview may resolve after abort. Only a later full read can restore access.
          fullApplied = true;
          if (controller?.signal === signal) controller.abort();
          return;
        }
        state.error = error instanceof Error ? error.message : String(error);
        if (!previewApplied) {
          state.latestVersion = undefined;
          state.rows = state.rows.map(row => ({ ...row, status: "unknown", issue: state.error }));
        }
      }
      finally { if (!disposed && sequence === readSequence) state.loading = false; }
    },
    acceptSettings(id: string, snapshot: ComputerSettingsSnapshot) {
      if (disposed || state.accessDenied) return;
      const draft = state.drafts.get(id);
      if (draft) { draft.saved = snapshot; let value = structuredClone(snapshot.settings); for (const [path, change] of draft.changes) value = writeField(value, path.split("."), change); draft.value = value; }
      else state.drafts.set(id, { saved: snapshot, value: structuredClone(snapshot.settings), changes: new Map(), saving: false, error: "", conflict: false, revision: 0 });
    },
    async save(id: string, patch: Record<string, unknown>, send: (patch: Record<string, unknown>, etag: string) => Promise<ComputerSettingsSnapshot>) {
      const draft = state.drafts.get(id); if (!draft || draft.saving || disposed) return;
      const submitted = new Map(draft.changes); draft.saving = true; draft.error = ""; draft.conflict = false;
      try { const snapshot = await send(patch, draft.saved.etag); if (disposed) return; draft.saved = snapshot;
        if(typeof snapshot.execution === "string" || snapshot.readbackIssue) draft.application = {revision:String(snapshot.executionRevision || snapshot.revision || snapshot.etag),state:typeof snapshot.execution === "string" ? snapshot.execution : "unconfirmed",...(typeof snapshot.executionIssue === "string"?{issue:snapshot.executionIssue}:{}),...(typeof snapshot.readbackIssue === "string"?{readbackIssue:snapshot.readbackIssue}:{})};
        draft.readbackUnconfirmed=snapshot.readbackMismatch === true;
        if(!draft.readbackUnconfirmed)for (const [key, value] of submitted) if (Object.is(draft.changes.get(key), value)) draft.changes.delete(key);
        let value = structuredClone(snapshot.settings); for (const [path, change] of draft.changes) value = writeField(value, path.split("."), change); draft.value = value;
      } catch (error) { if (!disposed) { draft.error = error instanceof Error ? error.message : String(error); draft.conflict = (error as { status?: number })?.status === 412 || (error as { status?: number })?.status === 409; } }
      finally { if (!disposed) draft.saving = false; }
    },
    dispose() { disposed = true; ++readSequence; controller?.abort(); }
  };
}
