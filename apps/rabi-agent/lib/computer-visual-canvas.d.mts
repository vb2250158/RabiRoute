import type { VisualCanvasDocument } from "../../../packages/assistant-runtime/src/visual-canvas.js";

export { visualCanvasDocumentSchema } from "../../../packages/assistant-runtime/src/visual-canvas.js";

export function resolveComputerCanvas(input: unknown): {
  document: VisualCanvasDocument;
  image: { mimeType: "image/svg+xml"; data: string; width: 960; height: 540 };
};
