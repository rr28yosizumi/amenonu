import type { Feature } from "./feature-types.js";
import type { Snapshot } from "./geo-input.js";

type Properties = Record<string, unknown>;
type Columns = {
  xy: Float64Array;
  ids: string[];
  labels: string[] | null;
  props: Properties[] | null;
  names: boolean;
};
// Only the standard GeoJSON adapter emits these pins. Keep arbitrary
// properties intact, and avoid duplicating names already used as labels.
export function columns(
  chunk: Feature[],
  attributes: Snapshot["attributes"],
): Columns | undefined {
  if (!chunk.every((f) => f.kind === "pin")) return;
  const xy = new Float64Array(chunk.length * 2),
    ids: string[] = [],
    labels: string[] = [],
    props: Properties[] = [];
  let empty = true,
    names = true,
    defaults = true;
  for (let i = 0; i < chunk.length; i++) {
    const f = chunk[i];
    if (f.kind !== "pin" || f.height) return;
    const p = attributes.get(f.id)!;
    xy[i * 2] = f.at[0];
    xy[i * 2 + 1] = f.at[1];
    ids.push(f.id);
    labels.push(f.label);
    props.push(p);
    const n = Object.keys(p).length;
    empty &&= n === 0;
    names &&= n === 1 && p.name === f.label;
    defaults &&= f.label === f.id;
  }
  return {
    xy,
    ids,
    labels: defaults ? null : labels,
    props: empty || names ? null : props,
    names,
  };
}
export function receive(c: Columns, result: Snapshot) {
  for (let i = 0; i < c.ids.length; i++) {
    const id = c.ids[i],
      label = c.labels?.[i] ?? id;
    result.store.set(id, {
      kind: "pin",
      id,
      label,
      at: [c.xy[i * 2], c.xy[i * 2 + 1]],
    });
    result.attributes.set(id, c.props?.[i] ?? (c.names ? { name: label } : {}));
  }
}
