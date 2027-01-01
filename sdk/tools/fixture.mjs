// Self-contained glTF 2.0 mesh, centered on Tokyo Station in a local east/north/up frame.
import { Matrix4, BoxGeometry } from "three";
import { localFrame } from "../dist/geo.js";
import { mkdir, writeFile } from "node:fs/promises";
const dest = "public/fixture";
await mkdir(dest, { recursive: true });
const frame = new Matrix4()
  .fromArray(localFrame([139.7671, 35.6812]))
  .transpose()
  .invert();
const geom = new BoxGeometry(65, 120, 60).toNonIndexed().translate(0, 60, 0);
const vertices = Buffer.from(geom.attributes.position.array.buffer);
const gltf = {
  asset: { version: "2.0" },
  scene: 0,
  scenes: [{ nodes: [0, 1] }],
  nodes: [
    { mesh: 0, name: "テスト棟 A" },
    {
      mesh: 0,
      name: "テスト棟 B",
      translation: [140, 0, 65],
      scale: [1, 0.6, 1],
    },
  ],
  meshes: [{ primitives: [{ attributes: { POSITION: 0 }, material: 0 }] }],
  materials: [
    {
      pbrMetallicRoughness: {
        baseColorFactor: [0.1, 0.7, 0.6, 1],
        metallicFactor: 0,
      },
    },
  ],
  accessors: [
    {
      bufferView: 0,
      componentType: 5126,
      count: 36,
      type: "VEC3",
      min: [-32.5, 0, -30],
      max: [32.5, 120, 30],
    },
  ],
  bufferViews: [{ buffer: 0, byteLength: vertices.length }],
  buffers: [{ byteLength: vertices.length }],
};
const json = Buffer.from(JSON.stringify(gltf));
const padded = Buffer.alloc(Math.ceil(json.length / 4) * 4, 32);
json.copy(padded);
const len = 28 + padded.length + vertices.length;
function words(...v) {
  return Buffer.from(new Uint32Array(v).buffer);
}
await writeFile(
  dest + "/test.glb",
  Buffer.concat([
    words(0x46546c67, 2, len, padded.length, 0x4e4f534a),
    padded,
    words(vertices.length, 0x004e4942),
    vertices,
  ]),
);
await writeFile(
  dest + "/tileset.json",
  JSON.stringify({
    asset: { version: "1.1" },
    geometricError: 100,
    root: {
      transform: frame.toArray(),
      boundingVolume: { sphere: [60, 0, 60, 220] },
      refine: "REPLACE",
      geometricError: 0,
      content: { uri: "test.glb" },
    },
  }),
);
