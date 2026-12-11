// Generated from the endpoint-owned sources. Shared owners enter through host ports.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const hostModules = ["agentAdapters/managerNativeOperations","agentAdapters/managerScanShared","agentAdapters/stateReporter","config","runtime/windowsProcessTree","shared/agentProviderControlContract","shared/timeoutSettings"];
export function createImplementation(__endpointHostPorts) {
const __endpointModuleUrl = import.meta.url;
const __endpointEnvironment = Object.freeze({ ...process.env, ...__endpointHostPorts.environment });
var endpointImplementation = (() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
    get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
  }) : x)(function(x) {
    if (typeof require !== "undefined") return require.apply(this, arguments);
    throw Error('Dynamic require of "' + x + '" is not supported');
  });
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // endpoint-entry.ts
  var endpoint_entry_exports = {};
  __export(endpoint_entry_exports, {
    createManager: () => createManager
  });

  // endpoint-host-owner:src/agentAdapters/managerScanShared.ts
  var owner = __endpointHostPorts.module("agentAdapters/managerScanShared");
  var agentScanManifestFields = owner["agentScanManifestFields"];
  var getRuntimeList = owner["getRuntimeList"];
  var normalizeComparablePath = owner["normalizeComparablePath"];
  var projectOptionsFromPaths = owner["projectOptionsFromPaths"];
  var checkHttpEndpoint = owner["checkHttpEndpoint"];
  var collectAgentCwdOptions = owner["collectAgentCwdOptions"];

  // src/plugins/io.rabiroute.agent.goose/src/gooseDiscovery.ts
  var import_node_fs2 = __toESM(__require("node:fs"), 1);
  var import_node_path2 = __toESM(__require("node:path"), 1);
  var import_node_module = __require("node:module");

  // src/plugins/io.rabiroute.agent.goose/src/gooseContract.ts
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);
  var GOOSE_INSTALL_DOC_URL = "https://goose-docs.ai/docs/getting-started/installation";
  var GOOSE_CONFIG_DOC_URL = "https://goose-docs.ai/docs/guides/config-files";
  var GOOSE_PROVIDERS_DOC_URL = "https://goose-docs.ai/docs/getting-started/providers";
  var GOOSE_UNIX_INSTALL_COMMAND = "curl -fsSL https://github.com/aaif-goose/goose/releases/download/stable/download_cli.sh | bash";
  var GOOSE_WINDOWS_INSTALL_COMMAND = 'Invoke-WebRequest -Uri "https://raw.githubusercontent.com/aaif-goose/goose/main/download_cli.ps1" -OutFile "download_cli.ps1"; .\\download_cli.ps1';
  var GOOSE_SESSION_DB_RELATIVE = import_node_path.default.join("sessions", "sessions.db");
  var GOOSE_PROVIDER_KEY_VARIABLES = {
    anthropic: ["ANTHROPIC_API_KEY"],
    openai: ["OPENAI_API_KEY"],
    google: ["GOOGLE_API_KEY", "GEMINI_API_KEY"],
    gemini: ["GEMINI_API_KEY", "GOOGLE_API_KEY"],
    geminicli: [],
    openrouter: ["OPENROUTER_API_KEY"],
    groq: ["GROQ_API_KEY"],
    xai: ["XAI_API_KEY"],
    deepseek: ["DEEPSEEK_API_KEY"],
    mistral: ["MISTRAL_API_KEY"],
    azure: ["AZURE_OPENAI_API_KEY"],
    azurefoundry: ["AZURE_FOUNDRY_API_KEY"],
    bedrock: ["AWS_ACCESS_KEY_ID", "AWS_PROFILE", "AWS_SESSION_TOKEN"],
    databricks: ["DATABRICKS_TOKEN"],
    ollama: [],
    litellm: ["LITELLM_API_KEY"],
    cerebras: ["CEREBRAS_API_KEY"],
    openai_compatible: ["OPENAI_API_KEY"]
  };
  function isAbsolutePath(value) {
    const trimmed = value?.trim();
    if (!trimmed) return false;
    return import_node_path.default.isAbsolute(trimmed);
  }
  function homeDir(env) {
    return env.USERPROFILE?.trim() || env.HOME?.trim() || import_node_os.default.homedir();
  }
  function appDataDir(env) {
    const appData = env.APPDATA?.trim();
    return appData && import_node_path.default.isAbsolute(appData) ? appData : import_node_path.default.join(homeDir(env), "AppData", "Roaming");
  }
  function goosePathCandidates(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const candidates = [];
    const push = (root, configDir, dataDir, relocated) => {
      const normalizedConfig = import_node_path.default.resolve(configDir);
      const normalizedData = import_node_path.default.resolve(dataDir);
      candidates.push({
        root: import_node_path.default.resolve(root),
        configDir: normalizedConfig,
        dataDir: normalizedData,
        configFile: import_node_path.default.join(normalizedConfig, "config.yaml"),
        secretsFile: import_node_path.default.join(normalizedConfig, "secrets.yaml"),
        sessionsDb: import_node_path.default.join(normalizedData, GOOSE_SESSION_DB_RELATIVE),
        relocated,
        sessionsDbExists: false,
        configFileExists: false
      });
    };
    if (isAbsolutePath(env.GOOSE_PATH_ROOT)) {
      const root = import_node_path.default.resolve(env.GOOSE_PATH_ROOT.trim());
      push(root, import_node_path.default.join(root, "config"), import_node_path.default.join(root, "data"), true);
    }
    const home = options.home ?? homeDir(env);
    if (platform === "win32") {
      const appData = appDataDir(env);
      push(import_node_path.default.join(appData, "Block", "goose"), import_node_path.default.join(appData, "Block", "goose", "config"), import_node_path.default.join(appData, "Block", "goose", "data"), false);
      push(import_node_path.default.join(appData, "Block", "goose"), import_node_path.default.join(appData, "Block", "goose", "config"), import_node_path.default.join(appData, "Block", "goose"), false);
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData && import_node_path.default.isAbsolute(localAppData)) {
        push(import_node_path.default.join(localAppData, "Block", "goose"), import_node_path.default.join(localAppData, "Block", "goose", "config"), import_node_path.default.join(localAppData, "Block", "goose", "data"), false);
      }
    } else if (platform === "darwin") {
      const base = import_node_path.default.join(home, "Library", "Application Support", "Block", "goose");
      push(base, import_node_path.default.join(base, "config"), import_node_path.default.join(base, "data"), false);
      push(base, import_node_path.default.join(base, "config"), base, false);
    } else {
      const xdgConfig = env.XDG_CONFIG_HOME?.trim() && import_node_path.default.isAbsolute(env.XDG_CONFIG_HOME.trim()) ? import_node_path.default.resolve(env.XDG_CONFIG_HOME.trim()) : import_node_path.default.join(home, ".config");
      const xdgData = env.XDG_DATA_HOME?.trim() && import_node_path.default.isAbsolute(env.XDG_DATA_HOME.trim()) ? import_node_path.default.resolve(env.XDG_DATA_HOME.trim()) : import_node_path.default.join(home, ".local", "share");
      push(import_node_path.default.join(xdgData, "goose"), import_node_path.default.join(xdgConfig, "goose"), import_node_path.default.join(xdgData, "goose"), false);
    }
    return candidates;
  }
  function defaultIsFile(file) {
    try {
      return import_node_fs.default.statSync(file).isFile();
    } catch {
      return false;
    }
  }
  function resolveGoosePaths(options = {}) {
    const candidates = goosePathCandidates(options);
    const isFile = options.isFile ?? defaultIsFile;
    const decorated = candidates.map((candidate) => ({
      ...candidate,
      sessionsDbExists: isFile(candidate.sessionsDb),
      configFileExists: isFile(candidate.configFile)
    }));
    return decorated.find((candidate) => candidate.sessionsDbExists) ?? decorated.find((candidate) => candidate.configFileExists) ?? decorated[0];
  }
  function yamlIndent(line) {
    return line.length - line.trimStart().length;
  }
  function unquoteYamlScalar(value) {
    const trimmed = value.trim();
    if (trimmed.length >= 2 && (trimmed.startsWith('"') && trimmed.endsWith('"') || trimmed.startsWith("'") && trimmed.endsWith("'"))) {
      return trimmed.slice(1, -1).trim();
    }
    return trimmed;
  }
  function readGooseConfigYaml(text) {
    const config2 = { providers: {}, hasExtensions: false };
    const lines = text.split(/\r?\n/);
    let section;
    let providerName;
    for (const raw of lines) {
      if (!raw.trim() || raw.trimStart().startsWith("#")) continue;
      const indent = yamlIndent(raw);
      const stripped = raw.trim();
      const separator = stripped.indexOf(":");
      if (separator <= 0) continue;
      const key = unquoteYamlScalar(stripped.slice(0, separator));
      const value = unquoteYamlScalar(stripped.slice(separator + 1));
      if (indent === 0) {
        section = void 0;
        providerName = void 0;
        if (key === "extensions") {
          config2.hasExtensions = true;
          continue;
        }
        if (key === "providers") {
          section = "providers";
          continue;
        }
        if (key === "active_provider" || key === "activeProvider") {
          if (value) config2.activeProvider = value;
          continue;
        }
        if (key === "GOOSE_PROVIDER") {
          if (value) config2.legacyProvider = value;
          continue;
        }
        if (key === "GOOSE_MODEL") {
          if (value) config2.legacyModel = value;
          continue;
        }
        continue;
      }
      if (section !== "providers") continue;
      if (indent <= 2) {
        providerName = key;
        if (providerName && !config2.providers[providerName]) config2.providers[providerName] = {};
        continue;
      }
      if (!providerName) continue;
      const entry = config2.providers[providerName];
      if (key === "model" && value) entry.model = value;
      else if (key === "configured") entry.configured = value.toLowerCase() === "true";
    }
    return config2;
  }
  function readGooseConfigFile(file, isFile = defaultIsFile) {
    if (!isFile(file)) return { path: file, exists: false, readable: false };
    try {
      const text = import_node_fs.default.readFileSync(file, "utf8");
      return { path: file, exists: true, readable: true, config: readGooseConfigYaml(text) };
    } catch {
      return { path: file, exists: true, readable: false };
    }
  }
  function providerKeyVariables(provider) {
    if (!provider) return [];
    return GOOSE_PROVIDER_KEY_VARIABLES[provider.trim().toLowerCase()] ?? [];
  }
  function readGooseAuthState(input = {}) {
    const env = input.env ?? __endpointEnvironment;
    const configFile = input.config;
    const config2 = configFile?.config;
    const details = [];
    const loginCommand = "goose configure";
    const envProvider = env.GOOSE_PROVIDER?.trim();
    const envModel = env.GOOSE_MODEL?.trim();
    const activeProvider = envProvider || config2?.activeProvider || config2?.legacyProvider;
    const configuredEntry = activeProvider ? config2?.providers[activeProvider] : void 0;
    const model = envModel || configuredEntry?.model || config2?.legacyModel;
    const keyVariables = providerKeyVariables(activeProvider);
    const presentKeys = keyVariables.filter((name) => Boolean(env[name]?.trim()));
    const providerExplicitlyConfigured = configuredEntry?.configured === true;
    if (!activeProvider) {
      details.push(configFile?.exists ? `\u914D\u7F6E\u6587\u4EF6\u5B58\u5728\uFF08${configFile.readable ? "\u53EF\u8BFB" : "\u4E0D\u53EF\u8BFB"}\uFF09\uFF0C\u4F46\u6CA1\u6709 active_provider\u3002` : "\u6CA1\u6709\u627E\u5230 goose \u914D\u7F6E\u6587\u4EF6\u3002");
      details.push("\u672A\u8BBE\u7F6E GOOSE_PROVIDER \u73AF\u5883\u53D8\u91CF\u3002");
      return {
        required: true,
        configured: false,
        method: "none",
        loginCommand,
        loginUrl: GOOSE_PROVIDERS_DOC_URL,
        message: "goose \u8FD8\u6CA1\u6709\u914D\u7F6E\u6A21\u578B\u63D0\u4F9B\u65B9\u3002\u8FD0\u884C goose configure \u9009\u62E9 provider \u4E0E model\u3002",
        details
      };
    }
    details.push(envProvider ? "provider \u6765\u81EA\u73AF\u5883\u53D8\u91CF GOOSE_PROVIDER\u3002" : `provider \u6765\u81EA config.yaml \u7684 active_provider\uFF1A${activeProvider}\u3002`);
    if (model) details.push(`model\uFF1A${model}\u3002`);
    if (presentKeys.length) details.push(`\u5DF2\u53D1\u73B0\u51ED\u636E\u73AF\u5883\u53D8\u91CF\uFF1A${presentKeys.join("\u3001")}\uFF08\u53EA\u68C0\u67E5\u662F\u5426\u5B58\u5728\uFF09\u3002`);
    if (providerExplicitlyConfigured) details.push("config.yaml \u628A\u8BE5 provider \u6807\u8BB0\u4E3A configured: true\u3002");
    if (input.keyringDisabled) details.push("GOOSE_DISABLE_KEYRING \u5DF2\u8BBE\u7F6E\uFF1A\u4E0D\u4F1A\u8BFB\u53D6\u7CFB\u7EDF\u94A5\u5319\u4E32\u3002");
    const hasCredentialSignal = presentKeys.length > 0 || providerExplicitlyConfigured || Boolean(model);
    const configured = Boolean(model || providerExplicitlyConfigured || presentKeys.length);
    if (!configured) {
      details.push("\u6CA1\u6709\u8BFB\u5230 model\uFF0C\u4E5F\u6CA1\u6709 provider \u51ED\u636E\u73AF\u5883\u53D8\u91CF\u6216 configured \u6807\u8BB0\u3002");
      return {
        required: true,
        configured: false,
        provider: activeProvider,
        method: "config",
        loginCommand,
        loginUrl: GOOSE_PROVIDERS_DOC_URL,
        message: `\u5DF2\u9009\u62E9 provider ${activeProvider}\uFF0C\u4F46\u6CA1\u6709\u8BFB\u5230 model \u6216\u51ED\u636E\u3002\u8FD0\u884C goose configure \u8865\u5168\u3002`,
        details
      };
    }
    const method = envProvider || envModel ? "environment" : "config";
    details.push(hasCredentialSignal ? "\u51ED\u636E\u53EF\u80FD\u6765\u81EA\u7CFB\u7EDF\u94A5\u5319\u4E32\u3001secrets.yaml \u6216 provider \u73AF\u5883\u53D8\u91CF\uFF1BRabi \u4E0D\u8BFB\u53D6\u51ED\u636E\u503C\u3002" : "\u53EA\u786E\u8BA4\u4E86 provider/model \u914D\u7F6E\uFF0C\u672A\u786E\u8BA4\u51ED\u636E\u3002");
    return {
      required: true,
      configured: true,
      provider: activeProvider,
      ...model ? { model } : {},
      method,
      loginCommand,
      loginUrl: GOOSE_PROVIDERS_DOC_URL,
      message: model ? `\u5DF2\u914D\u7F6E provider ${activeProvider}\uFF0Cmodel ${model}\u3002` : `\u5DF2\u914D\u7F6E provider ${activeProvider}\u3002`,
      details
    };
  }
  function gooseExecutableCandidates(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const home = homeDir(env);
    if (platform === "win32") {
      const candidates = [
        import_node_path.default.join(home, ".local", "bin", "goose.exe"),
        import_node_path.default.join(home, ".local", "bin", "goose.cmd"),
        import_node_path.default.join(home, ".local", "bin", "goose.bat")
      ];
      const localAppData = env.LOCALAPPDATA?.trim();
      if (localAppData && import_node_path.default.isAbsolute(localAppData)) {
        candidates.push(import_node_path.default.join(localAppData, "Programs", "goose", "goose.exe"));
        candidates.push(import_node_path.default.join(localAppData, "Block", "goose", "goose.exe"));
      }
      const appData = env.APPDATA?.trim();
      if (appData && import_node_path.default.isAbsolute(appData)) candidates.push(import_node_path.default.join(appData, "npm", "goose.cmd"));
      return candidates;
    }
    return [
      import_node_path.default.join(home, ".local", "bin", "goose"),
      "/usr/local/bin/goose",
      "/opt/homebrew/bin/goose",
      "/usr/bin/goose"
    ];
  }
  function findGooseOnPath(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    const names = platform === "win32" ? ["goose.exe", "goose.cmd", "goose.bat", "goose"] : ["goose"];
    for (const entry of pathValue.split(platform === "win32" ? ";" : ":")) {
      const directory = entry.trim().replace(/^"(.*)"$/, "$1");
      if (!directory || !import_node_path.default.isAbsolute(directory)) continue;
      for (const name of names) {
        const candidate = import_node_path.default.join(directory, name);
        if (isFile(candidate)) return candidate;
      }
    }
    return void 0;
  }
  function resolveGooseLaunch(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const isFile = options.isFile ?? defaultIsFile;
    const configured = options.configuredBin?.trim() || env.RABIROUTE_GOOSE_BIN?.trim() || env.GOOSE_BIN?.trim();
    if (configured) return { kind: "file", command: configured };
    const installed = gooseExecutableCandidates({ env, platform: options.platform }).find((candidate) => isFile(candidate));
    if (installed) return { kind: "file", command: installed };
    const onPath = findGooseOnPath({ ...options, env, isFile });
    if (onPath) return { kind: "file", command: onPath };
    return { kind: "command", command: "goose" };
  }
  function isGooseCliInstalled(options = {}) {
    const launch = resolveGooseLaunch(options);
    if (launch.kind === "file") return (options.isFile ?? defaultIsFile)(launch.command);
    return Boolean(findGooseOnPath(options));
  }
  function parseGooseVersion(stdout) {
    const match = /(\d+\.\d+\.\d+)(?:[-+][0-9A-Za-z.-]+)?/.exec(stdout);
    return match?.[1];
  }
  function buildGooseRunArgs(input) {
    const sessionId = input.sessionId?.trim();
    const name = input.name?.trim();
    if (sessionId && name) throw new Error("goose run \u7684 --session-id \u4E0E -n \u4E92\u65A5\uFF1B\u53EA\u80FD\u6307\u5B9A\u5176\u4E2D\u4E00\u4E2A\u3002");
    const args = ["run"];
    if (sessionId) args.push("--resume", "--session-id", sessionId);
    else args.push("-n", name || "Rabi Session");
    const provider = input.provider?.trim();
    const model = input.model?.trim();
    if (provider) args.push("--provider", provider);
    if (model) args.push("--model", model);
    args.push("-i", "-", "--output-format", input.outputFormat?.trim() || "json");
    return { args, mode: sessionId ? "resume" : "create" };
  }
  function assertSafeGooseSessionId(value) {
    const trimmed = value.trim();
    if (!trimmed) throw new Error("\u8BF7\u5148\u9009\u62E9\u8981\u6295\u9012\u7684 goose \u4F1A\u8BDD\u3002");
    if (trimmed.length > 200 || !/^[A-Za-z0-9._:-]+$/.test(trimmed)) {
      throw new Error("goose \u4F1A\u8BDD ID \u53EA\u80FD\u5305\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u70B9\u3001\u4E0B\u5212\u7EBF\u3001\u5192\u53F7\u548C\u8FDE\u5B57\u7B26\u3002");
    }
    return trimmed;
  }
  function assertSafeGooseSessionName(value) {
    const collapsed = value.trim();
    if (!collapsed) return "Rabi Session";
    if (/[\u0000-\u001f\u007f]/.test(collapsed)) throw new Error("goose \u4F1A\u8BDD\u540D\u79F0\u4E0D\u80FD\u5305\u542B\u63A7\u5236\u5B57\u7B26\u6216\u6362\u884C\u3002");
    const normalized = collapsed.replace(/\s+/g, " ");
    if (normalized.length > 120) throw new Error("goose \u4F1A\u8BDD\u540D\u79F0\u6700\u591A 120 \u4E2A\u5B57\u7B26\u3002");
    return normalized;
  }
  function assertSafeGooseOptionValue(label, value) {
    const trimmed = value.trim();
    if (!trimmed) return "";
    if (trimmed.length > 200 || !/^[A-Za-z0-9._:/@-]+$/.test(trimmed)) {
      throw new Error(`goose \u7684 ${label} \u53EA\u80FD\u5305\u542B\u5B57\u6BCD\u3001\u6570\u5B57\u3001\u70B9\u3001\u4E0B\u5212\u7EBF\u3001\u659C\u6760\u3001\u5192\u53F7\u3001@ \u548C\u8FDE\u5B57\u7B26\u3002`);
    }
    return trimmed;
  }
  function isWindowsCommandScript(command, platform = process.platform) {
    if (platform !== "win32") return false;
    const extension = import_node_path.default.extname(command).toLowerCase();
    return extension === ".cmd" || extension === ".bat";
  }
  function firstString(record, keys) {
    for (const key of keys) {
      const value = record[key];
      if (typeof value === "string" && value.trim()) return value.trim();
    }
    return void 0;
  }
  function timestampOf(value) {
    if (typeof value === "string" && value.trim()) {
      const trimmed = value.trim();
      const sqliteUtc = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?$/.exec(trimmed);
      if (sqliteUtc) {
        const parsed2 = /* @__PURE__ */ new Date(`${sqliteUtc[1]}T${sqliteUtc[2]}.${(sqliteUtc[3] ?? "000").padEnd(3, "0").slice(0, 3)}Z`);
        return Number.isNaN(parsed2.getTime()) ? trimmed : parsed2.toISOString();
      }
      const parsed = new Date(trimmed);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
      return trimmed;
    }
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      const millis = value > 1e12 ? value : value * 1e3;
      const parsed = new Date(millis);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
    return void 0;
  }
  function parseGooseSessionListJson(stdout) {
    const text = stdout.trim();
    if (!text) return { rows: [], dropped: 0 };
    let value;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error("goose \u4F1A\u8BDD\u5217\u8868\u4E0D\u662F\u53EF\u89E3\u6790\u7684 JSON\u3002");
    }
    if (!Array.isArray(value)) throw new Error("goose \u4F1A\u8BDD\u5217\u8868\u683C\u5F0F\u4E0D\u662F\u6570\u7EC4\u3002");
    const rows = [];
    let dropped = 0;
    for (const item of value) {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        dropped += 1;
        continue;
      }
      const record = item;
      const id = firstString(record, ["id", "session_id", "sessionId"]);
      if (!id) {
        dropped += 1;
        continue;
      }
      const name = firstString(record, ["name", "session_name", "sessionName", "user_set_name"]) ?? id;
      const workingDir = firstString(record, ["working_dir", "workingDir", "cwd"]);
      const updatedAt = timestampOf(record.last_message_at) ?? timestampOf(record.updated_at) ?? timestampOf(record.updatedAt) ?? timestampOf(record.created_at);
      rows.push({
        id,
        name,
        ...workingDir ? { workingDir } : {},
        ...updatedAt ? { updatedAt } : {},
        userNamed: record.user_set_name === true || typeof record.user_set_name === "string",
        source: "cli"
      });
    }
    return { rows, dropped };
  }
  function contentToText(content) {
    if (typeof content === "string") return content;
    if (Array.isArray(content)) {
      const parts = [];
      for (const part of content) {
        if (typeof part === "string") parts.push(part);
        else if (part && typeof part === "object") {
          const text = part.text;
          if (typeof text === "string") parts.push(text);
        }
      }
      return parts.join("\n");
    }
    if (content && typeof content === "object") {
      const text = content.text;
      if (typeof text === "string") return text;
    }
    return "";
  }
  function parseGooseRunOutput(stdout) {
    const text = stdout.trim();
    if (!text) return {};
    const attempt = (candidate) => {
      try {
        const parsed = JSON.parse(candidate);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return void 0;
        const record = parsed;
        const messages = Array.isArray(record.messages) ? record.messages : void 0;
        const metadata = record.metadata && typeof record.metadata === "object" && !Array.isArray(record.metadata) ? record.metadata : void 0;
        let responseText;
        if (messages) {
          for (let index = messages.length - 1; index >= 0; index -= 1) {
            const message = messages[index];
            if (!message || typeof message !== "object") continue;
            const entry = message;
            const role = typeof entry.role === "string" ? entry.role.toLowerCase() : "";
            if (role && role !== "assistant") continue;
            const candidateText = contentToText(entry.content).trim();
            if (candidateText) {
              responseText = candidateText;
              break;
            }
          }
        }
        const status = metadata && typeof metadata.status === "string" ? metadata.status : void 0;
        const totalTokens = metadata && typeof metadata.total_tokens === "number" ? metadata.total_tokens : void 0;
        const costUsd = metadata && typeof metadata.cost_usd === "number" ? metadata.cost_usd : void 0;
        return {
          ...responseText ? { responseText } : {},
          ...status ? { status } : {},
          ...totalTokens === void 0 ? {} : { totalTokens },
          ...costUsd === void 0 ? {} : { costUsd }
        };
      } catch {
        return void 0;
      }
    };
    const whole = attempt(text);
    if (whole) return whole;
    const start = text.indexOf("{");
    const end = text.lastIndexOf("}");
    if (start >= 0 && end > start) {
      const embedded = attempt(text.slice(start, end + 1));
      if (embedded) return embedded;
    }
    return { unparsedText: text };
  }
  function classifyGooseFailure(input) {
    if (input.timedOut) {
      return {
        class: "timeout",
        message: "goose \u5728\u8D85\u65F6\u65F6\u95F4\u5185\u6CA1\u6709\u7ED3\u675F\uFF0C\u5DF2\u7EC8\u6B62\u672C\u6B21\u8FDB\u7A0B\u3002",
        repair: "\u786E\u8BA4\u8BE5\u4F1A\u8BDD\u6CA1\u6709\u5361\u5728\u7B49\u5F85\u4EA4\u4E92\u5F0F\u786E\u8BA4\uFF1B\u5FC5\u8981\u65F6\u63D0\u9AD8\u8D85\u65F6\u65F6\u95F4\uFF0C\u6216\u5728 goose \u914D\u7F6E\u91CC\u8C03\u6574 GOOSE_MODE\u3002"
      };
    }
    const stderr = (input.stderr ?? "").trim();
    const stdout = (input.stdout ?? "").trim();
    const lowered = `${stderr}
${stdout}`.toLowerCase();
    const detail = firstLines(stderr) || firstLines(stdout);
    if (input.signal && input.exitCode === null) {
      return { class: "turn", message: `goose \u88AB\u4FE1\u53F7 ${input.signal} \u7EC8\u6B62\u3002`, repair: "\u786E\u8BA4\u7EC8\u6B62\u6765\u6E90\u540E\u91CD\u65B0\u6295\u9012\u3002" };
    }
    const statusFailed = typeof input.status === "string" && /fail|error|cancel/i.test(input.status);
    const statusSucceeded = typeof input.status === "string" && /success|completed|finish|done/i.test(input.status);
    if (input.exitCode === 0 && !statusFailed) return void 0;
    if (/no session found|session not found|no session found to resume|unknown session/.test(lowered)) {
      return {
        class: "session",
        message: "goose \u627E\u4E0D\u5230\u8BE5\u4F1A\u8BDD\u3002",
        repair: "\u5237\u65B0\u626B\u63CF\u540E\u91CD\u65B0\u9009\u62E9\u4F1A\u8BDD\uFF1B\u4F1A\u8BDD\u53EF\u80FD\u5DF2\u88AB goose session remove \u5220\u9664\u3002"
      };
    }
    if (/cannot use --session-id without --resume|invalid identifier/.test(lowered)) {
      return { class: "input", message: `goose \u62D2\u7EDD\u4E86\u672C\u6B21\u53C2\u6570\uFF1A${detail}`, repair: "\u8FD9\u662F\u9002\u914D\u5668\u7684\u53C2\u6570\u6784\u9020\u95EE\u9898\uFF0C\u8BF7\u8BB0\u5F55 issue \u5E76\u9644\u4E0A\u8BE5\u6B21\u72B6\u6001\u6587\u4EF6\u3002" };
    }
    if (/enoent|not recognized as an internal or external command|无法将.*识别为|no such file or directory/.test(lowered)) {
      return {
        class: "not-installed",
        message: "\u627E\u4E0D\u5230 goose \u53EF\u6267\u884C\u6587\u4EF6\u3002",
        repair: `\u5B89\u88C5 goose CLI\uFF08Windows\uFF1A${GOOSE_WINDOWS_INSTALL_COMMAND}\uFF09\uFF0C\u6216\u5728\u5361\u7247\u91CC\u586B\u5199 goose \u7684\u5B8C\u6574\u8DEF\u5F84\u3002`
      };
    }
    if (/no provider|provider.*not (configured|set)|api key|api_key|authentication|unauthori[sz]ed|\b401\b|credential/.test(lowered)) {
      return {
        class: "auth",
        message: "goose \u6CA1\u6709\u53EF\u7528\u7684\u6A21\u578B\u51ED\u636E\u3002",
        repair: "\u8FD0\u884C goose configure \u9009\u62E9 provider \u4E0E model\uFF0C\u6216\u5728\u8FD0\u884C Rabi \u7684\u73AF\u5883\u91CC\u8BBE\u7F6E\u5BF9\u5E94\u7684 provider \u51ED\u636E\u53D8\u91CF\u3002"
      };
    }
    if (/fail(ed)? to (parse|load).*config|config.*(invalid|parse|yaml)|permission denied.*config/.test(lowered)) {
      return {
        class: "config",
        message: "goose \u65E0\u6CD5\u52A0\u8F7D\u914D\u7F6E\u3002",
        repair: `\u68C0\u67E5 ${GOOSE_CONFIG_DOC_URL} \u63CF\u8FF0\u7684 config.yaml \u662F\u5426\u4E3A\u5408\u6CD5 YAML\u3002`
      };
    }
    if (/no such file or directory.*(dir|cwd)|cannot (change|open).*(directory|dir)|working dir/.test(lowered)) {
      return {
        class: "workspace",
        message: "goose \u65E0\u6CD5\u8FDB\u5165\u8BE5\u5DE5\u4F5C\u76EE\u5F55\u3002",
        repair: "\u786E\u8BA4\u5DE5\u4F5C\u76EE\u5F55\u4ECD\u5B58\u5728\uFF0C\u7136\u540E\u5728\u8BBE\u7F6E\u91CC\u91CD\u65B0\u9009\u62E9\u9879\u76EE\u76EE\u5F55\u3002"
      };
    }
    if (input.exitCode === 0) {
      if (statusSucceeded || !statusFailed) return void 0;
      return {
        class: "result",
        message: `goose \u62A5\u544A\u7684\u8FD0\u884C\u72B6\u6001\u662F ${input.status}\u3002`,
        repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u7684 stdout \u9884\u89C8\u4E0E goose \u65E5\u5FD7\uFF1B\u6A21\u578B\u4FA7\u5931\u8D25\u901A\u5E38\u9700\u8981\u5728 goose \u91CC\u91CD\u8BD5\u6216\u5207\u6362 provider\u3002"
      };
    }
    return {
      class: "turn",
      message: detail || `goose \u4EE5\u9000\u51FA\u7801 ${input.exitCode ?? "\u672A\u77E5"} \u7ED3\u675F\u3002`,
      repair: "\u67E5\u770B\u8BE5\u6B21\u6295\u9012\u7684\u72B6\u6001\u6587\u4EF6\u4E0E goose \u65E5\u5FD7\uFF0C\u786E\u8BA4 provider\u3001\u76EE\u5F55\u4E0E\u4F1A\u8BDD\u540E\u91CD\u8BD5\u3002"
    };
  }
  function firstLines(value, count = 4) {
    return value.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, count).join(" ");
  }
  function gooseInstallCommand(platform = process.platform) {
    return platform === "win32" ? GOOSE_WINDOWS_INSTALL_COMMAND : GOOSE_UNIX_INSTALL_COMMAND;
  }

  // src/plugins/io.rabiroute.agent.goose/src/gooseDiscovery.ts
  var MAX_SESSIONS = 2e3;
  var DEFAULT_SESSION_LIMIT = 500;
  function sqliteTimestampToIso(value) {
    if (typeof value === "number" && Number.isFinite(value) && value > 0) {
      const millis = value > 1e12 ? value : value * 1e3;
      const parsed2 = new Date(millis);
      return Number.isNaN(parsed2.getTime()) ? void 0 : parsed2.toISOString();
    }
    if (typeof value !== "string")
      return void 0;
    const trimmed = value.trim();
    if (!trimmed)
      return void 0;
    const sqliteUtc = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?$/.exec(trimmed);
    if (sqliteUtc) {
      const parsed2 = /* @__PURE__ */ new Date(`${sqliteUtc[1]}T${sqliteUtc[2]}.${(sqliteUtc[3] ?? "000").padEnd(3, "0").slice(0, 3)}Z`);
      return Number.isNaN(parsed2.getTime()) ? trimmed : parsed2.toISOString();
    }
    const parsed = new Date(trimmed);
    return Number.isNaN(parsed.getTime()) ? trimmed : parsed.toISOString();
  }
  var openGooseDatabaseSync = (file) => {
    const module = loadSqliteModule();
    return new module.DatabaseSync(file, { readOnly: true });
  };
  var cachedSqliteModule;
  function loadSqliteModule() {
    if (cachedSqliteModule)
      return cachedSqliteModule;
    try {
      const requireModule = (0, import_node_module.createRequire)(new URL("src/gooseDiscovery.js", __endpointModuleUrl).href);
      const loaded = requireModule("node:sqlite");
      if (typeof loaded?.DatabaseSync === "function") {
        cachedSqliteModule = { DatabaseSync: loaded.DatabaseSync };
        return cachedSqliteModule;
      }
    } catch {
    }
    throw new Error("\u5F53\u524D Node \u4E0D\u5305\u542B node:sqlite\uFF0C\u65E0\u6CD5\u53EA\u8BFB\u8BFB\u53D6 goose \u4F1A\u8BDD\u5E93\u3002");
  }
  function tableColumns(database, table) {
    try {
      const rows = database.prepare(`PRAGMA table_info(${table})`).all();
      const names = /* @__PURE__ */ new Set();
      for (const row of rows) {
        if (row && typeof row === "object") {
          const name = row.name;
          if (typeof name === "string" && name.trim())
            names.add(name.trim());
        }
      }
      return names;
    } catch {
      return /* @__PURE__ */ new Set(["id", "name", "working_dir", "created_at", "updated_at"]);
    }
  }
  function pickColumn(columns, candidates) {
    return candidates.find((name) => columns.has(name));
  }
  function readGooseSessionsFromSqlite(dbPath, options = {}) {
    const isFile = options.isFile ?? ((file) => {
      try {
        return import_node_fs2.default.statSync(file).isFile();
      } catch {
        return false;
      }
    });
    if (!isFile(dbPath))
      throw new Error(`goose \u4F1A\u8BDD\u5E93\u4E0D\u5B58\u5728\uFF1A${dbPath}`);
    const database = (options.open ?? openGooseDatabaseSync)(dbPath);
    try {
      const columns = tableColumns(database, "sessions");
      const idColumn = pickColumn(columns, ["id"]);
      if (!idColumn)
        throw new Error("goose \u4F1A\u8BDD\u5E93\u7F3A\u5C11 sessions.id \u5217\u3002");
      const nameColumn = pickColumn(columns, ["name"]);
      const userNamedColumn = pickColumn(columns, ["user_set_name"]);
      const workingDirColumn = pickColumn(columns, ["working_dir"]);
      const updatedColumn = pickColumn(columns, ["last_message_at", "updated_at", "created_at"]);
      const select = [
        `${idColumn} as id`,
        nameColumn ? `${nameColumn} as name` : void 0,
        userNamedColumn ? `${userNamedColumn} as user_set_name` : void 0,
        workingDirColumn ? `${workingDirColumn} as working_dir` : void 0,
        updatedColumn ? `${updatedColumn} as updated_at` : void 0
      ].filter(Boolean).join(", ");
      const order = pickColumn(columns, ["last_message_at", "updated_at", "created_at"]);
      const limit = Math.max(1, Math.min(MAX_SESSIONS, Math.trunc(options.limit ?? DEFAULT_SESSION_LIMIT) || DEFAULT_SESSION_LIMIT));
      const sql = `select ${select} from sessions${order ? ` order by ${order} desc` : ""} limit ${limit}`;
      const raw = database.prepare(sql).all();
      const rows = [];
      let skipped = 0;
      for (const item of raw) {
        if (!item || typeof item !== "object") {
          skipped += 1;
          continue;
        }
        const record = item;
        const id = typeof record.id === "string" ? record.id.trim() : "";
        if (!id) {
          skipped += 1;
          continue;
        }
        const rawName = typeof record.name === "string" ? record.name.trim() : "";
        const workingDir = typeof record.working_dir === "string" && record.working_dir.trim() ? record.working_dir.trim() : void 0;
        const updatedAt = sqliteTimestampToIso(record.updated_at);
        rows.push({
          id,
          name: rawName || id,
          ...workingDir ? { workingDir } : {},
          ...updatedAt ? { updatedAt } : {},
          userNamed: typeof record.user_set_name === "string" && record.user_set_name.trim().length > 0,
          source: "sqlite"
        });
      }
      return { rows, skipped };
    } finally {
      try {
        database.close();
      } catch {
      }
    }
  }
  function buildGooseSessionListArgs(limit) {
    const args = ["session", "list", "--format", "json"];
    const safeLimit = Number.isFinite(limit) && (limit ?? 0) > 0 ? Math.min(MAX_SESSIONS, Math.trunc(limit)) : void 0;
    if (safeLimit)
      args.push("--limit", String(safeLimit));
    return args;
  }
  async function readGooseSessionsFromCli(binPath, options) {
    const outcome = await options.runner({
      command: binPath,
      args: buildGooseSessionListArgs(options.limit),
      ...options.cwd ? { cwd: options.cwd } : {},
      timeoutMs: options.timeoutMs
    });
    if (outcome.timedOut)
      throw new Error("\u8BFB\u53D6 goose \u4F1A\u8BDD\u5217\u8868\u8D85\u65F6\u3002");
    if (outcome.code !== 0) {
      const detail = (outcome.stderr || outcome.stdout).split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(0, 3).join(" ");
      throw new Error(detail || `goose session list \u9000\u51FA\u7801 ${outcome.code}`);
    }
    return parseGooseSessionListJson(outcome.stdout);
  }
  function mergeGooseSessions(primary, secondary) {
    const merged = /* @__PURE__ */ new Map();
    for (const row of primary)
      if (!merged.has(row.id))
        merged.set(row.id, row);
    for (const row of secondary)
      if (!merged.has(row.id))
        merged.set(row.id, row);
    return [...merged.values()].sort((left, right) => (right.updatedAt ?? "").localeCompare(left.updatedAt ?? ""));
  }
  function normalizePath(value) {
    const resolved = import_node_path2.default.resolve(value).replace(/\\/g, "/").replace(/\/+$/, "");
    return process.platform === "win32" ? resolved.toLowerCase() : resolved;
  }
  function gooseProjectsFromSessions(sessions) {
    const seen = /* @__PURE__ */ new Map();
    for (const session of sessions) {
      const workingDir = session.workingDir?.trim();
      if (!workingDir)
        continue;
      const key = normalizePath(workingDir);
      if (!key || seen.has(key))
        continue;
      seen.set(key, { label: import_node_path2.default.basename(workingDir) || workingDir, path: workingDir, exists: import_node_fs2.default.existsSync(workingDir) });
    }
    return [...seen.values()];
  }
  async function probeVersion(binPath, runner, timeoutMs) {
    try {
      const outcome = await runner({ command: binPath, args: ["--version"], timeoutMs });
      if (outcome.timedOut || outcome.code !== 0)
        return void 0;
      return parseGooseVersion(`${outcome.stdout}
${outcome.stderr}`);
    } catch {
      return void 0;
    }
  }
  async function discoverGoose(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? ((file) => {
      try {
        return import_node_fs2.default.statSync(file).isFile();
      } catch {
        return false;
      }
    });
    const runner = options.runner;
    const launch = resolveGooseLaunch({ env, platform, isFile, ...options.bin?.trim() ? { configuredBin: options.bin.trim() } : {} });
    const installed = launch.kind === "file" ? isFile(launch.command) : isGooseCliInstalled({ env, platform, isFile });
    const paths = resolveGoosePaths({ env, platform, isFile });
    const config2 = readGooseConfigFile(paths.configFile, isFile);
    const auth = readGooseAuthState({ env, config: config2, keyringDisabled: Boolean(env.GOOSE_DISABLE_KEYRING?.trim()) });
    const warnings = [];
    const probeTimeout = Number(env.RABIROUTE_GOOSE_PROBE_TIMEOUT_MS);
    const timeoutMs = Number.isFinite(probeTimeout) && probeTimeout > 0 ? probeTimeout : 15e3;
    const sessionLimit = options.sessionLimit ?? DEFAULT_SESSION_LIMIT;
    let cliRows = [];
    let cliDropped = 0;
    let cliError;
    if (installed && runner) {
      try {
        const read = await readGooseSessionsFromCli(launch.command, { runner, timeoutMs, limit: sessionLimit });
        cliRows = read.rows;
        cliDropped = read.dropped;
      } catch (error) {
        cliError = error instanceof Error ? error.message : String(error);
      }
    }
    let sqliteRows = [];
    let sqliteError;
    if (paths.sessionsDbExists) {
      try {
        const read = readGooseSessionsFromSqlite(paths.sessionsDb, { limit: sessionLimit, isFile });
        sqliteRows = read.rows;
      } catch (error) {
        sqliteError = error instanceof Error ? error.message : String(error);
      }
    }
    const sessions = mergeGooseSessions(cliRows, sqliteRows);
    const sessionSource = cliRows.length ? "cli" : sqliteRows.length ? "sqlite" : "none";
    const version = installed && runner && options.includeVersion !== false ? await probeVersion(launch.command, runner, timeoutMs) : void 0;
    if (!installed) {
      warnings.unshift(`\u672A\u627E\u5230 goose \u53EF\u6267\u884C\u6587\u4EF6\u3002\u5B89\u88C5 goose CLI\uFF08Windows PowerShell\uFF09\uFF1A${gooseInstallCommand(platform)}\uFF1B\u88C5\u597D\u540E\u91CD\u542F RabiRoute \u518D\u70B9\u5237\u65B0\u3002`);
    }
    if (installed && runner && cliError)
      warnings.push(`goose session list \u8BFB\u53D6\u5931\u8D25\uFF1A${cliError}`);
    if (sqliteError)
      warnings.push(`\u8BFB\u53D6 ${paths.sessionsDb} \u5931\u8D25\uFF1A${sqliteError}`);
    if (!paths.sessionsDbExists && paths.relocated) {
      warnings.push(`GOOSE_PATH_ROOT \u6307\u5411 ${paths.root}\uFF0C\u4F46\u90A3\u91CC\u6CA1\u6709 sessions/sessions.db\u3002`);
    }
    if (!config2.exists)
      warnings.push(`\u6CA1\u6709\u627E\u5230 goose \u914D\u7F6E\u6587\u4EF6\uFF08\u671F\u671B ${paths.configFile}\uFF09\u3002\u8FD0\u884C goose configure \u5B8C\u6210 provider \u8BBE\u7F6E\u3002`);
    if (config2.exists && !config2.readable)
      warnings.push(`goose \u914D\u7F6E\u6587\u4EF6\u5B58\u5728\u4F46\u65E0\u6CD5\u8BFB\u53D6\uFF1A${paths.configFile}`);
    if (!auth.configured)
      warnings.push(auth.message);
    if (installed && !version && options.includeVersion !== false && !cliError) {
      warnings.push("\u5DF2\u627E\u5230 goose\uFF0C\u4F46\u6CA1\u6709\u8BFB\u5230\u7248\u672C\u53F7\uFF1B\u8BF7\u786E\u8BA4\u8BE5\u8DEF\u5F84\u53EF\u4EE5\u76F4\u63A5\u6267\u884C\u3002");
    }
    if (cliDropped)
      warnings.push(`\u6709 ${cliDropped} \u6761 goose \u4F1A\u8BDD\u7F3A\u5C11\u4F1A\u8BDD ID\uFF0C\u5DF2\u8DF3\u8FC7\u3002`);
    if (sessions.length === 0) {
      warnings.push(`\u8FD8\u6CA1\u6709\u8BFB\u5230\u4EFB\u4F55 goose \u4F1A\u8BDD\u3002\u5148\u5728 goose \u91CC\u521B\u5EFA\u5E76\u4F7F\u7528\u4E00\u4E2A\u4F1A\u8BDD\uFF0C\u7136\u540E\u5237\u65B0\u626B\u63CF\uFF08\u4F1A\u8BDD\u5E93\u671F\u671B\u8DEF\u5F84\uFF1A${paths.sessionsDb}\uFF09\u3002`);
    }
    if (env.GOOSE_DISABLE_KEYRING?.trim()) {
      warnings.push("GOOSE_DISABLE_KEYRING \u5DF2\u8BBE\u7F6E\uFF1A\u672C\u6B21 goose \u5B50\u8FDB\u7A0B\u4E0D\u4F1A\u8BFB\u53D6\u7CFB\u7EDF\u94A5\u5319\u4E32\uFF0C\u8BF7\u786E\u8BA4\u51ED\u636E\u6765\u81EA\u73AF\u5883\u53D8\u91CF\u6216 secrets.yaml\u3002");
    } else if (auth.configured) {
      warnings.push("goose \u9ED8\u8BA4\u7528\u7CFB\u7EDF\u94A5\u5319\u4E32\u8BFB\u53D6\u51ED\u636E\uFF1B\u65E0\u4EBA\u503C\u5B88\u6295\u9012\u82E5\u5361\u5728\u6388\u6743\u5F39\u7A97\uFF0C\u53EF\u5BF9\u8BE5\u8FDB\u7A0B\u8BBE\u7F6E GOOSE_DISABLE_KEYRING=1 \u5E76\u6539\u7528\u51ED\u636E\u73AF\u5883\u53D8\u91CF\u3002");
    }
    return {
      installed,
      launchKind: launch.kind,
      binPath: launch.command,
      ...version ? { version } : {},
      paths,
      config: config2,
      auth,
      sessions,
      projects: gooseProjectsFromSessions(sessions),
      sessionSource,
      dropped: cliDropped,
      warnings: warnings.filter(Boolean),
      ...sqliteError ? { sqliteError } : {},
      ...cliError ? { cliError } : {},
      sessionDbPresent: paths.sessionsDbExists,
      installCommand: gooseInstallCommand(platform)
    };
  }

  // src/plugins/io.rabiroute.agent.goose/src/gooseProbe.ts
  var import_node_child_process = __require("node:child_process");
  var spawnGooseProbe = ({ command, args, cwd, timeoutMs }) => new Promise((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const child = (0, import_node_child_process.spawn)(command, args, {
      ...cwd ? { cwd } : {},
      shell: false,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    const timer = setTimeout(() => {
      if (settled) return;
      try {
        child.kill();
      } catch {
      }
    }, timeoutMs);
    child.stdout?.on("data", (data) => {
      stdout += data.toString();
    });
    child.stderr?.on("data", (data) => {
      stderr += data.toString();
    });
    child.once("error", (error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(error);
    });
    child.once("close", (code, signal) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve({ stdout, stderr, code, signal, timedOut: code === null && signal === "SIGTERM" });
    });
  });

  // src/plugins/io.rabiroute.agent.goose/src/agentAdapters/gooseManagerApi.ts
  async function getGooseStatus() {
    const discovery = await discoverGoose({ runner: spawnGooseProbe });
    return {
      installed: discovery.installed,
      launchKind: discovery.launchKind,
      binPath: discovery.binPath,
      ...discovery.version ? { version: discovery.version } : {},
      configFile: discovery.paths.configFile,
      configFileExists: discovery.paths.configFileExists,
      secretsFile: discovery.paths.secretsFile,
      dataDir: discovery.paths.dataDir,
      sessionsDb: discovery.paths.sessionsDb,
      sessionDbPresent: discovery.sessionDbPresent,
      sessionSource: discovery.sessionSource,
      installCommand: discovery.installCommand,
      auth: discovery.auth,
      projectCount: discovery.projects.length,
      sessionCount: discovery.sessions.length,
      warnings: discovery.warnings
    };
  }

  // endpoint-host-owner:src/agentAdapters/managerNativeOperations.ts
  var owner2 = __endpointHostPorts.module("agentAdapters/managerNativeOperations");
  var filterNativeAgentThreads = owner2["filterNativeAgentThreads"];
  var pageNativeAgentThreadMessages = owner2["pageNativeAgentThreadMessages"];
  var nativeOperations = owner2["nativeOperations"];
  var commonManagerOperations = owner2["commonManagerOperations"];
  var createAgentScanOperations = owner2["createAgentScanOperations"];
  var bridgeOperations = owner2["bridgeOperations"];

  // src/plugins/io.rabiroute.agent.goose/src/gooseCli.ts
  var import_node_fs3 = __toESM(__require("node:fs"), 1);
  var import_promises = __toESM(__require("node:fs/promises"), 1);
  var import_node_path3 = __toESM(__require("node:path"), 1);
  var import_node_crypto = __require("node:crypto");
  var import_node_child_process2 = __require("node:child_process");

  // endpoint-host-owner:src/config.ts
  var owner3 = __endpointHostPorts.module("config");
  var runtimeLayout = owner3["runtimeLayout"];
  var defaultGroupNotificationTemplate = owner3["defaultGroupNotificationTemplate"];
  var defaultGroupAtNotificationTemplate = owner3["defaultGroupAtNotificationTemplate"];
  var defaultGroupDirectReplyNotificationTemplate = owner3["defaultGroupDirectReplyNotificationTemplate"];
  var defaultGroupIndirectReplyNotificationTemplate = owner3["defaultGroupIndirectReplyNotificationTemplate"];
  var defaultPrivateNotificationTemplate = owner3["defaultPrivateNotificationTemplate"];
  var defaultHeartbeatNotificationTemplate = owner3["defaultHeartbeatNotificationTemplate"];
  var defaultVoiceTranscriptNotificationTemplate = owner3["defaultVoiceTranscriptNotificationTemplate"];
  var parseMessageAdapterType = owner3["parseMessageAdapterType"];
  var parseMessageAdapterTypes = owner3["parseMessageAdapterTypes"];
  var normalizeRuntimeRouteProfiles = owner3["normalizeRuntimeRouteProfiles"];
  var config = owner3["config"];
  var setBotProfile = owner3["setBotProfile"];
  var rolePathsFor = owner3["rolePathsFor"];
  var rolePathsForRoute = owner3["rolePathsForRoute"];
  var isTargetGroup = owner3["isTargetGroup"];

  // endpoint-host-owner:src/shared/timeoutSettings.ts
  var owner4 = __endpointHostPorts.module("shared/timeoutSettings");
  var registerTimeoutCatalog = owner4["registerTimeoutCatalog"];
  var readRegisteredTimeoutCatalog = owner4["readRegisteredTimeoutCatalog"];
  var validateTimeoutOverrides = owner4["validateTimeoutOverrides"];
  var configureTimeouts = owner4["configureTimeouts"];
  var readTimeoutOverrides = owner4["readTimeoutOverrides"];
  var getTimeoutMs = owner4["getTimeoutMs"];

  // endpoint-host-owner:src/agentAdapters/stateReporter.ts
  var owner5 = __endpointHostPorts.module("agentAdapters/stateReporter");
  var reportAgentState = owner5["reportAgentState"];

  // endpoint-host-owner:src/runtime/windowsProcessTree.ts
  var owner6 = __endpointHostPorts.module("runtime/windowsProcessTree");
  var runWindowsTaskkill = owner6["runWindowsTaskkill"];
  var stopChildProcessTree = owner6["stopChildProcessTree"];

  // src/plugins/io.rabiroute.agent.goose/src/gooseCli.ts
  var GooseCliError = class extends Error {
    code;
    details;
    constructor(code, message, details) {
      super(message ?? code);
      this.name = "GooseCliError";
      this.code = code;
      if (details) this.details = details;
    }
  };
  var FAILURE_CODES = {
    "not-installed": "GOOSE_CLI_MISSING",
    auth: "GOOSE_AUTH_REQUIRED",
    config: "GOOSE_CONFIG_INVALID",
    session: "GOOSE_SESSION_NOT_FOUND",
    workspace: "GOOSE_WORKDIR_MISSING",
    timeout: "GOOSE_TIMEOUT",
    input: "GOOSE_CLI_ERROR",
    turn: "GOOSE_CLI_ERROR",
    result: "GOOSE_OUTPUT_UNREADABLE"
  };
  function runtimeConfig() {
    return config;
  }
  function envOrConfig(envValue, configuredValue) {
    return envValue?.trim() || configuredValue?.trim() || "";
  }
  function gooseSessionId() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_SESSION_ID, runtimeConfig().gooseSessionId);
  }
  function gooseSessionName() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_SESSION_NAME, runtimeConfig().gooseSessionName);
  }
  function gooseCwd() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_CWD, runtimeConfig().gooseCwd);
  }
  function gooseProvider() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_PROVIDER, runtimeConfig().gooseProvider);
  }
  function gooseModel() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_MODEL, runtimeConfig().gooseModel);
  }
  function gooseModeOverride() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_MODE, runtimeConfig().gooseMode);
  }
  function gooseBin() {
    return envOrConfig(__endpointEnvironment.RABIROUTE_GOOSE_BIN, runtimeConfig().gooseBin);
  }
  function gooseTimeoutMs() {
    const envValue = Number(__endpointEnvironment.RABIROUTE_GOOSE_TIMEOUT_MS);
    const routeValue = Number(runtimeConfig().gooseTimeoutMs);
    const selected = Number.isFinite(envValue) && envValue > 0 ? envValue : Number.isFinite(routeValue) && routeValue > 0 ? routeValue : 15 * 60 * 1e3;
    return getTimeoutMs("agent.goose.command", selected);
  }
  function gooseProbeTimeoutMs() {
    const envValue = Number(__endpointEnvironment.RABIROUTE_GOOSE_PROBE_TIMEOUT_MS);
    return getTimeoutMs("agent.goose.probe", Number.isFinite(envValue) && envValue > 0 ? envValue : 15e3);
  }
  var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
  function quoteCommandScriptArgument(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  }
  function waitForGooseProcess(child, timeoutMs, stopProcessTree = stopChildProcessTree) {
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let spawnError;
      let timedOut = false;
      let termination;
      const timer = setTimeout(() => {
        timedOut = true;
        termination = Promise.resolve().then(() => stopProcessTree(child));
        void termination.catch(() => {
        });
      }, timeoutMs);
      child.stdout?.on("data", (data) => {
        stdout += data.toString();
      });
      child.stderr?.on("data", (data) => {
        stderr += data.toString();
      });
      child.once("error", (error) => {
        spawnError = error;
      });
      child.once("close", async (code, signal) => {
        clearTimeout(timer);
        if (termination) {
          try {
            await termination;
          } catch (cause) {
            reject(new GooseCliError("GOOSE_TIMEOUT", `goose \u8D85\u65F6\u540E\u8FDB\u7A0B\u6811\u672A\u80FD\u7ED3\u675F\uFF1A${cause.message}`));
            return;
          }
        }
        if (spawnError) {
          reject(new GooseCliError("GOOSE_CLI_MISSING", `\u65E0\u6CD5\u542F\u52A8 goose\uFF1A${spawnError.message}`));
          return;
        }
        resolve({ stdout, stderr, code, signal, timedOut });
      });
    });
  }
  var spawnGoose = ({ command, args, cwd, stdin, env, timeoutMs }) => {
    const script = isWindowsCommandScript(command);
    const child = (0, import_node_child_process2.spawn)(
      script ? __endpointEnvironment.ComSpec || "cmd.exe" : command,
      script ? ["/d", "/s", "/c", `"${[command.replace(CMD_META, "^$1"), ...args.map(quoteCommandScriptArgument)].join(" ")}"`] : args,
      {
        cwd,
        shell: false,
        windowsHide: true,
        env: env ?? __endpointEnvironment,
        ...script ? { windowsVerbatimArguments: true } : {},
        stdio: ["pipe", "pipe", "pipe"]
      }
    );
    const outcome = waitForGooseProcess(child, timeoutMs);
    child.stdin?.on("error", () => {
    });
    child.stdin?.end(stdin ?? void 0);
    return outcome;
  };
  function stateFile(override) {
    const explicit = override?.trim();
    return explicit ? explicit : import_node_path3.default.join(config.dataDir, "goose-agent-state.json");
  }
  function goosePromptDir() {
    const explicit = __endpointEnvironment.RABIROUTE_GOOSE_PROMPT_DIR?.trim();
    return explicit ? import_node_path3.default.resolve(explicit) : import_node_path3.default.join(config.dataDir, "goose-prompts");
  }
  async function persistState(state, file) {
    const temporary = `${file}.${(0, import_node_crypto.randomUUID)()}.tmp`;
    try {
      await import_promises.default.mkdir(import_node_path3.default.dirname(file), { recursive: true });
      await import_promises.default.writeFile(temporary, JSON.stringify({ ...state, statePath: file }, null, 2), { encoding: "utf8", mode: 384 });
      await import_promises.default.rename(temporary, file);
    } catch (error) {
      await import_promises.default.rm(temporary, { force: true }).catch(() => {
      });
      throw new GooseCliError("GOOSE_STATE_UNAVAILABLE", `\u65E0\u6CD5\u5199\u5165\u6295\u9012\u72B6\u6001\u6587\u4EF6\uFF1A${error.message}`);
    }
  }
  async function readPersistedCount(file) {
    try {
      const value = JSON.parse(await import_promises.default.readFile(file, "utf8"));
      const count = value?.notificationCount;
      return typeof count === "number" && Number.isFinite(count) && count >= 0 ? count : 0;
    } catch {
      return 0;
    }
  }
  function truncate(value, maxLength = 1200) {
    const trimmed = value.trim();
    if (!trimmed) return void 0;
    return trimmed.length <= maxLength ? trimmed : `${trimmed.slice(0, maxLength)}...`;
  }
  function lookupGooseSessionWorkspace(sessionId, options = {}) {
    try {
      const paths = resolveGoosePaths();
      const dbPath = options.dbPath?.trim() || paths.sessionsDb;
      if (!import_node_fs3.default.existsSync(dbPath)) return { state: "unavailable", message: `goose \u4F1A\u8BDD\u5E93\u4E0D\u5B58\u5728\uFF1A${dbPath}` };
      const { rows } = readGooseSessionsFromSqlite(dbPath, { limit: 2e3 });
      const found = rows.find((row) => row.id === sessionId);
      if (!found) return { state: "missing" };
      if (!found.workingDir) return { state: "unavailable", message: "goose \u4F1A\u8BDD\u6CA1\u6709\u8BB0\u5F55 working_dir\u3002" };
      return { state: "found", workingDir: found.workingDir };
    } catch (error) {
      return { state: "unavailable", message: error instanceof Error ? error.message : String(error) };
    }
  }
  var deliveryQueue = Promise.resolve();
  function deliverGoose(request, options = {}) {
    const run = deliveryQueue.catch(() => void 0).then(() => {
      options.assertCurrent?.();
      return deliverInternal(request, options);
    });
    deliveryQueue = run.catch(() => void 0);
    return run;
  }
  function failureCodeFor(classification) {
    return FAILURE_CODES[classification];
  }
  async function deliverInternal(request, options) {
    const message = request.message;
    if (!message.trim()) throw new GooseCliError("GOOSE_CLI_ERROR", "\u6295\u9012\u5185\u5BB9\u4E3A\u7A7A\uFF0C\u672A\u6267\u884C goose\u3002");
    const launch = resolveGooseLaunch({ ...request.bin?.trim() ? { configuredBin: request.bin.trim() } : {} });
    const bin = launch.command;
    const statePath = stateFile(request.stateFile);
    const report = options.report ?? ((state) => {
      try {
        reportAgentState("goose", state);
      } catch {
      }
    });
    const provider = assertSafeGooseOptionValue("provider", request.provider ?? "");
    const model = assertSafeGooseOptionValue("model", request.model ?? "");
    const mode = request.mode?.trim() || "";
    const requestedSessionId = request.sessionId?.trim() || "";
    let sessionId = "";
    if (requestedSessionId) {
      try {
        sessionId = assertSafeGooseSessionId(requestedSessionId);
      } catch (error) {
        throw new GooseCliError("GOOSE_SESSION_REQUIRED", error instanceof Error ? error.message : String(error));
      }
    }
    const sessionName = assertSafeGooseSessionName(request.sessionName || "Rabi Session");
    const base = {
      agentAdapterType: "goose",
      owner: "goose-cli-session",
      bound: Boolean(sessionId),
      ...sessionId ? { monitorThreadId: sessionId } : {},
      monitorThreadName: sessionName,
      monitorThreadSource: bin,
      ...provider ? { provider } : {},
      ...model ? { model } : {},
      ...mode ? { gooseMode: mode } : {},
      statePath
    };
    let directory = request.directory?.trim() || "";
    let sessionLookup = "ok";
    if (sessionId) {
      const lookup = (request.lookupWorkspace ?? lookupGooseSessionWorkspace)(sessionId);
      if (lookup.state === "missing") {
        const failed = {
          ...base,
          bound: false,
          lastNotificationError: "goose \u627E\u4E0D\u5230\u8BE5\u4F1A\u8BDD\u3002",
          lastNotificationErrorCode: "GOOSE_SESSION_NOT_FOUND",
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        await persistState(failed, statePath).catch(() => {
        });
        report(failed);
        throw new GooseCliError("GOOSE_SESSION_NOT_FOUND", `goose \u627E\u4E0D\u5230\u4F1A\u8BDD ${sessionId}\uFF1B\u8BF7\u5728 Rabi \u8BBE\u7F6E\u91CC\u91CD\u65B0\u626B\u63CF\u5E76\u9009\u62E9\u4F1A\u8BDD\u3002`);
      }
      if (lookup.state === "found") {
        const sessionDir = lookup.workingDir;
        if (directory && import_node_path3.default.resolve(directory) !== import_node_path3.default.resolve(sessionDir)) sessionLookup = "degraded";
        directory = directory || sessionDir;
      } else if (!directory) {
        const failed = {
          ...base,
          bound: false,
          sessionLookup: "degraded",
          lastNotificationError: `\u65E0\u6CD5\u8BFB\u53D6\u4F1A\u8BDD\u76EE\u5F55\uFF1A${lookup.message}`,
          lastNotificationErrorCode: "GOOSE_CLI_ERROR",
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        await persistState(failed, statePath).catch(() => {
        });
        report(failed);
        throw new GooseCliError("GOOSE_WORKDIR_MISSING", `\u65E0\u6CD5\u8BFB\u53D6 goose \u4F1A\u8BDD\u76EE\u5F55\uFF0C\u4E14\u6CA1\u6709\u53EF\u7528\u7684\u5DE5\u4F5C\u76EE\u5F55\uFF1A${lookup.message}`);
      }
    }
    if (!directory) directory = process.cwd();
    if (!import_node_fs3.default.existsSync(directory) || !import_node_fs3.default.statSync(directory).isDirectory()) {
      const failed = {
        ...base,
        bound: false,
        lastNotificationError: `\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${directory}`,
        lastNotificationErrorCode: "GOOSE_WORKDIR_MISSING",
        lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
      };
      await persistState(failed, statePath).catch(() => {
      });
      report(failed);
      throw new GooseCliError("GOOSE_WORKDIR_MISSING", `goose \u7684\u5DE5\u4F5C\u76EE\u5F55\u4E0D\u5B58\u5728\uFF1A${directory}`);
    }
    const nativeSessionName = sessionId ? void 0 : `${sessionName.slice(0, 98)} [${(0, import_node_crypto.randomUUID)().slice(0, 18)}]`;
    const plan = buildGooseRunArgs({
      ...nativeSessionName ? { name: nativeSessionName } : { sessionId },
      ...provider ? { provider } : {},
      ...model ? { model } : {}
    });
    const promptPath = import_node_path3.default.join(goosePromptDir(), `${Date.now()}-${(0, import_node_crypto.randomUUID)().slice(0, 8)}.txt`);
    await import_promises.default.mkdir(import_node_path3.default.dirname(promptPath), { recursive: true });
    await import_promises.default.writeFile(promptPath, message, "utf8");
    const delivering = {
      ...base,
      bound: Boolean(sessionId),
      monitorProjectPath: directory,
      sessionMode: plan.mode,
      sessionLookup,
      ...nativeSessionName ? { nativeSessionName } : {},
      lastPromptPath: promptPath,
      notificationCount: await readPersistedCount(statePath)
    };
    report(delivering);
    const childEnv = { ...__endpointEnvironment };
    if (mode) childEnv.GOOSE_MODE = mode;
    let outcome;
    try {
      outcome = await (options.runner ?? spawnGoose)({
        command: bin,
        args: plan.args,
        cwd: directory,
        stdin: message,
        env: childEnv,
        timeoutMs: gooseTimeoutMs()
      });
    } catch (error) {
      if (error instanceof GooseCliError) {
        const failed = {
          ...delivering,
          bound: false,
          lastNotificationError: error.message,
          lastNotificationErrorCode: error.code,
          lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString()
        };
        await persistState(failed, statePath).catch(() => {
        });
        report(failed);
        throw error;
      }
      throw error;
    }
    const parsed = parseGooseRunOutput(outcome.stdout);
    if (outcome.timedOut || outcome.signal || outcome.code !== null && outcome.code !== 0 || parsed.unparsedText || parsed.status && /fail|error|cancel/i.test(parsed.status)) {
      const classified = classifyGooseFailure({
        exitCode: outcome.code,
        signal: outcome.signal,
        stderr: outcome.stderr,
        stdout: outcome.stdout,
        timedOut: outcome.timedOut,
        ...parsed.status ? { status: parsed.status } : {}
      });
      const failure2 = classified ?? { class: "result", message: "goose \u6CA1\u6709\u8FD4\u56DE\u53EF\u89E3\u6790\u7684\u6210\u529F\u7ED3\u679C\u3002", repair: "\u67E5\u770B\u72B6\u6001\u6587\u4EF6\u7684 stdout/stderr \u9884\u89C8\uFF0C\u786E\u8BA4 goose \u7248\u672C\u4E0E provider\u3002" };
      const code = failure2.class === "result" && parsed.unparsedText && !outcome.timedOut && !outcome.signal ? "GOOSE_OUTPUT_UNREADABLE" : failureCodeFor(failure2.class);
      const failed = {
        ...delivering,
        bound: false,
        lastNotificationError: `${failure2.message} ${failure2.repair}`.trim(),
        lastNotificationErrorCode: code,
        lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastExitCode: outcome.code,
        lastStdoutPreview: truncate(outcome.stdout, 2e3),
        lastStderrPreview: truncate(outcome.stderr, 2e3),
        ...parsed.status ? { lastStatus: parsed.status } : {},
        lastSessionId: sessionId || void 0
      };
      await persistState(failed, statePath).catch(() => {
      });
      report(failed);
      throw new GooseCliError(code, `${failure2.message} ${failure2.repair}`.trim(), { detail: failure2.message, class: failure2.class });
    }
    const replyPreview = parsed.responseText?.slice(0, 1200);
    const createdSessionId = nativeSessionName ? await (request.lookupCreatedSessionId ?? resolveCreatedSessionId)(nativeSessionName, directory) : "";
    const effectiveSessionId = sessionId || createdSessionId;
    if (!effectiveSessionId) {
      const message2 = `goose CLI \u5DF2\u9000\u51FA\uFF0C\u5C1A\u672A\u8BFB\u5230\u65B0\u4F1A\u8BDD ID\u3002\u8BF7\u5728 goose \u4E2D\u6838\u5BF9\u4F1A\u8BDD\u300C${nativeSessionName}\u300D\u3002`;
      const uncertain = {
        ...delivering,
        lastNotificationError: message2,
        lastNotificationErrorCode: "AGENT_DELIVERY_UNCONFIRMED",
        lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastExitCode: outcome.code
      };
      await persistState(uncertain, statePath).catch(() => {
      });
      report(uncertain);
      throw new GooseCliError("AGENT_DELIVERY_UNCONFIRMED", message2);
    }
    const delivered = {
      ...delivering,
      bound: Boolean(effectiveSessionId),
      ...effectiveSessionId ? { monitorThreadId: effectiveSessionId } : {},
      notificationCount: (delivering.notificationCount ?? 0) + 1,
      lastNotificationAt: (/* @__PURE__ */ new Date()).toISOString(),
      lastNotificationError: void 0,
      lastNotificationErrorCode: void 0,
      lastNotificationErrorAt: void 0,
      ...replyPreview ? { lastReplyPreview: replyPreview } : {},
      ...parsed.status ? { lastStatus: parsed.status } : {},
      ...parsed.totalTokens === void 0 ? {} : { lastTotalTokens: parsed.totalTokens },
      ...parsed.costUsd === void 0 ? {} : { lastCostUsd: parsed.costUsd },
      lastExitCode: outcome.code,
      ...effectiveSessionId ? { lastSessionId: effectiveSessionId } : {},
      ...parsed.unparsedText ? { lastStdoutPreview: truncate(parsed.unparsedText, 2e3) } : {}
    };
    await persistState(delivered, statePath);
    report(delivered);
    return {
      sessionId: effectiveSessionId,
      sessionName: delivered.monitorThreadName,
      directory,
      mode: plan.mode,
      ...replyPreview ? { replyPreview } : {},
      ...parsed.status ? { status: parsed.status } : {},
      ...parsed.totalTokens === void 0 ? {} : { totalTokens: parsed.totalTokens },
      ...parsed.costUsd === void 0 ? {} : { costUsd: parsed.costUsd },
      statePath
    };
  }
  async function resolveCreatedSessionId(name, directory) {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        const paths = resolveGoosePaths();
        if (import_node_fs3.default.existsSync(paths.sessionsDb)) {
          const { rows } = readGooseSessionsFromSqlite(paths.sessionsDb, { limit: 200 });
          const matches = rows.filter((row) => row.name === name && row.workingDir && import_node_path3.default.relative(directory, row.workingDir) === "");
          if (matches.length === 1) return matches[0].id;
          if (matches.length > 1) return "";
        }
      } catch {
        return "";
      }
      await new Promise((resolve) => {
        setTimeout(resolve, 250);
      });
    }
    return "";
  }
  function gooseDeliveryConfiguration() {
    return {
      sessionId: gooseSessionId() || void 0,
      sessionName: gooseSessionName() || void 0,
      directory: gooseCwd() || void 0,
      provider: gooseProvider() || void 0,
      model: gooseModel() || void 0,
      mode: gooseModeOverride() || void 0,
      bin: gooseBin() || void 0
    };
  }

  // src/plugins/io.rabiroute.agent.goose/src/gooseNativeThreads.ts
  function parseGooseThreadExport(text, sessionId) {
    const exported = JSON.parse(text);
    if (exported?.id !== sessionId) throw new Error("goose returned a different session from the one requested.");
    const summary = {
      id: sessionId,
      title: typeof exported.name === "string" ? exported.name : sessionId,
      cwd: typeof exported.working_dir === "string" ? exported.working_dir : void 0,
      updatedAt: typeof exported.updated_at === "string" ? exported.updated_at : void 0,
      archived: Boolean(exported.archived_at)
    };
    const conversation = exported.conversation;
    const messages = Array.isArray(conversation) ? conversation : conversation?.messages;
    if (conversation != null && !Array.isArray(messages)) throw new Error("This goose conversation export format is unsupported.");
    const entries = (Array.isArray(messages) ? messages : []).flatMap((row, index) => {
      if (row?.role !== "user" && row?.role !== "assistant" || row.metadata?.userVisible === false || row.metadata?.user_visible === false) return [];
      const role = row.role;
      const content = Array.isArray(row.content) ? row.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n") : "";
      if (!content.trim()) return [];
      const date = typeof row.created === "number" ? new Date(row.created < 1e12 ? row.created * 1e3 : row.created) : void 0;
      const timestamp = date && Number.isFinite(date.getTime()) ? date.toISOString() : void 0;
      return [{ sequence: index + 1, record: { type: "message", role, content, timestamp } }];
    });
    return { summary, entries };
  }
  async function exportGooseThread(sessionId) {
    const id = assertSafeGooseSessionId(sessionId);
    const { bin } = gooseDeliveryConfiguration();
    const { command } = resolveGooseLaunch({ configuredBin: bin });
    const result = await spawnGoose({ command, args: ["session", "export", "--session-id", id, "--format", "json"], timeoutMs: gooseProbeTimeoutMs() });
    if (result.timedOut) throw new Error("goose session export timed out.");
    if (result.code !== 0) throw new Error("goose could not export the requested session. Check that the same session opens in goose.");
    return parseGooseThreadExport(result.stdout, id);
  }
  function createGooseNativeThreadOperations(readOnly) {
    return {
      "threads.list": async (input, invocation) => {
        invocation?.assertCurrent?.();
        const discovery = await discoverGoose({ runner: spawnGoose, bin: gooseDeliveryConfiguration().bin, includeVersion: false, sessionLimit: 2e3 });
        invocation?.assertCurrent?.();
        return filterNativeAgentThreads(discovery.sessions.map((session) => ({
          id: session.id,
          title: session.name,
          cwd: session.workingDir,
          updatedAt: session.updatedAt
        })), input);
      },
      "threads.read": async ({ threadId }, invocation) => {
        invocation?.assertCurrent?.();
        const thread = await exportGooseThread(threadId);
        invocation?.assertCurrent?.();
        return thread.summary;
      },
      "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
        invocation?.assertCurrent?.();
        const thread = await exportGooseThread(sessionId);
        invocation?.assertCurrent?.();
        return pageNativeAgentThreadMessages(sessionId, "goose-cli-native-export", thread.entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
        const assertCurrent = () => {
          invocation?.signal?.throwIfAborted();
          invocation?.assertCurrent?.();
          if (readOnly()) throw new Error("Manager is read-only.");
        };
        assertCurrent();
        if (imagePaths?.length) throw new Error("goose session delivery currently accepts text.");
        const { summary } = await exportGooseThread(threadId);
        if (!summary.cwd || summary.archived || normalizeComparablePath(summary.cwd) !== normalizeComparablePath(cwd)) {
          throw new Error("goose session is unavailable in the selected workspace.");
        }
        const receipt = await deliverGoose({ ...gooseDeliveryConfiguration(), sessionId: threadId, directory: summary.cwd, message: prompt }, { assertCurrent });
        return { threadId: receipt.sessionId, acceptedBy: "goose_cli", transport: "process" };
      }
    };
  }

  // endpoint-host-owner:src/shared/agentProviderControlContract.ts
  var owner7 = __endpointHostPorts.module("shared/agentProviderControlContract");
  var createAgentProviderControlOperationContract = owner7["createAgentProviderControlOperationContract"];

  // src/plugins/io.rabiroute.agent.goose/src/manager/gooseControlOperations.ts
  var json = (schema) => ({ mediaType: "application/json", schema });
  var failure = {
    type: "object",
    additionalProperties: false,
    required: ["ok"],
    properties: { ok: { const: false }, error: { type: "string" } }
  };
  function createGooseControlOperations(context) {
    return [
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.goose.status",
          "GET",
          "/api/agent/goose-status",
          "Read goose executable discovery, configuration file, provider/model selection and the read-only session inventory without starting a model turn.",
          {
            "200": json({
              type: "object",
              additionalProperties: true,
              required: ["installed", "binPath", "configFile", "auth"],
              properties: {
                installed: { type: "boolean" },
                launchKind: { type: "string" },
                binPath: { type: "string" },
                version: { type: "string" },
                configFile: { type: "string" },
                configFileExists: { type: "boolean" },
                secretsFile: { type: "string" },
                dataDir: { type: "string" },
                sessionsDb: { type: "string" },
                sessionDbPresent: { type: "boolean" },
                sessionSource: { type: "string" },
                installCommand: { type: "string" },
                auth: { type: "object", additionalProperties: true },
                projectCount: { type: "integer", minimum: 0 },
                sessionCount: { type: "integer", minimum: 0 },
                warnings: { type: "array", items: { type: "string" } }
              }
            }),
            "500": json(failure)
          },
          {
            mode: "read",
            description: "Read native executable discovery, the existing goose configuration and the read-only session inventory; never installs packages, logs in, writes the database or executes prompts."
          },
          {
            strategy: "repeatable-read",
            description: `Read the same native status again. A discovered executable or a saved provider does not prove a new goose turn executed. Install goose from ${GOOSE_INSTALL_DOC_URL} and configure a provider with goose configure.`
          }
        ),
        handler: async () => {
          try {
            return { status: 200, body: await context.getGooseStatus() };
          } catch (error) {
            return { status: 500, body: { ok: false, error: error instanceof Error ? error.message : String(error) } };
          }
        }
      }
    ];
  }

  // src/plugins/io.rabiroute.agent.goose/src/agentAdapters/gooseManagerProvider.ts
  function createManager(options, descriptor, _signal) {
    return {
      operations: {
        ...createGooseNativeThreadOperations(() => options.host.readOnly()),
        ...commonManagerOperations(options, descriptor, _signal, { model: "gooseModel" }),
        "status": () => getGooseStatus()
      },
      apiOperations: (invoke) => [
        ...createAgentScanOperations(descriptor.type, {
          gooseLimit: 100,
          gooseOffset: 0,
          gooseQuery: null,
          gooseBin: null
        }, invoke),
        ...createGooseControlOperations({ getGooseStatus: () => invoke("status", {}) })
      ]
    };
  }
  return __toCommonJS(endpoint_entry_exports);
})();

return endpointImplementation;
}
