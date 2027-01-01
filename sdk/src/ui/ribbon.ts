import { Aurora } from "./effects.js";
import { Trajectory } from "./timeline.js";
import { simplify } from "./density.js";
import * as T from "three";
import type { Polyline, LayerStyle } from "./types.js";
import { Projection, type Sample } from "./path.js";
import { rad } from "../geo.js";

// Collection entries are immutable between commits. Share time indices across views.
const trajectories = new WeakMap<Polyline, Trajectory>();
export class Ribbon {
  private light?: Aurora;
  private track?: {
    f: Polyline;
    trajectory: Trajectory;
    cursor: T.Mesh<T.SphereGeometry, T.MeshBasicMaterial>;
    projection: Projection;
  };
  seek(time: number) {
    if (!this.track) return;
    const { trajectory, cursor, projection, f } = this.track;
    const { at, alongM } = trajectory.sample(time);
    this.progress.value = alongM;
    const p = projection.anchor({ at, height: f.height });
    cursor.visible = !!p;
    if (p) {
      cursor.position.copy(p);
      cursor.position.y += cursor.scale.x * 0.85;
    }
  }
  private clearCursor() {
    const c = this.track?.cursor;
    if (c) {
      c.removeFromParent();
      c.geometry.dispose();
      c.material.dispose();
    }
    this.track = undefined;
  }
  private progress = { value: 0 };
  private dash = { value: new T.Vector2() };
  private outline = { value: new T.Color() };
  private arrows = { value: 0 };
  private width = { value: 0 };
  private geometry = new T.BufferGeometry();
  private material = new T.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
    side: T.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -1,
    polygonOffsetUnits: -1,
  });
  readonly mesh = new T.Mesh(this.geometry, this.material);
  private path?: Polyline["path"];
  private key = "";
  runs: Sample[][] = [];
  total = 0;
  constructor(projection: Projection, localClip = false) {
    this.material.forceSinglePass = true;
    // Area outlines have a solid colour. Never run route dash, arrow
    // or progress logic on their fragments.
    if (localClip) {
      this.material.customProgramCacheKey = () => "solid-area-edge-v1";
      this.material.onBeforeCompile = (s) => {
        s.uniforms.halfWidth = this.width;
        s.vertexShader =
          "uniform float halfWidth; attribute vec3 offsetXZ;\n" +
          s.vertexShader.replace(
            "#include <begin_vertex>",
            "vec3 transformed=position+offsetXZ*halfWidth;",
          );
      };
    } else
      this.material.onBeforeCompile = (s) => {
        Object.assign(s.uniforms, {
          progress: this.progress,
          dash: this.dash,
          outline: this.outline,
          arrows: this.arrows,
          halfWidth: this.width,
        });
        s.vertexShader =
          "attribute vec2 route; varying vec2 vRoute; uniform float halfWidth; attribute vec3 offsetXZ;\n" +
          s.vertexShader.replace(
            "#include <begin_vertex>",
            "vec3 transformed=position+offsetXZ*halfWidth; vRoute=route;",
          );
        s.fragmentShader =
          "uniform float progress,arrows; uniform vec2 dash; uniform vec3 outline; varying vec2 vRoute;\n" +
          s.fragmentShader.replace(
            "#include <color_fragment>",
            `
 float d=vRoute.x, edge=abs(vRoute.y);
 if(dash.x>0. && mod(d,dash.x+dash.y)>dash.x)discard;
 if(d<progress)diffuseColor.rgb=mix(diffuseColor.rgb,vec3(.02,.68,.47),.87);
 if(edge>.68 || (arrows>0. && edge<.56 && abs(mod(d,arrows)/arrows-.57+edge*.24)<.04))diffuseColor.rgb=outline;`,
          );
      };
    projection.map.overlayArea.install(this.material, localClip);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 2;
  }
  update(
    pr: Projection,
    f: Polyline,
    s: LayerStyle,
    dist: number,
    active: boolean,
    alpha: number,
    epoch: number,
    still = false,
    detail = 1,
  ) {
    const style = s.polyline;
    this.width.value =
      dist * rad * (style?.widthDeg ?? 0.31) * (active ? 0.85 : 0.5);
    this.outline.value.set(style?.outline ?? "#ffffff");
    this.dash.value.set(style?.dash?.[0] ?? 0, style?.dash?.[1] ?? 0);
    this.arrows.value = f.arrows
      ? (this.width.value * 10) / pr.map.model.scale.x
      : 0;
    this.material.color.set(style?.color ?? "#0666ef");
    this.material.opacity = alpha;
    const key = JSON.stringify([epoch, f.height, detail]);
    if (this.path !== f.path || this.key !== key) {
      this.key = key;
      this.path = f.path;
      const { runs, total } = pr.route(f);
      this.runs = pr.map.surface.sample
        ? runs
        : runs.map((run) => simplify(run, detail));
      this.total = total;
      const xyz: number[] = [],
        route: number[] = [],
        offset: number[] = [],
        indices: number[] = [];
      for (const run of this.runs) {
        if (run.length < 2) continue;
        const normal = (i: number) => {
          const v = run[i + 1].p.clone().sub(run[i].p);
          return new T.Vector3(-v.z, 0, v.x).normalize();
        };
        let before = normal(0);
        run.forEach(({ p, d }, i) => {
          const after = i + 1 < run.length ? normal(i) : before;
          const n = after.clone().add(before).normalize();
          if (!n.lengthSq()) n.copy(after);
          n.divideScalar(Math.max(0.45, n.dot(after)));
          const j = xyz.length / 3;
          for (const side of [-1, 1]) {
            xyz.push(p.x, p.y, p.z);
            offset.push(n.x * side, 0, n.z * side);
            route.push(d, side);
          }
          if (i) indices.push(j - 2, j - 1, j, j, j - 1, j + 1);
          before = after;
        });
      }
      this.geometry.dispose();
      this.geometry.setAttribute(
        "position",
        new T.Float32BufferAttribute(xyz, 3),
      );
      this.geometry.setAttribute(
        "route",
        new T.Float32BufferAttribute(route, 2),
      );
      this.geometry.setAttribute(
        "offsetXZ",
        new T.Float32BufferAttribute(offset, 3),
      );
      this.geometry.setIndex(indices);
    }
    this.progress.value = this.total * (f.progress ?? 0);
    if (style?.aurora) {
      this.light ??= new Aurora(pr, this.geometry);
      this.light.update(pr, style.aurora, alpha, still);
    } else if (this.light) {
      this.light.dispose();
      this.light = undefined;
    }
    if (f.timesMs) {
      if (this.track?.f !== f) {
        this.clearCursor();
        const cursor = new T.Mesh(
          new T.SphereGeometry(1, 20, 12),
          new T.MeshBasicMaterial({ color: "#ff4924", transparent: true }),
        );
        cursor.renderOrder = 8;
        pr.map.annotations.add(cursor);
        let trajectory = trajectories.get(f);
        if (!trajectory) {
          trajectory = new Trajectory(f.path, f.timesMs);
          trajectories.set(f, trajectory);
        }
        this.track = { f, trajectory, cursor, projection: pr };
      }
      this.track.projection = pr;
      this.track.cursor.material.opacity = alpha;
      this.track.cursor.scale.setScalar(
        Math.max(0.012, this.width.value * 2.8),
      );
    } else if (this.track) this.clearCursor();

    return this.width.value;
  }
  dispose() {
    this.light?.dispose();
    this.clearCursor();
    this.mesh.removeFromParent();
    this.material.dispose();
    this.geometry.dispose();
  }
}
