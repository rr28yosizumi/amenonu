import type { Coord } from "./feature-types.js";
export type Statistic = { fill: string; extrusionM: number; baseM?: number };
export type GridStyle = {
  x?: number;
  offset?: number;
  selected?: string;
  guide?: { at: Coord; group: number };
};
