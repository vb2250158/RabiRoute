import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";

const appSource = fs.readFileSync(new URL("../src/App.vue", import.meta.url), "utf8");
const styles = fs.readFileSync(new URL("../src/shell.css", import.meta.url), "utf8");
const localeSwitcher = fs.readFileSync(new URL("../src/components/LocaleSwitcher.vue", import.meta.url), "utf8");

function sidebarFooter(): string {
  const footer = appSource.match(/<div class="sidebar-footer">([\s\S]*?)<\/div>\s*<\/v-navigation-drawer>/)?.[1] ?? "";
  assert.ok(footer, "The sidebar footer is rendered inside the navigation drawer.");
  return footer;
}

test("role creation leaves the sidebar footer and lives on the role list page", () => {
  assert.match(appSource, /const roleServicesCommands = computed\(\(\) => roleServicesActive\.value && activeRoleServicesTab\.value === "roles"/);
  assert.match(appSource, /webCommandsInSlot\(pluginCatalogStore\.commands\.value, "sidebar-footer-primary", route\.path\)/);
  assert.match(appSource, /v-for="command in roleServicesCommands"/);
  assert.doesNotMatch(appSource, /sidebarPrimaryCommands/);
  assert.doesNotMatch(sidebarFooter(), /sidebar-footer-primary|roleServicesCommands|create-role/);
});

test("the sidebar dock groups status, tools and account in one card", () => {
  const footer = sidebarFooter();
  assert.match(footer, /<div class="sidebar-dock">/);
  assert.match(footer, /<Transition name="sidebar-status" mode="out-in">/);
  assert.match(footer, /<LocaleSwitcher compact \/>/);
  assert.match(footer, /v-for="item in footerNavItems"/);
  assert.match(footer, /icon="mdi-github" aria-label="GitHub" title="GitHub"/);
  assert.match(footer, /<v-menu v-if="sidebarCommands\.length" location="top end"/);
  assert.match(footer, /v-for="command in sidebarCommands"/);
  assert.match(footer, /<RabiAccountDock \/>/);
  assert.match(styles, /\.sidebar-dock \{[\s\S]*?background: var\(--rr-surface\);/);
  assert.match(styles, /\.sidebar-more-menu\.v-list \{/);
  assert.match(styles, /@media \(prefers-reduced-motion: reduce\) \{\s*\.sidebar-dock \{ animation: none; \}/);
  assert.match(localeSwitcher, /defineProps<\{ compact\?: boolean \}>\(\)/);
});
