import test from "node:test";
import assert from "node:assert/strict";
import { localFrame, span, stats, intersects, rad } from "../dist/geo.js";
import { RangeSource } from "../dist/archive.js";
import { Matrix4, Vector3 } from "three";
import {
  existsSync,
  readFileSync,
  openSync,
  readSync,
  statSync,
  closeSync,
} from "node:fs";
import { bytesToHeader } from "pmtiles";
test("z and latitude scaling", () => {
  assert.equal(span(0, 0, 512), 40075016.68557849);
  assert(Math.abs(span(60, 1, 512) - span(0, 0, 512) / 4) < 1e-6);
});
test("local east up south and origin", () => {
  const frame = new Matrix4().fromArray(localFrame([0, 0])).transpose();
  assert.deepEqual(
    new Vector3(6378147, 12, 4).applyMatrix4(frame).toArray(),
    [12, 10, -4],
  );
});
for (const p of [
  [139.7671, 35.6812],
  [141.35, 43.06],
  [127.68, 26.21],
]) {
  test("coordinate roundtrip " + p, () => {
    const frame = new Matrix4().fromArray(localFrame(p, 35)).transpose();
    const v = new Vector3(1000, 5, 220);
    assert(
      v
        .clone()
        .applyMatrix4(frame.clone().invert())
        .applyMatrix4(frame)
        .distanceTo(v) < 1e-6,
    );
    assert(Math.abs(frame.determinant() - 1) < 1e-10);
  });
}
test("border both regions, distant city excluded", () => {
  const region = [139, 35, 140, 36].map((x) => x * rad);
  assert(intersects(region, [140.001, 35.5], 200));
  assert(!intersects(region, [135.4, 34.5], 200));
});
test("frame counters", () => {
  const m = stats([10, 10, 20], 100);
  assert.equal(m.missedRatio, 0.25);
  assert.equal(m.p95, 20);
});
test("real archive size matches declared content end", (t) => {
  if (
    !existsSync("data/japan-20260806.pmtiles") &&
    !existsSync("data/japan-20260806.json")
  ) {
    return t.skip(
      "Run pnpm data to include the Japan PMTiles integration test",
    );
  }
  const path = "data/japan-20260806.pmtiles",
    fd = openSync(path, "r"),
    buf = new Uint8Array(127);
  readSync(fd, buf);
  closeSync(fd);
  const h = bytesToHeader(buf.buffer);
  assert.equal(h.specVersion, 3);
  assert.equal(h.tileDataOffset + h.tileDataLength, statSync(path).size);
  assert.match(
    JSON.parse(readFileSync("data/japan-20260806.json")).sources.openmaptiles
      .attribution,
    /OpenStreetMap/,
  );
});
test("range and etag guard", async (t) => {
  let response;
  t.mock.method(globalThis, "fetch", async (_, o) => {
    assert.equal(o.headers.Range, "bytes=10-11");
    return response;
  });
  const s = new RangeSource("https://example.org");
  for (const status of [200, 404]) {
    response = new Response("ab", { status });
    await assert.rejects(s.getBytes(10, 2), /RANGE_UNSUPPORTED/);
  }
  response = new Response("ab", { status: 206, headers: { etag: "new" } });
  await assert.rejects(s.getBytes(10, 2, undefined, "old"));
  response = new Response("ab", { status: 206 });
  assert.equal((await s.getBytes(10, 2)).data.byteLength, 2);
});
