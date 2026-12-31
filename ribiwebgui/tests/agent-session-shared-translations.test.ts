import assert from "node:assert/strict";
import test from "node:test";
import { pluginTranslation, registerPluginTranslations } from "../src/i18n/translationRegistry";
import { agentSessionTranslations } from "../src/agentSessions/translations";
import { pluginTranslations } from "../../src/plugins/io.rabiroute.manager.persona/web/translations";

test("either Agent page owner can retire while the other keeps the same translations", () => {
  for (const locale of ["en", "ja"] as const) {
    const all: Readonly<Record<string, string>> = pluginTranslations[locale];
    for (const [source, value] of Object.entries(agentSessionTranslations[locale])) {
      assert.equal(all[source], value, source);
    }
    const key = "Agent 会话目录访问受限。";
    const before = pluginTranslation(locale, key);
    const expected = agentSessionTranslations[locale][key];
    assert.ok(expected);
    for (const [first, second] of [[agentSessionTranslations, pluginTranslations], [pluginTranslations, agentSessionTranslations]] as const) {
      const releaseFirst = registerPluginTranslations("test.first", first);
      const releaseSecond = registerPluginTranslations("test.second", second);
      try {
        assert.equal(pluginTranslation(locale, key), expected);
        releaseFirst();
        assert.equal(pluginTranslation(locale, key), expected);
      } finally {
        releaseSecond();
        releaseFirst();
      }
      assert.equal(pluginTranslation(locale, key), before);
    }
  }
});
