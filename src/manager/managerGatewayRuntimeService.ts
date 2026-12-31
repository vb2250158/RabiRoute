export type GatewayRuntimeReconcileAction = "none" | "start" | "stop" | "restart";

const automaticRecoveryDelaysMs = [1_000, 5_000, 15_000] as const;
const stableGatewayUptimeMs = 60_000;

type GatewayRecovery<TRuntime> = {
  runtime: TRuntime;
  attempts: number;
  timer?: ReturnType<typeof setTimeout>;
};

export type ManagerGatewayRuntimeRecord<TDefinition extends { id: string }> = {
  definition: TDefinition;
  needsRestart: boolean;
};

export type ManagerGatewayRuntimeStore<TRuntime> = {
  get(id: string): TRuntime | undefined;
  values(): Iterable<TRuntime>;
  keys(): Iterable<string>;
  set(id: string, runtime: TRuntime): unknown;
  delete(id: string): unknown;
};

export type ManagerGatewayRuntimeServiceCallbacks<
  TDefinition extends { id: string },
  TRuntime extends ManagerGatewayRuntimeRecord<TDefinition>
> = {
  loadDefinitions(): readonly TDefinition[];
  normalizeDefinition(definition: TDefinition): TDefinition;
  definitionFingerprint(definition: TDefinition): string;
  createRuntime(definition: TDefinition): TRuntime;
  isRunning(runtime: TRuntime): boolean;
  reconcileAction(runtime: TRuntime): GatewayRuntimeReconcileAction;
  startRuntime(runtime: TRuntime): void;
  stopRuntime(runtime: TRuntime): void;
  restartRuntime?(runtime: TRuntime): void;
  onRuntimeError?(runtime: TRuntime, error: unknown, action: "reconcile" | "start" | "stop" | "restart"): void;
  canRecover?(runtime: TRuntime): boolean;
  onRecoverySettled?(runtime: TRuntime, failures: readonly unknown[]): void;
};

export class ManagerGatewayRuntimeService<
  TDefinition extends { id: string },
  TRuntime extends ManagerGatewayRuntimeRecord<TDefinition>
