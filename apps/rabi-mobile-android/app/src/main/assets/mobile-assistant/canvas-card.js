import { paintVisualCanvas, visualCanvasSize } from './sdk/visual-canvas.js';

export function drawCanvas(canvas, document) {
  canvas.width = visualCanvasSize.width;
  canvas.height = visualCanvasSize.height;
  canvas.setAttribute('role', 'img');
  canvas.setAttribute('aria-label', [document.title, document.description].filter(Boolean).join('：') || '图形');
  paintVisualCanvas(canvas.getContext('2d'), document);
}

export function createCanvasCard(state, { enlarge, close } = {}) {
  const { document: drawing, revision } = state;
  const card = document.createElement('section');
  card.className = 'assistant-canvas';
  card.dataset.revision = revision;
  const bar = document.createElement('div');
  bar.className = 'canvas-bar';
  const title = document.createElement('strong');
  title.textContent = drawing.title || '图形';
  const canvas = document.createElement('canvas');
  bar.append(title);
  card.append(bar);
  const addAction = (label, callback) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    button.addEventListener('click', () => callback(button));
    bar.append(button);
  };
  try {
    drawCanvas(canvas, drawing);
  } catch {
    if (close) addAction('关闭', close);
    const status = document.createElement('p');
    status.textContent = '这张图形暂时无法显示。';
    card.append(status);
    return card;
  }
  if (enlarge) addAction('放大', () => enlarge(drawing));
  if (close) addAction('关闭', close);
  card.append(canvas);
  if (drawing.description) {
    const description = document.createElement('p');
    description.textContent = drawing.description;
    card.append(description);
  }
  if (drawing.sources?.length) {
    const details = document.createElement('details');
    const summary = document.createElement('summary');
    summary.textContent = '数据来源';
    details.append(summary);
    for (const source of drawing.sources) {
      const line = document.createElement('p');
      line.textContent = [source.label, source.url].filter(Boolean).join(' · ');
      details.append(line);
    }
    card.append(details);
  }
  return card;
}
