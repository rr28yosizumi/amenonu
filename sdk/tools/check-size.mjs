import { build } from "vite";
import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { resolve } from "node:path";
const baseline = "tools/sizes.json",
  pkg = JSON.parse(readFileSync("package.json")),
  result = {};
for (const [id, entry] of Object.entries(pkg.exports)) {
  if (!entry.import) continue;
  const output = await build({
    configFile: false,
    logLevel: "silent",
    publicDir: false,
    build: {
      write: false,
      target: "es2022",
      rollupOptions: {
        input: resolve(entry.import),
        preserveEntrySignatures: "strict",
      },
    },
  });
  const chunks = output.output.filter((c) => c.type === "chunk");
  const seen = new Set(),
    packages = new Set();
  let bytes = 0;
  function visit(c) {
    if (!c || seen.has(c)) return;
    seen.add(c);
    bytes += gzipSync(c.code).length;
    for (const f of Object.keys(c.modules)) {
      const m = f.split("node_modules/").at(-1);
      if (m !== f)
        packages.add(
          m
            .split("/")
            .slice(0, m.startsWith("@") ? 2 : 1)
            .join("/"),
        );
    }
    for (const i of c.imports) visit(chunks.find((x) => x.fileName === i));
  }
  visit(chunks.find((x) => x.isEntry));
  const forbidden =
    id === "./engine"
      ? ["proj4", "h3-js", "@maplibre/geojson-vt"]
      : id === "./timeline"
        ? ["maplibre-gl", "h3-js", "proj4"]
        : [];
  if (!bytes || forbidden.some((n) => packages.has(n)))
    throw Error(id + " invalid dependencies");
  result[id] = { bytes, packages: [...packages].sort() };
  console.log(id, bytes, ...packages);
}
if (process.argv.includes("--record"))
  writeFileSync(baseline, JSON.stringify(result, null, 2) + "\n");
else {
  const old = JSON.parse(readFileSync(baseline));
  for (const [id, r] of Object.entries(result))
    if (!old[id] || r.bytes > old[id].bytes * 1.1)
      throw Error("Size regression " + id);
}