> {
  private readonly recoveries = new Map<string, GatewayRecovery<TRuntime>>();
  private recoveryClosed = false;
  private readonly retiring = new Map<string, { owner: TRuntime; waiting?: TRuntime }>();

  constructor(
    private readonly store: ManagerGatewayRuntimeStore<TRuntime>,
    private readonly callbacks: ManagerGatewayRuntimeServiceCallbacks<TDefinition, TRuntime>
  ) {}

  load(): void {
    this.loadDefinitions(this.callbacks.loadDefinitions());
  }

  loadDefinitions(definitions: readonly TDefinition[]): void {
    const seen = new Set<string>();

    for (const rawDefinition of definitions) {
      const definition = this.callbacks.normalizeDefinition(rawDefinition);
      const id = definition.id;
      seen.add(id);

      const existing = this.store.get(id);
      if (!existing) {
        this.store.set(id, this.callbacks.createRuntime(definition));
        continue;
      }

      const definitionChanged = this.callbacks.definitionFingerprint(existing.definition)
        !== this.callbacks.definitionFingerprint(definition);
      existing.definition = definition;
      if (definitionChanged) {
        existing.needsRestart = true;
        this.cancelWaitingStart(existing);
        this.clearRecovery(id);
      }
    }

    for (const id of [...this.store.keys()]) {
      if (seen.has(id)) continue;
      this.clearRecovery(id);
      const runtime = this.store.get(id);
      if (runtime) {
        runtime.needsRestart = false;
        this.cancelWaitingStart(runtime);
        if (this.callbacks.isRunning(runtime)) {
          this.callbacks.stopRuntime(runtime);
          // A stop request is not an exit. Preserve the old child independently of the live catalog.
          if (this.callbacks.isRunning(runtime)) this.retiring.set(id, { owner: runtime });
        }
      }
      this.store.delete(id);
    }
  }

  retiringRuntimes(): TRuntime[] {
    return [...this.retiring.values()].map(item => item.owner);
  }

  /** Release only the exact removed child. A later manual stop or catalog removal wins. */
  retiredAfterExit(owner: TRuntime): void {
    const id = owner.definition.id;
    const retirement = this.retiring.get(id);
    if (retirement?.owner !== owner || this.callbacks.isRunning(owner)) return;
    this.retiring.delete(id);
    const waiting = retirement.waiting;
    if (waiting && !this.recoveryClosed && this.store.get(id) === waiting) {
      const failures = this.startInBackground(id);
      if (failures.length) this.callbacks.onRecoverySettled?.(waiting, failures);
    }
  }

  private deferStart(runtime: TRuntime): boolean {
    const retirement = this.retiring.get(runtime.definition.id);
    if (!retirement) return false;
    retirement.waiting = runtime;
    return true;
  }

  private cancelWaitingStart(runtime: TRuntime): void {
    const retirement = this.retiring.get(runtime.definition.id);
    if (retirement?.waiting === runtime) retirement.waiting = undefined;
  }

  reconcile(): void {
    const unreported: unknown[] = [];
    for (const runtime of [...this.store.values()]) {
      let action: "reconcile" | "start" | "stop" | "restart" = "reconcile";
      try {
        const id = runtime.definition.id;
        const requested = this.callbacks.reconcileAction(runtime);
        if (requested === "none" || (requested === "start" && this.recoveries.has(id))) continue;
        action = requested;
        switch (requested) {
          case "start":
            this.start(id);
            break;
          case "stop":
            this.stop(id);
            break;
          case "restart":
            this.restart(id);
            break;
        }
      } catch (error) {
        unreported.push(...this.reportRuntimeError(runtime, error, action));
      }
    }
    if (unreported.length) throw new AggregateError(unreported, "Gateway runtime reconciliation has unreported failures.");
  }

  start(id: string): boolean {
    const runtime = this.requireRuntime(id);
    this.clearRecovery(id);
    return this.startCurrent(runtime);
  }

  private startCurrent(runtime: TRuntime): boolean {
    if (this.callbacks.isRunning(runtime) || this.deferStart(runtime)) return false;

    this.callbacks.startRuntime(runtime);
    runtime.needsRestart = false;
    return true;
  }

  /** One already-requested background restart must not reconcile other Routes or throw into an EventEmitter. */
  startInBackground(id: string): readonly unknown[] {
    let runtime: TRuntime | undefined;
    try {
      runtime = this.requireRuntime(id);
      this.start(id);
      return [];
    } catch (error) {
      return runtime ? this.reportRuntimeError(runtime, error, "start") : [error];
    }
  }

  stop(id: string): boolean {
    const runtime = this.requireRuntime(id);
    this.clearRecovery(id);
    this.cancelWaitingStart(runtime);
    runtime.needsRestart = false;
    if (!this.callbacks.isRunning(runtime)) return false;

    this.callbacks.stopRuntime(runtime);
    return true;
  }

  restart(id: string): boolean {
    const runtime = this.requireRuntime(id);
    this.clearRecovery(id);
    if (this.deferStart(runtime)) return false;
    if (this.callbacks.restartRuntime) {
      this.callbacks.restartRuntime(runtime);
      return true;
    }
    runtime.needsRestart = false;
    if (this.callbacks.isRunning(runtime)) {
      this.callbacks.stopRuntime(runtime);
    }
    this.callbacks.startRuntime(runtime);
    return true;
  }

  stopAll(): void {
    const failures: unknown[] = [];
    for (const retirement of this.retiring.values()) retirement.waiting = undefined;
    for (const id of this.recoveries.keys()) this.clearRecovery(id);
    for (const runtime of [...this.store.values()]) {
      try {
        runtime.needsRestart = false;
        if (this.callbacks.isRunning(runtime)) this.callbacks.stopRuntime(runtime);
      } catch (error) {
        failures.push(error);
        try { this.callbacks.onRuntimeError?.(runtime, error, "stop"); }
        catch (reportError) { failures.push(reportError); }
      }
    }
    if (failures.length) throw new AggregateError(failures, "Some Gateway runtimes could not be stopped.");
  }

  recoveryPending(id: string): boolean {
    return this.recoveries.get(id)?.timer !== undefined;
  }

  /** Called only after the owning child unexpectedly exits; its owner publishes the resulting status. */
  recoverAfterExit(runtime: TRuntime, readyUptimeMs: number): void {
    const id = runtime.definition.id;
    const previous = this.recoveries.get(id);
    if (previous?.timer) return;
    try { if (!this.canRecover(runtime)) return; }
    catch (error) {
      this.callbacks.onRecoverySettled?.(runtime, this.reportRuntimeError(runtime, error, "reconcile"));
      return;
    }
    const attempts = previous?.runtime === runtime && readyUptimeMs < stableGatewayUptimeMs ? previous.attempts : 0;
    const delay = automaticRecoveryDelaysMs[attempts];
    if (delay === undefined) return;
    const recovery: GatewayRecovery<TRuntime> = { runtime, attempts: attempts + 1 };
    recovery.timer = setTimeout(() => {
      if (this.recoveries.get(id) !== recovery) return;
      recovery.timer = undefined;
      let failures: readonly unknown[] = [];
      try {
        if (this.canRecover(runtime)) this.startCurrent(runtime);
        else this.recoveries.delete(id);
      } catch (error) { failures = this.reportRuntimeError(runtime, error, "start"); }
      this.callbacks.onRecoverySettled?.(runtime, failures);
    }, delay);
    recovery.timer.unref();
    this.recoveries.set(id, recovery);
  }

  closeRecovery(): void {
    this.recoveryClosed = true;
    for (const id of this.recoveries.keys()) this.clearRecovery(id);
  }

  private canRecover(runtime: TRuntime): boolean {
    return !this.recoveryClosed && this.store.get(runtime.definition.id) === runtime
      && !this.callbacks.isRunning(runtime) && this.callbacks.canRecover?.(runtime) === true;
  }

  private clearRecovery(id: string): void {
    const recovery = this.recoveries.get(id);
    this.recoveries.delete(id);
    if (!recovery?.timer) return;
    clearTimeout(recovery.timer);
    this.callbacks.onRecoverySettled?.(recovery.runtime, []);
  }

  private requireRuntime(id: string): TRuntime {
    const runtime = this.store.get(id);
    if (!runtime) throw new Error(`Gateway runtime not found: ${id}`);
    return runtime;
  }

  private reportRuntimeError(runtime: TRuntime, error: unknown, action: "reconcile" | "start" | "stop" | "restart"): readonly unknown[] {
    if (!this.callbacks.onRuntimeError) return [error];
    try { this.callbacks.onRuntimeError(runtime, error, action); return []; }
    catch (reportError) { return [error, reportError]; }
  }
}
