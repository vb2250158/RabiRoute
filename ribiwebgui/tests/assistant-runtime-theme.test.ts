import assert from "node:assert/strict";
import test from "node:test";
import { assistantPanelStyles } from "../../packages/assistant-runtime/ui/assistant-panel-styles.js";

test("shared voice bubbles follow Web and desktop theme colors while keeping DSW fallbacks", () => {
  for (const [token, fallback] of [["subtle", "background-secondary"], ["accent-surface", "background-tertiary"], ["muted", "text-secondary"]]) {
    assert.ok(assistantPanelStyles.includes("var(--rr-" + token + ",var(--dsw-alias-" + fallback + ","));
  }
  assert.match(assistantPanelStyles, /\.va-message-bubble\{[^}]+background:var\(--va-subtle\)/);
  assert.match(assistantPanelStyles, /data-role=user\] \.va-message-bubble\{[^}]+background:var\(--va-bubble\)/);
});
