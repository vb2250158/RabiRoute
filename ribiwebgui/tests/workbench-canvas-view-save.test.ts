import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test, { type TestContext } from "node:test";
import ts from "typescript";
import { effectScope, nextTick, ref, watch } from "vue";

type View = { x: number; y: number; scale: number };
type RecordView = { id: string; view?: View };
const source = readFileSync(new URL("../../src/plugins/io.rabiroute.manager.video/web/pages/VideoPage.vue", import.meta.url), "utf8");
const block = source.slice(source.indexOf("let archivedViewTimer"), source.indexOf("type GroupRect ="));
const code = ts.transpileModule(block, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function setup(t: TestContext, view?: View) {
  const scope = effectScope();
  const clock = new Map<number, () => void>();
  let number = 0, dispose!: () => void;
  const saves: { base: RecordView; edited: RecordView }[] = [];
  const state = {
    disposed: false, mediaCanvasId: ref("one"), projectId: ref("project"), projectHome: ref(false),
    workspaceGraph: ref<RecordView>({ id: "one", view }), notice: ref(""), draftLoaded: ref(false),
    scale: ref(1), watch,
    canvas: {
      dragging: ref(false), offset: ref({ x: 3, y: 4 }),
      viewState: (): View => ({ ...state.canvas.offset.value, scale: state.scale.value }),
      applyView(value: View) {
        state.scale.value = value.scale;
        state.canvas.offset.value = { x: value.x, y: value.y };
        return true;
      },
    },
    setTimeout(callback: () => void) { clock.set(++number, callback); return number; },
    clearTimeout(id: number) { clock.delete(id); },
    onBeforeUnmount(fn: () => void) { dispose = fn; },
    async commitWorkflow(edit: (base: RecordView) => RecordView, base: RecordView) {
      saves.push({ base, edited: edit(base) });
    },
  };
  const ui = scope.run(() => new Function(...Object.keys(state), code +
    "\nreturn {applyArchivedCanvasView, scheduleCanvasViewSave, saveCanvasView};")(...Object.values(state)));
  const leave = () => { dispose(); scope.stop(); };
  t.after(leave);
  return { state, ui, saves, leave, count: () => clock.size, tick: async () => {
    for (const [id, callback] of [...clock]) { clock.delete(id); callback(); }
    await nextTick();
  } };
}

test("placeholder canvases restore an archived viewport and save only a changed view against the displayed revision", async t => {
  assert.match(source, /if \(!background && !applyArchivedCanvasView\(\)\) canvas\.center\("draft-1"\)/);
  const view = { scale: 0.75, x: -14, y: 15 };
  const { state, ui, saves, tick } = setup(t, view);
  assert.equal(ui.applyArchivedCanvasView(), true);
  state.draftLoaded.value = true;
  await nextTick();
  await tick();
  assert.equal(saves.length, 0);
  state.scale.value = 0.9;
  state.scale.value = 1.2;
  await nextTick();
  await tick();
  await ui.saveCanvasView();
  assert.equal(saves.length, 1);
  assert.equal(saves[0].base, state.workspaceGraph.value);
  assert.deepEqual(saves[0].edited.view, { ...view, scale: 1.2 });
});

test("a first viewport waits for the draft without polling, then archives once", async t => {
  const { state, ui, count, saves, tick } = setup(t);
  assert.equal(ui.applyArchivedCanvasView(), false);
  state.scale.value = 0.8;
  await nextTick();
  await ui.saveCanvasView();
  assert.equal(count(), 0);
  state.draftLoaded.value = true;
  await nextTick();
  assert.equal(count(), 1);
  state.draftLoaded.value = false;
  await nextTick();
  assert.equal(count(), 0);
  state.draftLoaded.value = true;
  await nextTick();
  await tick();
  assert.equal(count(), 0);
  assert.deepEqual(saves.map(s => s.edited.view), [{ x: 3, y: 4, scale: 0.8 }]);
});

test("switching or leaving the canvas cancels a pending view save", async t => {
  const { state, count, leave, tick, saves } = setup(t);
  state.draftLoaded.value = true;
  await nextTick();
  assert.equal(count(), 1);
  state.mediaCanvasId.value = "two";
  assert.equal(count(), 0);
  state.scale.value = 1.3;
  await nextTick();
  assert.equal(count(), 1);
  leave();
  assert.equal(count(), 0);
  await tick();
  assert.deepEqual(saves, []);
});
