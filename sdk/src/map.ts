export * from "./map-base.js";
import { createXRMap as createBase, type Options } from "./map-base.js";
import type { Table } from "./table.js";
import type { EngineTable } from "./engine-table.js";
type SDK = Awaited<ReturnType<typeof createBase>>;
type WithTable<T> = Omit<SDK, "table"> & { readonly table: T | undefined };
export function createXRMap(
  options: Options & { tabletop?: "engine" },
): Promise<WithTable<EngineTable>>;
export function createXRMap(
  options: Options & { tabletop: "legacy" },
): Promise<WithTable<Table>>;
export function createXRMap(options: Options): Promise<SDK>;
export function createXRMap(options: Options) {
  return createBase(
    options,
    options.tabletop !== "legacy"
      ? () => import("./engine-table.js").then((m) => m.EngineTable)
      : undefined,
  );
}
