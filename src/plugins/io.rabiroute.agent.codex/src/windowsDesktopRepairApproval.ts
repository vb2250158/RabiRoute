import { randomUUID } from "node:crypto";

export type DesktopRepairTarget = Readonly<{
  packageId: string;
  processId: number;
  started: string;
  backendDigest: string;
  backendPid: number;
  backendStarted: string;
  desktop: string;
  original: string;
  needsRestart: boolean;
}>;

type RepairOffer = Readonly<{ id: string; target: DesktopRepairTarget }>;

function sameTarget(left: DesktopRepairTarget | undefined, right: DesktopRepairTarget): boolean {
  return left?.packageId === right.packageId && left.processId === right.processId && left.started === right.started
    && left.backendPid === right.backendPid && left.backendStarted === right.backendStarted
    && left.desktop === right.desktop && left.original === right.original
    && left.backendDigest === right.backendDigest && left.needsRestart === right.needsRestart;
}

/** The confirmation belongs to one observed Desktop process and one package. */
export function createDesktopRepairApproval<Installation, Result>(operations: {
  currentTarget: () => Promise<DesktopRepairTarget | undefined>;
  confirmOnDesktop: (target: DesktopRepairTarget, proceed: () => Promise<Result>) => Promise<Result>;
  install: (target: DesktopRepairTarget) => Promise<Installation>;
  activate: (installation: Installation, target: DesktopRepairTarget) => Promise<Result>;
}) {
  let pending: RepairOffer | undefined;
  let dispatch: { id: string; result: Promise<Result | undefined> } | undefined;

  async function repair(target: DesktopRepairTarget): Promise<Result> {
    return operations.confirmOnDesktop(target, async () => {
      if (!sameTarget(await operations.currentTarget(), target)) throw new Error("Codex Desktop changed before installation.");
      const installation = await operations.install(target);
      if (!sameTarget(await operations.currentTarget(), target)) throw new Error("Codex Desktop changed before activation.");
      return operations.activate(installation, target);
    });
  }

  function dispatchRepair<T extends Result | undefined>(id: string, execute: () => Promise<T>): Promise<T> {
    pending = undefined;
    const result = Promise.resolve().then(execute).finally(() => {
      if (dispatch?.id === id) dispatch = undefined;
    });
    dispatch = { id, result };
    return result;
  }

  return {
    async offer(): Promise<RepairOffer | undefined> {
      if (dispatch) return undefined;
      const target = await operations.currentTarget();
      if (dispatch) return undefined;
      if (!target) {
        pending = undefined;
        return undefined;
      }
      if (pending && sameTarget(target, pending.target)) return pending;
      pending = { id: randomUUID(), target };
      return pending;
    },

    dismiss(id: string): void {
      if (pending?.id === id) pending = undefined;
    },

    confirm(input: { id: string; install: boolean; restart: boolean }): Promise<Result | undefined> {
      if (input.install !== true) return Promise.reject(new Error("Confirm installation of the Codex Desktop repair first."));
      if (dispatch?.id === input.id) return dispatch.result;
      const offer = pending;
      if (!offer || offer.id !== input.id || dispatch) return Promise.reject(new Error("The Codex Desktop repair offer has expired."));
      if (offer.target.needsRestart && input.restart !== true) {
        return Promise.reject(new Error("Confirm restarting Codex Desktop before installing this repair."));
      }
      return dispatchRepair(input.id, () => repair(offer.target));
    },

    repairForDelivery(): Promise<Result | undefined> {
      return dispatch?.result ?? dispatchRepair(randomUUID(), async () => {
        const target = await operations.currentTarget();
        return target ? repair(target) : undefined;
      });
    }
  };
}
