import { describe, expect, it } from "vitest";
import {
  colorEnabled,
  createStyle,
  createTheme,
  plainTheme,
  symbolsFor,
  themeForStream,
  unicodeEnabled,
} from "../src/ui/theme.js";

describe("createStyle", () => {
  it("wraps text in ANSI escapes when enabled", () => {
    const s = createStyle(true);
    expect(s.bold("hi")).toBe("\u001b[1mhi\u001b[22m");
    expect(s.green("ok")).toBe("\u001b[32mok\u001b[39m");
    expect(s.enabled).toBe(true);
  });

  it("is the identity when disabled, so a machine-readable sink stays plain", () => {
    const s = createStyle(false);
    expect(s.bold("hi")).toBe("hi");
    expect(s.added("+x")).toBe("+x");
    expect(s.enabled).toBe(false);
  });

  it("strips every escape it can emit", () => {
    const s = createStyle(true);
    const line = `${s.bold("a")} ${s.dim("b")} ${s.red("c")} ${s.added("d")} ${s.removed("e")}`;
    expect(s.strip(line)).toBe("a b c d e");
    expect(createStyle(false).strip(line)).toBe("a b c d e");
  });
});

describe("colorEnabled", () => {
  it("colours a TTY", () => {
    expect(colorEnabled({ isTTY: true }, {})).toBe(true);
  });

  it("leaves a pipe or a file plain", () => {
    expect(colorEnabled({ isTTY: false }, {})).toBe(false);
    expect(colorEnabled({}, {})).toBe(false);
  });

  it("honours NO_COLOR over everything, including FORCE_COLOR", () => {
    expect(colorEnabled({ isTTY: true }, { NO_COLOR: "1" })).toBe(false);
    expect(colorEnabled({ isTTY: true }, { NO_COLOR: "1", FORCE_COLOR: "1" })).toBe(false);
  });

  it("honours FORCE_COLOR for a captured stream, but not for an explicit 0", () => {
    expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "1" })).toBe(true);
    expect(colorEnabled({ isTTY: false }, { FORCE_COLOR: "0" })).toBe(false);
  });

  it("never colours a dumb terminal", () => {
    expect(colorEnabled({ isTTY: true }, { TERM: "dumb" })).toBe(false);
  });
});

describe("unicodeEnabled", () => {
  it("accepts a UTF-8 locale and an unset one", () => {
    expect(unicodeEnabled({ LANG: "en_US.UTF-8" })).toBe(true);
    expect(unicodeEnabled({ LC_ALL: "zh_CN.utf8" })).toBe(true);
    expect(unicodeEnabled({})).toBe(true);
  });

  it("falls back to ASCII for a non-UTF-8 locale", () => {
    expect(unicodeEnabled({ LANG: "C" })).toBe(false);
    expect(unicodeEnabled({ LANG: "en_US.ISO-8859-1" })).toBe(false);
  });
});

describe("symbols", () => {
  it("uses glyphs on a Unicode terminal and words on an ASCII one", () => {
    expect(symbolsFor(true).ok).toBe("✓");
    expect(symbolsFor(false).ok).toBe("ok");
    expect(symbolsFor(false).bullet).toBe("*");
  });
});

describe("themes", () => {
  it("builds a plain theme for machine-readable output", () => {
    const t = plainTheme();
    expect(t.style.enabled).toBe(false);
    expect(t.symbols.ok).toBe("✓");
  });

  it("derives colour and glyphs from the stream and the environment", () => {
    expect(themeForStream({ isTTY: true }, { LANG: "en_US.UTF-8" }).style.enabled).toBe(true);
    expect(themeForStream({ isTTY: false }, {}).style.enabled).toBe(false);
    const ascii = createTheme({ color: true, unicode: false });
    expect(ascii.style.enabled).toBe(true);
    expect(ascii.symbols.fail).toBe("x");
  });
});
