import { spawn } from "node:child_process";

function launch(command: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { detached: true, stdio: "ignore", windowsHide: true });
    child.once("error", reject);
    child.once("spawn", () => {
      child.unref();
      resolve();
    });
  });
}

export function launchMarvisApp(appId: string): Promise<void> {
  return launch("explorer.exe", [`shell:AppsFolder\\${appId}`]);
}

export function launchMarvisUrl(url: string): Promise<void> {
  const target = new URL(url).href;
  const command = process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open";
  return launch(command, [target]);
}
