import { describe, it, expect } from "vitest";
import { TextRun } from "../src/ui/text-run.js";
import { createTheme } from "../src/ui/theme.js";

const theme = createTheme({ color: false, unicode: true });

describe("TextRun", () => {
  it("keeps a half-written line across deltas instead of dropping it", () => {
    const run = new TextRun(theme);
    expect(run.begin()).toBe(true);
    expect(run.push("已修改 ")).toBe("");
    expect(run.push("`src/util.ts:2`")).toBe("");
    expect(run.end()).toBe("已修改 src/util.ts:2");
  });

  it("reports begin() only once per message", () => {
    const run = new TextRun(theme);
    expect(run.begin()).toBe(true);
    expect(run.open).toBe(true);
    expect(run.begin()).toBe(false);
    run.end();
    expect(run.open).toBe(false);
    expect(run.begin()).toBe(true);
  });

  it("keeps the fence state across deltas", () => {
    const run = new TextRun(theme);
    run.begin();
    expect(run.push("```ts\n")).toBe("│ ts\n");
    expect(run.push("const a = 1;\n")).toBe("│ const a = 1;\n");
    expect(run.push("```\n")).toBe("│ end\n");
    expect(run.push("after")).toBe("");
    expect(run.end()).toBe("after");
  });

  it("returns empty text for deltas when no message is open", () => {
    const run = new TextRun(theme);
    expect(run.push("orphan")).toBe("");
    expect(run.end()).toBe("");
  });
});
