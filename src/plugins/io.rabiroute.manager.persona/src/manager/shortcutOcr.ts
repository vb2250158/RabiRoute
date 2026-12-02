import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { requireShortcutRuntime } from "./shortcutResources.js";

type Frame = { data?: string; mimeType?: string; source?: unknown };
type Bounds = { x0: number; y0: number; x1: number; y1: number };
type Word = { text: string; bbox: Bounds; confidence: number };
type Language = "eng" | "chi_sim";
const normalize = (text: string) => text.normalize("NFKC").replace(/\s/g, "").toLowerCase();
let active = 0;

function languagePath(code: Language) {
  const directory = path.dirname(requireShortcutRuntime.resolve(code === "eng" ? "@tesseract.js-data/eng" : "@tesseract.js-data/chi_sim"));
  return path.join(directory, "4.0.0_best_int", `${code}.traineddata.gz`);
}

function findText(lines: Word[][], text: string) {
  const target = normalize(text);
  if (!target) return [];
  return lines.flatMap(words => {
    const wordsWithOffsets = words.reduce<{ word: Word; from: number; to: number }[]>((positions, word) => {
      const from = positions.at(-1)?.to ?? 0;
      return [...positions, { word, from, to: from + normalize(word.text).length }];
    }, []);
    const line = words.map(word => normalize(word.text)).join("");
    const matches = [];
    for (let index = line.indexOf(target); index !== -1; index = line.indexOf(target, index + target.length)) {
      const hit = wordsWithOffsets.filter(word => word.from < index + target.length && word.to > index).map(word => word.word);
      if (!hit.length) continue;
      const x = Math.min(...hit.map(word => word.bbox.x0)), y = Math.min(...hit.map(word => word.bbox.y0));
      const width = Math.max(...hit.map(word => word.bbox.x1)) - x, height = Math.max(...hit.map(word => word.bbox.y1)) - y;
      matches.push({ bounds: { x, y, width, height }, x: x + Math.floor(width / 2), y: y + Math.floor(height / 2),
        confidence: hit.reduce((sum, word) => sum + word.confidence, 0) / hit.length });
    }
    return matches;
  });
}

export async function recognizeShortcutImage(value: unknown, text: string | undefined, selected: Language[], signal?: AbortSignal) {
  const result = value as (Frame & { capture?: Frame }) | undefined;
  const frame = result?.capture ?? result;
  if (frame?.mimeType !== "image/png" || typeof frame.data !== "string" || frame.data.length > 16 * 1024 ** 2) throw Error("The earlier step must return a PNG screenshot.");
  const image = Buffer.from(frame.data, "base64");
  if (image.length < 33 || image.readUInt32BE(16) * image.readUInt32BE(20) > 8_500_000) throw Error("OCR screenshot exceeds the pixel budget.");
  if (active >= 2) throw Error("OCR is busy. Keep the current run receipt and retry explicitly.");
  active++;
  let directory: string | undefined;
  const staged: string[] = [];
  try {
    const { createWorker } = requireShortcutRuntime("tesseract.js") as typeof import("tesseract.js");
    directory = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-ocr-"));
    for (const code of selected) {
      const model = path.join(directory, `${code}.traineddata.gz`);
      staged.push(model);
      await fs.copyFile(languagePath(code), model);
    }
    signal?.throwIfAborted();
    const worker = await createWorker(selected, 1, { cacheMethod: "none", langPath: directory, errorHandler() {} });
    let abort: (() => void) | undefined;
    try {
      signal?.throwIfAborted();
      const read = worker.recognize(image, {}, { blocks: true });
      const cancelled = new Promise<never>((_resolve, reject) => {
        if (signal) { abort = () => reject(signal.reason); signal.addEventListener("abort", abort, { once: true }); }
      });
      const { data } = await Promise.race([read, cancelled]);
      const lines = data.blocks?.flatMap(block => block.paragraphs.flatMap(paragraph => paragraph.lines.map(line => line.words))) ?? [];
      const hits = text ? findText(lines, text) : [];
      const candidate = hits[0];
      return { state: !text ? "recognized" : hits.length === 1 ? "matched" : hits.length > 1 ? "ambiguous" : "not-matched",
        text: data.text.trim().slice(0, 16_000), ...(hits.length === 1 && candidate), hits: hits.slice(0, 32), source: frame.source };
    } finally {
      if (abort) signal?.removeEventListener("abort", abort);
      await worker.terminate();
    }
  } finally {
    await Promise.allSettled(staged.map(file => fs.unlink(file)));
    if (directory) await fs.rmdir(directory).catch(() => {});
    active--;
  }
}
