import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
test("registered browser and benchmark commands reference existing modules", () => {
  const source = readFileSync(
    new URL("../tools/run.mjs", import.meta.url),
    "utf8",
  );
  const files = [...source.matchAll(/node ([.\w/-]+\.mjs)/g)];
  assert.ok(files.length > 30);
  for (const [, path] of files)
    assert.ok(existsSync(new URL("../" + path, import.meta.url)), path);
  for (const key of ["geo-index", "geo-idle", "lod-pairs", "multi-legacy"])
    assert.ok(source.includes(":" + key + '"'));
});
