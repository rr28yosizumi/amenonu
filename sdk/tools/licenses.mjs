import {
  readFileSync,
  readdirSync,
  realpathSync,
  writeFileSync,
  existsSync,
} from "node:fs";
import { join, dirname } from "node:path";
const seen = new Set(),
  items = [];
function visit(path) {
  const root = realpathSync(path);
  if (seen.has(root)) return;
  seen.add(root);
  const p = JSON.parse(readFileSync(join(root, "package.json")));
  if (path !== ".") {
    const files = readdirSync(root).filter((f) =>
      /^(license|licence|notice|copying)(\.|$)/i.test(f),
    );
    items.push({
      name: p.name,
      version: p.version,
      license: p.license,
      notices:
        p.name === "pmtiles"
          ? readFileSync("notices/pmtiles.txt", "utf8").replace(/\r\n/g, "\n")
          : p.name === "murmurhash-js"
            ? readFileSync(join(root, "README.md"), "utf8").split(
                "## License",
              )[1]
            : files.map((f) => readFileSync(join(root, f), "utf8")).join("\n"),
    });
  }
  for (const name of Object.keys({
    ...p.dependencies,
    ...(path === "." ? { three: true, "maplibre-gl": true } : {}),
    ...p.optionalDependencies,
  })) {
    let base = root;
    while (
      !existsSync(join(base, "node_modules", name)) &&
      dirname(base) !== base
    )
      base = dirname(base);
    if (existsSync(join(base, "node_modules", name)))
      visit(join(base, "node_modules", name));
    else if (!p.optionalDependencies?.[name]) throw Error(name);
  }
}
visit(".");
items.sort((a, b) => a.name.localeCompare(b.name));
writeFileSync(
  "dependencies.json",
  JSON.stringify(
    items.map(({ notices, ...rest }) => rest),
    null,
    2,
  ),
);
writeFileSync(
  "THIRD_PARTY_NOTICES.txt",
  items
    .map((i) => i.name + " " + i.version + " " + i.license + "\n" + i.notices)
    .join("\n-----\n")
    .replace(/[ \t]+$/gm, ""),
);
console.log(
  items.length,
  [...new Set(items.map((i) => i.license))],
  items.filter((i) => !i.notices).map((i) => i.name),
);

import { appendFileSync } from "node:fs";
appendFileSync(
  "THIRD_PARTY_NOTICES.txt",
  "\nDraco (Three.js decoder)\n" +
    readFileSync("notices/draco.txt", "utf8").replace(/\r\n/g, "\n"),
);
for (const i of items)
  if (
    !i.notices ||
    ![
      "MIT",
      "BSD-2-Clause",
      "BSD-3-Clause",
      "Apache-2.0",
      "ISC",
      "(MIT OR Apache-2.0)",
    ].includes(i.license)
  )
    throw Error("Review " + i.name);
