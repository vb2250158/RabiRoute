import { performance } from "node:perf_hooks";
import type { QuickJSHandle } from "quickjs-emscripten-core";
import { decodeShortcutPng, requireShortcutRuntime, type Png } from "./shortcutResources.js";

const controlActions = new Set(["windows.list", "windows.activate", "screen.capture", "screen.capture.background", "screen.wait", "input.perform", "input.background", "apps.list", "apps.open"]);

function plainObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

function scriptResult(value: unknown): Record<string, unknown> | undefined {
  if (!plainObject(value)) return undefined;
  const frame = plainObject(value.capture) ? value.capture : value;
  // Raw media stays in the host. The VM receives metadata and a bounded pixel sampler.
  const filter = (entry: Record<string, unknown>) => Object.fromEntries(Object.entries(entry).filter(([key]) => key !== "data"));
  return { ...filter(value), ...(frame !== value && { capture: filter(frame) }) };
}

function imageOf(value: unknown): Png | undefined {
  if (!plainObject(value)) return undefined;
  const frame = plainObject(value.capture) ? value.capture : value;
  if (frame.mimeType !== "image/png" || typeof frame.data !== "string" || frame.data.length > 16 * 1024 ** 2) return undefined;
  return decodeShortcutPng(Buffer.from(frame.data, "base64"));
}

export async function runShortcutScript(source: string, args: unknown, params: {
  signal: AbortSignal;
  device(command: Record<string, unknown>): Promise<unknown>;
  initialImage?: unknown;
  maxCommands: number;
}) {
  const { newQuickJSWASMModuleFromVariant } = requireShortcutRuntime("quickjs-emscripten-core") as typeof import("quickjs-emscripten-core");
  const { default: variant } = requireShortcutRuntime("@jitl/quickjs-wasmfile-release-sync") as typeof import("@jitl/quickjs-wasmfile-release-sync");
  const module = await newQuickJSWASMModuleFromVariant(variant);
  params.signal.throwIfAborted();
  const runtime = module.newRuntime();
  runtime.setMemoryLimit(12 * 1024 ** 2);
  runtime.setMaxStackSize(256 * 1024);
  let deadline = performance.now() + 250;
  runtime.setInterruptHandler(() => params.signal.aborted || performance.now() >= deadline);
  const vm = runtime.newContext();
  let previous: unknown = params.initialImage;
  let decoded: Png | undefined, checkedImage = false;
  const pixel = vm.newFunction("pixel", (xHandle, yHandle) => {
    if (!checkedImage) { decoded = imageOf(previous); checkedImage = true; }
    const x = vm.getNumber(xHandle), y = vm.getNumber(yHandle);
    if (!decoded || !Number.isSafeInteger(x) || !Number.isSafeInteger(y) || x < 0 || y < 0 || x >= decoded.width || y >= decoded.height) return vm.undefined;
    const offset = (y * decoded.width + x) * 4;
    return vm.newNumber(decoded.data.readUIntBE(offset, 3));
  });
  let run: QuickJSHandle | undefined;
  try {
    vm.setProp(vm.global, "pixel", pixel);
    run = vm.unwrapResult(vm.evalCode(`(${source})`, "shortcut.js"));
    if (vm.typeof(run) !== "function") throw Error("A shortcut script must evaluate to a function.");
    let state: unknown;
    for (let iteration = 0; iteration <= params.maxCommands; iteration++) {
      params.signal.throwIfAborted();
      deadline = performance.now() + 250;
      const payload = JSON.stringify({ args, state, previous: scriptResult(previous) });
      if (payload.length > 512_000) throw Error("Script input exceeds the size limit.");
      const input = vm.unwrapResult(vm.evalCode(`JSON.parse(${JSON.stringify(payload)})`));
      let output: QuickJSHandle | undefined;
      let next: unknown;
      try { output = vm.unwrapResult(vm.callFunction(run, vm.undefined, input)); next = vm.dump(output); }
      finally { output?.dispose(); input.dispose(); }
      if (!plainObject(next)) throw Error("A shortcut script must return a result object.");
      if (next.done === true) return { state: "completed", value: next.value };
      if (iteration === params.maxCommands || !plainObject(next.command) || typeof next.command.action !== "string" || !controlActions.has(next.command.action)) {
        throw Error("The script reached its command limit or requested an unavailable device action.");
      }
      state = next.state;
      previous = await params.device(next.command);
      checkedImage = false;
      decoded = undefined;
      if (plainObject(previous) && ["uncertain", "cancelled", "yielded"].includes(String(previous.state))) return previous;
    }
    throw Error("The script did not finish within its command budget.");
  } finally { run?.dispose(); pixel.dispose(); vm.dispose(); runtime.dispose(); }
}
