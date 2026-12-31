import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import ts from "typescript";
import { parse } from "@vue/compiler-sfc";

const file = new URL("../pages/PersonaTemplatePage.vue", import.meta.url);
const setup = parse(fs.readFileSync(file, "utf8")).descriptor.scriptSetup!.content;
const ast = ts.createSourceFile("page.ts", setup, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
const hooks = ast.statements.filter(node =>
  (ts.isFunctionDeclaration(node) && node.name?.text === "startPersonaEvents")
  || (ts.isExpressionStatement(node) && ts.isCallExpression(node.expression)
    && ["onMounted", "onBeforeUnmount"].includes(node.expression.expression.getText(ast))));
const js = ts.transpileModule(hooks.map(node => node.getText(ast)).join("\n"),
  { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;

for (const deviceId of ["", "remote"]) {
  test(`role editor starts and closes its own events without waiting on speech (${deviceId || "local"})`, async () => {
    let mount!: () => unknown;
    const cleanup: (() => void)[] = [];
    const calls: string[] = [];
    let finish!: () => void;
    const deferred = new Promise<void>(resolve => { finish = resolve; });
    const bindings = {
      onMounted: (fn: () => unknown) => { mount = fn; },
      onBeforeUnmount: (fn: () => void) => { cleanup.push(fn); },
      routeStore: { ensureRouteConfig: () => deferred, ensureDiagnostics: async () => {} },
      speech: { acquire() { calls.push("speech"); return deferred.then(() => () => {}); } },
      personaService: { deviceId, events(path: string) {
        calls.push(path);
        return { addEventListener() {}, close() { calls.push("closed"); } };
      } },
      connectorStateReady: { value: false }, overviewSkillBrowser: { dispose() {} }
    };
    new Function(...Object.keys(bindings), `
      let managerEvents, managerEventsReady, releaseSpeech, automationTemplateRequest,
        automationQqRequest, overviewShortcutRequest, roleChatRequest;
      ${js}
    `)(...Object.values(bindings));
    const mounted = mount();
    cleanup.forEach(fn => fn());
    assert.deepEqual(calls, ["/api/events", "closed"]);
    finish();
    await mounted;
    assert.deepEqual(calls, ["/api/events", "closed"]);
  });
}
