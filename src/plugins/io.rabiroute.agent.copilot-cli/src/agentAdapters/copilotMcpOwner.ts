import { constants } from 'node:fs';
import { access, link, lstat, open, unlink } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { buildStdioMcpEntry, runMcpInstallation } from '@rabiroute/host-api/agentAdapters/mcpInstallationShared';
import type { AgentManagerHostPorts } from '@rabiroute/host-api/manager/agentManagerHostPorts';
import type { AgentNativeOperation } from '@rabiroute/host-api/agentAdapters/managerNativeOperations';
import { copilotSessionHome } from '../copilotSessions.js';
import { inspectCopilotMcp, verifiedCopilotHome, verifyCopilotMcpTargets } from './copilotMcpInspection.js';

type SetupHost = Pick<AgentManagerHostPorts, 'packageRoot' | 'readOnly'>;
const unavailable = () => new Error('Copilot MCP setup was not confirmed. Refresh the directory.');

/** Missing a mapping inside an existing file is not permission to modify that file. */
async function creationPlan(home: string, packageRoot: string) {
  const directory = await verifiedCopilotHome(home);
  if (!directory) return;
  const filename = path.join(home, 'mcp-config.json');
  try { await lstat(filename); return; }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  await access(home, constants.W_OK);
  const { node, script } = await verifyCopilotMcpTargets(packageRoot);
  const { command, args, _rabiManaged } = buildStdioMcpEntry(node, script);
  const rabi = { type: 'local', command, args, tools: ['*'], _rabiManaged };
  return { directory, filename, contents: JSON.stringify({ mcpServers: { rabi } }, null, 2) + '\n' };
}

type Plan = NonNullable<Awaited<ReturnType<typeof creationPlan>>>;
async function assertHome(home: string, plan: Plan) {
  const current = await verifiedCopilotHome(home);
  if (!current || current.dev !== plan.directory.dev || current.ino !== plan.directory.ino) throw unavailable();
}

// Publish a complete file with no replace semantics. No fallback to rename or
// truncation when the volume does not support exclusive link creation.
async function publish(home: string, plan: Plan, guard: () => void, verifyInstalled: () => Promise<boolean>) {
  const temporary = path.join(home, `.rabi-mcp-${randomUUID()}.tmp`);
  await assertHome(home, plan);
  guard();
  const handle = await open(temporary, 'wx', 0o600);
  const identity = await handle.stat().catch(async () => { await handle.close(); throw unavailable(); });
  async function verifyTemporary() {
    await assertHome(home, plan);
    const current = await lstat(temporary);
    if (!current.isFile() || current.dev !== identity.dev || current.ino !== identity.ino) throw unavailable();
    return current;
  }
  try {
    try {
      await handle.writeFile(plan.contents, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    if (await verifyInstalled() !== true) throw unavailable();
    const staged = await verifyTemporary();
    if (staged.nlink !== 1 || staged.size !== Buffer.byteLength(plan.contents)) throw unavailable();
    guard();
    await link(temporary, plan.filename);
  } finally {
    await verifyTemporary();
    await unlink(temporary);
  }
}

export function copilotMcpOwner(host: SetupHost, lifecycle: AbortSignal, home = copilotSessionHome()): Record<'setup.inspect' | 'setup.install', AgentNativeOperation> {
  const signalFor = (request?: AbortSignal) => request ? AbortSignal.any([lifecycle, request]) : lifecycle;
  return {
    async 'setup.inspect'(_payload, invocation) {
      const signal = signalFor(invocation?.signal);
      const result = await inspectCopilotMcp(host.packageRoot, signal, home);
      if (result.mcp.state !== 'missing' || host.readOnly()) return result;
      const plan = await creationPlan(home, host.packageRoot).catch(() => undefined);
      signal.throwIfAborted();
      return plan ? { mcp: { state: 'missing', canInstall: true } } : result;
    },
    async 'setup.install'(payload, invocation) {
      const signal = signalFor(invocation?.signal);
      const guard = () => {
        signal.throwIfAborted();
        if (host.readOnly() || !invocation?.assertCurrent) throw unavailable();
        invocation.assertCurrent();
      };
      const verify = invocation?.verifyInstalled;
      if (typeof verify !== 'function' || !Array.isArray(payload?.kinds) || Object.keys(payload).length !== 1
        || payload.kinds.length !== 1 || payload.kinds[0] !== 'mcp') throw unavailable();
      guard();
      const result = await runMcpInstallation(home, 'copilotCli', async () => {
        try {
          const plan = await creationPlan(home, host.packageRoot);
          if (!plan) throw unavailable();
          await publish(home, plan, guard, async () => (await verify()) === true);
          if ((await inspectCopilotMcp(host.packageRoot, undefined, home)).mcp.state !== 'ready') throw unavailable();
          return { changed: true, message: 'Copilot MCP registration verified.' };
        } catch { throw unavailable(); }
      });
      guard();
      return result;
    }
  };
}
