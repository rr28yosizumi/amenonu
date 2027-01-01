import { gridCells, type GridSpec } from "./grid.js";
import { requireUI } from "./coordinates.js";

export type GridValues = Readonly<Record<string, number | null>>;
export type GridScale = {
  domain?: readonly [number, number];
  colors?: readonly string[];
  missingColor?: string;
  maxHeightM?: number;
  unit?: string;
};

/** Classify values once, before clipping, so every view uses the same legend. */
export function analyzeGrid(
  spec: GridSpec,
  values: GridValues,
  options: GridScale = {},
) {
  const {
    colors = ["#def3ed", "#88d9c7", "#30b1ac", "#197691", "#233e70"],
    missingColor = "#9ca9b6",
    maxHeightM = 0,
    unit = "",
  } = options;
  requireUI(
    values &&
      typeof values === "object" &&
      !Array.isArray(values) &&
      Object.values(values).every((n) => n === null || Number.isFinite(n)),
    "BAD_GRID_VALUES",
  );
  requireUI(
    Array.isArray(colors) &&
      colors.length >= 1 &&
      colors.length <= 12 &&
      [...colors, missingColor].every(
        (c) => typeof c === "string" && /^#[0-9a-f]{6}$/i.test(c),
      ),
    "BAD_GRID_COLORS",
  );
  requireUI(
    Number.isFinite(maxHeightM) &&
      maxHeightM >= 0 &&
      maxHeightM <= 100000 &&
      typeof unit === "string",
    "BAD_GRID_SCALE",
  );
  const items = [...gridCells(spec)];
  const numbers = items.map(({ feature }) =>
    Object.hasOwn(values, feature.id) ? values[feature.id] : null,
  );
  const valid = numbers.filter((v): v is number => v !== null);
  const [min, max] =
    options.domain ??
    (valid.length ? [Math.min(...valid), Math.max(...valid)] : [0, 0]);
  requireUI(
    Number.isFinite(min) &&
      Number.isFinite(max) &&
      max >= min &&
      Number.isFinite(max - min),
    "BAD_GRID_DOMAIN",
  );
  const count = min === max ? 1 : colors.length;
  const legend = Array.from({ length: count }, (_, i) => ({
    color: colors[i],
    min: min + (max - min) * (i / count),
    max: i === count - 1 ? max : min + (max - min) * ((i + 1) / count),
    count: 0,
  }));
  let missing = 0;
  items.forEach((item, i) => {
    const f = item.feature,
      value = numbers[i];
    requireUI(f.kind === "polygon");
    let fill = missingColor,
      extrusionM = 0;
    if (value === null) missing++;
    else {
      const bin = legend.find((b) => value < b.max) ?? legend[count - 1];
      bin.count++;
      fill = bin.color;
      if (max > 0 && value > 0)
        extrusionM = Math.min(1, value / max) * maxHeightM;
    }
    f.statistic = { fill, extrusionM };
    f.interactive = true;
    // Spatial labels have eight glyphs. Keep exact values in properties.
    const text = value === null ? "欠損" : String(value);
    f.label =
      value === null
        ? text
        : Array.from(text + unit).length <= 8
          ? text + unit
          : text.length <= 8
            ? text
            : value.toExponential(1);
    item.properties = { cellId: f.id, value, unit, fill, extrusionM };
  });
  return { items, legend, missing, missingColor, unit, maxHeightM };
}
