import { WalkGrid } from "./field-grid.js";
import { calculate, type Request, type Response } from "./field-jobs.js";
let grid: WalkGrid | undefined,
  revision = -1;
self.onmessage = ({ data: q }: MessageEvent<Request>) => {
  try {
    if (q.grid) {
      const { width, n, mask, height } = q.grid;
      if (!grid || grid.n !== n) grid = new WalkGrid(width, width / n, n);
      else grid.resize(width);
      grid.load(mask, height);
      revision = q.revision;
    }
    if (!grid || q.revision !== revision) throw Error("Stale navigation grid");
    const result = calculate(grid, q.job);
    const response: Response = { id: q.id, bytes: grid.bytes, result };
    self.postMessage(response, {
      transfer: Array.isArray(result)
        ? []
        : "mask" in result
          ? [result.mask.buffer, result.height.buffer]
          : [result.positions.buffer, result.indices.buffer],
    });
  } catch (e) {
    self.postMessage({ id: q.id, error: String(e), bytes: 0 });
  }
};
