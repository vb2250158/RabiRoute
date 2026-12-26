import { execFile, spawn } from "node:child_process";
import { watch } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createInterface } from "node:readline";
import { promisify } from "node:util";
import { resolveWorkBuddyDesktopEntry } from "../../../packages/desktop-voice-service/src/workbuddy-desktop-launcher.mjs";

const probe = promisify(execFile);
const modelId = /^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$/;
const copyEnvironment = /^(PATH|SYSTEMROOT|WINDIR|TEMP|TMP|TMPDIR|PATHEXT|USERPROFILE|HOME|APPDATA|LOCALAPPDATA|CODEX_HOME|CODEBUDDY_CONFIG_DIR|CODEBUDDY_API_KEY|OPENAI_API_KEY|HTTPS?_PROXY|NO_PROXY)$/i;
const networkEnvironment = /^(CODEBUDDY_API_KEY|OPENAI_API_KEY|HTTPS?_PROXY|NO_PROXY)$/i;
const desktopEnvironment = /^(APPDATA|COMSPEC|HOMEDRIVE|HOMEPATH|HOME|LOCALAPPDATA|PROGRAMDATA|PROGRAMFILES(?:\(X86\))?|SYSTEMDRIVE|SYSTEMROOT|TEMP|TMP|USERDOMAIN|USERNAME|USERPROFILE|WINDIR)$/i;
const catalogFreshMs = 5 * 60_000;
const catalogRetentionMs = 24 * 60 * 60_000;
const catalogRetryMs = 30_000;
const catalogCacheMaxBytes = 256 * 1024;
const catalogChangeDebounceMs = 300;
const workbuddyDefaultTextModel = "auto";

const providers = {
  workbuddy: { label: "WorkBuddy CLI", installUrl: "https://www.codebuddy.cn/docs/cli/installation", locate: findWorkBuddyCli },
  codex: { label: "Codex CLI", installUrl: "https://learn.chatgpt.com/docs/codex/cli", locate: findCodexCli },
};
const codexHome = () => process.env.CODEX_HOME || path.join(os.homedir(), ".codex");
const codexModelsFile = () => path.join(codexHome(), "models_cache.json");
const workbuddyNpmRoot = () => process.env.APPDATA && path.join(process.env.APPDATA, "npm", "node_modules", "@tencent-ai", "codebuddy-code");

export function cliImageModelId(provider, model) { return `cli:${provider}:${model}`; }

export function buildCliImageArgs(provider, model, cwd) {
  if (provider === "workbuddy") {
    return ["-p", "--output-format", "stream-json", "--port", "0", "--no-session-persistence",
      "--permission-mode", "dontAsk", "--allowedTools", "ImageGen", "--tools", "ImageGen",
      "--setting-sources", "none", "--settings", '{"disableAllHooks":true,"enabledPlugins":{}}',
      "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}',
      ...(model === "default" ? [] : ["--text-to-image-model", model])];
  }
  return ["exec", "--json", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--ignore-rules",
    "--sandbox", "read-only", "--disable", "shell_tool", "--disable", "plugins", "--disable", "hooks",
    "--disable", "multi_agent", "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
    "-c", "mcp_servers={}", "-c", "project_doc_max_bytes=0", "-c", 'shell_environment_policy.inherit="none"',
    "--cd", cwd, "-"];
}

export function workbuddyImageModels(product) {
  if (product?.productFeatures?.ImageGen !== true || !Array.isArray(product.models)) return [];
  return product.models.filter(row => typeof row?.id === "string" && modelId.test(row.id) &&
      !row.disabled && Array.isArray(row.tags) && row.tags.includes("text-to-image"))
    .map(row => ({ id: row.id, label: String(row.name || row.id).slice(0, 120) }));
}

