import { PMTiles } from "pmtiles";
import { VectorTile } from "@mapbox/vector-tile";
import Pbf from "pbf";
import { walkingRoute, type WalkingLink } from "amenonu/field";
import type { Point } from "amenonu";

// Demonstration only: a cartographic layer does not prove pedestrian access.
self.onmessage = async ({
  data,
}: {
  data: { archive: string; from: Point; avoidSteps: boolean };
}) => {
  try {
    const source = new PMTiles(data.archive);
    const z = Math.min(14, (await source.getHeader()).maxZoom),
      n = 2 ** z;
    const [lng, lat] = data.from;
    const cx = Math.floor((lng / 360 + 0.5) * n),
      cy = Math.floor(
        (0.5 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / (2 * Math.PI)) * n,
      );
    const links: WalkingLink[] = [];
    const tiles = await Promise.all(
      Array.from({ length: 9 }, async (_, i) => {
        const x = cx + (i % 3) - 1,
          y = cy + Math.floor(i / 3) - 1;
        return { x, y, tile: await source.getZxy(z, x, y) };
      }),
    );
    for (const { x, y, tile } of tiles) {
      if (!tile) continue;
      const layer = new VectorTile(new Pbf(new Uint8Array(tile.data))).layers
        .transportation;
      if (!layer) continue;
      for (let i = 0; i < layer.length; i++) {
        const f = layer.feature(i),
          p = f.properties;
        if (
          f.type !== 2 ||
          ![
            "path",
            "minor",
            "service",
            "tertiary",
            "secondary",
            "primary",
          ].includes(String(p.class)) ||
          ["no", "private"].includes(String(p.access)) ||
          p.foot === "no" ||
          p.brunnel ||
          Number(p.layer ?? 0) !== 0 ||
          p.subclass === "cycleway"
        )
          continue;
        const g = f.toGeoJSON(x, y, z).geometry;
        if (g.type !== "LineString" && g.type !== "MultiLineString") continue;
        for (const line of g.type === "LineString"
          ? [g.coordinates]
          : g.coordinates) {
          const points: Point[] = line.map(([a, b]) => [
            +a.toFixed(7),
            +b.toFixed(7),
          ]);
          links.push({
            points,
            kind:
              p.subclass === "steps"
                ? "steps"
                : p.class === "path"
                  ? "footway"
                  : "road",
          });
        }
      }
    }
    // Search a sequence of nearby example destinations. No straight-line fallback.
    for (const r of [800, 450, 200, 80]) {
      for (let i = 0; i < 4; i++) {
        const a = (i * Math.PI) / 2;
        const target: Point = [
          lng + (r * Math.cos(a)) / (111320 * Math.cos((lat * Math.PI) / 180)),
          lat + (r * Math.sin(a)) / 111320,
        ];
        const route = walkingRoute(links, data.from, target, {
          maxSnap: 100,
          avoidSteps: data.avoidSteps,
        });
        if (route.metres > 50) {
          self.postMessage({ route });
          return;
        }
      }
    }
    throw Error("接続した道路が見つかりません");
  } catch (e) {
    self.postMessage({ error: String(e) });
  }
};
