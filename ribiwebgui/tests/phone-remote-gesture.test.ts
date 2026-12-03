import assert from "node:assert/strict";
import test from "node:test";
import { phoneRemoteGesture } from "../../src/plugins/io.rabiroute.manager.core/web/computer/phoneScreenFeedback";

test("phone remote gestures retain the captured frame coordinates on a scaled preview", () => {
  const bounds = { left: 100, top: 50, width: 200, height: 400 };
  const frame = { width: 1080, height: 2160 };
  const start = { x: 150, y: 150 };
  assert.deepEqual(phoneRemoteGesture(start, { x: 151, y: 151 }, bounds, frame, 125), { type: "click", x: 270, y: 540 });
  assert.deepEqual(phoneRemoteGesture(start, start, bounds, frame, 1600), { type: "longPress", x: 270, y: 540, durationMs: 1200 });
  assert.deepEqual(phoneRemoteGesture(start, { x: 400, y: 25 }, bounds, frame, 20),
    { type: "swipe", x: 270, y: 540, endX: 1079, endY: 0, durationMs: 100 });
  assert.equal(phoneRemoteGesture(start, start, bounds, { width: 0, height: 2160 }, 200), undefined);
});
