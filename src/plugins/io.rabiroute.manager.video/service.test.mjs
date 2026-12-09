import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { VideoService } from "./service.mjs";
import { validateCommand, buildWorkflow } from "./workflow.mjs";
import { generateCliImage } from "./cliImageGeneration.mjs";
const catalog = JSON.parse(await fs.readFile(new URL("./catalog.json", import.meta.url), "utf8"));
const command = { model: catalog.models[0].id, prompt: "A paper boat floating on a pond.", width: 512, height: 512, frames: 22, seed: 1 };
async function fixture(t) {
  const stateRoot = await fs.mkdtemp(path.join(os.tmpdir(), "rabi-video-test-"));
  let stopped = 0;
  const runtime = { stateRoot, alive: () => true, stop: async () => { stopped++; } };
  const service = new VideoService(runtime, catalog, () => {});
  await service.initialize(); service.online = true; service.frameAdaptationAvailable = true; service.pump = () => {};
  t.after(async () => { await service.close(); await fs.rm(stateRoot, { recursive: true, force: true }); });
  return { service, runtime, stopped: () => stopped };
}

test("Video recovery reads records concurrently within a bounded window", async t => {
  const { service, runtime } = await fixture(t);
  const directory = path.join(runtime.stateRoot, "jobs");
  const jobs = Array.from({ length: 12 }, () => ({
    id: randomUUID(), model: command.model, status: "failed", createdAt: new Date().toISOString(),
  }));
  await Promise.all(jobs.map(job => fs.writeFile(path.join(directory, job.id + ".json"), JSON.stringify(job))));
  const read = fs.readFile.bind(fs);
  let active = 0, peak = 0;
  t.mock.method(fs, "readFile", async (file, options) => {
    if (typeof file !== "string" || path.dirname(file) !== directory) return read(file, options);
    peak = Math.max(peak, ++active);
    try {
      await new Promise(resolve => setImmediate(resolve));
      return await read(file, options);
    } finally { active--; }
  });
  await service.initialize();
  assert.ok(peak > 1 && peak <= 4, `unexpected recovery read concurrency ${peak}`);
  assert.equal(service.jobs.size, jobs.length);
});
test("invalid dimensions, frame counts, unknown fields and disguised images are rejected", () => {
  for (const change of [{ frames: 24 }, { width: 513 }, { seed: -1 }, { workflow: {} }, { firstFrame: "aGVsbG8=" }]) assert.throws(() => validateCommand({ ...command, ...change }, catalog));
  assert.equal(validateCommand(command, catalog).frames, 22);
});
test("workflow has no sound track and keeps optional first and last frames separate", () => {
  const workflow = buildWorkflow(catalog.models[0], { ...command, id: "example" }, "first.png", "last.png");
  assert.deepEqual(workflow["8"].inputs.first_frame, ["fit_1", 0]);
  assert.equal(workflow["2"].inputs.image, "last.png");
  assert.equal(workflow["16"].inputs.audio, undefined);
});

function pngHeader(width, height) {
  const bytes = Buffer.alloc(33);
  Buffer.from("89504e470d0a1a0a0000000d49484452", "hex").copy(bytes);
  bytes.writeUInt32BE(width, 16); bytes.writeUInt32BE(height, 20);
  return bytes.toString("base64");
}

test("different portrait and landscape anchors keep original inputs and fit the same output canvas", async t => {
  const input = { ...command, firstFrame: pngHeader(612, 865), lastFrame: pngHeader(1200, 600) };
  const checked = validateCommand(input, catalog);
  assert.equal(checked.firstFrame, input.firstFrame);
  assert.equal(checked.lastFrame, input.lastFrame);
  const { service } = await fixture(t);
  const job = await service.submit(input, "fit-frames-001");
  assert.equal(job.status, "queued");
  assert.equal((await service.submit(input, "fit-frames-001")).id, job.id);
  const graph = buildWorkflow(catalog.models[0], { ...checked, id: job.id }, "first.png", "last.png");
  for (const [field, node] of [["first_frame", "1"], ["last_frame", "2"]]) {
    const fit = graph[graph[8].inputs[field][0]];
    assert.equal(fit.class_type, "ResizeAndPadImage");
    assert.deepEqual(fit.inputs, { image: [node, 0], target_width: 512, target_height: 512, padding_color: "black", interpolation: "lanczos" });
  }
});

