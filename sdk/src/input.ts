/** Client-side preflight. No uploads. Supply a known extent for ambiguous axis orders. */
import { AmenonuError } from "./errors.js";
import {
  geoJSON,
  prepare,
  type GeoInputOptions,
  type GeoWarnings,
} from "./geo-input.js";
import { sourceCRS } from "./crs.js";
import { requireUI } from "./coordinates.js";
export { inspectPMTiles, type ArchiveReport } from "./pm-inspect.js";
export type { GeoInputOptions, GeoOrigin, GeoWarnings } from "./geo-input.js";
export type Bounds = [number, number, number, number];
export type Finding = {
  code: string;
  message: string;
  severity: "error" | "warning";
  count?: number;
};
export type InspectionOptions = GeoInputOptions & {
  expectedBounds?: Bounds;
  horizontalUnit?: "degrees" | "m";
  /** Informational. No automatic epoch or geoid transformation. */
  epoch?: string;
  correctionModel?: string;
};
const tips: Record<string, string> = {
  Z_IGNORED:
    "Zを表示に使用していません。zModeをpreserveにして高さの基準を指定してください。",
  VERTICAL_UNRESOLVED:
    "高さの基準または補正が不明です。地表表示のみ。精密な重畳には既知の基準を指定してください。",
  MISSING_Z: "高さに欠測があります。地物単位で地表表示に戻します。",
  NULL_GEOMETRY: "形状なしの地物を除外しました。",
  GENERATED_ID:
    "ID未指定のため行番号を使用。共同編集前に安定したIDを指定してください。",
  UNKNOWN_CRS: "EPSGコードまたは変換定義を確認してください。",
  BAD_GEOMETRY: "軸順、単位、経緯度、形状の閉じ方を確認してください。",
  BAD_COORDINATES: "欠測、数値、座標の次元を確認してください。",
  DUPLICATE_ID: "元の地物IDを一意にしてください。",
};
function issue(code: string, message: string): Finding {
  return { code, message, severity: "error" };
}
function boundsOf(input: unknown, options: GeoInputOptions) {
  const data = prepare(input, geoJSON, options);
  const bounds: Bounds = [Infinity, Infinity, -Infinity, -Infinity];
  const fields = new Set<string>();
  let vertices = 0;
  function add([x, y]: readonly number[]) {
    bounds[0] = Math.min(bounds[0], x);
    bounds[1] = Math.min(bounds[1], y);
    bounds[2] = Math.max(bounds[2], x);
    bounds[3] = Math.max(bounds[3], y);
    vertices++;
  }
  for (const f of data.store.values()) {
    if (f.kind === "pin") add(f.at);
    if (f.kind === "polyline") f.path.forEach(add);
    if (f.kind === "polygon") f.rings.forEach((r) => r.forEach(add));
  }
  for (const props of data.attributes.values())
    Object.keys(props).forEach((k) => fields.add(k));
  return {
    bounds: vertices ? bounds : null,
    vertices,
    count: data.store.size,
    fields: [...fields],
    warnings: data.warnings,
  };
}
function inside(a: Bounds | null, b?: Bounds) {
  return (
    !!a &&
    (!b || (a[0] >= b[0] && a[1] >= b[1] && a[2] <= b[2] && a[3] <= b[3]))
  );
}
export function inspectSource(input: unknown, options: InspectionOptions = {}) {
  const issues: Finding[] = [];
  const report = {
    crs: "",
    unit: undefined as "degrees" | "m" | undefined,
    axisOrder: options.axisOrder ?? "xy",
    verticalDatum: options.verticalDatum ?? "unknown",
    heightUnit: options.heightUnit ?? "m",
    epoch: options.epoch,
    correctionModel: options.correctionModel,
    toEllipsoidOffsetM: options.toEllipsoidOffsetM,
    bounds: null as Bounds | null,
    vertices: 0,
    count: 0,
    fields: [] as string[],
    warnings: {} as GeoWarnings,
    issues,
    ok: false,
    verticalResolved: false,
  };
  const expected = options.expectedBounds;
  try {
    if (expected)
      requireUI(
        expected.length === 4 &&
          expected.every(Number.isFinite) &&
          expected[0] <= expected[2] &&
          expected[1] <= expected[3] &&
          expected[0] >= -180 &&
          expected[2] <= 180 &&
          expected[1] >= -90 &&
          expected[3] <= 90,
        "BAD_BOUNDS",
      );
    report.crs = sourceCRS(input, options.sourceCRS);
    const n = Number(report.crs.slice(5));
    report.unit = [4326, 6668, 4612].includes(n)
      ? "degrees"
      : n === 3857 ||
          (n >= 32601 && n <= 32660) ||
          (n >= 32701 && n <= 32760) ||
          (n >= 2443 && n <= 2461) ||
          (n >= 6669 && n <= 6687)
        ? "m"
        : undefined;
    if (options.horizontalUnit && options.horizontalUnit !== report.unit)
      issues.push(
        issue(
          "UNIT_MISMATCH",
          "水平単位とCRSを照合してください。単位の自動変換は行いません。",
        ),
      );
    Object.assign(report, boundsOf(input, options));
    if (!report.count)
      issues.push(issue("EMPTY", "表示できる形状がありません。"));
    else if (!inside(report.bounds, expected))
      issues.push(
        issue(
          "OUTSIDE_EXPECTED_BOUNDS",
          "想定範囲外です。軸順・座標系を確認してください。",
        ),
      );
    for (const [code, count] of Object.entries(report.warnings))
      issues.push({
        severity: "warning",
        code,
        message: tips[code] ?? code,
        count,
      });
  } catch (e) {
    const code = e instanceof AmenonuError ? e.code.split(" ")[0] : "GEO_INPUT";
    issues.push(
      issue(
        code,
        (e instanceof Error ? e.message : code) +
          " " +
          (tips[code] ?? "入力設定と地物を確認してください。"),
      ),
    );
  }
  // Never switch the caller's axis order on a heuristic alone.
  if (
    issues.some((x) =>
      ["BAD_GEOMETRY", "OUTSIDE_EXPECTED_BOUNDS", "OUTSIDE_MERCATOR"].includes(
        x.code,
      ),
    )
  ) {
    try {
      const alt = boundsOf(input, {
        ...options,
        axisOrder: report.axisOrder === "xy" ? "yx" : "xy",
      });
      if (inside(alt.bounds, expected))
        issues.push(
          issue(
            "CHECK_AXIS_ORDER",
            "軸を交換すると範囲内になります。元の軸順を確認してください。",
          ),
        );
    } catch {
      /* Keep the primary failure. */
    }
  }
  report.ok = !issues.some((i) => i.severity === "error");
  report.verticalResolved =
    report.ok &&
    options.zMode === "preserve" &&
    !report.warnings.MISSING_Z &&
    !report.warnings.VERTICAL_UNRESOLVED;
  return report;
}

