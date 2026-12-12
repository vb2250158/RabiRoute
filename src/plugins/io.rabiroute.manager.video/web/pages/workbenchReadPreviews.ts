import { previewAccessDenied, readPersistentPreview, readPreview, writePersistentPreview, writePreview } from "../../../../../ribiwebgui/src/readPreviewCache";

export const workbenchCanvasListKey = (projectId: string) => ["workbench", "canvases", projectId];

export function readWorkbenchPreview<T>(key: readonly string[]): T | undefined {
  return readPreview<T>(key) ?? readPersistentPreview<T>(key);
}

export function writeWorkbenchPreview(key: readonly string[], value: unknown) {
  writePreview(key, value);
  writePersistentPreview(key, value);
}

export type WorkbenchMediaModelOption = { value: string; title: string; service?: string; subtitle?: string; disabled?: boolean };

// ComputerModelPicker reads this session preview when a computer is selected.
const mediaKey = (label: string, deviceId: string) => ["model-options", label, deviceId];

export function restoreWorkbenchMediaPreview(label: string, deviceId: string) {
  const key = mediaKey(label, deviceId);
  const preview = readPersistentPreview<WorkbenchMediaModelOption[]>(key);
  if (preview && !readPreview<WorkbenchMediaModelOption[]>(key)) writePreview(key, preview);
}

export function cachedWorkbenchMediaTitle(label: string, deviceId: string, id?: string) {
  if (!id) return undefined;
  const key = mediaKey(label, deviceId);
  const rows = readPersistentPreview<WorkbenchMediaModelOption[]>(key) ?? readPreview<WorkbenchMediaModelOption[]>(key);
  return rows?.find(row => row.value === id)?.title;
}

export async function refreshWorkbenchMediaPreview(
  label: string, deviceId: string, signal: AbortSignal,
  load: (deviceId: string, signal: AbortSignal) => Promise<WorkbenchMediaModelOption[]>,
) {
  const key = mediaKey(label, deviceId);
  try {
    const rows = await load(deviceId, signal);
    signal.throwIfAborted();
    writePersistentPreview(key, rows.slice(0, 100).map(({ value, title, service }) => ({ value, title, service })));
    return rows;
  } catch (error) {
    if (!signal.aborted && previewAccessDenied((error as { status?: number } | null)?.status)) writeWorkbenchPreview(key, undefined);
    throw error;
  }
}
