import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import test from "node:test";
import { compileScript, parse } from "@vue/compiler-sfc";
import ts from "typescript";
import * as vue from "vue";
import { modelLibraryCategories } from "../src/components/modelLibraryCategories";
import { localCliImageOptions } from "../src/localCliCatalog";
import * as sharing from "../../src/shared/rabiLinkModelServices";

test("Interconnection lists only installed and configured models in each category", async () => {
  const component = new URL("../../src/plugins/io.rabiroute.manager.core/web/components/ModelServiceScope.vue", import.meta.url);
  const descriptor = parse(readFileSync(component, "utf8")).descriptor;
  const script = compileScript(descriptor, { id: "model-sharing-list" }).content;
  const { outputText } = ts.transpileModule(script, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  const module = { exports: {} };
  const loadOnMount: (() => Promise<void>)[] = [];
  const required = createRequire(component);
  const cli = (id: string, installed: boolean) => ({
    id, label: id, installed, models: [{ id: "text", label: "Text" }], imageModels: [{ id: "image", label: "Image" }]
  });
  const api = (id: string, kind: string, configured: boolean) => ({ id, kind, configured, name: id, model: id });
  const mocks: Record<string, unknown> = {
    "@shared/rabiLinkModelServices": sharing,
    vue: {
      ...vue,
      onMounted: (load: () => Promise<void>) => loadOnMount.push(load),
      useModel: (props: Record<string, unknown>, name: string) => vue.toRef(props, name)
    },
    "i18n/index": { useI18n: () => ({ isEnglish: vue.ref(false) }) },
    modelLibraryCategories: { modelLibraryCategories },
    userFacingError: { userFacingError: String },
    localCliCatalog: { localCliImageOptions, readLocalCliProviders: async () => [cli("present", true), cli("absent", false)] },
    antigravityCliModelService: {
      antigravityCliProviderId: "antigravityCli", readAntigravityCliProvider: async () => cli("antigravityCli", false)
    },
    apiModelCatalog: {
      isApiModelProvider: () => true,
      readApiModelCatalog: async (view: string) => ({
        services: view === "configured"
          ? [api("search-configured", "search", true), api("search-unconfigured", "search", false)]
          : [api("subscription", "llm", true)]
      })
    },
    speechModelManagementClient: { speechModelManagementClient: { snapshot: async () => ({
      models: [
        { alias: "voice-present", name: "Downloaded voice", capability: "tts", downloaded: true },
        { alias: "voice-absent", name: "Downloadable voice", capability: "tts", downloaded: false }
      ]
    }) } },
    mediaServiceClient: { createMediaServiceClient: () => ({ request: async (path: string) => ({
      models: path === "/status"
        ? [{ id: "video-present", mode: "video" }, { id: "video-absent", mode: "video" }]
        : [{ id: "video-present", label: "Installed video", installed: true }, { id: "video-absent", label: "Downloadable video", installed: false }]
    }) }) }
  };
  runInNewContext(outputText, {
    module, exports: module.exports,
    require: (name: string) => Object.entries(mocks).find(([key]) => name === key || name.endsWith("/" + key))?.[1] ?? required(name)
  });
  const scope = vue.effectScope();
  try {
    const props = { providing: true, scope: {}, modelValue: {}, categoryScope: {} };
    const compiled = module.exports as { default: vue.ComponentOptions };
    const state = scope.run(() => compiled.default.setup!(props, { expose() {}, emit() {} } as vue.SetupContext)) as {
      listed: vue.ComputedRef<{ id: string }[]>; select: (category: string) => void; search: vue.Ref<string>;
    };
    const ids = () => Array.from(state.listed.value, row => row.id);
    await Promise.all(loadOnMount.map(load => load()));
    assert.deepEqual(ids(), ["voice-present"]);
    for (const [category, expected] of [
      ["video", ["video-present"]], ["image", ["cli:present:image"]],
      ["llm", ["cli:present:text", "api:subscription"]], ["search", ["api:search-configured"]],
      ["asr", []], ["speaker", []]
    ] as const) {
      state.select(category);
      await new Promise(resolve => setImmediate(resolve));
      assert.deepEqual(ids(), expected, category);
    }
    state.select("video");
    state.search.value = "Downloadable video";
    assert.deepEqual(ids(), []);
  } finally {
    scope.stop();
  }
});