async function discoverImageModels(id, command, options, help = "") {
  if (id === "workbuddy") {
    if (!help.includes("--text-to-image-model")) return [];
    const launcher = command.prefix[0];
    const roots = launcher ? [path.dirname(launcher), path.dirname(path.dirname(launcher))] : [path.dirname(command.executable)];
    for (const root of roots) {
      try {
        const file = path.join(root, "product.json");
        if ((await fs.stat(file)).size > 1024 * 1024) continue;
        return workbuddyImageModels(JSON.parse(await fs.readFile(file, "utf8")));
      } catch {}
    }
    // Installations that ship only an executable may keep the catalogue inside it.
    return [{ id: "default", label: "WorkBuddy CLI" }];
  }
  const { stdout } = await probe(command.executable, ["features", "list"], options);
  return /^image_generation\s+\S+\s+true\s*$/m.test(stdout) ? [{ id: "default", label: "Codex CLI" }] : [];
}

async function installedFile(candidates) {
  for (const candidate of new Set(candidates.filter(Boolean))) {
    if (!path.isAbsolute(candidate) || candidate.startsWith("\\\\")) continue;
    try { if ((await fs.stat(candidate)).isFile()) return await fs.realpath(candidate); }
    catch (error) { if (!["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) throw error; }
  }
}

async function npmWorkbuddy() {
  const folder = workbuddyNpmRoot();
  if (!folder) return;
  const name = "@tencent-ai/codebuddy-code";
  try {
    const manifest = path.join(folder,"package.json");
    if ((await fs.stat(manifest)).size > 256 * 1024) return;
    const pkg = JSON.parse(await fs.readFile(manifest,"utf8"));
    if (pkg.name !== name || typeof pkg.bin?.codebuddy !== "string" || path.isAbsolute(pkg.bin.codebuddy)) return;
    const entry = await installedFile([path.resolve(folder,pkg.bin.codebuddy)]);
    if (!entry) return;
    const relative = path.relative(await fs.realpath(folder),entry);
    if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".."+path.sep)) return;
    return { executable: process.execPath, prefix: [entry] };
  } catch { return undefined; }
}

function executablePaths(name, windows) {
  const search = (process.env.PATH ?? "").split(path.delimiter).filter(path.isAbsolute);
  return search.map(root => path.join(root, windows ? `${name}.exe` : name));
}

function codexExecutablePaths() {
  const windows = process.platform === "win32";
  const arch = process.arch === "arm64" ? "arm64" : "x64";
  const target = arch === "arm64" ? "aarch64-pc-windows-msvc" : "x86_64-pc-windows-msvc";
  const vendor = `node_modules/@openai/codex-win32-${arch}/vendor/${target}/bin/codex.exe`;
  const npmRoot = process.env.APPDATA && path.join(process.env.APPDATA, "npm", "node_modules", "@openai", "codex");
  return [
    ...executablePaths("codex", windows),
    windows && npmRoot && path.join(npmRoot, vendor),
    windows && npmRoot && path.join(npmRoot, "vendor", target, "bin", "codex.exe"),
  ];
}

function workbuddyLauncherPaths() {
  return [
    process.platform === "win32" && process.env.ProgramFiles && path.join(process.env.ProgramFiles, "WorkBuddy", "resources", "app.asar.unpacked", "cli", "bin", "codebuddy"),
    process.platform === "darwin" && "/Applications/WorkBuddy.app/Contents/Resources/app.asar.unpacked/cli/bin/codebuddy",
  ];
}

async function findCodexCli() {
  const executable = await installedFile(codexExecutablePaths());
  return executable && { executable, prefix: [] };
}

async function findWorkBuddyCli() {
  const windows = process.platform === "win32";
  const executable = await installedFile(executablePaths("codebuddy", windows));
  if (executable) return { executable, prefix: [] };
  const launcher = windows ? await resolveWorkBuddyDesktopEntry(process.env.ProgramFiles) : await installedFile(workbuddyLauncherPaths());
  return launcher ? { executable: process.execPath, prefix: [launcher], bundled: true } : windows ? npmWorkbuddy() : undefined;
}

export async function discoverLocalCli(id) {
  if (Object.hasOwn(providers, id)) return providers[id].locate();
}

// These lookups only read files. Retirement can discard their results while
// still joining any child process started after successful discovery.
async function readForCatalog(signal, read) {
  signal.throwIfAborted();
  let abort;
  try {
    const stopped = new Promise((_, reject) => {
      abort = () => reject(signal.reason);
      signal.addEventListener("abort", abort, { once: true });
    });
    const value = await Promise.race([stopped, read()]);
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener("abort", abort);
  }
}

function watchCatalogFiles(changed) {
  const windows = process.platform === "win32";
  const normalized = name => windows ? name.toLowerCase() : name;
  const launchers = workbuddyLauncherPaths().filter(Boolean);
  const workbuddy = [...executablePaths("codebuddy", windows), ...launchers];
  const workbuddyNpm = workbuddyNpmRoot();
  const files = [codexModelsFile(), path.join(codexHome(), "config.toml"), ...codexExecutablePaths(), ...workbuddy,
    windows && process.env.ProgramFiles && path.join(process.env.ProgramFiles, "WorkBuddy", "activation.record"),
    ...launchers.flatMap(file => [path.dirname(file), path.dirname(path.dirname(file))]
      .map(root => path.join(root, "product.json"))),
    workbuddyNpm && path.join(workbuddyNpm, "package.json")];
  const directories = new Map();
  for (const file of files) {
    if (!file || !path.isAbsolute(file) || file.startsWith("\\\\")) continue;
    const directory = path.dirname(file);
    const key = normalized(directory);
    if (!directories.has(key)) directories.set(key, { directory, names: new Set() });
    directories.get(key).names.add(normalized(path.basename(file)));
  }
  const watchers = [];
  for (const { directory, names } of directories.values()) {
    try {
      const watcher = watch(directory, { persistent: false }, (_event, name) => {
        if (!name || names.has(normalized(name))) changed();
      });
      watcher.on("error", () => watcher.close());
      watchers.push(watcher);
    } catch { /* Missing or unsupported directories fall back to demand-driven checks. */ }
  }
  return () => watchers.forEach(watcher => watcher.close());
}

function cliEnvironment(id, command, detection = false) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key, value]) => value && copyEnvironment.test(key) && (
    (id === "codex" || !/^OPENAI_API_KEY$/i.test(key)) && (id === "workbuddy" || !/^CODEBUDDY_API_KEY$/i.test(key)) &&
    (!detection || !networkEnvironment.test(key))
  )));
  if (id === "workbuddy") env.DISABLE_AUTOUPDATER = "1";
  if (command.bundled) env.CODEBUDDY_FORCE_LITE_WB_BUNDLE = "1";
  return env;
}

