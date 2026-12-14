import { execFile } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import Ajv from "ajv";
import { demoExportRequest } from "./interactive-protocol.mjs";

const exec = promisify(execFile);
const validate = new Ajv({ strict: false }).compile(demoExportRequest);
const formats = {
  mp4: ["video/mp4", "-c:v", "libx264", "-preset", "veryfast", "-crf", "18", "-pix_fmt", "yuv420p", "-movflags", "+faststart"],
  webp: ["image/webp", "-c:v", "libwebp_anim", "-quality", "84", "-loop", "0"],
  gif: ["image/gif", "-loop", "0"]
};

export function planDemo(input, source, policy) {
  if (!validate(input)) throw new Error("Invalid recording.export " + validate.errors[0].instancePath + " " + validate.errors[0].message);
  const { fileIndex = 0, fromMs = 0, speed = 1, format, timeline = [] } = input;
  const file = source?.files?.[fileIndex];
  if (source?.state !== "completed" || !file || !["video/mp4", "video/x-matroska"].includes(file.mimeType)) {
    throw new Error("Select a completed video from recording.status files.");
  }
  const remaining = file.endedAt - file.startedAt - fromMs;
  const durationMs = input.durationMs ?? remaining;
  const outputMs = Math.round(durationMs / speed);
  const fps = input.fps ?? Math.min(source.fps || 30, format === "mp4" ? 30 : 15);
  const maxWidth = input.maxWidth ?? (format === "mp4" ? 1280 : 800);
  if (!Number.isSafeInteger(outputMs) || durationMs > remaining || outputMs < 100 ||
      outputMs > policy.maxDurationMinutes * 60000 || outputMs * fps > 1000 * (format === "mp4" ? 18000 : 900)) {
    throw new Error("Select a shorter video range or reduce output fps (maximum 900 animated image frames or 18000 MP4 frames).");
  }
  const occupied = new Map();
  for (const item of [...timeline].sort((a,b) => a.atMs - b.atMs)) {
    const end = item.atMs + item.durationMs;
    if (end > outputMs) throw new Error("A timeline cue exceeds the output duration.");
    if (item.type === "highlight") {
      if (!item.width || !item.height || item.x + item.width > 1 || item.y + item.height > 1) throw new Error("Highlight must fit the frame.");
    } else {
      if (item.atMs < (occupied.get(item.type) || 0)) throw new Error("Overlapping " + item.type + " cues.");
      occupied.set(item.type, end);
    }
  }
  return { file, fromMs, durationMs, speed, outputMs, fps, maxWidth, timeline, format };
}

function stamp(ms) {
  const n = Math.round(ms / 10);
  const pad = x => String(x).padStart(2, "0");
  return Math.floor(n / 360000) + ":" + pad(Math.floor(n / 6000) % 60) + ":" + pad(Math.floor(n / 100) % 60) + "." + pad(n % 100);
}

// Render source-anchored shapes before the camera and captions afterwards.
function overlays(plan, w, h) {
  const unit = Math.max(0.5, Math.min(w / 960, h / 540));
  const px = n => Math.round(n * unit);
  const header = [
    "[Script Info]", "ScriptType: v4.00+", "PlayResX: " + w, "PlayResY: " + h, "ScaledBorderAndShadow: yes",
    "[V4+ Styles]",
    "Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding",
    "Style: Default,Microsoft YaHei," + px(30) + ",&H00FFFFFF,&H00FFFFFF,&H4015100A,&H6015100A,0,0,0,0,100,100,0,0,3," + px(6) + ",0,2,20,20," + px(30) + ",1",
    "[Events]", "Format: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text"
  ].join("\n");
  const marks = [], subtitles = [];
  for (const cue of plan.timeline) {
    const { atMs, durationMs, type } = cue;
    const x = Math.round(w * cue.x), y = Math.round(h * cue.y);
    const end = atMs + durationMs;
    function add(lines, layer, start, content) {
      lines.push("Dialogue: " + layer + "," + stamp(start) + "," + stamp(end) + ",Default,,0,0,0,," + content);
    }
    if (type === "caption") {
      const text = cue.text.replace(/[\u0000-\u001f]+/g, " ").replace(/\\/g, "＼").replace(/{/g, "｛").replace(/}/g, "｝");
      add(subtitles, 0, atMs, "{\\fad(90,90)}" + text);
    } else if (type === "highlight") {
      const a = Math.round(cue.width * w), b = Math.round(cue.height * h);
      const path = "m 0 0 l " + a + " 0 " + a + " " + b + " 0 " + b;
      const edge = Math.max(1, px(3));
      const inner = " m " + edge + " " + edge + " l " + edge + " " + (b-edge) + " " + (a-edge) + " " + (b-edge) + " " + (a-edge) + " " + edge;
      add(marks, 0, atMs, "{\\an7\\pos(" + x + "," + y + ")\\p1\\bord0\\c&H58E7FF&\\fad(100,100)}" + path + (Math.min(a,b) > edge*2 ? inner : ""));
    } else if (type === "cursor") {
      const ripple = cue.click ? Math.min(420, Math.floor(durationMs / 2)) : 0;
      const move = [Math.round(cue.fromX*w), Math.round(cue.fromY*h), x, y, 0, durationMs-ripple];
      const scale = px(100);
      add(marks, 2, atMs, "{\\an7\\move(" + move.join(",") + ")\\p1\\bord0\\fscx" + scale + "\\fscy" + scale + "\\c&H161619&}m 0 0 l 1 29 8 23 13 34 21 30 16 20 26 20");
      add(marks, 3, atMs, "{\\an7\\move(" + move.join(",") + ")\\p1\\bord0\\fscx" + scale + "\\fscy" + scale + "\\c&HFFFFFF&}m 3 6 l 4 23 9 18 14 30 17 28 12 17 19 17");
      if (ripple) {
        const circle = "m 20 0 b 31 0 40 9 40 20 40 31 31 40 20 40 9 40 0 31 0 20 0 9 9 0 20 0";
        add(marks, 1, end-ripple, "{\\an5\\pos(" + x + "," + y + ")\\p1\\bord0\\c&H58E7FF&\\alpha&H50&\\fscx20\\fscy20\\t(\\fscx" + px(160) + "\\fscy" + px(160) + "\\alpha&HFF&)}" + circle);
      }
    }
  }
  return { header, marks, subtitles };
}

