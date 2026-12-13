import type { AgentEndMachine } from '../../../../ribiwebgui/src/agentAdapters/agentEndDirectory';
import type { AgentEndSetupRead } from '../../../../ribiwebgui/src/agentAdapters/agentEndSetup';

/** Recheck only the local host's last verified rows. A setup response cannot add a new adapter. */
export function applyLocalSetupReadback(host: AgentEndMachine, setup: AgentEndSetupRead): AgentEndMachine {
  if (!host.local || host.ownerDeviceId || host.kind !== 'host') return host;
  const agents = host.status === 'online' && setup.status === 'ready' && setup.hasPresence
    ? host.agents.filter(agent => setup.installed.has(agent.provider)) : [];
  return { ...host, agents, setup };
}
