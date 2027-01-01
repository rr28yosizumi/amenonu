import test from "node:test";
import assert from "node:assert/strict";
import { sliceGlyphs } from "../dist/glyph-slices.js";

test("glyph slicing preserves all font stacks, transferable object prototypes and restores the owned style", async () => {
  const manager = {
    async getGlyphs(stacks) {
      const [k, ids] = Object.entries(stacks)[0];
      assert(ids.length <= 8);
      return { [k]: Object.fromEntries(ids.map((id) => [id, { id }])) };
    },
  };
  const original = manager.getGlyphs;
  assert.equal(sliceGlyphs({}, 1), undefined);
  assert.equal(sliceGlyphs({ glyphManager: manager }, 0), undefined);
  const restore = sliceGlyphs({ glyphManager: manager }, 1000);
  const request = {
    Noto: Array.from({ length: 29 }, (_, i) => i + 100),
    latin: [2, 4, 8],
  };
  const out = await manager.getGlyphs(request);
  assert.equal(out.constructor, Object);
  for (const [name, ids] of Object.entries(request)) {
    assert.equal(out[name].constructor, Object);
    assert.deepEqual(
      Object.values(out[name]).map((g) => g.id),
      ids,
    );
  }
  restore();
  assert.equal(manager.getGlyphs, original);
});

test("queued glyph work yields and disposal rejects pending slices", async () => {
  const manager = {
    async getGlyphs() {
      return {};
    },
  };
  const before = globalThis.requestAnimationFrame,
    cancel = globalThis.cancelAnimationFrame;
  let queued = false;
  globalThis.requestAnimationFrame = () => {
    queued = true;
    return 1;
  };
  globalThis.cancelAnimationFrame = () => {};
  try {
    const restore = sliceGlyphs({ glyphManager: manager }, Number.MIN_VALUE);
    const pending = manager.getGlyphs({
      font: Array.from({ length: 80 }, (_, i) => i),
    });
    assert(queued);
    restore();
    await assert.rejects(pending, { name: "AbortError" });
  } finally {
    if (before) globalThis.requestAnimationFrame = before;
    else delete globalThis.requestAnimationFrame;
    if (cancel) globalThis.cancelAnimationFrame = cancel;
    else delete globalThis.cancelAnimationFrame;
  }
});
