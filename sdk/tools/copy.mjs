import { mkdir, copyFile, constants } from "node:fs/promises";
await mkdir("build/data", { recursive: true });
for (const ext of ["json", "pmtiles"]) {
  const name = "data/japan-20260806." + ext;
  await copyFile(name, "build/" + name, constants.COPYFILE_FICLONE);
}
for (const file of ["LICENSE", "NOTICE", "THIRD_PARTY_NOTICES.txt"]) {
  await copyFile(file, "build/" + file);
}
try {
  await copyFile("data/osaka-roads.json", "build/data/osaka-roads.json");
} catch (error) {
  if (error.code !== "ENOENT") throw error;
}