test("oversized and degenerate frame inputs remain rejected", () => {
  for (const [width, height] of [[0, 100], [4097, 100], [100, 4097], [1, 4096]]) {
    assert.throws(() => validateCommand({ ...command, firstFrame: pngHeader(width, height) }, catalog), /像素|比例/);
  }
});

test("missing adaptation support rejects frame jobs before queueing but preserves text jobs", async t => {
  const { service } = await fixture(t);
  service.frameAdaptationAvailable = false;
  await assert.rejects(service.submit({ ...command, firstFrame: pngHeader(612, 865) }, "fit-unavailable"), /ResizeAndPadImage/);
  assert.equal(service.jobs.size, 0);
  assert.equal((await service.submit(command, "text-still-works")).status, "queued");
});

test("CLI sources use the existing image job and idempotency without starting ComfyUI", async t => {
  const { service, runtime, stopped } = await fixture(t);
  const threadId = "12345678-1234-4234-8234-123456789abc";
  const png = Buffer.from(pngHeader(512, 512), "base64");
  let launches = 0;
  service.online = false;
  service.cli = {
    async imageModel(id) { return ["cli:codex:default", "cli:workbuddy:sample-image"].includes(id); },
    async resolveImage(id) { return { provider: id.split(":")[1], argv: [], env: {}, codexHome: runtime.stateRoot }; },
  };
  runtime.launchWorkbenchProcess = ({ cwd, stdin }, output) => {
    launches++;
    assert.match(stdin, /A paper boat/);
    const settled = (async () => {
      const isCodex = stdin.includes("built-in image generation");
      const dir = isCodex ? path.join(runtime.stateRoot, "generated_images", threadId) : path.join(cwd, "generated-images");
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(path.join(dir, "generated.png"), png);
      if (isCodex) {
        output("stdout", '{"type":"thread.started",');
        output("stdout", `"thread_id":"${threadId}"}\n`);
      }
      return { exitCode: 0 };
    })();
    return { settled, cancel: async () => {} };
  };
  const keys = ["workbuddy-image-1", "codex-image-1"];
  const access = { assert() {}, beforeMutation() {}, cliImageAllowed: true };
  for (const [index, model] of ["cli:workbuddy:sample-image", "cli:codex:default"].entries()) {
    const input = { model, prompt: command.prompt, width: 512, height: 512 };
    await assert.rejects(service.submit(input, keys[index]), error => error.status === 403);
    const result = await service.submit(input, keys[index], index ? undefined : access, index ? { cliImageAllowed: true } : {});
    assert.equal(result.mediaKind, "image");
    assert.equal((await service.submit(input, keys[index], access)).id, result.id);
    await assert.rejects(service.submit(input, keys[index] + "-remote", access, { deviceId: "peer", computeOnly: true }), /不能转给/);
  }
  await service.runQueue();
  assert.equal(launches, 2);
  assert.equal(stopped(), 0);
  const recovered = new VideoService(runtime, catalog, () => {});
  await recovered.initialize();
  for (const job of recovered.jobs.values()) {
    assert.equal(job.status, "succeeded");
    assert.equal(recovered.view(job).imageUrl, `/api/video/jobs/${job.id}/image`);
    assert.deepEqual(await fs.readFile(await recovered.outputPath(job)), png);
  }
  assert.equal(recovered.jobs.size, 2);
});

