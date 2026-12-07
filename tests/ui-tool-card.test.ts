import { describe, expect, it } from "vitest";
import { createTheme, plainTheme } from "../src/ui/theme.js";
import {
  formatElapsed,
  indentBody,
  renderOutputPreview,
  renderToolSettle,
  renderToolStart,
  summarizeArgs,
} from "../src/ui/tool-card.js";
import type { ToolCall, ToolResult } from "../src/types.js";

const plain = plainTheme();

function call(name: string, args: Record<string, unknown> = {}): ToolCall {
  return { id: "c1", name, arguments: args };
}

function ok(output: string, truncated = false): ToolResult {
  return { ok: true, output, truncated };
}

describe("summarizeArgs", () => {
  it("prefers the argument that names what the call acts on", () => {
    expect(summarizeArgs(call("write_file", { path: "src/a.ts", content: "x" }))).toBe("src/a.ts");
    expect(summarizeArgs(call("run_shell", { command: "npm test", timeout: 5 }))).toBe("npm test");
  });

  it("falls back to the first string argument in a stable order", () => {
    expect(summarizeArgs(call("mcp__fs__search", { zeta: "z", alpha: "a" }))).toBe("a");
  });

  it("collapses whitespace and caps the length", () => {
    const long = "x".repeat(200);
    expect(summarizeArgs(call("run_shell", { command: "a\n  b" }))).toBe("a b");
    expect(summarizeArgs(call("run_shell", { command: long }))).toHaveLength(60);
    expect(summarizeArgs(call("run_shell", { command: long })).endsWith("…")).toBe(true);
  });

  it("is empty when there is nothing to show", () => {
    expect(summarizeArgs(call("noop"))).toBe("");
    expect(summarizeArgs(call("noop", { n: 1 }))).toBe("");
  });
});

describe("renderToolStart", () => {
  it("renders the name and its arguments", () => {
    expect(renderToolStart(call("write_file", { path: "a.ts" }), plain)).toBe("⏺ write_file(a.ts)");
  });

  it("shows empty parentheses when a call has no arguments", () => {
    expect(renderToolStart(call("noop"), plain)).toBe("⏺ noop()");
  });
});

describe("formatElapsed", () => {
  it("uses milliseconds below a second and seconds above", () => {
    expect(formatElapsed(12)).toBe("12ms");
    expect(formatElapsed(999)).toBe("999ms");
    expect(formatElapsed(1500)).toBe("1.5s");
  });
});

describe("renderToolSettle", () => {
  it("summarises a read by its line count", () => {
    expect(renderToolSettle(call("read_file", { path: "a" }), ok("l1\nl2\nl3"), 12, plain)).toBe("  ✓ 3 line(s) 12ms");
  });

  it("summarises a directory listing and a shell run", () => {
    expect(renderToolSettle(call("read_dir", { path: "." }), ok("a\nb"), 3, plain)).toBe("  ✓ 2 entr(ies) 3ms");
    expect(renderToolSettle(call("run_shell", { command: "ls" }), ok("a\nb\nc"), 1500, plain)).toBe(
      "  ✓ 3 line(s) of output 1.5s",
    );
  });

  it("says so when a tool printed nothing", () => {
    expect(renderToolSettle(call("run_shell", { command: "true" }), ok(""), 4, plain)).toBe("  ✓ no output 4ms");
    expect(renderToolSettle(call("read_file", { path: "a" }), ok(""), 4, plain)).toBe("  ✓ empty file 4ms");
  });

  it("marks a truncated result", () => {
    expect(renderToolSettle(call("read_file"), ok("a", true), 4, plain)).toContain("… truncated");
  });

  it("shows the error of a failed call on one line", () => {
    const failed: ToolResult = { ok: false, output: "", truncated: false, error: "path outside cwd: /etc\nmore" };
    expect(renderToolSettle(call("read_file"), failed, 7, plain)).toBe("  ✗ path outside cwd: /etc 7ms");
  });

  it("colours the tick and the cross", () => {
    const themed = createTheme({ color: true, unicode: true });
    const good = renderToolSettle(call("read_file"), ok("a"), 1, themed);
    const bad = renderToolSettle(call("read_file"), { ok: false, output: "", truncated: false, error: "boom" }, 1, themed);
    expect(good).toContain("\u001b[32m");
    expect(bad).toContain("\u001b[31m");
    expect(themed.style.strip(good)).toBe("  ✓ 1 line(s) 1ms");
    expect(themed.style.strip(bad)).toBe("  ✗ boom 1ms");
  });
});

describe("body helpers", () => {
  it("indents every line of a body", () => {
    expect(indentBody("a\nb")).toBe("    a\n    b");
    expect(indentBody("")).toBe("");
  });

  it("previews the first lines of an output and counts the rest", () => {
    const output = Array.from({ length: 10 }, (_, i) => `line ${i}`).join("\n");
    const preview = renderOutputPreview(output, plain, 3);
    expect(preview.split("\n")).toHaveLength(4);
    expect(preview).toContain("    line 0");
    expect(preview).toContain("… 7 more line(s)");
  });

  it("shows nothing for an empty output", () => {
    expect(renderOutputPreview("", plain)).toBe("");
    expect(renderOutputPreview("\n\n", plain)).toBe("");
  });
});
