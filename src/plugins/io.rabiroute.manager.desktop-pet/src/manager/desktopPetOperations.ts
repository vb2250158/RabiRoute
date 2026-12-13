import type { ApiOperationDefinition, ApiOperationInput, ApiOperationResult } from "@rabiroute/host-api/manager/apiOperationContract";
import { DesktopPetOwner, DESKTOP_PET_LIMITS, type DesktopPetOwnerScope } from "./desktopPetRoutes.js";
import { executeDesktopPetMotion, DESKTOP_PET_MOTION_SCHEMA } from "./desktopPetMotion.js";
import { DEFAULT_DESKTOP_PET_BINDING } from "@rabiroute/host-api/shared/desktopSettingsContract";
import { sanitizeRoleId } from "@rabiroute/host-api/shared/routeIdentity";

const ignored = { type: "object" } as const;
const envelope = { type: "object", required: ["code", "data"], additionalProperties: false, properties: { code: { const: 0 }, data: { type: ["object", "null"] } } } as const;
const failure = { type: "object", required: ["code", "message"], additionalProperties: true, properties: { code: { const: -1 }, message: { type: "string" } } } as const;
const json = (maxBytes: number, schema: Readonly<Record<string, unknown>> = { description: "Native owner validates fields and identity. Preserve original JSON scalar/object behavior and normalization." }) => ({ kind: "json" as const, maxBytes, allowAnyContentType: true, ...("required" in schema ? {} : { emptyValue: {} }), schema });
const bindingInput = { anyOf: [{ type: "object", additionalProperties: true, properties: Object.fromEntries(["personaId", ...Object.keys(DEFAULT_DESKTOP_PET_BINDING)].map(key => [key, { description: key === "personaId" ? "If supplied as a string, must equal the path persona." : "Merged with the current binding and normalized by the shared desktop settings owner." }])) }, { not: { type: "object" } }] };
const transcriptInput = { type: "object", required: ["personaId", "kind", "id", "text", "time"], additionalProperties: true, properties: {
  personaId: { type: "string" }, voice: { type: "string" }, source: { type: "string", minLength: 1, maxLength: 200 }, kind: { enum: ["tts", "asr"] }, id: { type: "string", minLength: 1, maxLength: 200 }, text: { type: "string", minLength: 1, maxLength: 100000 }, time: { type: "number", exclusiveMinimum: 0 }
}, anyOf: [{ required: ["voice"], properties: { kind: { const: "tts" }, voice: { type: "string" } } }, { required: ["source"], properties: { kind: { const: "asr" }, source: { type: "string" } } }] };
const sayInput = { type: "object", required: ["text"], additionalProperties: false,
  properties: { text: { type: "string", minLength: 1, maxLength: 4000 }, tts: { type: "boolean", description: "True plays the persona's local voice. False only displays text. Omit to use the pet's saved speech default." } } };
const speechSettingsInput = { type: "object", required: ["tts"], additionalProperties: false, properties: { tts: { type: "boolean" } } };
const dialogueInput = { type: "object", required: ["revision", "dialogue"], additionalProperties: false, properties: {
  revision: { type: "string", pattern: "^[0-9a-f]{64}$" },
  dialogue: { type: "object", description: "Persona lines by cue in openers, fallbacks and work; idle is a pool. A cue accepts a single string or a pool of lines." }
} };
const libraryWriteInput = { type: "object", required: ["revision", "config"], additionalProperties: false, properties: {
  revision: { type: "string", pattern: "^[0-9a-f]{64}$", description: "Hash from library.read; a different value means the stored file changed first." },
  config: { type: "object", additionalProperties: true, description: "Complete library config; the native owner validates every field against the animations on disk." }
} };
const libraryMigrateInput = { type: "object", additionalProperties: false, properties: {
  packId: { type: "string", pattern: "^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$", description: "Runnable legacy pack to copy; omitted uses the bound pack, else the highest -vN pack." }
} };
const runtimeInput = { type: "object", additionalProperties: true, properties: { requestId: { description: "Absent/falsy requests the next accepted motion; otherwise selects its original receipt." }, token: { description: "Must exactly match the original renderer claim token when acknowledging a receipt." }, status: { description: "Native String(value) selects running, succeeded, failed or cancelled." }, position: { description: "Required acknowledgment point with integer x/y logical pixels within +/-100000." }, destination: { description: "A succeeded result must be within eight logical pixels of this destination." }, reason: { description: "Optional failure reason; native owner keeps at most 300 characters." }, travelKind: { description: "Optional native move, run or teleport classification." } } };
const pointProperties = { x: { type: "integer" }, y: { type: "integer" } } as const;
const pointSchema = { type: "object", required: ["x", "y"], properties: pointProperties } as const;
const boundsSchema = { type: "object", required: ["x", "y", "width", "height"], properties: { ...pointProperties, width: { type: "integer" }, height: { type: "integer" } } } as const;
const primaryDisplayResponse = { ...envelope, properties: { ...envelope.properties, data: { type: "object",
  required: ["personaId", "bounds", "workArea", "center", "bottomRight"], properties: { personaId: { type: "string" }, bounds: boundsSchema,
    workArea: boundsSchema, center: pointSchema, bottomRight: pointSchema } } } } as const;
