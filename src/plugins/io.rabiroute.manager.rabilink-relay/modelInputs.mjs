import { readFile } from "node:fs/promises";

export async function stageModelInput(relay, file, mime, signal) {
    if (!relay?.url.startsWith("https://")) throw new Error("RABILINK_ACCOUNT_REQUIRED");
    const base = relay.url.replace(/\/+$/, "");
    const body = await readFile(file, { signal });
    signal.throwIfAborted();
    const response = await fetch(base + "/api/rabilink/model-inputs", {
        method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(120_000)]),
        headers: { "x-rabilink-token": relay.token, "content-type": mime }, body
    });
    if (!response.ok) {
        await response.body?.cancel();
        throw new Error("RABILINK_MODEL_INPUT_UPLOAD_FAILED");
    }
    const { path } = await response.json();
    if (typeof path !== "string" || !/^\/api\/rabilink\/model-inputs\/[a-f0-9]{64}\.(png|mp4|wav)$/.test(path))
        throw new Error("RABILINK_MODEL_INPUT_RECEIPT_INVALID");
    return base + path;
}
