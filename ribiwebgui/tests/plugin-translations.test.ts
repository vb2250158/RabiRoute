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
  const pendingStatus: string[][] = [];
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
    if (directory === "io.rabiroute.manager.core" || directory === "io.rabiroute.manager.message-adapter-control") {
      const en = catalogs.en?.["状态待确认"], ja = catalogs.ja?.["状态待确认"];
      assert.ok(en && ja, `${directory} must work without the other plugin`);
      pendingStatus.push([en, ja]);
    }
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
    assert.equal(pendingStatus.length, 2);
    assert.deepEqual(pendingStatus[0], pendingStatus[1], "shared status must be independent of activation order");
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

test("Core translates the device history and its action labels with Persona and session plugins off", async () => {
  const { pluginTranslations: core } = await import("../../src/plugins/io.rabiroute.manager.core/web/translations");
  const source = new URL("../../src/plugins/io.rabiroute.manager.core/web/computer/", import.meta.url);
  const labels = new Set<string>();
  for (const file of ["DeviceControlHistory.vue", "ControlTypeList.vue"]) {
    for (const match of fs.readFileSync(new URL(file, source), "utf8").matchAll(/'([^'\n]*\p{Script=Han}[^'\n]*)'/gu)) {
      labels.add(match[1]);
    }
  }
  const translations: PluginTranslationCatalogs = core;
  const dispose = registerPluginTranslations("io.rabiroute.manager.core", translations);
  try {
    for (const lang of ["en", "ja"] as const) {
      for (const label of labels) {
        const localized = translateText(label, lang);
        assert.ok(localized.trim() && (localized !== label || (lang === "ja" && translations.ja?.[label] === label)),
          lang + " missing " + label);
      }
      for (const label of ["控制方", "被控方", "录像已保存", "时间轴", "设备操控详情", "暂无可显示的连接"]) {
        assert.ok(pluginTranslation(lang, label), lang + " must be supplied by Core for " + label);
      }
    }
    assert.equal(translateText("控制方", "en"), "Controller");
    assert.equal(translateText("控制方", "ja"), "操作元");
  } finally {
    dispose();
  }
  const { pluginTranslations: persona } = await import("../../src/plugins/io.rabiroute.manager.persona/web/translations");
  for (const lang of ["en", "ja"] as const) {
    for (const label of ["控制方", "被控方", "录像已保存", "设备操控详情", "查询手柄状态"]) {
      assert.equal(Object.hasOwn(persona[lang], label), false);
      assert.equal(pluginTranslation(lang, label), undefined);
    }
  }
});

test("changing the active role, account or core owner preserves shared labels", async () => {
  const owners: [string, PluginTranslationCatalogs][] = [
    ["core", (await import("../../src/plugins/io.rabiroute.manager.core/web/translations")).pluginTranslations],
    ["accounts", (await import("../../src/plugins/io.rabiroute.manager.message-adapter-control/web/translations")).pluginTranslations],
    ["persona", (await import("../../src/plugins/io.rabiroute.manager.persona/web/translations")).pluginTranslations]
  ];
  for (const lang of ["en", "ja"] as const) {
    const shared = new Map<string, string>();
    for (const [owner, catalog] of owners) {
      for (const [key, text] of Object.entries(catalog[lang] ?? {})) {
        const previous = shared.get(key);
        if (previous !== undefined) assert.equal(text, previous, owner + " " + key);
        shared.set(key, text);
      }
    }
    for (const key of ["本机", "添加消息端", "清除筛选"]) {
      assert.notEqual(translateText(key, lang), key, "the shell supplies " + key);
    }
    for (const order of [owners, [...owners].reverse()]) {
      const release = order.map(([owner, catalog]) => registerPluginTranslations(owner, catalog));
      try {
        for (const key of ["暂不可用", "部分完成", "恢复默认", "检查失败", "控制方", "启用消息端"]) {
          assert.equal(pluginTranslation(lang, key), shared.get(key));
        }
        release[0]();
        for (const [_, catalog] of order.slice(1)) {
          for (const [key, text] of Object.entries(catalog[lang] ?? {})) assert.equal(pluginTranslation(lang, key), text, key);
        }
      } finally {
        for (const dispose of release) dispose();
      }
      assert.equal(pluginTranslation(lang, "控制方"), undefined);
    }
  }
});
