import fs from "node:fs";
import path from "node:path";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { getTimeoutMs } from "@rabiroute/host-api/shared/timeoutSettings";
import { atomicWriteFileSync } from "@rabiroute/host-api/shared/filePersistence";
import { runHookInstallation } from "@rabiroute/host-api/agentAdapters/hookInstallationShared";
import { metadataCommand } from "./codexSetupInspection.js";
import { codexSkillDirectory } from "./codexSkillInstallation.js";
const execute = promisify(execFile);

const marketplaceName = "rabiroute-local";
const pluginName = "rabi-codex-context";
const pluginId = `${pluginName}@${marketplaceName}`;
const repository = "https://github.com/vb2250158/RabiRoute";
const marketplaceFile = path.join(".agents", "plugins", "marketplace.json");
type RunCodex = (args: string[]) => Promise<string>;
type MarketplaceEntry = { name?: string; source?: { source?: string; path?: string } };
type Marketplace = { name?: string; plugins?: MarketplaceEntry[] };

function readHookSource(root: string) {
  const marketplace: Marketplace = JSON.parse(fs.readFileSync(path.join(root, marketplaceFile), "utf8"));
  const entries = marketplace.name === marketplaceName ? marketplace.plugins?.filter(entry => entry.name === pluginName) : undefined;
  const entry = entries?.length === 1 ? entries[0] : undefined;
  if (entry?.source?.source !== "local" || typeof entry.source.path !== "string") throw new Error("Codex Hook 市场清单缺少有效的 RabiRoute 插件。");
  const directory = fs.realpathSync.native(path.resolve(root, entry.source.path));
  const relative = path.relative(fs.realpathSync.native(root), directory);
  if (!relative || path.isAbsolute(relative) || relative === ".." || relative.startsWith(`..${path.sep}`)) {
    throw new Error("Codex Hook 插件路径超出市场目录。");
  }
  const plugin = JSON.parse(fs.readFileSync(path.join(directory, ".codex-plugin", "plugin.json"), "utf8"));
  if (plugin.name !== pluginName || plugin.repository !== repository || typeof plugin.version !== "string" || !plugin.version) {
    throw new Error("Codex Hook 插件清单无法确认身份或版本。");
  }
  return { marketplace, entry, directory, version: plugin.version as string };
}

function publishBundledHook(bundleRoot: string, marketplaceRoot: string): string {
  const source = readHookSource(bundleRoot);
  // A new snapshot must be complete before the stable marketplace references it.
  const entries = fs.readdirSync(source.directory, { withFileTypes: true, recursive: true });
  if (entries.some(entry => !entry.isFile() && !entry.isDirectory())) throw new Error("Codex Hook 安装包包含不受支持的文件类型。");
  const files = entries
    .filter(entry => entry.isFile())
    .map(entry => path.relative(source.directory, path.join(entry.parentPath, entry.name)))
    .sort();
  const hash = createHash("sha256");
  for (const file of files) {
    const bytes = fs.readFileSync(path.join(source.directory, file));
    hash.update(JSON.stringify([file, bytes.length])).update(bytes);
  }
  const snapshots = path.join(marketplaceRoot, "plugins");
  const snapshot = path.join(snapshots, hash.digest("hex"));
  fs.mkdirSync(snapshots, { recursive: true });
  if (!fs.existsSync(snapshot)) {
    const staging = fs.mkdtempSync(path.join(snapshots, ".staging-"));
    try {
      fs.cpSync(source.directory, staging, { recursive: true });
      fs.renameSync(staging, snapshot);
    } finally {
      fs.rmSync(staging, { recursive: true, force: true });
    }
  }
  const manifest = path.join(marketplaceRoot, marketplaceFile);
  fs.mkdirSync(path.dirname(manifest), { recursive: true });
  atomicWriteFileSync(manifest, `${JSON.stringify({
    ...source.marketplace, plugins: [{ ...source.entry, source: {
      ...source.entry.source, path: `./${path.relative(marketplaceRoot, snapshot).split(path.sep).join("/")}`
    } }]
  }, null, 2)}\n`);
  return source.version;
}

