export type Point = [number, number];
export const rad = Math.PI / 180;
export function span(lat: number, zoom: number, width: number) {
  return (40075016.68557849 * Math.cos(lat * rad) * width) / (512 * 2 ** zoom);
}
// Row-major ECEF to east, up, south. Keep the translation in doubles.
export function localFrame([lng, lat]: Point, h = 0) {
  const a = lng * rad,
    b = lat * rad,
    s = Math.sin(a),
    c = Math.cos(a),
    t = Math.sin(b),
    u = Math.cos(b),
    e = 0.00669437999014;
  const N = 6378137 / Math.sqrt(1 - e * t * t);
  const x = (N + h) * u * c,
    y = (N + h) * u * s,
    z = (N * (1 - e) + h) * t;
  const row = (i: number, j: number, k: number) => [
    i,
    j,
    k,
    -(i * x + j * y + k * z),
  ];
  return [
    ...row(-s, c, 0),
    ...row(u * c, u * s, t),
    ...row(t * c, t * s, -u),
    0,
    0,
    0,
    1,
  ];
}
export function intersects(r: number[], [lng, lat]: Point, meters: number) {
  const dy = meters / 110000,
    dx = dy / Math.cos(lat * rad);
  return (
    r[0] <= (lng + dx) * rad &&
    r[2] >= (lng - dx) * rad &&
    r[1] <= (lat + dy) * rad &&
    r[3] >= (lat - dy) * rad
  );
}
export function stats(times: number[], hz = 72) {
  const a = times.slice().sort((x, y) => x - y),
    total = a.reduce((x, y) => x + y, 0);
  const missed = a.reduce(
    (x, y) => x + Math.max(0, Math.round((y * hz) / 1000) - 1),
    0,
  );
  return {
    frames: a.length,
    fps: total ? (1000 * a.length) / total : 0,
    p95: a[Math.ceil(a.length * 0.95) - 1] ?? 0,
    missedRatio: missed / (missed + a.length || 1),
  };
}

// Exact forward geodetic projection. Heights are ellipsoidal metres.
export function ecef([lng, lat]: Point, h: number): [number, number, number] {
  const a = lng * rad,
    b = lat * rad,
    e = 0.00669437999014,
    n = 6378137 / Math.sqrt(1 - e * Math.sin(b) ** 2);
  return [
    (n + h) * Math.cos(b) * Math.cos(a),
    (n + h) * Math.cos(b) * Math.sin(a),
    (n * (1 - e) + h) * Math.sin(b),
  ];
}
export function localPoint(
  frame: number[],
  p: Point,
  h: number,
): [number, number, number] {
  const [x, y, z] = ecef(p, h);
  const dot = (k: number) =>
    frame[k] * x + frame[k + 1] * y + frame[k + 2] * z + frame[k + 3];
  return [dot(0), dot(4), dot(8)];
}
