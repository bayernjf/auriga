import { cpSync, readFileSync, rmSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isolatedEnv, makeTempDir, repoRoot, runCli } from "./helpers/run-cli.js";

/**
 * The published package carries `dist/`, `package.json` and `README.md` and
 * nothing else, so the CLI has to start without the repository around it. The
 * baseline eval set used to be read at import time from `evals/baseline.json`,
 * which the package does not ship — every command, `--version` included, threw
 * before it could run.
 */
describe("installed package shape", () => {
  let pkgDir = "";
  let home = "";
  let entry = "";
  let version = "";

  beforeAll(() => {
    pkgDir = makeTempDir("auriga-pkg-");
    home = makeTempDir("auriga-home-");
    cpSync(join(repoRoot, "dist"), join(pkgDir, "dist"), { recursive: true });
    cpSync(join(repoRoot, "package.json"), join(pkgDir, "package.json"));
    // Dependencies are installed alongside a published package, so the shape
    // has to include them: `@bayjf/model-kit` is required at runtime, and
    // a temp dir with only dist/ would fail on module resolution rather than
    // on the repository files this test is about.
    symlinkSync(join(repoRoot, "node_modules"), join(pkgDir, "node_modules"), "dir");
    entry = join(pkgDir, "dist", "cli.js");
    version = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")).version as string;
  });

  afterAll(() => {
    rmSync(pkgDir, { recursive: true, force: true });
    rmSync(home, { recursive: true, force: true });
  });

  it("declares model-kit as a runtime dependency", () => {
    const pkg = JSON.parse(readFileSync(join(pkgDir, "package.json"), "utf8")) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    expect(pkg.dependencies?.["@bayjf/model-kit"]).toBeTruthy();
    expect(pkg.devDependencies?.["@bayjf/model-kit"]).toBeUndefined();
  });

  it("prints its version without the repository files", async () => {
    const res = await runCli(["--version"], isolatedEnv(home), pkgDir, entry);
    expect(res.code).toBe(0);
    expect(res.stdout.trim()).toBe(version);
  });

  it("runs doctor without the repository files", async () => {
    const res = await runCli(["doctor"], isolatedEnv(home, { MODEL_HUB_URL: "http://127.0.0.1:9", MODEL_HUB_TOKEN: "x" }), pkgDir, entry);
    expect(res.code).toBe(0);
    expect(res.stdout).toContain("[ok] model config:");
  });
});
