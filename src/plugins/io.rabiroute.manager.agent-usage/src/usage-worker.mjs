import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { parentPort, workerData } from "node:worker_threads";
import { createUsageIndex } from "./usage-index.mjs";

let index;
const cacheDirectory = workerData?.cacheDirectory;
if (cacheDirectory) {
  try {
    await mkdir(cacheDirectory, { recursive: true });
    index = createUsageIndex({ filename: join(cacheDirectory, "usage-index-v1.sqlite") });
  } catch (error) {
    console.warn("Agent usage disk cache unavailable", error.code ?? error.name);
  }
}
index ??= createUsageIndex();
parentPort.on("message", async ({ key, range, refresh, preview }) => {
  try {
    if (preview) {
      const snapshot = await index.preview(range);
      if (snapshot) parentPort.postMessage({ key, snapshot, progress: true });
      return;
    }
    const snapshot = await index.query(range, Date.now(), partial => {
      parentPort.postMessage({ key, snapshot: partial, progress: true });
    }, refresh);
    parentPort.postMessage({ key, snapshot });
  } catch {
    if (!preview) parentPort.postMessage({ key, failed: true });
  }
});
parentPort.on("close", () => index.close());