export function workbuddyModels(help) {
  const ids = help.match(/--model <model>[\s\S]{0,200}?supported:\s*\(([^)]{1,4000})\)/i)?.[1];
  return [...new Set(ids?.split(",").map(id => id.replace(/\s/g, "")).filter(id => modelId.test(id)) ?? [])]
    .map(id => ({ id, label: id }));
}

export async function workbuddyChatModels(command, help, readCatalog, signal) {
  const rows = await readCatalog?.({ executable: command, timeoutMs: 10_000, signal }).catch(() => []) ?? [];
  const models = new Map();
  for (const { id, label } of rows) {
    if (modelId.test(id) && !models.has(id)) models.set(id, { id, label });
  }
  return models.size ? [...models.values()] : workbuddyModels(help);
}

async function codexModels() {
  try {
    const file = codexModelsFile();
    if ((await fs.stat(file)).size > 8 * 1024 * 1024) return [];
    const { models } = JSON.parse(await fs.readFile(file, "utf8"));
    return (Array.isArray(models) ? models : []).filter(model => model?.visibility === "list" && typeof model.slug === "string" && modelId.test(model.slug))
      .map(model => ({ id: model.slug, label: String(model.display_name || model.slug).slice(0, 120) }));
  } catch { return []; }
}

export async function readCodexDefaultModel(command, { env, cwd, timeout, signal }) {
  const child = spawn(command.executable, [...command.prefix, "app-server", "-c", "mcp_servers={}"], {
    env, cwd, windowsHide: true, stdio: ["pipe", "pipe", "ignore"],
    signal: AbortSignal.any([signal, AbortSignal.timeout(timeout)]),
  });
  const closed = new Promise(resolve => child.once("close", resolve));
  child.on("error", () => child.stdout.destroy());
  child.stdin.on("error", () => child.stdout.destroy());
  const send = (method, id, params) => child.stdin.write(JSON.stringify({ method, id, params }) + "\n");
  const lines = createInterface({ input: child.stdout });
  // Aborting the child destroys stdout without emitting end. Finish the
  // iterator in that case so finally can join the actual process exit.
  child.stdout.once("close", () => lines.close());
  try {
    send("initialize", 1, { clientInfo: { name: "rabiroute-workbench-catalog", version: "1.0.0" } });
    for await (const line of lines) {
      const { id, result, error } = JSON.parse(line);
      if (id === 1 && !error) {
        send("initialized");
        send("config/read", 2, { cwd, includeLayers: false });
      } else if (id === 2 && !error && result?.config) {
        const model = result.config.model;
        if (typeof model === "string" && modelId.test(model)) return model;
        if (model) return undefined;
        send("model/list", 3, { limit: 100, includeHidden: false });
      } else if (id === 3) {
        const model = result?.data?.find(row => row.isDefault === true)?.model;
        return typeof model === "string" && modelId.test(model) ? model : undefined;
      } else if (id === 1 || id === 2) return undefined;
    }
  } finally {
    lines.close();
    child.kill();
    await closed;
  }
}

