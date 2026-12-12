import { AsyncLocalStorage } from "node:async_hooks";
import type { AgentAdapterInvocation, AgentAdapterProvider } from "@rabiroute/plugin-sdk";
import { currentAgentAdapterGeneration, publishedAgentAdapterProviders } from "../runtime/agentAdapterProviders.js";
import { agentAdapterCapabilities, type AgentAdapterCapabilities } from "../shared/agentAdapterCapabilities.js";

export type AgentManagerOperationInvoker = <T = unknown>(
  type: string, operation: string, payload: unknown, invocation?: AgentAdapterInvocation
) => Promise<T>;
type InvocationContext = {
  invokeAgentOperation?: AgentManagerOperationInvoker;
  getProviders?: () => readonly AgentAdapterProvider[];
  requestAuthority?: () => void;
  requestSignal?: AbortSignal;
};
type ProviderLease = ReturnType<AgentAdapterProvider["acquire"]>;
type RequestScope = {
  context: InvocationContext;
  providers?: ReadonlyMap<string, AgentAdapterProvider>;
  pins: Map<string, { provider: AgentAdapterProvider; lease: ProviderLease }>;
};
const scope = new AsyncLocalStorage<RequestScope>();

/** Background work obtains its own provider lease and authorization. */
export function withoutAgentManagerInvocation<T>(operation: () => T): T {
  return scope.exit(operation);
}

/** Capture one native generation; leases cover the original host request, including its ledger tail. */
export function withAgentManagerInvocation<T>(context: InvocationContext, operation: () => T): T {
  const parent = scope.getStore();
  if (parent) return scope.run({ ...parent, context: { ...parent.context, ...context } }, operation);
  const providers = context.getProviders?.();
  const current: RequestScope = {
    context,
    ...(providers ? { providers: new Map(providers.map(provider => [provider.type, provider])) } : {}),
    pins: new Map()
  };
  const release = () => { for (const pin of current.pins.values()) pin.lease.release(); };
  let result: T;
  try { result = scope.run(current, operation); }
  catch (error) { release(); throw error; }
  if (result && typeof (result as { then?: unknown }).then === "function") {
    return Promise.resolve(result).finally(release) as T;
  }
  release();
  return result;
}

export function scopedAgentManagerProviders(fallback: () => readonly AgentAdapterProvider[]): readonly AgentAdapterProvider[] {
  const current = scope.getStore();
  return current?.providers ? [...current.providers.values()] : fallback();
}

/** Pure metadata ports and asynchronous primitives select the same original provider. */
export function scopedAgentManagerProvider(type: string, fallback: () => readonly AgentAdapterProvider[]): AgentAdapterProvider | undefined {
  return scope.getStore()?.providers?.get(type) ?? (scope.getStore()?.providers ? undefined : fallback().find(provider => provider.type === type));
}

/** Select capabilities from the same captured owner that will execute the operation. */
export function scopedAgentManagerCapabilities(type: string): AgentAdapterCapabilities {
  const providers = scope.getStore()?.providers;
  if (!providers) return agentAdapterCapabilities(type);
  return (providers.get(type)?.manifest.capabilities as AgentAdapterCapabilities | undefined) ?? {};
}

export function agentSessionUsesOwnerDirectory(type: string | undefined): boolean {
  return type === undefined || scopedAgentManagerCapabilities(type).sessionOperations?.workspace !== "none";
}

export function invokeAgentProviderOperation<T = unknown>(
  provider: AgentAdapterProvider,
  operation: string,
  payload: unknown,
  invocation?: AgentAdapterInvocation
): Promise<T> {
  const current = scope.getStore();
  if (!current?.providers) return provider.invoke<T>(operation, payload, invocation);
  const original = current.providers.get(provider.type);
  if (!original) throw Object.assign(new Error(`Agent plugin is unavailable: ${provider.type}.`), { code: "AGENT_ADAPTER_UNAVAILABLE", statusCode: 503 });
  let pin = current.pins.get(provider.type);
  if (!pin) {
    pin = { provider: original, lease: original.acquire(invocation?.snapshot ?? {}) };
    current.pins.set(provider.type, pin);
  }
  return pin.lease.call<T>(operation, payload, invocation);
}

export function invokeScopedAgentManagerOperation<T = unknown>(
  type: string, operation: string, payload: unknown, invocation?: AgentAdapterInvocation,
  beforeUnavailable?: (error: Error) => never
): Promise<T> {
  const current = scope.getStore();
  const requestSignal = current?.context.requestSignal;
  const operationSignal = invocation?.signal;
  const signal = requestSignal && operationSignal && requestSignal !== operationSignal
    ? AbortSignal.any([requestSignal, operationSignal])
    : operationSignal ?? requestSignal;
  const authority = { ...invocation, signal, assertCurrent: invocation?.assertCurrent ?? current?.context.requestAuthority };
  const unavailable = (): never => {
    const error = Object.assign(new Error(`Agent plugin operation is unavailable: ${type}/${operation}.`),
      { code: "AGENT_ADAPTER_UNAVAILABLE", statusCode: 503 });
    if (beforeUnavailable) return beforeUnavailable(error);
    throw error;
  };
  if (current?.providers) {
    const provider = current.providers.get(type);
    if (!provider) return unavailable();
    return invokeAgentProviderOperation<T>(provider, operation, payload, authority);
  }
  // Explicit isolated callers can supply their original invoker without creating a platform fallback.
  if (current?.context.invokeAgentOperation) return current.context.invokeAgentOperation<T>(type, operation, payload, authority);
  if (!current) return withAgentManagerInvocation({ getProviders: () => [...publishedAgentAdapterProviders(currentAgentAdapterGeneration()).values()] },
    () => invokeScopedAgentManagerOperation<T>(type, operation, payload, authority, beforeUnavailable));
  return unavailable();
}

export type NativeAgentFunction<F extends (...args: any[]) => unknown> = (...args: Parameters<F>) => Promise<Awaited<ReturnType<F>>>;
export function agentNativeFunction<F extends (...args: any[]) => unknown>(type: string, operation: string): NativeAgentFunction<F> {
  return (...nativeArgs) => invokeScopedAgentManagerOperation(type, `native.${operation}`, {}, { nativeArgs });
}
