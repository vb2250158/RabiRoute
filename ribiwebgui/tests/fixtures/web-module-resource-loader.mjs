export async function resolve(specifier, context, next) {
  if (!specifier.startsWith("/api/plugins/modules/deferred-")) return next(specifier, context);
  const [, , , , id, rev] = specifier.split("/");
  const key = JSON.stringify(id.slice("deferred-".length) + rev[0]);
  const source = `const fixture = globalThis.__webResourceFixture;
    await fixture.evaluate(${key});
    export function activate() { return fixture.start(${key}); }`;
  return { url: "data:text/javascript," + encodeURIComponent(source), shortCircuit: true };
}
