// Run inside the national benchmark after the same tile set has settled.
export async function compareBuildings() {
  const { renderer: r, entries, camera, scene } = multi;
  const map = entries[0].map,
    c = map.city;
  const gl = r.getContext(),
    ext = gl.getExtension("EXT_disjoint_timer_query_webgl2");
  if (!ext) throw Error("GPU timer unavailable");
  r.setAnimationLoop(null);
  const draw = () => r.render(scene, camera);
  const materialSets = [];
  c.root.traverseVisible((o) => {
    const src = o.material;
    if (!o.isMesh || !src?.isMeshStandardMaterial || src.map) return;
    const mat = c.high
      .values()
      .next()
      .value.material(src, !!o.geometry.attributes.normal, true);
    materialSets.push([o, src, mat]);
  });
  function set(mode) {
    for (const [o, src, mat] of materialSets)
      o.material = mode === "daylight" ? mat : src;
    c.root.visible = mode !== "ground";
    c.features.tight =
      (mode === "tight" || mode === "daylight") && c.area.shape === "square";
    c.features.apply(
      [...c.active.values()].map((t) => t.group),
      [...c.high.values()].map((t) => t.group),
      [],
      map.model.matrixWorld,
      map.model.scale.x,
      c.policy,
      c.area,
      false,
    );
  }
  function pixels(mode) {
    set(mode);
    draw();
    const bytes = new Uint8Array(
      gl.drawingBufferWidth * gl.drawingBufferHeight * 4,
    );
    gl.readPixels(
      0,
      0,
      gl.drawingBufferWidth,
      gl.drawingBufferHeight,
      gl.RGBA,
      gl.UNSIGNED_BYTE,
      bytes,
    );
    return bytes;
  }
  const differences = {};
  for (const shape of ["square", "circle"]) {
    c.area.shape = shape;
    const a = pixels("wide"),
      b = pixels("tight");
    let diff = 0;
    for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
    differences[shape] = diff;
    if (diff) throw Error("Clipping changed " + shape + " channels: " + diff);
  }
  c.area.shape = "square";
  const pending = [],
    metrics = {};
  for (let i = 0; i < 612; i++) {
    await new Promise(requestAnimationFrame);
    const key = [
      "ground",
      "wide",
      "tight",
      "daylight",
      "upload",
      "upload",
      "daylight",
      "tight",
      "wide",
      "ground",
    ][Math.floor(i / 10) % 10];
    if (i % 10 === 0) set(key);
    // Upper bound for upload contention, not the normal per-frame workload.
    if (key === "upload")
      c.root.traverseVisible((o) => {
        if (o.isMesh && o.layers.mask && o.geometry.index)
          o.geometry.index.needsUpdate = true;
      });
    const q = gl.createQuery();
    gl.beginQuery(ext.TIME_ELAPSED_EXT, q);
    draw();
    gl.endQuery(ext.TIME_ELAPSED_EXT);
    pending.push({ i, key, q });
    if (gl.getParameter(ext.GPU_DISJOINT_EXT)) throw Error("GPU disjoint");
    metrics[key] ??= {
      draws: r.info.render.calls,
      triangles: r.info.render.triangles,
      times: [],
    };
    while (
      pending.length &&
      gl.getQueryParameter(pending[0].q, gl.QUERY_RESULT_AVAILABLE)
    ) {
      const sample = pending.shift();
      if (sample.i < 600 && sample.i % 10 >= 2)
        metrics[sample.key].times.push(
          gl.getQueryParameter(sample.q, gl.QUERY_RESULT) / 1e6,
        );
      gl.deleteQuery(sample.q);
    }
  }
  for (const { q } of pending) gl.deleteQuery(q);
  for (const m of Object.values(metrics)) {
    const times = m.times.sort((a, b) => a - b);
    if (times.length < 80) throw Error("Insufficient samples");
    m.p50 = times[Math.ceil(times.length * 0.5) - 1];
    m.p95 = times[Math.ceil(times.length * 0.95) - 1];
    m.samples = times.length;
    delete m.times;
  }
  return {
    differences,
    metrics,
    daylightMeshes: materialSets.filter(([, , m]) => m.isMeshBasicMaterial)
      .length,
  };
}
