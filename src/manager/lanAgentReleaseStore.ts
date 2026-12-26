import { createHash, createPublicKey, generateKeyPairSync, randomUUID, sign, verify } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { recordDataMutationAudit } from "../observability/dataMutationAudit.js";
import { atomicWriteFileSync, withFileLockSync } from "../shared/filePersistence.js";
import { collectReleaseAssetPaths, readReleaseAsset, normalizeReleaseAssetPath as normalizeAssetPath } from "../../apps/rabi-agent/lib/release-assets.mjs";
import { desktopQtPackageRef, sameDesktopResourceReference, type DesktopQtPackageRef } from "../../apps/rabi-agent/lib/desktop-resource-reference.mjs";

export type LanAgentReleaseFile = {
  path: string;
  sha256: string;
  size: number;
  downloadUrl: string;
};

export type LanAgentReleaseManifest = {
  version: string;
  platform: "node";
  minNodeVersion: string;
  files: LanAgentReleaseFile[];
  publicKey: string;
  publicKeySha256: string;
  signature: string;
};

type SigningKeyRecord = {
  publicKey: string;
  privateKey: string;
};

type ReleaseManifestPayload = Pick<LanAgentReleaseManifest, "version" | "platform" | "minNodeVersion" | "files">;
type VerifiedArchive = Readonly<{
  root: string;
  manifest: LanAgentReleaseManifest;
  entries: ReadonlyMap<string, LanAgentReleaseFile>;
}>;
type ReleaseSelection = Readonly<{ version: string; releaseDigest: string }>;
type CommonReleaseSelection = {
  schemaVersion: 1;
  releaseDigest: string;
  agentRoot: string;
  manifest: LanAgentReleaseManifest;
};
export type DesktopResourceSelection = Readonly<{ revision: number; digest: string | null; version: string; qtPackageRef?: DesktopQtPackageRef }>;
export class LanAgentReleaseSelectionConflictError extends Error {
  constructor() { super("Node release selection conflict; read the current publication before retrying."); }
}
const releaseHash = (value: unknown): value is string => typeof value === "string" && /^[a-f0-9]{64}$/.test(value);

function sha256(buffer: Buffer): string {
  return createHash("sha256").update(buffer).digest("hex");
}

export function lanAgentReleasePublicKeySha256(publicKey: string): string {
  const der = createPublicKey(publicKey).export({ type: "spki", format: "der" });
  return sha256(der);
}

function requiredString(value: unknown, field: string): string {
  const normalized = typeof value === "string" ? value.trim() : "";
  if (!normalized) throw new Error(`${field} is required.`);
  return normalized;
}

function isNewerStableRelease(candidate: string, current: string): boolean {
  const stableVersion = /^\d+\.\d+\.\d+$/;
  if (!stableVersion.test(candidate) || !stableVersion.test(current)) return false;
  const reference = current.split(".").map(Number);
  const parts = candidate.split(".").map(Number);
  const index = parts.findIndex((value, position) => value !== reference[position]);
  return index >= 0 && parts[index]! > reference[index]!;
}

function manifestPayload(manifest: ReleaseManifestPayload): string {
  return JSON.stringify({
    version: manifest.version,
    platform: manifest.platform,
    minNodeVersion: manifest.minNodeVersion,
    files: manifest.files.map(file => ({
      path: file.path,
      sha256: file.sha256,
      size: file.size,
      downloadUrl: file.downloadUrl
    }))
  });
}

export function lanAgentReleaseManifestDigest(manifest: LanAgentReleaseManifest): string {
  return sha256(Buffer.from(manifestPayload(manifest)));
}

function readJson(filePath: string): Record<string, unknown> {
  const raw = JSON.parse(fs.readFileSync(filePath, "utf8"));
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error(`LAN Agent release metadata is invalid: ${filePath}`);
  }
  return raw as Record<string, unknown>;
}

