import type { EngineOptions } from "amenonu";

export const center: [number, number] = [139, 35];
export function city() {
  const roads = [];
  const blocks = [];
  const point = (x: number, y: number): [number, number] => [
    139 + x * 0.00065,
    35 + y * 0.00053,
  ];
  for (let x = -5; x <= 5; x++) {
    for (const coordinates of [
      [point(x, -6), point(x, 6)],
      [point(-6, x), point(6, x)],
    ])
      roads.push({
        type: "Feature" as const,
        properties: {},
        geometry: { type: "LineString" as const, coordinates },
      });
    for (let y = -5; y <= 5; y++) {
      const n = (x + 5) * 11 + y + 5;
      blocks.push({
        kind: "polygon" as const,
        id: "b" + n,
        label: "棟 " + (n + 1),
        labelStyle: { visible: false },
        statistic: {
          fill: ["#e9f2f5", "#8cc2e0", "#f4b26c"][n % 3],
          extrusionM: 8 + ((n * 31) % 73),
        },
        rings: [
          [
            point(x + 0.16, y + 0.16),
            point(x + 0.84, y + 0.16),
            point(x + 0.84, y + 0.84),
            point(x + 0.16, y + 0.84),
            point(x + 0.16, y + 0.16),
          ],
        ],
      });
    }
  }
  const source: EngineOptions["source"] = {
    attribution: "Amenonu 合成データ",
    style: {
      version: 8,
      sources: {
        roads: {
          type: "geojson",
          data: { type: "FeatureCollection", features: roads },
        },
      },
      layers: [
        {
          id: "land",
          type: "background",
          paint: { "background-color": "#80b9a4" },
        },
        {
          id: "roads",
          type: "line",
          source: "roads",
          paint: { "line-width": 6, "line-color": "#eff2dc" },
        },
      ],
    },
  };
  return { source, blocks };
}
