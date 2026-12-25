import { describe, expect, it } from "vitest";
import { completeSlash, findCommand, formatCommands, parseSlash, SLASH_COMMANDS } from "../src/ui/commands.js";
import { plainTheme } from "../src/ui/theme.js";

describe("parseSlash", () => {
  it("splits a command and its arguments", () => {
    expect(parseSlash("/model foo")).toEqual({ name: "/model", args: ["foo"] });
    expect(parseSlash("  /exit  ")).toEqual({ name: "/exit", args: [] });
  });

  it("leaves prose and pasted paths alone", () => {
    expect(parseSlash("hello")).toBeNull();
    expect(parseSlash("/usr/local/bin/auriga")).toBeNull();
    expect(parseSlash("src/utils.js")).toBeNull();
  });

  it("reports an unknown one-word command so it can be answered", () => {
    expect(parseSlash("/modle foo")).toEqual({ name: "/modle", args: ["foo"] });
  });

  it("parses explicit skill invocation forms", () => {
    expect(parseSlash("/skill:demo fix the bug")).toEqual({ name: "/skill", args: ["demo", "fix", "the", "bug"] });
    expect(parseSlash("/skill:demo")).toEqual({ name: "/skill", args: ["demo"] });
    expect(parseSlash("/skill demo")).toEqual({ name: "/skill", args: ["demo"] });
  });
});

describe("command table", () => {
  it("documents every command it accepts", () => {
    for (const command of SLASH_COMMANDS) {
      expect(findCommand(command.name)).toBe(command);
    }
  });

  it("completes by prefix only for a slash", () => {
    expect(completeSlash("/m")).toEqual(["/model"]);
    expect(completeSlash("/")).toHaveLength(SLASH_COMMANDS.length);
    expect(completeSlash("m")).toEqual([]);
  });

  it("formats usage and summary in aligned columns", () => {
    const text = formatCommands(plainTheme());
    const lines = text.split("\n");
    expect(lines).toHaveLength(SLASH_COMMANDS.length);
    const model = lines.find((line) => line.includes("/model"));
    expect(model).toContain("[alias]");
    // Every summary starts in the same column.
    const columns = lines.map((line) => line.indexOf(line.trim().split(/\s{2,}/)[1] ?? ""));
    expect(new Set(columns).size).toBe(1);
  });
});
