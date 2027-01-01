import test from "node:test";
import assert from "node:assert/strict";
import { AdaptiveQuality, annotationBinding } from "../dist/scene.js";
import { Data } from "../dist/ui/data.js";
import { createSceneChannel } from "../dist/delivery.js";
import { loadAmenonuScene } from "../dist/scene-loader.js";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";

test("sustained pressure, pause, slow recovery and manual ceilings", () => {
  const q = new AdaptiveQuality({ targetFPS: 90 });
  let t = 0;
  function run(count, ms) {
    for (let i = 0; i < count; i++) q.tick((t += ms), 60);
  }
  run(11, 100);
  assert.equal(q.budget.level, "high");
  q.pause();
  run(42, 100);
  assert.equal(q.budget.level, "low");
  run(300, 16);
  assert.equal(q.budget.level, "low");
  run(600, 16);
  assert.equal(q.budget.level, "high");
  const fixed = new AdaptiveQuality({ preset: "medium" });
  for (let n = 0; n < 360000; n++) fixed.tick(n * 10);
  assert.equal(fixed.budget.level, "medium");
  assert.throws(() => new AdaptiveQuality({ targetFPS: 0 }));
});
test("opted-in annotations and drawings are copied and restored", () => {
  const data = new Data(
    "notes",
    [{ kind: "pin", at: [1, 2], label: "hi", id: "x" }],
    () => {},
  );
  const binding = annotationBinding(data),
    state = binding.read();
  data.commit({
    remove: ["x"],
    put: [{ kind: "pin", at: [3, 4], id: "z", label: "new" }],
  });
  binding.write(state);
  assert.equal(data.get("x").label, "hi");
  assert.equal(data.get("z"), undefined);
});
test("verified incremental delivery, invalid next version, offline ZIP and rollback", async (t) => {
  const dir = new URL("../../spec/scene/examples/hills/", import.meta.url);
  const m = JSON.parse(await readFile(new URL("scene.json", dir)));
  const root = "https://example.invalid/",
    url = root + m.id + ".json",
    cache = new Map(),
    files = new Map();
  const hash = (b) => createHash("sha256").update(b).digest("hex");
  const requests = [];
  t.mock.method(globalThis, "fetch", async (u) => {
    requests.push(u.href);
    return new Response(files.get(u.href), {
      status: files.has(u.href) ? 200 : 404,
    });
  });
  async function publish(revision) {
    const base = root + m.id + "-r" + revision + "/";
    const doc = JSON.stringify({ ...m, revision, delivery: "hosted" }),
      assets = {};
    files.set(base + "scene.json", doc);
    for (const a of m.assets) {
      const b = await readFile(new URL(a.path, dir));
      files.set(base + a.path, b);
      assets[a.path] = hash(b);
    }
    files.set(
      url,
      JSON.stringify({
        id: m.id,
        revision,
        manifest: hash(doc),
        assets,
        version: 1,
      }),
    );
  }
  const channel = createSceneChannel(url, {
    match: async (k) => cache.get(k)?.clone(),
    put: async (k, v) => cache.set(k, v),
  });
  await publish(1);
  const first = await channel.load();
  assert.ok(first.downloaded > 0);
  first.scene.dispose();
  requests.length = 0;
  await publish(2);
  const second = await channel.load();
  assert.equal(requests.length, 2);
  assert.ok(second.reused > 0);
  const fromZip = await loadAmenonuScene(second.packageZip());
  assert.equal(fromZip.manifest.delivery, "package");
  fromZip.dispose();
  second.scene.dispose();
  await publish(3);
  files.set(root + m.id + "-r3/scene.json", "{}");
  await assert.rejects(channel.load(), /digest/);
  await publish(1);
  await assert.rejects(channel.load(), /stale/);
  files.clear();
  requests.length = 0;
  const previous = await channel.load({ offline: true });
  assert.equal(previous.revision, 2);
  previous.scene.dispose();
  assert.equal(requests.length, 0);
  assert.throws(() => createSceneChannel("http://example.com/city.json"));
});
