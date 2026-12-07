import { describe, expect, it } from "vitest";
import { diffLines, renderDiff } from "../src/ui/diff.js";
import { createTheme, plainTheme } from "../src/ui/theme.js";

const plain = plainTheme();

function kinds(before: string, after: string): string {
  return diffLines(before, after)
    .map((l) => `${l.kind}:${l.text}`)
    .join("|");
}

describe("diffLines", () => {
  it("reports no change for identical text", () => {
    expect(diffLines("a\nb", "a\nb")).toEqual([
      { kind: "same", text: "a" },
      { kind: "same", text: "b" },
    ]);
  });

  it("marks an added line", () => {
    expect(kinds("a\nb", "a\nx\nb")).toBe("same:a|add:x|same:b");
  });

  it("marks a removed line", () => {
    expect(kinds("a\nx\nb", "a\nb")).toBe("same:a|del:x|same:b");
  });

  it("treats a new file as all additions and a deleted one as all removals", () => {
    expect(kinds("", "a\nb")).toBe("add:a|add:b");
    expect(kinds("a\nb", "")).toBe("del:a|del:b");
    expect(diffLines("", "")).toEqual([]);
  });

  it("ignores a trailing newline instead of calling it an empty line", () => {
    expect(kinds("a\n", "a")).toBe("same:a");
  });

  it("keeps an empty line in the middle", () => {
    expect(kinds("a\n\nb", "a\nb")).toBe("same:a|del:|same:b");
  });

  it("falls back to a whole rewrite when the table would be too large", () => {
    const big = Array.from({ length: 2500 }, (_, i) => `line ${i}`).join("\n");
    const other = Array.from({ length: 2500 }, (_, i) => `other ${i}`).join("\n");
    const lines = diffLines(big, other);
    expect(lines).toHaveLength(5000);
    expect(lines.slice(0, 2500).every((l) => l.kind === "del")).toBe(true);
    expect(lines.slice(2500).every((l) => l.kind === "add")).toBe(true);
  });
});

describe("renderDiff", () => {
  it("returns nothing when the file did not change", () => {
    expect(renderDiff("a", "a", plain)).toEqual({ text: "", added: 0, removed: 0, truncated: false });
  });

  it("shows a change with context and counts it", () => {
    const before = ["one", "two", "three", "four", "five"].join("\n");
    const after = ["one", "two", "THREE", "four", "five"].join("\n");
    const out = renderDiff(before, after, plain, { context: 1 });
    expect(out.added).toBe(1);
    expect(out.removed).toBe(1);
    expect(out.text).toBe(["  two", "- three", "+ THREE", "  four"].join("\n"));
    expect(out.truncated).toBe(false);
  });

  it("marks the gap between two distant changes", () => {
    const before = Array.from({ length: 20 }, (_, i) => `l${i}`).join("\n");
    const after = before.replace("l0", "X0").replace("l19", "X19");
    const out = renderDiff(before, after, plain, { context: 1 });
    expect(out.text).toContain("  …");
    expect(out.text.split("\n").filter((l) => l.includes("…"))).toHaveLength(1);
  });

  it("caps the rendered lines and says how many were dropped", () => {
    const before = Array.from({ length: 40 }, (_, i) => `l${i}`).join("\n");
    const after = Array.from({ length: 40 }, (_, i) => `x${i}`).join("\n");
    const out = renderDiff(before, after, plain, { context: 0, maxLines: 5 });
    expect(out.truncated).toBe(true);
    expect(out.text.split("\n")).toHaveLength(5);
    expect(out.text).toContain("more line(s)");
    expect(out.added).toBe(40);
    expect(out.removed).toBe(40);
  });

  it("colours additions and removals when the theme has colour", () => {
    const themed = createTheme({ color: true, unicode: true });
    const out = renderDiff("a", "b", themed, { context: 0 });
    expect(out.text).toContain("\u001b[32m");
    expect(out.text).toContain("\u001b[31m");
    expect(themed.style.strip(out.text)).toBe("- a\n+ b");
  });
});
