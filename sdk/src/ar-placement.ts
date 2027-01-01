import * as T from "three";

export interface ARAdjustment {
  widthM: number;
  yawDeg: number;
  offsetM: readonly [number, number, number];
}
function horizontal(m: T.Matrix4) {
  return m.elements.every(Number.isFinite) && m.elements[5] > 0.96;
}
// XRPlane polygons are in plane space, and may be concave.
function intersect(
  planes: XRPlaneSet,
  frame: XRFrame,
  ref: XRReferenceSpace,
  head: T.Matrix4,
) {
  const ray = new T.Ray(
    new T.Vector3().setFromMatrixPosition(head),
    new T.Vector3(0, 0, -1).transformDirection(head),
  );
  let nearest = Infinity,
    result: T.Vector3 | undefined;
  for (const plane of planes) {
    if (plane.orientation !== "horizontal") continue;
    const pose = frame.getPose(plane.planeSpace, ref);
    if (!pose) continue;
    const world = new T.Matrix4().fromArray(pose.transform.matrix);
    if (!horizontal(world)) continue;
    const local = ray.clone().applyMatrix4(world.clone().invert());
    if (local.direction.y >= -1e-5) continue;
    const t = -local.origin.y / local.direction.y;
    if (t <= 0 || t >= nearest) continue;
    const p = local.at(t, new T.Vector3()),
      points = plane.polygon;
    let inside = false;
    for (let i = 0, j = points.length - 1; i < points.length; j = i++) {
      const a = points[i],
        b = points[j];
      if (
        a.z > p.z !== b.z > p.z &&
        p.x < ((b.x - a.x) * (p.z - a.z)) / (b.z - a.z) + a.x
      )
        inside = !inside;
    }
    if (inside) {
      nearest = t;
      result = p.applyMatrix4(world);
    }
  }
  return result;
}

