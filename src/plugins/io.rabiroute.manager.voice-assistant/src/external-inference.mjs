import { createHash } from "node:crypto";

const apiKinds = ["llm", "tts", "asr", "search"];
export function createExternalInferenceModels(owner, speech, run) {
  const apiRows = async kind => (await owner.sharedModelServices(kind, () => true)).services
    .filter(row => row.callable && row.configured && row.provider !== "workbuddy-cli" && !row.id.startsWith("cli:"));
  const nativeKind = row => row.provider === "speaker" ? "speaker" : row.capability;
  async function speechRows() {
    const [models, status] = await Promise.all([speech.models(), speech.status()]);
    const rows = models.filter(row =>
      row.installed && row.enabled && row.available && ["tts", "asr"].includes(row.capability));
    const voiceprint = status.speakerIdentity?.voiceprint;
    if (voiceprint?.available && voiceprint.model && rows.some(row => row.capability === "asr")) {
      rows.push({ id: voiceprint.model, name: voiceprint.model, provider: "speaker" });
    }
    return rows;
  }
  const nativeId = row => `speech:${nativeKind(row)}:${row.id}`;
  const apiId = row => "api:" + row.id;
  const requireRow = (rows, match) => {
    const row = rows.find(match);
    if (!row) throw Object.assign(new Error("Model is unavailable on this computer."), { status: 404 });
    return row;
  };
  function requireNativeSpeech(result, guard) {
    guard();
    if (result.status !== 200) throw Object.assign(new Error("Local speech inference failed."), { status: result.status >= 500 ? 503 : 400 });
    return result.body;
  }
  return Object.freeze({
    async catalog(guard) {
      return run(async () => {
        const sources = [...apiKinds, "local-speech"];
        const results = await Promise.allSettled([...apiKinds.map(apiRows), speechRows()]);
        guard();
        return {
          models: results.flatMap((result, index) => result.status === "fulfilled" ? result.value.map(row => ({
            id: index < apiKinds.length ? apiId(row) : nativeId(row),
            kind: index < apiKinds.length ? row.kind : nativeKind(row),
            name: row.name || row.model || row.id, provider: row.provider, ready: true
          })) : []),
          unavailableProviders: sources.filter((_, index) => results[index].status === "rejected")
        };
      });
    },
    async invoke(kind, command, signal, authorize) {
      return run(async () => {
        const guard = () => { authorize(command.model); signal?.throwIfAborted(); };
        guard();
        if (kind === "tts" && command.model.startsWith("speech:")) {
          if (command.voice && /[:/\\]/.test(command.voice)) throw Object.assign(new Error("Invalid voice preset."), { status: 400 });
          const row = requireRow(await speechRows(), candidate => nativeKind(candidate) === "tts" && nativeId(candidate) === command.model);
          guard();
          return requireNativeSpeech(await speech.synthesize({
            model: row.id, input: command.input, voice: command.voice || "default", responseFormat: "wav", speed: command.speed ?? 1,
            language: null, instructions: null, play: false, sessionId: null, routeId: null
          }, guard, signal), guard);
        }
        if (kind === "asr" && command.model.startsWith("speech:")) {
          const rows = await speechRows();
          const row = requireRow(rows, candidate => nativeKind(candidate) === "asr" && nativeId(candidate) === command.model);
          const speaker = command.speakerModel
            ? requireRow(rows, candidate => nativeKind(candidate) === "speaker" && nativeId(candidate) === command.speakerModel)
            : undefined;
          const speechGuard = () => { guard(); if (speaker) authorize(command.speakerModel); };
          speechGuard();
          const form = new FormData();
          form.set("file", new Blob([command.audio], { type: command.audioType }), "audio");
          form.set("model", row.model || row.id);
          if (row.provider) form.set("provider", row.provider);
          if (command.language) form.set("language", command.language);
          if (speaker) form.set("response_format", "verbose_json");
          const request = new Response(form);
          // Speaker profiles are an additional model capability, scoped separately from transcription.
          const policy = { tts: false, asr: true, overrides: {}, disabledCategories: speaker ? [] : ["speaker"] };
          const headers = { "x-rabilink-tunnel-local": "speech-model-service",
            "x-rabilink-speech-model-policy": Buffer.from(JSON.stringify(policy)).toString("base64url") };
          const bytes = requireNativeSpeech(await speech.transcribe(request.headers.get("content-type"),
            Buffer.from(await request.arrayBuffer()), speechGuard, signal, headers), speechGuard);
          const { text, segments } = JSON.parse(Buffer.from(bytes).toString("utf8"));
          if (!speaker || !Array.isArray(segments)) return { text };
          const labels = new Map();
          return { text, segments: segments.map(segment => {
            const label = segment.speaker_label ?? segment.speaker;
            if (label && !labels.has(label)) labels.set(label, labels.size + 1);
            return { start: segment.start, end: segment.end, text: segment.text,
              ...(labels.has(label) ? { speaker: "Speaker " + labels.get(label) } : {}) };
          }) };
        }
        const row = requireRow(await apiRows(kind), candidate => apiId(candidate) === command.model);
        guard();
        if (kind === "llm") {
          const revision = await owner.chatModelServiceRevision(row.id);
          guard();
          return { text: await owner.generateModelServiceText({ id: row.id, revision, input: command.input, callContext: command.attribution }, signal, guard) };
        }
        if (kind === "tts" && row.provider === "autodl-comfyui") {
          if (!command.referenceAudio || !command.requestId) {
            throw Object.assign(new Error("AutoDL speech requires a reference audio URL and Idempotency-Key."), { status: 400 });
          }
          // Bind the provider receipt to the configured model and the requesting key.
          const id = createHash("sha256").update(JSON.stringify([command.keyId, command.model, command.requestId])).digest("hex").slice(0, 32);
          const requestId = [id.slice(0, 8), id.slice(8, 12), id.slice(12, 16), id.slice(16, 20), id.slice(20)].join("-");
          return owner.synthesizeAutodlSpeech({ model: command.model, workflowId: row.model, requestId,
            parameters: { text: command.input, prompt_simple: command.referenceAudio } }, signal, guard, command.attribution);
        }
        if (kind === "tts") return owner.synthesizeModelService({ id: row.id, input: command.input }, signal, guard, command.attribution);
        if (kind === "asr") return owner.transcribeModelService({ id: row.id, audio: command.audio }, signal, guard, command.attribution);
        return owner.searchModelService({ id: row.id, query: command.query }, signal, guard, command.attribution);
      });
    }
  });
}
