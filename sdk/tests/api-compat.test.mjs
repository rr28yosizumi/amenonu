import assert from "node:assert/strict";
import test from "node:test";
import baseline from "./api-032.json" with { type: "json" };
import pkg from "../package.json" with { type: "json" };
test("0.32 entrypoints and runtime named exports remain available", async () => {
  for (const [path, names] of Object.entries(baseline)) {
    const entry = pkg.exports[path];
    assert.ok(entry?.types, path);
    const mod = await import("../" + entry.import);
    for (const key of names)
      assert.ok(Object.hasOwn(mod, key), path + " " + key);
  }
});
