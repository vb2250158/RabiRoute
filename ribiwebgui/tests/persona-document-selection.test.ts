import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test, type TestContext } from "node:test";
import vm from "node:vm";
import { setImmediate as settle } from "node:timers/promises";
import ts from "typescript";
import { computed, effectScope, nextTick, reactive, ref, watch } from "vue";
import { roleConfigLocation } from "../src/roleScopedNavigation";
import { personaOptionDisplayName } from "../src/personaPresentation";

const page = new URL("../../src/plugins/io.rabiroute.manager.persona/web/pages/PersonaDocumentPage.vue", import.meta.url);
const source = readFileSync(page, "utf8");
const setup = source.slice(source.indexOf("const route = useRoute();"), source.indexOf("</script>"));
const script = ts.transpileModule(setup, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

function mount(t: TestContext, device = "", requested = "same / role") {
  const id = "same / role";
  const route = reactive({ params: { roleId: requested }, query: { source: device } });
  const store = reactive({
    selectedRoleId: id, sourceDeviceId: device, catalog: [{ roleId: id, title: "Title" }],
    detail: { roleId: id, rolePath: "fixture.md", routes: [] }, draft: { agentRoleFile: "persona.md" },
    get selectedGateway() { return { agentRoleId: this.selectedRoleId, agentRoleDeviceId: this.sourceDeviceId }; },
    selectedRuntime: { roleInfo: { options: [] } }
  });
  const reads: { id: string; file: string; device: string; resolve(value: string): void }[] = [];
  const scope = effectScope();
  t.after(() => scope.stop());
  const view = scope.run(() => vm.runInNewContext("(function(){" + script
    + "\nreturn { backPath, personaSource, personaLoading, personaName, personaPath };})()", {
    computed, ref, watch, roleConfigLocation, personaOptionDisplayName, userFacingError: String,
    useRoute: () => route, useRoleStore: () => store, renderMarkdownPreview: String,
    readPersonaDocument: (id: string, file: string, device: string) =>
      new Promise<string>(resolve => reads.push({ id, file, device, resolve }))
  }));
  return { view, route, store, reads, scope };
}

test("returning from a role document keeps the same computer even when there are no routes", async t => {
  for (const device of ["peer-1", ""]) {
    const { reads, view } = mount(t, device);
    assert.equal(reads.length, 1);
    const { resolve, ...identity } = reads[0]!;
    assert.deepEqual(identity, { id: "same / role", file: "persona.md", device });
    const back = view.backPath.value;
    assert.deepEqual(typeof back === "string" ? { path: back, query: {} } : back, { path: "/roles/same%20%2F%20role/config", query: device ? { source: device } : {} });
    assert.equal(view.personaName.value, "Title");
    assert.equal(view.personaPath.value, device ? "远端 PC peer-1 · same / role/persona.md" : "fixture.md");
    resolve("current");
    await settle();
    assert.equal(view.personaSource.value, "current");
  }
});

test("an unresolved legacy bookmark and a different selected role never query the old document", async t => {
  for (const role of ["", "another"]) {
    const { reads, route } = mount(t, "peer", role);
    assert.equal(reads.length, 0);
    route.params.roleId = "same / role";
    await nextTick();
    assert.equal(reads.length, 1);
  }
});

test("a source switch clears the old body and a later response cannot overwrite a same-name role", async t => {
  const { store, view, reads, route } = mount(t, "peer");
  route.query.source = "";
  await nextTick();
  assert.equal(view.personaLoading.value, false);
  assert.equal(reads.length, 1);
  store.sourceDeviceId = "";
  await nextTick();
  assert.equal(reads[1]?.device, "");
  reads[1]!.resolve("local");
  await settle();
  reads[0]!.resolve("old");
  await settle();
  assert.equal(view.personaSource.value, "local");
  assert.deepEqual(view.backPath.value.query, {});
  store.detail.roleId = "different";
  await nextTick();
  assert.equal(view.personaSource.value, "");
});

test("the disposed document ignores its pending result", async t => {
  const { scope, reads, view } = mount(t);
  scope.stop();
  reads[0]!.resolve("late");
  await settle();
  assert.equal(view.personaSource.value, "");
});
