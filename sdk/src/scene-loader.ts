import type { MapObject } from "./engine-core.js";
import type { Group } from "three";
import { BOARD_SIZE } from "./constants.js";
import { rad, type Point } from "./geo.js";
import { validateSceneManifest, type ScenePreset } from "./scene-manifest.js";
import {
  openSource,
  check,
  type SceneSource,
  type SceneLoadOptions,
} from "./scene-source.js";
import { checkFrames, decodeAsset, type SceneData } from "./scene-assets.js";
import { prepareScene } from "./scene-draw.js";

export {
  validateSceneManifest,
  type SceneAsset,
  type SceneLayer,
  type SceneManifest,
  type ScenePreset,
  type SceneStyleFields,
} from "./scene-manifest.js";
export type { SceneSource, SceneLoadOptions };
export interface SceneMountOptions {
  preset?: string;
  /** Cancel before swapping an in-flight view, e.g. when a newer tile is requested. */
  signal?: AbortSignal;
  /** Modes and features actually supported by this host. No session or permissions are requested here. */
  modes?: readonly ScenePreset["mode"][];
  features?: readonly string[];
}
export interface SceneHandle {
  preset: ScenePreset;
  root: Group;
  credits: string[];
  dispose(): void;
}

// A newly requested mount supersedes in-flight image decoding, even if
// another loaded scene owns the previous request.
const pending = new WeakMap<MapObject, object>();

function freeze<T>(value: T): T {
  if (value && typeof value === "object") {
    Object.freeze(value);
    for (const v of Object.values(value)) freeze(v);
  }
  return value;
}

/** Load a URL, UTF-8 manifest or ZIP. No changes to a map until mount succeeds. */
export async function loadAmenonuScene(
  input: SceneSource,
  options: SceneLoadOptions = {},
) {
  const source = await openSource(input, options);
  const manifest = freeze(validateSceneManifest(source.manifest));
  if (source.files) {
    check(manifest.delivery === "package", "ZIP requires package");
    const allowed = new Set(manifest.assets.map((a) => a.path));
    for (const path of source.files.keys())
      check(
        path === "scene.json" || path.endsWith("/") || allowed.has(path),
        "unexpected ZIP file " + path,
      );
  }
  if (manifest.delivery === "hosted")
    check(
      source.base?.protocol === "https:" && !options.resolve,
      "hosted requires HTTPS scene.json",
    );
  const data: SceneData = new Map();
  const budget = { points: 500000, pixels: 32 * 1024 ** 2 };
  for (const asset of manifest.assets) {
    try {
      const bytes = await source.asset(asset);
      await decodeAsset(
        asset,
        bytes,
        manifest,
        manifest.layers.filter((l) => l.asset === asset.id),
        data,
        budget,
      );
    } catch (e) {
      options.signal?.throwIfAborted();
      throw new Error(
        "Amenonu Scene: asset " +
          asset.id +
          " (" +
          asset.format +
          "): " +
          (e instanceof Error ? e.message : String(e)),
        { cause: e },
      );
    }
  }
  options.signal?.throwIfAborted();
  checkFrames(manifest, data);
  const terrain = (id: string) => {
    const d = data.get(id);
    check(d?.kind === "terrain", "unknown terrain " + id);
    return d.dem;
  };
  const samples = { remaining: 200000 };
  const profiles = (manifest.profiles ?? []).map(
    ({ id, line, terrain: key }) => ({
      id,
      terrain: key,
      ...terrain(key).profile(line, samples),
    }),
  );
  const desktop = manifest.presets.find((p) => p.mode === "desktop")!;
  const credits = [...new Set(manifest.assets.map((a) => a.credit))];
  const handles = new Set<SceneHandle>();
  let disposed = false;
  function elevation(point: Point, layerId?: string) {
    check(!disposed, "disposed");
    const key = layerId ?? [...data].find(([, d]) => d.kind === "terrain")?.[0];
    return key === undefined ? null : terrain(key).elevation(point);
  }
  async function mount(
    map: MapObject,
    {
      preset = manifest.defaultPreset,
      signal,
      modes = ["desktop"],
      features = [],
    }: SceneMountOptions = {},
  ): Promise<SceneHandle> {
    signal?.throwIfAborted();
    check(!disposed && !map.disposed, "disposed");
    const p = manifest.presets.find((v) => v.id === preset);
    check(p, "unknown preset " + preset);
    const missing = p.requires.filter((f) => !features.includes(f));
    check(
      modes.includes(p.mode) && !missing.length,
      "unsupported " +
        [p.mode, ...missing].join(", ") +
        "; desktop preset " +
        desktop.id,
    );
    const token = {};
    pending.set(map, token);
    await map.ready;
    signal?.throwIfAborted();
    check(
      !disposed && !map.disposed && pending.get(map) === token,
      "mount cancelled",
    );
    const next = await prepareScene(map, manifest, data, p);
    if (
      signal?.aborted ||
      disposed ||
      map.disposed ||
      pending.get(map) !== token
    ) {
      next.dispose();
      signal?.throwIfAborted();
      throw new Error("Amenonu Scene: mount cancelled");
    }
    const visible = new Set(
      manifest.layers
        .filter((l) => p.visible.includes(l.id))
        .map((l) => l.asset),
    );
    const credits = [
      ...new Set(
        manifest.assets.filter((a) => visible.has(a.id)).map((a) => a.credit),
      ),
    ];
    map.sceneOverlay?.dispose();
    const scale = map.scale.clone(),
      rotation = map.rotation.clone(),
      position = map.position.clone();
    const { center, zoom, relief } = map,
      land = map.land.material.visible,
      source = map.surface.cache.source;
    const handle: SceneHandle = {
      root: next.root,
      preset: p,
      credits,
      dispose() {
        if (!handles.delete(handle)) return;
        next.dispose();
        map.sceneOverlay = undefined;
        if (map.disposed) return;
        map.land.material.visible = land;
        map.scale.copy(scale);
        map.rotation.copy(rotation);
        map.position.copy(position);
        map.setRelief(relief);
        map.surface.set(source);
        map.jumpTo(center, zoom);
        map.engine.notifyCredits();
      },
    };
    handles.add(handle);
    map.sceneOverlay = {
      credits,
      dispose: handle.dispose,
      onRelief: next.onRelief,
      onQuality: next.onQuality,
    };
    map.land.material.visible =
      land &&
      !p.visible.some((id) =>
        ["terrain", "image"].includes(data.get(id)!.kind),
      );
    map.setRelief(p.relief);
    map.surface.setLocalGrid(p.center, p.zoom, next.grid);
    map.jumpTo(p.center, p.zoom);
    const width = p.modelWidthM ?? (p.start ? next.width : undefined);
    if (width !== undefined)
      map.scale.setScalar(width / (map.board.scale.x * BOARD_SIZE));
    map.rotation.y += p.bearingDeg * rad;
    if (next.start)
      map.position.sub(
        next.start
          .multiply(map.board.scale)
          .multiply(map.scale)
          .applyQuaternion(map.quaternion),
      );
    map.board.add(next.root);
    map.engine.notifyCredits();
    return handle;
  }
  return {
    manifest,
    profiles,
    credits,
    elevation,
    mount,
    dispose() {
      disposed = true;
      for (const h of handles) h.dispose();
      data.clear();
    },
  };
}
export type LoadedAmenonuScene = Awaited<ReturnType<typeof loadAmenonuScene>>;
