import { config } from "@rabiroute/host-api/config";
import type { MessageAdapter } from "@rabiroute/host-api/adapters/messageAdapter";
import { createCredentialStore } from "./credentials.js";
import { createBilibiliInboxAdapter, publishStatus } from "./inboxAdapter.js";
import { createBilibiliLiveAdapter } from "./liveAdapter.js";
import { accountGuard, type roomOwner } from "./roomIdentity.js";

type State = Record<string, unknown>;
type Options = {
  dataDir?: string;
  route?: Record<string, unknown>;
  inbox?: Parameters<typeof createBilibiliInboxAdapter>[0];
  live?: Parameters<typeof createBilibiliLiveAdapter>[0];
  lookup?: typeof roomOwner;
  writeStatus?: (state: State) => void;
};

export function createBilibiliAdapter(options: Options = {}): MessageAdapter {
  return { type: "bilibili", async start(startup) {
    const dir = options.dataDir ?? config.dataDir;
    const route = options.route ?? config as unknown as Record<string, unknown>;
    const credentials = options.inbox?.credentials ?? createCredentialStore(dir);
    const guard = accountGuard(options.lookup);
    const states: Record<"inbox" | "live", State> = { inbox: {}, live: {} };
    const write = options.writeStatus ?? (state => publishStatus(dir, state));
    function update(key: keyof typeof states, state: State) {
      states[key] = state;
      const { inbox, live } = states;
      const connected = Boolean(inbox.connected || live.connected);
      const problem = [inbox, live].some(s => s.status === "error" || s.status === "degraded");
      const status = problem ? connected ? "degraded" : "error" : connected ? "ready"
        : live.status === "starting" ? "starting" : inbox.status === "disabled" ? "disabled" : "waiting";
      write({ inbox, live, status, connected, authenticated: Boolean(inbox.authenticated || live.authenticated),
        nickname: inbox.nickname, roomId: live.roomId, message: [inbox, live].filter(s =>
          s.message && (!connected || s.status !== "waiting")).map(s => s.message).join(" ") });
    }

    // A still-installed legacy reader must retain sole ownership of its cursor until migration.
    const legacy = Array.isArray(route.messageAdapterTypes) && route.messageAdapterTypes.includes("bilibili-inbox");
    const readers: MessageAdapter[] = [];
    if (!legacy) readers.push(createBilibiliInboxAdapter({
      ...options.inbox, dataDir: dir, credentials, checkOwner: (uid, signal) => guard.check(uid, signal),
      writeStatus: state => update("inbox", state)
    }));
    if (route.bilibiliLiveAppId || route.bilibiliLiveCredentialRef) {
      readers.push(createBilibiliLiveAdapter({
        ...options.live, dataDir: dir,
        checkRoom: (room, signal) => guard.open(room, legacy ? undefined : credentials.summary()?.uid, signal),
        writeStatus(state) {
          if (state.status === "error" || state.status === "disabled") guard.close();
          update("live", state);
        }
      }));
    }
    const stops: Array<() => void | Promise<void>> = [];
    let stopped: Promise<void> | undefined;
    const stop = () => stopped ??= Promise.allSettled(stops.map(async dispose => dispose())).then(results => {
      const failed = results.filter(r => r.status === "rejected");
      if (failed.length) throw new AggregateError(failed.map(r => r.reason), "Bilibili shutdown failed");
    });
    try {
      for (const reader of readers) {
        const dispose = await reader.start();
        if (dispose) stops.push(dispose);
      }
      startup?.onFailure(stop);
      return stop;
    } catch (error) {
      await stop();
      throw error;
    }
  } };
}
