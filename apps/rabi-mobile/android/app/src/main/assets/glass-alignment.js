// Canvas units, before the preview's screen transform. Never clamp overscan.
function alignWidget(rect, otherRects, tolerance = 5) {
  const guides = [];
  function snap(axis, size, limit, gap, cross, crossSize) {
    const start = Math.round(rect[axis]);
    if (!(tolerance > 0)) return start;
    const span = rect[size];
    let best, bestRank;
    function offer(target, line, priority, separation = 0) {
      const position = Math.round(target);
      const distance = Math.abs(position - start);
      if (distance > tolerance) return;
      // Prefer the closest line. Resolve ties independently of the order of widgets.
      const rank = [distance, priority, separation, position, line];
      if (bestRank) {
        const first = rank.findIndex((value, index) => value !== bestRank[index]);
        if (first < 0 || rank[first] > bestRank[first]) return;
      }
      bestRank = rank;
      best = { position, line: Math.round(line) };
    }

    offer((limit - span) / 2, limit / 2, 0);
    for (const inset of [0, 12]) {
      offer(inset, inset, 0);
      offer(limit - inset - span, limit - inset, 0);
    }
    for (const peer of otherRects) {
      const a = peer[axis], b = a + peer[size];
      const separation = Math.max(0,
        rect[cross] - peer[cross] - peer[crossSize],
        peer[cross] - rect[cross] - rect[crossSize]);
      offer(a, a, 1, separation);
      offer(b - span, b, 1, separation);
      offer((a + b - span) / 2, (a + b) / 2, 1, separation);
      // A gutter or touching edge only makes sense for actual neighbours.
      if (separation <= tolerance + 6) {
        offer(a - span - gap, a - gap, 2, separation);
        offer(b + gap, b + gap, 2, separation);
        offer(a - span, a, 3, separation);
        offer(b, b, 3, separation);
      }
    }
    if (!best) return start;
    guides.push({ axis, value: best.line });
    return best.position;
  }
  const x = snap('x', 'w', 480, 6, 'y', 'h');
  const y = snap('y', 'h', 640, 4, 'x', 'w');
  return { x, y, guides };
}
