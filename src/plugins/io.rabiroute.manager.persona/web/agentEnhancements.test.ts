import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pluginTranslations } from "./translations";
import { enhancementDetail } from "../../../../ribiwebgui/src/agentSessions/agentEnhancements";

const json = (file: string) => JSON.parse(readFileSync(new URL("../../" + file, import.meta.url), "utf8"));

test("the integration dialog lists only the lifecycle events registered by each command plugin", () => {
  for (const adapter of ["codex", "workbuddy", "antigravity"]) {
    const path = adapter === "antigravity" ? "hooks.json" : "hooks/hooks.json";
    assert.deepEqual(enhancementDetail(adapter, "hook").steps.map(item => item.event),
      Object.keys(json(`rabi-${adapter}-context/${path}`).hooks));
  }
  assert.deepEqual(enhancementDetail("dsh", "hook").steps.map(step => step.event),
    ["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse", "AssistantProgress", "Stop"]);
  assert.deepEqual(enhancementDetail("unknown", "hook").steps, []);
});

test("every published enhancement has details and no other tag claims lifecycle events", () => {
  const fallback = enhancementDetail("unknown", "unknown");
  for (const adapter of ["codex", "workbuddy", "antigravity", "dsh", "claude-code", "minimax-code", "opencode"]) {
    const descriptor = json(`io.rabiroute.agent.${adapter}/agent-adapter.json`);
    for (const { id } of [...descriptor.rabiEnhancements ?? [], { id: "subagents" }]) {
      const data = enhancementDetail(descriptor.type, id);
      assert.notEqual(data.summary, fallback.summary, id);
      assert.equal(data.steps.length > 0, id === "hook");
    }
  }
});

test("hook explanations distinguish model context, delivery and adapter-specific limits", () => {
  for (const type of ["codex", "workbuddy", "antigravity", "dsh"]) {
    const { summary, steps, notes, automation } = enhancementDetail(type, "hook");
    const rules = automation.flatMap(section => section.lines).join(" ");
    assert.match(rules, /自定义脚本/);
    assert.match(rules, /冷却/);
    assert.match(rules, type === "codex" ? /仅限本机/ : type === "dsh" ? /伴随插件/ : /只能选择任务完成/);
    assert.match(summary, type === "dsh" ? /用户消息/ : type === "antigravity" ? /injectSteps/ : /additionalContext/);
    assert.match(steps.find(s => s.event === "PostToolUse")!.basis, /18,000/);
    assert.match(steps[0]!.basis, type === "antigravity" ? /系统消息/ : /会话 ID/);
    assert.match(notes.flatMap(item => item.lines).join(" "), /rabi:refresh/);
    const strings = [
      summary, "触发与注入", "自动化与扩展", "依据",
      ...steps.flatMap(s => [s.title, s.basis, s.action, s.body, s.hint, ...s.settings.flatMap(item => [item.title, item.body])]),
      ...[...notes, ...automation].flatMap(section => [section.title, ...section.lines]),
    ];
    for (const table of [pluginTranslations.en, pluginTranslations.ja]) {
      for (const key of strings) assert.ok(Object.hasOwn(table, key), key);
    }
  }
  assert.deepEqual(enhancementDetail("codex", "skills").automation, []);
  assert.deepEqual(enhancementDetail("unknown", "hook").notes, []);
});

test("stage settings distinguish shared switches, delivery-only progress and follow-up prompts", () => {
  for (const type of ["codex", "workbuddy", "antigravity", "dsh"]) {
    const { steps } = enhancementDetail(type, "hook");
    for (const step of steps) {
      const controls = step.settings.map(item => item.title);
      switch (step.event) {
        case "Stop":
          assert.deepEqual(controls, ["计划任务完成通知", "自动追问"]);
          assert.equal(step.action, "系统处理");
          break;
        case "AssistantProgress":
          assert.deepEqual(controls, ["事件投递"]);
          assert.equal(step.action, "系统处理");
          break;
        default:
          assert.equal(step.action, "系统注入");
          assert.deepEqual(controls, [step.event.endsWith("ToolUse") ? "工具调用时刷新上下文" : "会话上下文"]);
      }
    }
  }
});
