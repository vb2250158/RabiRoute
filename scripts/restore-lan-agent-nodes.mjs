import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { loadReceipt, openManager, readNodes, restoreTerminals, saveReceipt } from "./update-lan-agent-nodes.mjs";

const [arg, waitArg] = process.argv.slice(2);
const waitSeconds = waitArg === undefined ? 0 : Number(waitArg);
if (!arg || !Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 900) {
  throw new Error("Usage: node scripts/restore-lan-agent-nodes.mjs <receipt.json> [wait-seconds: 0–900]");
}

const filename = path.resolve(arg);
const receipt = loadReceipt(filename);
const save = () => saveReceipt(filename, receipt);
const deadline = Date.now() + waitSeconds * 1000;
let pending;
let manager;
do {
  pending = false;
  let live;
  try {
    manager ??= await openManager(receipt.managerGuid);
    live = await readNodes(manager.api);
  } catch (error) {
    manager = undefined;
    if (Date.now() >= deadline) throw error;
    pending = true;
    await delay(Math.min(5000, Math.max(0, deadline - Date.now())));
    continue;
  }
  const { api } = manager;
  for (const node of receipt.nodes) {
    const state = live.find(item => item.nodeId === node.nodeId);
    const previous = node.state;
    try {
      if (!state?.connected) {
        pending ||= Boolean(node.requestedAt);
      } else if (state.releaseDigest !== receipt.digest) {
        node.state = "selection-changed";
      } else if (state.version === receipt.version) {
        await restoreTerminals(api, node, save);
        delete node.requestedAt;
        if (node.platform.startsWith("win32") && node.state !== "recording-api-ready") {
          node.state = "connected-on-target";
          await api("/api/lan-agent/instances/" + encodeURIComponent(node.nodeId) + "/computer",
            { action: "recording.cache.status", intent: "检查远端连接器升级后的录像接口" });
          node.state = "recording-api-ready";
        } else if (!node.platform.startsWith("win32")) {
          node.state = "connected-on-target";
        }
        delete node.error;
      } else if (state.targetVersion === receipt.version && ["requested", "updating"].includes(state.updateState)) {
        node.state = state.updateState;
        pending = true;
      } else if (node.requestedAt) {
        const observed = Date.parse(state.lastUpdateAt);
        if (Number.isFinite(observed) && observed >= Date.parse(node.requestedAt) && state.updateState === "failed") {
          node.state = state.version === node.originalVersion ? "old-version-retained" : "update-failed";
          node.error = state.lastUpdateError;
          await restoreTerminals(api, node, save);
          delete node.requestedAt;
        } else {
          node.state = "request-result-unconfirmed";
          pending = true;
        }
      } else if (node.probeId || node.terminals.some(terminal => !terminal.restored)) {
        await restoreTerminals(api, node, save);
      }
    } catch (error) {
      node.error = error.message;
    }
    if (previous !== node.state) {
      process.stdout.write(JSON.stringify({ nodeId: node.nodeId, version: state?.version, state: node.state, error: node.error }) + "\n");
    }
  }
  save();
  if (pending && Date.now() < deadline) await delay(Math.min(5000, Math.max(0, deadline - Date.now())));
} while (pending && Date.now() < deadline);

process.stdout.write(JSON.stringify({ nodes: receipt.nodes.map(node => ({
  nodeId: node.nodeId, originalVersion: node.originalVersion, state: node.state, error: node.error,
  terminalsRestored: node.terminals.filter(terminal => terminal.restored).length
})) }) + "\n");
