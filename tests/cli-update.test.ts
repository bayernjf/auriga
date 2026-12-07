import { describe, expect, it } from "vitest";
import { isNpmInstall, runUpdateCommand } from "../src/cli/update.js";

const npmRoot = "/usr/local/lib/node_modules/@bayjf/auriga";

describe("auriga update", () => {
  it("detects a global npm install", () => {
    expect(isNpmInstall(npmRoot)).toBe(true);
    expect(isNpmInstall("/Users/me/000mycodes/auriga")).toBe(false);
  });

  it("skips a source checkout instead of running npm install -g", () => {
    let out = "";
    let called = false;
    const code = runUpdateCommand({
      currentVersion: "0.2.0",
      packageRoot: "/Users/me/000mycodes/auriga",
      stdout: (text) => {
        out += text;
      },
      spawn: (() => {
        called = true;
        return { status: 0, stdout: "", stderr: "" };
      }) as never,
    });
    expect(code).toBe(0);
    expect(called).toBe(false);
    expect(out).toContain("source checkout");
  });

  it("reports when the installed version is current", () => {
    let out = "";
    const code = runUpdateCommand({
      currentVersion: "0.2.0",
      packageRoot: npmRoot,
      stdout: (text) => {
        out += text;
      },
      spawn: (() => ({ status: 0, stdout: '"0.2.0"', stderr: "" })) as never,
    });
    expect(code).toBe(0);
    expect(out).toContain("up to date");
  });

  it("plans the install in dry-run mode", () => {
    let out = "";
    let calls = 0;
    const code = runUpdateCommand({
      currentVersion: "0.2.0",
      packageRoot: npmRoot,
      env: { AURIGA_UPDATE_DRY_RUN: "1" },
      stdout: (text) => {
        out += text;
      },
      spawn: (() => {
        calls += 1;
        return { status: 0, stdout: '"0.3.0"', stderr: "" };
      }) as never,
    });
    expect(code).toBe(0);
    expect(calls).toBe(1); // view only; install is not run
    expect(out).toContain("npm install -g @bayjf/auriga@0.3.0");
  });
});