export interface CSVColumns {
  x: string;
  y: string;
  z?: string;
  id?: string;
}
/** Small, already decoded CSV. Preserve string properties (including leading zeros). */
export function csvPoints(
  text: string,
  columns: CSVColumns = { x: "lon", y: "lat" },
) {
  const rows: string[][] = [];
  let row: string[] = [],
    value = "",
    quoted = false,
    closed = false;
  text = text.replace(/^\uFEFF/, "");
  for (let i = 0; i <= text.length; i++) {
    const c = text[i];
    if (quoted) {
      if (c === undefined) throw new AmenonuError("CSV_QUOTE");
      if (c === '"') {
        if (text[i + 1] === '"') {
          value += c;
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else value += c;
    } else if (c === "," || c === "\r" || c === "\n" || c === undefined) {
      row.push(value);
      value = "";
      closed = false;
      if (c !== ",") {
        if (row.length > 1 || row[0] !== "") rows.push(row);
        row = [];
        if (c === "\r" && text[i + 1] === "\n") i++;
      }
    } else if (c === '"' && !value && !closed) quoted = true;
    else {
      requireUI(!closed && c !== '"', "CSV_QUOTE");
      value += c;
    }
  }
  const keys = rows.shift()?.map((k) => k.trim()) ?? [];
  const selected = [columns.x, columns.y, columns.z, columns.id].filter(
    (k): k is string => k !== undefined,
  );
  requireUI(
    keys.every(Boolean) &&
      new Set(keys).size === keys.length &&
      new Set(selected).size === selected.length &&
      !!columns.x &&
      !!columns.y &&
      selected.every((k) => keys.includes(k)),
    "CSV_COLUMNS",
  );
  return {
    type: "FeatureCollection",
    features: rows.map((r, i) => {
      const fail = () => {
        throw new AmenonuError("CSV_ROW", "CSV record " + (i + 2));
      };
      if (r.length !== keys.length) fail();
      const properties = Object.fromEntries(
        keys.map((k, j) => [k, r[j]]),
      ) as Record<string, string>;
      function num(k: string) {
        const v = properties[k].trim();
        if (!v || !Number.isFinite(Number(v))) fail();
        return Number(v);
      }
      const coordinates = [num(columns.x), num(columns.y)];
      if (columns.z && properties[columns.z].trim())
        coordinates.push(num(columns.z));
      return {
        type: "Feature",
        id: columns.id ? properties[columns.id] : undefined,
        properties,
        geometry: { type: "Point", coordinates },
      };
    }),
  };
}
