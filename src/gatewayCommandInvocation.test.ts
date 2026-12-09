import assert from "node:assert/strict";
import test from "node:test";
import { deliveryReplayAttemptArgument, parseDeliveryReplayAttemptArgument, resolveGatewayCommandInvocation } from "./gatewayCommandInvocation.js";

test("gateway command invocation recognizes every one-shot entry", () => {
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--system-event-stdin"]), "system-event-stdin");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--wearable-health-alert-stdin"]), "wearable-health-alert-stdin");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--delivery-replay=attempt-one"]), "delivery-replay");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--delivery-replay-message=message-one"]), "delivery-replay");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--manual-trigger=heartbeat"]), "manual-trigger");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--plan-feedback-message=feedback-one"]), "local-agent-message");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--role-panel-message=panel-one"]), "local-agent-message");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--speech-message=speech-one"]), "speech-message");
  assert.equal(resolveGatewayCommandInvocation(["node", "index", "--direct-agent-envelope=%7B%7D"]), "direct-agent-envelope");
});

test("gateway command invocation preserves the existing command precedence", () => {
  assert.equal(resolveGatewayCommandInvocation([
    "--direct-agent-envelope=%7B%7D",
    "--speech-message=speech-one",
    "--manual-trigger=manual-one",
    "--wearable-health-alert-stdin"
  ]), "wearable-health-alert-stdin");
  assert.equal(resolveGatewayCommandInvocation([
    "--role-panel-message=panel-one",
    "--plan-feedback-message=feedback-one"
  ]), "local-agent-message");
});

test("Manager replay batches reach the Gateway as individual attempt IDs in the requested order", () => {
  const attemptIds = ["attempt-one", "attempt-two", "attempt-three"];
  const argument = deliveryReplayAttemptArgument(attemptIds);

  assert.equal(resolveGatewayCommandInvocation([argument]), "delivery-replay");
  assert.deepEqual(parseDeliveryReplayAttemptArgument(argument), attemptIds);
});

test("Gateway replay keeps direct CLI IDs opaque and rejects malformed lists", () => {
  assert.deepEqual(parseDeliveryReplayAttemptArgument("--delivery-replay=attempt-one"), ["attempt-one"]);
  assert.deepEqual(parseDeliveryReplayAttemptArgument("--delivery-replay=literal%2Ccomma"), ["literal,comma"]);
  assert.throws(() => parseDeliveryReplayAttemptArgument("--delivery-replay=attempt-one,%not-encoded"), URIError);
  assert.throws(() => parseDeliveryReplayAttemptArgument("--delivery-replay=attempt-one,,attempt-three"), /must not be empty/);
});

test("auxiliary arguments alone continue into the resident Gateway", () => {
  assert.equal(resolveGatewayCommandInvocation([
    "node",
    "index",
    "--delivery-replay-mode=merge",
    "--manual-message=hello",
    "--speech-gateway=route-one"
  ]), "gateway-main");
  assert.equal(resolveGatewayCommandInvocation(["node", "index"]), "gateway-main");
});
