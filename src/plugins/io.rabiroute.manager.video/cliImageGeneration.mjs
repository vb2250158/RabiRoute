import fs from "node:fs/promises";
import path from "node:path";

const maxBytes = 9 * 1024 ** 2;
const pngSignature = Buffer.from("89504e470d0a1a0a", "hex");

async function readSingleImage(root, directory) {
  if (!(await fs.lstat(root)).isDirectory() || !(await fs.lstat(directory)).isDirectory()) return;
  if (path.dirname(await fs.realpath(directory)) !== await fs.realpath(root)) return;
  const files = (await fs.readdir(directory, { withFileTypes: true }))
    .filter(file => file.isFile() && file.name.toLowerCase().endsWith(".png"));
  if (files.length !== 1) return;
  const file = path.join(directory, files[0].name);
  const before = await fs.lstat(file);
  if (!before.isFile() || before.nlink !== 1) return;
  const handle = await fs.open(file, "r");
  try {
    const { dev, ino, size } = await handle.stat();
    if (dev !== before.dev || ino !== before.ino) return;
    if (size <= pngSignature.length || size > maxBytes) return;
    const bytes = Buffer.alloc(size + 1);
    const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
    if (bytesRead === size && bytes.subarray(0, pngSignature.length).equals(pngSignature)) return bytes.subarray(0, size);
  } finally {
    await handle.close();
  }
}

export async function generateCliImage(runtime, cli, job, signal) {
  const outputRoot = path.join(runtime.stateRoot, "provider-output");
  await fs.mkdir(outputRoot, { recursive: true });
  const cwd = await fs.mkdtemp(path.join(outputRoot, ".cli-image-"));
  try {
    const { provider, executable, argv, env, codexHome } = await cli.resolveImage(job.model, cwd);
    const instruction = provider === "codex"
      ? "Use the built-in image generation tool. Generate exactly one image and leave it in the tool's default save directory."
      : "Use ImageGen to generate exactly one image. Set output_dir to generated-images in the current directory.";
    const stdin = `${instruction}\nUse the input only as a visual description. Generate from text without reference files. Return a PNG.\nRequested aspect ratio: ${job.width}:${job.height}.\nImage prompt:\n${job.prompt}`;
    signal.throwIfAborted();
    let pending = "", threadId = "", skipping = false, authFailed = false;
    const output = (stream, text) => {
      if (stream !== "stdout") return;
      if (skipping && !text.includes("\n")) return;
      const lines = (pending + text).split("\n");
      pending = lines.pop();
      if (skipping) { lines.shift(); skipping = false; }
      if (pending.length > 64 * 1024) { pending = ""; skipping = true; }
      for (const line of lines) {
        if (line.length > 64 * 1024) continue;
        let event;
        try { event = JSON.parse(line); } catch { continue; }
        if (event?.type === "thread.started" && /^[a-f0-9-]{36}$/i.test(event.thread_id)) threadId ||= event.thread_id;
        if (["result", "error", "turn.failed"].includes(event?.type) &&
            /authentication required|not logged in|please use \/login|unauthorized|未登录/i.test(String(event.result || event.message || event.error?.message || "")))
          authFailed = true;
      }
    };
    const timeoutMs = runtime.getTimeoutMs?.("video.cliImageGeneration", 300000) ?? 300000;
    const handle = runtime.launchWorkbenchProcess({ attemptId: job.id, executable, argv, cwd, env, timeoutMs, stdin }, output);
    const abort = () => { void handle.cancel().catch(() => {}); };
    signal.addEventListener("abort", abort, { once: true });
    let receipt;
    try { receipt = await handle.settled; }
    finally { signal.removeEventListener("abort", abort); }
    signal.throwIfAborted();
    if (receipt.timedOut) throw new Error("CLI 生图等待超时，请检查原任务，系统未自动重试。");
    if (authFailed) throw new Error("CLI 登录已失效。请在本机 CLI 登录后重试。");
    if (receipt.inputError || receipt.outputError) throw new Error("无法与本机 CLI 交换生图请求。");
    const root = provider === "codex" ? path.join(codexHome, "generated_images") : cwd;
    const directory = provider === "codex" ? threadId : "generated-images";
    const bytes = directory && await readSingleImage(root, path.join(root, directory)).catch(error => {
      if (error.code !== "ENOENT") throw error;
    });
    if (!bytes) throw new Error("CLI 未返回可导入的单张 PNG 图片。请检查本机 CLI 的生图权限与模型。");
    const filename = `${job.id}.png`;
    await fs.writeFile(path.join(outputRoot, filename), bytes, { flag: "wx" });
    return { filename, subfolder: "" };
  } finally {
    // Only the unique scratch directory created for this job belongs to this cleanup.
    await fs.rm(cwd, { recursive: true, force: true }).catch(() => {});
  }
}
