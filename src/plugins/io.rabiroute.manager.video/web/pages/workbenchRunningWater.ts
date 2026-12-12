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

function waterSurfaceSampler(height: number, seconds: number, layer: WaterLayer) {
  const profile = profiles[layer];
  const scale = Math.min(1, height / 84);
  const distance = traveledDistance(seconds, layer);
  const swellDistance = 19 * seconds;
  const rippleDistance = profile.rippleSpeed * seconds;
  const tide = 2 * Math.sin(TAU * seconds / 7.8);
  const level = height * profile.level;
  return (x: number) => {
    const crest = TAU * (x - distance) / profile.length;
    const swell = Math.cos(crest) + .22 * Math.cos(2 * crest + .65);
    // The surge and shorter ripples overtake one another so the crest gains and loses height.
    const envelope = .74 + .26 * Math.cos(TAU * (x - swellDistance + profile.offset) / 243);
    const ripple = Math.sin(TAU * (x - rippleDistance + profile.offset) / profile.rippleLength);
    return level - scale * (profile.amplitude * envelope * swell + 2.4 * ripple + tide);
  };
}

export function waterSurfaceAt(x: number, height: number, seconds: number, layer: WaterLayer) {
  return waterSurfaceSampler(height, seconds, layer)(x);
}

export function createRunningWaterPaths(width: number, height: number, layer: WaterLayer) {
  // The two extra samples outside the card keep the cubic tangents continuous at its edges.
  const segments = Math.ceil(width / 8);
  const step = width / segments;
  const at = (value: number) => value.toFixed(1);
  const coordinates = Array.from({ length: segments }, (_, offset) => {
    const index = offset + 1;
    return { fromX: at((index - 2 / 3) * step), toX: at((index - 1 / 3) * step), endX: at(index * step) };
  });
  const points = new Float64Array(segments + 3);
  const curves = new Array<string>(segments + 1);
  const bottom = at(2 * height);
  const length = profiles[layer].length;
  return (seconds: number) => {
    const sample = waterSurfaceSampler(height, seconds, layer);
    for (let index = 0; index < points.length; index++) points[index] = sample((index - 1) * step);
    curves[0] = `M0 ${at(points[1]!)}`;
    for (let index = 1; index <= segments; index++) {
      const { fromX, toX, endX } = coordinates[index - 1]!;
      const from = points[index]!, to = points[index + 1]!;
      const tangentFrom = (to - points[index - 1]!) / 6;
      const tangentTo = (points[index + 2]! - from) / 6;
      curves[index] = `C${fromX} ${at(from + tangentFrom)} ${toX} ${at(to - tangentTo)} ${endX} ${at(to)}`;
    }
    const edge = curves.join("");
    // The midpoint of the repeating gradient sits over the traveling crest.
    const crestHighlightOffset = traveledDistance(seconds, layer) % length - length / 2;
    return { edge, fill: `${edge}V${bottom}H0Z`, crestHighlightOffset };
  };
}

export function runningWaterPaths(width: number, height: number, seconds: number, layer: WaterLayer) {
  return createRunningWaterPaths(width, height, layer)(seconds);
}
