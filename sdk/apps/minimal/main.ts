import { city } from "../hello/city";
import { createMapScene } from "amenonu/scene";
const japan = new URLSearchParams(location.search).has("japan");
const output = document.getElementById("position")!;
const scene = await createMapScene({
  container: document.getElementById("view")!,
  source: japan
    ? {
        style: "/data/japan-20260806.json",
        archive: "/data/japan-20260806.pmtiles",
        attribution: "© OpenStreetMap contributors",
      }
    : city().source,
  maps: [
    {
      center: japan ? [139.7671, 35.6812] : [139, 35],
      zoom: 16,
      position: [0, 0, 0],
    },
  ],
  onError: (e) => (output.textContent = String(e)),
});
scene.maps[0].on(
  "select",
  (hit) => (output.textContent = hit.lngLat.join(", ")),
);
document.getElementById("vr")!.onclick = () =>
  scene.tryEnterXR().then(({ error }) => {
    if (error) output.textContent = error.message;
  });
window.addEventListener("pagehide", () => scene.dispose(), { once: true });