async function workbuddyPanelKey(legacyTools) {
  if (typeof legacyTools !== "string" || !path.isAbsolute(legacyTools)) throw new Error("工作区缺少旧流程工具目录。");
  const directory = await fs.realpath(legacyTools);
  const target = await fs.realpath(path.join(directory,"workflow-gui","local.json"));
  const relative = path.relative(directory,target);
  if (path.isAbsolute(relative) || relative === ".." || relative.startsWith(".."+path.sep) || (await fs.stat(target)).size > 1024 * 1024)
    throw new Error("WorkBuddy 授权文件不在执行电脑配置的工具目录内。");
  const { apiKey } = JSON.parse(await fs.readFile(target,"utf8"));
  if (typeof apiKey !== "string" || !apiKey.trim() || apiKey.length > 4096 || /[\r\n\0]/.test(apiKey)) throw new Error("WorkBuddy 授权文件没有可用凭据。");
  return apiKey.trim();
}

async function inspectCli(id, validateExecutable, readWorkBuddyCatalog, signal) {
  const { label, installUrl } = providers[id];
  const provider = { id, label, installUrl, installed: false, ready: false, models: [], imageModels: [] };
  let command;
  try {
    command = await readForCatalog(signal, () => discoverLocalCli(id));
    if (!command) return { provider };
    provider.installed = true;
    for (const file of [command.executable, ...command.prefix]) await validateExecutable?.(file);
    signal.throwIfAborted();
    const env = cliEnvironment(id, command, true);
    const options = { env, cwd: os.homedir(), windowsHide: true, timeout: 10_000, maxBuffer: 256 * 1024, signal };
    if (id === "workbuddy") {
      const { stdout } = await probe(command.executable, [...command.prefix, "--help"], options);
      const [models, images] = await Promise.allSettled([
        workbuddyChatModels(command, stdout, readWorkBuddyCatalog, signal),
        discoverImageModels(id, command, options, stdout),
      ]);
      if (models.status === "rejected") throw models.reason;
      if (images.status === "rejected") throw images.reason;
      provider.models = models.value;
      provider.imageModels = images.value;
    } else {
      const [version, models, defaultModel] = await Promise.allSettled([
        probe(command.executable, ["--version"], options),
        readForCatalog(signal, codexModels),
        readCodexDefaultModel(command, options),
      ]);
      if (version.status === "rejected") throw version.reason;
      if (models.status === "rejected") throw models.reason;
      provider.models = models.value;
      if (defaultModel.status === "fulfilled" && defaultModel.value) provider.defaultModel = defaultModel.value;
      provider.imageModels = await discoverImageModels(id, command, options).catch(() => []);
    }
    signal.throwIfAborted();
    provider.ready = true;
  } catch { return { provider }; }
  return { provider, command };
}

