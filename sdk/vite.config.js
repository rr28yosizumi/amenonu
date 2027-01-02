import { fileURLToPath } from "node:url";
export default ({ mode }) => ({
  base: mode === "hello" ? "./" : "/",
  publicDir: mode === "hello" ? false : "public",
  resolve: {
    alias: {
      "amenonu/input": fileURLToPath(
        new URL("./src/input.ts", import.meta.url),
      ),
      "amenonu/geo": fileURLToPath(
        new URL("./src/geo-api.ts", import.meta.url),
      ),
      "amenonu/collaboration": fileURLToPath(
        new URL("./src/collaboration.ts", import.meta.url),
      ),
      "amenonu/spatial-xr": fileURLToPath(
        new URL("./src/spatial-xr.ts", import.meta.url),
      ),
      "amenonu/field": fileURLToPath(
        new URL("./src/field.ts", import.meta.url),
      ),
      "amenonu/globe": fileURLToPath(
        new URL("./src/globe.ts", import.meta.url),
      ),
      "amenonu/delivery": fileURLToPath(
        new URL("./src/delivery.ts", import.meta.url),
      ),
      "amenonu/ar": fileURLToPath(new URL("./src/ar.ts", import.meta.url)),
      "amenonu/scene-loader": fileURLToPath(
        new URL("./src/scene-loader.ts", import.meta.url),
      ),
      "amenonu/scene": fileURLToPath(
        new URL("./src/scene.ts", import.meta.url),
      ),
      "amenonu/diagnostics": fileURLToPath(
        new URL("./src/profiler.ts", import.meta.url),
      ),
      amenonu: fileURLToPath(new URL("./src/index.ts", import.meta.url)),
    },
  },
  build: {
    rollupOptions: {
      // The portable build shares the XR entry points but ships no local map archives.
      input: {
        ...(mode === "hello"
          ? {}
          : { index: "index.html", field: "field.html" }),
        import: "apps/import/index.html",
        hello: "apps/hello/index.html",
        wide: "apps/wide/index.html",
        lab: "apps/lab/index.html",
        ar: "apps/ar/index.html",
        walk: "apps/walk/index.html",
        globe: "apps/globe/index.html",
      },
    },
    outDir: mode === "hello" ? "build-hello" : "build",
    target: "es2022",
  },
  server: { host: "127.0.0.1" },
});
