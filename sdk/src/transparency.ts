import { FlatOrder } from "./flat-order.js";
import { projected, pack, elevationRange, type Region } from "./crop.js";
import * as T from "three";
import type { MapObject } from "./engine.js";

// Keep the host's normal opaque depth buffer. Each rank writes the actual
// depth of its sampled surface so opaque objects between boards still occlude it.
function slices(
  count: number,
  cropped: boolean,
  stride: number,
  fused: boolean,
) {
  const colors: string[] = [];
  const uniforms: Record<string, T.IUniform> = {};
  let declarations = "",
    reads = "",
    pick = "";
  for (let i = 0; i < count; i++) {
    const page = Math.floor(i / stride);
    if (i % stride === 0) {
      uniforms["color" + page] = { value: null };
      uniforms["depth" + page] = { value: null };
      declarations +=
        "uniform sampler2D color" + page + ",depth" + page + ";\n";
    }
    if (cropped) {
      uniforms["origin" + i] = { value: new T.Vector2() };
      uniforms["bounds" + i] = { value: new T.Vector4() };
      declarations +=
        "uniform vec2 origin" + i + ";uniform vec4 bounds" + i + ";\n";
      reads += `ivec2 q${i}=p-ivec2(origin${i});
      bool inside${i}=all(greaterThanEqual(q${i},ivec2(bounds${i}.xy)))&&all(lessThan(q${i},ivec2(bounds${i}.zw)));
      float z${i}=inside${i}?texelFetch(depth${page},q${i},0).r:1.;\n`;
    } else reads += "float z" + i + "=texelFetch(depth" + i + ",p,0).r;\n";
    colors.push(
      `vec4 c${i}=z${i}<1.?linearToOutputTexel(texelFetch(color${page},${cropped ? "q" + i : "p"},0)):vec4(0.);`,
    );
    pick +=
      "if(id==" +
      i +
      ") c=texelFetch(color" +
      page +
      "," +
      (cropped ? "q" + i : "p") +
      ",0);\n";
  }
  const sort = Array.from({ length: count }, (_, i) => {
    const rank = Array.from({ length: count }, (_, j) =>
      i === j ? "0" : "int(z" + j + (j < i ? ">=" : ">") + "z" + i + ")",
    ).join("+");
    return "if((" + rank + ")==rank){id=" + i + ";z=z" + i + ";}";
  }).join("\n");
  // Source-over in output colour space. Each layer contributes its alpha
  // times the transmittance of every layer in front, including stable ties.
  const combine = colors
    .map((_, i) => {
      const weight = colors
        .map((_, j) =>
          i === j ? "" : `*(z${j}${j > i ? "<=" : "<"}z${i}?1.-c${j}.a:1.)`,
        )
        .join("");
      return `sum+=vec4(c${i}.rgb,1.)*(c${i}.a${weight});`;
    })
    .join("\n");
  return Array.from({ length: fused ? 1 : count }, (_, rank) => {
    const material = new T.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      premultipliedAlpha: fused,
      toneMapped: false,
      uniforms: {
        ...uniforms,
        rank: { value: rank },
        clipRect: { value: new T.Vector4(1, 1, 0, 0) },
      },
      vertexShader:
        "uniform vec4 clipRect;void main(){gl_Position=vec4(position.xy*clipRect.xy+clipRect.zw,0.,1.);}",
      fragmentShader:
        declarations +
        `
 uniform int rank;
 void main(){
 ivec2 p=ivec2(gl_FragCoord.xy);
 ${reads}
 ${
   fused
     ? `
 ${colors.join("\n")}
 vec4 sum=vec4(0.);
 ${combine}
 gl_FragColor=sum;
 `
     : `
 int id=-1;float z=1.;
 ${sort}
 if(z>=1.)discard;
 vec4 c=vec4(0.);
 ${pick}
 gl_FragDepth=z;
 gl_FragColor=c;
 #include <colorspace_fragment>
 `
 }
 }`,
    });
    const mesh = new T.Mesh(new T.PlaneGeometry(2, 2), material);
    mesh.frustumCulled = false;
    mesh.layers.enableAll();
    mesh.renderOrder = -1000 + rank;
    return mesh;
  });
}
type Pass = { map: MapObject; roots: T.Object3D[] };
type Hook = {
  members: Set<Transparency>;
  before: T.Scene["onBeforeRender"];
  after: T.Scene["onAfterRender"];
  installedBefore?: T.Scene["onBeforeRender"];
  installedAfter?: T.Scene["onAfterRender"];
};
const hooks = new WeakMap<T.Scene, Hook>();
export class Transparency {
  private host?: T.Scene;
  private stage = new T.Scene();
  private targets: T.WebGLRenderTarget[] = [];
  private planes: ReturnType<typeof slices> = [];
  private hidden: T.Object3D[] = [];
  private active: MapObject[] = [];
  private lastUsed = 0;
  private flat = new FlatOrder();
  private regions: Region[] = [];
  private perLayer: ReturnType<typeof pack>[] = [];

