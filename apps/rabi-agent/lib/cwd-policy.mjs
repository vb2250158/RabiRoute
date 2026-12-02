import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { createHash } from "node:crypto";

function comparablePath(value) {
  return process.platform === "win32" ? value.toLowerCase() : value;
}

export function resolveRealDirectory(value, label = "Rabi Agent workspace") {
  const resolved = path.resolve(String(value || ""));
  let realPath;
  try {
    realPath = fs.realpathSync.native(resolved);
  } catch (error) {
    throw new Error(`${label} does not exist or cannot be resolved: ${resolved}`, { cause: error });
  }
  const stat = fs.statSync(realPath);
  if (!stat.isDirectory()) throw new Error(`${label} is not a directory: ${realPath}`);
  return realPath;
}

export function normalizeAllowedWorkspaces(values, fallback) {
  const rawValues = Array.isArray(values) ? values : [];
  const unique = new Map();
  for (const value of [fallback, ...rawValues]) {
    const text = String(value || "").trim();
    if (!text) continue;
    const realPath = resolveRealDirectory(text, "Rabi Agent allowed workspace");
    unique.set(comparablePath(realPath), realPath);
  }
  if (!unique.size) throw new Error("Rabi Agent requires at least one allowed workspace.");
  return [...unique.values()];
}

/** Windows derives an instance-private default while retaining existing, available project grants. */
export function resolveNodeWorkspaces(config) {
  if (process.platform !== "win32") {
    const defaultWorkspace = resolveRealDirectory(config.defaultWorkspace, "Rabi Agent default workspace");
    return { defaultWorkspace, allowedWorkspaces: normalizeAllowedWorkspaces(config.allowedWorkspaces, defaultWorkspace) };
  }
  const local = process.env.LOCALAPPDATA || path.join(os.homedir(), "AppData", "Local");
  if (!path.isAbsolute(local)) throw new Error("Windows Local AppData must be an absolute path.");
  fs.mkdirSync(local, { recursive: true });
  let workspace = fs.realpathSync.native(local);
  const nodeKey = createHash("sha256").update(config.nodeId).digest("hex");
  for (const part of ["RabiRoute", "Cache", "Nodes", nodeKey, "Workspace"]) {
    workspace = path.join(workspace, part);
    fs.mkdirSync(workspace, { recursive: true });
    if (comparablePath(fs.realpathSync.native(workspace)) !== comparablePath(workspace))
      throw new Error("The node cache workspace cannot redirect outside its per-user location.");
  }
  const roots = [config.defaultWorkspace, ...(Array.isArray(config.allowedWorkspaces) ? config.allowedWorkspaces : [])];
  const validRoots = roots.filter(root => {
    if (typeof root !== "string" || !path.isAbsolute(root)) return false;
    try { return fs.statSync(root).isDirectory(); }
    catch (error) {
      if (["ENOENT", "ENOTDIR", "EACCES", "EPERM"].includes(error.code)) return false;
      throw error;
    }
  });
  return { defaultWorkspace: workspace, allowedWorkspaces: normalizeAllowedWorkspaces(validRoots, workspace) };
}

export function resolveTaskWorkspace(value, { defaultWorkspace, allowedWorkspaces }) {
  const realPath = resolveRealDirectory(value || defaultWorkspace, "Rabi Agent task workspace");
  const comparable = comparablePath(realPath);
  const allowed = allowedWorkspaces.some(root => {
    const comparableRoot = comparablePath(root);
    return comparable === comparableRoot || comparable.startsWith(`${comparableRoot}${path.sep}`);
  });
  if (!allowed) throw new Error(`Rabi Agent task workspace is outside the declared allowed workspaces: ${realPath}`);
  return realPath;
}