async function readCatalogCache(file, scope) {
  if (!file) return undefined;
  try {
    if ((await fs.stat(file)).size > catalogCacheMaxBytes) return undefined;
    const cache = JSON.parse(await fs.readFile(file, "utf8"));
    if (cache.scope !== scope || !Number.isFinite(cache.checkedAt) || !Array.isArray(cache.providers)) return undefined;
    const validModels = rows => Array.isArray(rows) && rows.every(row =>
      row && typeof row.id === "string" && typeof row.label === "string");
    const rows = cache.providers.filter(row => row && Object.hasOwn(providers, row.id) &&
      typeof row.installed === "boolean" && typeof row.ready === "boolean" &&
      validModels(row.models) && validModels(row.imageModels));
    const providerCount = Object.keys(providers).length;
    if (rows.length !== providerCount || new Set(rows.map(row => row.id)).size !== providerCount) return undefined;
    return { checkedAt: cache.checkedAt, providers: rows.map(row => ({
      id: row.id, label: providers[row.id].label, installUrl: providers[row.id].installUrl, installed: row.installed, ready: row.ready,
      ...(typeof row.defaultModel === "string" && modelId.test(row.defaultModel) ? { defaultModel: row.defaultModel } : {}),
      models: row.models.map(({ id, label }) => ({ id, label })),
      imageModels: row.imageModels.map(({ id, label }) => ({ id, label })),
    })) };
  } catch { return undefined; }
}

