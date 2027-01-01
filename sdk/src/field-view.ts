import {
  Group,
  Quaternion,
  Vector3,
  type PerspectiveCamera,
  type Texture,
} from "three";
import type { Character } from "./field-actor.js";
import type { GeoField } from "./field.js";
import type { Point } from "./geo.js";
import { coverage } from "./pan.js";
/** Parent the camera under this rig. XR supplies its own eye pose and height. */
export class FieldRig extends Group {
  private inverseParent = new Quaternion();
  pitch = 0;
  private origin = new Vector3();
  private trackedYaw = 0;
  private lift = 0;
  private offset = new Vector3();
  /** Capture one local-floor pose. Subsequent head motion remains unmodified. */
  calibrateXR(seated = false, eyeHeight = 1.6) {
    if (!Number.isFinite(eyeHeight) || eyeHeight <= 0)
      throw RangeError("eyeHeight");
    const pose = this.camera.position;
    const forward = this.offset
      .set(0, 0, -1)
      .applyQuaternion(this.camera.quaternion);
    this.trackedYaw =
      Math.hypot(forward.x, forward.z) > 0.001
        ? Math.atan2(forward.x, -forward.z)
        : 0;
    this.origin.copy(pose);
    this.lift = seated ? eyeHeight - pose.y : 0;
  }
  /** Unit-scale rig with its parent at the board centre. */
  tabletopXR(distance = 1.25, drop = 0.62) {
    this.rotation.set(0, this.trackedYaw, 0);
    this.position
      .set(0, drop, distance)
      .sub(this.offset.copy(this.origin).applyQuaternion(this.quaternion));
  }
  clearXR() {
    this.lift = this.trackedYaw = 0;
    this.origin.setScalar(0);
  }
  constructor(readonly camera: PerspectiveCamera) {
    super();
    this.add(camera);
  }
  follow(actor: Character, xr = false, distance = 0) {
    const p = actor.position;
    const root = actor.field.root;
    root.localToWorld(this.position.copy(p));
    root.getWorldQuaternion(this.quaternion);
    if (this.parent) {
      this.parent.worldToLocal(this.position);
      this.quaternion.premultiply(
        this.parent.getWorldQuaternion(this.inverseParent).invert(),
      );
    }
    this.rotateY(-actor.yaw);
    if (xr) {
      this.rotateY(this.trackedYaw);
      this.position.sub(
        this.offset
          .set(this.origin.x, 0, this.origin.z)
          .applyQuaternion(this.quaternion),
      );
      this.position.y += this.lift;
    } else {
      this.camera.position.set(
        0,
        actor.height - 0.08 + distance * 0.35,
        distance,
      );
      this.camera.rotation.set(this.pitch, 0, 0);
    }
  }
}
type Ground = { texture?: Texture; canvas: HTMLCanvasElement };
const grounds = new WeakMap<GeoField, Ground>();
/** Raster frames live only on the GPU. Read the visible centre once per frame image. */
function readGround(field: GeoField, texture: Texture) {
  let ground = grounds.get(field);
  if (ground?.texture === texture) return ground.canvas;
  const renderer = field.map.engine.options.renderer,
    gl = renderer.getContext() as WebGL2RenderingContext,
    source = (
      renderer.properties.get(texture) as { __webglTexture?: WebGLTexture }
    ).__webglTexture;
  if (!source || gl.isContextLost()) return ground?.canvas;
  const { width } = texture.image as { width: number },
    size = Math.round(width / coverage),
    start = Math.round((width - size) / 2),
    row = size * 4,
    pixels = new Uint8Array(row * size),
    previous = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    target = gl.createFramebuffer();
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, target);
  gl.framebufferTexture2D(
    gl.READ_FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    source,
    0,
  );
  gl.readPixels(start, start, size, size, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, previous);
  gl.deleteFramebuffer(target);
  if (!ground)
    grounds.set(field, (ground = { canvas: document.createElement("canvas") }));
  ground.canvas.width = ground.canvas.height = size;
  const image = new ImageData(size, size);
  // WebGL rows start at the bottom.
  for (let y = 0; y < size; y++)
    image.data.set(
      pixels.subarray((size - 1 - y) * row, (size - y) * row),
      y * row,
    );
  ground.canvas.getContext("2d")!.putImageData(image, 0, 0);
  ground.texture = texture;
  return ground.canvas;
}
export function drawMinimap(
  ctx: CanvasRenderingContext2D,
  field: GeoField,
  actor: Character,
  marker = actor.position,
  heading = actor.yaw,
) {
  const { width: w, height: h } = ctx.canvas,
    texture = field.map.land.material.map;
  ctx.save();
  ctx.fillStyle = "#dbe9df";
  ctx.fillRect(0, 0, w, h);
  if (texture?.image) {
    if (texture.source.dataReady) {
      const img = texture.image as HTMLCanvasElement;
      const s = img.width / coverage;
      ctx.drawImage(
        img,
        (img.width - s) / 2,
        (img.height - s) / 2,
        s,
        s,
        0,
        0,
        w,
        h,
      );
    } else {
      const img = readGround(field, texture);
      if (img) ctx.drawImage(img, 0, 0, w, h);
    }
  }
  ctx.fillStyle = "#136763";
  for (const a of field.actors)
    if (a !== actor && field.contains(a.position))
      ctx.fillRect(
        (a.position.x / field.width + 0.5) * w - 1,
        (a.position.z / field.width + 0.5) * h - 1,
        2,
        2,
      );
  ctx.translate(
    (marker.x / field.width + 0.5) * w,
    (marker.z / field.width + 0.5) * h,
  );
  ctx.rotate(heading);
  ctx.beginPath();
  ctx.moveTo(0, -13);
  ctx.lineTo(9, 10);
  ctx.lineTo(0, 6);
  ctx.lineTo(-9, 10);
  ctx.closePath();
  ctx.fillStyle = "#ea542c";
  ctx.strokeStyle = "white";
  ctx.lineWidth = 3;
  ctx.stroke();
  ctx.fill();
  ctx.restore();
}
export function minimapPoint(field: GeoField, u: number, v: number): Point {
  return field.toGeo(
    new Vector3((u - 0.5) * field.width, 0, (v - 0.5) * field.width),
  );
}
