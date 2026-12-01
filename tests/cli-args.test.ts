import { describe, expect, it } from "vitest";
import { parseArgs } from "../src/cli/args.js";

describe("parseArgs", () => {
  it("parses -C as the working directory", () => {
    const args = parseArgs(["-p", "-C", "/tmp/ws", "build it"]);
    expect(args.nonInteractive).toBe(true);
    expect(args.cwd).toBe("/tmp/ws");
    expect(args.goal).toBe("build it");
  });

  it("parses --cwd as an alias", () => {
    const args = parseArgs(["--cwd", "/tmp/ws2", "goal"]);
    expect(args.cwd).toBe("/tmp/ws2");
  });

  it("leaves cwd undefined when not given", () => {
    const args = parseArgs(["goal"]);
    expect(args.cwd).toBeUndefined();
  });

  it("parses --version", () => {
    expect(parseArgs(["--version"]).version).toBe(true);
    expect(parseArgs(["goal"]).version).toBe(false);
  });
});
