import assert from "node:assert/strict";
import test from "node:test";
import { computed } from "vue";
import { pluginTranslation, registerPluginTranslations, onPluginTranslationsChanged } from "./translationRegistry";
import { setLocale, translateText, useI18n } from "./index";

test("translation registrations retain other activations and release only their own catalogs", () => {
  let changes = 0;
  const stop = onPluginTranslationsChanged(() => { changes++; });
  const first = registerPluginTranslations("test:first", { en: { "插件生命周期测试": "Plugin lifecycle" }, ja: { "插件生命周期测试": "ライフサイクル" } });
  const second = registerPluginTranslations("test:second", { en: { "插件生命周期测试": "Plugin lifecycle" } });
  assert.equal(translateText(" 插件生命周期测试 ", "en"), " Plugin lifecycle ");
  assert.equal(translateText("插件生命周期测试", "ja"), "ライフサイクル");
  first();
  assert.equal(pluginTranslation("en", "插件生命周期测试"), "Plugin lifecycle");
  assert.equal(pluginTranslation("ja", "插件生命周期测试"), undefined);
  second();
  second();
  stop();
  assert.equal(translateText("插件生命周期测试", "en"), "插件生命周期测试");
  assert.equal(changes, 4);
});

test("a plugin registration cannot replace host shared copy or erase it on unload", () => {
  const before = translateText("设置", "en");
  assert.notEqual(before, "设置");
  const dispose = registerPluginTranslations("test:shared", { en: { "设置": "Different plugin settings" } });
  assert.equal(translateText("设置", "en"), before);
  dispose();
  assert.equal(translateText("设置", "en"), before);
});

test("conflicting plugin copy retains its active owner and restores the remaining owner after unload", () => {
  const originalWarn = console.warn;
  const warnings: unknown[][] = [];
  console.warn = (...values) => { warnings.push(values); };
  const first = registerPluginTranslations("test:first", { en: { "冲突测试": "First" } });
  const second = registerPluginTranslations("test:second", { en: { "冲突测试": "Second" } });
  try {
    assert.equal(pluginTranslation("en", "冲突测试"), "First");
    assert.equal(warnings.length, 1);
    first();
    assert.equal(pluginTranslation("en", "冲突测试"), "Second");
  } finally {
    console.warn = originalWarn;
    first();
    second();
  }
});

test("activating and retiring the full module list enumerates only the registering dictionaries", () => {
  let reads = 0;
  const release: Array<() => void> = [];
  try {
    for (let n = 0; n < 79; n++) {
      const en = new Proxy({ ["仅此模块" + n]: String(n), "同一翻译": "Shared" }, {
        ownKeys(value) { reads++; return Reflect.ownKeys(value); }
      });
      release.push(registerPluginTranslations("same-plugin", { en }));
    }
    assert.equal(reads, 79);
    for (const dispose of release.slice(1).reverse()) dispose();
    assert.equal(pluginTranslation("en", "同一翻译"), "Shared");
    assert.equal(pluginTranslation("en", "仅此模块1"), undefined);
    release[0]!();
    assert.equal(pluginTranslation("en", "同一翻译"), undefined);
    assert.equal(reads, 79);
  } finally { for (const dispose of release) dispose(); }
});

test("a registration snapshots both locales before publication", () => {
  const dictionary = { "快照": "Original" };
  const release = registerPluginTranslations("test", { en: dictionary });
  try {
    dictionary["快照"] = "Changed";
    assert.throws(() => registerPluginTranslations("invalid", {
      en: { "失败半边": "Invalid" }, get ja(): never { throw Error("translation failure"); }
    }), /translation failure/);
    const other = registerPluginTranslations("other", { ja: { "快照": "コピー" } });
    try {
      assert.equal(pluginTranslation("en", "快照"), "Original");
      assert.equal(pluginTranslation("en", "失败半边"), undefined);
    } finally { other(); }
  } finally { release(); }
});

test("a failed observer cannot prevent another observer or leak a registration", t => {
  const log = t.mock.method(console, "error", () => {});
  const fail = onPluginTranslationsChanged(() => { throw Error("observer failed"); });
  const values: Array<string | undefined> = [];
  const watch = onPluginTranslationsChanged(() => values.push(pluginTranslation("ja", "监听故障")));
  try {
    const release = registerPluginTranslations("observer", { ja: { "监听故障": "テスト" } });
    release();
    release();
    assert.deepEqual(values, ["テスト", undefined]);
    assert.equal(log.mock.callCount(), 2);
  } finally { fail(); watch(); }
});

test("Chinese text ignores dictionary churn while explicit locales and language switches stay reactive", () => {
  const initial = useI18n().locale.value;
  const phrase = "测试翻译刷新次数";
  let renders = 0;
  const current = computed(() => { renders++; return translateText(phrase); });
  const en = computed(() => translateText(phrase, "en"));
  const ja = computed(() => translateText(phrase, "ja"));
  setLocale("zh-CN");
  try {
    assert.deepEqual([current.value, en.value, ja.value], [phrase, phrase, phrase]);
    const release = registerPluginTranslations("locales", { en: { [phrase]: "Updated" }, ja: { [phrase]: "更新" } });
    try {
      assert.deepEqual([current.value, en.value, ja.value], [phrase, "Updated", "更新"]);
      assert.equal(renders, 1);
      setLocale("en");
      assert.equal(current.value, "Updated");
    } finally { release(); }
    assert.deepEqual([current.value, en.value, ja.value], [phrase, phrase, phrase]);
  } finally { setLocale(initial); }
});
