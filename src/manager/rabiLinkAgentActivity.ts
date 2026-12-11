export type RabiLinkActivityTurn = { agentType: string; sessionId: string; turnId: string; scope: string };

type Activity = { binding: string; turn: string; sessionId: string; status: "working" | "idle"; seen: Set<string> };

/** Project native turn lifecycle only for the Route that owns the event. */
export class RabiLinkAgentActivity {
  private readonly routes = new Map<string, Activity>();

  constructor(private readonly publish: (routeId: string, status: Activity["status"]) => void) {}

  start(routeId: string, binding: string, turn: RabiLinkActivityTurn): void {
    const previous = this.routes.get(routeId);
    const current = previous?.binding === binding ? previous : undefined;
    const key = this.turnKey(turn);
    const seen = current?.seen ?? new Set<string>();
    if (seen.has(key)) return;
    seen.add(key);
    if (seen.size > 32) seen.delete(seen.values().next().value!);
    this.routes.set(routeId, { binding, turn: key, sessionId: turn.sessionId, status: "working", seen });
    if (current?.status !== "working") this.publish(routeId, "working");
  }

  stop(turn: RabiLinkActivityTurn, bindingForRoute: (routeId: string) => string | undefined): void {
    for (const [routeId, current] of this.routes) {
      if (current.binding !== bindingForRoute(routeId)) {
        this.routes.delete(routeId);
      } else if (current.status === "working" && current.turn === this.turnKey(turn)) {
        current.status = "idle";
        this.publish(routeId, "idle");
      }
    }
  }

  session(routeId: string, binding: string): string | undefined {
    const current = this.routes.get(routeId);
    if (current?.binding === binding) return current.sessionId;
  }

  observeIdle(routeId: string, binding: string, sessionId: string): void {
    const current = this.routes.get(routeId);
    const sameOwner = current?.binding === binding && current.sessionId === sessionId;
    if (sameOwner && current.status === "idle") return;
    this.routes.set(routeId, { binding, sessionId, turn: "", status: "idle", seen: sameOwner ? current.seen : new Set() });
    this.publish(routeId, "idle");
  }

  private turnKey(turn: RabiLinkActivityTurn): string {
    return JSON.stringify([turn.agentType, turn.sessionId, turn.turnId, turn.scope]);
  }
}