function camera(plan, w, h) {
  const axes = { z: [], x: [], y: [] };
  for (const cue of plan.timeline.filter(item => item.type === "focus")) {
    const start = cue.atMs * plan.fps / 1000, end = (cue.atMs + cue.durationMs) * plan.fps / 1000;
    const ease = Math.min((end-start)/2, 0.36*plan.fps);
    const interval = "between(on," + start + "," + end + ")";
    axes.z.push(interval + "*" + (cue.zoom-1) + "*(1-cos(PI*clip(min(on-" + start + "," + end + "-on)/" + ease + ",0,1)))/2");
    for (const axis of ["x","y"]) axes[axis].push(interval + "*" + cue[axis]);
  }
  if (!axes.z.length) return [];
  const offset = (axis, size) => "clip(" + size + "*(" + axes[axis].join("+") + "-0.5/zoom),0," + size + "*(1-1/zoom))";
  return ["scale=iw*2:ih*2", "zoompan=z='1+" + axes.z.join("+") + "':x='" + offset("x","iw") +
    "':y='" + offset("y","ih") + "':d=1:s=" + w + "x" + h + ":fps=" + plan.fps];
}

export async function renderDemo(executable, input, output, plan, limit, signal) {
  const cwd = path.dirname(output);
  const options = { cwd, windowsHide: true, signal, timeout: 300000 };
  const source = ["-hide_banner", "-nostdin", "-n", "-ss", String(plan.fromMs / 1000), "-t", String(plan.durationMs / 1000),
    "-protocol_whitelist", "file", "-f", plan.file.mimeType === "video/mp4" ? "mov" : "matroska", "-i", input, "-an"];
  // The node bundles FFmpeg only. Read the first decoded frame dimensions without requiring ffprobe.
  const probe = await exec(executable, [...source, "-vf", "showinfo", "-frames:v", "1", "-f", "null", "-"], options);
  const size = /Parsed_showinfo[^\n]*\bs:(\d+)x(\d+)/.exec(probe.stderr);
  if (!size) throw new Error("No decodable frame in the selected range.");
  const ratio = Math.min(1, plan.maxWidth / Number(size[1]), 1920 / Number(size[2]));
  const [w,h] = size.slice(1).map(value => Math.max(2, 2 * Math.floor(Number(value)*ratio/2)));
  if (plan.format === "webp" && w*h*plan.fps*plan.outputMs/1000 > 260000000) {
    throw new Error("Reduce WebP width, duration or fps to stay within the animation memory budget.");
  }
  const { header, marks, subtitles } = overlays(plan,w,h);
  const filters = ["setpts=(PTS-STARTPTS)/" + plan.speed, "fps=" + plan.fps, "scale=" + w + ":" + h, "setsar=1"];
  const temporary = [];
  async function layer(name, lines) {
    if (!lines.length) return;
    const filename = path.join(cwd, name);
    await fs.writeFile(filename, [header, ...lines, ""].join("\n"), { flag: "wx" });
    temporary.push(filename);
    filters.push("ass=" + name);
  }
  try {
    await layer("marks.ass", marks);
    filters.push(...camera(plan,w,h));
    await layer("captions.ass", subtitles);
    if (plan.format === "gif") filters.push("split[a][b];[a]palettegen=stats_mode=single[p];[b][p]paletteuse=new=1:dither=bayer");
    const [mimeType, ...encoder] = formats[plan.format];
    const { stdout } = await exec(executable, ["-loglevel", "error", "-progress", "pipe:1", ...source,
      "-filter_complex", filters.join(","), "-fs", String(limit), ...encoder, output], options);
    if (!/^frame=[1-9]\d*/m.test(stdout)) throw new Error("No frames were exported.");
    return mimeType;
  } finally {
    await Promise.all(temporary.map(filename => fs.unlink(filename)));
  }
}
