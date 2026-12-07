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
      timeout: 32_000, signal, maxBuffer: 128 * 1024 });
    const models = parseAntigravityModels(stdout);
    return { ...antigravityCatalogInfo, installed: true, ready: models.length > 0, models,
      ...(models.length ? {} : { refreshError: "CLI 未返回可识别的模型清单。" }) };
  } catch (error) {
    signal.throwIfAborted();
    const failure = error as NodeJS.ErrnoException & { killed?: boolean; stderr?: string };
    const installed = failure.code !== "ENOENT";
    const diagnostic = failure.stderr || "";
    const refreshError = !installed ? "找不到 agy 可执行文件。"
      : failure.killed ? "读取 agy 模型清单超时。"
      : /\b(?:401|unauthenticated|authentication required)\b/i.test(diagnostic) ? "Antigravity CLI 登录已失效或尚未登录。"
      : /\b(?:403|permission denied)\b/i.test(diagnostic) ? "Antigravity CLI 无权读取当前账号的模型清单。"
      : /\b(?:429|resource exhausted)\b/i.test(diagnostic) ? "Antigravity CLI 读取模型清单时受到限流。"
      : /(?:connection refused|no such host|proxyconnect|TLS handshake|i\/o timeout)/i.test(diagnostic) ? "Antigravity CLI 连接模型服务失败。"
      : typeof failure.code === "number" ? `agy models 退出码 ${failure.code}。` : "agy models 未能完成。";
    return { ...antigravityCatalogInfo, installed, ready: false, models: [], refreshError };
  }
}
