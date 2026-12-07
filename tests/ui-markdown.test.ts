import { describe, expect, it } from "vitest";
import { MarkdownStream, renderMarkdown } from "../src/ui/markdown.js";
import { createTheme, plainTheme } from "../src/ui/theme.js";

const plain = plainTheme();

/** Render with colour off and drop the trailing newline, for readable asserts. */
function md(text: string): string {
  const out = renderMarkdown(text, plain);
  return out.endsWith("\n") ? out.slice(0, -1) : out;
}

describe("renderMarkdown inline", () => {
  it("leaves a plain paragraph alone", () => {
    expect(md("just words")).toBe("just words");
  });

  it("renders bold, italic, code and links", () => {
    expect(md("a **b** c")).toBe("a b c");
    expect(md("a *b* c")).toBe("a b c");
    expect(md("run `npm test` now")).toBe("run npm test now");
    expect(md("see [docs](https://example.com)")).toBe("see docs (https://example.com)");
  });

  it("leaves an unterminated marker as written", () => {
    expect(md("a **b")).toBe("a **b");
    expect(md("a `b")).toBe("a `b");
  });

  it("does not treat markdown inside a code span as markup", () => {
    expect(md("`**not bold**`")).toBe("**not bold**");
  });

  it("styles the spans when colour is on", () => {
    const themed = createTheme({ color: true, unicode: true });
    const out = renderMarkdown("**b**", themed);
    expect(out).toContain("\u001b[1m");
    expect(themed.style.strip(out).trim()).toBe("b");
  });
});

describe("renderMarkdown blocks", () => {
  it("renders headings without the hashes", () => {
    expect(md("# Title")).toBe("Title");
    expect(md("### Small")).toBe("Small");
  });

  it("renders bullets, numbers and indentation", () => {
    expect(md("- one")).toBe("• one");
    expect(md("1. one")).toBe("1. one");
    expect(md("  - nested")).toBe("  • nested");
  });

  it("renders a quote and a rule", () => {
    expect(md("> quoted")).toBe("▏ quoted");
    expect(md("---")).toBe("───");
  });

  it("keeps a fenced block verbatim and labels it", () => {
    const out = md(["```ts", "const a = **1**;", "```"].join("\n"));
    expect(out).toBe(["│ ts", "│ const a = **1**;", "│ end"].join("\n"));
  });

  it("keeps an unlabelled fence and does not close on an info string", () => {
    expect(md(["```", "plain", "```"].join("\n"))).toBe(["│ code", "│ plain", "│ end"].join("\n"));
  });

  it("renders a table row and its separator", () => {
    expect(md("| a | b |")).toBe("a │ b");
    expect(md("| --- | --- |")).toBe("───");
  });

  it("keeps blank lines", () => {
    expect(md("a\n\nb")).toBe("a\n\nb");
  });
});

describe("MarkdownStream", () => {
  it("emits nothing until a line is complete", () => {
    const s = new MarkdownStream(plain);
    expect(s.push("hello ")).toBe("");
    expect(s.push("world")).toBe("");
    expect(s.push("\n")).toBe("hello world\n");
  });

  it("renders a marker that arrives in pieces only once its line lands", () => {
    const s = new MarkdownStream(plain);
    expect(s.push("a **bo")).toBe("");
    expect(s.push("ld** b\n")).toBe("a bold b\n");
  });

  it("carries the fence state across chunks", () => {
    const s = new MarkdownStream(plain);
    expect(s.push("```\n")).toBe("│ code\n");
    expect(s.push("**raw**\n")).toBe("│ **raw**\n");
    expect(s.push("```\n")).toBe("│ end\n");
    expect(s.push("**b**\n")).toBe("b\n");
  });

  it("flushes a trailing line without a newline", () => {
    const s = new MarkdownStream(plain);
    expect(s.push("tail")).toBe("");
    expect(s.flush()).toBe("tail");
    expect(s.flush()).toBe("");
  });

  it("renders a whole document the same as the chunks it was streamed in", () => {
    const doc = "# T\n\n- a **b**\n\n```js\nconst x = 1;\n```\n\ntail\n";
    const whole = renderMarkdown(doc, plain);
    const streamed = new MarkdownStream(plain);
    let out = "";
    for (const ch of doc) out += streamed.push(ch);
    out += streamed.flush();
    expect(out).toBe(whole);
  });
});