export function createWorkbenchCliCatalog({ validateExecutable, readWorkBuddyCatalog, workBuddyDesktopAuth, cacheFile, cacheScope, writeCache,
  watchChanges = false, onChanged } = {}) {
  const lifetime = new AbortController();
  let pending, diskRead, snapshot, inspected, desktopInventory, startup, retryAt = 0;
  let stopWatching, changeTimer, invalidated = false, closed = false;
  const age = value => {
    const now = Date.now();
    return value && value.checkedAt <= now ? now - value.checkedAt : Infinity;
  };
  const scan = () => {
    if (pending) return pending;
    invalidated = false;
    pending = Promise.all(Object.keys(providers).map(id => inspectCli(id, validateExecutable, readWorkBuddyCatalog, lifetime.signal)))
      .then(async items => {
        inspected = items;
        const previous = snapshot;
        const result = snapshot = { checkedAt: Date.now(), providers: items.map(item => item.provider) };
        if (!closed) {
          await writeCache?.(cacheFile, { scope: cacheScope, ...result }).catch(() => {});
          if (!closed && previous && JSON.stringify(previous.providers) !== JSON.stringify(result.providers)) onChanged?.();
        }
        return items;
      }).catch(error => {
        retryAt = Date.now() + catalogRetryMs;
        throw error;
      }).finally(() => {
        pending = undefined;
        if (invalidated) scheduleChange();
      });
    return pending;
  };
  const scheduleChange = () => {
    if (closed || pending) return;
    clearTimeout(changeTimer);
    changeTimer = setTimeout(() => {
      changeTimer = undefined;
      if (invalidated) void scan().catch(() => {});
    }, catalogChangeDebounceMs);
    changeTimer.unref();
  };
  const observe = () => {
    if (watchChanges && !stopWatching && !closed) stopWatching = watchCatalogFiles(() => {
      invalidated = true;
      scheduleChange();
    });
  };
  // Execution uses live inspection and never reads executable information from disk.
  const load = () => {
    observe();
    return pending ?? (inspected && !invalidated && age(snapshot) < catalogFreshMs ? inspected : scan());
  };
  const listWithDesktopModels = async (inventory, refresh) => {
    const cli = await readForCatalog(lifetime.signal, () => workBuddyDesktopAuth?.()).catch(() => undefined);
    if (!cli || closed) return { providers: inventory };
    const models = await readWorkBuddyCatalog({ cli, refresh, signal: lifetime.signal }).catch(() => []);
    return { providers: inventory.map(provider => {
      if (provider.id !== "workbuddy") return provider;
      const workspaceIds = new Set(provider.models.map(row => row.id));
      const defaultModel = models.find(model => model.id === workbuddyDefaultTextModel)?.id;
      return { ...provider, ...(defaultModel ? { defaultModel } : {}), installed: provider.installed || models.length > 0, ready: provider.ready || models.length > 0, models: models.map(model => ({
        ...model, desktopAuthorized: true,
        workspaceAvailable: provider.ready && workspaceIds.has(model.id),
      })) };
    }) };
  };
  const listSnapshot = (inventory, refresh = false) => {
    if (refresh || desktopInventory?.inventory !== inventory) {
      desktopInventory = { inventory, result: listWithDesktopModels(inventory, refresh) };
    }
    return desktopInventory.result;
  };
  return {
    start() {
      if (!closed) startup ??= this.list(true).catch(() => {});
    },
    async list(refresh = false) {
      observe();
      if (!refresh) {
        if (!snapshot) {
          const saved = await (diskRead ??= readCatalogCache(cacheFile, cacheScope));
          snapshot ??= saved;
        }
        const cached = snapshot;
        if (age(cached) < catalogRetentionMs) {
          if (age(cached) >= catalogFreshMs && Date.now() >= retryAt) void scan().catch(() => {});
          return listSnapshot(cached.providers);
        }
      }
      await scan();
      return listSnapshot(snapshot.providers, refresh);
    },
    close() {
      closed = true;
      lifetime.abort();
      clearTimeout(changeTimer);
      stopWatching?.();
      return startup;
    },
    async imageModel(id) {
      for (const { provider, command } of await load()) {
        const model = provider.imageModels.find(item => cliImageModelId(provider.id, item.id) === id);
        if (model && provider.ready && command) return { provider: provider.id, model: model.id, command };
      }
    },
    async resolveImage(id, cwd) {
      const selected = await this.imageModel(id);
      if (!selected) throw new Error("所选 CLI 生图模型不可用，请在模型服务中重新检测。");
      const { provider, model, command } = selected;
      for (const file of [command.executable, ...command.prefix]) await validateExecutable?.(file);
      const argv = [...command.prefix, ...buildCliImageArgs(provider, model, cwd)];
      const env = cliEnvironment(provider, command);
      if (provider === "workbuddy") env.CODEBUDDY_SKIP_BUILTIN_MARKETPLACE = "1";
      else for (const key of Object.keys(env)) if (/^OPENAI_API_KEY$/i.test(key)) delete env[key];
      return { provider, executable: command.executable, argv, cwd, env, codexHome: codexHome() };
    },
    async resolve(selection, cwd, output, options = {}) {
      const model = selection.model;
      const legacyPanelAuth = selection.provider === "workbuddy" && options.legacyPanelAuth === true;
      if (selection.provider === "workbuddy" && options.textOnly === true && !options.allowShell && (!legacyPanelAuth || model) &&
        (!model || typeof model === "string" && !model.startsWith("custom-local:"))) {
        const cli = await workBuddyDesktopAuth?.();
        if (cli) {
          const selectedModel = model || workbuddyDefaultTextModel;
          let models = await readWorkBuddyCatalog({ cli });
          if (!models.some(row => row.id === selectedModel)) models = await readWorkBuddyCatalog({ cli, refresh: true });
          if (models.some(row => row.id === selectedModel)) {
            const command = await cli.resolveLauncher();
            for (const file of [command.executable, ...command.prefix]) await validateExecutable?.(file);
            const token = await cli.desktopAuth(command);
            if (!token) throw new Error("本机 WorkBuddy 对话授权不可用。");
            const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => desktopEnvironment.test(key)));
            Object.assign(env, { CODEBUDDY_AUTH_TOKEN: token, CODEBUDDY_INTERNET_ENVIRONMENT: "internal",
              CODEBUDDY_FORCE_LITE_WB_BUNDLE: "1", CODEBUDDY_CODE_DISABLE_BACKGROUND_TASKS: "1" });
            const argv = [...command.prefix, "-p", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
              "--permission-mode", "dontAsk", "--tools", "", "--setting-sources", "",
              "--settings", '{"disableAllHooks":true,"enabledPlugins":{}}',
              "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--model", selectedModel];
            return { executable: command.executable, argv, cwd, env, textOnly: true };
          }
          if (!legacyPanelAuth) throw new Error("所选模型不在本机 WorkBuddy 账号的模型列表中。");
        }
      }
      const selected = (await load()).find(item => item.provider.id === selection.provider);
      if (!selected?.command || !selected.provider.ready) throw new Error("所选 Agent 未安装或无法启动。请在模型服务中重新检测。");
      if (model && (!modelId.test(model) || !selected.provider.models.some(item => item.id === model || legacyPanelAuth && item.id === `custom-local:${model}`)))
        throw new Error("选择的模型不在该 CLI 当前的模型列表中。");
      const { command } = selected;
      for (const file of [command.executable, ...command.prefix]) await validateExecutable?.(file);
      const env = cliEnvironment(selection.provider, command);
      if (legacyPanelAuth && !env.CODEBUDDY_API_KEY) {
        try { env.CODEBUDDY_API_KEY = await workbuddyPanelKey(options.legacyTools); }
        catch { throw new Error("工作区配置的 WorkBuddy 面板授权不可用。"); }
      }
      const argv = [...command.prefix];
      const textOnly = options.textOnly === true && !options.allowShell;
      if (selection.provider === "codex") {
        argv.push("exec", "--json", "--ephemeral", "--skip-git-repo-check", "--sandbox", textOnly ? "read-only" : "workspace-write", "--cd", cwd);
        if (textOnly) argv.push("--disable", "shell_tool", "--disable", "plugins", "--disable", "hooks", "-c", "project_doc_max_bytes=0");
        if (options.isolated) argv.push("--disable", "multi_agent", "-c", 'approval_policy="never"', "-c", 'web_search="disabled"',
          "-c", 'shell_environment_policy.inherit="none"');
        if (!textOnly && output && output !== cwd) argv.push("--add-dir", output);
        if (model) argv.push("--model", model);
        // A workflow node never uses MCP servers. The user's config can list ones that
        // need credentials this process cannot provide, and every failed handshake
        // blocks for its own timeout — enough of them made codex abort the whole turn
        // long before the task finished. Clearing the list keeps the turn bounded.
        argv.push("-c", "mcp_servers={}");
        argv.push("-");
      } else {
        const tools = textOnly ? "" : "Read,Write,Edit,Glob,Grep,WebFetch,WebSearch" + (options.allowShell === true ? ",Bash" : "");
        // 2026-12-06：acceptEdits 在非交互模式下仍然会拒 Read（提示不可用即拒绝），
        // 于是 agent 节点读不到任何上游文件。dontAsk + 显式 allowedTools 才真的放行。
        argv.push("-p", "--output-format", "stream-json", "--port", "0", "--no-session-persistence",
          "--permission-mode", "dontAsk", "--allowedTools", tools, "--tools", tools);
        if (textOnly) argv.push("--verbose", "--setting-sources", "", "--strict-mcp-config", "--mcp-config", '{"mcpServers":{}}', "--settings", '{"disableAllHooks":true,"enabledPlugins":{}}');
        if (!textOnly && output && output !== cwd) argv.push("--add-dir", output);
        if (model) argv.push("--model", model);
      }
      return { executable: command.executable, argv, cwd, env, textOnly };
    },
  };
}

export function readCliEvent(provider, text) {
  let event;
  try { event = JSON.parse(text); } catch { return undefined; }
  if (provider === "codex" && event.type === "item.completed" && event.item?.type === "agent_message") {
    return { text: event.item.text };
  }
  if (provider === "workbuddy" && event.type === "result") {
    const authenticationRequired = /authentication required|not logged in|please use \/login|未登录/i.test(String(event.result ?? ""));
    return { completed: !event.is_error && event.subtype === "success" && !authenticationRequired, text: event.result, authenticationRequired };
  }
  if (provider === "codex" && ["turn.completed", "turn.failed", "error"].includes(event.type)) {
    return { completed: event.type === "turn.completed", ...(event.usage && { usage: {
      inputTokens: event.usage.input_tokens,
      outputTokens: event.usage.output_tokens,
      cachedTokens: event.usage.cached_input_tokens,
    } }) };
  }
}
