import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { setTimeout as delay } from "node:timers/promises";
import { loadReceipt, openManager, readNodes, restoreTerminals, saveReceipt } from "./update-lan-agent-nodes.mjs";

function recordingCaller(values, env) {
  if (values["agent-type"] !== undefined || values.id !== undefined) {
    const agentType = values["agent-type"]?.trim();
    const id = values.id?.trim();
    if (!agentType || !id) throw new Error("Specify both --agent-type and --id for the current task.");
    return { agentType, id };
  }
  const id = env.CODEX_SHELL && env.CODEX_THREAD_ID?.trim();
  return id ? { agentType: "codex", id } : undefined;
}

export async function restoreNodes(args, { open = openManager, env = process.env } = {}) {
  const { values, positionals } = parseArgs({ args, allowPositionals: true,
    options: { "agent-type": { type: "string" }, id: { type: "string" } } });
  const caller = recordingCaller(values, env);
  const [arg, waitArg] = positionals;
  const waitSeconds = waitArg === undefined ? 0 : Number(waitArg);
  if (!arg || positionals.length > 2 || !Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 900) {
    throw new Error("Usage: node scripts/restore-lan-agent-nodes.mjs <receipt.json> [wait-seconds: 0–900] [--agent-type <type> --id <session>]");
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
      manager ??= await open(receipt.managerGuid);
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
      // A shared receipt also lists nodes that have this release selected but were never targeted.
      if (!node.state && !node.requestedAt && !node.probeId && !node.terminals.length) continue;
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
            if (!caller) throw new Error("Recording check needs the current task. Retry with --agent-type and --id.");
            await api("/api/lan-agent/instances/" + encodeURIComponent(node.nodeId) + "/computer",
              { action: "recording.cache.status", intent: "检查远端连接器升级后的录像接口", ...caller });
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
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await restoreNodes(process.argv.slice(2));
}
