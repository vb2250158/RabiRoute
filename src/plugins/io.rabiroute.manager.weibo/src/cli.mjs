import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

const packageName = "@weibo-ai/weibo-cli";

function launchFile(filename, platform) {
  try {
    const extension = path.extname(filename).toLowerCase();
    if (!path.isAbsolute(filename) || !fs.statSync(filename).isFile()) return null;
    if ([".cjs", ".mjs", ".js"].includes(extension)) return { executable: process.execPath, prefix: [filename] };
    if (platform === "win32" && extension !== ".exe") return null;
    if (platform !== "win32") fs.accessSync(filename, fs.constants.X_OK);
    return { executable: filename, prefix: [] };
  } catch {
    return null;
  }
}

function npmShimTarget(directory, platform) {
  const packageRoot = path.join(directory, ...(platform === "win32" ? ["node_modules"] : ["..", "lib", "node_modules"]), packageName);
  try {
    const metadata = JSON.parse(fs.readFileSync(path.join(packageRoot, "package.json"), "utf8"));
    const entry = typeof metadata.bin === "string" ? metadata.bin : metadata.bin?.weibo ?? metadata.bin?.["weibo-cli"];
    if (metadata.name !== packageName || typeof entry !== "string") return null;
    const filename = path.resolve(packageRoot, entry);
    if (!filename.startsWith(path.resolve(packageRoot) + path.sep)) return null;
    return launchFile(filename, platform);
  } catch {
    return null;
  }
}

export function locateWeiboCli(env = process.env, platform = process.platform) {
  const configured = env.RABI_WEIBO_CLI_PATH?.trim();
  if (configured) return launchFile(configured, platform);
  const directories = (env.PATH ?? env.Path ?? "").split(path.delimiter)
    .map(directory => directory.trim().replace(/^"|"$/g, ""))
    .filter(directory => directory && path.isAbsolute(directory));
  for (const directory of directories) {
    const names = platform === "win32" ? ["weibo.exe", "weibo-cli.exe"] : ["weibo", "weibo-cli"];
    for (const name of names) {
      const direct = launchFile(path.join(directory, name), platform);
      if (direct) return direct;
    }
    const npm = npmShimTarget(directory, platform);
    if (npm) return npm;
  }
  return null;
}

export function runWeiboCli(launcher, args, timeoutMs = 20_000) {
  return new Promise(resolve => {
    execFile(launcher.executable, [...launcher.prefix, ...args], {
      // The official CLI disables TLS verification in development mode.
      env: { ...process.env, NODE_ENV: "production" },
      shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer: 2 * 1024 * 1024, encoding: "utf8"
    }, (error, stdout) => resolve({
      outcome: error ? (error.killed || error.signal || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER" ? "unknown" : "failed") : "completed",
      stdout: error ? "" : stdout
    }));
  });
}

export function nativeWeiboPayload(stdout) {
  const result = JSON.parse(stdout.replace(/^\uFEFF/, ""));
  // 0.9.10 prints the native result directly. An outcome envelope is only
  // printed when execution status changes how the result should be interpreted.
  if (!result || typeof result !== "object" || Array.isArray(result) || result.outcome
      || result.error || result.error_code || result.success === false || result.ok === false) {
    throw new Error("Invalid or unsuccessful Weibo CLI result.");
  }
  const payload = result.data ?? result;
  if (!payload || typeof payload !== "object" || Array.isArray(payload) || payload.error || payload.error_code) {
    throw new Error("Invalid or unsuccessful Weibo API payload.");
  }
  return payload;
}
