import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { lstat, mkdir, mkdtemp, readFile, rename, rmdir, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const sourceName = "CodexDesktopRepairLauncher.cs";
const entryName = "windows-desktop-repair.mjs";

async function digest(file: string): Promise<string> {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(file, { highWaterMark: 2 * 1024 * 1024 })) hash.update(chunk);
  return hash.digest("hex");
}

export type CodexDesktopRepairInstallation = Readonly<{ directory: string; launcher: string; revision: string }>;

/** Build the approved repair alongside the original Store package. */
type RepairInput = {
  stateDirectory: string; pluginDirectory: string; runtime: string; original: string; backendDigest: string;
};

export async function planWindowsDesktopRepair(options: RepairInput) {
  if (process.platform !== "win32" || ![options.stateDirectory, options.pluginDirectory, options.runtime, options.original].every(value => path.isAbsolute(value))) {
    throw new Error("Codex Desktop repair requires verified Windows installation paths.");
  }
  const [nativeSource, entry] = await Promise.all([
    readFile(path.join(options.pluginDirectory, "assets", "windows", sourceName)),
    readFile(path.join(options.pluginDirectory, "workers", entryName))
  ]);
  const originalDigest = options.backendDigest.toLowerCase();
  const config = JSON.stringify({ runtime: options.runtime, entry: entryName, original: options.original });
  const revision = createHash("sha256").update(originalDigest).update(nativeSource).update(entry).update(config).digest("hex");
  const directory = path.join(options.stateDirectory, `repair-${revision}`);
  return { directory, revision, nativeSource, entry, config };
}

export async function installWindowsDesktopRepair(options: RepairInput,
  validateCurrent: () => void | Promise<void>, approvedDirectory?: string): Promise<CodexDesktopRepairInstallation> {
  const [plan, digestNow] = await Promise.all([planWindowsDesktopRepair(options), digest(options.original)]);
  if (digestNow !== options.backendDigest.toLowerCase()) throw new Error("The approved Codex App Server file changed.");
  const { directory, revision, nativeSource, entry, config } = plan;
  if (approvedDirectory && directory !== approvedDirectory) throw new Error("The approved Codex repair files changed.");
  const launcher = path.join(directory, "codex.exe");
  const install = { directory, launcher, revision };
  const exec = (file: string, args: string[]) => run(file, args, { windowsHide: true, timeout: 30_000, maxBuffer: 64 * 1024 });
  async function validateCandidate(root: string) {
    const info = await lstat(root);
    if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Invalid Codex repair installation directory.");
    const manifest = JSON.parse(await readFile(path.join(root, "repair.json"), "utf8")) as { revision: string; launcher: string };
    const [actualConfig, actualEntry, actualLauncher] = await Promise.all([
      readFile(path.join(root, "launcher.json"), "utf8"), readFile(path.join(root, entryName)), digest(path.join(root, "codex.exe"))
    ]);
    if (manifest.revision !== revision || actualConfig !== config || !actualEntry.equals(entry) || manifest.launcher !== actualLauncher) {
      throw new Error("The installed Codex repair does not match the approved candidate.");
    }
  }

  await validateCurrent();
  try {
    await validateCandidate(directory);
    return install;
  } catch (error) {
    if (!(error instanceof Error) || (error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }

  await mkdir(options.stateDirectory, { recursive: true });
  const staged = await mkdtemp(path.join(options.stateDirectory, "candidate-"));
  const stagedLauncher = path.join(staged, "codex.exe");
  let promoted = false;
  try {
    await Promise.all([
      writeFile(path.join(staged, sourceName), nativeSource, { flag: "wx" }),
      writeFile(path.join(staged, entryName), entry, { flag: "wx" }),
      writeFile(path.join(staged, "launcher.json"), config, { flag: "wx" })
    ]);
    const compiler = path.join(process.env.SystemRoot ?? "C:\\Windows", "Microsoft.NET", "Framework64", "v4.0.30319", "csc.exe");
    await exec(compiler, ["/nologo", "/optimize+", "/target:exe", "/r:System.Web.Extensions.dll", `/out:${stagedLauncher}`, path.join(staged, sourceName)]);
    await writeFile(path.join(staged, "repair.json"), JSON.stringify({ revision, launcher: await digest(stagedLauncher) }), { flag: "wx" });
    await validateCandidate(staged);
    const pristine = (await exec(options.original, ["--version"])).stdout.trim();
    const repaired = (await exec(stagedLauncher, ["--version"])).stdout.trim();
    if (!pristine || pristine !== repaired) throw new Error("The repair launcher did not preserve the original Codex version command.");
    await validateCurrent();
    await rename(staged, directory);
    promoted = true;
    return install;
  } finally {
    if (!promoted) {
      for (const name of [sourceName, entryName, "launcher.json", "codex.exe", "repair.json"]) {
        await unlink(path.join(staged, name)).catch(error => { if (error.code !== "ENOENT") throw error; });
      }
      await rmdir(staged);
    }
  }
}
