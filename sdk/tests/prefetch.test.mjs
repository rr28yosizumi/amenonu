import test from "node:test";
import assert from "node:assert/strict";
import { BuildingPrefetch, centerTile } from "../dist/building-prefetch.js";
const url = "https://example.org/tokyo/tileset.json",
  at = [0, 0];
const tile = (uri, region = [-0.01, -0.01, 0.01, 0.01, 0, 100]) => ({
  content: { uri },
  boundingVolume: { region },
});
const root = {
  ...tile("parent.b3dm"),
  children: [tile("ok.b3dm"), tile("far.glb", [1, 1, 2, 2, 0, 100])],
};
test("regional speculation selects a local leaf only", () => {
  assert.equal(centerTile(root, url, at, 500), new URL("ok.b3dm", url).href);
  for (const uri of ["../outside.glb", "https://other.org/b.glb", "child.json"])
    assert.equal(centerTile(tile(uri), url, at, 500), undefined);
});
test("LOD1 handoff reuses pending manifest and a single mesh", async (t) => {
  const cache = new BuildingPrefetch();
  t.after(() => cache.dispose());
  const f = t.mock.method(
    globalThis,
    "fetch",
    async (u) => new Response(u === url ? JSON.stringify({ root }) : "mesh"),
  );
  for (let i = 0; i < 2; i++) cache.warm([tile(url)], at, 500, () => false);
  assert.deepEqual(await (await cache.take(url, {})).json(), { root });
  assert.equal(cache.take(url, {}), undefined);
  assert.equal(
    await (await cache.take(new URL("ok.b3dm", url).href, {})).text(),
    "mesh",
  );
  assert.equal(f.mock.callCount(), 2);
  assert.equal(cache.bytes, 0);
  assert.equal(cache.hits, 2);
});
test("oversize hints retry through regular fetch", async (t) => {
  const cache = new BuildingPrefetch();
  t.after(() => cache.dispose());
  let count = 0;
  t.mock.method(globalThis, "fetch", async () =>
    ++count === 1
      ? new Response("large", { headers: { "content-length": "3000000" } })
      : new Response("retry"),
  );
  cache.warm([tile(url)], at, 500, () => false);
  assert.equal(await (await cache.take(url, {})).text(), "retry");
  assert.equal(count, 2);
});
test("active and distant regions skipped, bounded requests cancelled", async (t) => {
  const cache = new BuildingPrefetch(),
    signals = [];
  t.mock.method(globalThis, "fetch", async (_, opts) => {
    signals.push(opts.signal);
    return new Response("{}");
  });
  cache.warm([tile(url)], at, 500, () => true);
  cache.warm([tile(url)], at, 3000, () => false);
  assert.equal(cache.requests, 0);
  cache.warm(
    Array.from({ length: 9 }, (_, i) => tile(url + i)),
    at,
    500,
    () => false,
  );
  assert.equal(signals.length, 4);
  const pending = cache.take(url + 0, { signal: AbortSignal.abort() });
  cache.dispose();
  await assert.rejects(pending, { name: "AbortError" });
  assert(signals.every((s) => s.aborted));
});
test("detail index prefetch uses low priority and no speculative mesh", async (t) => {
  const cache = new BuildingPrefetch();
  t.after(() => cache.dispose());
  const f = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ root })),
  );
  cache.warmDetail(url);
  cache.warmDetail(url);
  assert.deepEqual(await (await cache.take(url, {})).json(), { root });
  assert.equal(f.mock.callCount(), 1);
  assert.equal(f.mock.calls[0].arguments[1].priority, "low");
});

test("confirmed jump schedules the detail index at normal priority", async (t) => {
  const cache = new BuildingPrefetch();
  t.after(() => cache.dispose());
  const f = t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(JSON.stringify({ root })),
  );
  cache.warmDetail(url, true);
  await cache.take(url, {});
  assert.equal(f.mock.callCount(), 1);
  assert.equal(f.mock.calls[0].arguments[1].priority, "auto");
});
