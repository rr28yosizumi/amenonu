// Isolate the optional MapLibre 5 adapter. Only a RasterLane-owned style is patched.
// Keep the original font selection, glyph cache and bitmap cloning.
type Stacks = Record<string, number[]>;
type Glyphs = Record<string, Record<string, unknown>>;
type Manager = { getGlyphs: (request: Stacks) => Promise<Glyphs> };

export function sliceGlyphs(style: unknown, ms: number) {
  const manager = (style as { glyphManager?: Manager } | undefined)
    ?.glyphManager;
  if (
    !manager ||
    typeof manager.getGlyphs !== "function" ||
    !(ms > 0 && Number.isFinite(ms))
  )
    return;
  const original = manager.getGlyphs;
  let closed = false,
    spent = 0,
    pause: Promise<void> | undefined;
  let wake: (() => void) | undefined;
  // Share the synchronous budget across simultaneously arriving tile requests.
  function yieldFrame() {
    return (pause ??= new Promise<void>((resolve) => {
      const done = () => {
        cancelAnimationFrame(frame);
        clearTimeout(timer);
        pause = undefined;
        wake = undefined;
        spent = 0;
        resolve();
      };
      const frame = requestAnimationFrame(done),
        timer = setTimeout(done, 34);
      wake = done;
    }));
  }
  const sliced = async (stacks: Stacks) => {
    const pieces: Promise<Glyphs>[] = [];
    let failure: unknown;
    for (const name of Object.keys(stacks)) {
      const ids = stacks[name];
      for (let i = 0; i < ids.length; i += 8) {
        while (!closed && spent >= ms) await yieldFrame();
        if (closed)
          throw new DOMException("Glyph queue disposed", "AbortError");
        const start = performance.now();
        pieces.push(
          original.call(manager, { [name]: ids.slice(i, i + 8) }).catch((e) => {
            failure = e;
            return {};
          }),
        );
        spent += performance.now() - start;
      }
    }
    // MapLibre's transfer layer checks Object.prototype.constructor.
    const result: Glyphs = {};
    for (const part of await Promise.all(pieces)) {
      for (const [name, values] of Object.entries(part)) {
        if (!Object.hasOwn(result, name))
          Object.defineProperty(result, name, {
            value: {},
            enumerable: true,
            writable: true,
            configurable: true,
          });
        Object.assign(result[name], values);
      }
    }
    if (failure !== undefined) throw failure;
    return result;
  };
  try {
    manager.getGlyphs = sliced;
  } catch {
    return;
  }
  return () => {
    closed = true;
    wake?.();
    if (manager.getGlyphs === sliced) manager.getGlyphs = original;
  };
}
