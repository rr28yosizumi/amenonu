import { WalkGrid, type Projection, type Body } from "./field-grid.js";
import type { Point } from "./geo.js";
export type Preparation = { meshes: Projection[]; lattice?: Float32Array };
export type Prepared = {
  mask: Uint8Array;
  height: Float32Array;
  count: number;
};
export type Job = Preparation | { body: Body; points?: [Point, Point] };
export type SurfaceBuffers = { positions: Float32Array; indices: Uint32Array };
export type Snapshot = ReturnType<WalkGrid["snapshot"]>;
export type Request = {
  id: number;
  revision: number;
  job: Job;
  grid?: Snapshot;
};
export type Response = {
  id: number;
  bytes: number;
  error?: string;
  result?: Prepared | SurfaceBuffers | Point[];
};
export function buildSurface(grid: WalkGrid, body: Body): SurfaceBuffers {
  const { n, cell, width } = grid,
    vertices: number[] = [],
    indices: number[] = [];
  const r = Math.max(0.25, body.radius),
    limit = 2 * r * Math.tan((body.maxSlope * Math.PI) / 180);
  function can(x: number, z: number) {
    if (!grid.free(x, z, body.radius)) return false;
    const dx = grid.height(x + r, z) - grid.height(x - r, z),
      dz = grid.height(x, z + r) - grid.height(x, z - r);
    return dx * dx + dz * dz <= limit * limit;
  }
  for (let j = 0; j < n; j++) {
    const z = grid.coord(j);
    for (let i = 0; i < n;) {
      if (!can(grid.coord(i), z)) {
        i++;
        continue;
      }
      const start = i++;
      while (i < n && i - start < 8 && can(grid.coord(i), z)) i++;
      const v = vertices.length / 3;
      for (const y of [z - cell / 2, z + cell / 2])
        for (const x of [start * cell - width / 2, i * cell - width / 2])
          vertices.push(x, grid.height(x, y), y);
      indices.push(v, v + 2, v + 1, v + 1, v + 2, v + 3);
    }
  }
  return {
    positions: new Float32Array(vertices),
    indices: new Uint32Array(indices),
  };
}
export function prepare(grid: WalkGrid, job: Preparation) {
  if (job.lattice) grid.terrain(job.lattice);
  const start = grid.triangles;
  for (const mesh of job.meshes) grid.applyProjection(mesh);
  return grid.triangles - start;
}
export function calculate(grid: WalkGrid, job: Job) {
  if ("meshes" in job) {
    const count = prepare(grid, job);
    return { ...grid.snapshot(), count };
  }
  const { points, body } = job;
  return points
    ? grid.route(points[0], points[1], body)
    : buildSurface(grid, body);
}
