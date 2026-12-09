import { SYSTEM_EVENT_STDIN_FLAG } from "./shared/systemEventIngress.js";

export const DELIVERY_REPLAY_ATTEMPTS_FLAG = "--delivery-replay=";

export function deliveryReplayAttemptArgument(attemptIds: readonly string[]): string {
  return `${DELIVERY_REPLAY_ATTEMPTS_FLAG}${attemptIds.map(attemptId => encodeURIComponent(attemptId)).join(",")}`;
}

export function parseDeliveryReplayAttemptArgument(argument: string): string[] {
  return argument.slice(DELIVERY_REPLAY_ATTEMPTS_FLAG.length).split(",").map((encodedId) => {
    const attemptId = decodeURIComponent(encodedId).trim();
    if (!attemptId) throw new Error("Delivery replay attempt IDs must not be empty.");
    return attemptId;
  });
}

export type GatewayCommandInvocation =
  | "system-event-stdin"
  | "wearable-health-alert-stdin"
  | "delivery-replay"
  | "manual-trigger"
  | "local-agent-message"
  | "speech-message"
  | "direct-agent-envelope"
  | "gateway-main";

export function resolveGatewayCommandInvocation(argv: readonly string[]): GatewayCommandInvocation {
  if (argv.includes(SYSTEM_EVENT_STDIN_FLAG)) return "system-event-stdin";
  if (argv.includes("--wearable-health-alert-stdin")) return "wearable-health-alert-stdin";
  if (argv.some((arg) => arg.startsWith(DELIVERY_REPLAY_ATTEMPTS_FLAG) || arg.startsWith("--delivery-replay-message="))) {
    return "delivery-replay";
  }
  if (argv.some((arg) => arg.startsWith("--manual-trigger="))) return "manual-trigger";
  if (argv.some((arg) => arg.startsWith("--plan-feedback-message=") || arg.startsWith("--role-panel-message="))) {
    return "local-agent-message";
  }
  if (argv.some((arg) => arg.startsWith("--speech-message="))) return "speech-message";
  if (argv.some((arg) => arg.startsWith("--direct-agent-envelope="))) return "direct-agent-envelope";
  return "gateway-main";
}
