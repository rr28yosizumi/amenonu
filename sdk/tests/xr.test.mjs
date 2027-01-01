import test from "node:test";
import assert from "node:assert/strict";
import {
  diagnoseXR,
  enterImmersive,
  startXR,
  xrError,
  xrSessionInfo,
  XRFrameWindow,
} from "../dist/scene.js";

function environment(t, xr, secure = true) {
  for (const [key, value] of Object.entries({
    isSecureContext: secure,
    navigator: { xr },
  })) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (old) Object.defineProperty(globalThis, key, old);
      else delete globalThis[key];
    });
  }
}

test("diagnostics probes modes independently without requesting permissions", async (t) => {
  let requests = 0;
  environment(t, {
    isSessionSupported: async (mode) => {
      if (mode === "immersive-ar") throw new DOMException("", "SecurityError");
      return true;
    },
    requestSession: () => requests++,
  });
  assert.deepEqual(await diagnoseXR(true), {
    webgl2: true,
    secure: true,
    webxr: true,
    vr: "supported",
    ar: "blocked",
    fallback: "desktop",
  });
  assert.equal(requests, 0);
});
test("insecure origins do not request a session", async (t) => {
  environment(t, {}, false);
  assert.equal((await diagnoseXR(true)).vr, "blocked");
  await assert.rejects(startXR({}, "immersive-ar"), { code: "XR_INSECURE" });
});
test("WebGL unavailable and no XR system", async (t) => {
  environment(t, undefined);
  assert.equal((await diagnoseXR(false)).fallback, "unavailable");
  await assert.rejects(startXR({}, "immersive-vr"), { code: "XR_UNAVAILABLE" });
});
test("XR request stays in the gesture, guards double entry and permits retry", async (t) => {
  const calls = [];
  const session = { end: async () => calls.push("end") };
  environment(t, {
    requestSession: async (mode, init) => {
      calls.push([mode, init]);
      return session;
    },
  });
  const renderer = {
    xr: {
      setSession: async () => {
        throw Error("context lost");
      },
    },
  };
  const first = enterImmersive(renderer, "immersive-ar");
  assert.deepEqual(calls, [
    [
      "immersive-ar",
      {
        requiredFeatures: ["local-floor"],
        optionalFeatures: ["hand-tracking"],
      },
    ],
  ]);
  await assert.rejects(enterImmersive(renderer, "immersive-vr"), {
    code: "XR_BUSY",
  });
  await assert.rejects(first, { code: "XR_FAILED" });
  assert.equal(calls[1], "end");
  renderer.xr.setSession = async () => {};
  const init = { optionalFeatures: ["hit-test"] };
  assert.equal(await startXR(renderer, "immersive-ar", init), session);
  assert.equal(calls[2][1], init);
  renderer.xr.isPresenting = true;
  await assert.rejects(startXR(renderer, "immersive-vr"), { code: "XR_BUSY" });
});
test("diagnostic errors retain cause and runtime features are distinct from mode support", () => {
  for (const [name, code] of Object.entries({
    SecurityError: "XR_SECURITY",
    NotAllowedError: "XR_DENIED",
    NotSupportedError: "XR_UNSUPPORTED",
    AbortError: "XR_ABORTED",
    InvalidStateError: "XR_BUSY",
  })) {
    const e = new DOMException("", name);
    assert.equal(xrError(e).code, code);
    assert.equal(xrError(e).cause, e);
  }
  const info = xrSessionInfo({
    inputSources: [
      {
        hand: {},
        profiles: ["generic-hand"],
        targetRayMode: "tracked-pointer",
        handedness: "left",
      },
    ],
    environmentBlendMode: "opaque",
  });
  assert.equal(info.inputs[0].hand, true);
  assert.equal(info.features, null);
  assert.equal(info.frameRate, null);
});
test("bounded intervals, late count, percentile, pause and reset", () => {
  const w = new XRFrameWindow(3);
  for (const n of [0, 50, 60, 70, 70, NaN, 90]) w.tick(n);
  assert.deepEqual(w.read(90), {
    samples: 3,
    elapsedMs: 40,
    fps: 75,
    p50: 10,
    p95: 20,
    p99: 20,
    late: 1,
  });
  w.pause();
  w.tick(4000);
  assert.equal(w.read().elapsedMs, 40);
  w.reset();
  assert.equal(w.read().fps, null);
  assert.throws(() => new XRFrameWindow(0));
});
