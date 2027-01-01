// Minimal examples. Use an existing MapObject and the application's frame loop.
import { createField, type Character, type GeoField } from "amenonu/field";
import type { MapObject, Point } from "amenonu";
import { Mesh, MeshBasicMaterial, Vector3 } from "three";

export async function openCity(map: MapObject) {
  const field = await createField(map, {
    stream: true,
    worker: true,
    asyncPreparation: true,
  });
  // After data has arrived call field.update(deltaSeconds) before rendering.
  return field;
}
export async function chooseRoute(
  field: GeoField,
  actor: Character,
  target: Point,
  signal?: AbortSignal,
) {
  const end = field.nearest(target, 8, actor);
  if (!end) return false;
  return actor.goToAsync(end, signal);
}
export async function showWalkingArea(field: GeoField, signal?: AbortSignal) {
  const geometry = await field.navigationSurfaceAsync(undefined, signal);
  const material = new MeshBasicMaterial({
    color: 0x008b78,
    transparent: true,
    opacity: 0.28,
    depthWrite: false,
  });
  const overlay = new Mesh(geometry, material);
  overlay.position.y = 0.09;
  field.root.add(overlay);
  return () => {
    overlay.removeFromParent();
    geometry.dispose();
    material.dispose();
  };
}
export function simulatePeople(field: GeoField, count = 1000) {
  const crowd = field.createCrowd({
    center: field.map.displayedCenter,
    radius: field.width * 0.34,
    count,
    optimized: true,
  });
  return crowd;
}
export function flyOver(field: GeoField, metres = 1200, speed = 40) {
  const finish = field.toGeo(new Vector3(metres, 0, 0));
  field.diveIn();
  const trip = field.journey([finish], speed);
  // Each frame after field.update(dt): const local = trip.advance(dt)
  // Use field.root.localToWorld(local) for the observer, and field.diveOut() to exit.
  return trip;
}
export function followPosition(field: GeoField, coordinates: Point) {
  // For an application-supplied position stream. Use instead of automatic actor tracking.
  field.stream.track(coordinates);
  return field.root.localToWorld(field.toLocal(coordinates));
}

// Preview a route without moving the actor. Rebuild the preview after a view change.
export async function previewRoute(
  field: GeoField,
  actor: Character,
  target: Point,
  signal?: AbortSignal,
) {
  const points = await field.pathAsync(
    actor.coordinates,
    target,
    actor,
    signal,
  );
  return points.map(([x, z]) =>
    field.root.localToWorld(new Vector3(x, field.ground(x, z) + 0.15, z)),
  );
}

// Cancel superseded previews when the user points at another destination.
export function destinationPicker(field: GeoField, actor: Character) {
  let previous: AbortController | undefined;
  return {
    async select(point: Point) {
      previous?.abort();
      previous = new AbortController();
      return chooseRoute(field, actor, point, previous.signal);
    },
    dispose() {
      previous?.abort();
      actor.stop();
    },
  };
}

// The caller owns the camera and render loop. Pass delta seconds, not milliseconds.
export function followWaypoints(
  field: GeoField,
  camera: import("three").PerspectiveCamera,
  points: Point[],
) {
  const trip = field.journey(points, 40);
  const position = camera.position.clone(),
    rotation = camera.quaternion.clone();
  const oldFar = camera.far;
  field.diveIn();
  camera.far = field.width;
  camera.updateProjectionMatrix();
  return {
    frame(dt: number) {
      field.update(dt, trip.position);
      const ground = field.root.localToWorld(trip.advance(dt));
      const world = ground.clone().add(new Vector3(0, 120, 60));
      camera.position.copy(camera.parent?.worldToLocal(world) ?? world);
      camera.lookAt(ground);
      return {
        done: trip.done,
        metres: trip.metres,
        waiting: trip.waitingFrames,
        stream: field.stream.metrics,
      };
    },
    dispose() {
      field.diveOut();
      camera.position.copy(position);
      camera.quaternion.copy(rotation);
      camera.far = oldFar;
      camera.updateProjectionMatrix();
    },
  };
}

import { FieldWalk, walkingRouteAsync, type WalkingLink } from "amenonu/field";

// Supply noded lines in WGS84 spanning adjacent fields.
export async function followRoads(
  actor: Character,
  links: WalkingLink[],
  to: Point,
  signal?: AbortSignal,
) {
  const route = await walkingRouteAsync(
    links,
    actor.coordinates,
    to,
    { roadPenalty: 2, avoidSteps: true },
    signal,
  );
  if (route.points.length < 2) return;
  const walk = new FieldWalk(actor, route.points);
  // After each field.update(dt), call walk.update() and check walk.status.
  return walk;
}

export function exampleRoads(
  archive: string,
  from: Point,
  avoidSteps: boolean,
  signal: AbortSignal,
) {
  return new Promise<import("amenonu/field").WalkingRoute>(
    (resolve, reject) => {
      signal.throwIfAborted();
      const worker = new Worker(new URL("./roads-worker.js", import.meta.url), {
        type: "module",
      });
      function close() {
        worker.terminate();
        signal.removeEventListener("abort", abort);
      }
      function abort() {
        close();
        reject(signal.reason);
      }
      signal.addEventListener("abort", abort, { once: true });
      worker.onmessage = ({ data }) => {
        close();
        if (data.error) reject(Error(data.error));
        else resolve(data.route);
      };
      worker.onerror = (e) => {
        close();
        reject(Error(e.message));
      };
      worker.postMessage({
        archive: new URL(archive, location.href).href,
        from,
        avoidSteps,
      });
    },
  );
}

// Connect two neighbouring sets of linework via an identical junction coordinate.
export function compareFootways(avoidSteps: boolean, signal?: AbortSignal) {
  const a: Point = [139.76, 35.68];
  const b: Point = [139.763, 35.68];
  const c: Point = [139.766, 35.68];
  const west: WalkingLink[] = [{ kind: "footway", points: [a, b] }];
  const east: WalkingLink[] = [
    { kind: "steps", points: [b, c] },
    { kind: "footway", points: [b, [139.7645, 35.6815], c] },
  ];
  return walkingRouteAsync([...west, ...east], a, c, { avoidSteps }, signal);
}

export function streetDetail(field: GeoField, player: Character) {
  field.setGround({
    appearance: "hybrid",
    quality: "high",
    anisotropy: 4,
    textureBudgetMiB: 24,
    labels: true,
    vector: true,
  });
  field.diveIn(player);
}

export function osakaStreets(field: GeoField, player: Character) {
  field.setGround({
    appearance: "hybrid",
    quality: "high",
    roadSource: "./data/osaka-roads.json",
    bridgeStep: 0,
    partialUploads: true,
  });
  field.diveIn(player);
}
