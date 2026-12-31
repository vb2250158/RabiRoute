import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { resolvePipeline } from "../pipelines.js";
import type { RouteProfile } from "../config.js";
import {
  collectScheduledAutomationTasks,
  executeScriptAutomation,
  matchingMessageScriptAutomations,
  resolvePersonaScript,
  type ScriptAutomationTask
} from "./personaAutomationRuntime.js";

function route(rolesDir: string, patch: Partial<RouteProfile> = {}): RouteProfile {
  return {
    id: "Rabi__main",
    name: "Main",
    enabled: true,
    recentMessageLimit: 12,
    resolvedPipeline: resolvePipeline(),
    agentRoleId: "Rabi",
    agentRoleFile: "persona.md",
    rolesDir,
    routeVariables: {},
    automationRules: [],
    personaAutomationScriptsEnabled: false,
    notificationRules: [],
    ...patch
  };
}

test("scheduled automation collection keeps Agent and script actions under one trigger model", () => {
  const profile = route("C:\\roles", {
    automationRules: [{
      id: "agent-task",
      trigger: { type: "schedule", schedule: { id: "daily", type: "daily_time", timeOfDay: "09:00" } },
      action: { type: "deliver_agent", message: "review" }
    }, {
      id: "script-task",
      trigger: { type: "schedule", schedule: { id: "interval", type: "interval", intervalSeconds: 60 } },
      action: { type: "run_script", scriptPath: "check.py" }
    }]
  });

  assert.deepEqual(collectScheduledAutomationTasks([profile]).map(task => task.rule.id), ["agent-task", "script-task"]);
});

test("gateway scheduling excludes explicit DSBot rules before execution claims", () => {
  const profile = route("C:\\roles", { automationRules: [{
    id: "dsbot-task", trigger: { type: "schedule", schedule: { id: "daily", type: "daily_time", timeOfDay: "09:00" } },
    action: { type: "deliver_agent", message: "native", target: { kind: "ds_bot", agentAdapter: "dsh", agentTargetId: "local:dsh", botScopeId: "scope", botId: "bot", botName: "Bot" } }
  }] });
  assert.deepEqual(collectScheduledAutomationTasks([profile]), []);
});

test("message script automation reuses Route matching rules", () => {
  const profile = route("C:\\roles", {
    automationRules: [{
      id: "build-script",
      trigger: { type: "message", routeKinds: ["private"], regex: "build failed" },
      action: { type: "run_script", scriptPath: "repair.cmd" }
    }]
  });

  assert.equal(matchingMessageScriptAutomations(profile, "private", {
    time: 1,
    userId: 2,
    rawMessage: "build failed on main"
  }, {}).length, 1);
  assert.equal(matchingMessageScriptAutomations(profile, "private", {
    time: 1,
    userId: 2,
    rawMessage: "hello"
  }, {}).length, 0);
});

test("remote persona automation cannot schedule or execute scripts on the local PC", () => {
  const profile = route("C:\\roles", {
    agentRoleDeviceId: "peer-b",
    personaAutomationScriptsEnabled: true,
    automationRules: [{ id: "remote-schedule", trigger: { type: "schedule", schedule: { id: "daily", type: "daily_time", timeOfDay: "09:00" } }, action: { type: "deliver_agent", message: "review" } },
      { id: "remote-script", trigger: { type: "message", routeKinds: ["private"] }, action: { type: "run_script", scriptPath: "check.py" } }]
  });
  assert.deepEqual(collectScheduledAutomationTasks([profile]), []);
  assert.deepEqual(matchingMessageScriptAutomations(profile, "private", { time: 1, userId: 2, rawMessage: "hello" }, {}), []);
  assert.throws(() => resolvePersonaScript(profile, "check.py"), /owning PC/);
});

