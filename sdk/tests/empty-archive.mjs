// A v3 MVT archive with an empty root and no data, for offline transport tests.
export function emptyArchive() {
  const bytes = new Uint8Array(130),
    v = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("PMTiles"));
  bytes[7] = 3;
  bytes[8] = 127;
  bytes[16] = 1;
  bytes[24] = 128;
  bytes[32] = 2;
  bytes[40] = 130;
  bytes[56] = 130;
  bytes[97] = 1;
  bytes[98] = 1;
  bytes[99] = 1;
  bytes[101] = 20;
  for (const [i, n] of [-180, -85, 180, 85].entries())
    v.setInt32(102 + i * 4, n * 1e7, true);
  bytes.set([123, 125], 128);
  return bytes;
}
export async function serveArchive(route) {
  const bytes = emptyArchive();
  const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(
    route.request().headers().range,
  );
  const stop = Math.min(Number(end) + 1, bytes.length);
  return route.fulfill({
    status: 206,
    headers: { "content-range": `bytes ${start}-${stop - 1}/${bytes.length}` },
    body: Buffer.from(bytes.slice(Number(start), stop)),
  });
}
