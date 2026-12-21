import fs from "node:fs/promises";
import path from "node:path";
import { atomicWriteFile } from "@rabiroute/host-api/shared/filePersistence";

type AgentWidget = "agent-overlay" | "agent-questions" | "agent-completion";
type Change = { enabled: boolean; clickAction?: "open" | "compose"; completedRetentionSeconds?: number };

export const validRetention = (value: unknown): value is number =>
  typeof value === "number" && Number.isSafeInteger(value) && value >= 0;

function missing(error: unknown): undefined {
  if ((error as NodeJS.ErrnoException)?.code !== "ENOENT") throw error;
  return undefined;
}

/** Serialize one widget's reads and writes without blocking other widgets or the Manager. */
export function agentWidgetPreferences(root: string, widget: AgentWidget) {
  const directory = path.join(root, "data", "desktop");
  const retention = path.join(directory, "agent-overlay-retention-seconds");
  const action = path.join(directory, widget + "-action");
  const disabled = path.join(directory, widget + ".disabled");
  const overlay = widget === "agent-overlay";
  const hasClickAction = overlay || widget === "agent-completion";
  let tail = Promise.resolve();

  return (change?: Change, signal?: AbortSignal) => {
    const assertCurrent = () => signal?.throwIfAborted();
    const task = tail.then(async () => {
      assertCurrent();
      if (change) {
        if (hasClickAction && change.clickAction !== undefined) {
          await atomicWriteFile(action, change.clickAction, { assertCurrent });
        }
        if (overlay && change.completedRetentionSeconds !== undefined) {
          await atomicWriteFile(retention, String(change.completedRetentionSeconds), { assertCurrent });
        }
        assertCurrent();
        if (change.enabled) await fs.rm(disabled, { force: true });
        else {
          await fs.mkdir(directory, { recursive: true });
          assertCurrent();
          await fs.writeFile(disabled, "", { flag: "a" });
        }
      }
      const [flag, click, stored] = await Promise.all([
        fs.stat(disabled).catch(missing),
        hasClickAction ? fs.readFile(action, "utf8").catch(missing) : undefined,
        overlay ? fs.readFile(retention, "utf8").catch(missing) : undefined
      ]);
      const seconds: unknown = stored === undefined ? 180 : JSON.parse(stored);
      if (!validRetention(seconds)) throw new Error("Invalid overlay retention.");
      return { enabled: !flag, ...(hasClickAction ? { clickAction: click?.trim() === "compose" ? "compose" : "open" } : {}),
        ...(overlay ? { completedRetentionSeconds: seconds } : {}) };
    });
    tail = task.then(() => {}, () => {});
    return task;
  };
}
