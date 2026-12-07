import { stripVTControlCharacters } from "node:util";
import { existsSync } from "node:fs";
import path from "node:path";
import type { WorkbenchTextModelInvocation, WorkbenchTextModelOperations } from "@rabiroute/plugin-sdk";
import { cliExecutable } from "./acp.js";
import { createModelCatalogCache } from "./modelCatalogCache.js";
import { acpProcessEnvironment } from "./windowsProxy.js";

function findExecutable() {
  const configured = cliExecutable();
  if (path.isAbsolute(configured)) return configured;
  const basename = process.platform === "win32" ? "agy.exe" : "agy";
  const executable = (process.env.PATH ?? "").split(path.delimiter)
    .filter(directory => path.isAbsolute(directory)).map(directory => path.join(directory, basename)).find(existsSync);
  if (!executable) throw new Error("找不到本机 agy 可执行文件。");
  return executable;
}

export function createWorkbenchTextOperations(catalog: ReturnType<typeof createModelCatalogCache>): WorkbenchTextModelOperations {
  const list: WorkbenchTextModelOperations["workbench.text.v1.catalog"] = async ({ refresh }, invocation) => {
    const current = await catalog.read(refresh ? "refresh" : "cached", invocation?.signal);
    return current.catalogState === "refreshing" ? catalog.read("wait", invocation?.signal) : current;
  };
  return {
    "workbench.text.v1.catalog": list,
    async "workbench.text.v1.run"({ model, text }, invocation) {
      if (typeof invocation?.execute !== "function") throw new Error("工作台未提供 CLI 进程租约。");
      const execute = invocation.execute as WorkbenchTextModelInvocation["execute"];
      const current = await list({ refresh: false }, invocation);
      if (!current.models.some(row => row.id === model))
        throw new Error(current.refreshError ?? "所选模型或推理档位已不在 Antigravity CLI 清单中。");

      const signal = invocation.signal ?? new AbortController().signal;
      const env = await acpProcessEnvironment(Object.fromEntries(Object.entries(process.env).filter(([key]) =>
        /^(PATH|PATHEXT|SYSTEMROOT|WINDIR|COMSPEC|TEMP|TMP|TMPDIR|USERPROFILE|HOME|HOMEDRIVE|HOMEPATH|APPDATA|LOCALAPPDATA|HTTPS?_PROXY|NO_PROXY|GEMINI_API_KEY)$/i.test(key))), signal);
      const settings = {
        toolPermission: "strict", allowNonWorkspaceAccess: false, useG1Credits: false,
        permissions: { allow: [], ask: [], deny: ["command(*)", "read_file(*)", "write_file(*)", "read_url(*)", "mcp(*)"] }
      };
      let initialized = false;
      let result: { status?: string; response?: string; error?: string } | undefined;
      const receipt = await execute({
        executable: findExecutable(), env,
        argv: ["--input-format", "stream-json", "--output-format", "stream-json", "--disable-slash-commands",
          "--print-timeout", "110s", "--model", model, "--settings", JSON.stringify(settings)],
        stdin: JSON.stringify({ event: "user", message: { content: text } }) + "\n",
      }, line => {
        if (!line.trim()) return;
        const event = JSON.parse(stripVTControlCharacters(line));
        if (event?.event === "init") {
          if (event.init?.permission_mode !== "strict") throw new Error("Antigravity CLI 未确认严格工具权限。");
          initialized = true;
        }
        if (event?.event === "result") {
          if (result) throw new Error("Antigravity CLI 返回了多个完成结果。");
          result = event.result;
        }
      });
      if (receipt.exitCode === 0 && initialized && result?.status === "SUCCESS" && typeof result.response === "string") return { text: result.response };
      if (/authenticat|\b401\b/i.test(result?.error ?? "")) throw new Error("Antigravity CLI 需要在官方客户端登录。");
      if (/rate.limit|resource.exhausted|\b429\b/i.test(result?.error ?? "")) throw new Error("Antigravity CLI 当前模型限流。");
      throw new Error("Antigravity CLI 未返回完整的模型结果。");
    },
  };
}
