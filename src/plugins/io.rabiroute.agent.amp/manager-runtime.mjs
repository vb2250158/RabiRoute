// Generated from the endpoint-owned sources. Shared owners enter through host ports.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const hostModules = ["agentAdapters/managerNativeOperations","agentAdapters/managerScanShared","runtime/windowsProcessTree","shared/agentProviderControlContract","shared/filePersistence","shared/npmCli","shared/timeoutSettings"];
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

  // endpoint-host-owner:src/shared/timeoutSettings.ts
  var owner = __endpointHostPorts.module("shared/timeoutSettings");
  var registerTimeoutCatalog = owner["registerTimeoutCatalog"];
  var readRegisteredTimeoutCatalog = owner["readRegisteredTimeoutCatalog"];
  var validateTimeoutOverrides = owner["validateTimeoutOverrides"];
  var configureTimeouts = owner["configureTimeouts"];
  var readTimeoutOverrides = owner["readTimeoutOverrides"];
  var getTimeoutMs = owner["getTimeoutMs"];

  // src/plugins/io.rabiroute.agent.amp/src/manager/ampControlService.ts
  var import_node_child_process = __require("node:child_process");
  var import_node_fs2 = __toESM(__require("node:fs"), 1);
  var import_node_path2 = __toESM(__require("node:path"), 1);

  // endpoint-host-owner:src/shared/npmCli.ts
  var owner2 = __endpointHostPorts.module("shared/npmCli");
  var resolveNpmCli = owner2["resolveNpmCli"];

  // endpoint-host-owner:src/runtime/windowsProcessTree.ts
  var owner3 = __endpointHostPorts.module("runtime/windowsProcessTree");
  var runWindowsTaskkill = owner3["runWindowsTaskkill"];
  var stopChildProcessTree = owner3["stopChildProcessTree"];

  // src/plugins/io.rabiroute.agent.amp/src/ampContract.ts
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);
  var AMP_CLI_PACKAGE = "@ampcode/cli";
  var AMP_DIRECT_INSTALL_COMMAND = "curl -fsSL https://ampcode.com/install.sh | bash";
  var AMP_NPM_INSTALL_COMMAND = `npm install -g ${AMP_CLI_PACKAGE}`;
  var AMP_DOC_URL = "https://ampcode.com/docs/cli";
  var AMP_EXECUTE_DOC_URL = "https://ampcode.com/docs/cli/execute-mode";
  var AMP_THREADS_DOC_URL = "https://ampcode.com/docs/threads";
  var AMP_SETTINGS_DOC_URL = "https://ampcode.com/docs/cli/settings";
  var AMP_ACCESS_TOKEN_PREFIX = "sgamp_";
  var AMP_THREAD_ID_PATTERN = /^T-[A-Za-z0-9][A-Za-z0-9._-]*$/;
  var AMP_THREAD_URL_PATTERN = /ampcode\.com\/threads\/(T-[A-Za-z0-9._-]+)/i;
  var AMP_THREAD_EXPORT_SUFFIX = /\.(?:md|json)$/i;
  function defaultIsFile(filePath) {
    try {
      return import_node_fs.default.statSync(filePath).isFile();
    } catch {
      return false;
    }
  }
  function normalizeAmpThreadId(value) {
    if (typeof value !== "string") return "";
    const trimmed = value.trim();
    if (!trimmed) return "";
    const fromUrl = AMP_THREAD_URL_PATTERN.exec(trimmed);
    const candidate = (fromUrl?.[1] ?? trimmed).replace(AMP_THREAD_EXPORT_SUFFIX, "");
    return AMP_THREAD_ID_PATTERN.test(candidate) ? candidate : "";
  }
  function resolveAmpConfigDir(env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    const xdg = env.XDG_CONFIG_HOME?.trim();
    const base = xdg && import_node_path.default.isAbsolute(xdg) ? xdg : import_node_path.default.join(home, ".config");
    return import_node_path.default.join(base, "amp");
  }
  function resolveAmpInstallHome(env = __endpointEnvironment, home = import_node_os.default.homedir()) {
    const configured = env.AMP_HOME?.trim();
    return configured ? import_node_path.default.normalize(configured) : import_node_path.default.join(home, ".amp");
  }
  function ampCandidatePaths(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const home = options.home ?? import_node_os.default.homedir();
    const candidates = [];
    const push = (value) => {
      if (!value) return;
      const normalized = import_node_path.default.normalize(value);
      if (!candidates.some((item) => item.toLowerCase() === normalized.toLowerCase())) candidates.push(normalized);
    };
    const installHome = resolveAmpInstallHome(env, home);
    const binaryName = platform === "win32" ? "amp.exe" : "amp";
    push(import_node_path.default.join(installHome, "bin", binaryName));
    push(import_node_path.default.join(installHome, "bin", "amp"));
    if (platform === "win32") {
      const npmRoots = [
        env.APPDATA?.trim() ? import_node_path.default.join(env.APPDATA.trim(), "npm") : void 0,
        env.LOCALAPPDATA?.trim() ? import_node_path.default.join(env.LOCALAPPDATA.trim(), "npm") : void 0,
        env.ProgramFiles?.trim() ? import_node_path.default.join(env.ProgramFiles.trim(), "nodejs") : void 0,
        env.npm_config_prefix?.trim()
      ];
      for (const root of npmRoots) {
        if (!root) continue;
        for (const name of ["amp.cmd", "amp.exe", "amp.ps1", "amp"]) push(import_node_path.default.join(root, name));
        push(import_node_path.default.join(root, "node_modules", "@ampcode", "cli", "bin", "amp.exe"));
        push(import_node_path.default.join(root, "node_modules", "@sourcegraph", "amp", "bin", "amp.exe"));
      }
      return candidates;
    }
    const prefix = env.npm_config_prefix?.trim();
    if (prefix) push(import_node_path.default.join(prefix, "bin", "amp"));
    push(import_node_path.default.join(home, ".local", "bin", "amp"));
    push("/usr/local/bin/amp");
    push("/opt/homebrew/bin/amp");
    push(import_node_path.default.join(home, ".bun", "bin", "amp"));
    return candidates;
  }
  function findAmpOnPath(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const pathValue = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    const names = platform === "win32" ? ["amp.exe", "amp.cmd", "amp.bat", "amp"] : ["amp"];
    for (const directory of pathValue.split(platform === "win32" ? ";" : ":")) {
      const trimmed = directory.trim().replace(/^"(.*)"$/, "$1");
      if (!trimmed) continue;
      for (const name of names) {
        const candidate = import_node_path.default.join(trimmed, name);
        if (isFile(candidate)) return candidate;
      }
    }
    return void 0;
  }
  function resolveAmpLaunch(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = options.isFile ?? defaultIsFile;
    const configured = env.AMP_CLI_BIN?.trim();
    if (configured) {
      return { command: import_node_path.default.normalize(configured), found: isFile(configured), source: "configured" };
    }
    for (const candidate of ampCandidatePaths({ ...options, env, platform })) {
      if (isFile(candidate)) return { command: candidate, found: true, source: "detected" };
    }
    const onPath = findAmpOnPath({ ...options, env, platform, isFile });
    if (onPath) return { command: onPath, found: true, source: "path" };
    return { command: platform === "win32" ? "amp.cmd" : "amp", found: false, source: "default" };
  }
  function readAmpAuthEvidence(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const home = options.home ?? import_node_os.default.homedir();
    const isDirectory = (directory) => {
      try {
        return import_node_fs.default.statSync(directory).isDirectory();
      } catch {
        return false;
      }
    };
    const configDir = resolveAmpConfigDir(env, home);
    const installHome = resolveAmpInstallHome(env, home);
    const key = env.AMP_API_KEY?.trim() ?? "";
    const settingsFiles = [];
    for (const name of ["settings.json", "settings.jsonc"]) {
      const candidate = import_node_path.default.join(configDir, name);
      try {
        if (import_node_fs.default.statSync(candidate).isFile()) settingsFiles.push(candidate);
      } catch {
      }
    }
    return {
      apiKeyPresent: key.length > 0,
      apiKeyLooksLikeAccessToken: key.startsWith(AMP_ACCESS_TOKEN_PREFIX),
      configDir,
      configDirExists: isDirectory(configDir),
      settingsFiles,
      installHome,
      installHomeExists: isDirectory(installHome)
    };
  }
  function parseAmpAccountList(stdout) {
    const lines = stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
    if (lines.length === 0) return { hasAccounts: false, accountRows: 0, unparsedHint: "amp account list \u6CA1\u6709\u8F93\u51FA\u3002" };
    const emptyHint = lines.find((line) => /no (?:saved )?accounts|not (?:logged|signed) in|no active account|no accounts found/i.test(line));
    if (emptyHint) return { hasAccounts: false, accountRows: 0, emptyHint };
    const accountRows = lines.filter((line) => /@/.test(line) || /\b(?:user|account|email)\b/i.test(line)).length;
    if (accountRows === 0) return { hasAccounts: false, accountRows: 0, unparsedHint: lines[0].slice(0, 200) };
    return { hasAccounts: true, accountRows };
  }
  function parseAmpVersion(stdout) {
    return stdout.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? "";
  }
  var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
  function commandScriptArgument(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  }
  function isWindowsCommandScript(command, platform = process.platform) {
    if (platform !== "win32") return false;
    const extension = import_node_path.default.extname(command).toLowerCase();
    return extension === ".cmd" || extension === ".bat";
  }
  function buildAmpInvocation(binary, args, options = {}) {
    const platform = options.platform ?? process.platform;
    if (!isWindowsCommandScript(binary, platform)) {
      return { command: binary, args: [...args], verbatim: false, scriptShim: false };
    }
    const commandLine = [binary.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ");
    return {
      command: options.comSpec || __endpointEnvironment.ComSpec || "cmd.exe",
      args: ["/d", "/s", "/c", `"${commandLine}"`],
      verbatim: true,
      scriptShim: true
    };
  }

  // src/plugins/io.rabiroute.agent.amp/src/manager/ampControlService.ts
  function resolveAmpInstallNpmCli(options = {}) {
    const execPath = options.execPath ?? process.execPath;
    const env = options.env ?? __endpointEnvironment;
    const platform = options.platform ?? process.platform;
    const isFile = (filename) => {
      try {
        return import_node_fs2.default.statSync(filename).isFile();
      } catch {
        return false;
      }
    };
    try {
      return resolveNpmCli({ execPath, env, platform, isFile });
    } catch (error) {
      if (env.npm_execpath?.trim()) throw error;
    }
    const paths = platform === "win32" ? import_node_path2.default.win32 : import_node_path2.default.posix;
    const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    for (const entry of configuredPath.split(platform === "win32" ? /;(?=(?:[^"]*"[^"]*")*[^"]*$)/ : ":")) {
      const directory = entry.trim().replace(/^"(.*)"$/, "$1");
      if (!directory) continue;
      for (const name of platform === "win32" ? ["npm.cmd", "npm"] : ["npm"]) {
        const shim = paths.resolve(directory, name);
        if (!isFile(shim)) continue;
        let actual;
        try {
          actual = import_node_fs2.default.realpathSync(shim);
        } catch {
          continue;
        }
        if (paths.basename(actual) === "npm-cli.js" && isFile(actual)) return actual;
        if (platform === "win32") {
          try {
            return resolveNpmCli({ execPath: paths.join(paths.dirname(actual), "node.exe"), env: {}, platform, isFile });
          } catch {
          }
        }
      }
    }
    throw new Error("npm CLI was not found beside Node or on the configured PATH. Repair the local Node/npm installation before installing Amp CLI.");
  }
  var AmpControlProcessScope = class {
    constructor(stopProcessTree = stopChildProcessTree) {
      this.stopProcessTree = stopProcessTree;
    }
    stopProcessTree;
    children = /* @__PURE__ */ new Map();
    closures = /* @__PURE__ */ new WeakMap();
    accepting = true;
    stopFlight;
    track(child) {
      const closed = new Promise((resolve) => child.once("close", () => {
        this.children.delete(child);
        resolve();
      }));
      this.children.set(child, closed);
      this.closures.set(child, closed);
      if (!this.accepting) {
        void this.terminate(child).catch(() => {
        });
        throw new Error("Amp provider control plugin is stopping.");
      }
      return child;
    }
    assertAccepting() {
      if (!this.accepting) throw new Error("Amp provider control plugin is stopping.");
    }
    join(child) {
      const closed = this.closures.get(child);
      if (!closed) throw new Error("Amp provider process is not owned by this scope.");
      return closed;
    }
    async terminate(child) {
      try {
        await this.stopProcessTree(child);
      } catch (error) {
        if (child.exitCode === null && !child.kill()) throw error;
      }
      await this.join(child);
    }
    stop() {
      this.accepting = false;
      return this.stopFlight ??= this.stopOwnedProcesses();
    }
    async stopOwnedProcesses() {
      while (this.children.size) {
        const outcomes = await Promise.allSettled([...this.children.keys()].map((child) => this.terminate(child)));
        const failures = outcomes.flatMap((outcome) => outcome.status === "rejected" ? [outcome.reason] : []);
        if (failures.length) throw new AggregateError(failures, "Amp provider process cleanup failed.");
      }
    }
  };
  var AmpControlService = class {
    constructor(dependencies = {}) {
      this.dependencies = dependencies;
      this.scope = dependencies.scope ?? new AmpControlProcessScope();
    }
    dependencies;
    scope;
    async install() {
      this.scope.assertAccepting();
      let child;
      try {
        return await new Promise((resolve, reject) => {
          const execute = this.dependencies.execInstall ?? ((callback) => {
            const environment = { ...__endpointEnvironment };
            const executable = process.execPath;
            const npmCli = resolveAmpInstallNpmCli({ execPath: executable, env: environment });
            this.scope.assertAccepting();
            return (0, import_node_child_process.execFile)(executable, [npmCli, "install", "-g", AMP_CLI_PACKAGE], {
              shell: false,
              windowsHide: true,
              timeout: getTimeoutMs("backend.manager.ampControlService.install.execFile.timeout", 18e4),
              env: environment
            }, callback);
          });
          this.scope.assertAccepting();
          child = execute((error, stdout, stderr) => error ? reject(Object.assign(error, { stdout, stderr })) : resolve({ stdout, stderr }));
          this.scope.track(child);
          child.once("error", reject);
        });
      } finally {
        if (child) await this.scope.join(child);
      }
    }
    async stop() {
      await this.scope.stop();
    }
  };

  // endpoint-host-owner:src/shared/agentProviderControlContract.ts
  var owner4 = __endpointHostPorts.module("shared/agentProviderControlContract");
  var createAgentProviderControlOperationContract = owner4["createAgentProviderControlOperationContract"];

  // src/plugins/io.rabiroute.agent.amp/src/manager/ampControlOperations.ts
  var json = (schema) => ({ mediaType: "application/json", schema });
  var failure = {
    type: "object",
    additionalProperties: false,
    required: ["ok"],
    properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } }
  };
  function createAmpControlOperations(context) {
    return [
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.amp.install",
          "POST",
          "/api/agent/amp-install",
          `Install the existing global ${AMP_NPM_INSTALL_COMMAND} package through its native process owner.`,
          {
            "200": json({
              type: "object",
              additionalProperties: false,
              required: ["ok", "stdout", "stderr"],
              properties: { ok: { const: true }, stdout: { type: "string" }, stderr: { type: "string" } }
            }),
            "500": json(failure)
          },
          {
            mode: "global-package-install",
            description: "Run the native npm global installation once, with its existing 180-second process timeout; wait for actual process and stdio close before completing or retiring."
          },
          {
            strategy: "inspect-installation-no-replay",
            receiptPath: "/api/agent/amp-status",
            description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation."
          },
          true
        ),
        handler: async (input) => {
          try {
            input.signal?.throwIfAborted();
            const { stdout = "", stderr = "" } = await context.installAmpCli();
            return { status: 200, body: { ok: true, stdout: stdout.trim(), stderr: stderr.trim() } };
          } catch (error) {
            const detail = error;
            return {
              status: 500,
              body: {
                ok: false,
                ...detail?.message === void 0 ? {} : { error: detail.message },
                ...detail?.stderr === void 0 ? {} : { stderr: detail.stderr }
              }
            };
          }
        }
      },
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.amp.status",
          "GET",
          "/api/agent/amp-status",
          "Read the existing Amp CLI executable discovery, saved credential evidence and account list without starting a turn.",
          {
            "200": json({
              type: "object",
              additionalProperties: true,
              required: ["installed", "binPath", "loggedIn", "authMessage"],
              properties: {
                installed: { type: "boolean" },
                binPath: { type: "string" },
                launchSource: { type: "string" },
                version: { type: "string" },
                loggedIn: { type: "boolean" },
                authMethod: { type: "string" },
                authMessage: { type: "string" },
                authDetails: { type: "array", items: { type: "string" } },
                configDir: { type: "string" },
                settingsFiles: { type: "array", items: { type: "string" } },
                installHome: { type: "string" },
                installHomeExists: { type: "boolean" },
                installCommands: { type: "object", additionalProperties: true },
                docsUrl: { type: "string" },
                threadUrlPrefix: { type: "string" },
                warnings: { type: "array", items: { type: "string" } }
              }
            }),
            "500": json(failure)
          },
          {
            mode: "read",
            description: "Read native executable discovery, Amp user settings evidence and `amp account list`; does not install packages, log in or execute prompts."
          },
          {
            strategy: "repeatable-read",
            description: `Read the same native status again. A discovered executable or saved account does not prove a new Agent prompt was executed. Install with ${AMP_NPM_INSTALL_COMMAND}; see ${AMP_DOC_URL}.`
          }
        ),
        handler: async () => {
          try {
            return { status: 200, body: await context.getAmpCliStatus() };
          } catch (error) {
            return { status: 500, body: { ok: false, error: String(error) } };
          }
        }
      }
    ];
  }

  // src/plugins/io.rabiroute.agent.amp/src/agentAdapters/ampManagerApi.ts
  var import_node_path3 = __toESM(__require("node:path"), 1);
  var import_node_child_process2 = __require("node:child_process");

  // endpoint-host-owner:src/agentAdapters/managerScanShared.ts
  var owner5 = __endpointHostPorts.module("agentAdapters/managerScanShared");
  var agentScanManifestFields = owner5["agentScanManifestFields"];
  var getRuntimeList = owner5["getRuntimeList"];
  var normalizeComparablePath = owner5["normalizeComparablePath"];
  var projectOptionsFromPaths = owner5["projectOptionsFromPaths"];
  var checkHttpEndpoint = owner5["checkHttpEndpoint"];
  var collectAgentCwdOptions = owner5["collectAgentCwdOptions"];

  // endpoint-host-owner:src/shared/filePersistence.ts
  var owner6 = __endpointHostPorts.module("shared/filePersistence");
  var acquireFileLockSync = owner6["acquireFileLockSync"];
  var withFileLockSync = owner6["withFileLockSync"];
  var renameFileWithRetry = owner6["renameFileWithRetry"];
  var atomicWriteFileSync = owner6["atomicWriteFileSync"];

  // src/plugins/io.rabiroute.agent.amp/src/agentAdapters/ampManagerApi.ts
  function runAmpProbeCommand(command, args, timeoutMs, verbatim) {
    return new Promise((resolve, reject) => {
      (0, import_node_child_process2.execFile)(command, args, {
        timeout: timeoutMs,
        windowsHide: true,
        ...verbatim ? { windowsVerbatimArguments: true } : {}
      }, (error, stdout, stderr) => {
        if (error) {
          reject(Object.assign(error, { stdout: String(stdout ?? ""), stderr: String(stderr ?? "") }));
          return;
        }
        resolve({ stdout: String(stdout ?? ""), stderr: String(stderr ?? "") });
      });
    });
  }
  function clip(value, maxLength = 400) {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
  }
  async function probeAmpCli(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const launch = resolveAmpLaunch({ env, platform: options.platform, home: options.home, isFile: options.isFile });
    const evidence = readAmpAuthEvidence({ env, platform: options.platform, home: options.home });
    const run = options.run ?? runAmpProbeCommand;
    const warnings = [];
    const authDetails = [];
    if (evidence.apiKeyPresent) {
      authDetails.push("\u5DF2\u53D1\u73B0\u73AF\u5883\u53D8\u91CF AMP_API_KEY\u3002");
      if (!evidence.apiKeyLooksLikeAccessToken) {
        warnings.push(`AMP_API_KEY \u4E0D\u662F\u4EE5 ${AMP_ACCESS_TOKEN_PREFIX} \u5F00\u5934\uFF1AAmp \u53EA\u63A5\u53D7 Settings \u91CC\u521B\u5EFA\u7684\u8BBF\u95EE\u4EE4\u724C\uFF0Camp login \u4FDD\u5B58\u7684\u77ED\u671F\u4F1A\u8BDD\u4EE4\u724C\u65E0\u6CD5\u4ECE\u73AF\u5883\u53D8\u91CF\u4F7F\u7528\u3002`);
      }
    }
    if (evidence.settingsFiles.length > 0) {
      authDetails.push(`\u5DF2\u53D1\u73B0 Amp \u7528\u6237\u8BBE\u7F6E\uFF1A${evidence.settingsFiles.map((file) => import_node_path3.default.basename(file)).join("\u3001")}\uFF08\u4E0D\u5305\u542B\u767B\u5F55\u51ED\u636E\uFF09\u3002`);
    }
    if (evidence.installHomeExists) authDetails.push(`\u5DF2\u53D1\u73B0\u76F4\u88C5\u76EE\u5F55\uFF1A${evidence.installHome}\u3002`);
    if (!launch.found) {
      return {
        installed: false,
        binPath: "",
        launchSource: launch.source,
        version: "",
        loggedIn: evidence.apiKeyPresent,
        authMethod: evidence.apiKeyPresent ? "amp-api-key" : "none",
        authMessage: evidence.apiKeyPresent ? "\u5DF2\u8BBE\u7F6E AMP_API_KEY\uFF0C\u4F46\u6CA1\u6709\u627E\u5230 amp \u53EF\u6267\u884C\u6587\u4EF6\u3002" : "\u672A\u68C0\u6D4B\u5230 amp \u53EF\u6267\u884C\u6587\u4EF6\u3002",
        authDetails,
        warnings
      };
    }
    const invocation = buildAmpInvocation(launch.command, ["--version"], { platform: options.platform });
    let version = "";
    try {
      const { stdout } = await run(invocation.command, invocation.args, getTimeoutMs("agent.amp.version", 8e3), invocation.verbatim);
      version = parseAmpVersion(stdout);
    } catch {
    }
    if (evidence.apiKeyPresent) {
      return {
        installed: true,
        binPath: launch.command,
        launchSource: launch.source,
        version,
        loggedIn: true,
        authMethod: "amp-api-key",
        authMessage: "\u901A\u8FC7\u73AF\u5883\u53D8\u91CF AMP_API_KEY \u8BA4\u8BC1\u3002",
        authDetails,
        warnings
      };
    }
    if (options.skipAuthProbe) {
      return {
        installed: true,
        binPath: launch.command,
        launchSource: launch.source,
        version,
        loggedIn: false,
        authMethod: "none",
        authMessage: "\u672A\u68C0\u67E5\u767B\u5F55\u6001\uFF08\u672C\u6B21\u53EA\u8BFB\u53D6\u5B89\u88C5\u4FE1\u606F\uFF09\u3002",
        authDetails,
        warnings
      };
    }
    const accountInvocation = buildAmpInvocation(launch.command, ["account", "list"], { platform: options.platform });
    try {
      const { stdout, stderr } = await run(
        accountInvocation.command,
        accountInvocation.args,
        getTimeoutMs("agent.amp.accountList", 1e4),
        accountInvocation.verbatim
      );
      const reading = parseAmpAccountList(stdout);
      if (reading.hasAccounts) {
        authDetails.push(`amp account list \u5217\u51FA ${reading.accountRows} \u884C\u8D26\u53F7\u8BB0\u5F55\uFF08\u4E0D\u8BFB\u53D6\u8D26\u53F7\u672C\u8EAB\uFF09\u3002`);
        warnings.push("\u767B\u5F55\u6001\u7531 `amp account list` \u7684\u6587\u672C\u8F93\u51FA\u5224\u5B9A\uFF0CAmp \u672A\u516C\u5E03\u8BE5\u8F93\u51FA\u7684\u7A33\u5B9A\u673A\u5668\u53EF\u8BFB\u683C\u5F0F\uFF1B\u771F\u5B9E\u6295\u9012\u5931\u8D25\u4ECD\u4F1A\u6309\u672A\u767B\u5F55\u5355\u72EC\u5F52\u7C7B\u3002");
        return {
          installed: true,
          binPath: launch.command,
          launchSource: launch.source,
          version,
          loggedIn: true,
          authMethod: "saved-account",
          authMessage: "amp account list \u62A5\u544A\u5DF2\u6709\u4FDD\u5B58\u7684 CLI \u8D26\u53F7\u3002",
          authDetails,
          warnings
        };
      }
      authDetails.push(reading.emptyHint ?? reading.unparsedHint ?? "amp account list \u6CA1\u6709\u5217\u51FA\u8D26\u53F7\u3002");
      return {
        installed: true,
        binPath: launch.command,
        launchSource: launch.source,
        version,
        loggedIn: false,
        authMethod: "none",
        authMessage: "\u672A\u53D1\u73B0 CLI \u8D26\u53F7\uFF1A\u8FD0\u884C `amp login`\uFF0C\u6216\u5728\u8FD0\u884C Rabi \u7684\u73AF\u5883\u91CC\u8BBE\u7F6E AMP_API_KEY\u3002",
        authDetails,
        warnings
      };
    } catch (error) {
      const detail = error;
      authDetails.push(`amp account list \u5931\u8D25\uFF1A${clip(detail.stderr?.trim() || detail.message || String(error))}`);
      return {
        installed: true,
        binPath: launch.command,
        launchSource: launch.source,
        version,
        loggedIn: false,
        authMethod: "none",
        authMessage: "\u65E0\u6CD5\u786E\u8BA4\u767B\u5F55\u6001\uFF1A`amp account list` \u6267\u884C\u5931\u8D25\u3002",
        authDetails,
        warnings
      };
    }
  }
  async function getAmpStatus(options = {}) {
    const env = options.env ?? __endpointEnvironment;
    const probe = await probeAmpCli(options);
    const evidence = readAmpAuthEvidence({ env, platform: options.platform, home: options.home });
    return {
      installed: probe.installed,
      binPath: probe.binPath,
      launchSource: probe.launchSource,
      version: probe.version,
      loggedIn: probe.loggedIn,
      authMethod: probe.authMethod,
      authMessage: probe.authMessage,
      authDetails: probe.authDetails,
      configDir: evidence.configDir,
      settingsFiles: evidence.settingsFiles,
      installHome: evidence.installHome,
      installHomeExists: evidence.installHomeExists,
      installCommands: { direct: AMP_DIRECT_INSTALL_COMMAND, npm: AMP_NPM_INSTALL_COMMAND },
      docsUrl: AMP_DOC_URL,
      executeDocUrl: AMP_EXECUTE_DOC_URL,
      threadsDocUrl: AMP_THREADS_DOC_URL,
      settingsDocUrl: AMP_SETTINGS_DOC_URL,
      threadUrlPrefix: "https://ampcode.com/threads/",
      warnings: probe.warnings
    };
  }

  // src/plugins/io.rabiroute.agent.amp/src/ampNativeThreads.ts
  var import_node_crypto = __require("node:crypto");

  // endpoint-host-owner:src/agentAdapters/managerNativeOperations.ts
  var owner7 = __endpointHostPorts.module("agentAdapters/managerNativeOperations");
  var filterNativeAgentThreads = owner7["filterNativeAgentThreads"];
  var pageNativeAgentThreadMessages = owner7["pageNativeAgentThreadMessages"];
  var nativeOperations = owner7["nativeOperations"];
  var commonManagerOperations = owner7["commonManagerOperations"];
  var createAgentScanOperations = owner7["createAgentScanOperations"];
  var bridgeOperations = owner7["bridgeOperations"];

  // src/plugins/io.rabiroute.agent.amp/src/ampNativeThreads.ts
  var apiRoot = "https://ampcode.com/api/v2";
  function threadSummary(row) {
    const id = normalizeAmpThreadId(row?.id);
    if (id) return {
      id,
      title: typeof row.title === "string" && row.title.trim() ? row.title : id,
      updatedAt: typeof row.updatedAt === "string" ? row.updatedAt : void 0,
      archived: row.archived === true
    };
  }
  function messageEntry(row, index) {
    const role = row?.role;
    if (role !== "user" && role !== "assistant") return;
    const content = typeof row.content === "string" ? row.content : Array.isArray(row.content) ? row.content.filter((part) => part?.type === "text" && typeof part.text === "string").map((part) => part.text).join("\n") : "";
    if (content.trim()) return { sequence: index + 1, record: { type: "message", role, content, timestamp: typeof row.createdAt === "string" ? row.createdAt : void 0 } };
  }
  function createAmpNativeThreadOperations(readOnly, dependencies = {}) {
    const transport = dependencies.fetch ?? fetch;
    const readToken = dependencies.token ?? (() => __endpointEnvironment.AMP_API_KEY?.trim());
    const getToken = () => {
      const token = readToken();
      if (!token) throw Object.assign(new Error("Amp Agent Services needs an AMP_API_KEY personal access token with thread scopes."), { statusCode: 503 });
      return token;
    };
    const request = async (path4, token, signal, body) => {
      const timeout = AbortSignal.timeout(getTimeoutMs("agent.amp.nativeApi", 15e3));
      const response = await transport(`${apiRoot}${path4}`, {
        method: body ? "POST" : "GET",
        headers: { Authorization: `Bearer ${token}`, Accept: "application/json", ...body ? { "Content-Type": "application/json" } : {} },
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        redirect: "error",
        ...body ? { body: JSON.stringify(body) } : {}
      });
      if (!response.ok) {
        await response.body?.cancel().catch(() => {
        });
        const message = response.status === 401 || response.status === 403 ? "Amp did not authorize this action. Check the personal access token and native thread scopes." : `Amp thread API returned HTTP ${response.status}.`;
        throw Object.assign(new Error(message), { statusCode: response.status });
      }
      return { status: response.status, data: await response.json() };
    };
    const threadPath = (id) => {
      if (!id || normalizeAmpThreadId(id) !== id) throw new Error("Amp requires the original full thread ID.");
      return `/threads/${encodeURIComponent(id)}`;
    };
    const readPages = async (path4, field, token, signal) => {
      const rows = [];
      const cursors = /* @__PURE__ */ new Set();
      let cursor;
      do {
        const query = new URLSearchParams({ limit: "50", ...cursor ? { cursor } : {} });
        const { data } = await request(`${path4}?${query}`, token, signal);
        if (!Array.isArray(data?.[field])) throw new Error(`Amp returned an unsupported ${field} response.`);
        rows.push(...data[field]);
        cursor = typeof data.nextCursor === "string" && data.nextCursor ? data.nextCursor : void 0;
        if (cursor && cursors.has(cursor)) throw new Error("Amp repeated a native page cursor.");
        if (cursor) cursors.add(cursor);
      } while (cursor);
      return rows;
    };
    return {
      "threads.list": async (input, invocation) => {
        invocation?.assertCurrent?.();
        const rows = await readPages("/user/threads", "threads", getToken(), invocation?.signal);
        const summaries = /* @__PURE__ */ new Map();
        for (const row of rows) {
          const summary = threadSummary(row);
          if (summary && !summaries.has(summary.id)) summaries.set(summary.id, summary);
        }
        return filterNativeAgentThreads([...summaries.values()], input);
      },
      "threads.read": async ({ threadId }, invocation) => {
        invocation?.assertCurrent?.();
        const { data } = await request(`${threadPath(threadId)}/metadata`, getToken(), invocation?.signal);
        const summary = threadSummary(data);
        if (summary?.id !== threadId) throw new Error("Amp returned a different thread from the one requested.");
        return summary;
      },
      "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
        invocation?.assertCurrent?.();
        const rows = await readPages(`${threadPath(sessionId)}/messages`, "messages", getToken(), invocation?.signal);
        const entries = rows.map(messageEntry).filter((entry) => entry !== void 0);
        return pageNativeAgentThreadMessages(sessionId, "amp-native-api", entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, imagePaths }, invocation) => {
        invocation?.assertCurrent?.();
        invocation?.signal?.throwIfAborted();
        if (readOnly()) throw new Error("Manager is read-only.");
        if (imagePaths?.length) throw new Error("Amp native API session delivery accepts text.");
        const path4 = `${threadPath(threadId)}/messages`;
        const token = getToken();
        const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
        const messageID = `M-${[...(0, import_node_crypto.randomBytes)(22)].map((byte) => alphabet[byte % alphabet.length]).join("")}`;
        let receipt;
        try {
          receipt = await request(path4, token, invocation?.signal, { message: prompt, messageID });
        } catch (error) {
          const statusCode = error.statusCode;
          if (statusCode && statusCode >= 400 && statusCode < 500 && statusCode !== 408) throw error;
          throw Object.assign(new Error(`Amp delivery is unconfirmed. Check message ${messageID} in the original thread.`), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId, nativeReceiptId: messageID });
        }
        if (receipt.status !== 202 || receipt.data?.thread?.id !== threadId || receipt.data?.messageID !== messageID) {
          throw Object.assign(new Error(`Amp did not return a matching acceptance for message ${messageID}.`), { code: "AGENT_DELIVERY_UNCONFIRMED", sessionId: threadId, nativeReceiptId: messageID });
        }
        return { threadId, nativeReceiptId: messageID, action: "started", openedThread: false, acceptedBy: "amp_native_api", transport: "http" };
      }
    };
  }

  // src/plugins/io.rabiroute.agent.amp/src/agentAdapters/ampManagerProvider.ts
  function createManager(options, descriptor, signal) {
    const service = new AmpControlService();
    let stopping;
    const stop = () => stopping ??= service.stop();
    const abort = () => {
      void stop().catch(() => {
      });
    };
    signal.addEventListener("abort", abort, {
      once: true
    });
    return {
      operations: {
        ...createAmpNativeThreadOperations(() => options.host.readOnly()),
        ...commonManagerOperations(options, descriptor, signal, {
          model: "ampModel",
          mode: "ampMode"
        }),
        "status": () => getAmpStatus(),
        "install": () => service.install()
      },
      apiOperations: (invoke) => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createAmpControlOperations({
        installAmpCli: () => invoke("install", {}),
        getAmpCliStatus: () => invoke("status", {})
      })],
      dispose: async () => {
        signal.removeEventListener("abort", abort);
        await stop();
      }
    };
  }
  return __toCommonJS(endpoint_entry_exports);
})();

return endpointImplementation;
}