async function registeredMarketplace(invoke: RunCodex): Promise<string | undefined> {
  let entries: unknown;
  try {
    entries = JSON.parse(await invoke(["plugin", "marketplace", "list", "--json"])).marketplaces;
  } catch (cause) {
    // Codex's add can silently replace a same-name source that is temporarily unavailable.
    throw new Error("无法读取 Codex 的市场登记，请在 Codex 中检查本地市场来源。", { cause });
  }
  if (!Array.isArray(entries)) throw new Error("无法读取 Codex 的本地市场登记。");
  const matches = entries.filter(entry => entry.name === marketplaceName);
  if (matches.length === 0) return undefined;
  if (matches.length > 1 || typeof matches[0].root !== "string" || !path.isAbsolute(matches[0].root)) {
    throw new Error("Codex 的 rabiroute-local 市场来源不明确，请在 Codex 中查看市场登记。");
  }
  return fs.realpathSync.native(matches[0].root);
}

function isManagedVersionSource(root: string, stateRoot: string): boolean {
  const versions = path.join(fs.realpathSync.native(stateRoot), "versions");
  const [release, dist, hooks, variant, extra] = path.relative(versions, root).split(path.sep);
  return /^\d+\.\d+\.\d+(?:-[a-z0-9.-]+)?-[a-f0-9]{12}$/i.test(release) && dist === "dist" && hooks === "agent-hooks" &&
    (!variant || variant === "codex-mcp") && !extra;
}

function supportsMcpHooks(output: string) {
  // First verified Desktop binary supporting the mcp_tool Hook schema.
  const match = /^codex-cli (\d+)\.(\d+)\.(\d+)(?:-alpha\.(\d+))?$/.exec(output.trim());
  if (!match) return false;
  const [, major, minor, patch, alpha] = match.map(Number);
  return major > 0 || minor > 178 || (minor === 178 && (patch > 0 || !match[4] || alpha >= 5));
}

async function selectBundle(packageRoot: string, run?: RunCodex) {
  const command = path.join(packageRoot, "dist", "agent-hooks");
  const mcp = path.join(command, "codex-mcp");
  const invokeWith = (exe: string, ...prefix: string[]): RunCodex => async args =>
    (await execute(exe, [...prefix, ...args], {
      cwd: packageRoot, windowsHide: true, env: { ...process.env, CODEX_HOME: path.dirname(codexSkillDirectory()) },
      timeout: getTimeoutMs("backend.agentAdapters.hookInstallation.updateAgentHooks.execute.timeout", 60_000), maxBuffer: 1024 * 1024
    })).stdout;
  // Use the same verified Desktop executable to probe and install. The bundled
  // CLI may be older and silently omit MCP handlers from its inventory.
  if ((process.platform === "win32" || run) && fs.existsSync(path.join(mcp, marketplaceFile))) {
    try {
      const desktop = run ?? invokeWith(await metadataCommand());
      if (supportsMcpHooks(await desktop(["--version"]))) return { built: mcp, invoke: desktop };
    } catch { /* No verified capable Desktop. Keep the portable command path. */ }
  }
  const cli = path.join(packageRoot, "node_modules", "@openai", "codex", "bin", "codex.js");
  if (!run && !fs.existsSync(cli)) throw new Error("当前 RabiRoute 安装包缺少 Codex CLI，无法更新 Hook。");
  return { built: command, invoke: run ?? invokeWith(process.execPath, cli) };
}

function isNewer(candidate: string, installed: string) {
  if (![candidate, installed].every(value => /^\d+\.\d+\.\d+$/.test(value))) return false;
  const current = installed.split(".").map(Number);
  const difference = candidate.split(".").map((value, i) => Number(value) - current[i]).find(value => value !== 0);
  return difference !== undefined && difference > 0;
}

async function registerMarketplace(invoke: RunCodex, root: string, previous?: string): Promise<void> {
  if (previous) {
    if (await registeredMarketplace(invoke) !== previous) throw new Error("Codex 的 RabiRoute Hook 市场来源刚刚变化，请重新检查。");
    try {
      await invoke(["plugin", "marketplace", "remove", marketplaceName]);
    } catch (cause) {
      const current = await registeredMarketplace(invoke);
      if (current) throw new Error("无法迁移 Codex 的旧版 RabiRoute Hook 市场，请检查当前市场登记。", { cause });
    }
  }
  try {
    await invoke(["plugin", "marketplace", "add", root]);
  } catch (cause) {
    if (previous) {
      const current = await registeredMarketplace(invoke);
      if (current && path.relative(root, current) === "") return;
      if (!current) {
        try {
          await invoke(["plugin", "marketplace", "add", previous]);
        } catch {
          // The CLI can time out after writing the registration.
        }
      }
      if (current === previous || (!current && await registeredMarketplace(invoke) === previous)) {
        throw new Error("Codex Hook 市场切换失败，已恢复旧来源。", { cause });
      }
      throw new Error("Codex Hook 市场切换失败，旧来源恢复未确认，请在 Codex 中检查市场登记。", { cause });
    }
    throw new Error("Codex 无法登记 RabiRoute Hook 市场，请检查 rabiroute-local 是否已登记到其他来源。", { cause });
  }
}

