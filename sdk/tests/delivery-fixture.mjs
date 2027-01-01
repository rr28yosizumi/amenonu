import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Only dispose the directory created here. Fixtures include private grants
// and persisted drawings, including when setup fails before browser launch.
export function deliveryFixture(name) {
  const cli = "../tools/scene-delivery";
  execFileSync("cargo", ["build", "--locked"], { cwd: cli });
  const dir = mkdtempSync(join(tmpdir(), `amenonu-${name}-`));
  process.once("exit", () => rmSync(dir, { recursive: true, force: true }));
  return {
    dir,
    site: join(dir, "public"),
    vault: join(dir, "vault"),
    binary: join(cli, "target/debug/amenonu-delivery"),
  };
}
