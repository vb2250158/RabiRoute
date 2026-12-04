export type TunnelTransport = "lan" | "p2p" | "relay";
export type ComputerCaptureTransport = TunnelTransport | "local" | "agent-websocket";
export const COMPUTER_CAPTURE_TRANSPORT_HEADER = "x-rabiroute-computer-capture-transport";
export const LAN_AGENT_DESKTOP_VIDEO_OPERATION = "manager.lan-agent.computer.desktop-video";
export const DEVICE_DESKTOP_VIDEO_OPERATION = "manager.device-control.desktop-video";
export const COMPUTER_PEER_SOURCE_HEADER = "x-rabiroute-computer-peer-source";
export const COMPUTER_WEBGUI_HEADER = "x-rabilink-computer-webgui";
export const COMPUTER_PEER_INTENT_HEADER = "x-rabiroute-computer-peer-intent";
/** One priority for persistent peers and capability-scoped browser shares. */
export const PEER_TRANSPORT_PRIORITY: readonly TunnelTransport[] = ["lan", "p2p", "relay"];
export type PeerConnectionStatus = {
  deviceId: string; name: string; online: boolean; supported: boolean; trusted: boolean;
  personaSupported?: boolean;
  state: "idle" | "connecting" | "connected" | "failed" | "offline";
  transport: TunnelTransport | null; latencyMs: number | null; measuredAt: number | null;
  error?: string;
};
export type SpeechServerDirectory = { selectedDeviceId: string; peers: PeerConnectionStatus[] };
