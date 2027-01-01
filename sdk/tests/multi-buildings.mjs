import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  build: { outDir: "build" },
  preview: { host: "127.0.0.1", port: 4383 },
});
const browser = await chromium.launch({ channel: "chrome" });
try {
  const p = await browser.newPage();
  const errors = [];
  p.on("pageerror", (e) => errors.push(e.message));
  const url = server.resolvedUrls.local[0] + "?offline=&multi=1";
  await p.goto(url);
  await p.waitForFunction(() =>
    /[1-9]\d*\/\d+ 件/.test(document.querySelector("#vectorInfo")?.textContent),
  );
  assert(await p.isChecked("#vector"));
  for (const scenario of ["cities", "same"]) {
    await p.goto(url + "&bench&vector&case=" + scenario + "&n=2");
    await p.waitForFunction(
      () =>
        window.multi?.entries?.length === 2 &&
        multi.entries.every(({ map }) => map.vectorBuildingInfo?.visible > 0),
    );
    const rows = await p.evaluate(() =>
      multi.entries.map(({ map }) => {
        const m = map.model.getObjectByName("PMTiles buildings");
        return {
          ...map.vectorBuildingInfo,
          triangles: m.geometry.index.count / 3,
          height: m.geometry.attributes.position.array.some(
            (n, i) => i % 3 === 1 && n > 0,
          ),
        };
      }),
    );
    assert(rows.every((r) => r.worker && r.triangles > 0 && r.height));
    if (scenario === "same") {
      assert.equal(rows[0].count, rows[1].count);
      assert(rows[1].hits > 0);
    }
    console.log(
      scenario,
      rows.map((r) => [r.count, r.hits]),
    );
    await p.selectOption("#vectorLOD", "low");
    await p.waitForFunction(() =>
      multi.entries.some(
        ({ map }) =>
          map.vectorBuildingInfo.lod === "low" &&
          map.vectorBuildingInfo.policy === "low",
      ),
    );
    await p.uncheck("#vector");
    await p.waitForFunction(
      () =>
        multi.entries.filter(({ map }) => map.vectorBuildingInfo).length === 1,
    );
    await p.check("#vector");
    await p.waitForFunction(() =>
      multi.entries.every(({ map }) => map.vectorBuildingInfo?.visible > 0),
    );
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  await server.close();
}
