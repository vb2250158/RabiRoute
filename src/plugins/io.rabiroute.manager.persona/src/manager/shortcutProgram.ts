import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { ShortcutProgram } from "./personaShortcutOperations.js";
import { matchShortcutTemplate } from "./shortcutResources.js";
import { runShortcutScript } from "./shortcutScript.js";
import { recognizeShortcutImage } from "./shortcutOcr.js";

type Value = string | number | boolean | null;
type Predicate = { step: string; path: string; equals: Value };
export type ShortcutTarget = Record<string, unknown> & { kind: "computer" | "phone" | "android-display" };
export type StepState = "running" | "succeeded" | "failed" | "skipped" | "cancelled" | "uncertain";
export type ShortcutStepReceipt = {
  id: string;
  action: string;
  label?: string;
  requestId?: string;
  startedAt: number;
  endedAt?: number;
  state: StepState;
  detail?: unknown;
  error?: string;
};
export type ShortcutExecution = {
  executionId: string;
  roleId: string;
  shortcutId: string;
  revision: string;
  intent: string;
  target: ShortcutTarget;
  initiatedBy?: { kind: "web" | "agent" | "api"; provider?: string };
  state: Exclude<StepState, "skipped">;
  startedAt: number;
  endedAt?: number;
  steps: ShortcutStepReceipt[];
  completionConfirmed?: boolean;
  recording?: { id: string; state: string; error?: string };
  error?: string;
};

export function shortcutValue(value: unknown, pointer: string): unknown {
  if (!pointer) return value;
  return pointer.slice(1).split("/").reduce<unknown>((current, segment) => {
    const key = segment.replaceAll("~1", "/").replaceAll("~0", "~");
    return current && typeof current === "object" && Object.hasOwn(current, key) ? (current as Record<string, unknown>)[key] : undefined;
  }, value);
}

function matches(values: Map<string, unknown>, predicate: Predicate) {
  return shortcutValue(values.get(predicate.step), predicate.path) === predicate.equals;
}

function inputs(value: unknown, parameter: (name: string) => unknown, results?: Map<string, unknown>): unknown {
  if (Array.isArray(value)) return value.map(item => inputs(item, parameter, results));
  if (!value || typeof value !== "object") return value;
  const fields = value as Record<string, unknown>;
  if (Object.hasOwn(fields, "$param")) {
    if (typeof fields.$param !== "string" || Object.keys(fields).length !== 1) throw Error("Invalid shortcut parameter reference.");
    return parameter(fields.$param);
  }
  if (Object.hasOwn(fields, "$step")) {
    if (!results) return;
    if (typeof fields.$step !== "string" || typeof fields.path !== "string" || fields.path && !fields.path.startsWith("/") || Object.keys(fields).length !== 2) {
      throw Error("Invalid step output reference.");
    }
    const referenced = shortcutValue(results.get(fields.$step), fields.path);
    if (referenced === undefined) throw Error(`Missing step output ${fields.$step}${fields.path}.`);
    return referenced;
  }
  return Object.fromEntries(Object.entries(fields).map(([key, child]) => [key, inputs(child, parameter, results)]));
}

export function validateShortcutParameterReferences(value: Record<string, unknown> | undefined, names: ReadonlySet<string>) {
  if (value && Object.hasOwn(value, "$param")) throw Error("Reference shortcut parameters inside the step's parameter object.");
  inputs(value, name => {
    if (!names.has(name)) throw Error(`Unknown shortcut parameter ${name}.`);
  });
}

const actionLeavesState = new Set(["failed", "denied", "not-matched", "unchanged", "target-changed", "unavailable", "partial", "busy", "absent", "consent-required", "yielded"]);

function recordedDetail(value: unknown, depth = 0): unknown {
  if (typeof value === "string") return value.length > 2000 ? `${value.slice(0, 2000)}…` : value;
  if (!value || typeof value !== "object") return value;
  if (depth > 10) return undefined;
  if (Array.isArray(value)) return value.slice(0, 256).map(item => recordedDetail(item, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key,
    key === "data" && typeof item === "string" && item.length > 2000 ? undefined : recordedDetail(item, depth + 1)]));
}

function actionRequestId(executionId: string, step: string) {
  const hash = createHash("sha256").update(`${executionId}:${step}`).digest("hex");
  return `${hash.slice(0, 8)}-${hash.slice(8, 12)}-4${hash.slice(13, 16)}-a${hash.slice(17, 20)}-${hash.slice(20, 32)}`;
}

export const recordsVisualInput = /^(?:input\.(?:perform|execute|background|gamepad)|windows\.activate)$/;

