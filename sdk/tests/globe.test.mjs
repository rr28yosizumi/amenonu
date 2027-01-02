import test from "node:test";
import assert from "node:assert/strict";
import {
  cameraDistancePixels,
  clampCenterLat,
  daylightFactor,
  discCoords,
  discRadiusPixels,
  geoToLocal,
  handoffBounds,
  handoffReady,
  localToGeo,
  normalizeLng,
  perspectiveDiscUv,
  subsolarPoint,
  validateView,
} from "../dist/globe-math.js";

const near = (a, b, eps = 1e-6) => Math.abs(a - b) < eps;

test("pick inverse round-trips through local coordinates", () => {
  const center = [138, 37];
  for (const at of [
    [138, 37],
    [141.15, 39.7],
    [139.77, 35.68],
    [100, 0],
    [180, -30],
    [-40, 60],
  ]) {
    const back = localToGeo(geoToLocal(at, center), center);
    assert.ok(near(back[0], normalizeLng(at[0]), 1e-9), `${at} lng`);
    assert.ok(near(back[1], at[1], 1e-9), `${at} lat`);
  }
});

test("center faces local +Z and backside has negative z", () => {
  const center = [138, 37];
  const front = geoToLocal(center, center);
  assert.ok(near(front[0], 0) && near(front[1], 0) && near(front[2], 1));
  const back = geoToLocal([-42, -37], center);
  assert.ok(back[2] < -0.99);
  const east = geoToLocal([148, 37], center);
  assert.ok(east[0] > 0, "east is +X");
  const north = geoToLocal([138, 47], center);
  assert.ok(north[1] > 0, "north is +Y");
});

test("pole pick keeps latitude exact", () => {
  const at = localToGeo(geoToLocal([0, 90], [138, 37]), [138, 37]);
  assert.ok(near(at[1], 90, 1e-9));
});

test("disc coordinates match orthographic globe drawing", () => {
  const center = [138, 37];
  const c = discCoords(center, center);
  assert.ok(near(c.x, 0) && near(c.y, 0) && near(c.cosC, 1));
  const limb = discCoords([228, 0], [138, 0]);
  assert.ok(near(limb.x, 1) && near(limb.cosC, 0));
  const behind = discCoords([-42, -37], center);
  assert.ok(behind.cosC < 0);
});

test("disc radius follows MapLibre globe formula", () => {
  // worldSize 512 at zoom 0: 512 / (2 PI) at the equator.
  assert.ok(near(discRadiusPixels(0, 0), 512 / (2 * Math.PI)));
  assert.ok(near(discRadiusPixels(3, 0), 8 * discRadiusPixels(0, 0)));
  assert.ok(discRadiusPixels(2, 60) > discRadiusPixels(2, 0));
});

test("handoff threshold and bounds", () => {
  assert.equal(handoffReady(7.99, 8), false);
  assert.equal(handoffReady(8, 8), true);
  const b = handoffBounds([141.15, 39.7], 8);
  assert.ok(b.west < 141.15 && b.east > 141.15);
  assert.ok(b.south < 39.7 && b.north > 39.7);
  assert.ok(b.east - b.west < 3, "zoom 8 region is local");
  const wide = handoffBounds([138, 37], 2);
  const wideWidth = wide.east - wide.west + (wide.west > wide.east ? 360 : 0);
  assert.ok(wideWidth > 60, "zoom 2 region is continental");
  const edge = handoffBounds([179, 80], 4);
  assert.ok(edge.east <= 180 && edge.north <= 90 && edge.west > edge.east);
});

test("subsolar point follows season and time of day", () => {
  const equinoxNoon = subsolarPoint("2027-03-20T12:00:00Z");
  assert.ok(Math.abs(equinoxNoon[1]) < 2, "equinox declination near 0");
  assert.ok(Math.abs(equinoxNoon[0]) < 10, "noon UTC subsolar near lng 0");
  const june = subsolarPoint("2027-06-21T12:00:00Z");
  assert.ok(june[1] > 22 && june[1] < 24.5, "June solstice north");
  const december = subsolarPoint("2027-12-21T12:00:00Z");
  assert.ok(december[1] < -22 && december[1] > -24.5, "December south");
  const later = subsolarPoint("2027-03-20T18:00:00Z");
  assert.ok(later[0] < equinoxNoon[0] - 80, "sun moves west");
});

test("daylight factor separates day and night hemispheres", () => {
  const noon = "2027-03-20T12:00:00Z";
  assert.ok(daylightFactor([0, 0], noon) > 0.95);
  assert.ok(daylightFactor([180, 0], noon) < 0.05);
  const terminator = daylightFactor([90, 0], noon);
  assert.ok(terminator > 0.2 && terminator < 0.8);
  // Tokyo is night at 12:00 UTC in March (21:00 JST).
  assert.ok(daylightFactor([139.77, 35.68], noon) < 0.2);
});

test("perspective disc UV matches MapLibre drawn frame, not orthographic", () => {
  // Review reproduction: equator center, zoom 2, 1024 CSS px. Orthographic
  // mapping disagreed with MapLibre project() by 13.49/27.08/42.79 px at
  // lng 45/60/75; the perspective mapping must land on the drawn frame.
  const disc = discRadiusPixels(2, 0);
  const camera = cameraDistancePixels(1024);
  assert.ok(near(camera, 1536, 1e-6));
  for (const [lng, orthoDiff] of [
    [45, 13.49],
    [60, 27.08],
    [75, 42.79],
  ]) {
    const a = (lng * Math.PI) / 180;
    const uv = perspectiveDiscUv(
      [Math.sin(a), 0, Math.cos(a)],
      disc,
      camera,
      1024,
    );
    const orthoX = 512 + Math.sin(a) * disc;
    assert.ok(
      near(orthoX - uv[0] * 1024, orthoDiff, 0.05),
      `lng ${lng} perspective correction`,
    );
  }
  const center = perspectiveDiscUv([0, 0, 1], disc, camera, 1024);
  assert.ok(near(center[0], 0.5) && near(center[1], 0.5));
});

test("center latitude clamps to the Mercator limit MapLibre uses", () => {
  assert.equal(clampCenterLat(90), 85.051129);
  assert.equal(clampCenterLat(-90), -85.051129);
  assert.equal(clampCenterLat(37), 37);
  assert.ok(Number.isFinite(discRadiusPixels(2, clampCenterLat(90))));
});

test("view validation rejects non-finite and out-of-range input", () => {
  assert.throws(() => validateView([0, 91], 2), RangeError);
  assert.throws(() => validateView([Number.NaN, 0], 2), RangeError);
  assert.throws(
    () => validateView([0, 0], Number.POSITIVE_INFINITY),
    RangeError,
  );
  assert.throws(() => validateView([0, 0], -1), RangeError);
  validateView([180, 90], 0);
  validateView(undefined, undefined);
});

test("handoff bounds wrap across the antimeridian", () => {
  const wrapped = handoffBounds([179, 0], 4);
  assert.ok(wrapped.west > wrapped.east, "west > east signals wrap");
  assert.ok(wrapped.west > 160 && wrapped.east < -160);
  const plain = handoffBounds([138, 37], 4);
  assert.ok(plain.west < plain.east);
  const full = handoffBounds([0, 80], 0);
  assert.equal(full.west, -180);
  assert.equal(full.east, 180);
  const south = handoffBounds([-179, -80], 4);
  assert.ok(south.west > south.east && south.south >= -90);
});
