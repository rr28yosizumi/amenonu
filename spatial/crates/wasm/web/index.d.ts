export default function init(options?: { module_or_path: BufferSource | URL | Response | WebAssembly.Module }): Promise<{ readonly memory: WebAssembly.Memory }>;
export type Grid = { type: "square"; center: [number, number]; size: number; rings: number }
  | { type: "jis-mesh"; size: 250 | 500 | 1000 }
  | { type: "h3"; resolution: number };
export interface Dataset {
  schemaVersion: "1.0";
  crs: "OGC:CRS84";
  grid: Grid;
  metric: { name: string; unit: string; aggregation: "count" | "sum" | "mean" | "min" | "max" };
  time?: { startMs: number; endMs: number };
  cells: { id: string; value: number | null }[];
}
export interface Point { lon: number; lat: number; value?: number | null; timeMs?: number | null }
export interface Options { maxCells?: number }
export interface CubeConfig {
  dataset: Dataset;
  timeStepMs?: number;
  vertical?: { minM: number; maxM: number; stepM: number; reference: string };
}
export interface Cube {
  schemaVersion: "atlas-cube/1.0";
  config: CubeConfig;
  cells: { id: string; timeIndex: number; zIndex: number; value: number | null }[];
}
export interface Sample extends Point { altitudeM?: number | null }
export class Aggregator<C extends Dataset | CubeConfig = Dataset> {
  constructor(config: C, options?: Options);
  push(point: C extends CubeConfig ? Sample : Point): void;
  pushBatch(points: ReadonlyArray<C extends CubeConfig ? Sample : Point>): void;
  pushNDJSON(text: string): void;
  stats(): { included: number; outside: number; outOfTime: number; missing: number };
  finish(): C extends CubeConfig ? Cube : Dataset;
  free(): void;
}
export function aggregate(config: CubeConfig, points: Iterable<Sample> | string, options?: Options): Cube;
export function validateCube(cube: unknown): void;
export function sliceCube(cube: Cube, timeIndex: number, zIndex: number): Dataset;
export function aggregate(config: Dataset, points: Iterable<Point> | string, options?: Options): Dataset;
export function cellId(config: Dataset, lon: number, lat: number): string | null;
export function validateGrid(grid: unknown): void;
export function cubeFrame(cube: Cube, timeIndex: number): {
  type: "FeatureCollection";
  "atlas:time": Dataset["time"] | null;
  "atlas:metric": Dataset["metric"];
  features: {
    type: "Feature";
    id: string;
    geometry: { type: "Polygon"; coordinates: number[][][] } | { type: "MultiPolygon"; coordinates: number[][][][] };
    properties: { cellId: string; timeIndex: number; zIndex: number; baseM: number; topM: number; reference: string; value: number | null };
  }[];
};

export interface ApiInfo {
  version: string;
  gridSchemaVersion: "1.0";
  cubeSchemaVersion: "atlas-cube/1.0";
  grids: Grid["type"][];
  aggregations: Dataset["metric"]["aggregation"][];
}
export function apiInfo(): ApiInfo;