test("standalone automation preserves its explicit Agent destination and rejects scripts without a local owner", async () => {
  const profile = route("C:\\roles", {
    id: "Writer__mail", agentRoleId: "", dataDir: "C:\\routes\\Writer__mail",
    automationRules: [
      { id: "session", trigger: { type: "schedule", schedule: { id: "daily", type: "daily_time", timeOfDay: "09:00" } },
        action: { type: "deliver_agent", target: { kind: "session", agentAdapter: "codex", agentTargetId: "local:codex",
          sessionId: "original", sessionName: "Original", workspace: "C:\\project" } } },
      { id: "check", trigger: { type: "message", routeKinds: ["private"] },
        action: { type: "run_script", scriptPath: "check.py" } }
    ]
  });
  const before = structuredClone(profile.automationRules);
  const [scheduled] = collectScheduledAutomationTasks([profile]);
  assert.deepEqual(scheduled?.rule.action, before?.[0]?.action);
  assert.throws(() => resolvePersonaScript(profile, "check.py"), /未绑定本机角色/);
  const result = await executeScriptAutomation({ route: profile, rule: profile.automationRules![1]! as ScriptAutomationTask["rule"] });
  assert.equal(result.status, "failed");
  assert.match(result.reason || "", /未绑定本机角色/);
  assert.deepEqual(profile.automationRules, before);
});

test("configured local persona scripts run without another permission switch and block path escape", () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-automation-"));
  const rolesDir = path.join(root, "roles");
  const scriptsDir = path.join(rolesDir, "Rabi", "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, "check.py"), "print('ok')\n", "utf8");
  fs.writeFileSync(path.join(root, "outside.py"), "print('no')\n", "utf8");

  assert.equal(resolvePersonaScript(route(rolesDir), "check.py").scriptPath, path.join(scriptsDir, "check.py"));
  const enabled = route(rolesDir, { personaAutomationScriptsEnabled: true });
  assert.equal(resolvePersonaScript(enabled, "scripts/check.py").scriptPath, path.join(scriptsDir, "check.py"));
  assert.throws(() => resolvePersonaScript(enabled, "../outside.py"), /相对路径/);
});

test("Windows persona automation runs an approved cmd script and captures output", {
  skip: process.platform !== "win32"
}, async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabiroute-automation-run-"));
  const rolesDir = path.join(root, "roles");
  const scriptsDir = path.join(rolesDir, "Rabi", "scripts");
  fs.mkdirSync(scriptsDir, { recursive: true });
  fs.writeFileSync(path.join(scriptsDir, "check.cmd"), "@echo automation-ok\r\n", "utf8");
  const profile = route(rolesDir, {
    personaAutomationScriptsEnabled: true,
    automationRules: [{
      id: "script-run",
      trigger: { type: "message", routeKinds: ["private"] },
      action: { type: "run_script", scriptPath: "check.cmd", timeoutSeconds: 10 }
    }]
  });
  const rule = profile.automationRules?.[0];
  assert.ok(rule?.action.type === "run_script");

  const result = await executeScriptAutomation({ route: profile, rule } as ScriptAutomationTask);

  assert.equal(result.status, "completed");
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout || "", /automation-ok/);
});


test("private sender filtering also governs message-triggered scripts without running a script", () => {
  const selected = route("data/roles", { automationRules: [{ id: "private-script", enabled: true,
    trigger: { type: "message", routeKinds: ["private"], targetUserId: "20001" },
    action: { type: "run_script", scriptPath: "original-script.js" } }] });
  const record = { time: 1, userId: 20001, rawMessage: "hello", senderName: "Changed nickname", adapterType: "napcat" };
  assert.equal(matchingMessageScriptAutomations(selected, "private", record, {}).length, 1);
  assert.equal(matchingMessageScriptAutomations(selected, "private", { ...record, userId: 20002 }, {}).length, 0);
});

test("daily multiple times remain one scheduled automation task", () => {
  const profile = route("C:/fixture/roles", { automationRules: [{ id: "one-rule", trigger: { type: "schedule", schedule: { id: "one-schedule", type: "daily_time", timeOfDays: ["10:00", "14:00", "18:00"] } }, action: { type: "deliver_agent", message: "review" } }] });
  const tasks = collectScheduledAutomationTasks([profile]);
  assert.equal(tasks.length, 1);
  assert.equal(tasks[0].rule.id, "one-rule");
  assert.deepEqual(tasks[0].rule.trigger.schedule.timeOfDays, ["10:00", "14:00", "18:00"]);
});
