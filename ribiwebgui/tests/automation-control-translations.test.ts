import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { translateText } from "../src/i18n";
import { pluginTranslation, registerPluginTranslations } from "../src/i18n/translationRegistry";
import { automationTranslations } from "../src/automation/translations";
import { agentSessionTranslations } from "../src/agentSessions/translations";
import { pluginTranslations as adapter } from "../../src/plugins/io.rabiroute.manager.message-adapter-control/web/translations";
import { pluginTranslations as persona } from "../../src/plugins/io.rabiroute.manager.persona/web/translations";

const languages = ["en", "ja"] as const;
const keys = Object.keys(automationTranslations.en) as Array<keyof typeof automationTranslations.en>;
const readControl = (name: string) => fs.readFileSync(new URL("../src/automation/" + name + ".vue", import.meta.url), "utf8");

test("either editor can translate the shared automation controls without the other plugin", () => {
  // Include pickers, field metadata, conditional help text and visible static labels.
  const labels = new Set<string>(["设备"]);
  for (const name of ["AutomationEndpointSettings", "AutomationDeviceAgentPicker", "AutomationParameterHelp"]) {
    const source = readControl(name);
    for (const match of source.matchAll(/(["'])([^"'<>\n]*\p{Script=Han}[^"'<>\n]*)\1/gu)) labels.add(match[2]);
    for (const match of source.matchAll(/>\s*(\p{Script=Han}[^<>\n]*?)\s*</gu)) labels.add(match[1]);
  }
  for (const key of keys) assert.ok(labels.has(key), "unused automation translation " + key);
  for (const [owner, catalog] of [["message-adapter-control", adapter], ["persona", persona]] as const) {
    const release = registerPluginTranslations(owner, catalog);
    try {
      for (const lang of languages) {
        for (const key of keys) assert.equal(pluginTranslation(lang, key), automationTranslations[lang][key], owner + " " + key);
        for (const key of labels) assert.notEqual(translateText(key, lang), key, owner + " " + lang + " " + key);
      }
    } finally {
      release();
    }
    for (const lang of languages) {
      for (const key of keys) assert.equal(pluginTranslation(lang, key), undefined);
      assert.notEqual(translateText("最长等待（秒）", lang), "最长等待（秒）");
    }
  }
});

test("the Agent picker agrees with the session list and uses translated search and help", () => {
  for (const lang of languages) {
    for (const key of ["设备", "没有匹配的 Agent 端"] as const) {
      assert.equal(automationTranslations[lang][key], agentSessionTranslations[lang][key]);
    }
  }
  const settings = readControl("AutomationEndpointSettings");
  for (const mode of ["逐条处理", "仅合并到消息处理 Agent", "合并后按规则投递"]) {
    assert.ok(settings.includes('title: t("' + mode + '")'));
  }
  const help = readControl("AutomationParameterHelp");
  assert.match(help, /:text="helpText"/);
  assert.match(help, /:aria-label="helpText"/);
});
