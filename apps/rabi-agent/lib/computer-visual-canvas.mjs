import { paintVisualCanvas, validateVisualCanvas, visualCanvasDocumentSchema, visualCanvasSize } from "../../../packages/assistant-runtime/src/visual-canvas.js";

export { visualCanvasDocumentSchema };

const escapeXml = value => String(value)
  .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/gu, "\ufffd")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const number = value => Number(value.toFixed(4));
const point = (x, y) => number(x) + " " + number(y);

/** A Canvas2D output adapter for the shared paintVisualCanvas implementation. */
class QtCanvasImage {
  constructor() {
    this.elements = [];
    this.clips = [];
    this.stack = [];
    this.beginPath();
    this.state = {
      fillStyle: "#000000", strokeStyle: "#000000", lineWidth: 1, globalAlpha: 1,
      font: "10px sans-serif", dash: [], clip: null, transform: [1, 1, 0, 0]
    };
  }

  get fillStyle() { return this.state.fillStyle; }
  set fillStyle(value) { this.state.fillStyle = value; }
  get strokeStyle() { return this.state.strokeStyle; }
  set strokeStyle(value) { this.state.strokeStyle = value; }
  get lineWidth() { return this.state.lineWidth; }
  set lineWidth(value) { this.state.lineWidth = value; }
  get globalAlpha() { return this.state.globalAlpha; }
  set globalAlpha(value) { this.state.globalAlpha = value; }
  get font() { return this.state.font; }
  set font(value) { this.state.font = value; }

  save() { this.stack.push({ ...this.state }); }
  restore() { this.state = this.stack.pop(); }
  setLineDash(dash) { this.state.dash = dash; }
  clearRect() {} // A fresh document starts transparent.

  translate(x, y) {
    const [sx, sy, tx, ty] = this.state.transform;
    this.state.transform = [sx, sy, tx + sx * x, ty + sy * y];
  }
  scale(x, y) {
    const [sx, sy, tx, ty] = this.state.transform;
    this.state.transform = [sx * x, sy * y, tx, ty];
  }
  transformAttribute() {
    const [sx, sy, tx, ty] = this.state.transform;
    return sx === 1 && sy === 1 && tx === 0 && ty === 0
      ? "" : ' transform="matrix(' + [sx, 0, 0, sy, tx, ty].map(number).join(" ") + ')"';
  }

  beginPath() { this.path = []; }
  moveTo(x, y) { this.path.push("M" + point(x, y)); }
  lineTo(x, y) {
    if (this.path.length === 0) this.moveTo(x, y);
    else this.path.push("L" + point(x, y));
  }
  closePath() { this.path.push("Z"); }
  rect(x, y, width, height) {
    this.moveTo(x, y);
    this.lineTo(x + width, y);
    this.lineTo(x + width, y + height);
    this.lineTo(x, y + height);
    this.closePath();
  }
  arc(x, y, radius, start, end) { this.ellipse(x, y, radius, radius, 0, start, end); }
  ellipse(x, y, rx, ry, rotation, start, end) {
    if (rx < 0 || ry < 0) return;
    const project = angle => {
      const dx = rx * Math.cos(angle), dy = ry * Math.sin(angle);
      return [x + dx * Math.cos(rotation) - dy * Math.sin(rotation), y + dx * Math.sin(rotation) + dy * Math.cos(rotation)];
    };
    this.lineTo(...project(start));
    // SVG needs two segments to represent a full Canvas ellipse.
    const span = Math.min(Math.PI * 2, end - start);
    const count = Math.ceil(span / Math.PI);
    for (let step = 1; step <= count; step++) {
      this.path.push("A" + point(rx, ry) + " " + number(rotation * 180 / Math.PI) + " 0 1 " +
        point(...project(start + span * step / count)));
    }
  }
  clip() {
    const id = "clip-" + this.clips.length;
    // QSvgRenderer ignores clipPath; a white mask clips the node to the same region.
    this.clips.push('<mask id="' + id + '" maskUnits="userSpaceOnUse"><path fill="white" d="' +
      this.path.join(" ") + '"' + this.transformAttribute() + '/></mask>');
    this.state.clip = id;
  }

  draw(name, attributes, content = "") {
    let element = "<" + name + attributes + this.transformAttribute() + ' opacity="' + number(this.globalAlpha) + '"';
    element += content ? ">" + content + "</" + name + ">" : "/>";
    const previous = this.elements.at(-1);
    if (previous?.clip === this.state.clip) previous.elements.push(element);
    else this.elements.push({ clip: this.state.clip, elements: [element] });
  }
  fillRect(x, y, width, height) {
    this.draw("rect", ' x="' + number(x) + '" y="' + number(y) + '" width="' + number(width) +
      '" height="' + number(height) + '" fill="' + this.fillStyle + '"');
  }
  fill() { this.draw("path", ' d="' + this.path.join(" ") + '" fill="' + this.fillStyle + '"'); }
  stroke() {
    const dash = this.state.dash.length ? ' stroke-dasharray="' + this.state.dash.join(" ") + '"' : "";
    this.draw("path", ' d="' + this.path.join(" ") + '" fill="none" stroke="' + this.strokeStyle +
      '" stroke-width="' + number(this.lineWidth) + '"' + dash);
  }
  strokeRect(x, y, width, height) {
    const previousPath = this.path;
    this.beginPath();
    this.rect(x, y, width, height);
    this.stroke();
    this.path = previousPath;
  }

  fontSize() { return Number.parseFloat(this.font); }
  measureText(text) {
    // The SVG port lacks Canvas TextMetrics. Full-width glyphs and Latin text
    // are estimated here only for wrapping; the SVG clip bounds final pixels.
    let em = 0;
    for (const glyph of text) {
      if (/^\p{Mark}$/u.test(glyph)) continue;
      em += glyph.codePointAt(0) >= 0x2e80 ? 1 : /[ ilI.,'|]/.test(glyph) ? 0.28 : 0.68;
    }
    return { width: em * this.fontSize() };
  }
  fillText(text, x, y, maxWidth) {
    if (!text || maxWidth <= 0) return;
    const size = this.fontSize();
    const measuredWidth = this.measureText(text).width;
    const previousTransform = this.state.transform;
    if (measuredWidth > maxWidth) {
      // Canvas2D expresses fillText width independently of the node's clip.
      this.translate(x, 0);
      this.scale(maxWidth / measuredWidth, 1);
      x = 0;
    }
    this.draw("text", ' x="' + number(x) + '" y="' + number(y + size * 0.86) +
      '" fill="' + this.fillStyle + '" font-family="Microsoft YaHei UI" font-size="' + number(size) + '"',
      escapeXml(text));
    this.state.transform = previousTransform;
  }

  svg() {
    const { width, height } = visualCanvasSize;
    const body = this.elements.map(({ clip, elements }) => {
      const contents = elements.join("");
      return clip ? '<g mask="url(#' + clip + ')">' + contents + "</g>" : contents;
    }).join("");
    return '<svg xmlns="http://www.w3.org/2000/svg" width="' + width + '" height="' + height +
      '" viewBox="0 0 ' + width + " " + height + '"><defs>' + this.clips.join("") + "</defs>" + body + "</svg>";
  }
}

/** The only document read from the Agent is the shared declarative canvas. */
export function resolveComputerCanvas(input) {
  const document = validateVisualCanvas(input);
  const adapter = new QtCanvasImage();
  paintVisualCanvas(adapter, document);
  const data = Buffer.from(adapter.svg(), "utf8").toString("base64");
  return { document, image: { mimeType: "image/svg+xml", data, ...visualCanvasSize } };
}
