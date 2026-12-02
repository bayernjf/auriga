import { describe, expect, it } from "vitest";

import { appendInputLine, composedText } from "../src/cli/interactive-input.js";

describe("interactive input composer", () => {
  it("submits a single line unchanged", () => {
    const next = appendInputLine([], "inspect the repo");
    expect(next).toEqual({ lines: ["inspect the repo"], submit: true });
    expect(composedText(next.lines)).toBe("inspect the repo");
  });

  it("continues when a line ends with a single backslash", () => {
    const first = appendInputLine([], "first line \\");
    expect(first.submit).toBe(false);
    const second = appendInputLine(first.lines, "second line");
    expect(second.submit).toBe(true);
    expect(composedText(second.lines)).toBe("first line \nsecond line");
  });

  it("does not treat escaped backslashes as continuation", () => {
    const next = appendInputLine([], "path C:\\\\");
    expect(next.submit).toBe(true);
    expect(composedText(next.lines)).toBe("path C:\\\\");
  });

  it("keeps blank continuation lines inside the message", () => {
    const first = appendInputLine([], "a \\");
    const second = appendInputLine(first.lines, "\\");
    const third = appendInputLine(second.lines, "b");
    expect(composedText(third.lines)).toBe("a \n\nb");
  });
});
