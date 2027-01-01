import test from "node:test";
import assert from "node:assert/strict";
import { IdleRenderGate } from "../dist/idle.js";
test("static gate wakes for view, input and continuous presentation", () => {
  const g = new IdleRenderGate();
  assert.ok(g.draw(0, "a"));
  assert.ok(g.draw(200, "a"));
  assert.ok(!g.draw(280, "a"));
  assert.ok(g.draw(470, "a"));
  assert.ok(g.draw(480, "b"));
  assert.ok(g.draw(800, "b", true));
  assert.ok(g.draw(1080, "b", true));
  g.invalidate();
  assert.ok(g.draw(1120, "b"));
});
