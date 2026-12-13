import { constants } from 'node:fs';
import { access, lstat, open, realpath } from 'node:fs/promises';
import path from 'node:path';
import { copilotSessionHome } from '../copilotSessions.js';

type McpState = 'ready' | 'missing' | 'failed' | 'unsupported';
const limit = 1024 * 1024;

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function copilotMcpTargets(packageRoot: string) {
  return { node: path.join(packageRoot, process.platform === 'win32' ? 'node.exe' : 'node'),
    script: path.join(packageRoot, 'apps', 'rabi-mcp', 'knowledge-mcp.mjs') };
}

export async function verifyCopilotMcpTargets(packageRoot: string) {
  if (!path.isAbsolute(packageRoot) || /^[\\/]{2}/.test(packageRoot)) throw new Error('Invalid package root');
  const targets = copilotMcpTargets(packageRoot);
  for (const target of [targets.node, targets.script]) {
    const file = await lstat(target);
    if (!file.isFile() || !file.size || path.relative(target, await realpath(target)) !== '') throw new Error('Invalid MCP runtime');
    await access(target, target === targets.node ? constants.X_OK : constants.R_OK);
  }
  return targets;
}

// This is the user-level registration, not an assertion about a running process,
// project overrides, tool approval, or the contents of any particular session.
async function inspectRegistration(value: unknown, packageRoot: string): Promise<McpState> {
  if (!record(value) || !record(value.mcpServers)) return 'failed';
  if (!Object.hasOwn(value.mcpServers, 'rabi')) return 'missing';
  const entry = value.mcpServers.rabi;
  if (!record(entry)) return 'failed';
  if (entry.type === 'http' || entry.type === 'sse') return 'unsupported';
  if (entry.type !== undefined && entry.type !== 'local' && entry.type !== 'stdio') return 'failed';
  if (!Array.isArray(entry.args) || entry.args.length !== 1 || typeof entry.args[0] !== 'string'
    || typeof entry.command !== 'string' || !path.isAbsolute(packageRoot)) return 'failed';
  const { node, script } = copilotMcpTargets(packageRoot);
  // Never stat or run a path from the configuration. A matching server name or
  // _rabiManaged marker does not identify the current installation.
  if (!path.isAbsolute(entry.args[0]) || path.relative(script, entry.args[0]) !== ''
    || !path.isAbsolute(entry.command) || path.relative(node, entry.command) !== '') return 'failed';
  if (entry.tools !== undefined && (!Array.isArray(entry.tools) || !entry.tools.every(tool => typeof tool === 'string'))) return 'failed';
  await verifyCopilotMcpTargets(packageRoot);
  return 'ready';
}

export async function verifiedCopilotHome(home: string) {
  if (!path.isAbsolute(home) || /^[\\/]{2}/.test(home) || (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(home))
    || path.dirname(path.resolve(home)) === path.resolve(home)) throw new Error('Invalid Copilot home');
  const directory = await lstat(home).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!directory) return undefined;
  if (!directory.isDirectory() || path.relative(home, await realpath(home)) !== '') throw new Error('Indirect Copilot home');
  return directory;
}

async function readUserConfig(home: string, signal?: AbortSignal) {
  if (!await verifiedCopilotHome(home)) return undefined;
  const filename = path.join(home, 'mcp-config.json');
  const before = await lstat(filename).catch((error: NodeJS.ErrnoException) => {
    if (error.code !== 'ENOENT') throw error;
  });
  if (!before) return undefined;
  if (!before.isFile() || before.nlink !== 1 || before.size > limit) throw new Error('Invalid MCP file');
  signal?.throwIfAborted();
  const handle = await open(filename, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
  try {
    const opened = await handle.stat();
    if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > limit || opened.nlink !== 1) throw new Error('Changed MCP file');
    const bytes = Buffer.alloc(opened.size + 1);
    let used = 0;
    while (used < bytes.length) {
      signal?.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, used, bytes.length - used, used);
      if (!bytesRead) break;
      used += bytesRead;
    }
    const after = await lstat(filename);
    if (used !== opened.size || after.dev !== opened.dev || after.ino !== opened.ino || after.mtimeMs !== opened.mtimeMs
      || after.ctimeMs !== opened.ctimeMs || after.size !== opened.size) throw new Error('Unstable MCP file');
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, used));
  } finally {
    await handle.close();
  }
}

/** Only emit the state. Do not read login settings, expand variables or contact a server. */
export async function inspectCopilotMcp(packageRoot: string, signal?: AbortSignal, home = copilotSessionHome()) {
  signal?.throwIfAborted();
  try {
    const source = await readUserConfig(home, signal);
    const state = source === undefined ? 'missing' : await inspectRegistration(JSON.parse(source), packageRoot);
    signal?.throwIfAborted();
    return { mcp: { state } };
  } catch (error) {
    signal?.throwIfAborted();
    const code = (error as NodeJS.ErrnoException).code;
    return { mcp: { state: 'failed', ...(code === 'EACCES' || code === 'EPERM' ? { reason: 'access_denied' } : {}) } };
  }
}
