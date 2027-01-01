// A seamless synthetic surface with a known datum for the two test towers.
import { deflateSync, crc32 } from "node:zlib";
import { writeFileSync } from "node:fs";
function uint(x) {
  const b = Buffer.alloc(4);
  b.writeUInt32BE(x);
  return b;
}
function chunk(name, data) {
  const body = Buffer.concat([Buffer.from(name), data]);
  return Buffer.concat([uint(data.length), body, uint(crc32(body))]);
}
const bytes = Buffer.alloc(769 * 256);
for (let y = 0; y < 256; y++)
  for (let x = 0; x < 256; x++) {
    const d = Math.hypot(x - 128, y - 128);
    const h = Math.max(0, 68 - d) * 0.7;
    bytes.writeUIntBE(Math.round((10000 + h) * 10), y * 769 + 1 + x * 3, 3);
  }
writeFileSync(
  "public/fixture/dem.png",
  Buffer.concat([
    Buffer.from("89504e470d0a1a0a", "hex"),
    chunk(
      "IHDR",
      Buffer.concat([uint(256), uint(256), Buffer.from([8, 2, 0, 0, 0])]),
    ),
    chunk("IDAT", deflateSync(bytes)),
    chunk("IEND", Buffer.alloc(0)),
  ]),
);
