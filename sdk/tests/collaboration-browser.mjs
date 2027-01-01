import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync } from "node:fs";
import { deliveryFixture } from "./delivery-fixture.mjs";
import { chromium } from "playwright-core";
import { preview } from "vite";
const { site, vault, binary } = deliveryFixture("collaboration");
mkdirSync(site);
const grant = (user, role) =>
  execFileSync(binary, ["grant", vault, "city", user, role, "600"], {
    encoding: "utf8",
  }).trim();
const tokens = [
  grant("aki", "presenter"),
  grant("mei", "editor"),
  grant("kai", "reader"),
];
async function serve(port) {
  const p = spawn(binary, ["serve-private", site, String(port), vault]);
  const target = String((await once(p.stdout, "data"))[0]).trim();
  return { p, target };
}
let server,
  browser,
  origin = await serve(0);
try {
  server = await preview({
    mode: "hello",
    preview: {
      host: "127.0.0.1",
      port: 4387,
      proxy: { "/maps": { target: origin.target, rewrite: (p) => p.slice(5) } },
    },
  });
  const base = server.resolvedUrls.local[0],
    url = origin.target + "/rooms/city";
  const post = (token, body) =>
    fetch(url, {
      method: "POST",
      headers: { Authorization: "Bearer " + token },
      body: JSON.stringify(body),
    });
  assert.equal((await post("bad", {})).status, 401);
  assert.equal(
    (await post(tokens[2], { type: "put", version: 0 })).status,
    403,
  );
  assert.equal(
    (await post(tokens[1], { type: "view", version: 0 })).status,
    403,
  );
  assert.equal(
    (await post(tokens[1], { type: "remove", version: 10, id: "d1" })).status,
    409,
  );
  assert.equal(
    (
      await post(tokens[1], {
        type: "put",
        version: 0,
        id: "a",
        value: { kind: "line", points: [], label: "x" },
      })
    ).status,
    400,
  );
  browser = await chromium.launch({ channel: "chrome" });
  const errors = [];
  const people = [];
  for (let i = 0; i < 3; i++) {
    const p = await browser.newPage({ viewport: { width: 1280, height: 860 } });
    p.setDefaultTimeout(9000);
    p.on("pageerror", (e) => errors.push(e.message));
    people.push(p);
    await p.goto(base + "apps/lab/?bench");
    await p.waitForFunction(
      () =>
        (window.app && app.maps[0].status === "ready") ||
        document.querySelector("#error").textContent,
    );
    assert.equal(await p.textContent("#error"), "");
    await p.fill("#key", tokens[i]);
    await p.check("#pose");
    await p.click("#join");
    await p.waitForFunction(
      () =>
        document.querySelector("#status").textContent.includes("版") ||
        document.querySelector("#error").textContent,
    );
    assert.equal(await p.textContent("#error"), "");
  }
  const [host, writer, reader] = people;
  assert.ok(await reader.isDisabled("#put"));
  assert.ok(await writer.isDisabled("#present"));
  const until = (p, n) =>
    p.waitForFunction(
      (n) => document.querySelector("#status").textContent.includes("版 " + n),
      n,
    );
  await reader.check("#follow");
  await writer.selectOption("#kind", "area");
  for (const [x, y] of [
    [385, 380],
    [535, 390],
    [460, 510],
  ])
    await writer.mouse.click(x, y);
  await writer.click("#put");
  await until(reader, 1);
  assert.ok((await reader.textContent("#measurement")).includes("m²"));
  await writer.selectOption("#area", { index: 1 });
  await writer.fill("#threshold", "30");
  await writer.click("#analyze");
  await until(reader, 2);
  assert.equal(await reader.inputValue("#threshold"), "30");
  await until(host, 2);
  await host.evaluate(() => app.maps[0].jumpTo([139.0001, 35], 16));
  await host.click("#present");
  await until(reader, 3);
  assert.equal(await reader.evaluate(() => app.maps[0].zoom), 16);
  assert.equal(await writer.evaluate(() => app.maps[0].zoom), 16.6);
  assert.equal(
    await reader.evaluate(
      () => app.maps[0].board.getObjectByName("aki/head")?.name,
    ),
    "aki/head",
  );
  await writer.selectOption("#floor", "b1");
  await writer.click("#route");
  assert.ok((await writer.textContent("#route")).includes("m"));
  await writer.selectOption("#floor", "");
  await host.evaluate(() => (document.querySelector("aside").scrollTop = 0));
  if (process.env.LAB_SCREEN)
    await host.screenshot({ path: process.env.LAB_SCREEN });
  execFileSync(binary, ["revoke", vault, "city", "kai"]);
  await reader.waitForFunction(
    () => document.querySelector("#status").textContent === "未接続",
  );
  assert.equal(await reader.locator("#drawings option").count(), 0);
  await writer.click("#leave");
  await host.click("#leave");
  await Promise.all(
    [host, writer].map((p) =>
      p.waitForFunction(
        () => document.querySelector("#status").textContent === "未接続",
      ),
    ),
  );
  origin.p.kill();
  await once(origin.p, "exit");
  origin = await serve(0);
  const resumed = await (
    await fetch(origin.target + "/rooms/city", {
      method: "POST",
      headers: { Authorization: "Bearer " + tokens[0] },
      body: '{"type":"sync"}',
    })
  ).json();
  assert.equal(resumed.state.version, 3);
  assert.equal(Object.keys(resumed.state.drawings).length, 1);
  assert.deepEqual(resumed.peers, {});
  assert.deepEqual(errors, []);
  console.log(
    "Three isolated sessions, presence, area, analysis, follow, roles, conflict, revoke and restart OK",
  );
} finally {
  origin.p.kill();
  await browser?.close();
  await server?.close();
}