  private plan = "";
  resolves = 0;
  mode: "limit" | "direct" | "split" | "crop" | "full" = "direct";
  get fragments() {
    return this.mode === "split" ? this.flat.count : 0;
  }
  get bytes() {
    return this.targets.reduce((size, t) => size + t.width * t.height * 8, 0);
  }
  layers = 0;
  constructor(
    private gl: T.WebGLRenderer,
    public full = false,
  ) {
    this.stage.matrixWorldAutoUpdate = false;
  }
  update(root: T.Object3D, maps: Set<MapObject>) {
    this.active = [];
    for (const m of maps)
      if (
        m.priority !== -Infinity &&
        m.content.visible &&
        ((m.layerStack.active && m.layerStack.surfaces.length > 0) ||
          (m.land.visible && m.land.material.transparent) ||
          (m.model.visible &&
            (m.city.active.size || m.hasVectorBuildings) &&
            m.layerStack.buildingAlpha *
              m.opacity.map *
              m.opacity.layer("plateau") <
              1))
      )
        this.active.push(m);
    if (this.targets.length && performance.now() - this.lastUsed > 1500)
      this.release();
    if (this.active.length < 2) {
      this.resolves = 0;
      this.layers = 0;
      this.mode = "direct";
      if (this.flat.count) this.flat.dispose();
      this.detach();
      return;
    }
    let host = root;
    while (host.parent && !(host instanceof T.Scene)) host = host.parent;
    if (this.host !== host) this.detach();
    if (!this.host && host instanceof T.Scene) {
      this.host = host;
      let h = hooks.get(host);
      if (!h) {
        const hook: Hook = {
          members: new Set(),
          before: host.onBeforeRender,
          after: host.onAfterRender,
        };
        hooks.set(host, hook);
        h = hook;
        hook.installedBefore = host.onBeforeRender = function (...args) {
          hook.before.apply(this, args);
          for (const service of hook.members)
            if (service.gl === args[0])
              service.prepare(this as T.Scene, args[2]);
        };
        hook.installedAfter = host.onAfterRender = function (...args) {
          for (const service of hook.members) service.restore();
          hook.after.apply(this, args);
        };
      }
      h.members.add(this);
    }
  }
  private prepare(scene: T.Scene, camera: T.Camera) {
    this.resolves = 0;
    this.layers = 0;
    this.mode = "direct";
    if (this.active.length < 2) return;
    const eyes = camera instanceof T.ArrayCamera ? camera.cameras : [camera];
    const ranges = this.active.map(elevationRange);
    const overlap = new Set<MapObject>();
    const views = eyes.map((eye) => {
      const boxes = this.active.map((m, i) => projected(m, eye, ranges[i]));
      boxes.forEach((box, i) => {
        for (let j = 0; j < i; j++)
          if (box.intersectsBox(boxes[j])) {
            overlap.add(this.active[i]);
            overlap.add(this.active[j]);
          }
      });
      return { eye, boxes };
    });
    if (!overlap.size) return;
    const maps = [...overlap];
    const planes = maps.flatMap((m) =>
      [
        ...(m.land.visible && m.land.material.transparent ? [m.land] : []),
        ...m.layerStack.surfaces,
      ].map((land) => ({ land, quad: m.surface.flat })),
    );
    const needsDepth = maps.some(
      (m) =>
        m.surface.sample ||
        (m.annotations.visible && m.annotations.children.length) ||
        (m.model.visible &&
          (m.city.active.size || m.hasVectorBuildings) &&
          m.opacity.map *
            m.opacity.layer("plateau") *
            m.layerStack.buildingAlpha <
            1),
    );
    if (
      !this.full &&
      !needsDepth &&
      planes.length > 1 &&
      this.flat.prepare(planes, eyes)
    ) {
      if (this.targets.length) this.release();
      this.layers = planes.length;
      this.mode = "split";
      for (const { land } of planes) {
        land.visible = false;
        this.hidden.push(land);
      }
      this.flat.show(scene);
      return;
    }
    const passes: Pass[] = [];
    for (const map of overlap) {
      const ground = map.land.visible && map.land.material.transparent;
      const buildings =
        map.model.visible &&
        (map.city.active.size || map.hasVectorBuildings) &&
        map.layerStack.buildingAlpha *
          map.opacity.map *
          map.opacity.layer("plateau") <
          1;
      const overlay =
        map.annotations.visible && map.annotations.children.length
          ? [map.annotations]
          : [];
      if (map.layerStack.active) {
        if (ground) passes.push({ map, roots: [map.land] });
        for (const sheet of map.layerStack.surfaces)
          passes.push({ map, roots: [sheet] });
        if (buildings) passes.push({ map, roots: [map.model] });
        if (overlay.length) passes.push({ map, roots: overlay });
      } else if (ground && buildings && map.opacity.layer("plateau") === 1)
        passes.push({ map, roots: [map.land, map.model, ...overlay] });
      else {
        if (ground) passes.push({ map, roots: [map.land, ...overlay] });
        if (buildings) passes.push({ map, roots: [map.model] });
      }
    }
    const gl = this.gl,
      n = passes.length;
    if (n < 2) return;
    // Pack multiple passes vertically into each color/depth pair when there
    // are more sheets than texture units. Each eye keeps integer offsets.
    const stride = Math.ceil(n / Math.floor(gl.capabilities.maxTextures / 2));
    if (n > 24) {
      this.mode = "limit";
      return;
    }
    this.layers = n;
    this.lastUsed = performance.now();
    const output = gl.getRenderTarget(),
      xr = gl.xr.enabled,
      clear = gl.autoClear,
      alpha = gl.getClearAlpha();
    const size = output
      ? new T.Vector2(output.width, output.height)
      : gl.getDrawingBufferSize(new T.Vector2());
    const rects = views.map(({ eye, boxes }) => {
      const box = new T.Box2();
      boxes.forEach((b, i) => {
        if (overlap.has(this.active[i])) box.union(b);
      });
      const viewport =
        camera instanceof T.ArrayCamera
          ? ((eye as T.PerspectiveCamera).viewport ??
            new T.Vector4(0, 0, size.x, size.y))
          : gl.getCurrentViewport(new T.Vector4());
      return { eye, box, viewport };
    });
    this.regions = [];
    this.mode = "full";
    const layerPacks =
      this.full && stride === 1
        ? []
        : passes.map(({ map, roots }) => {
            const index = this.active.indexOf(map);
            const sheet =
              map.layerStack.active &&
              roots.length === 1 &&
              (roots[0] === map.land || map.layerStack.sheet(roots[0]))
                ? roots[0]
                : undefined;
            return pack(
              rects.map((v, k) => ({
                ...v,
                box: this.full
                  ? new T.Box2(new T.Vector2(-1, -1), new T.Vector2(1, 1))
                  : sheet
                    ? projected(map, v.eye, ranges[index], sheet)
                    : views[k].boxes[index],
              })),
            );
          });
    const cropped =
      layerPacks.length > 0 &&
      layerPacks.every(
        (a) =>
          a.width <= gl.capabilities.maxTextureSize &&
          a.height <= gl.capabilities.maxTextureSize,
      ) &&
      (stride > 1 ||
        layerPacks.reduce((total, a) => total + a.width * a.height, 0) <
          n * size.x * size.y);
    const pages: { width: number; height: number }[] = [];
    if (stride > 1 && !cropped) {
      this.mode = "limit";
      return;
    }
    if (cropped) {
      for (const [i, a] of layerPacks.entries()) {
        const page = (pages[Math.floor(i / stride)] ??= {
          width: 1,
          height: 0,
        });
        for (const r of a.regions) {
          r.scissor.y += page.height;
          r.viewport.y += page.height;
          r.origin.y -= page.height;
        }
        page.width = Math.max(page.width, a.width);
        // An offscreen sheet has no eye rectangles. Its uniforms reject all
        // samples, but an otherwise empty texture page must still be valid.
        page.height += Math.max(1, a.height);
        if (page.height > gl.capabilities.maxTextureSize) {
          this.mode = "limit";
          return;
        }
      }
      this.regions = pack(rects).regions;
      this.mode = this.full ? "full" : "crop";
    }
    this.perLayer = layerPacks;
    // The fused resolve cannot interleave with depth already written by the host.
    // Never use it when rendering on top of a pre-filled buffer or an opaque object.
    let fused =
      !this.full &&
      gl.autoClear &&
      gl.autoClearDepth &&
      !gl.xr.isPresenting &&
      !scene.overrideMaterial;
    if (fused)
      scene.traverseVisible((o) => {
        const mat = (o as T.Mesh).material;
        if (
          mat &&
          (Array.isArray(mat)
            ? mat.some((m) => m.visible && m.depthWrite)
            : mat.visible && mat.depthWrite)
        )
          fused = false;
      });
    const plan = [n, stride, cropped, fused].join();
    this.resolves = fused ? 1 : n;
    if (!this.planes.length || plan !== this.plan) {
      this.plan = plan;

      this.clearPlanes();
      while (this.targets.length > Math.ceil(n / stride))
        this.targets.pop()!.dispose();
      this.planes = slices(n, cropped, stride, fused);
      if (cropped)
        for (const p of this.planes)
          p.onBeforeRender = (_renderer, _scene, eye) => {
            const r = this.regions.find((r) => r.eye === eye);
            const u = p.material.uniforms;
            if (r) u.clipRect.value.copy(r.clip);
            else u.clipRect.value.set(0, 0, 0, 0);
            this.perLayer.forEach(({ regions }, i) => {
              const entry = regions.find((r) => r.eye === eye);
              const bounds = u["bounds" + i].value;
              if (entry) {
                const { x, y, z, w } = entry.scissor;
                bounds.set(x, y, x + z, y + w);
                u["origin" + i].value.copy(entry.origin);
              } else bounds.set(0, 0, 0, 0);
            });
            p.material.uniformsNeedUpdate = true;
          };
    }
    const lights: T.Object3D[] = [];
    scene.traverseVisible((o) => {
      if (o instanceof T.Light) lights.push(o);
    });
    this.stage.environment = scene.environment;
    try {
      gl.xr.enabled = false;
      gl.setClearAlpha(0);
      gl.autoClear = false;
      for (const [i, { roots }] of passes.entries()) {
        const atlas = cropped ? layerPacks[i] : undefined;
        const page = Math.floor(i / stride);
        const width = pages[page]?.width ?? size.x,
          height = pages[page]?.height ?? size.y;
        const rt = (this.targets[page] ??= new T.WebGLRenderTarget(
          width,
          height,
          {
            depthTexture: new T.DepthTexture(width, height),
            colorSpace: T.SRGBColorSpace,
            minFilter: T.NearestFilter,
            magFilter: T.NearestFilter,
          },
        ));
        rt.setSize(width, height);
        const uniforms = this.planes[0].material.uniforms;
        uniforms["color" + page].value = rt.texture;
        uniforms["depth" + page].value = rt.depthTexture;
        const saved = new Map<T.Material, [boolean, T.Blending]>();
        // Borrow world transforms and lights without changing parent links.
        this.stage.children = [...roots, ...lights];
        try {
          for (const root of roots)
            root.traverseVisible((o) => {
              if (o instanceof T.Mesh)
                for (const mat of [o.material].flat())
                  if (!saved.has(mat)) {
                    saved.set(mat, [mat.depthWrite, mat.blending]);
                    mat.depthWrite = true;
                    mat.blending = T.NoBlending;
                  }
            });
          rt.viewport.set(0, 0, width, height);
          rt.scissorTest = false;
          gl.setRenderTarget(rt);
          if (i % stride === 0) gl.clear();
          if (!atlas) gl.render(this.stage, camera);
          else
            for (const r of atlas.regions) {
              rt.scissorTest = true;
              rt.viewport.copy(r.viewport);
              rt.scissor.copy(r.scissor);
              gl.setRenderTarget(rt);
              // Keep the original projection and shift by whole pixels. Avoid a
              // second camera world update that would undo the XR parent transform.
              const auto = r.eye.matrixWorldAutoUpdate;
              try {
                r.eye.matrixWorldAutoUpdate = false;
                gl.render(this.stage, r.eye);
              } finally {
                r.eye.matrixWorldAutoUpdate = auto;
              }
            }
        } finally {
          for (const [mat, [depth, blend]] of saved) {
            mat.depthWrite = depth;
            mat.blending = blend;
          }
          this.stage.children = [];
        }
      }
    } finally {
      gl.setRenderTarget(output);
      gl.xr.enabled = xr;
      gl.autoClear = clear;
      gl.setClearAlpha(alpha);
    }
    for (const { roots } of passes)
      for (const root of roots) {
        root.visible = false;
        this.hidden.push(root);
      }
    scene.add(...this.planes);
  }
  private restore() {
    this.flat.hide();
    for (const root of this.hidden) root.visible = true;
    this.hidden.length = 0;
    for (const m of this.planes) m.removeFromParent();
  }
  private clearPlanes() {
    for (const p of this.planes) {
      p.geometry.dispose();
      p.material.dispose();
    }
    this.planes = [];
  }
  private release() {
    this.clearPlanes();
    for (const t of this.targets) t.dispose();
    this.targets = [];
  }
  private detach() {
    const host = this.host;
    if (!host) return;
    const h = hooks.get(host)!;
    h.members.delete(this);
    if (!h.members.size) {
      if (host.onBeforeRender === h.installedBefore)
        host.onBeforeRender = h.before;
      if (host.onAfterRender === h.installedAfter) host.onAfterRender = h.after;
      hooks.delete(host);
    }
    this.host = undefined;
  }
  dispose() {
    this.restore();
    this.flat.dispose();
    this.release();
    this.detach();
    this.active = [];
  }
}
