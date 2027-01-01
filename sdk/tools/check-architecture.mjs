import { readdirSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
const graph = new Map();
for (const file of readdirSync("dist", { recursive: true }).filter((f) =>
  f.endsWith(".js"),
)) {
  const code = readFileSync(join("dist", file), "utf8");
  const deps = [
    ...code.matchAll(/(?:from\s*|import\s*(?:\(\s*)?)["'](\.[^"']+)["']/g),
  ].map((m) => join(dirname(file), m[1]));
  graph.set(file, deps);
  for (const dep of deps)
    if (
      dep === "index.js" ||
      (!file.startsWith("ui/") &&
        !["index.js", "engine.js", "ui-api.js", "geo-api.js"].includes(file) &&
        dep.startsWith("ui/"))
    )
      throw Error(file + " -> " + dep);
}
const done = new Set();
function visit(f, path) {
  if (done.has(f)) return;
  if (path.includes(f)) throw Error([...path, f].join(" -> "));
  if (!graph.has(f)) throw Error("Unresolved: " + f);
  for (const dep of graph.get(f)) visit(dep, [...path, f]);
  done.add(f);
}
for (const key of graph.keys()) visit(key, []);
console.log(done.size, "modules, no cycles");
