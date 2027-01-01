import { mercator } from "./dem.js";
import type { Point } from "./geo.js";
import type { GroundResult } from "./ground-plan.js";
export type Way = {
  tags?: Record<string, string>;
  geometry?: { lon: number; lat: number }[];
};
export function metres(value?: string) {
  const n = Number(
    String(value ?? "")
      .trim()
      .replace(/\s*m$/i, ""),
  );
  return n > 0 && n < 100 ? n : 0;
}
const cache = new Map<string, Promise<Way[]>>();
export async function getRoads(url: string) {
  let task = cache.get(url);
  if (!task) {
    task = fetch(url, { signal: AbortSignal.timeout(10000) }).then(
      async (r) => {
        if (!r.ok) throw Error("Road extract " + r.status);
        const json = await r.json();
        if (!Array.isArray(json.elements) || json.elements.length > 20000)
          throw Error("Invalid road extract");
        return json.elements as Way[];
      },
    );
    cache.set(url, task);
    if (cache.size > 4) cache.delete(cache.keys().next().value!);
  }
  return task;
}
export function roads(
  ways: Way[],
  center: Point,
  width: number,
  scale: number,
  step: number,
  stats: GroundResult["roads"],
) {
  const [x, y] = mercator(center);
  return ways.flatMap(({ tags: t, geometry: g }) => {
    if (
      !t ||
      !g ||
      g.length < 2 ||
      !t.highway ||
      t.tunnel === "yes" ||
      t.highway === "steps"
    )
      return [];
    const path: Point[] = g.map(({ lon, lat }) => {
      const [a, b] = mercator([lon, lat]);
      return [(a - x) * scale, (b - y) * scale];
    });
    if (!path.every((p) => p.every(Number.isFinite))) return [];
    const xs = path.map((p) => p[0]),
      zs = path.map((p) => p[1]);
    const box = [
      Math.min(...xs),
      Math.min(...zs),
      Math.max(...xs),
      Math.max(...zs),
    ];
    const r = width * 0.52;
    if (box[0] > r || box[1] > r || box[2] < -r || box[3] < -r) return [];
    const tagged = metres(t.width),
      bridge = !!t.bridge && t.bridge !== "no";
    const crossing =
      t.footway === "crossing" &&
      [t.crossing, t["crossing:markings"]].includes("zebra");
    const height = metres(t.min_height);
    if (!tagged && !bridge && !crossing) return [];
    const lift = bridge
      ? height || step * Math.min(5, Math.max(1, Number(t.layer) || 1))
      : 0;
    if (tagged) stats.widths++;
    if (crossing) stats.crossings++;
    if (bridge) {
      stats.bridges++;
      if (!height && lift) stats.estimated++;
    }
    const foot = /footway|path|pedestrian|cycleway/.test(t.highway);
    return [
      {
        path,
        box,
        width: tagged || (foot ? 2.5 : 6),
        crossing,
        bridge,
        lift,
        foot,
      },
    ];
  });
}