const first = (input: ApiOperationInput, key: string) => { const value = input.query[key]; return Array.isArray(value) ? value[0] : value; };
type Operation = { id: string; method: "GET" | "POST" | "PATCH" | "PUT"; tail: string; action: "bindingRead" | "bindingWrite" | "dialogue" | "dialogueWrite" | "transcript" | "say" | "speechSettings" | "catalog" | "cache" | "import" | "asset" | "primaryDisplay" | "motion" | "receipt" | "runtime" | "libraryRead" | "libraryWrite" | "libraryImport" | "libraryMigrate" | "libraryAsset"; description: string };
const operations: readonly Operation[] = [
  { id: "binding.read", method: "GET", tail: "", action: "bindingRead", description: "Read the normalized persona pet binding from original host settings." },
  { id: "binding.patch", method: "PATCH", tail: "", action: "bindingWrite", description: "Merge a persona pet binding through the original pack validation and shared settings owner." },
  { id: "binding.put", method: "PUT", tail: "", action: "bindingWrite", description: "Preserve native PUT merge behavior for the persona pet binding." },
  { id: "dialogue.read", method: "GET", tail: "/dialogue", action: "dialogue", description: "Read persona-scoped native pet dialogue; preserve missing/malformed dialogue defaults." },
  { id: "dialogue.update", method: "PUT", tail: "/dialogue", action: "dialogueWrite", description: "Save this persona's editable desktop pet dialogue using the revision from dialogue.read." },
  { id: "say", method: "POST", tail: "/say", action: "say", description: "Display text on the selected persona's desktop pet, optionally through its normal local speech playback." },
  { id: "speech-settings.read", method: "GET", tail: "/speech-settings", action: "speechSettings", description: "Read this pet's default for utterance playback." },
  { id: "speech-settings.update", method: "PATCH", tail: "/speech-settings", action: "speechSettings", description: "Save this pet's default for utterance playback." },
  { id: "transcripts.append", method: "POST", tail: "/transcripts", action: "transcript", description: "Append original persona ASR or host-playback TTS transcript; TTS keeps matching voice, ASR retains its original source and identity." },
  { id: "packs.list", method: "GET", tail: "/packs", action: "catalog", description: "Read the native pack catalog. scope=runtime excludes shared source; all other values retain native source selection." },
  { id: "packs.import", method: "POST", tail: "/packs/import", action: "import", description: "Import original GIF/PNG/ZIP bytes, validate the native pack and promote it into the runtime cache." },
  { id: "packs.cache", method: "POST", tail: "/packs/{packId}/cache", action: "cache", description: "Validate a shared-source pack and copy it into the immutable native runtime cache." },
  { id: "assets.read", method: "GET", tail: "/packs/{packId}/assets/{assetPath}", action: "asset", description: "Read finite native PNG/GIF bytes, retaining cache fallback, realpath containment, size and transient-error rules." },
  { id: "display.primary.read", method: "GET", tail: "/display/primary", action: "primaryDisplay", description: "Read ready-to-use logical center and bottomRight positions on the primary screen of the Windows desktop pet's own session. The renderer clamps positions to its work area." },
  { id: "motion.submit", method: "POST", tail: "/motion", action: "motion", description: "Submit native frame-driven pet movement with Idempotency-Key=requestId. Accepted is not arrival." },
  { id: "motion.receipt", method: "GET", tail: "/motion/{requestId}", action: "receipt", description: "Read the original generation-scoped motion receipt without disclosing renderer claim tokens." },
  { id: "library.read", method: "GET", tail: "/library", action: "libraryRead", description: "Read this persona animation library: revision, the stored config, resolved states and, before migration, the runnable legacy packs." },
  { id: "library.write", method: "PUT", tail: "/library", action: "libraryWrite", description: "Validate and atomically replace the animation library config under its current revision, then project it into the shared binding." },
  { id: "library.import", method: "POST", tail: "/library/import", action: "libraryImport", description: "Import original GIF, PNG, WebP or ZIP bytes into the persona animations directory and add the resulting animations." },
  { id: "library.migrate", method: "POST", tail: "/library/migrate", action: "libraryMigrate", description: "Copy one runnable legacy pack into the persona animations directory and write the config that describes it." },
  { id: "library.asset.read", method: "GET", tail: "/library/assets/{assetPath}", action: "libraryAsset", description: "Read finite PNG/GIF/WebP bytes from the persona animations directory with realpath containment and size limits." },
  { id: "motion.runtime", method: "POST", tail: "/motion/runtime", action: "runtime", description: "Claim or acknowledge the original renderer motion ledger. Completion requires the existing matching claim token and verified arrival." }
];

