// All horizontal distances use the same local metre scale as the terrain.
// Up is the deck surface. Thickness is measured vertically down from it.
export function deckLevel(view, metres) {
  return view.ground?.absolute(metres) ?? metres / view.span;
}

export function ribbonMesh(path, deck, view, vertex, face) {
  const points = [];
  for (const p of path) {
    const last = points.at(-1);
    if (!last || last.x !== p.x || last.y !== p.y) points.push(p);
  }
  if (points.length < 2) return;
  const start = points[0],
    end = points.at(-1);
  const closed =
    points.length > 3 &&
    start.x === end.x &&
    start.y === end.y &&
    start.z === end.z;
  const half = deck.width / (2 * view.span);
  const depth = deck.thickness / view.span;
  function normal(a, b) {
    const x = a.y - b.y,
      y = b.x - a.x;
    const length = Math.hypot(x, y);
    return { x: x / length, y: y / length };
  }
  function section(p, a, b) {
    // Intersect neighbouring offsets, bounding the miter at two half-widths.
    const x = a.x + b.x,
      y = a.y + b.y;
    const length = Math.hypot(x, y);
    const radius = half * Math.min(2, 2 / length);
    const dx = length < 1e-8 ? half * b.x : (radius * x) / length;
    const dy = length < 1e-8 ? half * b.y : (radius * y) / length;
    const left = { x: p.x + dx, y: p.y + dy },
      right = { x: p.x - dx, y: p.y - dy };
    const top =
      deck.mode === "relative"
        ? (view.ground?.up(p) ?? 0) + deck.low / view.span
        : deckLevel(view, deck.mode === "z" ? p.z : deck.low);
    const index = vertex(left, top);
    vertex(right, top);
    if (depth) {
      vertex(left, top - depth, 0.4);
      vertex(right, top - depth, 0.4);
      for (const q of [left, right]) {
        vertex(q, top, 0.68);
        vertex(q, top - depth, 0.58);
      }
    }
    return index;
  }
  function quad(a, b, c, d) {
    face(a, b, c);
    face(c, b, d);
  }
  let previous, first;
  let incoming = closed
    ? normal(points.at(-2), start)
    : normal(start, points[1]);
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const outgoing =
      i + 1 < points.length ? normal(p, points[i + 1]) : incoming;
    const current =
      closed && i === points.length - 1
        ? first
        : section(p, incoming, outgoing);
    if (!i) first = current;
    else {
      quad(previous, previous + 1, current, current + 1);
      if (depth) {
        quad(previous + 3, previous + 2, current + 3, current + 2);
        quad(previous + 5, previous + 4, current + 5, current + 4);
        quad(previous + 6, previous + 7, current + 6, current + 7);
      }
    }
    previous = current;
    incoming = outgoing;
  }
  if (depth && !closed) {
    quad(first + 4, first + 5, first + 6, first + 7);
    quad(previous + 6, previous + 7, previous + 4, previous + 5);
  }
}
