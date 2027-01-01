import { attachMapUI, type MapEngine, type MapObject } from "../src/index.js";

export function example(maps: MapEngine, table: MapObject, wall: MapObject) {
  const ui = attachMapUI(maps);
  const trip = ui.collection("walk", [
    {
      kind: "pin",
      id: "station",
      at: [139.7671, 35.6812],
      label: "東京駅",
      icon: "station",
    },
    { kind: "pin", id: "exit", at: [139.7655, 35.6813], label: "丸の内側" },
    {
      kind: "polyline",
      id: "route",
      label: "駅からの経路例",
      path: [
        [139.7671, 35.6812],
        [139.7662, 35.6813],
        [139.7655, 35.6813],
      ],
      height: { mode: "surface" },
      arrows: true,
    },
  ]);
  const a = ui.forMap(table, { mode: "table" });
  const b = ui.forMap(wall, { mode: "wall", textScale: 1.3 });
  a.bind(trip, { polyline: { color: "#006bc8", widthDeg: 0.24 } });
  b.bind(trip, { polyline: { color: "#ffca54", widthDeg: 0.35 } });
  const off = a.on("activate", ({ target }) => {
    if ("panel" in target) {
      if (target.panel === "detail" && target.action === "showRoute")
        a.select({ source: "walk", id: "route" });
      return;
    }
    if (target.source !== "walk" || target.id !== "station") return;
    a.message({
      id: "detail",
      anchor: target,
      title: "東京駅",
      body: "丸の内側への経路例",
      actions: [{ id: "showRoute", label: "経路を強調" }],
    });
  });
  return {
    setProgress(progress: number) {
      const line = trip.get("route");
      if (line?.kind === "polyline")
        trip.commit({ put: [{ ...line, progress }] }, trip.revision);
    },
    dispose() {
      off();
      ui.dispose();
    },
  };
}
