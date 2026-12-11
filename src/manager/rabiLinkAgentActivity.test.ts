import assert from "node:assert/strict";
import test from "node:test";
import { RabiLinkAgentActivity } from "./rabiLinkAgentActivity.js";

test("Route activity follows its native turn and ignores duplicate and late events", () => {
  const events: string[][] = [];
  const activity = new RabiLinkAgentActivity((route, status) => events.push([route, status]));
  const old = { agentType: "dsh", sessionId: "native-session", turnId: "1", scope: "local" };
  const current = { ...old, turnId: "2" };
  activity.start("route", "bot", old);
  activity.start("route", "bot", current);
  activity.stop(old, () => "bot");
  activity.start("route", "bot", old);
  activity.stop({ ...current, scope: "remote" }, () => "bot");
  assert.deepEqual(events, [["route", "working"]]);
  assert.equal(activity.session("route", "bot"), "native-session");
  activity.stop(current, () => "bot");
  activity.stop(current, () => "bot");
  activity.start("route", "bot", current);
  assert.deepEqual(events, [["route", "working"], ["route", "idle"]]);
  assert.equal(activity.session("route", "replacement"), undefined);
});
