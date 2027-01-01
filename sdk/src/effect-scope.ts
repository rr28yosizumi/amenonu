import { solarDirection, validateSun, type Sun } from "./solar.js";
export { solarDirection } from "./solar.js";
import * as T from "three";
import type { MapObject } from "./engine-core.js";
import type { MapArea } from "./area.js";
export type EffectStyle = {
  softShadow?: number;
  bloom?: number;
  aerialPerspective?: number;
  occlusion?: number;
  outline?: number;
  glow?: number;
  clouds?: number;
  fog?: number;
  rain?: number;
  snow?: number;
  water?: number;
  /** ISO date/time with zone, board coordinates default to the target map. */
  sun?: Sun | null;
};
export type EffectTarget = {
  map: MapObject;
  layer?:
    | "terrain"
    | "basemap"
    | "plateau"
    | "overlay"
    | "section"
    | `group:${string}`;
  feature?: string | T.Object3D;
  style: EffectStyle;
};
export type SceneEffects = EffectStyle & {
  targets?: readonly EffectTarget[];
  quality?: "auto" | "high" | "balanced" | "low";
  budgetMs?: number;
};
const keys = [
  "softShadow",
  "bloom",
  "aerialPerspective",
  "occlusion",
  "outline",
  "glow",
  "clouds",
  "fog",
  "rain",
  "snow",
  "water",
] as const;
export function validateStyle(style: EffectStyle) {
  for (const k of keys) {
    const v = style[k];
    if (v !== undefined && !(Number.isFinite(v) && v >= 0 && v <= 1))
      throw RangeError("Effect strengths must be in [0,1]");
  }
  if (style.sun) validateSun(style.sun);
}
export function active(style: EffectStyle) {
  return keys.some((k) => !!style[k]) || !!style.sun;
}
export function plan(options: SceneEffects) {
  validateStyle(options);
  if (
    !["auto", "low", "balanced", "high"].includes(options.quality ?? "auto") ||
    !((options.budgetMs ?? 16) > 0 && Number.isFinite(options.budgetMs ?? 16))
  )
    throw RangeError("Invalid effect quality");
  const targets = [...(options.targets ?? [])].sort(
    (a, b) => priority(a) - priority(b),
  );
  if (targets.length > 63) throw RangeError("At most 63 effect targets");
  const rows = [{ style: options } as { map?: MapObject; style: EffectStyle }];
  for (const t of targets) {
    validateStyle(t.style);
    if (
      !t.map ||
      t.map.disposed ||
      t.feature === "" ||
      (typeof t.feature === "string" && t.layer && t.layer !== "plateau")
    )
      throw RangeError("Invalid effect target");
    const layer =
      t.layer ?? (typeof t.feature === "string" ? "plateau" : undefined);
    const style = { ...options };
    for (const u of targets) {
      if (
        u.map !== t.map ||
        u === t ||
        u.feature !== undefined ||
        (u.layer && u.layer !== layer) ||
        priority(u) >= priority(t)
      )
        continue;
      Object.assign(style, u.style);
    }
    rows.push({ map: t.map, style: Object.assign(style, t.style) });
  }
  return { rows, targets };
}
function priority(t: EffectTarget) {
  return t.feature !== undefined ? 2 : t.layer ? 1 : 0;
}

export class Palette {
  readonly data = new Float32Array(64 * 16);
  readonly texture = new T.DataTexture(
    this.data,
    4,
    64,
    T.RGBAFormat,
    T.FloatType,
  );
  readonly bloom: boolean;
  constructor(private rows: ReturnType<typeof plan>["rows"]) {
    this.bloom = rows.some((r) => r.style.bloom);
    rows.forEach(({ style }, i) =>
      keys.forEach((k, j) => (this.data[16 * i + j] = style[k] ?? 0)),
    );
    this.texture.needsUpdate = true;
  }
  update(camera: T.Camera) {
    this.rows.forEach(({ style, map }, i) => {
      if (!style.sun) return;
      const d = solarDirection(
        style.sun.time,
        style.sun.center ?? map?.displayedCenter ?? [0, 0],
      );
      const elevation = d.y;
      if (map) d.transformDirection(map.board.matrixWorld);
      d.transformDirection(camera.matrixWorldInverse);
      this.data.set([1, d.x, d.y, elevation], i * 16 + 11);
      this.texture.needsUpdate = true;
    });
  }
}