function releaseFileStamp(file: string): string | undefined {
  const stat = fs.statSync(file, { bigint: true, throwIfNoEntry: false });
  return stat && [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(":");
}

function freezeManifest(manifest: LanAgentReleaseManifest): void {
  for (const file of manifest.files) Object.freeze(file);
  Object.freeze(manifest.files);
  Object.freeze(manifest);
}

function verifyAssetBytes(entry: LanAgentReleaseFile, bytes: Buffer): Buffer {
  if (bytes.length !== entry.size || sha256(bytes) !== entry.sha256) throw new Error("LAN Agent release asset integrity mismatch.");
  return bytes;
}

// Only the archive owner supplies entries, after verifying their signature and canonical paths.
function readArchivedAsset(archive: VerifiedArchive, file: LanAgentReleaseFile): Buffer {
  return verifyAssetBytes(file, fs.readFileSync(path.join(archive.root, "assets", ...file.path.split("/"))));
}

function readSigningKeys(filePath: string): SigningKeyRecord {
  if (fs.existsSync(filePath)) {
    const raw = readJson(filePath);
    return {
      publicKey: requiredString(raw.publicKey, "LAN Agent release publicKey"),
      privateKey: requiredString(raw.privateKey, "LAN Agent release privateKey")
    };
  }
  const pair = generateKeyPairSync("ed25519");
  const record: SigningKeyRecord = {
    publicKey: pair.publicKey.export({ type: "spki", format: "pem" }).toString(),
    privateKey: pair.privateKey.export({ type: "pkcs8", format: "pem" }).toString()
  };
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  try {
    fs.writeFileSync(filePath, `${JSON.stringify(record, null, 2)}\n`, { encoding: "utf8", mode: 0o600 });
  } catch (error) {
    recordDataMutationAudit({
      level: "error",
      group: "lan-agent",
      event: "lan_agent_signing_key_create_failed",
      owner: "lan-agent-release",
      action: "create-signing-key",
      target: { type: "signing-key", id: "lan-agent-release" },
      dataSource: { kind: "file", id: path.basename(filePath) },
      outcome: "failed",
      error
    });
    throw error;
  }
  recordDataMutationAudit({
    group: "lan-agent",
    event: "lan_agent_signing_key_created",
    owner: "lan-agent-release",
    action: "create-signing-key",
    target: { type: "signing-key", id: "lan-agent-release" },
    dataSource: { kind: "file", id: path.basename(filePath) },
    outcome: "committed",
    after: { digest: lanAgentReleasePublicKeySha256(record.publicKey) }
  });
  return record;
}

export function verifyLanAgentReleaseManifest(manifest: LanAgentReleaseManifest, expectedPublicKeySha256: string): boolean {
  try {
    const actualPublicKeySha256 = lanAgentReleasePublicKeySha256(manifest.publicKey);
    if (actualPublicKeySha256 !== expectedPublicKeySha256.toLowerCase() || manifest.publicKeySha256 !== actualPublicKeySha256) {
      return false;
    }
    const payload = manifestPayload(manifest);
    return verify(null, Buffer.from(payload), manifest.publicKey, Buffer.from(manifest.signature, "base64"));
  } catch {
    return false;
  }
}

export class LanAgentReleaseStore {
  private readonly rootDir: string;
  private readonly agentRoot: string;
  private readonly signingKeyPath: string;
  private readonly pluginSourceRoot?: string;
  private readonly immutablePackage: boolean;
  private readonly hostReleaseId?: string;
  private retainedDigest?: string | null;
  private commonSnapshot?: { fileStamp: string; signingStamp: string; selection: CommonReleaseSelection };
  private immutableVersion?: string;
  private packagedSnapshot?: { signingStamp: string; manifest: LanAgentReleaseManifest };
  private lastArchive?: { fileStamp: string; signingStamp: string; archive: VerifiedArchive };

  constructor(options: { rootDir: string; agentRoot?: string; signingKeyPath?: string; pluginSourceRoot?: string; immutablePackage?: boolean; hostReleaseId?: string }) {
    this.immutablePackage = options.immutablePackage === true;
    this.hostReleaseId = this.immutablePackage ? options.hostReleaseId : undefined;
    this.rootDir = path.resolve(options.rootDir);
    this.agentRoot = path.resolve(options.agentRoot ?? path.join(this.rootDir, "apps", "rabi-agent"));
    this.pluginSourceRoot = options.pluginSourceRoot ? path.resolve(options.pluginSourceRoot) : undefined;
    this.signingKeyPath = path.resolve(options.signingKeyPath ?? path.join(this.rootDir, "data", "lan-agent-release-signing-key.json"));
  }

  manifest(nodeId?: string): LanAgentReleaseManifest {
    const selected = nodeId ? this.selectedReleaseDigest(nodeId) : undefined;
    if (selected) return this.archivedRelease(selected).manifest;
    return this.effectiveCommonRelease(this.commonRelease())?.manifest ?? this.packagedManifest();
  }

  /** Resolve only imported, signed desktop resources. Does not change common or node selections. */
  desktopResourceRelease(releaseDigest: string): Readonly<{
    version: string; digest: string; nativeOptions: Readonly<{ executable: string; args: string[] }>;
  }> {
    const archived = this.archivedRelease(releaseDigest);
    const files = archived.manifest.files.filter(file => file.path.startsWith("dist/native/"));
    if (!files.some(file => file.path === "dist/native/RabiAgent.Computer.exe")) {
      throw new Error("The imported release has no native desktop worker.");
    }
    // Reuse the original signature and asset-read owner once during preparation,
    // never from the input/capture RPC path. Qt stays on its current verified Host resource.
    for (const file of files) readArchivedAsset(archived, file);
    return Object.freeze({ version: archived.manifest.version, digest: releaseDigest,
      nativeOptions: Object.freeze({ executable: path.join(archived.root, "assets", "dist", "native", "RabiAgent.Computer.exe"), args: [] }) });
  }

  /** Desktop-only selection; absent selection retains the packaged worker without creating keys. */
  desktopResourceSelection(): DesktopResourceSelection {
    const file = path.join(this.archiveRoot(), "desktop.json");
    let raw: Record<string, unknown>;
    try { raw = readJson(file); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return Object.freeze({ revision: 0, digest: null, version: "builtin" });
      throw Object.assign(new Error("The original desktop resource selection cannot be read.", { cause: error }), { code: "COMPUTER_DESKTOP_SELECTION_INVALID" });
    }
    try {
      if (raw.schemaVersion !== 1 || !Number.isSafeInteger(raw.revision) || (raw.revision as number) < 1 || raw.digest !== null && !releaseHash(raw.digest) || typeof raw.version !== "string") throw new Error("Invalid desktop selection fields.");
      if (raw.digest !== null) {
        const archived = this.archivedRelease(raw.digest as string);
        if (archived.manifest.version !== raw.version || !archived.manifest.files.some(file => file.path === "dist/native/RabiAgent.Computer.exe")) throw new Error("The selected desktop version does not match its imported resource package.");
      } else if (raw.version !== "builtin") throw new Error("The builtin native selection has an invalid version.");
      const qtPackageRef = desktopQtPackageRef(raw.qtPackageRef);
      return Object.freeze({ revision: raw.revision as number, digest: raw.digest as string | null, version: raw.version, ...(qtPackageRef ? { qtPackageRef } : {}) });
    } catch (error) { throw Object.assign(new Error("The original desktop resource selection is invalid; other release selections remain unchanged.", { cause: error }), { code: "COMPUTER_DESKTOP_SELECTION_INVALID" }); }
  }

  /** Called by the desktop adoption owner after verification; never selects a common or node SDK release. */
  selectDesktopResourceRelease(digest: string | null, expectedRevision: number, qtReference?: DesktopQtPackageRef | null): DesktopResourceSelection {
    if (digest !== null && !releaseHash(digest) || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) throw new Error("A desktop release digest and exact expected revision are required.");
    return withFileLockSync(path.join(this.archiveRoot(), "desktop.lock"), () => {
      const current = this.desktopResourceSelection();
      const qtPackageRef = desktopQtPackageRef(qtReference === undefined ? current.qtPackageRef : qtReference);
      const requested = { digest, qtPackageRef };
      // A caller that lost the original acknowledgement reads the same commit;
      // it does not mint another revision or replace a different later choice.
      if (current.revision === expectedRevision + 1 && sameDesktopResourceReference(current, requested)) return current;
      if (current.revision !== expectedRevision) throw Object.assign(new Error("Desktop resource selection conflict; read the current desktop selection."), { code: "COMPUTER_DESKTOP_REVISION_CONFLICT" });
      if (sameDesktopResourceReference(current, requested)) return current;
      const archived = digest ? this.archivedRelease(digest) : undefined;
      if (archived && !archived.manifest.files.some(file => file.path === "dist/native/RabiAgent.Computer.exe")) throw new Error("The imported release has no native desktop worker.");
      const next = Object.freeze({ revision: current.revision + 1, digest, version: archived?.manifest.version ?? 'builtin', ...(qtPackageRef ? { qtPackageRef } : {}) });
      atomicWriteFileSync(path.join(this.archiveRoot(), "desktop.json"), JSON.stringify({ schemaVersion: 1, ...next }));
      recordDataMutationAudit({ group: "lan-agent", event: "desktop_resource_release_selected", owner: "lan-agent-release", action: "select-desktop-resource",
        target: { type: "desktop-resource", id: "local" }, dataSource: { kind: "file", id: "desktop.json" }, outcome: "committed",
        before: { digest: current.digest ?? undefined, revision: String(current.revision) }, after: { digest: next.digest ?? undefined, revision: String(next.revision) } });
      return next;
    });
  }

  private packagedSigningStamp(): string {
    const stat=fs.statSync(this.signingKeyPath,{bigint:true});
    return [stat.dev,stat.ino,stat.size,stat.mtimeNs,stat.ctimeNs].join(":");
  }
  private packagedManifest(): LanAgentReleaseManifest {
    // Host package assets are immutable. Reuse their signed snapshot rather
    // than re-reading/re-hashing the native runtime on metadata requests.
    // Source/developer stores keep their existing same-version change behavior.
    if (this.immutablePackage && this.packagedSnapshot && this.packagedSnapshot.signingStamp===this.packagedSigningStamp()) return this.packagedSnapshot.manifest;
    // Establish an initial signer through its original owner, then bind both
    // the signing read and the cached result to the same observed key revision.
    if (this.immutablePackage && !fs.existsSync(this.signingKeyPath)) readSigningKeys(this.signingKeyPath);
    const signingStampBefore=this.immutablePackage ? this.packagedSigningStamp() : undefined;
    const keys = readSigningKeys(this.signingKeyPath);
    const version = this.packagedVersion();
    const files = collectReleaseAssetPaths(this.agentRoot, "", { pluginSourceRoot: this.pluginSourceRoot })
      .sort((left, right) => left.localeCompare(right))
      .map(assetPath => {
        const file = this.readPackagedAsset(assetPath);
        return {
          path: assetPath,
          sha256: sha256(file),
          size: file.byteLength,
          downloadUrl: `/api/lan-agent/releases/${encodeURIComponent(version)}/node/${assetPath.split("/").map(encodeURIComponent).join("/")}`
        };
      });
    if (!files.some(file => file.path === "rabi-agent.mjs")) {
      throw new Error("Rabi Agent release is missing rabi-agent.mjs.");
    }
    const unsigned: ReleaseManifestPayload = {
      version,
      platform: "node",
      minNodeVersion: "22.13.0",
      files
    };
    const manifest: LanAgentReleaseManifest = {
      ...unsigned,
      publicKey: keys.publicKey,
      publicKeySha256: lanAgentReleasePublicKeySha256(keys.publicKey),
      signature: sign(null, Buffer.from(manifestPayload(unsigned)), keys.privateKey).toString("base64")
    };
    if (this.immutablePackage) {
      freezeManifest(manifest);
      const signingStampAfter=this.packagedSigningStamp();
      if (signingStampBefore===signingStampAfter) this.packagedSnapshot={signingStamp:signingStampAfter,manifest};
    }
    return manifest;
  }

  packagedVersion(): string {
    if (this.immutableVersion) return this.immutableVersion;
    const packageJsonPath = path.join(this.agentRoot, "package.json");
    if (!fs.existsSync(packageJsonPath)) {
      throw new Error(`Rabi Agent package metadata is missing: ${packageJsonPath}`);
    }
    const version = requiredString(readJson(packageJsonPath).version, "Rabi Agent package version");
    if (this.immutablePackage) this.immutableVersion = version;
    return version;
  }

  commonVersion(): string {
    return this.effectiveCommonRelease(this.commonRelease())?.manifest.version ?? this.packagedVersion();
  }

  /** An empty directory needs the signer and version, never a digest over every bundled file. */
  commonDirectoryInfo(): Pick<LanAgentReleaseManifest, "version" | "publicKeySha256"> {
    const common = this.effectiveCommonRelease(this.commonRelease());
    if (common) return { version: common.manifest.version, publicKeySha256: common.manifest.publicKeySha256 };
    return {
      version: this.packagedVersion(),
      publicKeySha256: lanAgentReleasePublicKeySha256(readSigningKeys(this.signingKeyPath).publicKey)
    };
  }

  publication(nodeId?: string): Readonly<{ version: string; releaseDigest: string }> {
    const manifest = this.manifest(nodeId);
    const verified = this.commonSnapshot?.selection;
    const releaseDigest = verified?.manifest === manifest ? verified.releaseDigest : lanAgentReleaseManifestDigest(manifest);
    return Object.freeze({ version: manifest.version, releaseDigest });
  }

  /** Reconnecting to a Host-only upgrade must not start a common node update. */
  connectionPublication(nodeId: string): ReturnType<LanAgentReleaseStore["publication"]> | undefined {
    const release = this.publication(nodeId);
    if (this.retainedDigest === release.releaseDigest && !this.selectedReleaseDigest(nodeId)) return undefined;
    return release;
  }

  selectedReleaseDigest(nodeId: string): string | undefined {
    const selections = this.selections();
    if (!Object.hasOwn(selections, nodeId)) return undefined;
    const digest = selections[nodeId];
    if (!releaseHash(digest)) throw new Error("Invalid node release selection.");
    return digest;
  }

  nodeReleaseDigests(nodeIds: readonly string[], commonManifest: LanAgentReleaseManifest): ReadonlyMap<string, string> {
    const selections = this.selections(), commonDigest = lanAgentReleaseManifestDigest(commonManifest);
    const digests = new Map<string, string>();
    for (const nodeId of nodeIds) {
      const digest = Object.hasOwn(selections, nodeId) ? selections[nodeId] : commonDigest;
      if (releaseHash(digest)) digests.set(nodeId, digest);
    }
    return digests;
  }

  readAsset(version: string, platform: string, assetPath: string, nodeId?: string, snapshot?: string): Buffer {
    // A signed snapshot URL remains stable across a later node assignment change.
    const selected = nodeId ? this.selectedReleaseDigest(nodeId) : undefined;
    const archived = snapshot ? this.archivedSnapshot(snapshot) : selected ? this.archivedRelease(selected) : undefined;
    const common = archived ? undefined : this.effectiveCommonRelease(this.commonRelease());
    const manifest = archived?.manifest ?? common?.manifest ?? this.packagedManifest();
    if (version !== manifest.version) throw new Error(`Rabi Agent release version is not available: ${version}`);
    if (platform !== manifest.platform) throw new Error(`Rabi Agent release platform is not available: ${platform}`);
    const normalizedPath = normalizeAssetPath(assetPath);
    const entry = archived ? archived.entries.get(normalizedPath) : manifest.files.find(file => file.path === normalizedPath);
    if (!entry) {
      throw new Error(`Rabi Agent release asset is not available: ${normalizedPath}`);
    }
    if (archived) return readArchivedAsset(archived, entry);
    return verifyAssetBytes(entry, this.readPackagedAsset(normalizedPath, common?.agentRoot, manifest));
  }

  /** Local trusted publication owner only; preserves original URLs and signed digest. */
  publishCommonRelease(expectedReleaseDigest: string): Readonly<{ version: string; releaseDigest: string }> {
    if (!releaseHash(expectedReleaseDigest)) throw new Error("A valid expected common release digest is required.");
    return withFileLockSync(path.join(this.archiveRoot(), "selection.lock"), () => {
      const previous = this.commonRelease();
      const current = this.effectiveCommonRelease(previous)?.manifest ?? this.packagedManifest();
      const currentDigest = lanAgentReleaseManifestDigest(current);
      if (currentDigest !== expectedReleaseDigest) throw new LanAgentReleaseSelectionConflictError();
      // Never replace a damaged selection to silently adopt another package.
      if (previous) this.verifyCommonAssets(previous);
      const manifest = this.packagedManifest();
      const keys = readSigningKeys(this.signingKeyPath);
      if (!verifyLanAgentReleaseManifest(manifest, lanAgentReleasePublicKeySha256(keys.publicKey))) throw new Error("LAN Agent common release signature mismatch.");
      const record: CommonReleaseSelection = { schemaVersion: 1, releaseDigest: lanAgentReleaseManifestDigest(manifest),
        agentRoot: fs.realpathSync(this.agentRoot), manifest };
      this.verifyCommonAssets(record);
      atomicWriteFileSync(path.join(this.archiveRoot(), "common.json"), JSON.stringify(record), { mode: 0o600 });
      recordDataMutationAudit({ group: "lan-agent", event: "lan_agent_common_release_published", owner: "lan-agent-release", action: "publish-common-release",
        target: { type: "lan-agent-release", id: "common" }, dataSource: { kind: "file", id: "common.json" }, outcome: "committed",
        before: { digest: currentDigest }, after: { digest: record.releaseDigest } });
      return Object.freeze({ version: manifest.version, releaseDigest: record.releaseDigest });
    });
  }

  /** Local trusted publication owner only. HTTP never accepts a source directory. */
  importRelease(agentRoot: string, options: { pluginSourceRoot?: string } = {}): Readonly<{ version: string; releaseDigest: string }> {
    const source = path.resolve(agentRoot);
    const staging = path.join(this.archiveRoot(), `.prepare-${randomUUID()}`);
    fs.mkdirSync(path.join(staging, "assets"), { recursive: true });
    try {
      for (const asset of collectReleaseAssetPaths(source, "", options)) {
        const destination = path.join(staging, "assets", ...asset.split("/"));
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        fs.writeFileSync(destination, readReleaseAsset(source, asset, options));
      }
      const frozen = new LanAgentReleaseStore({ rootDir: this.rootDir, agentRoot: path.join(staging, "assets"), signingKeyPath: this.signingKeyPath });
      const original = frozen.packagedManifest();
      const snapshot = sha256(Buffer.from(manifestPayload(original)));
      const unsigned: ReleaseManifestPayload = { ...original, files: original.files.map(file => ({ ...file, downloadUrl: `${file.downloadUrl}?release=${snapshot}` })) };
      const keys = readSigningKeys(this.signingKeyPath);
      const manifest: LanAgentReleaseManifest = { ...unsigned, publicKey: keys.publicKey, publicKeySha256: lanAgentReleasePublicKeySha256(keys.publicKey),
        signature: sign(null, Buffer.from(manifestPayload(unsigned)), keys.privateKey).toString("base64") };
      const releaseDigest = sha256(Buffer.from(manifestPayload(manifest)));
      fs.writeFileSync(path.join(staging, "manifest.json"), JSON.stringify(manifest), { flag: "wx" });
      withFileLockSync(path.join(this.archiveRoot(), "publication.lock"), () => {
        const destination = path.join(this.archiveRoot(), "snapshots", snapshot);
        fs.mkdirSync(path.dirname(destination), { recursive: true });
        if (!fs.existsSync(destination)) fs.renameSync(staging, destination);
        // Validate existing immutable content before publishing a digest reference.
        const archived = this.archivedSnapshot(snapshot);
        if (sha256(Buffer.from(manifestPayload(archived.manifest))) !== releaseDigest) throw new Error("LAN Agent archived release digest mismatch.");
        for (const file of archived.manifest.files) readArchivedAsset(archived, file);
        const index = path.join(this.archiveRoot(), "digests", `${releaseDigest}.json`);
        fs.mkdirSync(path.dirname(index), { recursive: true });
        atomicWriteFileSync(index, JSON.stringify({ snapshot }));
      });
      return Object.freeze({ version: manifest.version, releaseDigest });
    } finally { fs.rmSync(staging, { recursive: true, force: true }); }
  }

  /** Version selection, independent of connection permissions. null returns this node to the common release. */
  assignRelease(nodeId: string, releaseDigest: string | null, expectedReleaseDigest: string): ReleaseSelection {
    this.validateSelection(nodeId, releaseDigest, expectedReleaseDigest);
    return this.commitSelection(nodeId, releaseDigest, expectedReleaseDigest);
  }

  /** The Manager can keep serving health checks while validating a large signed release.
   * No selection lock or mutable settings cross an await. Recheck both owners before commit. */
  async assignReleaseAsync(nodeId: string, releaseDigest: string | null, expectedReleaseDigest: string,
    guard: () => void, signal?: AbortSignal): Promise<ReleaseSelection> {
    this.validateSelection(nodeId, releaseDigest, expectedReleaseDigest);
    signal?.throwIfAborted();
    guard();
    if (this.publication(nodeId).releaseDigest !== expectedReleaseDigest) throw new LanAgentReleaseSelectionConflictError();
    if (releaseDigest !== null) {
      const archived = this.archivedRelease(releaseDigest);
      for (const file of archived.manifest.files) {
        const bytes = await fs.promises.readFile(path.join(archived.root, "assets", ...file.path.split("/")), { signal });
        verifyAssetBytes(file, bytes);
      }
    }
    signal?.throwIfAborted();
    guard();
    return this.commitSelection(nodeId, releaseDigest, expectedReleaseDigest, { verifiedDigest: releaseDigest, guard });
  }

  private validateSelection(nodeId: string, releaseDigest: string | null, expectedReleaseDigest: string): void {
    if (!nodeId || nodeId !== nodeId.trim()) throw new Error("Stable nodeId is required.");
    if (!releaseHash(expectedReleaseDigest) || releaseDigest !== null && !releaseHash(releaseDigest)) throw new Error("Valid release digests are required.");
  }

  private commitSelection(nodeId: string, releaseDigest: string | null, expectedReleaseDigest: string,
    prepared?: { verifiedDigest: string | null; guard: () => void }): ReleaseSelection {
    let committed = false;
    try {
      return withFileLockSync(path.join(this.archiveRoot(), "selection.lock"), () => {
        const current = this.publication(nodeId);
        if (current.releaseDigest !== expectedReleaseDigest) throw new LanAgentReleaseSelectionConflictError();
        const archived = releaseDigest === null ? undefined : this.archivedRelease(releaseDigest);
        const selected = archived?.manifest ?? this.manifest();
        // archivedRelease rechecks the digest index under lock. Only reuse the verified bytes for the same digest.
        if (archived && prepared?.verifiedDigest !== releaseDigest) {
          for (const file of selected.files) readArchivedAsset(archived, file);
        }
        const selections = this.selections();
        if (releaseDigest === null) delete selections[nodeId]; else Object.defineProperty(selections, nodeId, { value: releaseDigest, enumerable: true, configurable: true });
        prepared?.guard();
        atomicWriteFileSync(path.join(this.archiveRoot(), "selections.json"), JSON.stringify(selections));
        committed = true;
        const publication = Object.freeze({ version: selected.version, releaseDigest: sha256(Buffer.from(manifestPayload(selected))) });
        recordDataMutationAudit({ group: "lan-agent", event: "lan_agent_release_selected", owner: "lan-agent-release", action: "select-node-release",
          target: { type: "lan-agent-node", id: nodeId }, dataSource: { kind: "file", id: "selections.json" }, outcome: "committed",
          before: { digest: current.releaseDigest }, after: { digest: publication.releaseDigest } });
        return publication;
      });
    } catch (cause) {
      if (!committed) throw cause;
      // The pointer is durable even when auditing or releasing the lock fails.
      throw Object.assign(new Error("Node release selection was saved. Check the selected and running versions before retrying.", { cause }),
        { selectionCommitted: true });
    }
  }

  private archiveRoot(): string { return path.join(this.rootDir, "data", "lan-agent-releases"); }

  /** The current Host and its explicit switch candidate share one signed common selection. */
  private readRetainedDigest(): string | null {
    if (!this.hostReleaseId) return null;
    let policy: Record<string, unknown>;
    try { policy = readJson(path.join(this.archiveRoot(), "host-policy.json")); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return null; throw error; }
    if (policy.hostReleaseId !== this.hostReleaseId && policy.candidateHostReleaseId !== this.hostReleaseId) return null;
    if (policy.schemaVersion !== 1 || !releaseHash(policy.retainCommonReleaseDigest)) throw new Error("Invalid LAN Agent Host release policy.");
    return policy.retainCommonReleaseDigest;
  }

  private effectiveCommonRelease(record: CommonReleaseSelection | undefined): CommonReleaseSelection | undefined {
    if (this.retainedDigest === undefined) this.retainedDigest = this.readRetainedDigest();
    if (this.retainedDigest && !record) throw new Error("Retained LAN Agent common selection is unavailable.");
    if (record && record.releaseDigest === this.retainedDigest) return record;
    if (!record || !this.immutablePackage) return record;
    const installedVersion = this.packagedSnapshot?.manifest.version ?? this.packagedVersion();
    // Only a frozen Host installation can supersede a stale common publication.
    return isNewerStableRelease(installedVersion, record.manifest.version) ? undefined : record;
  }

  private commonRelease(): CommonReleaseSelection | undefined {
    const file = path.join(this.archiveRoot(), "common.json");
    const fileStamp = this.immutablePackage ? releaseFileStamp(file) : undefined;
    if (this.immutablePackage && !fileStamp) {
      this.commonSnapshot = undefined;
      return undefined;
    }
    const signingStamp = fileStamp ? this.packagedSigningStamp() : undefined;
    if (this.commonSnapshot && this.commonSnapshot.fileStamp === fileStamp && this.commonSnapshot.signingStamp === signingStamp) {
      return this.commonSnapshot.selection;
    }
    let raw: Record<string, unknown>;
    try { raw = readJson(file); }
    catch (error) { if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined; throw error; }
    if (raw.schemaVersion !== 1 || !releaseHash(raw.releaseDigest) || typeof raw.agentRoot !== "string"
      || !path.isAbsolute(raw.agentRoot) || raw.agentRoot !== path.resolve(raw.agentRoot)) throw new Error("Invalid LAN Agent common release selection.");
    const manifest = raw.manifest as LanAgentReleaseManifest;
    // An existing selection must never create a replacement signing identity.
    const publicKey = requiredString(readJson(this.signingKeyPath).publicKey, "LAN Agent release publicKey");
    if (!verifyLanAgentReleaseManifest(manifest, lanAgentReleasePublicKeySha256(publicKey))) throw new Error("LAN Agent common release signature mismatch.");
    if (lanAgentReleaseManifestDigest(manifest) !== raw.releaseDigest || manifest.platform !== "node"
      || !manifest.files.some(file => file.path === "rabi-agent.mjs")
      || new Set(manifest.files.map(file => file.path)).size !== manifest.files.length
      || manifest.files.some(file => normalizeAssetPath(file.path) !== file.path || !releaseHash(file.sha256) || !Number.isSafeInteger(file.size) || file.size < 0
        || file.downloadUrl !== `/api/lan-agent/releases/${encodeURIComponent(manifest.version)}/node/${file.path.split("/").map(encodeURIComponent).join("/")}`)) {
      throw new Error("LAN Agent common release digest or asset metadata mismatch.");
    }
    const selection: CommonReleaseSelection = { schemaVersion: 1, releaseDigest: raw.releaseDigest, agentRoot: raw.agentRoot, manifest };
    if (fileStamp && signingStamp && fileStamp === releaseFileStamp(file) && signingStamp === this.packagedSigningStamp()) {
      freezeManifest(manifest);
      this.commonSnapshot = { fileStamp, signingStamp, selection };
    }
    return selection;
  }

  private verifyCommonAssets(selection: CommonReleaseSelection): void {
    for (const file of selection.manifest.files) {
      const bytes = this.readPackagedAsset(file.path, selection.agentRoot, selection.manifest);
      if (bytes.length !== file.size || sha256(bytes) !== file.sha256) throw new Error("LAN Agent common release asset integrity mismatch.");
    }
  }

  private selections(): Record<string, unknown> {
    const file = path.join(this.archiveRoot(), "selections.json");
    return fs.existsSync(file) ? readJson(file) : Object.create(null);
  }
  private archivedRelease(digest: string): VerifiedArchive {
    if (!releaseHash(digest)) throw new Error("Invalid archived release digest.");
    const index = readJson(path.join(this.archiveRoot(), "digests", `${digest}.json`));
    const archived = this.archivedSnapshot(requiredString(index.snapshot, "release snapshot"));
    if (sha256(Buffer.from(manifestPayload(archived.manifest))) !== digest) throw new Error("LAN Agent archived release digest mismatch.");
    return archived;
  }
  private archivedSnapshot(snapshot: string): VerifiedArchive {
    if (!releaseHash(snapshot)) throw new Error("Invalid release snapshot.");
    const root = path.join(this.archiveRoot(), "snapshots", snapshot);
    const filePath = path.join(root, "manifest.json");
    // Bound the cache to one immutable archive. Every request still verifies the actual file bytes.
    const fileStamp = this.immutablePackage ? releaseFileStamp(filePath) : undefined;
    const signingStamp = fileStamp ? releaseFileStamp(this.signingKeyPath) : undefined;
    const prior = this.lastArchive;
    if (prior && prior.archive.root === root && prior.fileStamp === fileStamp && prior.signingStamp === signingStamp) return prior.archive;
    const manifest = readJson(filePath) as unknown as LanAgentReleaseManifest;
    const publicKey = requiredString(readJson(this.signingKeyPath).publicKey, "LAN Agent release publicKey");
    if (!verifyLanAgentReleaseManifest(manifest, lanAgentReleasePublicKeySha256(publicKey))) throw new Error("LAN Agent archived release signature mismatch.");
    if (manifest.files.some(file => normalizeAssetPath(file.path) !== file.path || file.downloadUrl !== `/api/lan-agent/releases/${encodeURIComponent(manifest.version)}/node/${file.path.split("/").map(encodeURIComponent).join("/")}?release=${snapshot}`)) throw new Error("Invalid archived release asset URL.");
    const entries = new Map(manifest.files.map(file => [file.path, file]));
    if (entries.size !== manifest.files.length) throw new Error("Duplicate LAN Agent archive asset path.");
    const archive = { manifest, root, entries };
    if (fileStamp && signingStamp && fileStamp === releaseFileStamp(filePath) && signingStamp === releaseFileStamp(this.signingKeyPath)) {
      freezeManifest(manifest);
      this.lastArchive = { fileStamp, signingStamp, archive };
    }
    return archive;
  }

  private readPackagedAsset(assetPath: string, agentRoot = this.agentRoot, manifest?: LanAgentReleaseManifest): Buffer {
    // Existing selected releases are bound to their original signed bytes.
    // Only a newly projected manifest advertises the plugin-owned artifact.
    const pluginSourceRoot = manifest
      ? manifest.files.some(file => file.path === "lib/plugin-owners/io.rabiroute.agent.dsh/dsh.mjs") ? path.resolve(agentRoot, "../..") : undefined
      : this.pluginSourceRoot;
    return readReleaseAsset(agentRoot, assetPath, { pluginSourceRoot });
  }
}
