import * as T from "three";

export type Sun = { time: string; center?: readonly [number, number] };

export function validateSun(sun: Sun) {
  const { time, center = [0, 0] } = sun;
  if (
    !Number.isFinite(Date.parse(time)) ||
    !/(Z|[+-]\d\d:\d\d)$/i.test(time) ||
    !(Math.abs(center[0]) <= 180 && Math.abs(center[1]) <= 90)
  )
    throw RangeError("Expected zoned sun time and valid coordinates");
}

// Approximate solar vector in east/up/south coordinates. Julian days relative to J2000.
export function solarDirection(
  time: string,
  center: readonly [number, number],
) {
  const days = Date.parse(time) / 86400000 - 10957.5,
    r = Math.PI / 180;
  const anomaly = (357.529 + 0.98560028 * days) * r;
  const lambda =
    (280.459 +
      0.98564736 * days +
      1.915 * Math.sin(anomaly) +
      0.02 * Math.sin(2 * anomaly)) *
    r;
  const tilt = (23.439 - 0.00000036 * days) * r;
  const ra = Math.atan2(Math.cos(tilt) * Math.sin(lambda), Math.cos(lambda)),
    dec = Math.asin(Math.sin(tilt) * Math.sin(lambda));
  const h = (280.46061837 + 360.98564736629 * days + center[0]) * r - ra,
    lat = center[1] * r;
  const a = Math.cos(dec) * Math.cos(h),
    b = Math.sin(dec);
  return new T.Vector3(
    -Math.cos(dec) * Math.sin(h),
    b * Math.sin(lat) + a * Math.cos(lat),
    a * Math.sin(lat) - b * Math.cos(lat),
  );
}
