import test from "node:test";
import assert from "node:assert/strict";
import { resolveStyle, rewriteArchive } from "../dist/style.js";
test("archive resolution checks HTTP and preserves caller style", async (t) => {
  t.mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 404 }),
  );
  const source = { archive: "https://example.org/a.pmtiles" };
  await assert.rejects(resolveStyle("x", source), /Style HTTP 404/);
  const style = {
    version: 8,
    sources: { openmaptiles: { type: "vector", url: "pmtiles://./x" } },
  };
  assert.equal(
    (await resolveStyle(style, source)).sources.openmaptiles.url,
    "pmtiles://https://example.org/a.pmtiles",
  );
  assert.equal(style.sources.openmaptiles.url, "pmtiles://./x");
  assert.throws(() => rewriteArchive({ sources: {} }, source, "throw"));
  assert.deepEqual(rewriteArchive({ sources: {} }, source, "ignore"), {
    sources: {},
  });
});
