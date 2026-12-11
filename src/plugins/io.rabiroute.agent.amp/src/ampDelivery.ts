import { ampThreadUrl, normalizeAmpThreadId } from "./ampContract.js";
import {
  ampThreadEntries,
  readAmpThreadLedger,
  recordAmpThreadDelivery,
  reserveAmpThread,
  resolveAmpThreadTarget,
  writeAmpThreadLedger,
  type AmpThreadEntry,
  type AmpThreadReservation
} from "./ampThreads.js";

/**
 * The single real delivery path for this adapter.
 *
 * One `amp` child process per message, always addressed to a concrete `T-…`
 * thread. Amp threads live in Amp's cloud, so the thread ID — not a local file —
 * is the identity. A Route that has not bound an ID yet mints one with
 * `amp threads new` (metadata only, no prompt), persists it in the local ledger,
 * and only then runs `amp threads continue <id> --execute`. The ledger write
 * happens before the turn, so a failed first turn never produces a second
 * thread on retry.
 *
 * Scanning never reaches this module.
 */

export type AmpDeliveryEnv = Readonly<{
  threadId?: string;
  threadName?: string;
  workspace?: string;
  /** Gateway process identity, used only to resume this Route's own last thread. */
  gatewayId?: string;
}>;

export type AmpDeliveryDeps = Readonly<{
  /** `amp threads new` — returns the full opaque thread ID. */
  createThread?: (options: Readonly<{ visibility?: string }>) => Promise<string>;
  /** `amp threads continue <id> --execute --stream-json` with the prompt on stdin. */
  execute?: (message: string, options: Readonly<{ threadId: string }>) => Promise<void>;
  readEntries?: () => Promise<AmpThreadEntry[]>;
  reserveThread?: (record: AmpThreadReservation) => Promise<void>;
  recordDelivery?: (record: Readonly<{
    threadId: string;
    name?: string;
    workspace?: string;
    gatewayId?: string;
    deliveredAt: string;
  }>) => Promise<void>;
  now?: () => Date;
}>;

export type AmpDeliveryOutcome = Readonly<{
  mode: "resume" | "create";
  /** `id` | `name` | `gateway-latest` | `route-latest` | `no-id` | `name-missing` | `gateway-missing`. */
  reason: string;
  threadId: string;
}>;

export type AmpDeliveryOptions = Readonly<{
  env?: AmpDeliveryEnv;
  dataDir?: string;
  deps?: AmpDeliveryDeps;
}>;

function ambiguousError(reason: "name" | "gateway" | "route", candidates: readonly string[], savedName: string): Error {
  const listed = candidates.map(candidate => `${candidate}（${ampThreadUrl(candidate)}）`).join("、");
  const head = reason === "name"
    ? `名称「${savedName}」匹配到多个 Amp 线程，且最新更新时间并列`
    : "本路由记录过多个 Amp 线程，且最新更新时间并列";
  return new Error(`${head}：${listed}。请在 Amp 线程设置里显式选择或粘贴完整线程 ID，Rabi 不会自行挑一个。`);
}

async function defaultReadEntries(dataDir: string): Promise<AmpThreadEntry[]> {
  return ampThreadEntries(await readAmpThreadLedger(dataDir));
}

async function defaultRecordDelivery(dataDir: string, record: Readonly<{
  threadId: string;
  name?: string;
  workspace?: string;
  gatewayId?: string;
  deliveredAt: string;
}>): Promise<void> {
  const ledger = await readAmpThreadLedger(dataDir);
  await writeAmpThreadLedger(dataDir, recordAmpThreadDelivery(ledger, record));
}

export async function deliverAmpMessage(message: string, options: AmpDeliveryOptions = {}): Promise<AmpDeliveryOutcome> {
  const env = options.env ?? {};
  const dataDir = options.dataDir;
  const deps = options.deps ?? {};
  const execute = deps.execute;
  if (!execute) throw new Error("Amp delivery requires the native execute operation.");
  if (!deps.readEntries && !dataDir) throw new Error("Amp delivery requires the Route data directory or injected ledger access.");
  if (!deps.recordDelivery && !dataDir) throw new Error("Amp delivery requires the Route data directory or injected ledger access.");

  const readEntries = deps.readEntries ?? (() => defaultReadEntries(dataDir!));
  const recordDelivery = deps.recordDelivery
    ?? ((record: Parameters<NonNullable<AmpDeliveryDeps["recordDelivery"]>>[0]) => defaultRecordDelivery(dataDir!, record));
  const now = deps.now ?? (() => new Date());

  const savedName = env.threadName?.trim() ?? "";
  const workspace = env.workspace?.trim() ?? "";
  const gatewayId = env.gatewayId?.trim() ?? "";
  const entries = await readEntries();
  const target = resolveAmpThreadTarget({
    savedId: env.threadId ?? "",
    savedName,
    workspace,
    gatewayId,
    entries
  });

  if (target.mode === "ambiguous") {
    throw ambiguousError(target.reason, target.candidates, savedName);
  }

  if (target.mode === "resume") {
    await execute(message, { threadId: target.threadId });
    await recordDelivery({
      threadId: target.threadId,
      ...(savedName ? { name: savedName } : {}),
      ...(workspace ? { workspace } : {}),
      ...(gatewayId ? { gatewayId } : {}),
      deliveredAt: now().toISOString()
    });
    return { mode: "resume", reason: target.reason, threadId: target.threadId };
  }

  const createThread = deps.createThread;
  if (!createThread) {
    throw new Error("尚未绑定 Amp 线程：请先在设置里选择或粘贴线程 ID，或让本端在一次真实投递里新建线程（需要可用的 Amp CLI）。");
  }
  const reserveThread = deps.reserveThread ?? (dataDir
    ? async (record: AmpThreadReservation) => {
      const ledger = await readAmpThreadLedger(dataDir);
      await writeAmpThreadLedger(dataDir, reserveAmpThread(ledger, record));
    } : undefined);
  if (!reserveThread) throw new Error("Amp creation requires Route thread reservation storage.");
  const created = await createThread({});
  const threadId = normalizeAmpThreadId(created);
  if (!threadId) {
    throw new Error(`amp threads new 返回了无法识别的线程 ID：${JSON.stringify(created)}。请手动粘贴 ampcode.com/threads/… 链接作为线程 ID。`);
  }
  const thread = {
    threadId,
    ...(savedName ? { name: savedName } : {}),
    ...(workspace ? { workspace } : {}),
    ...(gatewayId ? { gatewayId } : {})
  };
  // Preserve the native ID before the first turn and count only completed turns.
  await reserveThread({ ...thread, createdAt: now().toISOString() });
  await execute(message, { threadId });
  await recordDelivery({ ...thread, deliveredAt: now().toISOString() });
  return { mode: "create", reason: target.reason, threadId };
}
