/** P1 design only. Use safe integer counters. Reject non-finite numbers and unknown fields at runtime. */
type LonLat = [number, number];
type Grid =
  | { type: "square"; center: LonLat; size: number; rings: number }
  | { type: "jis-mesh"; size: 250 | 500 | 1000 }
  | { type: "h3"; resolution: number };
type Header = {
  schemaVersion: "1.0";
  crs: "OGC:CRS84";
  grid: Grid;
  metric: { name: string; unit: string; aggregation: "count" | "sum" | "mean" | "min" | "max" };
  time?: { startMs: number; endMs: number };
};
type Dataset = Header & { cells: { id: string; value: number | null }[] };
type Scale = {
  domain?: [number, number];
  colors?: string[];
  missingColor?: string;
  maxHeightM: number;
};
type Session = { protocol: "amenonu-live/1"; session: string };
type Version = Session & { binding: string; revision: number };
type Hello = Session & {
  type: "hello"; gridVersion: "1.0"; maxCells: number; capabilities: string[];
};
type Row = {
  fid: string; lon: number; lat: number; value?: number | null; timeMs?: number | null;
};
type View = Session & {
  type: "view"; cameraSeq: number; center: LonLat; footprint: LonLat[];
};
type Lifecycle = Version & { type: "invalidate" | "remove" };
type Failure = Version & {
  type: "error"; code: "BAD_INPUT" | "STALE" | "BUDGET" | "LIMIT" | "CANCELLED" | "RENDER";
  retryable: boolean;
};
type Pick = Version & {
  type: "pick"; cellId: string; operation: string;
  scope: "included" | "contributors"; action: "inspect" | "replace" | "add" | "clear";
};
type Highlight = Version & { type: "highlight"; operation: string; cellIds: string[] };
export type Scene = Version & {
  type: "scene"; dataset: Dataset; scale: Scale; order: number; opacity: number;
  stats: { included: number; missing: number; outside: number; outOfTime: number };
};

// Local pipes. QGIS retains layer IDs, paths, credentials and filter expressions.
export type PluginToBridge = Hello | View | Lifecycle | Highlight | (Version & (
  | { type: "begin"; config: Header & { cells: [] }; scale: Scale; order: number; opacity: number }
  | { type: "batch"; seq: number; rows: Row[] }
  | { type: "commit"; batches: number; rows: number }
  | { type: "cancel" }
  | { type: "style"; base: number; scale: Scale; order: number; opacity: number }
  | { type: "members"; operation: string; cursor: string }
));
type Applied = Version & { type: "applied" };
export type BridgeToPlugin = Hello | Applied | Failure | (Version & (
  | { type: "ack"; seq: number }
  | { type: "membersResult"; pick: Pick; total: number; fids: string[]; next?: string }
));
// Browser channel, after authentication. FIDs never leave the local pipes.
export type BridgeToViewer = Hello | View | Lifecycle | Scene | Highlight | Failure;
export type ViewerToBridge = Hello | Applied | Pick | Failure;
export interface SceneController<MapInstance> {
  attach(map: MapInstance): void;
  setView(view: View): void;
  apply(scene: Scene): Promise<Applied>;
  invalidate(binding: string, revision: number): void;
  remove(binding: string, revision: number): void;
  onPick(callback: (selection: Pick) => void): () => void;
  highlight(message: Highlight): void;
  dispose(): void;
}
