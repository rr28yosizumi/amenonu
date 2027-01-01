import test from "node:test";
import assert from "node:assert/strict";
import { ResourceCache } from "../dist/resources.js";
import { RangeSource } from "../dist/archive.js";

test("two surfaces can release the same inflight tile independently", async () => {
  const cache = new ResourceCache(1);
  let count = 0,
    signal,
    finish;
  const load = (s) => {
    count++;
    signal = s;
    return new Promise((r) => (finish = r));
  };
  const a = new AbortController(),
    b = new AbortController();
  const x = cache.get("a", a.signal, load);
  const y = cache.get("a", b.signal, load);
  a.abort();
  await assert.rejects(x, { name: "AbortError" });
  assert.equal(signal.aborted, false);
  finish(7);
  assert.equal(await y, 7);
  assert.equal(await cache.get("a", b.signal, load), 7);
  assert.equal(count, 1);
  await cache.get("b", b.signal, async () => 8);
  assert.equal(cache.size, 1);
  const last = cache.get("a", b.signal, load);
  await Promise.resolve();
  b.abort();
  await assert.rejects(last, { name: "AbortError" });
  assert.equal(signal.aborted, true);
  assert.equal(count, 2);
  cache.dispose();
  assert.equal(cache.size, 0);
});
test("failed tiles may be retried", async () => {
  const c = new ResourceCache(1),
    s = new AbortController().signal;
  await assert.rejects(
    c.get("a", s, async () => {
      throw Error("network");
    }),
  );
  assert.equal(await c.get("a", s, async () => 11), 11);
});
test("versioned PMTiles ranges share transfer but expose independent worker buffers", async (t) => {
  let requests = 0;
  t.mock.method(globalThis, "fetch", async () => {
    requests++;
    return new Response("AB", { status: 206, headers: { etag: "one" } });
  });
  const source = new RangeSource("https://example.org");
  const read = () => source.getBytes(0, 2, undefined, "one");
  const [a, b] = await Promise.all([read(), read()]);
  structuredClone(a.data, { transfer: [a.data] });
  assert.equal(b.data.byteLength, 2);
  assert.equal((await read()).data.byteLength, 2);
  assert.equal(requests, 1);
  await assert.rejects(source.getBytes(0, 2, undefined, "two"));
  assert.equal(requests, 2);
});
