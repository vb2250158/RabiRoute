import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  IFLOW_PROMPT_PICKUP_INSTRUCTION,
  iflowProjectKey,
  iflowSessionRecordPath,
  isIflowDeliveryFailure,
  planIflowDelivery,
  verifyIflowSessionRecord,
  type IflowDeliveryPlanInput
} from "./iflowCliContract.js";

/**
 * Delivery planning is where this adapter is allowed to refuse. Every test here
 * proves a refusal path or an exact argv, so a future edit cannot quietly turn a
 * bound-session delivery into a new conversation.
 */

function privateRoot(t: TestContext): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rabi-iflow-plan-"));
  t.after(() => {
    assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
    fs.rmSync(root, { recursive: true, force: true });
  });
  return root;
}

function baseInput(overrides: Partial<IflowDeliveryPlanInput> = {}): IflowDeliveryPlanInput {
  return {
    message: "RabiRoute 注入测试",
    launch: { kind: "node-entry", executable: "C:/node/node.exe", entryPath: "C:/npm/node_modules/@iflow-ai/iflow-cli/bundle/entry.js" },
    home: "C:/Users/fixture/.iflow",
    workspace: "G:\\repo-fixture",
    sessionId: "",
    resumeTemplate: "",
    promptTemplate: "",
    approvalMode: "yolo",
    model: "",
    directoryExists: () => true,
    ...overrides
  } as IflowDeliveryPlanInput;
}

function failureCode(input: () => unknown): string {
  try {
    input();
  } catch (error) {
    assert.ok(isIflowDeliveryFailure(error), "必须是带 repair 的投递失败");
    return error.code;
  }
  assert.fail("回调本应抛错");
}

test("工作目录为空：拒绝投递并指向 iflowCwd", () => {
  assert.equal(failureCode(() => planIflowDelivery(baseInput({ workspace: "  " }))), "IFLOW_WORKSPACE_MISSING");
});

test("工作目录不存在：拒绝投递并说明需要重新选择目录", () => {
  assert.equal(
    failureCode(() => planIflowDelivery(baseInput({ workspace: "G:\\missing", directoryExists: () => false }))),
    "IFLOW_WORKSPACE_NOT_FOUND"
  );
});

test("绑定会话但缺续接参数：先报告配置缺口，不静默新开会话", () => {
  const code = failureCode(() => planIflowDelivery(baseInput({
    sessionId: "session-aaaa",
    resumeTemplate: "",
    sessionRecordExists: () => false
  })));
  assert.equal(code, "IFLOW_RESUME_UNVERIFIED");
});

test("绑定会话且已配置参数，但记录文件缺失：判为会话不存在并给出记录路径", () => {
  let repair = "";
  try {
    planIflowDelivery(baseInput({
      sessionId: "session-aaaa",
      resumeTemplate: '["--resume","{sessionId}"]',
      sessionRecordExists: () => false
    }));
    assert.fail("应抛出会话不存在");
  } catch (error) {
    assert.ok(isIflowDeliveryFailure(error));
    assert.equal(error.code, "IFLOW_SESSION_NOT_FOUND");
    repair = error.repair;
  }
  assert.match(repair, /session-aaaa\.jsonl/);
  assert.match(repair, /重新扫描/);
});

test("绑定会话成功规划：argv 只寻址该会话，并记录投递前记录体积", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");
  const workspace = "G:\\repo-fixture";
  const projectKey = iflowProjectKey(workspace);
  const recordPath = iflowSessionRecordPath(home, projectKey, "session-bbbb");
  fs.mkdirSync(path.dirname(recordPath), { recursive: true });
  fs.writeFileSync(recordPath, '{"timestamp":"2026-01-01T00:00:00.000Z"}\n', "utf8");

  const plan = planIflowDelivery(baseInput({
    home,
    workspace,
    sessionId: "session-bbbb",
    resumeTemplate: '["--resume","{sessionId}"]'
  }));

  assert.equal(plan.mode, "resume");
  assert.equal(plan.projectKey, projectKey);
  assert.equal(plan.sessionRecordPath, recordPath);
  assert.ok(plan.sessionRecordSize > 0);
  assert.deepEqual(plan.args.slice(0, 2), ["--resume", "session-bbbb"]);
  assert.ok(plan.args.includes("--prompt"));
  assert.equal(plan.args.filter(arg => arg === "RabiRoute 注入测试").length, 1);
  assert.ok(plan.args.includes("--yolo"));
});

test("未绑定会话：创建模式，不带任何续接参数", t => {
  const root = privateRoot(t);
  const plan = planIflowDelivery(baseInput({ home: path.join(root, ".iflow"), sessionId: "" }));
  assert.equal(plan.mode, "create");
  assert.equal(plan.args.some(arg => arg === "--resume"), false);
  assert.equal(plan.sessionRecordPath, "");
  assert.equal(plan.sessionRecordSize, 0);
});

test("Windows .cmd 入口：只传固定取件指令，正文留在私有文件", t => {
  const root = privateRoot(t);
  const plan = planIflowDelivery(baseInput({
    home: path.join(root, ".iflow"),
    launch: { kind: "command", command: "C:\\npm\\iflow.cmd" }
  }));
  assert.equal(plan.useCommandScript, true);
  assert.equal(plan.prompt, IFLOW_PROMPT_PICKUP_INSTRUCTION);
  assert.equal(plan.args.some(arg => arg.includes("RabiRoute 注入测试")), false);
});

test("超长消息：不再内联进 argv，改用取件指令", t => {
  const root = privateRoot(t);
  const plan = planIflowDelivery(baseInput({
    home: path.join(root, ".iflow"),
    message: "长".repeat(2500)
  }));
  assert.equal(plan.prompt, IFLOW_PROMPT_PICKUP_INSTRUCTION);
  assert.ok(plan.args.every(arg => arg.length < 2000));
});

test("审批模式映射到 CLI 真实布尔 flag", t => {
  const root = privateRoot(t);
  const plan = planIflowDelivery(baseInput({ home: path.join(root, ".iflow"), approvalMode: "plan" }));
  assert.ok(plan.args.includes("--plan"));
  assert.equal(plan.args.includes("--yolo"), false);
});

test("会话记录校验与规划使用同一个项目键", t => {
  const root = privateRoot(t);
  const home = path.join(root, ".iflow");
  const workspace = "G:\\repo-fixture";
  const projectKey = iflowProjectKey(workspace);
  const missing = verifyIflowSessionRecord(home, projectKey, "session-cccc");
  assert.equal(missing.exists, false);
  assert.equal(missing.path, path.join(home, "projects", projectKey, "session-cccc.jsonl"));
});
