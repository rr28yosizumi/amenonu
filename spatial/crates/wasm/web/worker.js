import init, { Aggregator } from "./index.js";

// One job per worker. The caller can terminate the worker at any time.
self.onmessage = async ({ data: { config, input, maxCells } }) => {
  let engine;
  try {
    const wasm = await init();
    engine = new Aggregator(config, { maxCells });
    if (input instanceof Blob) {
      const reader = input.stream().pipeThrough(new TextDecoderStream("utf-8", {fatal: true})).getReader();
      let pending = "";
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += value;
          const end = pending.lastIndexOf("\n") + 1;
          if (end) {
            engine.pushNDJSON(pending.slice(0, end));
            pending = pending.slice(end);
          }
        }
        if (pending) engine.pushNDJSON(pending);
      } finally {
        await reader.cancel();
      }
    } else {
      engine.pushNDJSON(input);
    }
    const stats = engine.stats();
    const grid = engine.finish();
    self.postMessage({ grid, stats, wasmBytes: wasm.memory.buffer.byteLength });
  } catch (e) {
    self.postMessage({ error: e.message });
  } finally {
    engine?.free();
    self.close();
  }
};
