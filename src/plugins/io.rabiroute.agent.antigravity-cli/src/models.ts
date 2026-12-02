import { execFile } from "node:child_process";
import os from "node:os";
import { promisify, stripVTControlCharacters } from "node:util";
import { cliDownload, cliExecutable } from "./acp.js";
import { acpProcessEnvironment } from "./windowsProxy.js";

const exec = promisify(execFile);
export const antigravityCatalogInfo = { id: "antigravityCli", label: "Antigravity CLI", installUrl: cliDownload, imageModels: [] };
export const antigravityModelIdPattern = "^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119}$";

export function parseAntigravityModels(stdout: string) {
  const models = new Map<string, { id: string; label: string }>();
  for (const line of stripVTControlCharacters(stdout).split(/\r?\n/)) {
    const match = /^([a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,119})\t([^\t]+)$/.exec(line.trim());
    if (match && match[2].trim() && !models.has(match[1])) {
      const [, id, label] = match;
      models.set(id, { id, label: label.trim().slice(0, 120) });
    }
  }
  return [...models.values()];
}

export async function inspectAntigravityModels(signal: AbortSignal) {
  const executable = cliExecutable();
  try {
    const env = await acpProcessEnvironment(process.env, signal);
    const { stdout } = await exec(executable, ["models"], { cwd: os.homedir(), env, windowsHide: true,
      timeout: 50_000, signal, maxBuffer: 128 * 1024 });
    const models = parseAntigravityModels(stdout);
    return { ...antigravityCatalogInfo, installed: true, ready: models.length > 0, models };
  } catch (error) {
    signal.throwIfAborted();
    return { ...antigravityCatalogInfo, installed: (error as NodeJS.ErrnoException).code !== "ENOENT", ready: false, models: [] };
  }
}
