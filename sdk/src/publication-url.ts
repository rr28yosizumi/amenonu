import { check } from "./scene-source.js";
export function publicationURL(input: string | URL): URL {
  const url = new URL(input, globalThis.location?.href);
  check(
    (url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) &&
      !url.username &&
      !url.password &&
      !url.search &&
      !url.hash,
    "HTTPS publication URL required",
  );
  return url;
}