export async function executeShortcutProgram(program: ShortcutProgram, execution: ShortcutExecution, context: {
  signal: AbortSignal;
  parameters: ReadonlyMap<string, unknown>;
  invoke(body: Record<string, unknown>): Promise<unknown>;
  resource(name: string): Promise<Buffer>;
  checkpoint(): Promise<void>;
  observed?(step: ShortcutStepReceipt): void;
}) {
  const values = new Map<string, unknown>();
  const parameter = (name: string) => context.parameters.get(name);
  try {
    for (const step of program.steps) {
      context.signal.throwIfAborted();
      const action = step.kind === "device" ? step.action : step.kind;
      const entry: ShortcutStepReceipt = { id: step.id, action, label: step.label, startedAt: Date.now(), state: "running" };
      execution.steps.push(entry);
      if (step.when && !matches(values, step.when)) {
        entry.state = "skipped";
        entry.endedAt = Date.now();
        await context.checkpoint();
        context.observed?.(entry);
        continue;
      }
      let dispatched = false;
      try {
        if (step.kind === "wait") {
          await context.checkpoint();
          await delay(step.milliseconds, undefined, { signal: context.signal });
          entry.detail = { milliseconds: step.milliseconds };
          values.set(step.id, { state: "elapsed", milliseconds: step.milliseconds });
        } else if (step.kind === "template") {
          const value = matchShortcutTemplate(values.get(step.image), await context.resource(step.resource), step.threshold ?? 0.98);
          values.set(step.id, value);
          entry.detail = value;
        } else if (step.kind === "ocr") {
          await context.checkpoint();
          const value = await recognizeShortcutImage(values.get(step.image), step.text, step.languages ?? ["eng", "chi_sim"], context.signal);
          values.set(step.id, value);
          entry.detail = recordedDetail(value);
        } else if (step.kind === "script") {
          await context.checkpoint();
          let commandNumber = 0;
          const value = await runShortcutScript((await context.resource(step.resource)).toString("utf8"), inputs(step.parameters ?? {}, parameter, values), {
            signal: context.signal, initialImage: [...values.values()].at(-1), maxCommands: step.maxCommands ?? 32,
            async device(command) {
              dispatched = true;
              const body: Record<string, unknown> = { ...command, target: execution.target, intent: step.label ?? execution.intent,
                requestId: actionRequestId(execution.executionId, `${step.id}:${++commandNumber}`) };
              if (!/^(?:input\.|windows\.activate|apps\.open)/.test(String(body.action))) delete (body as Record<string, unknown>).requestId;
              if (execution.recording?.state === "recording" && recordsVisualInput.test(String(body.action))) Object.assign(body, { recordingGroupId: execution.recording.id });
              return context.invoke(body);
            }
          });
          values.set(step.id, value);
          entry.detail = recordedDetail(value);
          const state = shortcutValue(value, "/state");
          if (state === "uncertain") { entry.state = "uncertain"; throw Error("The script is waiting for a device receipt."); }
          if (state !== "completed") throw Error(`Script ended with ${String(state)}.`);
        } else {
          const options = inputs(step.parameters ?? {}, parameter, values) as Record<string, unknown>;
          const body = { ...options, action, intent: step.label ?? execution.intent, target: execution.target };
          if (execution.recording?.state === "recording" && recordsVisualInput.test(action)) Object.assign(body, { recordingGroupId: execution.recording.id });
          entry.requestId = actionRequestId(execution.executionId, step.id);
          if (options.requestId === undefined && /^(?:input\.(?:perform|execute|background|gamepad)|windows\.activate|control\.begin|annotation\.(?:show|track\.start)|display\.open|apps\.open)$/.test(action)) {
            Object.assign(body, { requestId: entry.requestId });
          } else if (typeof options.requestId === "string") entry.requestId = options.requestId;
          await context.checkpoint();
          dispatched = true;
          const value = await context.invoke(body);
          values.set(step.id, value);
          entry.detail = recordedDetail(value);
          const state = shortcutValue(value, "/state");
          if (state === "uncertain") { entry.state = "uncertain"; throw Error("Device result is uncertain."); }
          if (state === "cancelled") { entry.state = "cancelled"; throw Error("Device action was cancelled."); }
          // A missed observation can intentionally drive the next conditional step.
          if (typeof state === "string" && actionLeavesState.has(state) && !(action === "screen.wait" && ["not-matched", "unchanged"].includes(state))) {
            throw Error(`Device returned ${state}.`);
          }
        }
        entry.state = "succeeded";
      } catch (reason) {
        if (entry.state === "running") entry.state = context.signal.aborted ? dispatched ? "uncertain" : "cancelled" : "failed";
        entry.error = reason instanceof Error ? reason.message : String(reason);
        throw reason;
      } finally {
        entry.endedAt = Date.now();
        await context.checkpoint();
        if (step.kind !== "device") context.observed?.(entry);
      }
    }
    execution.completionConfirmed = matches(values, program.completeWhen);
    execution.state = execution.completionConfirmed ? "succeeded" : "failed";
    if (!execution.completionConfirmed) execution.error = "Completion condition did not match.";
  } catch (reason) {
    const last = execution.steps.at(-1)?.state;
    execution.state = last === "uncertain" ? "uncertain" : last === "cancelled" || context.signal.aborted ? "cancelled" : "failed";
    execution.error = reason instanceof Error ? reason.message : String(reason);
  } finally {
    execution.endedAt = Date.now();
    await context.checkpoint();
  }
  return execution;
}
