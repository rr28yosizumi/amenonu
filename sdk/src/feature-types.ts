import type { Point } from "./geo.js";
export type Coord = Readonly<Point>;
export type Id = string;
export type Height =
  | { mode: "surface"; offsetM?: number }
  | { mode: "ellipsoid"; heightM: number }
  | { mode: "roof"; buildingId: string; ifMissing: "surface" | "hide" };
export type Anchor = { at: Coord; height?: Height };
export type LabelStyle = {
  facing?: "billboard" | "upright" | "fixed" | "flat";
  bearingDeg?: number;
  scale?: number;
  visible?: boolean;
};
export type AuroraStyle = {
  color?: string;
  topColor?: string;
  heightM?: number;
  opacity?: number;
  speed?: number;
};
export type Landmark = Item &
  Anchor & {
    kind: "landmark";
    model: string;
    heightM: number;
    bearingDeg?: number;
  };
export type Item = {
  labelStyle?: LabelStyle;
  id: Id;
  label: string;
  priority?: number;
  interactive?: boolean;
};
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
  vertexHeightsM?: readonly number[];
  timesMs?: readonly number[];
  height?: Exclude<Height, { mode: "roof" }>;
  progress?: number;
  arrows?: boolean;
  editable?: boolean;
};
type Ground = { height?: Polyline["height"] };
export type Polygon = Item &
  Ground & {
    kind: "polygon";
    vertexHeightsM?: readonly (readonly number[])[];
    /** @deprecated Reserved for grid analysis. */
    statistic?: import("./grid-types.js").Statistic;
    rings: readonly (readonly Coord[])[];
    editable?: boolean;
  };
export type Circle = Item &
  Ground & { kind: "circle"; at: Coord; radiusM: number; editable?: boolean };
export type Rectangle = Item &
  Ground & {
    kind: "rectangle";
    corners: readonly [Coord, Coord];
    editable?: boolean;
  };
export type Location = Item &
  Anchor & {
    kind: "location";
    accuracyM: number;
    headingDeg?: number;
    outOfView?: "edge" | "hide";
  };
export type Area = Polygon | Circle | Rectangle;
export type Feature = Landmark | Pin | Polyline | Area | Location;
export type Key = { source: string; id: Id };
export type ElementRef = Key | { panel: string; action?: string };
