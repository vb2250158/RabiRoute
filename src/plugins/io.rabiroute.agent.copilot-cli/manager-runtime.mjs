// Generated from the endpoint-owned sources. Shared owners enter through host ports.
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
export const hostModules = ["agentAdapters/managerNativeOperations","agentAdapters/managerScanShared","agentAdapters/stateReporter","config","observability/dataMutationAudit","runtime/windowsProcessTree","shared/agentProviderControlContract","shared/npmCli","shared/timeoutSettings"];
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

  // src/plugins/io.rabiroute.agent.copilot-cli/src/manager/agentProviderControlService.ts
  var import_node_child_process = __require("node:child_process");
  var import_node_util = __require("node:util");
  var import_node_fs = __toESM(__require("node:fs"), 1);
  var import_node_path = __toESM(__require("node:path"), 1);

  // endpoint-host-owner:src/shared/npmCli.ts
  var owner2 = __endpointHostPorts.module("shared/npmCli");
  var resolveNpmCli = owner2["resolveNpmCli"];

  // endpoint-host-owner:src/runtime/windowsProcessTree.ts
  var owner3 = __endpointHostPorts.module("runtime/windowsProcessTree");
  var runWindowsTaskkill = owner3["runWindowsTaskkill"];
  var stopChildProcessTree = owner3["stopChildProcessTree"];

  // src/plugins/io.rabiroute.agent.copilot-cli/src/manager/agentProviderControlService.ts
  var execFileAsync = (0, import_node_util.promisify)(import_node_child_process.execFile);
  function resolveCopilotInstallNpmCli(options = {}) {
    const {
      execPath = process.execPath,
      env = __endpointEnvironment,
      platform = process.platform,
      isFile = (filename) => {
        try {
          return import_node_fs.default.statSync(filename).isFile();
        } catch {
          return false;
        }
      },
      realpath = import_node_fs.default.realpathSync
    } = options;
    try {
      return resolveNpmCli({ execPath, env, platform, isFile });
    } catch (error) {
      if (env.npm_execpath?.trim()) throw error;
    }
    const paths = platform === "win32" ? import_node_path.default.win32 : import_node_path.default.posix;
    const configuredPath = Object.entries(env).find(([key]) => key.toLowerCase() === "path")?.[1] ?? "";
    for (const entry of configuredPath.split(platform === "win32" ? /;(?=(?:[^"]*"[^"]*")*[^"]*$)/ : ":")) {
      const directory = entry.trim().replace(/^"(.*)"$/, "$1");
      if (!directory) continue;
      for (const name of platform === "win32" ? ["npm.cmd", "npm"] : ["npm"]) {
        const shim = paths.resolve(directory, name);
        if (!isFile(shim)) continue;
        let actual;
        try {
          actual = realpath(shim);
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
    throw new Error("npm CLI was not found beside Node or on the configured PATH. Repair the local Node/npm installation before installing Copilot.");
  }
  var AgentProviderProcessScope = class {
    constructor(stopProcessTree = stopChildProcessTree) {
      this.stopProcessTree = stopProcessTree;
    }
    stopProcessTree;
    children = /* @__PURE__ */ new Map();
    closures = /* @__PURE__ */ new WeakMap();
    accepting = true;
    lateTerminationError;
    hasLateTerminationError = false;
    stopFlight;
    track(child) {
      const closed = new Promise((resolve) => child.once("close", () => {
        this.children.delete(child);
        resolve();
      }));
      this.children.set(child, closed);
      this.closures.set(child, closed);
      if (!this.accepting) {
        void this.terminate(child).catch((error) => {
          if (!this.hasLateTerminationError) this.lateTerminationError = error;
          this.hasLateTerminationError = true;
        });
        throw new Error("Agent provider control plugin is stopping.");
      }
      return child;
    }
    assertAccepting() {
      if (!this.accepting) throw new Error("Agent provider control plugin is stopping.");
    }
    join(child) {
      const closed = this.closures.get(child);
      if (!closed) throw new Error("Agent provider process is not owned by this scope.");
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
        if (failures.length) throw new AggregateError(failures, "Agent provider process cleanup failed.");
      }
      if (this.hasLateTerminationError) throw this.lateTerminationError;
    }
  };
  var CopilotControlService = class {
    constructor(dependencies = {}) {
      this.dependencies = dependencies;
      this.scope = dependencies.scope ?? new AgentProviderProcessScope();
    }
    dependencies;
    scope;
    generation = 0;
    async install() {
      this.scope.assertAccepting();
      let child;
      try {
        return await new Promise((resolve, reject) => {
          const execute = this.dependencies.execInstall ?? ((callback) => {
            const environment = { ...__endpointEnvironment }, executable = process.execPath;
            const npmCli = resolveCopilotInstallNpmCli({ execPath: executable, env: environment });
            this.scope.assertAccepting();
            return (0, import_node_child_process.execFile)(executable, [npmCli, "install", "-g", "@github/copilot"], {
              shell: false,
              windowsHide: true,
              timeout: getTimeoutMs("backend.manager.agentProviderControlService.install.execFile.timeout", 12e4),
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
    async locateCopilot() {
      if (this.dependencies.locateCopilot) return this.dependencies.locateCopilot();
      try {
        const { stdout } = await execFileAsync(process.platform === "win32" ? "where.exe" : "which", ["copilot"], { timeout: getTimeoutMs("backend.manager.agentProviderControlService.locateCopilot.execFileAsync.timeout", 2e3), windowsHide: true });
        return stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean)[0] || "copilot";
      } catch {
        return "copilot";
      }
    }
    async login(callbacks) {
      this.scope.assertAccepting();
      const generation = ++this.generation;
      const copilotBin = await this.locateCopilot();
      this.scope.assertAccepting();
      return new Promise((resolve) => {
        const launch = this.dependencies.spawnLogin ?? ((bin) => (0, import_node_child_process.spawn)(bin, ["login"], { env: { ...__endpointEnvironment }, shell: process.platform === "win32", windowsHide: true }));
        const child = this.scope.track(launch(copilotBin));
        let output = "", resolved = false, timedOut = false, processError;
        const finish = (result) => {
          if (!resolved) {
            resolved = true;
            resolve(result);
          }
        };
        const timer = setTimeout(() => {
          if (resolved) return;
          timedOut = true;
          void this.scope.terminate(child).then(() => finish({ kind: "timeout", error: "Timeout waiting for device code" }), (error) => finish({ kind: "failed", error: String(error) }));
        }, this.dependencies.loginTimeoutMs ?? getTimeoutMs("agent.providerLogin", 15e3));
        timer.unref?.();
        child.stdout?.on("data", (data) => {
          output += data.toString();
          const code = output.match(/code\s+([A-Z0-9]{4}-[A-Z0-9]{4})/i)?.[1];
          if (!code || timedOut) return;
          clearTimeout(timer);
          finish({ kind: "device-code", code, url: /https:\/\/github\.com\/login\/device/.test(output) ? "https://github.com/login/device" : null, ...child.pid === void 0 ? {} : { pid: child.pid } });
        });
        child.stderr?.on("data", (data) => {
          output += data.toString();
        });
        child.once("error", (error) => {
          processError = error;
        });
        child.once("close", (exitCode) => {
          clearTimeout(timer);
          if (generation === this.generation) callbacks.onExit({ done: exitCode === 0, exitCode, error: exitCode === 0 ? "" : output.trim() });
          if (timedOut) return;
          finish(processError ? { kind: "failed", error: String(processError) } : exitCode === 0 ? { kind: "completed" } : { kind: "failed", error: output.trim() });
        });
      });
    }
    async stop() {
      this.generation += 1;
      await this.scope.stop();
    }
  };

  // endpoint-host-owner:src/shared/agentProviderControlContract.ts
  var owner4 = __endpointHostPorts.module("shared/agentProviderControlContract");
  var createAgentProviderControlOperationContract = owner4["createAgentProviderControlOperationContract"];

  // src/plugins/io.rabiroute.agent.copilot-cli/src/manager/copilotControlOperations.ts
  var json = (schema) => ({ mediaType: "application/json", schema });
  var failure = { type: "object", additionalProperties: false, required: ["ok"], properties: { ok: { const: false }, error: { type: "string" }, stderr: { type: "string" } } };
  function loginResult(result) {
    if (result.kind === "device-code") return { status: 200, body: { ok: true, code: result.code, url: result.url, ...result.pid === void 0 ? {} : { pid: result.pid } } };
    if (result.kind === "completed") return { status: 200, body: { ok: true, done: true } };
    if (result.kind === "timeout") return { status: 408, body: { ok: false, error: result.error || "Timeout waiting for device code" } };
    return { status: 500, body: { ok: false, error: result.error } };
  }
  function createCopilotControlOperations(context) {
    return [
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.copilot.install",
          "POST",
          "/api/agent/copilot-install",
          "Install the existing global Copilot CLI package through its native process owner.",
          { "200": json({ type: "object", additionalProperties: false, required: ["ok", "stdout", "stderr"], properties: { ok: { const: true }, stdout: { type: "string" }, stderr: { type: "string" } } }), "500": json(failure) },
          { mode: "global-package-install", description: "Run the native npm global installation once, with its existing 120-second process timeout; wait for actual process and stdio close before completing or retiring." },
          { strategy: "inspect-installation-no-replay", receiptPath: "/api/agent/copilot-status", description: "No idempotency key exists. Inspect the installed CLI status after timeout or failure before another explicit install request; do not automatically replay a global installation." },
          true
        ),
        handler: async (input) => {
          try {
            input.signal?.throwIfAborted();
            const { stdout = "", stderr = "" } = await context.installCopilot();
            return { status: 200, body: { ok: true, stdout: stdout.trim(), stderr: stderr.trim() } };
          } catch (error) {
            const detail = error;
            return { status: 500, body: { ok: false, ...detail?.message === void 0 ? {} : { error: detail.message }, ...detail?.stderr === void 0 ? {} : { stderr: detail.stderr } } };
          }
        }
      },
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.copilot.login",
          "POST",
          "/api/agent/copilot-login",
          "Start the original Copilot CLI login; a returned device code is a pending login, not an authenticated account.",
          { "200": json({ oneOf: [{ type: "object", additionalProperties: false, required: ["ok", "code", "url"], properties: { ok: { const: true }, code: { type: "string" }, url: { type: ["string", "null"] }, pid: { type: "integer", minimum: 1 } } }, { type: "object", additionalProperties: false, required: ["ok", "done"], properties: { ok: { const: true }, done: { const: true } } }] }), "408": json(failure), "500": json(failure) },
          { mode: "account-login", description: "The original owner starts Copilot login. Device-code acknowledgement leaves that child running under the same owner; final native close emits copilot_login_status. Plugin retirement stops and joins it before release." },
          { strategy: "inspect-login-no-replay", receiptPath: "/api/agent/copilot-status", description: "Inspect native login status and the original pending device-code interaction before another explicit login. No request idempotency key exists. A 15-second device-code timeout terminates and joins the original process; no automatic second login." },
          true
        ),
        handler: async (input) => {
          try {
            input.signal?.throwIfAborted();
            return loginResult(await context.startCopilotLogin({ onExit: (status) => context.publishEvent("copilot_login_status", status) }));
          } catch (error) {
            return { status: 500, body: { ok: false, error: String(error) } };
          }
        }
      },
      {
        contract: createAgentProviderControlOperationContract(
          "manager.agent.copilot.status",
          "GET",
          "/api/agent/copilot-status",
          "Read the existing Copilot executable discovery and local login-state owner without starting login.",
          { "200": json({ type: "object", additionalProperties: false, required: ["installed", "binPath", "loggedIn", "copilotHome"], properties: { installed: { type: "boolean" }, binPath: { type: "string" }, loggedIn: { type: "boolean" }, copilotHome: { type: "string" } } }), "500": json(failure) },
          { mode: "read", description: "Read native executable discovery and existing Copilot home login files; does not install packages, log in or execute prompts." },
          { strategy: "repeatable-read", description: "Read the same native status again. A discovered executable or saved login flag does not prove a new Agent prompt was executed." }
        ),
        handler: async () => {
          try {
            return { status: 200, body: await context.getCopilotStatus() };
          } catch (error) {
            return { status: 500, body: { ok: false, error: String(error) } };
          }
        }
      }
    ];
  }

  // src/plugins/io.rabiroute.agent.copilot-cli/src/agentAdapters/copilotManagerApi.ts
  var import_node_fs3 = __toESM(__require("node:fs"), 1);
  var import_node_os2 = __toESM(__require("node:os"), 1);
  var import_node_path3 = __toESM(__require("node:path"), 1);

  // endpoint-host-owner:src/agentAdapters/managerScanShared.ts
  var owner5 = __endpointHostPorts.module("agentAdapters/managerScanShared");
  var agentScanManifestFields = owner5["agentScanManifestFields"];
  var getRuntimeList = owner5["getRuntimeList"];
  var normalizeComparablePath = owner5["normalizeComparablePath"];
  var projectOptionsFromPaths = owner5["projectOptionsFromPaths"];
  var checkHttpEndpoint = owner5["checkHttpEndpoint"];
  var collectAgentCwdOptions = owner5["collectAgentCwdOptions"];

  // src/plugins/io.rabiroute.agent.copilot-cli/src/copilotSessions.ts
  var import_node_fs2 = __toESM(__require("node:fs"), 1);
  var import_node_os = __toESM(__require("node:os"), 1);
  var import_node_path2 = __toESM(__require("node:path"), 1);
  function copilotSessionHome() {
    return __endpointEnvironment.COPILOT_HOME?.trim() || import_node_path2.default.join(import_node_os.default.homedir(), ".copilot");
  }
  var FULL_SESSION_ID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
  function yamlValue(text, key) {
    const value = text.match(new RegExp(`^${key}:[ \\t]*(.+)$`, "m"))?.[1].trim();
    if (!value) return void 0;
    if (value.startsWith('"') && value.endsWith('"')) {
      try {
        return JSON.parse(value);
      } catch {
        return value.slice(1, -1);
      }
    }
    return value.startsWith("'") && value.endsWith("'") ? value.slice(1, -1).replace(/''/g, "'") : value;
  }
  function readCopilotSessionDirectory(parent, directory) {
    if (!FULL_SESSION_ID.test(directory)) return;
    try {
      const text = import_node_fs2.default.readFileSync(import_node_path2.default.join(parent, directory, "workspace.yaml"), "utf8");
      const id = yamlValue(text, "id");
      if (!id || id.toLowerCase() !== directory.toLowerCase()) return;
      return {
        id,
        directory,
        name: yamlValue(text, "name") || id,
        cwd: yamlValue(text, "cwd"),
        updatedAt: yamlValue(text, "updated_at"),
        userNamed: yamlValue(text, "user_named") === "true"
      };
    } catch {
      return;
    }
  }
  function readCopilotSessions(home = copilotSessionHome()) {
    const parent = import_node_path2.default.join(home, "session-state");
    try {
      return import_node_fs2.default.readdirSync(parent, { withFileTypes: true }).flatMap((entry) => {
        const session = entry.isDirectory() && readCopilotSessionDirectory(parent, entry.name);
        return session ? [session] : [];
      });
    } catch {
      return [];
    }
  }
  function normalizeWorkspace(value) {
    const normalized = value ? import_node_path2.default.resolve(value).replace(/\\/g, "/").replace(/\/$/, "") : "";
    return process.platform === "win32" ? normalized.toLowerCase() : normalized;
  }
  function resolveCopilotSessionId(input) {
    const parent = import_node_path2.default.join(input.home ?? copilotSessionHome(), "session-state");
    if (input.id) {
      const exact = readCopilotSessionDirectory(parent, input.id);
      if (exact?.id) return exact.id;
      throw new Error("\u627E\u4E0D\u5230\u539F GitHub Copilot CLI \u4F1A\u8BDD\u3002\u8BF7\u5728 Copilot CLI \u6253\u5F00\u8BE5\u4F1A\u8BDD\uFF0C\u5237\u65B0\u5217\u8868\u540E\u91CD\u65B0\u9009\u62E9\u3002");
    }
    if (!input.name) return "";
    const workspace = normalizeWorkspace(input.cwd);
    const name = input.name.toLowerCase();
    const matches = readCopilotSessions(input.home).filter((session) => session.name.toLowerCase() === name && (!workspace || normalizeWorkspace(session.cwd) === workspace));
    if (matches.length === 1 && matches[0].id) return matches[0].id;
    if (matches.length === 0 && name === "copilot cli") return "";
    if (matches.length > 1) {
      throw new Error("\u5F53\u524D\u76EE\u5F55\u6709\u591A\u4E2A\u540C\u540D GitHub Copilot CLI \u4F1A\u8BDD\u3002\u8BF7\u5237\u65B0\u5217\u8868\u5E76\u9009\u62E9\u5B8C\u6574\u4F1A\u8BDD ID\u3002");
    }
    throw new Error("\u5F53\u524D\u76EE\u5F55\u672A\u627E\u5230\u65E7\u914D\u7F6E\u6307\u5B9A\u7684 GitHub Copilot CLI \u4F1A\u8BDD\u3002\u8BF7\u5237\u65B0\u4F1A\u8BDD\u5E76\u9009\u62E9\u73B0\u6709\u76EE\u6807\uFF0C\u6216\u6E05\u7A7A\u7ED1\u5B9A\u540E\u65B0\u5EFA\u3002");
  }

  // src/plugins/io.rabiroute.agent.copilot-cli/src/agentAdapters/copilotManagerApi.ts
  function readCopilotLoggedIn(copilotHome) {
    try {
      const configPath = import_node_path3.default.join(copilotHome, "config.json");
      if (import_node_fs3.default.existsSync(configPath)) {
        const raw = import_node_fs3.default.readFileSync(configPath, "utf8").replace(/^\s*\/\/[^\n]*\n/gm, "");
        const cfg = JSON.parse(raw);
        return Array.isArray(cfg.loggedInUsers) && cfg.loggedInUsers.length > 0;
      }
    } catch {
    }
    return false;
  }
  async function getCopilotStatus(ctx) {
    const { execFile: execFile2 } = await import("node:child_process");
    const { promisify: promisify2 } = await import("node:util");
    const execFileAsync2 = promisify2(execFile2);
    let installed = false;
    let binPath = ctx.resolveWingetCopilot?.() ?? "";
    if (binPath) {
      installed = true;
    } else {
      const whereCmd = process.platform === "win32" ? "where.exe" : "which";
      try {
        const { stdout } = await execFileAsync2(whereCmd, ["copilot"], { timeout: getTimeoutMs("backend.agentAdapters.managerApi.getCopilotStatus.execFileAsync.timeout", 2e3), windowsHide: true });
        const first = stdout.split(/\r?\n/).map((l) => l.trim()).filter(Boolean).find((p) => !p.endsWith(".ps1"));
        if (first) {
          installed = true;
          binPath = first;
        }
      } catch {
      }
    }
    const copilotHome = __endpointEnvironment.COPILOT_HOME ?? import_node_path3.default.join(import_node_os2.default.homedir(), ".copilot");
    return { installed, binPath, loggedIn: readCopilotLoggedIn(copilotHome), copilotHome };
  }

  // endpoint-host-owner:src/agentAdapters/managerNativeOperations.ts
  var owner6 = __endpointHostPorts.module("agentAdapters/managerNativeOperations");
  var filterNativeAgentThreads = owner6["filterNativeAgentThreads"];
  var pageNativeAgentThreadMessages = owner6["pageNativeAgentThreadMessages"];
  var nativeOperations = owner6["nativeOperations"];
  var commonManagerOperations = owner6["commonManagerOperations"];
  var createAgentScanOperations = owner6["createAgentScanOperations"];
  var bridgeOperations = owner6["bridgeOperations"];

  // src/plugins/io.rabiroute.agent.copilot-cli/src/copilotNativeThreads.ts
  var import_promises = __toESM(__require("node:fs/promises"), 1);
  var import_node_path5 = __toESM(__require("node:path"), 1);

  // src/plugins/io.rabiroute.agent.copilot-cli/src/copilotCli.ts
  var import_node_fs4 = __toESM(__require("node:fs"), 1);
  var import_node_path4 = __toESM(__require("node:path"), 1);
  var import_node_child_process2 = __require("node:child_process");

  // endpoint-host-owner:src/config.ts
  var owner7 = __endpointHostPorts.module("config");
  var runtimeLayout = owner7["runtimeLayout"];
  var defaultGroupNotificationTemplate = owner7["defaultGroupNotificationTemplate"];
  var defaultGroupAtNotificationTemplate = owner7["defaultGroupAtNotificationTemplate"];
  var defaultGroupDirectReplyNotificationTemplate = owner7["defaultGroupDirectReplyNotificationTemplate"];
  var defaultGroupIndirectReplyNotificationTemplate = owner7["defaultGroupIndirectReplyNotificationTemplate"];
  var defaultPrivateNotificationTemplate = owner7["defaultPrivateNotificationTemplate"];
  var defaultHeartbeatNotificationTemplate = owner7["defaultHeartbeatNotificationTemplate"];
  var defaultVoiceTranscriptNotificationTemplate = owner7["defaultVoiceTranscriptNotificationTemplate"];
  var parseMessageAdapterType = owner7["parseMessageAdapterType"];
  var parseMessageAdapterTypes = owner7["parseMessageAdapterTypes"];
  var normalizeRuntimeRouteProfiles = owner7["normalizeRuntimeRouteProfiles"];
  var config = owner7["config"];
  var setBotProfile = owner7["setBotProfile"];
  var rolePathsFor = owner7["rolePathsFor"];
  var rolePathsForRoute = owner7["rolePathsForRoute"];
  var isTargetGroup = owner7["isTargetGroup"];

  // endpoint-host-owner:src/agentAdapters/stateReporter.ts
  var owner8 = __endpointHostPorts.module("agentAdapters/stateReporter");
  var reportAgentState = owner8["reportAgentState"];

  // endpoint-host-owner:src/observability/dataMutationAudit.ts
  var owner9 = __endpointHostPorts.module("observability/dataMutationAudit");
  var createOperationContext = owner9["createOperationContext"];
  var runWithOperationContext = owner9["runWithOperationContext"];
  var currentOperationContext = owner9["currentOperationContext"];
  var installDataMutationAuditSink = owner9["installDataMutationAuditSink"];
  var recordDataMutationAudit = owner9["recordDataMutationAudit"];

  // src/plugins/io.rabiroute.agent.copilot-cli/src/copilotCli.ts
  var notificationQueue = Promise.resolve();
  var defaultArgs = ["--silent", "--allow-all-tools", "--no-ask-user", "--prompt", "{prompt}"];
  var SCRIPT_PROMPT = "Read the UTF-8 task at the file path in environment variable RABIROUTE_COPILOT_PROMPT_FILE, then follow all instructions in that file.";
  var MAX_INLINE_PROMPT_LENGTH = 2e3;
  var memoryState = baseState();
  function readState() {
    return memoryState;
  }
  function writeState(state) {
    memoryState = state;
    reportAgentState("copilotCli", state);
  }
  function baseState() {
    return {
      agentAdapterType: "copilotCli",
      monitorThreadName: copilotSessionName() || "Copilot CLI",
      monitorThreadSource: copilotCommand(),
      monitorProjectPath: copilotCwd()
    };
  }
  function copilotCommand() {
    if (__endpointEnvironment.COPILOT_CLI_BIN?.trim()) return __endpointEnvironment.COPILOT_CLI_BIN.trim();
    if (__endpointEnvironment.LOCALAPPDATA) {
      const wingetBase = import_node_path4.default.join(__endpointEnvironment.LOCALAPPDATA, "Microsoft", "WinGet", "Packages");
      try {
        for (const entry of import_node_fs4.default.readdirSync(wingetBase)) {
          if (entry.startsWith("GitHub.Copilot")) {
            const exe = import_node_path4.default.join(wingetBase, entry, "copilot.exe");
            if (import_node_fs4.default.existsSync(exe)) return exe;
          }
        }
      } catch {
      }
    }
    const npmGlobal = __endpointEnvironment.APPDATA ? import_node_path4.default.join(__endpointEnvironment.APPDATA, "npm", "copilot.cmd") : null;
    if (npmGlobal && import_node_fs4.default.existsSync(npmGlobal)) return npmGlobal;
    return "copilot";
  }
  function copilotCwd() {
    return __endpointEnvironment.COPILOT_CWD?.trim() || config.codexCwd;
  }
  function copilotTimeoutMs() {
    const value = Number(__endpointEnvironment.COPILOT_CLI_TIMEOUT_MS);
    return getTimeoutMs("agent.copilot.command", Number.isFinite(value) && value > 0 ? value : 10 * 60 * 1e3);
  }
  function parseCopilotArgs() {
    const raw = __endpointEnvironment.COPILOT_CLI_ARGS?.trim();
    if (!raw) {
      return defaultArgs;
    }
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed.every((item) => typeof item === "string")) {
        return parsed;
      }
    } catch {
    }
    return splitArgs(raw);
  }
  function splitArgs(value) {
    const args = [];
    let current = "";
    let quote = null;
    let escaping = false;
    for (const char of value) {
      if (escaping) {
        current += char;
        escaping = false;
        continue;
      }
      if (char === "\\") {
        escaping = true;
        continue;
      }
      if ((char === "'" || char === '"') && quote === null) {
        quote = char;
        continue;
      }
      if (quote === char) {
        quote = null;
        continue;
      }
      if (!quote && /\s/.test(char)) {
        if (current) {
          args.push(current);
          current = "";
        }
        continue;
      }
      current += char;
    }
    if (current) {
      args.push(current);
    }
    return args;
  }
  function copilotSessionName() {
    return __endpointEnvironment.COPILOT_THREAD_NAME?.trim() ?? "";
  }
  function argsForPrompt(message, sessionId, cwd) {
    const baseArgs = parseCopilotArgs();
    const prefix = [];
    if (cwd) prefix.push("-C", cwd);
    if (sessionId) {
      if (baseArgs.some((arg) => /^(?:-r|--resume|--continue|--connect|--session-id|--name)(?:=|$)/.test(arg))) {
        throw new Error("Copilot CLI \u5DF2\u6709\u4F1A\u8BDD\u7ED1\u5B9A\u3002\u8BF7\u4ECE COPILOT_CLI_ARGS \u79FB\u9664\u989D\u5916\u7684\u4F1A\u8BDD\u9009\u62E9\u53C2\u6570\u3002");
      }
      prefix.push(`--resume=${sessionId}`);
    }
    const args = [...prefix, ...baseArgs];
    let replaced = false;
    const next = args.map((arg) => {
      if (!arg.includes("{prompt}")) return arg;
      replaced = true;
      return arg.replace(/\{prompt\}/g, () => message);
    });
    return { args: next, writePromptToStdin: !replaced };
  }
  function isWindowsCommandScript(command) {
    if (process.platform !== "win32") {
      return false;
    }
    const extension = import_node_path4.default.extname(command).toLowerCase();
    return extension === ".cmd" || extension === ".bat";
  }
  var CMD_META = /([()\][%!^"`<>&|;, *?])/g;
  function commandScriptArgument(value) {
    const quoted = `"${value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1")}"`;
    return quoted.replace(CMD_META, "^$1").replace(CMD_META, "^$1");
  }
  function truncate(value, maxLength = 4e3) {
    return value.length <= maxLength ? value : `${value.slice(0, maxLength)}...`;
  }
  function appendJsonl(filePath, item) {
    try {
      import_node_fs4.default.mkdirSync(import_node_path4.default.dirname(filePath), { recursive: true });
      import_node_fs4.default.appendFileSync(filePath, `${JSON.stringify(item)}
`, "utf8");
    } catch (error) {
      recordDataMutationAudit({
        level: "error",
        group: "agent-session",
        event: "copilot_cli_record_append_failed",
        owner: "copilot-cli",
        action: "append-record",
        target: { type: "copilot-cli-record", id: import_node_path4.default.basename(filePath) },
        dataSource: { kind: "ledger", id: import_node_path4.default.basename(filePath) },
        outcome: "failed",
        error
      });
      throw error;
    }
    recordDataMutationAudit({
      group: "agent-session",
      event: "copilot_cli_record_appended",
      owner: "copilot-cli",
      action: "append-record",
      target: { type: "copilot-cli-record", id: import_node_path4.default.basename(filePath) },
      dataSource: { kind: "ledger", id: import_node_path4.default.basename(filePath) },
      outcome: "committed"
    });
  }
  function waitForCopilotProcess(child, timeoutMs, stopProcessTree = stopChildProcessTree) {
    return new Promise((resolve, reject) => {
      let stdout = "";
      let stderr = "";
      let processError;
      let termination;
      const timer = setTimeout(() => {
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
        processError = error;
      });
      child.once("close", async (code, signal) => {
        clearTimeout(timer);
        if (termination) {
          try {
            await termination;
          } catch (cause) {
            reject(new Error(`Copilot CLI timed out after ${timeoutMs}ms. Process tree termination failed.`, { cause }));
            return;
          }
          reject(new Error(`Copilot CLI timed out after ${timeoutMs}ms.`));
          return;
        }
        if (processError) {
          reject(new Error(`Copilot CLI failed to start. Set COPILOT_CLI_BIN to the CLI executable path. ${processError.message}`));
          return;
        }
        if (signal) {
          reject(new Error(`Copilot CLI terminated by ${signal}.`));
          return;
        }
        if (code && code !== 0) {
          reject(new Error(`Copilot CLI exited with code ${code}: ${truncate(stderr || stdout)}`));
          return;
        }
        resolve({ stdout, stderr, code, signal });
      });
    });
  }
  function runCopilotCli(message, promptPath, sessionId, cwd) {
    const command = copilotCommand();
    const script = isWindowsCommandScript(command);
    const childPrompt = script ? SCRIPT_PROMPT : message;
    const { args, writePromptToStdin } = argsForPrompt(childPrompt, sessionId, cwd);
    const commandLine = script ? [command.replace(CMD_META, "^$1"), ...args.map(commandScriptArgument)].join(" ") : "";
    const child = (0, import_node_child_process2.spawn)(
      script ? __endpointEnvironment.ComSpec || "cmd.exe" : command,
      script ? ["/d", "/s", "/c", `"${commandLine}"`] : args,
      {
        cwd,
        env: script ? { ...__endpointEnvironment, RABIROUTE_COPILOT_PROMPT_FILE: promptPath } : __endpointEnvironment,
        shell: false,
        ...script ? { windowsVerbatimArguments: true } : {},
        windowsHide: true
      }
    );
    const output = waitForCopilotProcess(child, copilotTimeoutMs());
    child.stdin.end(writePromptToStdin ? childPrompt : void 0);
    return output;
  }
  async function notifyCopilotCli(message, options = {}, assertCurrent) {
    notificationQueue = notificationQueue.catch(() => void 0).then(() => {
      assertCurrent?.();
      return notifyCopilotCliInternal(message, options);
    });
    return notificationQueue;
  }
  async function notifyCopilotCliInternal(message, options) {
    const state = readState();
    const now = /* @__PURE__ */ new Date();
    const id = `${now.getTime()}-${Math.random().toString(36).slice(2)}`;
    const promptPath = import_node_path4.default.join(config.dataDir, "copilot-prompts", `${id}.txt`);
    const outputPath = import_node_path4.default.join(config.dataDir, "copilot-output.jsonl");
    import_node_fs4.default.mkdirSync(import_node_path4.default.dirname(promptPath), { recursive: true });
    import_node_fs4.default.writeFileSync(promptPath, message, "utf8");
    let copilotPrompt;
    if (message.length > MAX_INLINE_PROMPT_LENGTH) {
      copilotPrompt = `\u6D88\u606F\u5185\u5BB9\u5DF2\u5199\u5165\u6587\u4EF6\uFF0C\u8BF7\u4F7F\u7528\u6587\u4EF6\u8BFB\u53D6\u5DE5\u5177\u8BFB\u53D6\u4EE5\u4E0B\u8DEF\u5F84\u7684\u5B8C\u6574\u5185\u5BB9\uFF0C\u7136\u540E\u5B8C\u5168\u6309\u7167\u6587\u4EF6\u5185\u7684\u6307\u4EE4\u6267\u884C\uFF08\u4E0D\u8981\u8DF3\u8FC7\u8BFB\u53D6\u6B65\u9AA4\uFF0C\u6587\u4EF6\u4E2D\u6709\u5B8C\u6574\u7684\u4EFB\u52A1\u8BF4\u660E\uFF09\uFF1A
${promptPath}`;
    } else {
      copilotPrompt = message;
    }
    const cwd = options.workspace?.trim() || copilotCwd();
    const sessionName = copilotSessionName();
    try {
      const sessionId = resolveCopilotSessionId({
        id: options.sessionId?.trim() || __endpointEnvironment.COPILOT_SESSION_ID?.trim(),
        name: sessionName,
        // The default execution directory does not prove the legacy binding has a configured directory.
        cwd: options.workspace?.trim() || __endpointEnvironment.COPILOT_CWD?.trim()
      });
      const result = await runCopilotCli(copilotPrompt, promptPath, sessionId, cwd);
      appendJsonl(outputPath, {
        id,
        time: now.toISOString(),
        cwd,
        ...sessionId ? { sessionId } : {},
        promptPath,
        stdout: result.stdout,
        stderr: result.stderr,
        code: result.code,
        signal: result.signal
      });
      writeState({
        ...state,
        monitorThreadId: sessionId || void 0,
        monitorThreadName: copilotSessionName() || state.monitorThreadName,
        monitorThreadSource: copilotCommand(),
        monitorProjectPath: cwd,
        notificationCount: (state.notificationCount ?? 0) + 1,
        lastNotificationAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastNotificationError: void 0,
        lastNotificationErrorAt: void 0,
        lastPromptPath: promptPath,
        lastOutputPath: outputPath,
        lastExitCode: result.code,
        lastSignal: result.signal,
        lastStdoutPreview: truncate(result.stdout, 1200),
        lastStderrPreview: truncate(result.stderr, 1200)
      });
    } catch (error) {
      writeState({
        ...state,
        monitorThreadName: copilotSessionName() || state.monitorThreadName,
        monitorThreadSource: copilotCommand(),
        monitorProjectPath: cwd,
        lastNotificationError: error instanceof Error ? error.message : String(error),
        lastNotificationErrorAt: (/* @__PURE__ */ new Date()).toISOString(),
        lastPromptPath: promptPath
      });
      throw error;
    }
  }

  // src/plugins/io.rabiroute.agent.copilot-cli/src/copilotNativeThreads.ts
  function listCopilotNativeThreads(home = copilotSessionHome()) {
    return readCopilotSessions(home).flatMap((session) => session.id ? [{
      summary: { id: session.id, title: session.name, cwd: session.cwd, updatedAt: session.updatedAt },
      transcriptPath: import_node_path5.default.join(home, "session-state", session.directory ?? session.id, "events.jsonl")
    }] : []);
  }
  async function readCopilotNativeMessages(thread, signal) {
    const text = await import_promises.default.readFile(thread.transcriptPath, { encoding: "utf8", signal });
    const lines = text.split(/\r?\n/);
    return lines.flatMap((line, index) => {
      if (!line.trim()) return [];
      let row;
      try {
        row = JSON.parse(line);
      } catch (error) {
        if (index === lines.length - 1) return [];
        throw error;
      }
      if (row?.type === "session.start" && typeof row.data?.sessionId === "string" && row.data.sessionId !== thread.summary.id) {
        throw new Error("GitHub Copilot CLI session record changed.");
      }
      const role = row?.type === "user.message" ? "user" : row?.type === "assistant.message" ? "assistant" : void 0;
      const content = row?.data?.content;
      if (!role || typeof content !== "string" || !content.trim()) return [];
      return [{ sequence: index + 1, record: { type: "message", role, content, timestamp: typeof row.timestamp === "string" ? row.timestamp : void 0 } }];
    });
  }
  function createCopilotNativeThreadOperations(readOnly) {
    const list = () => {
      const records = listCopilotNativeThreads();
      const counts = /* @__PURE__ */ new Map();
      for (const { summary } of records) counts.set(summary.id, (counts.get(summary.id) ?? 0) + 1);
      return records.filter(({ summary }) => counts.get(summary.id) === 1);
    };
    const find = (id) => list().find((thread) => thread.summary.id === id);
    return {
      "threads.list": (input) => filterNativeAgentThreads(list().map((thread) => thread.summary), input),
      "threads.read": ({ threadId }) => find(threadId)?.summary,
      "threads.history": async ({ sessionId, cursor, limit }, invocation) => {
        const thread = find(sessionId);
        if (!thread) throw Object.assign(new Error("GitHub Copilot CLI session is unavailable or has conflicting records."), { statusCode: 404 });
        const entries = await readCopilotNativeMessages(thread, invocation?.signal);
        return pageNativeAgentThreadMessages(sessionId, "copilot-cli-native-events", entries, { cursor, limit });
      },
      "threads.send": async ({ threadId, prompt, cwd, imagePaths }, invocation) => {
        if (imagePaths?.length) throw new Error("GitHub Copilot CLI session delivery currently accepts text.");
        const assertTarget = () => {
          invocation?.signal?.throwIfAborted();
          invocation?.assertCurrent?.();
          if (readOnly()) throw new Error("Manager is read-only.");
          const target = find(threadId)?.summary;
          if (!target?.cwd || target.archived || normalizeComparablePath(target.cwd) !== normalizeComparablePath(cwd)) {
            throw new Error("GitHub Copilot CLI session is unavailable in the selected workspace.");
          }
        };
        assertTarget();
        await notifyCopilotCli(prompt, { sessionId: threadId, workspace: cwd }, assertTarget);
        return { threadId, acceptedBy: "github_copilot_cli", transport: "process" };
      }
    };
  }

  // src/plugins/io.rabiroute.agent.copilot-cli/src/agentAdapters/copilotManagerProvider.ts
  function createManager(options, descriptor, signal) {
    const service = new CopilotControlService();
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
        ...createCopilotNativeThreadOperations(options.host.readOnly),
        ...commonManagerOperations(options, descriptor, signal, {
          model: "copilotModel",
          reasoningEffort: "copilotReasoningEffort"
        }),
        "status": () => getCopilotStatus({
          rootDir: options.host.rootDir
        }),
        "install": () => service.install(),
        "login": (_payload, invocation) => service.login(invocation?.callbacks)
      },
      apiOperations: (invoke) => [...createAgentScanOperations(descriptor.type, {}, invoke), ...createCopilotControlOperations({
        installCopilot: () => invoke("install", {}),
        startCopilotLogin: (callbacks) => invoke("login", {}, {
          callbacks
        }),
        getCopilotStatus: () => invoke("status", {}),
        publishEvent: options.host.publishManagerEvent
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