async function importBytes(input: ApiOperationInput): Promise<Buffer> {
  const chunks: Buffer[] = []; let bytes = 0;
  for await (const chunk of input.request.iterator({ destroyOnReturn: false })) {
    const value = Buffer.from(chunk); bytes += value.length;
    if (bytes > DESKTOP_PET_LIMITS.importBytes) throw new Error("Desktop pet import is too large.");
    chunks.push(value);
  }
  if (!bytes) throw new Error("Desktop pet import is empty.");
  return Buffer.concat(chunks);
}

export function createDesktopPetOperations(owner: DesktopPetOwner): readonly ApiOperationDefinition[] {
  return operations.map(operation => {
    const pathTemplate = "/api/desktop-pet/roles/:roleId" + operation.tail.replace(/\{(\w+)\}/g, ":$1");
    const motion = ["motion", "receipt", "runtime"].includes(operation.action);
    const say = operation.action === "say";
    const capture = (input: Pick<ApiOperationInput, "path">): DesktopPetOwnerScope => {
      if ((operation.action === "bindingRead" || operation.action === "bindingWrite") && !owner.context.settings) throw Object.assign(new Error("Desktop pet settings are unavailable."), { status: 503 });
      if (motion || operation.action === "primaryDisplay") {
        if (!owner.context.settings) throw Object.assign(new Error("Desktop settings unavailable."), { status: 503 });
        if (!sanitizeRoleId(input.path.roleId)) throw new Error("Invalid persona.");
        return { roleId: input.path.roleId!, roleDir: "" };
      }
      if (operation.action === "bindingRead" || operation.action === "bindingWrite") {
        const roleId = sanitizeRoleId(input.path.roleId); if (!roleId) throw Object.assign(new Error("Desktop pet settings are unavailable."), { status: 503 });
        if (operation.action === "bindingRead") return { roleId, roleDir: "" };
      }
      return owner.capture(input.path.roleId!);
    };
    const run = async (input: ApiOperationInput, scope: DesktopPetOwnerScope): Promise<ApiOperationResult> => {
      try {
        input.signal?.throwIfAborted();
        switch (operation.action) {
          case "bindingRead": return owner.bindingRead(scope.roleId);
          case "bindingWrite": return await owner.bindingWrite(scope, input.body);
          case "dialogue": return await owner.dialogue(scope);
          case "dialogueWrite": return owner.dialogueWrite(scope, input.body);
          case "transcript": return owner.transcript(scope, input.body);
          case "say": return owner.say(scope, input.body, input.signal);
          case "speechSettings": return owner.speechSettings(scope, operation.method === "GET" ? undefined : input.body);
          case "catalog": return await owner.catalog(scope, first(input, "scope") !== "runtime");
          case "asset": return await owner.asset(scope, input.path.packId!, input.path.assetPath!);
          case "primaryDisplay":
            if (Object.keys(input.query).length) return { status: 400, body: { code: -1, message: "Desktop pet display does not accept a desktop or computer selector." } };
            return await owner.primaryDisplay(scope.roleId, input.signal);
          case "libraryRead": return await owner.libraryRead(scope);
          case "libraryWrite": return owner.libraryWrite(scope, input.body);
          case "libraryImport": return owner.libraryImport(scope, await importBytes(input), first(input, "fileName") || String(input.request.headers["x-rabi-file-name"] || "upload"), String(input.request.headers["content-type"] || "application/octet-stream"), { state: first(input, "state") || undefined, name: first(input, "name") || undefined });
          case "libraryMigrate": return owner.libraryMigrate(scope, input.body);
          case "libraryAsset": return await owner.libraryAsset(scope, input.path.assetPath!);
          case "cache": return await owner.cache(scope, input.path.packId!);
          case "import": return await owner.import(scope, await importBytes(input), first(input, "fileName") || String(input.request.headers["x-rabi-file-name"] || "upload"), String(input.request.headers["content-type"] || "application/octet-stream"), { packId: first(input, "packId") || undefined, state: first(input, "state") || undefined, name: first(input, "name") || undefined });
          case "receipt": if (input.path.requestId === "runtime") return { status: 405, body: { code: -1, message: "Method not allowed." }, headers: { "cache-control": "no-store" } };
            return executeDesktopPetMotion("receipt", scope.roleId, undefined, input.path.requestId, undefined, owner.context.settings, owner.context.publishEvent);
          case "motion": return executeDesktopPetMotion("submit", scope.roleId, input.body, undefined, input.request.headers["idempotency-key"], owner.context.settings, owner.context.publishEvent);
          case "runtime": return executeDesktopPetMotion("runtime", scope.roleId, input.body, undefined, undefined, owner.context.settings, owner.context.publishEvent);
        }
      } catch (error) {
        const imageRead = operation.action === "asset" || operation.action === "libraryAsset";
        const fallback = imageRead ? 404 : operation.action === "catalog" ? 503 : 400;
        return owner.failure(error, Number((error as { status?: unknown })?.status) || fallback, imageRead);
      }
    };
    const params = ["roleId", ...(operation.tail.includes("{packId}") ? ["packId"] : []), ...(operation.tail.includes("{assetPath}") ? ["assetPath"] : []), ...(operation.tail.includes("{requestId}") ? ["requestId"] : [])];
    const queryFields = operation.action === "catalog" ? ["scope"] : operation.action === "import" ? ["fileName", "packId", "state", "name"] : operation.action === "libraryImport" ? ["fileName", "state", "name"] : [];
    const response200 = operation.action === "asset" || operation.action === "libraryAsset" ? { mediaType: "image/gif", binary: { maxBytes: DESKTOP_PET_LIMITS.assetBytes }, alternatives: ["image/png", "image/webp"].map(mediaType => ({ mediaType, binary: { maxBytes: DESKTOP_PET_LIMITS.assetBytes } })) } : { mediaType: "application/json", schema: operation.action === "primaryDisplay" ? primaryDisplayResponse : envelope };
    return { contract: {
      operationId: "manager.desktop-pet." + operation.id, ...(["motion", "receipt"].includes(operation.action) ? { aliases: ["desktop-pet:" + operation.method + ":" + pathTemplate] } : {}), contractVersion: "1.0.0", method: operation.method, pathTemplate, exposure: "public", transport: "http", description: operation.description,
      request: { path: { type: "object", required: params, additionalProperties: false, properties: Object.fromEntries(params.map(key => [key, { type: "string" }])) }, ...(operation.action === "asset" || operation.action === "libraryAsset" ? { pathTails: ["assetPath"] } : {}),
        query: { type: "object", additionalProperties: operation.action !== "primaryDisplay", properties: Object.fromEntries(queryFields.map(key => [key, { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] }])) }, headers: ignored,
        body: say ? { kind: "json", maxBytes: DESKTOP_PET_LIMITS.jsonBytes, schema: sayInput }
          : operation.action === "dialogueWrite" ? json(DESKTOP_PET_LIMITS.jsonBytes, dialogueInput)
          : operation.action === "speechSettings" && operation.method === "PATCH" ? { kind: "json", maxBytes: 1024, schema: speechSettingsInput }
          : operation.action === "import" ? { kind: "binary", mediaType: "application/octet-stream", allowAnyContentType: true, maxBytes: DESKTOP_PET_LIMITS.importBytes, rules: ["Original GIF, PNG or ZIP bytes; native expanded-size, archive-entry, traversal, immutable-id and persona-manifest checks remain authoritative. No multipart or base64 conversion."] }
          : operation.action === "libraryWrite" ? json(DESKTOP_PET_LIMITS.jsonBytes + 8192, libraryWriteInput)
          : operation.action === "libraryMigrate" ? json(4096, libraryMigrateInput)
          : operation.action === "libraryImport" ? { kind: "binary", mediaType: "application/octet-stream", allowAnyContentType: true, maxBytes: DESKTOP_PET_LIMITS.importBytes, rules: ["Original GIF, PNG, WebP or ZIP bytes; native archive-entry, expanded-size, traversal, symlink, encryption and persona-manifest checks remain authoritative. No multipart or base64 conversion."] }
          : ["bindingWrite", "transcript", "motion", "runtime"].includes(operation.action) ? json(motion ? DESKTOP_PET_LIMITS.motionBytes : DESKTOP_PET_LIMITS.jsonBytes, operation.action === "motion" ? DESKTOP_PET_MOTION_SCHEMA : operation.action === "runtime" ? runtimeInput : operation.action === "transcript" ? transcriptInput : bindingInput) : { kind: "none", allowIgnoredBody: true } },
      responses: { ...(!say ? { "200": response200 } : {}), ...(["import", "cache", "libraryImport", "libraryMigrate"].includes(operation.action) ? { "201": { mediaType: "application/json", schema: envelope } } : {}), ...(operation.action === "motion" || say ? { "202": { mediaType: "application/json", schema: envelope } } : {}), "400": { mediaType: "application/json", schema: failure }, "404": { mediaType: "application/json", schema: failure }, "405": { mediaType: "application/json", schema: failure }, "409": { mediaType: "application/json", schema: failure }, ...(say ? { "422": { mediaType: "application/json", schema: failure }, "502": { mediaType: "application/json", schema: failure } } : {}), "503": { mediaType: "application/json", schema: failure } },
      effects: { mode: operation.method === "GET" ? "native-read" : "native-desktop-pet-write", description: motion ? "The original settings-scoped in-memory ledger owns motion identity, renderer claims, position checks, events, capacity and expiry. Submission does not execute desktop movement in this Manager process." : "Original persona files, catalog worker, pack importer/cache and shared settings own state and mutation audits. Events notify the existing renderer; HTTP does not start a replacement runtime." },
      recovery: { strategy: motion ? "original-motion-receipt" : operation.method === "GET" ? "repeatable-native-read" : "inspect-original-state-no-replay", ...(motion ? { receiptPath: "/api/desktop-pet/roles/{roleId}/motion/{requestId}", idempotencyHeader: "Idempotency-Key" } : {}), description: motion ? "Submit with Idempotency-Key equal to requestId; the original normalized fingerprint detects reuse. Inspect its generation-scoped receipt before retrying; accepted/running are not success. Renderer claims and verified arrival remain required, and receipts expire under native rules." : "Inspect original persona files, settings and immutable pack IDs after uncertain writes. Registration retirement joins accepted operations; the owner separately joins actual catalog worker release after a response timeout. Finite assets remain raw bytes; no SSE subscription is created." },
      validators: [{ id: "native-desktop-pet-owner", description: "Keep existing persona/voice matching, shared settings normalization, pack ownership, realpath confinement, archive validation, resource limits and renderer token provenance. Query fields use their first value. Authenticated remote connections need no additional function or local-origin grant." }]
    }, ...(operation.action === "motion" ? { discovery: {
      title: "让桌宠走到屏幕上的指定位置",
      summary: "主屏中央或右下边缘先读取同一角色的桌宠主屏接口，直接使用它返回的 center 或 bottomRight 逻辑坐标。提交 position 后按原 requestId 查询回执。",
      category: { id: "desktop-pet", title: "桌宠" },
      keywords: ["桌宠走路", "屏幕中心", "屏幕中间", "主屏幕中央", "屏幕边缘"],
      relatedOperations: ["manager.desktop-pet.display.primary.read", "manager.desktop-pet.motion.receipt"]
    } } : say ? { discovery: {
      title: "让桌宠说话或只显示气泡",
      summary: "选择角色并提交 text，省略 tts 采用该桌宠的默认设置。tts=true 使用本机角色语音；tts=false 只显示气泡，适用于已由通话播放的台词。",
      category: { id: "desktop-pet", title: "桌宠" },
      keywords: ["桌宠说话", "夜雨试播", "桌宠气泡", "通话字幕"],
      relatedOperations: ["manager.desktop-pet.speech-settings.read", "manager.speech.playback.status"],
      examples: [{ title: "只显示当前通话的台词", input: { path: { roleId: "sample" }, body: { text: "听得到喵。", tts: false } } }]
    } } : {}), prepare: input => {
      try { const scope = capture(input); return parsed => run(parsed, scope); }
      catch (error) { const failed = owner.failure(error, Number((error as { status?: unknown }).status) || (operation.action === "asset" || operation.action === "libraryAsset" || operation.action === "catalog" ? 404 : 400)); return motion ? { ...failed, headers: { ...failed.headers, "cache-control": "no-store" } } : failed; }
    }, handler: input => { try { return run(input, capture(input)); } catch (error) { return owner.failure(error); } } } satisfies ApiOperationDefinition;
  });
}
