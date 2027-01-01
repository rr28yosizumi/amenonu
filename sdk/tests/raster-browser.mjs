import { chromium } from "playwright-core";
import { spawnSync } from "node:child_process";
export const launch = () =>
  chromium.launch(
    process.env.CHROMIUM_EXECUTABLE
      ? { executablePath: process.env.CHROMIUM_EXECUTABLE }
      : { channel: "chrome" },
  );
export async function footprint(browser) {
  if (process.platform !== "darwin") return null;
  const session = await browser.newBrowserCDPSession();
  const { processInfo } = await session.send("SystemInfo.getProcessInfo");
  await session.detach();
  let mb = 0;
  for (const { id } of processInfo) {
    const r = spawnSync("/usr/bin/footprint", [String(id)], {
      encoding: "utf8",
    });
    const match = /Footprint: ([\d.]+) (KB|MB|GB)/.exec(r.stdout);
    if (!match) return null;
    mb += Number(match[1]) * { KB: 1 / 1024, MB: 1, GB: 1024 }[match[2]];
  }
  return mb;
}

export async function textureHash() {
  const { renderer, entries } = multi,
    m = entries[0].map;
  const gl = renderer.getContext(),
    prev = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING),
    fb = gl.createFramebuffer(),
    texture = m.land.material.map;
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, fb);
  gl.framebufferTexture2D(
    gl.READ_FRAMEBUFFER,
    gl.COLOR_ATTACHMENT0,
    gl.TEXTURE_2D,
    renderer.properties.get(texture).__webglTexture,
    0,
  );
  const { width, height } = texture.image;
  const pixels = new Uint8Array(width * height * 4);
  gl.readPixels(0, 0, width, height, gl.RGBA, gl.UNSIGNED_BYTE, pixels);
  gl.bindFramebuffer(gl.READ_FRAMEBUFFER, prev);
  gl.deleteFramebuffer(fb);
  if (!pixels.some((x) => x)) throw Error("empty map");
  const hash = [
    ...new Uint8Array(await crypto.subtle.digest("SHA-256", pixels)),
  ].join("-");
  return hash;
}