type Entry = {
  mesh: T.Mesh;
  source: T.Mesh;
  area?: MapArea;
  key: string;
  geometry: T.BufferGeometry;
  signature: unknown[];
};
function descendant(o: T.Object3D, parent: T.Object3D) {
  for (let n: T.Object3D | null = o; n; n = n.parent)
    if (n === parent) return true;
  return false;
}
// A separate ID/depth pass borrows geometry and only visits maps with overrides.
// It never writes to a tile's material, index, attributes or shared batch table.
function equalState(a: unknown[], b: unknown[]) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}
function releaseEntry(e: Entry) {
  if (e.mesh.geometry !== e.geometry) e.mesh.geometry.dispose();
  (e.mesh.material as T.Material).dispose();
}
export class EffectMask {
  revision = 0;
  private previous: unknown[] = [];
  private state: unknown[] = [];
  scene = new T.Scene();
  private entries = new Map<T.Mesh, Entry>();
  constructor(private targets: readonly EffectTarget[]) {
    this.scene.matrixWorldAutoUpdate = false;
  }
  sync() {
    const seen = new Set<T.Mesh>(),
      areas = new Set<MapArea>();
    const state = this.state;
    state.length = 0;
    for (const map of new Set(this.targets.map((t) => t.map))) {
      let visible = true;
      for (
        let ancestor: T.Object3D | null = map;
        ancestor;
        ancestor = ancestor.parent
      )
        visible &&= ancestor.visible;
      if (map.disposed || !visible) continue;
      map.updateWorldMatrix(true, true);
      const visit = (o: T.Object3D) => {
        if (
          !(o instanceof T.Mesh) ||
          o instanceof T.InstancedMesh ||
          o instanceof T.SkinnedMesh ||
          seen.has(o) ||
          !o.layers.mask ||
          !o.geometry.drawRange.count ||
          ![o.material].flat().some((m) => m.visible && m.opacity > 0)
        )
          return;
        const sheet = map.layerStack.sheet(o);
        const section = [...map.sections].find((s) => descendant(o, s));
        const layer = sheet
          ? "group:" + sheet.id
          : o === map.land
            ? map.surface.sample
              ? "terrain"
              : "basemap"
            : descendant(o, map.city.root)
              ? "plateau"
              : section
                ? "section"
                : "overlay";
        const area =
          sheet?.area ??
          (o === map.land
            ? map.baseArea
            : layer === "plateau"
              ? map.city.area
              : undefined);
        let slot = 0;
        const selected = new Map<string, number>();
        this.targets.forEach((t, i) => {
          if (
            t.map !== map ||
            (t.layer &&
              t.layer !== layer &&
              !(t.layer === "basemap" && o === map.land))
          )
            return;
          if (typeof t.feature === "string") {
            if (layer === "plateau") selected.set(t.feature, i + 1);
          } else if (!t.feature || descendant(o, t.feature)) slot = i + 1;
        });
        if (!slot && !selected.size) return;
        const g = o.geometry as T.BufferGeometry;
        let entry = this.entries.get(o);
        const key = layer + ":" + slot;
        const batch = selected.size
          ? map.city.features.cache.get(o)
          : undefined;
        const pos = g.attributes.position,
          attr = g.attributes._batchid ?? g.attributes._feature_id_0;
        const version = (
          a: T.BufferAttribute | T.InterleavedBufferAttribute | undefined,
        ) => a && ("data" in a ? a.data.version : a.version);
        const signature = [
          g.index,
          g.index?.version,
          g.drawRange.start,
          g.drawRange.count,
          pos,
          version(pos),
          attr,
          version(attr),
          batch,
        ];
        if (
          !entry ||
          entry.key !== key ||
          entry.geometry !== g ||
          entry.area !== area ||
          !equalState(signature, entry.signature)
        ) {
          if (entry) releaseEntry(entry);
          const idAttr = g.attributes._batchid
            ? "_batchid"
            : g.attributes._feature_id_0
              ? "_feature_id_0"
              : "";
          const matches: string[] = [];
          if (selected.size && idAttr) {
            if (batch) {
              for (const [id, part] of batch.parts) {
                const s = selected.get(part.id);
                if (s)
                  matches.push(
                    `if(abs(float(${idAttr})-${id}.0)<0.5)fxId=${s}.0;`,
                  );
              }
            } else {
              const table = (
                o as T.Mesh & {
                  batchTable?: {
                    getPropertyArray?: (k: string) => ArrayLike<string>;
                  };
                }
              ).batchTable;
              const names = table?.getPropertyArray?.("gml_id");
              const ids = g.attributes[idAttr],
                unique = new Set<number>();
              for (let j = 0; j < ids.count; j++) unique.add(ids.getX(j));
              for (const id of unique) {
                const name =
                  names?.[id] ??
                  o.userData.structuralMetadata?.getPropertyTableData?.(0, id)
                    ?.gml_id;
                const s = selected.get(String(name));
                if (s && Number.isSafeInteger(id))
                  matches.push(
                    `if(abs(float(${idAttr})-${id}.0)<0.5)fxId=${s}.0;`,
                  );
              }
            }
          }
          const material = new T.MeshBasicMaterial({
            side: T.DoubleSide,
            blending: T.NoBlending,
          });
          // Isolate a small selection from the rest of a rigid batch. Copy only
          // its positions, leaving shared indices and GPU attributes untouched.
          let geometry = g,
            base = slot;
          if (
            !slot &&
            batch &&
            matches.length === 1 &&
            selected.size === 1 &&
            g.drawRange.start === 0
          ) {
            const runs = batch.runs.filter(
              (r) =>
                r.destination >= 0 && r.part.enabled && selected.has(r.part.id),
            );
            const count = runs.reduce((n, r) => n + r.end - r.start, 0);
            if (!count) matches.length = 0;
            else if (
              count <= 32768 &&
              count < Math.min(g.drawRange.count, batch.source.length) &&
              runs.every(
                (r) => r.destination + r.end - r.start <= g.drawRange.count,
              )
            ) {
              const points = new Float32Array(count * 3);
              let n = 0;
              for (const run of runs)
                for (let i = run.start; i < run.end; i++) {
                  const j = batch.source[i];
                  points[n++] = pos.getX(j);
                  points[n++] = pos.getY(j);
                  points[n++] = pos.getZ(j);
                }
              geometry = new T.BufferGeometry().setAttribute(
                "position",
                new T.BufferAttribute(points, 3),
              );
              base = selected.get(runs[0].part.id)!;
              matches.length = 0;
            }
          }
          const code = matches.join("");
          material.customProgramCacheKey = () =>
            "amenonu-effect-mask:" + base + ":" + code;
          material.onBeforeCompile = (shader) => {
            shader.vertexShader =
              (code ? "attribute float " + idAttr + ";" : "") +
              "varying float fxId;\n" +
              shader.vertexShader.replace(
                "#include <begin_vertex>",
                `#include <begin_vertex>\nfxId=${base}.0;${code}`,
              );
            shader.fragmentShader =
              "varying float fxId;\n" +
              shader.fragmentShader.replace(
                "#include <opaque_fragment>",
                "gl_FragColor=vec4(fxId/255.,0.,0.,1.);",
              );
          };
          area?.install(material);
          const mesh = new T.Mesh(geometry, material);
          mesh.matrixAutoUpdate = mesh.matrixWorldAutoUpdate = false;
          mesh.visible = !!(base || matches.length);
          entry = {
            mesh,
            source: o,
            key,
            area,
            geometry: g,
            signature,
          };
          this.entries.set(o, entry);
        }
        if (entry.mesh.visible) {
          state.push(entry, o.layers.mask, ...o.matrixWorld.elements);
          if (area && !areas.has(area)) {
            areas.add(area);
            area.maskState(state);
          }
        }
        seen.add(o);
        entry.mesh.matrixWorld.copy(o.matrixWorld);
        entry.mesh.layers.mask = o.layers.mask;
      };
      map.traverseVisible(visit);
      for (const s of map.sections)
        if (!descendant(s, map)) s.traverseVisible(visit);
    }
    if (!equalState(this.previous, state)) this.revision++;
    this.state = this.previous;
    this.previous = state;
    this.scene.clear();
    for (const [o, e] of this.entries) {
      if (seen.has(o)) this.scene.add(e.mesh);
      else {
        releaseEntry(e);
        this.entries.delete(o);
      }
    }
  }
  dispose() {
    for (const e of this.entries.values()) releaseEntry(e);
    this.entries.clear();
    this.scene.clear();
  }
}
