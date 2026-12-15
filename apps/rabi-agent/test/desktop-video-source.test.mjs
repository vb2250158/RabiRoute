import { test } from "node:test";
import assert from "node:assert/strict";
import { desktopFeedback, desktopMediaGeometry, nativePictures, sameSubnetOffer, videoBudget } from "../lib/desktop-video-source.mjs";
import { desktopEncoderCommands } from "../lib/desktop-video.mjs";

const bounds = { x: 0, y: 0, width: 1920, height: 1080 };
const capture = { rawBounds: bounds, width: 1920, height: 1080 };
const primary = { primary: true, nativeBounds: bounds, displayId: "screen2" };
const other = { primary: false, nativeBounds: { ...bounds, x: -1920 }, displayId: "screen1" };
const screens = { displays: [other, primary] };

test("the selected monitor must match both the full native rectangle and its ID", () => {
  const geometry = (displayId, rawBounds = bounds) => desktopMediaGeometry({
    scope: displayId ? "display" : "virtual", displayId
  }, { ...capture, rawBounds }, screens);
  const commands = props => desktopEncoderCommands({ ...props, port: 12345, fps: 60 });
  const main = geometry(primary.displayId);
  assert.equal(main.display, "screen2");
  assert.ok(commands(main)[0].some(value => value.startsWith("ddagrab=")));
  const secondary = geometry(other.displayId, other.nativeBounds);
  assert.equal(secondary.display, "screen1");
  assert.ok(commands(secondary).every(args => args.includes("gdigrab")));
  for (const spec of [geometry(other.displayId), geometry(primary.displayId, { ...bounds, y: 1 }),
    geometry(undefined, { ...bounds, x: -1920, width: 3840 }), geometry(undefined)]) {
    assert.equal(spec.display, undefined);
    assert.equal(spec.primary, false);
  }
  const single = desktopMediaGeometry({ scope: "virtual" }, capture, { displays: [primary] });
  assert.equal(single.display, primary.displayId);
  assert.equal(single.singleDisplay, true);
});

test("host-only gathering is opt-in and needs matching private UDP candidates", () => {
  const interfaces = () => ({ wlan: [{ internal: false, family: "IPv4", address: "192.168.32.10", netmask: "255.255.240.0" }] });
  const offer = "a=x-rabi-lan:1\r\na=candidate:abc 1 UDP 1812 192.168.44.7 41523 typ host\r\n";
  assert.ok(sameSubnetOffer(offer, interfaces));
  for (const invalid of [offer.split("\r\n")[1], offer.replace("44", "48"), offer.replace(" UDP ", " TCP "),
    offer.replace("host", "srflx"), offer.replace("192.168.44.7", "example.local"), offer.replace("44.7", "44.277")]) {
    assert.equal(sameSubnetOffer(invalid, interfaces), false);
  }
});

test("display limit, burst suppression, congestion reduction and conservative recovery", () => {
  let tick = 0;
  const changes = [];
  const control = desktopFeedback({ ...capture, fps: 144,
    apply: (...event) => changes.push(event), now: () => tick });
  const report = (loss = 0, ms = 8, jitter = 3) => {
    tick += 1000;
    control.report({ fractionLost: Math.round(loss * 256), jitter: jitter * 90 }, ms / 1000);
  };
  control.display(60);
  const budget = videoBudget(1920, 1080, 60);
  assert.equal(control.kbps, budget.initial);
  report();
  report(.02);
  report();
  assert.equal(control.kbps, budget.initial);
  report(.02);
  report(.02);
  assert.ok(control.kbps < budget.initial);
  const cut = control.kbps;
  report(0, 150);
  assert.ok(control.kbps < cut);
  for (let i = 0; i < 12; ++i) report(.15);
  assert.equal(control.kbps, budget.floor);
  assert.equal(changes.at(-1)[1], 24);
  control.recover();
  const count = changes.length;
  control.recover(true);
  assert.equal(changes.length, count);
  assert.equal(changes.at(-1)[2], true);
  for (let i = 0; i < 3; ++i) report();
  assert.equal(control.kbps, budget.floor);
  for (let i = 0; i < 80; ++i) report();
  assert.equal(control.kbps, budget.ceiling);
  assert.equal(changes.at(-1)[1], 60);
  assert.ok(changes.every(([, rate]) => rate <= 60));
});

test("low user targets never increase when a stream adapts", () => {
  for (const fps of [5, 10, 15, 24, 30]) {
    const control = desktopFeedback({ ...capture, fps,
      apply: (kbps, rate) => { assert.ok(kbps >= 500); assert.ok(rate <= fps); } });
    control.display(240);
    control.report({ fractionLost: 50, jitter: 0 }, .01);
    control.recover();
  }
});

function record(nals, pts, rate = 60) {
  const data = Buffer.concat(nals.flatMap(nal => [Buffer.from([0, 0, 0, 1]), Buffer.from(nal)]));
  const head = Buffer.alloc(12);
  head.writeUInt32LE(data.byteLength);
  head.writeUInt32LE(pts, 4);
  head.writeUInt32LE(rate, 8);
  return Buffer.concat([head, data]);
}
test("native Annex B records are bounded and fragmented into a contiguous H.264 picture with a final marker", () => {
  const packets = [], rates = [];
  const read = nativePictures(packet => {
    packets.push(packet);
    return !!(packet[1] & 128);
  }, rate => rates.push(rate));
  const idr = Buffer.concat([Buffer.from([0x65]), Buffer.alloc(2800, 7)]);
  assert.equal(read(record([idr], 0)), false, "no decodable parameter sets yet");
  const frame = record([[0x09, 0x10], [0x67, 0x42], [0x68, 1], idr], 123);
  for (const byte of frame.subarray(0, 24)) assert.equal(read(Buffer.of(byte)), false);
  assert.equal(read(frame.subarray(24)), true);
  assert.equal(packets.length, 5);
  assert.deepEqual(packets.map(p => p[12] & 31), [7, 8, 28, 28, 28]);
  assert.deepEqual(packets.slice(2).map(p => p[13]), [0x85, 5, 0x45]);
  assert.deepEqual(Buffer.concat(packets.slice(2).map(p => p.subarray(14))), idr.subarray(1));
  assert.ok(packets.every(p => p.length <= 1150 && p.readUInt32BE(4) === packets[0].readUInt32BE(4)));
  assert.deepEqual(packets.map(p => p[1]), [96, 96, 96, 96, 224]);
  assert.equal(read(Buffer.concat([record([[0x61, 2]], 1623), record([idr], 3123)])), true);
  assert.deepEqual(packets.slice(5, 8).map(p => p[12] & 31), [1, 7, 8]);
  for (let i = 1; i < packets.length; ++i)
    assert.equal(packets[i].readUInt16BE(2), (packets[i - 1].readUInt16BE(2) + 1) & 65535);
  assert.equal((packets[5].readUInt32BE(4) - packets[0].readUInt32BE(4)) >>> 0, 1500);
  assert.deepEqual(rates, [60]);
  assert.throws(() => read(Buffer.alloc(12, 255)), /Invalid desktop picture/);
});
