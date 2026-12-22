import type { AgentAdapterManifest } from '@shared/agentAdapterCapabilities';

/** A handoff or a gateway receipt cannot confirm execution in the original app. */
export function stateReportingScope(manifest: AgentAdapterManifest & { agentStateReporting?: boolean }) {
  if (manifest.agentStateReporting !== true) return 'none';
  if (manifest.transport?.protocol === 'manual') return 'handoff';
  if (manifest.transport?.protocol === 'http' && manifest.transport.mode === 'session-gateway'
    && manifest.capabilities.sessionOperations?.observeDelivery === true) return 'delivery';
  return 'live';
}

/** Only offer a local draft when the original app owns submission. */
export function hasManualChat(manifest: AgentAdapterManifest) {
  const services = manifest.capabilities?.agentServices;
  return manifest.transport?.protocol === 'manual' && manifest.transport.mode === 'open-or-copy'
    && services?.listSessions === true && services.readMessageHistory === true && !services.sendMessages;
}
