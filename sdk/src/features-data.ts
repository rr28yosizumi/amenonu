import { checkTrack } from "./timeline.js";
import type { Feature, Height, LabelStyle } from "./feature-types.js";
import { cleanRing, validateArea, validateRadius } from "./measure.js";
import { coordinate, requireUI } from "./coordinates.js";
export function height(h?: Height) {
  if (!h) return;
  if (h.mode === "surface") requireUI(Number.isFinite(h.offsetM ?? 0));
  else if (h.mode === "ellipsoid") requireUI(Number.isFinite(h.heightM));
  else
    requireUI(
      h.mode === "roof" &&
        h.buildingId &&
        ["surface", "hide"].includes(h.ifMissing),
    );
}
export function normalize(f: Feature) {
  requireUI(
    typeof f?.id === "string" &&
      f.id.trim() &&
      typeof f.label === "string" &&
      Number.isFinite(f.priority ?? 0),
  );
  height(f.height);
  validateLabel(f.labelStyle);
  if (f.kind === "pin") coordinate(f.at);
  else if (f.kind === "landmark") {
    coordinate(f.at);
    requireUI(
      typeof f.model === "string" &&
        f.model.trim() &&
        Number.isFinite(f.heightM) &&
        f.heightM > 0 &&
        Number.isFinite(f.bearingDeg ?? 0),
    );
  } else if (f.kind === "location") {
    coordinate(f.at);
    validateRadius(f.at, f.accuracyM, true);
    requireUI(f.headingDeg === undefined || Number.isFinite(f.headingDeg));
  } else if (
    f.kind === "polygon" ||
    f.kind === "circle" ||
    f.kind === "rectangle"
  ) {
    if (f.kind === "polygon" && f.statistic !== undefined) {
      const stat = f.statistic;
      requireUI(
        stat &&
          /^#[0-9a-f]{6}$/i.test(stat.fill) &&
          Number.isFinite(stat.extrusionM) &&
          stat.extrusionM >= 0 &&
          (stat.baseM === undefined
            ? stat.extrusionM <= 100000
            : Number.isFinite(stat.baseM) &&
              Math.abs(stat.baseM) <= 1e9 &&
              stat.extrusionM <= 1e9) &&
          !f.editable &&
          !f.height,
        "BAD_GRID_STATISTIC",
      );
    }
    validateArea(f);
    if (f.kind === "polygon") {
      const rings = f.rings.map(cleanRing);
      const z = f.vertexHeightsM;
      if (z)
        requireUI(
          !f.statistic &&
            !f.editable &&
            !!f.height &&
            z.length === rings.length &&
            z.every(
              (v, i) =>
                v.length === rings[i].length &&
                v.every(Number.isFinite) &&
                v[0] === v[v.length - 1],
            ),
          "BAD_VERTEX_HEIGHTS",
        );
      f = { ...f, rings };
    }
  } else {
    requireUI(
      f.kind === "polyline" &&
        Array.isArray(f.path) &&
        Number.isFinite(f.progress ?? 0) &&
        (f.progress ?? 0) >= 0 &&
        (f.progress ?? 0) <= 1,
    );
    requireUI(!f.height || ["surface", "ellipsoid"].includes(f.height.mode));
    if (f.timesMs) {
      checkTrack(f.path, f.timesMs);
      requireUI(!f.editable, "TIMED_TRACK_READONLY");
    } else
      f.path = f.path.filter((p, i, all) => {
        coordinate(p);
        return !i || p[0] !== all[i - 1][0] || p[1] !== all[i - 1][1];
      });
    if (f.vertexHeightsM)
      requireUI(
        !f.editable &&
          !f.timesMs &&
          !!f.height &&
          f.vertexHeightsM.length === f.path.length &&
          f.vertexHeightsM.every(Number.isFinite),
        "BAD_VERTEX_HEIGHTS",
      );
    requireUI(f.path.length >= 2);
  }
  return f;
}
export function validateLabel(l?: LabelStyle) {
  if (l)
    requireUI(
      ["billboard", "upright", "fixed", "flat"].includes(
        l.facing ?? "billboard",
      ) &&
        Number.isFinite(l.bearingDeg ?? 0) &&
        Number.isFinite(l.scale ?? 1) &&
        (l.scale ?? 1) > 0,
      "BAD_LABEL",
    );
}