export function updateHooks(
  { packageRoot, stateRoot, inspect }: { packageRoot: string; stateRoot: string; inspect?: () => Promise<{ hooks: { state: string; reason?: string; version?: string } }> },
  run?: RunCodex
): Promise<{ message: string }> {
  return runHookInstallation(stateRoot, "codex", async () => {
    const hooks = (await inspect?.())?.hooks;
    const retained = { message: "已保留 Codex 当前的 Rabi Hook 安装。" };
    if (hooks) {
      if (hooks.state === "ready" && !hooks.version) return retained;
      if (hooks.state === "approval_required") return { message: "请在 Codex /hooks 审阅 Rabi Hook，现有插件已保留。" };
      if (hooks.reason === "disabled") return { message: "请在 Codex /hooks 核对已关闭的 Rabi Hook，现有设置已保留。" };
      if (hooks.state !== "missing" && hooks.state !== "ready") throw new Error("未确认 Codex Hook 注册和信任状态，已保留原插件。请在 /hooks 检查。");
    }
    const { built, invoke } = await selectBundle(packageRoot, run);
    if (hooks?.version && !isNewer(readHookSource(built).version, hooks.version)) return retained;
    const current = await registeredMarketplace(invoke);
    const stablePath = path.join(fs.realpathSync.native(stateRoot), "data", "codex-hook-marketplace");
    const marketplaceRoot = fs.existsSync(stablePath) ? fs.realpathSync.native(stablePath) : stablePath;
    // The repository marketplace contains portable source. Only migrate our
    // own checkout when the matching built package contains the Windows entry.
    const command = path.join(packageRoot, "dist", "agent-hooks");
    const localBundle = current && process.platform === "win32" && current === fs.realpathSync.native(packageRoot)
      && fs.existsSync(path.join(command, "plugins", pluginName, "scripts", "rabi-hook.exe"))
      && readHookSource(current).version === readHookSource(command).version;
    const managed = current && (localBundle || isManagedVersionSource(current, stateRoot));
    if (managed) {
      const { marketplace } = readHookSource(current);
      if (marketplace.plugins?.length !== 1) throw new Error("旧 RabiRoute Hook 市场包含其他插件，无法自动迁移。");
    }
    const stable = current && path.relative(path.resolve(marketplaceRoot), current) === "";
    if (hooks?.state === "ready" && !managed && !stable) return retained;
    let version: string;
    if (current && !managed && !stable) {
      try {
        version = readHookSource(current).version;
      } catch (cause) {
        throw new Error("rabiroute-local 已登记到无法验证的来源，请在 Codex 中核对该市场。", { cause });
      }
    } else {
      if (current) {
        const source = readHookSource(current);
        if (source.marketplace.plugins?.length !== 1 || isNewer(source.version, readHookSource(built).version)) return retained;
      }
      version = publishBundledHook(built, marketplaceRoot);
      if (!current || managed) await registerMarketplace(invoke, fs.realpathSync.native(marketplaceRoot), current);
    }
    let receipt: { pluginId?: string; version?: string };
    try {
      receipt = JSON.parse(await invoke(["plugin", "add", pluginId, "--json"]));
    } catch (cause) {
      throw new Error("Codex 未确认 Hook 插件安装结果，请在 Codex 插件中检查 Rabi Codex Context。", { cause });
    }
    if (receipt?.pluginId !== pluginId || receipt.version !== version) {
      throw new Error("Codex 返回的 Hook 插件版本与来源不一致，请在 Codex 插件中检查 Rabi Codex Context。");
    }
    return { message: "已安装 Codex Hook " + version + "。请在 Codex /hooks 中审阅五项事件的信任状态。" };
  });
}
