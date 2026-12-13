import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import test from "node:test";

const pluginsRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

type Adapter = { type: string; dir: string; manifest: Record<string, unknown> };

function agents(): Adapter[] {
  const found: Adapter[] = [];
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("io.rabiroute.agent.")) continue;
    const file = path.join(pluginsRoot, entry.name, "agent-adapter.json");
    if (!fs.existsSync(file)) continue;
    const manifest = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (typeof manifest.type !== "string") continue;
    found.push({ type: manifest.type, dir: path.join(pluginsRoot, entry.name), manifest });
  }
  return found.sort((a, b) => a.type.localeCompare(b.type));
}

/** 端源码里是否真的在向上报运行状态。 */
function reportsState(dir: string): boolean {
  const texts: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (entry.name !== "node_modules") walk(full);
      } else if (/\.(ts|mjs|js)$/.test(entry.name) && !/\.test\./.test(entry.name)) {
        texts.push(fs.readFileSync(full, "utf8"));
      }
    }
  };
  if (fs.existsSync(path.join(dir, "src"))) walk(path.join(dir, "src"));
  for (const name of ["manager.mjs", "gateway.mjs"]) {
    const file = path.join(dir, name);
    if (fs.existsSync(file)) texts.push(fs.readFileSync(file, "utf8"));
  }
  return /reportAgentState|agentStateReport|["']state\.report["']/.test(texts.join("\n"));
}

test("声明 agentStateReporting 的端必须真的在上报状态", () => {
  const declared = agents().filter(agent => agent.manifest.agentStateReporting === true);
  assert.ok(declared.length > 0, "没有任何端声明 agentStateReporting");
  const missing = declared.filter(agent => !reportsState(agent.dir)).map(agent => agent.type);
  assert.deepEqual(missing, [], `声明了上报但源码里找不到上报调用：${missing.join(", ")}`);
});

test("源码在上报状态的端必须声明 agentStateReporting，否则界面会漏显示", () => {
  const undeclared = agents()
    .filter(agent => agent.manifest.agentStateReporting !== true && reportsState(agent.dir))
    .map(agent => agent.type);
  assert.deepEqual(undeclared, [], `在上报但没声明：${undeclared.join(", ")}`);
});
