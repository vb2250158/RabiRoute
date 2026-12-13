// 从所有 agent-adapter.json 生成端能力兜底快照。
//
// 单一数据源是每个端自己的 manifest；这个脚本把它编译成 TS 常量，供无插件上下文时
// （纯函数调用、测试）使用。手写兜底表会漏端、会漂移——本项目不为任何特定端开后门。
//
// 用法：
//   node scripts/generate-agent-capability-defaults.mjs          写文件
//   node scripts/generate-agent-capability-defaults.mjs --check  只校验是否最新（CI 用）
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const pluginsRoot = path.join(root, "src/plugins");
const output = path.join(root, "src/shared/generatedAgentCapabilities.ts");

/** 按 json.type 索引所有 agent 端的声明。目录名与 type 不一一对应，所以按内容取。 */
function collect() {
  const adapters = [];
  for (const entry of fs.readdirSync(pluginsRoot, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith("io.rabiroute.agent.")) continue;
    const file = path.join(pluginsRoot, entry.name, "agent-adapter.json");
    if (!fs.existsSync(file)) continue;
    const json = JSON.parse(fs.readFileSync(file, "utf8"));
    if (typeof json.type !== "string") continue;
    adapters.push({
      type: json.type,
      label: typeof json.manifest?.label === "string" ? json.manifest.label : json.type,
      turnDelivery: json.manifest?.capabilities?.turnDelivery ?? json.turnDelivery,
      executionControls: json.manifest?.capabilities?.executionControls ?? json.executionControls,
    });
  }
  return adapters.sort((a, b) => a.type.localeCompare(b.type));
}

function normalizeDelivery(value) {
  if (!value || typeof value !== "object") return null;
  const insert = value.insert === true;
  const queue = value.queue === true;
  if (!insert && !queue) return null;
  const out = { insert, queue };
  if (typeof value.field === "string" && value.field.trim()) out.field = value.field.trim();
  if (typeof value.fallbackMode === "string" && value.fallbackMode.trim()) out.fallbackMode = value.fallbackMode.trim();
  return out;
}

function normalizeControls(value) {
  if (!value || typeof value !== "object") return null;
  const connectionFields = Array.isArray(value.connectionFields)
    ? value.connectionFields.filter(field => typeof field === "string" && field.trim())
    : [];
  const controls = {
    modelControls: value.modelControls === true,
    inheritsRouteDefaults: value.inheritsRouteDefaults === true,
    selfManagedRuntime: value.selfManagedRuntime === true,
    connectionFields,
  };
  if (!controls.modelControls && !controls.inheritsRouteDefaults && !controls.selfManagedRuntime
    && connectionFields.length === 0) return null;
  return controls;
}

function render(adapters) {
  const delivery = {};
  const controls = {};
  const labels = {};
  for (const adapter of adapters) {
    labels[adapter.type] = adapter.label;
    const d = normalizeDelivery(adapter.turnDelivery);
    if (d) delivery[adapter.type] = d;
    const c = normalizeControls(adapter.executionControls);
    if (c) controls[adapter.type] = c;
  }
  const json = value => JSON.stringify(value, null, 2).replace(/"/g, '"');
  return `// 此文件由 scripts/generate-agent-capability-defaults.mjs 自动生成，不要手改。
// 单一数据源：各端 src/plugins/io.rabiroute.agent.*/agent-adapter.json 的
// capabilities.turnDelivery 与 capabilities.executionControls。
// 改了任何一端的能力声明，请重新运行生成脚本；--check 会在 CI 里拦下未同步的情况。

export type GeneratedDeliveryDefault = {
  readonly insert: boolean;
  readonly queue: boolean;
  readonly field?: string;
  readonly fallbackMode?: string;
};

export type GeneratedExecutionControls = {
  readonly modelControls: boolean;
  readonly inheritsRouteDefaults: boolean;
  readonly selfManagedRuntime: boolean;
  readonly connectionFields: readonly string[];
};

/** 端展示名，供错误消息使用。 */
export const AGENT_ADAPTER_LABELS: Readonly<Record<string, string>> = ${json(labels)};

/** 声明了 turnDelivery 的端，及其字段与兜底方式。 */
export const AGENT_DELIVERY_DEFAULTS: Readonly<Record<string, GeneratedDeliveryDefault>> = ${json(delivery)};

/** 声明了 executionControls 的端。 */
export const AGENT_EXECUTION_CONTROLS: Readonly<Record<string, GeneratedExecutionControls>> = ${json(controls)};
`;
}

const content = render(collect());
const current = fs.existsSync(output) ? fs.readFileSync(output, "utf8") : "";
const check = process.argv.includes("--check");

if (check) {
  if (current !== content) {
    console.error("generatedAgentCapabilities.ts 与各端 manifest 不一致，请运行 node scripts/generate-agent-capability-defaults.mjs");
    process.exit(1);
  }
  console.log("Agent capability defaults are up to date.");
} else if (current === content) {
  console.log("Agent capability defaults unchanged.");
} else {
  fs.writeFileSync(output, content, "utf8");
  console.log(`Agent capability defaults written: ${path.relative(root, output)}`);
}
