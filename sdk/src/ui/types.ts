import type { MapObject } from "../engine.js";
import type {
  Anchor,
  AuroraStyle,
  Coord,
  ElementRef,
  Feature,
  Id,
  Key,
  LabelStyle,
} from "../feature-types.js";
export type * from "../feature-types.js";
export type Hit = {
  map: MapObject;
  target: ElementRef;
  worldPoint: readonly [number, number, number];
  lngLat?: Coord;
  provisional: boolean;
  distanceM: number;
  alongM?: number;
  members?: readonly Key[];
  input: {
    id: string;
    kind: "ray" | "finger" | "gaze" | "pointer" | "keyboard" | "voice";
  };
};
export type Events = {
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
  snapshot?(): Feature[];
  readonly source: string;
  readonly revision: number;
  get(id: Id): Feature | undefined;
  commit(
    batch: { put?: readonly Feature[]; remove?: readonly Id[] },
    expectedRevision?: number,
  ): number;
  dispose(): void;
}
export type Message = {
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
export type LayerStyle = {
  /** Statistical polygons only. Metres relative to the overlay before parent scaling. */
  /** @deprecated Reserved for GridStack. */
  grid?: import("../grid-types.js").GridStyle;
  label?: LabelStyle;
  opacity?: number;
  visible?: boolean;

  pin?: { color?: string; sizeDeg?: number };
  polyline?: {
    aurora?: AuroraStyle | false;
    color?: string;
    widthDeg?: number;
    outline?: string;
    dash?: readonly number[];
  };

  polygon?: {
    aurora?: AuroraStyle | false;
    fill?: string;
    outline?: string;
    fillOpacity?: number;
    widthDeg?: number;
  };
  location?: { color?: string; accuracyOpacity?: number; sizeDeg?: number };
  minZoom?: number;
};
export type ViewOptions = {
  label?: LabelStyle;
  aurora?: AuroraStyle | false;
  mode?: "table" | "wall" | "ar";
  textScale?: number;
  locale?: string;
  reducedMotion?: boolean;
  contrast?: "normal" | "high";
  labelLimit?: number;
  interaction?: "auto" | "near" | "far" | "disabled";
};
export interface UIMap {
  state?(): { timeMs: number; selection: Key | null };
  readonly drawRevision: number;
  setTime(timeMs: number): void;
  bind(
    data: Collection,
    style?: LayerStyle,
  ): { setStyle(patch: LayerStyle): void; unbind(): void };
  message(options: Message): {
    update(patch: Partial<Omit<Message, "id">>): void;
    close(): void;
  };
  search(
    text: string,
    limit?: number,
  ): { target: Key; label: string; at: Coord }[];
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
export type UIOptions = {
  models?: Readonly<Record<string, import("three").Object3D>>;
  icons?: Readonly<Record<string, string>>;
  accessibleRoot?: HTMLElement;
};
