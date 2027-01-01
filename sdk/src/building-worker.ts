import { TileSource, type Request } from "./building-tiles.js";
let source: TileSource | undefined;
const queue = new Map<number, Request>();
const active = new Set<number>();
let running = 0;
function pump() {
  while (queue.size && running < 2) {
    const [id, req] = queue.entries().next().value!;
    queue.delete(id);
    active.add(id);
    running++;
    source ??= new TileSource(req.url);
    source
      .build(req)
      .then(
        (result) => {
          if (active.has(id))
            self.postMessage(
              { id, result },
              {
                transfer: [
                  result.position.buffer,
                  result.color.buffer,
                  result.index.buffer,
                ],
              },
            );
        },
        (error) => {
          if (active.has(id)) self.postMessage({ id, error: String(error) });
        },
      )
      .finally(() => {
        running--;
        active.delete(id);
        pump();
      });
  }
}
self.onmessage = ({ data }: { data: { id: number; req?: Request } }) => {
  const { id, req } = data;
  if (req) queue.set(id, req);
  else {
    queue.delete(id);
    active.delete(id);
  }
  pump();
};
