import assert from "node:assert/strict";
import test from "node:test";
import { runningWaterPaths, waterSurfaceAt } from "./workbenchRunningWater";

const layers = ["rear", "front"] as const;

test("the front crest travels across the card instead of rocking in place", () => {
  const timeStep = .55;
  const sample = (x: number, time: number) => waterSurfaceAt(x, 100, time, "front");
  const errorAtShift = (shift: number) => {
    let error = 0;
    for (let x = 40; x <= 230; x += 2) error += (sample(x, timeStep) - sample(x - shift, 0)) ** 2;
    return error;
  };
  assert.ok(errorAtShift(26) < .4 * errorAtShift(0));
  assert.ok(errorAtShift(26) < .4 * errorAtShift(-26));
});

test("the running surface cannot match its earlier shape by translating it", () => {
  const locations = Array.from({ length: 81 }, (_, index) => index * 2.5);
  const center = (points: number[]) => {
    const mean = points.reduce((sum, value) => sum + value, 0) / points.length;
    return points.map(point => point - mean);
  };
  for (const layer of layers) {
    const later = center(locations.map(x => waterSurfaceAt(x, 76, 1.37, layer)));
    let best = Infinity;
    for (let shift = -160; shift <= 160; shift += .5) {
      const earlier = center(locations.map(x => waterSurfaceAt(x + shift, 76, 0, layer)));
      const error = later.reduce((sum, point, index) => sum + (point - earlier[index]!) ** 2, 0);
      best = Math.min(best, Math.sqrt(error / later.length));
    }
    assert.ok(best > .6, `${layer} kept an almost fixed outline after translation`);
  }
});

test("both layers fit a running card and extend the fill below the success transition", () => {
  for (const height of [50, 76, 214]) {
    for (const layer of layers) {
      const start = runningWaterPaths(206, height, 0, layer);
      assert.match(start.edge, /^M0 \d+\.\d+C/);
      assert.ok(start.fill.startsWith(start.edge));
      assert.ok(start.fill.endsWith(`V${(2 * height).toFixed(1)}H0Z`));
      assert.notEqual(start.edge, runningWaterPaths(206, height, 1, layer).edge);
      for (let x = 0; x <= 206; x += 4) {
        const y = waterSurfaceAt(x, height, 1, layer);
        assert.ok(y > 0 && y < .85 * height);
      }
    }
  }
});
