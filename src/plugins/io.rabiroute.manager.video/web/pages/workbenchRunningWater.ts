type WaterLayer = "rear" | "front";

const TAU = 2 * Math.PI;
const profiles = {
  rear: { level: .61, length: 146, speed: 32, offset: 42, amplitude: 6.1, rippleLength: 67, rippleSpeed: 43 },
  front: { level: .71, length: 118, speed: 47, offset: 4, amplitude: 9.5, rippleLength: 51, rippleSpeed: 66 },
};

export const frontWaterWavelength = profiles.front.length;

function traveledDistance(seconds: number, layer: WaterLayer) {
  const { offset, speed } = profiles[layer];
  return offset + speed * seconds;
}

export function waterSurfaceAt(x: number, height: number, seconds: number, layer: WaterLayer) {
  const profile = profiles[layer];
  const scale = Math.min(1, height / 84);
  const crest = TAU * (x - traveledDistance(seconds, layer)) / profile.length;
  const swell = Math.cos(crest) + .22 * Math.cos(2 * crest + .65);
  // The surge and shorter ripples overtake one another so the crest gains and loses height.
  const envelope = .74 + .26 * Math.cos(TAU * (x - 19 * seconds + profile.offset) / 243);
  const ripple = Math.sin(TAU * (x - profile.rippleSpeed * seconds + profile.offset) / profile.rippleLength);
  const tide = 2 * Math.sin(TAU * seconds / 7.8);
  return height * profile.level - scale * (profile.amplitude * envelope * swell + 2.4 * ripple + tide);
}

export function runningWaterPaths(width: number, height: number, seconds: number, layer: WaterLayer) {
  // The two extra samples outside the card keep the cubic tangents continuous at its edges.
  const segments = Math.ceil(width / 8);
  const step = width / segments;
  const points = Array.from({ length: segments + 3 }, (_, index) =>
    waterSurfaceAt((index - 1) * step, height, seconds, layer));
  const at = (value: number) => value.toFixed(1);
  const curves = [`M0 ${at(points[1]!)}`];
  for (let index = 1; index <= segments; index++) {
    const from = points[index]!, to = points[index + 1]!;
    const tangentFrom = (to - points[index - 1]!) / 6;
    const tangentTo = (points[index + 2]! - from) / 6;
    curves.push(`C${at((index - 2 / 3) * step)} ${at(from + tangentFrom)} ${at((index - 1 / 3) * step)} ${at(to - tangentTo)} ${at(index * step)} ${at(to)}`);
  }
  const edge = curves.join("");
  // Keep the fill below the card when success raises the visible surface above it.
  const length = profiles[layer].length;
  // The repeating edge gradient is brightest at its midpoint, directly over the traveling crest.
  const crestHighlightOffset = traveledDistance(seconds, layer) % length - length / 2;
  return { edge, fill: `${edge}V${at(2 * height)}H0Z`, crestHighlightOffset };
}
