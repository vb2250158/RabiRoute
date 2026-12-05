import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { atomicRecordingJson } from "./allDayRecording.js";
import type { CompanionResumeIntent, CompanionSession } from "../shared/companionActivity.js";

type WakeTarget = Pick<CompanionResumeIntent, "gatewayId" | "presetId">;
type Checkpoint = { enabled?: boolean; intent?: unknown; deliveryMode?: "system" | "voice"; wakeTarget?: WakeTarget | null };

/** Machine-local recovery checkpoint for an explicitly enabled desktop producer; no frames or replies. */
export class CompanionContinuationStore {
  private readonly writes = new Map<string, Promise<void>>();
  constructor(private readonly root = path.join(process.env.LOCALAPPDATA || os.tmpdir(), "RabiRoute", "companion-recovery")) {}
  private file(roleId: string): string {
    if (!roleId || roleId.length > 128 || /[\\/]/.test(roleId) || roleId === "." || roleId === "..") throw new Error("Invalid companion persona");
    return path.join(this.root, `${encodeURIComponent(roleId)}.json`);
  }
  async roles(): Promise<string[]> {
    let files: string[];
    try { files = await fs.readdir(this.root); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return []; throw error; }
    const roles = await Promise.all(files.filter(file => file.endsWith(".json")).map(async file => {
      let roleId: string;
      try { roleId = decodeURIComponent(file.slice(0, -5)); } catch { return null; }
      return await this.read(roleId) ? roleId : null;
    }));
    return roles.filter(roleId => roleId !== null);
  }
  private async readFile(roleId: string): Promise<Checkpoint> {
    try {
      const file = this.file(roleId);
      if ((await fs.stat(file)).size > 4096) return {};
      const value = JSON.parse(await fs.readFile(file, "utf8"));
      return value?.schemaVersion === 1 ? value : {};
    }
    catch { return {}; }
  }
  private parseIntent(value: unknown): CompanionResumeIntent | null {
    const i = value as Partial<CompanionResumeIntent> | undefined;
    if (i?.observationOwner !== "desktop"
      || typeof i.gatewayId !== "string" || !i.gatewayId || i.gatewayId.length > 128
      || typeof i.presetId !== "string" || !i.presetId || i.presetId.length > 64
      || typeof i.title !== "string" || i.title.length > 200
      || ![i.autoReview, i.voice, i.saveSummary].every(v => typeof v === "boolean")) return null;
    return { gatewayId: i.gatewayId, presetId: i.presetId, title: i.title, autoReview: i.autoReview!,
      voice: i.voice!,
      saveSummary: i.saveSummary!, observationOwner: "desktop" };
  }
  async read(roleId: string): Promise<CompanionResumeIntent | null> {
    const value = await this.readFile(roleId);
    const intent = value.enabled === true ? this.parseIntent(value.intent) : null;
    return intent && value.deliveryMode === "voice" ? { ...intent, voiceLinked: true } : intent;
  }
  async wakeTarget(roleId: string): Promise<WakeTarget | null> {
    const value = await this.readFile(roleId);
    const target = value.wakeTarget;
    return value.deliveryMode === "voice" && typeof target?.gatewayId === "string" && typeof target.presetId === "string" ? target : null;
  }
  private update(roleId: string, fields: Checkpoint,
    assertCurrent?: () => void): Promise<void> {
    const previous = this.writes.get(roleId) ?? Promise.resolve();
    const work = previous.catch(() => undefined).then(async () => {
      assertCurrent?.();
      const current = await this.readFile(roleId);
      await atomicRecordingJson(this.file(roleId), { ...current, ...fields, schemaVersion: 1 }, assertCurrent);
    });
    this.writes.set(roleId, work);
    return work.finally(() => { if (this.writes.get(roleId) === work) this.writes.delete(roleId); });
  }
  saveDeliveryMode(roleId: string, target: WakeTarget | null, assertCurrent?: () => void): Promise<void> {
    return this.update(roleId, { deliveryMode: target ? "voice" : "system",
      wakeTarget: target ? { gatewayId: target.gatewayId, presetId: target.presetId } : null }, assertCurrent);
  }
  async save(session: CompanionSession, assertCurrent?: () => void): Promise<void> {
    if (session.observationOwner !== "desktop") return;
    const intent: CompanionResumeIntent = { gatewayId: session.gatewayId, presetId: session.presetId,
      title: session.title, autoReview: session.autoReview, voice: session.voice,
      saveSummary: session.saveSummary, observationOwner: "desktop" };
    await this.update(session.roleId, { enabled: true, intent, deliveryMode: session.voiceLinked ? "voice" : "system",
      wakeTarget: session.voiceLinked ? { gatewayId: session.gatewayId, presetId: session.presetId } : null }, assertCurrent);
  }
  async clear(roleId: string, assertCurrent?: () => void): Promise<void> {
    await this.update(roleId, { enabled: false, intent: null }, assertCurrent);
  }
}
