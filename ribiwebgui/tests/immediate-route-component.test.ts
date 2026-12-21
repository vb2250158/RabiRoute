import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { createRenderer, defineComponent, h, nextTick, type Component } from "vue";
import { createMemoryHistory, createRouter } from "vue-router";
import { ROUTE_LOAD_TIMEOUT_MS, createImmediateRouteComponent } from "../src/immediateRouteComponent";

test("a real async page mount reports readiness once and ignores loading and abandoned components", async () => {
  type Node = { parent?: Node; tag: string };
  const renderer = createRenderer<Node, Node>({
    createElement: tag => ({ tag }), createText: () => ({ tag: "text" }), createComment: () => ({ tag: "comment" }),
    insert(node, parent) { node.parent = parent; }, remove(node) { node.parent = undefined; },
    parentNode: node => node.parent ?? null, nextSibling: () => null,
    patchProp() {}, setText() {}, setElementText() {}
  });
  for (const abandon of [false, true]) {
    let complete!: (value: Component) => void;
    const loading = new Promise<Component>(resolve => { complete = resolve; });
    let mounts = 0;
    const root = { tag: "root" };
    const page = createImmediateRouteComponent(() => loading, { render: () => h("progress") }, {
      onPageMounted: () => { mounts++; }
    });
    renderer.render(h(page), root);
    await nextTick();
    assert.equal(mounts, 0);
    if (abandon) renderer.render(null, root);
    complete({ render: () => h("article") });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(mounts, abandon ? 0 : 1);
    renderer.render(null, root);
  }
});

test("route navigation completes before the page module resolves", async () => {
  const warnings: string[] = [];
  const originalWarn = console.warn;
  console.warn = (...values: unknown[]) => { warnings.push(values.map(String).join(" ")); };
  let resolvePage!: (component: Component) => void;
  const pageModule = new Promise<Component>(resolve => { resolvePage = resolve; });
  const loadingComponent = defineComponent({ name: "RouteLoadingTestPage", template: "<div>loading</div>" });
  const slowPage = createImmediateRouteComponent(() => pageModule, loadingComponent);
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: "/", component: defineComponent({ template: "<div>home</div>" }) },
      { path: "/slow", component: slowPage }
    ]
  });

  try {
    await router.push("/");
    await router.isReady();
    const navigation = router.push("/slow");
    const result = await Promise.race([
      navigation.then(() => "switched"),
      new Promise<string>(resolve => setTimeout(() => resolve("blocked"), 30))
    ]);

    assert.equal(result, "switched");
    assert.equal(router.currentRoute.value.path, "/slow");
    assert.equal(warnings.some(message => message.includes("defineAsyncComponent")), false);
    resolvePage(defineComponent({ template: "<div>slow</div>" }));
  } finally {
    console.warn = originalWarn;
  }
});

test("immediate route components have a bounded failure state", () => {
  const source = fs.readFileSync(path.resolve(import.meta.dirname, "../src/immediateRouteComponent.ts"), "utf8");
  assert.equal(ROUTE_LOAD_TIMEOUT_MS, 12_000);
  assert.match(source, /errorComponent: options\.errorComponent/);
  assert.match(source, /timeout: options\.timeoutMs \?\? getTimeoutMs\("webgui\.route\.load", 12000\)/);
});
