import { preview } from "vite";
import { chromium } from "playwright-core";
import assert from "node:assert/strict";
const server = await preview({
  preview: { host: "127.0.0.1", port: 4191, strictPort: true },
});
const browser = await chromium.launch({ channel: "chrome", headless: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1440, height: 930 },
  });
  const errors = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.log(e.message.slice(0, 260));
  });
  page.on("console", (e) => {
    if (
      /shader error|VALIDATE_STATUS|GL_INVALID|context lost/i.test(e.text())
    ) {
      errors.push(e.text().slice(0, 700));
      console.log(errors.at(-1));
    }
  });
  await page.goto(
    "http://127.0.0.1:4191/?multi&bench&offline&ui&case=same&n=2",
  );
  await page.waitForFunction(() => window.multi?.entries?.length === 2);
  await page.evaluate(async () => {
    const { entries, demo, T, camera, renderer } = multi;
    await Promise.all(entries.map((e) => e.map.ready));
    const map = entries[0].map,
      v = demo.get(map);
    window.clickPoint = (id, x = 0, y = 0) => {
      const z = v.zones.find(
        (z) => z.target.id === id || z.target.panel === id,
      );
      const p = z.p.clone();
      if (z.q) p.add(new T.Vector3(x * z.r, y * z.r, 0).applyQuaternion(z.q));
      const pt = map.board.localToWorld(p).project(camera),
        rect = renderer.domElement.getBoundingClientRect();
      return [
        rect.left + ((pt.x + 1) * rect.width) / 2,
        rect.top + ((1 - pt.y) * rect.height) / 2,
      ];
    };
  });
  await page.waitForTimeout(550);
  await page.screenshot({ path: "/tmp/ui.jpg" });
  const click = async (...args) =>
    page.mouse.click(...(await page.evaluate((a) => clickPoint(...a), args)));
  await click("3");
  await page.waitForTimeout(250);
  await page.screenshot({ path: "/tmp/uicard.jpg" });
  assert.equal(
    await page.evaluate(
      () => multi.demo.get(multi.entries[0].map).messages.size,
    ),
    1,
  );
  await click("info", -0.45, -0.29);
  assert.equal(
    await page.evaluate(
      () => multi.demo.get(multi.entries[0].map).selected?.id,
    ),
    "route",
  );
  await click("info", 0.82, 0.32);
  assert.equal(
    await page.evaluate(
      () => multi.demo.get(multi.entries[0].map).messages.size,
    ),
    0,
  );
  await page.locator("#uiDetails summary").click();
  const station = page
    .locator("#uiList button:visible")
    .filter({ hasText: "東京駅" });
  await station.focus();
  const changes = await page.evaluate(async () => {
    const v = multi.demo.get(multi.entries[0].map);
    const list = v.region;
    let count = 0;
    const original = list.replaceChildren.bind(list);
    list.replaceChildren = (...args) => {
      count++;
      original(...args);
    };
    const frame = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    const source = v.bindings.get("walk-0");
    source.unbind();
    const binding = v.bind(source.data, source.style);
    await frame();
    count = 0;
    for (let i = 1; i <= 40; i++) binding.setStyle({ opacity: i / 40 });
    await frame();
    const opacityChanges = count;
    for (let i = 0; i < 40; i++) binding.setStyle({ visible: i % 2 === 1 });
    const immediate = count;
    await frame();
    const total = count;
    list.replaceChildren = original;
    window.toggleWalk = (visible) => binding.setStyle({ visible });
    return {
      opacityChanges,
      immediate,
      total,
      focus: document.activeElement.textContent,
    };
  });
  assert.equal(changes.immediate, 0);
  assert.equal(changes.opacityChanges, 0);
  assert.equal(changes.total, 1);
  assert.equal(changes.focus, "東京駅");
  await page.keyboard.press("Enter");
  await page.waitForFunction(
    () => multi.demo.get(multi.entries[0].map).messages.size === 1,
  );
  await page.keyboard.press("Escape");
  assert.equal(
    await page.evaluate(
      () => multi.demo.get(multi.entries[0].map).messages.size,
    ),
    0,
  );
  assert.equal(
    await page.evaluate(() => document.activeElement.textContent),
    "東京駅",
  );
  await page.evaluate(() => toggleWalk(false));
  await station.waitFor({ state: "hidden" });
  await page.evaluate(() => toggleWalk(true));
  await station.waitFor({ state: "visible" });
  await station.focus();
  await page.evaluate(() => {
    const v = multi.demo.get(multi.entries[0].map);
    const options = {
      id: "long",
      anchor: { source: "walk-0", id: "3" },
      title: "説明",
      body: "本文".repeat(44),
    };
    const old = v.message(options);
    old.close();
    v.message(options);
    old.close();
  });
  await page.waitForFunction(() =>
    multi.demo
      .get(multi.entries[0].map)
      .zones.some((z) => z.card?.id === "long"),
  );
  await click("long", 0.4, 0.32);
  assert.equal(
    await page.evaluate(() =>
      multi.demo.get(multi.entries[0].map).pages.get("long"),
    ),
    1,
  );
  await click("long", 0.82, 0.32);
  const checks = await page.evaluate(async () => {
    const { maps, demo, entries, camera, T, renderer } = multi;
    const next = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    const [a, b] = entries.map((e) => e.map);
    const v = demo.get(a),
      w = demo.get(b),
      data = maps.ui.sources.get("walk-0");
    const key = { source: data.source, id: "3" };
    let activate = 0,
      edit = 0,
      cancel = 0,
      stale = 0;
    const dismissed = [];
    v.on("activate", () => activate++);
    v.on("edit", () => edit++);
    v.on("cancel", () => cancel++);
    v.on("error", (e) => {
      if (e.code === "STALE_REVISION") stale++;
    });
    v.on("dismiss", (e) => dismissed.push(e.reason));
    const pin = () =>
      a.board.localToWorld(v.zones.find((z) => z.target.id === "3").p.clone());
    const ray = (p) =>
      new T.Ray(
        camera.position.clone(),
        p.clone().sub(camera.position).normalize(),
      );
    const check = (x, name) => {
      if (!x) throw Error(name);
    };
    await next();
    const old = data.get("3").at,
      center = a.displayed.center;
    const start = pin();
    const end = start.clone().add(new T.Vector3(0.08, 0, 0));
    check(maps.pointerDown(10, ray(start))?.ui?.id === "3", "pin press");
    maps.pointerMove(10, ray(end));
    await next();
    check(
      pin().distanceTo(end) < 0.001 && data.get("3").at[0] === old[0],
      "preview isolation",
    );
    maps.pointerUp(10);
    await next();
    check(
      edit === 1 &&
        activate === 0 &&
        data.get("3").at[0] !== old[0] &&
        data.get("route").path[3][0] === data.get("3").at[0] &&
        center === a.displayed.center,
      "commit",
    );
    check(w.zones.find((z) => z.target.id === "3").p.x > 0.09, "peer");
    maps.pointerDown(10, ray(pin()));
    maps.pointerMove(10, ray(start));
    data.commit({ put: [{ ...data.get("route"), progress: 0.6 }] });
    maps.pointerUp(10);
    check(stale === 1 && cancel === 1 && edit === 1, "revision guard");
    await next();
    const p = pin();
    maps.contact("finger", p, 0.009);
    maps.contact("finger", p, 0.009);
    maps.cancelInput("finger");
    check(
      activate === 1 &&
        v.messages.size === 1 &&
        !w.messages.size &&
        !w.selected,
      "finger",
    );
    const m = { anchor: key, title: "<b>TEST</b>", body: "<img src=x>" };
    v.message({ id: "two", ...m });
    check(
      dismissed.includes("replaced") && !document.querySelector("#uiList img"),
      "text safety",
    );
    a.setOpacity(0);
    await next();
    check(
      !v.activate(key, { kind: "voice", id: "x" }) &&
        !maps.pointerDown(20, ray(p)),
      "invisible",
    );
    a.setOpacity(1);
    await next();
    const hit = maps.pointerDown(10, ray(pin()));
    check(hit?.ui?.id === "3", "capture before removal");
    data.commit({ remove: ["3"] });
    maps.pointerUp(10);
    check(
      cancel === 2 && dismissed.includes("anchorRemoved") && activate === 1,
      "cancel on remove",
    );
    await next();
    const line = v.zones.find((z) => z.end);
    const middle = a.board.localToWorld(line.p.clone().lerp(line.end, 0.5));
    let along;
    v.on("activate", (h) => (along = h.alongM));
    maps.pointerDown(11, ray(middle));
    maps.pointerUp(11);
    check(along > 0, "route measure");
    await next();
    const handle = v.zones.find((z) => z.vertex === 1);
    const pos = a.board.localToWorld(handle.p.clone());
    const before = data.get("route").path[1][0];
    maps.pointerDown(12, ray(pos));
    maps.pointerMove(12, ray(pos.clone().add(new T.Vector3(0.04, 0, 0))));
    maps.pointerUp(12);
    check(data.get("route").path[1][0] !== before, "route vertex edit");
    return { activate, edit, cancel, stale, dismissed, along };
  });
  console.log(checks);
  await page.locator("#cross").click();
  for (const resolution of [1024, 1536, 2048]) {
    await page.selectOption("#stereo", String(resolution));
    await page.waitForTimeout(250);
    const res = await page.evaluate(() => [
      multi.stereo.size,
      multi.maps.metrics.transparencyMode,
    ]);
    assert.equal(res[0], resolution);
    assert.ok(["crop", "full"].includes(res[1]));
  }
  await page.screenshot({ path: "/tmp/uistereo.jpg" });
  await page.evaluate(() => {
    const { maps, demo, entries } = multi;
    const data = maps.ui.sources.get("walk-0");
    data.dispose();
    data.dispose();
    for (const { map } of entries)
      if (demo.get(map).bindings.size) throw Error("unbind");
    const ui = maps.ui;
    entries[0].map.dispose();
    ui.dispose();
    ui.dispose();
    if (document.querySelector("#uiList section") || maps.ui)
      throw Error("cleanup");
  });
  assert.deepEqual(errors, []);
  console.log("OK");
} finally {
  await browser.close();
  await server.close();
}
