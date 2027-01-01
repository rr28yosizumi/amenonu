import { bands, type Band } from "./ground-bands.js";
import { leaseGround } from "./ground-pool.js";
import { finishTexture, finishGLSL } from "./ground-finish.js";
import * as T from "three";
import type { GeoField } from "./field.js";
import { BOARD_SIZE } from "./constants.js";
import { coverage } from "./pan.js";
import {
  planGround,
  QualityControl,
  snapPatch,
  type GroundOptions,
  type GroundJob,
  type GroundResult,
  type Patch,
} from "./ground-plan.js";
import { drape, terrainFaces } from "./ground-geometry.js";
import { PlaceLabels } from "./ground-label.js";

function install(field: GeoField, count: number, finish?: T.DataTexture) {
  const m = field.map.land.material,
    orig = m.onBeforeCompile,
    key = m.customProgramCacheKey;
  const maps = Array.from({ length: count }, () => ({
      value: null as T.Texture | null,
    })),
    boxes = maps.map(() => ({ value: new T.Vector3() }));
  const phases = maps.map(() => ({ value: new T.Vector2() }));
  m.customProgramCacheKey = () => key.call(m) + "-field-" + count;
  m.onBeforeCompile = (s, r) => {
    orig.call(m, s, r);
    s.uniforms.groundScale = { value: field.width / BOARD_SIZE };
    s.vertexShader =
      "uniform float groundScale;varying vec2 groundXZ;\n" +
      s.vertexShader.replace(
        "#include <begin_vertex>",
        "#include <begin_vertex>\n groundXZ=vec2(position.x,-position.y)*groundScale;",
      );
    let decl = "varying vec2 groundXZ;\n",
      sample = "";
    for (let i = count - 1; i >= 0; i--) {
      s.uniforms["groundTex" + i] = maps[i];
      s.uniforms["phase" + i] = phases[i];
      decl += "uniform vec2 phase" + i + ";\n";
      s.uniforms["groundBox" + i] = boxes[i];
      decl +=
        "uniform sampler2D groundTex" +
        i +
        ";uniform vec3 groundBox" +
        i +
        ";\n";
      const uv = (j: number) =>
        "(groundXZ-groundBox" + j + ".xy)*groundBox" + j + ".z";
      const read = (j: number) =>
        "textureGrad(groundTex" +
        j +
        ",phase" +
        j +
        "+" +
        uv(j) +
        ",dx*groundBox" +
        j +
        ".z,dy*groundBox" +
        j +
        ".z).rgb";
      sample =
        i === count - 1
          ? "diffuseColor.rgb*=" + read(i) + ";"
          : `{
 vec2 v=abs(${uv(i)});float d=max(v.x,v.y);
 if(d<.49){
 vec3 rgb=${read(i)};
 if(d>.40)rgb=mix(rgb,${read(i + 1)},smoothstep(.40,.49,d));
 diffuseColor.rgb*=rgb;
 }else ${sample}
 }`;
    }
    if (finish) {
      s.uniforms.streetFinish = { value: finish };
      decl += finishGLSL;
      sample += "diffuseColor.rgb=finishStreet(diffuseColor.rgb,groundXZ);";
    }
    s.fragmentShader =
      decl +
      s.fragmentShader.replace(
        "#include <map_fragment>",
        "vec2 dx=dFdx(groundXZ),dy=dFdy(groundXZ);" + sample,
      );
  };
  m.needsUpdate = true;
  return {
    maps,
    phases,
    boxes,
    restore() {
      m.dispose();
      m.onBeforeCompile = orig;
      m.customProgramCacheKey = key;
      m.needsUpdate = true;
    },
  };
}
export class FieldGround {
  private finish?: T.DataTexture;
  private worker?: ReturnType<typeof leaseGround>;
  private transferred = 0;
  private fullBytes = 0;
  private strips = 0;
  private roads?: GroundResult["roads"];
  private restored = () => {
    this.patches = [];
  };
  private listening = false;
  private uniforms?: ReturnType<typeof install>;
  private patches: Patch[] = [];
  private mesh?: T.Mesh<T.BufferGeometry, T.MeshBasicMaterial>;
  private labels = new PlaceLabels();
  private names: GroundResult["names"] = [];
  private triangles = new Float32Array(0) as Float32Array;
  private last = new T.Vector3();
  private lastTime = 0;
  private movingUntil = 0;
  private tier = -1;
  private plan?: ReturnType<typeof planGround>;
  private vector = false;
  private pending = false;
  private stopped = false;
  private failed = "";
  private next = 0;
  private updates = 0;
  private hits = 0;
  private misses = 0;
  private bytes = 0;
  private surface = "";
  private ctrl = new QualityControl();
  private mapStyle?: unknown;
  constructor(
    private field: GeoField,
    private options: GroundOptions,
  ) {}
  get metrics() {
    const p = this.patches[0];
    return {
      transferred: this.transferred,
      fullBytes: this.fullBytes,
      strips: this.strips,
      workerUsers: this.worker?.users ?? 0,
      roads: this.roads,
      levels: this.patches.length,
      cmPerPixel: p ? (100 * p.size) / p.pixels : null,
      textureBytes: this.bytes,
      triangles: (this.mesh?.geometry.attributes.position.count ?? 0) / 3,
      labels: this.labels.count,
      updates: this.updates,
      hits: this.hits,
      misses: this.misses,
      error: this.failed,
      pending: this.pending,
    };
  }
  sample(ms: number) {
    if (this.options.quality === "auto" || !this.options.quality)
      this.ctrl.sample(ms, this.options.targetFPS ?? 90);
  }
  private commit(
    patches: Patch[],
    images: (ImageBitmap | HTMLCanvasElement | null)[],
    pieces?: ImageBitmap[][],
    regions?: Band[][],
  ) {
    if (patches.length > 1) this.finish ??= finishTexture();
    const uni = (this.uniforms ??= install(
      this.field,
      patches.length,
      this.finish,
    ));
    const max =
      this.field.map.engine.options.renderer.capabilities.getMaxAnisotropy();
    const renderer = this.field.map.engine.options.renderer;
    if (!this.listening) {
      renderer.domElement.addEventListener(
        "webglcontextrestored",
        this.restored,
      );
      this.listening = true;
    }
    for (const [i, img] of images.entries()) {
      if (!img) continue;
      const t = (uni.maps[i].value ??= new T.Texture());
      const p = patches[i];
      this.fullBytes += p.pixels * p.pixels * 4;
      uni.phases[i].value.set(
        0.5 + (p.u ?? 0) / p.pixels,
        0.5 + (p.v ?? 0) / p.pixels,
      );
      uni.boxes[i].value.set(p.x, p.z, 1 / p.size);
      this.updates++;
      if (
        pieces &&
        regions &&
        (img.width !== p.pixels || img.height !== p.pixels)
      ) {
        const list = pieces[i];
        try {
          for (const [j, part] of list.entries()) {
            const rect = regions[i][j];
            t.mipmapsAutoUpdate = j === list.length - 1;
            renderer.copyTextureToTexture(
              new T.Texture(part),
              t,
              null,
              new T.Vector2(rect.x, rect.y),
            );
            this.transferred += part.width * part.height * 4;
            this.strips++;
          }
        } finally {
          t.mipmapsAutoUpdate = true;
          list.forEach((b) => b.close());
        }
        continue;
      }
      this.transferred += img.width * img.height * 4;
      if (pieces) t.wrapS = t.wrapT = T.RepeatWrapping;
      if (t.image && (t.image as { width: number }).width !== img.width)
        t.dispose();
      if (typeof ImageBitmap !== "undefined" && t.image instanceof ImageBitmap)
        t.image.close();
      t.image = img;
      t.flipY = false;
      t.colorSpace = T.SRGBColorSpace;
      t.generateMipmaps = true;
      t.minFilter = T.LinearMipmapLinearFilter;
      t.anisotropy = Math.min(
        max,
        this.options.anisotropy ?? (this.tier === 2 ? 4 : 2),
      );
      t.needsUpdate = true;
    }
    this.bytes = Math.ceil(
      patches.reduce((n, p) => n + (p.pixels ** 2 * 16) / 3, 0),
    );
    this.patches = patches;
  }
  private project() {
    const f = this.field;
    this.surface = f.map.surface.key + f.map.surface.status;
    if (!this.triangles.length) {
      if (this.mesh) this.mesh.visible = false;
      return;
    }
    const p = this.patches[1],
      surface = f.map.surface;
    const g = drape(
      this.triangles,
      p,
      (x, z) => f.ground(x, z),
      surface.sample
        ? terrainFaces(surface.grid, f.width / BOARD_SIZE, p)
        : undefined,
      11,
    );
    if (this.mesh) {
      this.mesh.geometry.dispose();
      this.mesh.geometry = g;
    } else {
      const m = new T.MeshBasicMaterial({
        vertexColors: true,
        side: T.DoubleSide,
      });
      const finish = this.finish!;
      m.onBeforeCompile = (s) => {
        s.uniforms.streetFinish = { value: finish };
        s.vertexShader =
          "varying vec2 localXZ;\n" +
          s.vertexShader.replace(
            "#include <begin_vertex>",
            "#include <begin_vertex>\n localXZ=position.xz;",
          );
        s.fragmentShader =
          "varying vec2 localXZ;\n" +
          finishGLSL +
          s.fragmentShader.replace(
            "#include <color_fragment>",
            "#include <color_fragment>\n diffuseColor.rgb=finishStreet(diffuseColor.rgb,localXZ);",
          );
      };
      f.map.baseArea.install(m);
      this.mesh = new T.Mesh(g, m);
      this.mesh.name = "Field vectors";
      this.mesh.renderOrder = f.map.land.renderOrder - 1;
      f.root.add(this.mesh);
    }
  }
  update(eye: T.Vector3, time: number, dt: number) {
    const f = this.field,
      map = f.map,
      o = this.options;
    if (this.stopped || this.failed) return;
    const elapsed = this.lastTime ? time - this.lastTime : dt;
    const speed = this.lastTime
      ? this.last.distanceTo(eye) / Math.max(elapsed, 0.001)
      : 0;
    if (speed > 1 && o.appearance !== "map") this.movingUntil = time + 1.5;
    const tier =
      o.quality === "low"
        ? 0
        : o.quality === "high"
          ? 2
          : Math.min(time < this.movingUntil ? 1 : 2, this.ctrl.tier);
    if (!this.plan || this.tier !== tier) {
      this.tier = tier;
      this.plan = planGround(o, tier, f.width);
    }
    const { pixels, sizes } = this.plan;
    const archive = map.engine.options.source.archive;
    if (!archive || o.appearance === "map") {
      if (this.pending) return;
      const style = map.sourceCredits.style;
      const ratio = Math.min(
        [0.75, 1.25, 2][tier],
        Math.sqrt(((o.textureBudgetMiB ?? 24) * 1048576 * 3) / 16) / 1152,
      );
      const size = Math.floor(ratio * 1152);
      if (this.patches[0]?.pixels === size && style === this.mapStyle) return;
      this.mapStyle = style;
      this.pending = true;
      map.engine.pool.submit(this, {
        request: {
          style,
          ratio,
          center: map.displayedCenter,
          zoom: map.displayedZoom,
          pixels: true,
        },
        priority: () => 0,
        done: (frame) => {
          this.pending = false;
          if (!this.stopped)
            this.commit(
              [{ x: 0, z: 0, size: f.width * coverage, pixels: size }],
              [frame.texture.image as HTMLCanvasElement],
            );
          map.engine.pool.release(frame);
        },
        fail: (e) => {
          this.pending = false;
          this.failed = String(e);
        },
      });
      return;
    }
    if (this.mesh) {
      if (this.surface !== map.surface.key + map.surface.status) this.project();
      this.mesh.visible =
        !!this.triangles.length &&
        map.land.visible &&
        map.land.material.opacity === 1;
    }
    if (this.names.length) this.labels.update(f, this.names, eye);
    if (this.pending || time < this.next) return;
    const projected = eye
      .clone()
      .sub(this.last)
      .multiplyScalar(this.lastTime ? 0.2 / Math.max(elapsed, 0.001) : 0)
      .clampLength(0, 1.5)
      .add(eye);
    this.last.copy(eye);
    this.lastTime = time;
    const vector = o.vector !== false && tier > 0 && sizes.length >= 3;
    const patches = sizes.map((size, i) => {
      const prev = this.patches[i];
      if (
        prev &&
        prev.pixels === pixels &&
        Math.max(
          Math.abs(prev.x - projected.x),
          Math.abs(prev.z - projected.z),
        ) <
          size * 0.19
      )
        return prev;
      return snapPatch(
        projected.x,
        projected.z,
        size,
        pixels,
        i === sizes.length - 1,
      );
    });
    const changed = patches.map((p, i) => {
      const prev = this.patches[i];
      return !(i === 1 && this.vector !== vector) &&
        prev &&
        prev.x === p.x &&
        prev.z === p.z &&
        prev.pixels === p.pixels
        ? null
        : p;
    });
    if (!changed.some(Boolean)) return;
    this.next = time + (speed > 10 ? 0.16 : 0.05);
    try {
      const url = new URL(archive, document.baseURI).href;
      const w = (this.worker ??= leaseGround(url));
      this.pending = true;
      const regions = changed.map((p, i) =>
        p
          ? bands(p, o.partialUploads === false ? undefined : this.patches[i])
          : [],
      );
      const reply = (data: GroundResult) => {
        this.pending = false;

        if (this.stopped) {
          data.images.flat().forEach((i) => i.close());
          return;
        }
        this.commit(
          patches,
          data.images.map((parts) => parts[0] ?? null),
          data.images,
          regions,
        );
        this.roads = data.roads;
        this.hits = data.hits;
        this.misses = data.misses;
        if (changed[1]) {
          this.vector = vector;
          this.triangles = data.triangles;
          this.project();
        }
        if (data.names.length) this.names = data.names;
      };
      const job: GroundJob = {
        archive: url,
        roadSource: o.roadSource
          ? new URL(o.roadSource, document.baseURI).href
          : undefined,
        bridgeStep: o.bridgeStep ?? 0,
        bands: regions,
        center: map.displayedCenter,
        width: f.width,
        patches: changed,
        vector,
        labels:
          o.appearance !== "world" &&
          o.labels !== false &&
          !this.patches.length,
      };
      w.submit(job, reply, (e) => this.fail(e));
    } catch (e) {
      this.fail(String(e));
    }
  }
  private fail(message: string) {
    this.failed = message;
    this.pending = false;
    this.dispose();
    this.bytes = 0;
    this.patches = [];
    this.mesh = undefined;
    this.uniforms = undefined;
  }
  dispose() {
    if (this.stopped) return;
    this.stopped = true;
    this.finish?.dispose();
    this.worker?.release();
    if (this.listening)
      this.field.map.engine.options.renderer.domElement.removeEventListener(
        "webglcontextrestored",
        this.restored,
      );
    this.field.map.engine.pool.cancel(this);
    this.labels.clean();
    if (this.mesh) {
      this.mesh.removeFromParent();
      this.mesh.geometry.dispose();
      this.mesh.material.dispose();
    }
    this.uniforms?.restore();
    for (const u of this.uniforms?.maps ?? []) {
      if (
        typeof ImageBitmap !== "undefined" &&
        u.value?.image instanceof ImageBitmap
      )
        u.value.image.close();
      u.value?.dispose();
    }
  }
}
