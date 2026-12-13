import assert from "node:assert/strict";
import fs from "node:fs";
import test from "node:test";
import { pluginTranslation, registerPluginTranslations, type PluginTranslationCatalogs } from "../src/i18n/translationRegistry";
import { translateText } from "../src/i18n";

test("source Web plugins with catalogs register their owned copy and release it without removing host copy", async () => {
  const sourceRoot = new URL("../../src/plugins/", import.meta.url);
  const disposers: Array<() => void> = [];
  const plugins: Array<{ directory: string; webEntry: URL; first?: [string, string] }> = [];
  const hostCopy = new Map<string, string>();
  const hostSettings = translateText("设置", "en");
  let registrations = 0;
  for (const directory of fs.readdirSync(sourceRoot)) {
    const packageRoot = new URL(`${directory}/`, sourceRoot);
    const packageFile = new URL("package.json", packageRoot);
    if (!fs.existsSync(packageFile)) continue;
    const pkg = JSON.parse(fs.readFileSync(packageFile, "utf8"));
    const catalogFile = new URL("web/translations.ts", packageRoot);
    if (!pkg.rabi?.webSource || !fs.existsSync(catalogFile)) continue;
    const { pluginTranslations, translations } = await import(catalogFile.href);
    const catalogs: PluginTranslationCatalogs = pluginTranslations ?? translations;
    assert.ok(catalogs, `${directory} must export its catalog`);
    const first = Object.entries(catalogs.en || {})[0];
    plugins.push({ directory, webEntry: new URL(pkg.rabi.webSource, packageRoot), first });
    if (first) hostCopy.set(first[0], translateText(first[0], "en"));
  }
  try {
    for (const { directory, webEntry, first } of plugins) {
      const module = await import(webEntry.href);
      const previous = first && pluginTranslation("en", first[0]);
      const instanceApi = {
        instanceId: `test:${directory}`, pluginId: directory,
        registerPage: () => () => {}, registerSettingsRenderer: () => () => {},
        registerStatusRenderer: () => () => {}, registerTheme: () => () => {},
        registerCommand: () => () => {}, asComponent: (component: unknown) => component
      };
      disposers.push(module.activate({
        instanceIds: [instanceApi.instanceId], forInstance: () => instanceApi,
        registerTranslations: (values: PluginTranslationCatalogs) => {
          if (first) assert.equal(values.en?.[first[0]], first[1], `${directory} must register its own catalog`);
          registrations++;
          return registerPluginTranslations(directory, values);
        }
      }));
      if (first) {
        const [source, translated] = first;
        assert.equal(pluginTranslation("en", source), previous ?? translated);
      }
    }
    assert.equal(registrations, plugins.length);
    assert.ok(hostCopy.size > 10, "exercise actual nonempty plugin catalogs");
    assert.equal(translateText("CLI 可执行路径", "en"), hostCopy.get("CLI 可执行路径"));
    assert.equal(translateText("设置", "en"), hostSettings);
  } finally {
    for (const dispose of disposers.reverse()) dispose();
  }
  for (const [source, before] of hostCopy) {
    assert.equal(pluginTranslation("en", source), undefined, "unloading releases the plugin copy");
    assert.equal(translateText(source, "en"), before, "unloading preserves the host copy");
  }
  assert.equal(translateText("设置", "en"), hostSettings);
});
