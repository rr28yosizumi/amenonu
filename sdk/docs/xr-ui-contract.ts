// Proposed public contract only. This file is not exported by amenonu 0.11.
import type { MapObject, MapEngine, Point } from "../src/index.js";
type Coord = Readonly<Point>;
type Id = string;
type Height =
  | { mode: "surface"; offsetM?: number }
  | { mode: "ellipsoid"; heightM: number }
  | { mode: "roof"; buildingId: string; ifMissing: "surface" | "hide" };
type Anchor = { at: Coord; height?: Height };
type Item = { id: Id; label: string; priority?: number; interactive?: boolean };
export type Pin = Item &
  Anchor & {
    kind: "pin";
    icon?: string;
    draggable?: boolean;
    cluster?: string;
  };
export type Polyline = Item & {
  kind: "polyline";
  path: readonly Coord[];
  height?: Exclude<Height, { mode: "roof" }>;
  progress?: number;
  arrows?: boolean;
  editable?: boolean;
};
export type Area = Item & {
  kind: "polygon";
  rings: readonly (readonly Coord[])[];
};
export type Accuracy = Item &
  Anchor & { kind: "location"; accuracyM: number; headingDeg?: number };
export type Feature = Pin | Polyline | Area | Accuracy;
type Key = { source: string; id: Id };
type ElementRef = Key | { panel: string; action?: string };
type Hit = {
  map: MapObject;
  target: ElementRef;
  worldPoint: readonly [number, number, number];
  lngLat?: Coord;
  provisional: boolean;
  distanceM: number;
  input: {
    id: string;
    kind: "ray" | "finger" | "gaze" | "pointer" | "keyboard" | "voice";
  };
};
type Events = {
  activate: Hit;
  focus: Hit;
  blur: Hit;
  cancel: Hit;
  edit: { hit: Hit; previous: Feature; next: Feature; baseRevision: number };
  dismiss: {
    panel: string;
    reason: "close" | "escape" | "anchorRemoved" | "replaced" | "dispose";
  };
  error: {
    code: "BAD_GEOMETRY" | "ASSET_FAILED" | "STALE_REVISION" | "DISPOSED";
    target?: ElementRef;
  };
};
export interface Collection {
  readonly source: string;
  readonly revision: number;
  get(id: Id): Feature | undefined;
  commit(
    batch: { put?: readonly Feature[]; remove?: readonly Id[] },
    expectedRevision?: number,
  ): number;
  dispose(): void;
}
type Message = {
  id: string;
  anchor: Key | Anchor;
  title: string;
  body: string;
  actions?: readonly { id: string; label: string; disabled?: boolean }[];
  placement?: "auto" | "edge" | "floating";
  pinned?: boolean;
  outOfView?: "hide" | "edge";
  announce?: "polite" | "off";
};
type LayerStyle = {
  opacity?: number;
  visible?: boolean;
  occlusion?: "depth" | "edgeHint";
  pin?: { color?: string; sizeDeg?: number };
  polyline?: {
    color?: string;
    widthDeg?: number;
    outline?: string;
    dash?: readonly number[];
  };
  polygon?: { fill?: string; outline?: string };
  minZoom?: number;
};
type ViewOptions = {
  mode?: "table" | "wall" | "ar";
  textScale?: number;
  locale?: string;
  reducedMotion?: boolean;
  contrast?: "normal" | "high";
  labelLimit?: number;
  interaction?: "auto" | "near" | "far" | "disabled";
};
export interface UIMap {
  bind(
    data: Collection,
    style?: LayerStyle,
  ): { setStyle(patch: LayerStyle): void; unbind(): void };
  message(options: Message): {
    update(patch: Partial<Omit<Message, "id">>): void;
    close(): void;
  };
  select(item: Key | null): void;
  focus(item: ElementRef | null): void;
  activate(item: ElementRef, input: Hit["input"]): boolean;
  on<E extends keyof Events>(
    event: E,
    callback: (event: Events[E]) => void,
  ): () => void;
  setOptions(patch: ViewOptions): void;
  dispose(): void;
}
export interface XRMapUI {
  collection(source: string, features?: readonly Feature[]): Collection;
  forMap(map: MapObject, options?: ViewOptions): UIMap;
  dispose(): void;
}
export declare function attachMapUI(
  engine: MapEngine,
  options?: {
    icons?: Readonly<Record<string, string>>;
    accessibleRoot?: HTMLElement;
  },
): XRMapUI;
