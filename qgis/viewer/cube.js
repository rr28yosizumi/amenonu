import { parseSpatialCube } from "@sdk/grid-api.js";
const el = (id) => document.getElementById(id);
const stamp = (ms) =>
  new Date(ms).toISOString().replace("T", " ").replace(".000Z", "Z");

export function timeline(live, palettes, onFrame) {
  const cache = new WeakMap();
  function prepare(dataset) {
    if (!cache.has(dataset)) cache.set(dataset, parseSpatialCube(dataset));
    return cache.get(dataset);
  }
  let timed,
    vertical,
    time,
    z,
    timer,
    cursor = null,
    frame = 0,
    level = -1;
  const slider = el("frame"),
    slice = el("slice"),
    follow = el("followTime");
  function stop() {
    clearInterval(timer);
    timer = null;
    el("play").textContent = "▶ 再生";
  }
  function update() {
    if (time) {
      const start = time.startMs + frame * time.step;
      el("date").textContent =
        frame < 0
          ? "期間外"
          : stamp(start) +
            "\n～ " +
            stamp(Math.min(time.endMs, start + time.step));
      slider.value = Math.max(0, frame);
    }
    if (z) {
      const band = level < 0 ? null : vertical.band(level);
      el("band").textContent =
        level < 0 ? "全高度" : band.baseM + " ～ " + band.topM + " m";
      slice.value = level;
    }
    el("cube").dataset.frame = frame;
    el("cube").dataset.level = level;
  }
  function seek(ms) {
    cursor = ms;
    if (!time || !live || !follow.checked) return false;
    if (ms == null) ms = time.startMs;
    const next = timed.timeIndexAt(ms);
    if (next === frame) return false;
    frame = next;
    update();
    return true;
  }
  function configure(layers) {
    const cubes = layers
      .filter((l) => l.dataset.config)
      .map((l) => prepare(l.dataset));
    timed = cubes.find((c) => c.timeStepMs);
    time = timed ? { ...timed.time, step: timed.timeStepMs } : null;
    vertical = cubes.find((c) => c.vertical);
    z = vertical?.vertical;
    el("cube").hidden = !cubes.length;
    el("clock").hidden = !time;
    el("vertical").hidden = !z;
    el("timeLink").hidden = !live;
    if (time) {
      slider.max = timed.timeCount - 1;
      if (frame > +slider.max || frame < 0) frame = 0;
      seek(cursor);
    } else stop();
    if (z) {
      slice.max = vertical.zCount - 1;
      if (level > +slice.max) level = -1;
    }
    update();
  }
  function manual() {
    stop();
    follow.checked = false;
  }
  slider.oninput = () => {
    manual();
    frame = +slider.value;
    update();
    onFrame();
  };
  slice.oninput = () => {
    level = +slice.value;
    update();
    onFrame();
  };
  follow.onchange = () => {
    stop();
    if (seek(cursor)) onFrame();
  };
  el("play").onclick = () => {
    if (timer) return stop();
    manual();
    el("play").textContent = "Ⅱ 停止";
    timer = setInterval(() => {
      frame = (frame + 1) % (+slider.max + 1);
      update();
      onFrame();
    }, +el("speed").value);
  };
  el("speed").onchange = () => {
    if (timer) {
      stop();
      el("play").click();
    }
  };
  function convert(p, span) {
    if (!p.dataset.config) return p;
    const cube = prepare(p.dataset);
    const v = cube.vertical,
      t = cube.timeStepMs ? frame : 0,
      l = v ? level : -1;
    const cells = cube
      .frame(t, l < 0 ? null : l, {
        colors: palettes[p.palette],
        maxHeightM: p.height || Math.min(100000, span * 0.24),
      })
      .map((c) => ({
        id: c.key,
        cell: c.id,
        value: c.value,
        kind: "polygon",
        base: c.baseM,
        height: c.topM,
        parts: [c.rings],
        style: { alpha: 1, width: 0, color: c.color },
      }));
    return {
      ...p,
      cube,
      version: [p.version, t, l, v || p.height ? 0 : span].join("/"),
      dataset: { grid: { type: "original" }, cells },
    };
  }
  return { configure, seek, convert, stop };
}
