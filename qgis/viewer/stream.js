// A live window always addresses the original QGIS extent. Integer coordinates
// let an outward movement hit the same cache entry as the inbound pass.
const el = (id) => document.getElementById(id);
export function nextWindow(current, zoom, distance, target) {
  const [level, i, j] = current;
  const max = Math.min(4, Math.floor(22 - zoom));
  let change = 0;
  while (distance < 0.62 && level + change < max) {
    change++;
    distance *= 2;
  }
  while (distance > 1.55 && level + change > 0) {
    change--;
    distance /= 2;
  }
  const scale = 2 ** change;
  const snap = (index, offset) =>
    !change && Math.abs(offset) < 0.28
      ? index
      : Math.round((index + 4 * offset) * scale);
  return [level + change, snap(i, target.x), snap(j, target.z)];
}

// New centre in units of the previous map, before world rotation and scaling.
export function windowShift(previous, next) {
  const ratio = 2 ** (previous[0] - next[0]);
  return {
    ratio,
    x: (next[1] * ratio - previous[1]) / 4,
    z: (next[2] * ratio - previous[2]) / 4,
  };
}

export function terrainStream(key, camera, controls, apply) {
  let address = [0, 0, 0],
    root,
    displayed,
    desktop,
    generation,
    request,
    changing = false,
    candidate,
    since,
    retryAt = 0;
  const status = el("streamStatus");
  const enabled = () =>
    root &&
    el("follow").checked &&
    el("stream").checked &&
    !el("measure").checked;
  function summary() {
    return address.some(Boolean)
      ? "3D範囲 · " + 2 ** address[0] + "倍 · 地形と背景のみ追加"
      : "";
  }
  function abort() {
    candidate = null;
    retryAt = 0;
    if (request) {
      request.abort();
      request = null;
      note(summary());
      status.dataset.cancelled = String(
        1 + Number(status.dataset.cancelled || 0),
      );
    }
  }
  function note(text) {
    status.dataset.address = address.join("/");
    status.textContent = text;
  }
  function bind(data, id) {
    if (root === data && generation === id) return false;
    abort();
    displayed = root = data;
    generation = id;
    address = [0, 0, 0];
    if (desktop) desktop = { address, displayed };
    el("streamControl").hidden = !data;
    note("");
    return true;
  }
  async function install(payload, next) {
    displayed = payload;
    address = next;
    note(summary());
    await apply(
      payload.view,
      payload,
      payload.address ? generation + "/" + payload.address : generation,
    );
  }
  async function show(payload, next, moveXR) {
    const shift = windowShift(address, next);
    if (moveXR) moveXR(shift, displayed, payload);
    else {
      const target = controls.target;
      const delta = camera.position
        .clone()
        .sub(target)
        .multiplyScalar(1 / shift.ratio);
      target.x = (target.x - shift.x) / shift.ratio;
      target.z = (target.z - shift.z) / shift.ratio;
      camera.position.copy(target).add(delta);
      changing = true;
      try {
        controls.update();
      } finally {
        changing = false;
      }
    }
    await install(payload, next);
  }
  async function load(next, moveXR) {
    if (!next.some(Boolean)) return show(root, next, moveXR);
    const started = performance.now();
    const ctrl = (request = new AbortController());
    note("地形を読み込み中…");
    let data;
    try {
      const res = await fetch("/terrain/" + generation + "/" + next.join("/"), {
        headers: { Authorization: "Bearer " + key },
        signal: AbortSignal.any([ctrl.signal, AbortSignal.timeout(5000)]),
      });
      if (!res.ok) throw Error(String(res.status));
      data = await res.json();
    } catch {
      if (!ctrl.signal.aborted) {
        request = null;
        retryAt = performance.now() + 2500;
        note(
          "地形を取得できません。範囲・DEMを確認するか視点をリセットしてください。",
        );
      }
      return;
    }
    if (ctrl.signal.aborted) return;
    request = null;
    if (!enabled()) {
      note(el("measure").checked ? "計測中は範囲を固定" : summary());
      return;
    }
    await show(data, next, moveXR);
    if (address === next)
      status.dataset.detailMs = String(Math.round(performance.now() - started));
  }
  async function seek() {
    if (!enabled() || desktop) return;
    const next = nextWindow(
      address,
      root.view.zoom,
      camera.position.distanceTo(controls.target),
      controls.target,
    );
    if (address.every((n, i) => n === next[i])) return;
    abort();
    await load(next);
  }
  return {
    bind,
    seek,
    abort,
    enterXR() {
      abort();
      desktop = { address, displayed };
    },
    async exitXR() {
      abort();
      const saved = desktop;
      desktop = null;
      if (saved?.displayed && saved.displayed !== displayed)
        await install(saved.displayed, saved.address);
    },
    async xrStep(time, target, distance, moveXR) {
      if (!desktop || !enabled() || !target) {
        abort();
        return;
      }
      const next = nextWindow(address, root.view.zoom, distance, target);
      if (address.every((n, i) => n === next[i])) {
        abort();
        return;
      }
      const id = next.join("/");
      // Require two stable observations; a new pose supersedes pending work.
      if (candidate !== id) {
        abort();
        candidate = id;
        since = time;
        return;
      }
      if (request || time - since < 150 || performance.now() < retryAt) return;
      await load(next, moveXR);
    },
    get active() {
      return address.some(Boolean);
    },
    moving() {
      if (!changing && request && !desktop) abort();
    },
    async home(reset) {
      abort();
      const moved = address.some(Boolean);
      address = [0, 0, 0];
      reset();
      note("");
      if (root && moved) await install(root, address);
    },
  };
}
