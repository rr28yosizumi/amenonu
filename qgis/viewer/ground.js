import { coverage } from "@sdk/pan.js";
import { boardClip } from "./xr.js";
import { Vector3, Box3, LinearFilter } from "@three";
import {
  Mesh,
  MeshBasicMaterial,
  Texture,
  SRGBColorSpace,
  DoubleSide,
} from "@three";
const el = (id) => document.getElementById(id);
export function sameView(a, b) {
  return (
    a && b && a.zoom === b.zoom && a.center.every((v, i) => v === b.center[i])
  );
}

// The same triangle interpolation as the SDK surface.
export function elevation(values, x, z) {
  const side = Math.sqrt(values.length),
    cells = side - 1;
  const u = Math.min(cells, Math.max(0, (x + 0.5) * cells)),
    v = Math.min(cells, Math.max(0, (z + 0.5) * cells));
  const i = Math.min(cells - 1, Math.floor(u)),
    j = Math.min(cells - 1, Math.floor(v)),
    k = i + side * j;
  const a = u - i,
    b = v - j;
  // A missing observation must never contribute a synthetic zero to a profile.
  if (
    values[k + 1] == null ||
    values[k + side] == null ||
    values[k] == null ||
    values[k + side + 1] == null
  ) {
    const weights =
      a + b <= 1
        ? [
            [k, 1 - a - b],
            [k + 1, a],
            [k + side, b],
          ]
        : [
            [k + side + 1, a + b - 1],
            [k + 1, 1 - b],
            [k + side, 1 - a],
          ];
    for (const [index, w] of weights)
      if (w > 1e-9 && values[index] == null) return null;
  }
  return a + b <= 1
    ? values[k] * (1 - a - b) + values[k + 1] * a + values[k + side] * b
    : values[k + side + 1] * (a + b - 1) +
        values[k + 1] * (1 - b) +
        values[k + side] * (1 - a);
}
export function groundLayer(map, onChange, key, camera) {
  // A saved desktop extent can be revisited after its server LRU entry
  // expires during an XR session. Retain only tiles of still-live payloads.
  const tilesByPayload = new WeakMap();
  let current,
    mesh,
    initialized = false;
  let request,
    signature,
    revision = 0;
  function remove() {
    if (mesh) {
      mesh.removeFromParent();
      mesh.material.map.dispose();
      mesh.material.dispose();
      mesh = null;
    }
  }
  // During orbit keep the same positions and shared edges, changing only the
  // active index prefix. Restore before replacing the surface or picking at rest.
  let restore;
  function moving() {
    if (request) {
      request.abort();
      request = null;
      signature = null;
    }
    const cells = current?.view.ground?.cells;
    if (!cells || cells <= 64 || restore) return;
    const geometry = map.land.geometry,
      index = geometry.index;
    const step = cells / 64,
      stride = (cells + 1) * step;
    const count = 6 * 64 * 64;
    const saved = index.array.slice(0, count);
    let k = 0;
    for (let y = 0; y < cells; y += step) {
      for (let x = 0; x < cells; x += step) {
        const a = y * (cells + 1) + x;
        index.array[k++] = a;
        index.array[k++] = a + stride;
        index.array[k++] = a + step;
        index.array[k++] = a + stride;
        index.array[k++] = a + stride + step;
        index.array[k++] = a + step;
      }
    }
    index.needsUpdate = true;
    geometry.setDrawRange(0, count);
    el("ground").dataset.side = "65";
    restore = () => {
      index.array.set(saved);
      index.needsUpdate = true;
      geometry.setDrawRange(0, Infinity);
      el("ground").dataset.side = String(cells + 1);
      restore = null;
    };
  }
  function build() {
    restore?.();
    const { data, view } = current;
    const values = current.values;
    const scale = Number(el("relief").value);
    const centre = values?.[(values.length - 1) / 2] ?? 0;
    const heights = values?.map((h) => centre + (h - centre) * scale);
    map.surface.setLocalGrid(view.center, view.zoom, heights);
    const geometry = map.surface.update(view.center, view.zoom, view.span);
    map.land.geometry = geometry;
    el("ground").dataset.side = String(values ? Math.sqrt(values.length) : 0);
    if (mesh) mesh.geometry = geometry;
    view.ground = values
      ? {
          samples: data.samples,
          pixels: data.pixels,
          cells: Math.sqrt(values.length) - 1,
          absolute: (m) => ((m - centre) * scale) / view.span,
          low: ((data.range[0] - centre) * scale) / view.span,
          high: ((data.range[1] - centre) * scale) / view.span,
          at: (p) => elevation(values, p.x / coverage, p.y / coverage),
          up: (p) =>
            ((elevation(values, p.x / coverage, p.y / coverage) - centre) *
              scale) /
            view.span,
        }
      : null;
    el("reliefValue").textContent = scale + " 倍";
    el("ground").dataset.ready = values
      ? "terrain"
      : data?.image
        ? "image"
        : "blank";
    onChange();
  }
  function opacity() {
    if (mesh) mesh.material.opacity = Number(el("baseAlpha").value) / 100;
    el("baseValue").textContent = el("baseAlpha").value + "%";
  }
  el("baseAlpha").oninput = opacity;
  el("relief").onchange = () => {
    build();
    refresh();
  };
  async function decode(src) {
    if (!src) return null;
    const image = new Image();
    image.src = "data:image/png;base64," + src;
    await image.decode();
    return image;
  }
  async function refresh() {
    restore?.();
    if (!current?.data) return;
    const { data, view, image, generation, cache } = current;
    const { lod, frustum } = camera();
    const ids = [];
    const scale = Number(el("relief").value) / view.span;
    const low = data.range ? (data.range[0] - data.heights[144]) * scale : 0;
    const high = data.range ? (data.range[1] - data.heights[144]) * scale : 0;
    if (lod !== "far" && (image || data.heights))
      for (let i = 0; i < 16; i++) {
        const x = (i % 4) / 4 - 0.5,
          z = Math.floor(i / 4) / 4 - 0.5;
        // Include the DEM pan margin and both owners of a shared edge.
        if (
          frustum.intersectsBox(
            new Box3(
              new Vector3(x - 0.065, low, z - 0.065),
              new Vector3(x + 0.315, high, z + 0.315),
            ),
          )
        )
          ids.push(i);
      }
    const next = lod + ":" + ids.join();
    if (signature === next) return;
    signature = next;
    request?.abort();
    const ctrl = (request = new AbortController());
    const full = (data.gridSide ?? 65) - 1;
    const cells =
      lod === "near" ? full : lod === "mid" ? Math.min(64, full / 2) : 16;
    const values =
      data.heights &&
      Array.from({ length: (cells + 1) ** 2 }, (_, i) =>
        elevation(
          data.heights,
          (i % (cells + 1)) / cells - 0.5,
          Math.floor(i / (cells + 1)) / cells - 0.5,
        ),
      );
    const size = lod === "near" ? 1024 : lod === "mid" ? 512 : 256;
    const canvas = image ? document.createElement("canvas") : null;
    if (canvas) {
      canvas.width = canvas.height = size;
      canvas.getContext("2d").drawImage(image, 0, 0, size, size);
    }
    let cursor = 0;
    async function load() {
      while (cursor < ids.length && !ctrl.signal.aborted) {
        const id = ids[cursor++],
          x = id % 4,
          y = Math.floor(id / 4);
        let tile = data.tiles?.[id] ?? cache.get(id);
        if (!tile) {
          const res = await fetch("/tile/" + generation + "/" + id, {
            headers: { Authorization: "Bearer " + key },
            signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(5000)]),
          });
          if (!res.ok) throw Error("tile " + res.status);
          tile = await res.json();
          if (ctrl.signal.aborted) return;
          cache.set(id, tile);
        }
        if (image)
          canvas
            .getContext("2d")
            .drawImage(
              await decode(tile.image),
              (x * size) / 4,
              (y * size) / 4,
              size / 4,
              size / 4,
            );
        if (values) {
          const count = cells / 4,
            stride = full / cells;
          for (let j = 0; j <= count; j++)
            for (let i = 0; i <= count; i++)
              values[x * count + i + (cells + 1) * (y * count + j)] =
                tile.heights[stride * (i + j * (full / 4 + 1))];
        }
      }
    }
    try {
      await Promise.all(Array.from({ length: Math.min(4, ids.length) }, load));
    } catch (e) {
      if (!ctrl.signal.aborted) {
        ctrl.abort();
        signature = null;
        el("ground").dataset.tiles = "error";
        console.warn(e);
      }
      return;
    }
    if (ctrl.signal.aborted) return;
    if (canvas) {
      const old = mesh.material.map;
      const texture = new Texture(canvas);
      texture.repeat.copy(old.repeat);
      texture.offset.copy(old.offset);
      texture.generateMipmaps = false;
      texture.minFilter = LinearFilter;
      texture.colorSpace = SRGBColorSpace;
      texture.needsUpdate = true;
      mesh.material.map = texture;
      old.dispose();
    }
    request = null;
    current.values = values;
    el("ground").dataset.tiles = String(ids.length);
    el("ground").dataset.bytes = String(canvas ? size * size * 4 : 0);
    build();
  }
  return {
    refresh,
    moving,
    cutaway(hide) {
      map.land.material.visible = !hide;
      if (mesh) mesh.visible = !hide;
    },
    async set(data, view, generation) {
      if (current?.data === data && current.view === view) return;
      request?.abort();
      signature = null;
      current = null;
      const token = ++revision;
      const image = await decode(data?.image);
      if (token !== revision) return;
      remove();
      current = {
        data,
        view,
        image,
        generation,
        cache: tilesByPayload.get(data) ?? new Map(),
        values: data?.heights,
      };
      if (data) tilesByPayload.set(data, current.cache);
      el("ground").dataset.tiles = "0";
      el("ground").dataset.bytes = "0";
      el("ground").hidden = !data;
      el("baseControl").hidden = !image;
      el("reliefControl").hidden = !data?.heights;
      el("baseNames").textContent = data?.names.join(" / ") ?? "";
      el("credits").textContent = data?.credits.join(" · ") ?? "";
      if (data && !initialized) {
        el("baseAlpha").value = data.opacity;
        el("relief").value = data.scale;
        initialized = true;
      }
      const h = data?.heights;
      el("altitude").textContent = h
        ? data.dem +
          " · 表示標高 " +
          data.range[0].toFixed(1) +
          " – " +
          data.range[1].toFixed(1) +
          " m" +
          (data.missing ? "（表示補間 " + data.missing + " 点）" : "") +
          (data.pixels
            ? " · 計測は元画素"
            : " · 計測は " + (data.gridSide ?? 65) + "² 格子補間")
        : "";
      if (image) {
        const texture = new Texture(image);
        texture.repeat.set(coverage, coverage);
        texture.offset.set((1 - coverage) / 2, (1 - coverage) / 2);
        texture.generateMipmaps = false;
        texture.minFilter = LinearFilter;
        texture.colorSpace = SRGBColorSpace;
        texture.needsUpdate = true;
        const material = new MeshBasicMaterial({
          map: texture,
          clippingPlanes: boardClip,
          transparent: true,
          side: DoubleSide,
          depthWrite: false,
          polygonOffset: true,
          polygonOffsetFactor: -1,
          polygonOffsetUnits: -1,
          vertexColors: true,
          forceSinglePass: true,
        });
        mesh = new Mesh(map.surface.flat, material);
        mesh.rotation.copy(map.land.rotation);
        mesh.position.copy(map.land.position);
        mesh.renderOrder = -100;
        map.content.add(mesh);
        opacity();
      }
      build();
      if (data?.image || data?.heights) await refresh();
    },
    dispose() {
      restore?.();
      revision++;
      request?.abort();
      remove();
    },
  };
}
