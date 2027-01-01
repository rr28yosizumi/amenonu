import { preview } from "vite";
import { chromium } from "playwright-core";
import { writeFileSync } from "node:fs";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4193, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const p = await browser.newPage({ viewport: { width: 1280, height: 880 } });
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  p.on("console", (e) => {
    if (/shader error|VALIDATE_STATUS|GL_INVALID/i.test(e.text()))
      errors.push(e.text().slice(0, 140));
  });
  await p.goto("http://127.0.0.1:4193/?multi&bench&case=same");
  await p.waitForFunction(() => window.multi?.entries);
  await p.evaluate(() => Promise.all(multi.entries.map((e) => e.map.ready)));
  for (let i = 0; i < 2; i++) {
    await p.locator("#boards button").nth(i).click();
    await p.check("#city");
    await p.selectOption("#lod", i ? "lod1" : "lod2");
  }
  await p.waitForFunction(
    () =>
      multi.entries[0].map.getLODState().matched > 10 &&
      multi.entries[1].map.city.status === "visible",
    null,
    { timeout: 60000 },
  );
  await p.waitForTimeout(3500);
  const result = await p.evaluate(() => {
    const { entries, T, maps } = multi,
      map = entries[0].map;
    const points = [];
    for (let i = 0; i < 48; i++) {
      const origin = map.localToWorld(
        new T.Vector3(0.33 * Math.cos(i), 1, 0.32 * Math.sin(i * 5)),
      );
      const hit = maps.raycast(new T.Ray(origin, new T.Vector3(0, -1, 0)));
      if (hit?.layer === "plateau")
        points.push(hit.point.add(new T.Vector3(0, 0.002, 0)));
    }
    const radius = 0.009;
    // Compare on exactly the same loaded LOD snapshot, including active index ranges.
    let triangles = 0;
    const full = (center) => {
      const sphere = new T.Sphere(center, radius);
      let nearest = Infinity;
      const tri = new T.Triangle(),
        p = new T.Vector3();
      map.content.traverseVisible((m) => {
        if (!(m instanceof T.Mesh)) return;
        const g = m.geometry;
        if (!g.boundingSphere) g.computeBoundingSphere();
        if (
          !sphere.intersectsSphere(
            g.boundingSphere.clone().applyMatrix4(m.matrixWorld),
          )
        )
          return;
        const pos = g.attributes.position;
        const index = (i) => (g.index ? g.index.getX(i) : i);
        const end = Math.min(
          g.index?.count ?? pos.count,
          g.drawRange.start + g.drawRange.count,
        );
        for (let i = g.drawRange.start; i + 2 < end; i += 3) {
          triangles++;
          tri.a.fromBufferAttribute(pos, index(i)).applyMatrix4(m.matrixWorld);
          tri.b
            .fromBufferAttribute(pos, index(i + 1))
            .applyMatrix4(m.matrixWorld);
          tri.c
            .fromBufferAttribute(pos, index(i + 2))
            .applyMatrix4(m.matrixWorld);
          tri.closestPointToPoint(center, p);
          const d = center.distanceTo(p);
          if (d <= radius && d < nearest && map.city.area.contains(p))
            nearest = d;
        }
      });
      return nearest;
    };
    const fast = (p) =>
      maps.overlapSphere(p, radius).find((h) => h.map === map)?.distance ??
      Infinity;
    const measure = (fn) => {
      const start = performance.now(),
        dist = points.map(fn);
      return { ms: (performance.now() - start) / points.length, dist };
    };
    const before = measure(full),
      cold = measure(fast);
    const runs = Array.from({ length: 10 }, () => measure(fast).ms);
    return {
      points: points.length,
      trianglesPerPoint: Math.round(triangles / points.length),
      buildings: map.getLODState().buildings,
      fullMs: before.ms,
      coldBatchMs: cold.ms * points.length,
      warmMs: runs.reduce((a, b) => a + b, 0) / runs.length,
      maxDistanceError: Math.max(
        ...before.dist.map((d, i) => Math.abs(d - cold.dist[i])),
      ),
    };
  });
  console.log(result);
  assert.ok(result.points > 0 && result.maxDistanceError < 1e-7);
  await p.click("#cross");
  await p.waitForTimeout(1200);
  const overlap = await p.evaluate(async () => ({
    perf: await multi.measure(),
    metrics: multi.maps.metrics,
  }));
  assert.equal(overlap.metrics.transparencyLayers, 2);
  await p.screenshot({ path: "/tmp/space-real.jpg" });
  console.log(overlap);
  assert.deepEqual(errors, []);
  writeFileSync(
    "tests/spatial-real.json",
    JSON.stringify({ result, overlap }, null, 2),
  );
} finally {
  await browser.close();
  await server.close();
}