/** Parent a one metre, Y-up model to content. Positions use local XR metres. */
export class ARPlacement {
  readonly root = new T.Group();
  readonly content = new T.Group();
  private border = new T.LineLoop(
    new T.BufferGeometry().setFromPoints(
      [
        [-1, -1],
        [1, -1],
        [1, 1],
        [-1, 1],
      ].map(([x, z]) => new T.Vector3(x * 0.51, 0.003, z * 0.51)),
    ),
    new T.LineBasicMaterial({ color: 0x2de5ce }),
  );
  private waiting = false;
  private anchorYaw?: number;
  private source?: XRHitTestSource;
  private anchor?: XRAnchor;
  private generation = 0;
  private cleanup?: () => void;
  private pending = false;
  private manual = false;
  private fixed = false;
  private status:
    | "desktop"
    | "searching"
    | "hit"
    | "plane"
    | "manual"
    | "anchored"
    | "fixed"
    | "lost" = "desktop";
  get state() {
    return this.status;
  }
  get placed() {
    return this.fixed;
  }
  get widthM() {
    return this.content.scale.x;
  }
  constructor(widthM = 0.6) {
    this.root.add(this.content);
    this.content.add(this.border);
    this.adjust({ widthM });
  }
  adjust({
    widthM = this.widthM,
    yawDeg = T.MathUtils.radToDeg(this.content.rotation.y),
    offsetM = this.content.position.toArray(),
  }: Partial<ARAdjustment>) {
    if (
      widthM <= 0 ||
      offsetM.length !== 3 ||
      ![widthM, yawDeg, ...offsetM].every(Number.isFinite)
    )
      throw RangeError("AR adjustment");
    this.content.scale.setScalar(widthM);
    this.content.rotation.y = T.MathUtils.degToRad(yawDeg);
    this.content.position.fromArray(offsetM);
  }
  private release() {
    this.generation++;
    try {
      this.anchor?.delete();
    } catch {
      /* already ended */
    }
    this.anchor = undefined;
    this.anchorYaw = undefined;
    this.fixed = this.pending = false;
    this.border.visible = true;
  }
  reposition = (manual = this.manual) => {
    this.release();
    this.manual = manual;
    this.root.visible = false;
    this.status = "searching";
  };
  place = () => {
    if (!this.fixed && this.root.visible && this.status !== "desktop")
      this.pending = true;
  };
  private select = (event: XRInputSourceEvent) => {
    // Handheld and hand-only sessions may have neither DOM overlay nor squeeze.
    if (
      event.inputSource &&
      !event.inputSource.gamepad &&
      !event.frame.session.domOverlayState
    ) {
      if (this.fixed) return this.reposition();
      if (this.status === "searching") return this.reposition(true);
    }
    this.place();
  };
  private squeeze = () =>
    this.reposition(this.fixed ? this.manual : this.status === "searching");
  private reset = () => this.reposition();
  start(session: XRSession, ref: XRReferenceSpace) {
    this.stop();
    this.reposition(false);
    session.addEventListener("select", this.select);
    session.addEventListener("squeeze", this.squeeze);
    ref.addEventListener("reset", this.reset);
    session.addEventListener("end", this.stop);
    let active = true;
    this.cleanup = () => {
      active = false;
      session.removeEventListener("select", this.select);
      session.removeEventListener("squeeze", this.squeeze);
      session.removeEventListener("end", this.stop);
      ref.removeEventListener("reset", this.reset);
      try {
        this.source?.cancel();
      } catch {
        /* already ended */
      }
      this.source = undefined;
      this.waiting = false;
    };
    if (session.requestHitTestSource) {
      this.waiting = true;
      void session
        .requestReferenceSpace("viewer")
        .then((space) =>
          active ? session.requestHitTestSource!({ space }) : undefined,
        )
        .then((source) => {
          if (active) {
            this.source = source;
            this.waiting = false;
          } else source?.cancel();
        })
        .catch(() => {
          if (active) this.waiting = false;
        });
    }
  }
  private async pin(
    hit: XRHitTestResult | undefined,
    frame: XRFrame,
    ref: XRReferenceSpace,
  ) {
    const id = this.generation;
    try {
      const a = await (hit?.createAnchor
        ? hit.createAnchor()
        : frame.createAnchor?.(
            new XRRigidTransform(this.root.position, this.root.quaternion),
            ref,
          ));
      if (id === this.generation) this.anchor = a;
      else a?.delete();
    } catch {
      /* Retain the local pose. */
    }
  }
  update(frame: XRFrame, ref: XRReferenceSpace, viewer: XRViewerPose | null) {
    if (!this.cleanup) return;
    const commit = this.pending;
    this.pending = false;
    if (!viewer) {
      this.root.visible = false;
      this.status = "lost";
      return;
    }
    if (this.fixed) {
      const a = this.anchor;
      const pose = a && frame.getPose(a.anchorSpace, ref);
      this.root.visible = !a || !!pose;
      this.status = !a ? "fixed" : pose ? "anchored" : "lost";
      if (pose) {
        const m = new T.Matrix4().fromArray(pose.transform.matrix);
        this.root.position.setFromMatrixPosition(m);
        const angle = Math.atan2(m.elements[8], m.elements[10]);
        this.anchorYaw ??= this.root.rotation.y - angle;
        this.root.rotation.y = angle + this.anchorYaw;
      }
      return;
    }
    const head = new T.Matrix4().fromArray(viewer.transform.matrix);
    let hit: XRHitTestResult | undefined, point: T.Vector3 | undefined;
    if (!this.manual && this.source) {
      for (const h of frame.getHitTestResults(this.source)) {
        const pose = h.getPose(ref);
        if (!pose) continue;
        const m = new T.Matrix4().fromArray(pose.transform.matrix);
        if (horizontal(m)) {
          hit = h;
          point = new T.Vector3().setFromMatrixPosition(m);
          break;
        }
      }
    }
    let planes: XRPlaneSet | undefined;
    if (!this.manual && !point) {
      // Some runtimes expose the getter but throw when this feature is denied.
      try {
        planes = frame.detectedPlanes;
      } catch {}
      if (planes) point = intersect(planes, frame, ref, head);
    }
    const yaw = Math.atan2(head.elements[8], head.elements[10]);
    this.root.rotation.set(0, yaw, 0);
    if (this.manual || (!this.waiting && !this.source && !planes?.size)) {
      point = new T.Vector3(0, -0.38, -0.85)
        .applyQuaternion(this.root.quaternion)
        .add(new T.Vector3().setFromMatrixPosition(head));
      this.status = "manual";
    } else this.status = hit ? "hit" : point ? "plane" : "searching";
    this.root.visible = !!point;
    if (!point) return;
    this.root.position.copy(point);
    if (commit) {
      this.fixed = true;
      this.border.visible = false;
      this.status = "fixed";
      void this.pin(hit, frame, ref);
    }
  }
  stop = () => {
    this.cleanup?.();
    this.cleanup = undefined;
    this.release();
    this.status = "desktop";
    this.root.visible = true;
    this.root.position.set(0, 0, 0);
    this.root.quaternion.identity();
  };
  dispose() {
    this.stop();
    this.root.removeFromParent();
    this.border.geometry.dispose();
    this.border.material.dispose();
  }
}
