import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { readThemeTokens } from "../android/scripts/generate-mobile-theme.mjs";

const project = path.dirname(fileURLToPath(import.meta.url));
const palettes = Object.fromEntries(["light", "dark"].map(mode => [
  mode,
  readThemeTokens(fs.readFileSync(path.join(project, "../../../ribiwebgui/src/themes", mode, "tokens.css"), "utf8")),
]));
const names = {
  MobileAccent: "accent-strong",
  MobileCanvas: "canvas",
  MobileSurface: "surface",
  MobileHeading: "heading",
  MobileText: "text",
  MobileMuted: "muted",
  MobileBorder: "border",
  MobileInput: "input",
};

function color(hex) {
  if (!hex) throw new Error("Missing shared mobile color");
  const component = offset => (parseInt(hex.slice(offset, offset + 2), 16) / 255).toFixed(6);
  return {
    "color-space": "srgb",
    components: { red: component(1), green: component(3), blue: component(5), alpha: "1.000000" },
  };
}

for (const [name, token] of Object.entries(names)) {
  const destination = path.join(project, "RabiLinkPhone", "Assets.xcassets", name + ".colorset");
  const content = {
    colors: [
      { idiom: "universal", color: color(palettes.light[token]) },
      { idiom: "universal", appearances: [{ appearance: "luminosity", value: "dark" }], color: color(palettes.dark[token]) },
    ],
    info: { author: "xcode", version: 1 },
  };
  fs.mkdirSync(destination, { recursive: true });
  fs.writeFileSync(path.join(destination, "Contents.json"), JSON.stringify(content, null, 2) + "\n");
}
