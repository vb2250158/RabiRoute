import { parentPort } from "node:worker_threads";
import { createUsageIndex } from "./usage-index.mjs";

const index = createUsageIndex();
parentPort.on("message", async ({ key, range }) => {
  try {
    const snapshot = await index.query(range, Date.now(), partial => {
      parentPort.postMessage({ key, snapshot: partial, progress: true });
    });
    parentPort.postMessage({ key, snapshot });
  } catch {
    parentPort.postMessage({ key, failed: true });
  }
});
parentPort.on("close", () => index.close());