test("CLI image import rejects multiple files and links outside the job", async t => {
  const { runtime } = await fixture(t);
  const png = Buffer.from(pngHeader(512,512),"base64");
  const external = path.join(runtime.stateRoot, "other-job");
  await fs.mkdir(external);
  await fs.writeFile(path.join(external, "other.png"), png);
  for (const kind of ["directory-link", "file-link", "two-files"]) await t.test(kind, async () => {
    runtime.launchWorkbenchProcess = ({ cwd }) => ({ cancel: async () => {}, settled: (async () => {
      const dir = path.join(cwd, "generated-images");
      if (kind === "directory-link") await fs.symlink(external, dir, process.platform === "win32" ? "junction" : "dir");
      else {
        await fs.mkdir(dir);
        if (kind === "file-link") await fs.link(path.join(external,"other.png"), path.join(dir,"result.png"));
        else await Promise.all(["first.png","second.png"].map(file => fs.writeFile(path.join(dir,file), png)));
      }
      return { exitCode: 0 };
    })() });
    const cli = { resolveImage: async () => ({ provider: "workbuddy", argv: [], env: {} }) };
    const job = { id: kind, model: "cli:workbuddy:sample-image", width: 512, height: 512, prompt: "fixture" };
    await assert.rejects(generateCliImage(runtime, cli, job, new AbortController().signal), /单张 PNG/);
    assert.deepEqual(await fs.readFile(path.join(external,"other.png")), png);
  });
});
test("same key replays one job, changed command conflicts, and replay survives restart", async t => {
  const { service, runtime } = await fixture(t);
  const first = await service.submit(command, "test-key-123");
  assert.equal((await service.submit(command, "test-key-123")).id, first.id);
  await assert.rejects(service.submit({ ...command, seed: 2 }, "test-key-123"), /不同参数/);
  const recovered = new VideoService(runtime, catalog, () => {});
  await recovered.initialize();
  const replay = await recovered.submit(command, "test-key-123");
  assert.equal(replay.id, first.id); assert.equal(replay.status, "interrupted");
});
test("queue cancellation is durable; a running task cannot be cancelled or stopped", async t => {
  const { service, runtime } = await fixture(t);
  const job = await service.submit(command, "cancel-key-123");
  await service.cancel(job.id);
  const stored = JSON.parse(await fs.readFile(path.join(runtime.stateRoot, "jobs", `${job.id}.json`), "utf8"));
  assert.equal(stored.status, "cancelled");
  service.jobs.get(job.id).status = "running";
  await assert.rejects(service.cancel(job.id), /只能取消/);
  await assert.rejects(service.stop(), /仍有生成任务/);
});
test("queue bounds reject excess jobs without creating records", async t => {
  const { service } = await fixture(t);
  for (let index = 0; index < 8; index++) await service.submit(command, `bounded-key-${index}`);
  await assert.rejects(service.submit(command, "bounded-key-extra"), /队列已满/);
  assert.equal(service.jobs.size, 8);
});
test("a lost provider result stops owned runtime and interrupts waiting jobs", async t => {
  const { service, stopped } = await fixture(t);
  const first = await service.submit(command, "failure-key-one");
  const second = await service.submit(command, "failure-key-two");
  service.generate = async () => { throw new Error("lost response"); };
  await service.runQueue();
  assert.equal(service.jobs.get(first.id).status, "failed");
  assert.equal(service.jobs.get(second.id).status, "interrupted");
  assert.equal(stopped(), 1);
});
test("only a returned, owned MP4 is marked generated and exposed by opaque ID", async t => {
  const { service, runtime } = await fixture(t);
  const job = await service.submit(command, "success-key-one");
  await fs.mkdir(path.join(runtime.stateRoot, "provider-output"), { recursive: true });
  await fs.writeFile(path.join(runtime.stateRoot, "provider-output", `${job.id}.mp4`), Buffer.from("000000186674797069736F6D00000000", "hex"));
  service.generate = async () => ({ outputs: { "17": { images: [{ type: "output", filename: `${job.id}.mp4`, subfolder: "" }] } } });
  await service.runQueue();
  const result = service.view(service.jobs.get(job.id));
  assert.equal(result.status, "succeeded"); assert.equal(result.output, undefined);
  assert.equal(result.videoUrl, `/api/video/jobs/${job.id}/video`);
  service.jobs.get(job.id).output.subfolder = "../..";
  await assert.rejects(service.outputPath(service.jobs.get(job.id)), /超出/);
});

test("image commands reject video-only fields and oversize output", () => {
  const input={model:"z-image-turbo",prompt:"paper boat",width:1024,height:1024,seed:1};
  assert.equal(validateCommand(input,catalog).frames,undefined);
  for(const change of [{frames:22},{references:[]},{width:4096},{height:1025}]) assert.throws(()=>validateCommand({...input,...change},catalog));
});
test("PNG image jobs persist in the shared queue and expose only an image result", async t => {
  const {service,runtime}=await fixture(t);
  const job=await service.submit({model:"z-image-turbo",prompt:"paper boat",width:512,height:512,seed:1},"image-success-key");
  await fs.mkdir(path.join(runtime.stateRoot,"provider-output"),{recursive:true});
  await fs.writeFile(path.join(runtime.stateRoot,"provider-output",`${job.id}.png`),Buffer.from("89504e470d0a1a0a0000000d49484452","hex"));
  service.generate=async()=>({outputs:{"10":{images:[{type:"output",filename:`${job.id}.png`,subfolder:""}]}}});
  await service.runQueue();
  const view=service.view(service.jobs.get(job.id));
  assert.equal(view.status,"succeeded"); assert.equal(view.videoUrl,undefined);
  assert.equal(view.imageUrl,`/api/video/jobs/${job.id}/image`);
  assert.equal(view.mediaKind,"image");
});
