import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { readPreview } from "../../../../../ribiwebgui/src/readPreviewCache";
import {
  cachedWorkbenchMediaTitle, readWorkbenchPreview, refreshWorkbenchMediaPreview, restoreWorkbenchMediaPreview,
  workbenchCanvasListKey, writeWorkbenchPreview,
} from "./workbenchReadPreviews";

function storage() {
  const records = new Map<string, string>();
  return {
    getItem: (key: string) => records.get(key) ?? null,
    setItem: (key: string, value: string) => records.set(key, value),
    removeItem: (key: string) => records.delete(key),
  };
}
function browser(t: TestContext) {
  const state = { __RABI_MANAGER_API_BASE__: "/manager/a", localStorage: storage(), sessionStorage: storage() };
  const previous = Object.getOwnPropertyDescriptor(globalThis, "window");
  Object.defineProperty(globalThis, "window", { configurable: true, value: state });
  t.after(() => previous ? Object.defineProperty(globalThis, "window", previous) : Reflect.deleteProperty(globalThis, "window"));
  return state;
}

test("lists restore in a reopened tab and remain isolated by Manager and project", t => {
  const state = browser(t);
  const home = ["workbench", "projects"], a = workbenchCanvasListKey("a"), b = workbenchCanvasListKey("b");
  writeWorkbenchPreview(home, [{ id: "a" }]);
  writeWorkbenchPreview(a, [{ id: "canvas-a" }]);
  writeWorkbenchPreview(b, []);
  state.sessionStorage = storage();
  assert.deepEqual(readWorkbenchPreview(home), [{ id: "a" }]);
  assert.deepEqual(readWorkbenchPreview(a), [{ id: "canvas-a" }]);
  assert.deepEqual(readWorkbenchPreview(b), []);
  state.__RABI_MANAGER_API_BASE__ = "/manager/b";
  assert.equal(readWorkbenchPreview(a), undefined);
  state.__RABI_MANAGER_API_BASE__ = "/manager/a";
  writeWorkbenchPreview(a, undefined);
  assert.equal(readWorkbenchPreview(a), undefined);
  assert.deepEqual(readWorkbenchPreview(b), []);
});

test("the default model picker restores only the matching type and computer and discards denied reads", async t => {
  const state = browser(t);
  const image = "图片默认模型", audio = "音频默认模型", device = "computer-a";
  const model = { value: "model-a", title: "Model A", service: "ComfyUI", subtitle: "Available" };
  const signal = new AbortController().signal;
  await refreshWorkbenchMediaPreview(image, device, signal, async () => [model]);
  state.sessionStorage = storage();
  restoreWorkbenchMediaPreview(image, device);
  assert.deepEqual(readPreview(["model-options", image, device]), [{ value: model.value, title: model.title, service: model.service }]);
  assert.equal(cachedWorkbenchMediaTitle(audio, device, model.value), undefined);
  assert.equal(cachedWorkbenchMediaTitle(image, "computer-b", model.value), undefined);
  await assert.rejects(refreshWorkbenchMediaPreview(image, device, signal, async () => { throw new Error("offline"); }));
  assert.equal(cachedWorkbenchMediaTitle(image, device, model.value), model.title);
  await assert.rejects(refreshWorkbenchMediaPreview(image, device, signal, async () => {
    throw Object.assign(new Error("denied"), { status: 403 });
  }));
  assert.equal(cachedWorkbenchMediaTitle(image, device, model.value), undefined);
});
