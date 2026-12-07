/**
 * Terminal styling primitives: hand-written ANSI escapes, no dependency.
 *
 * Everything the UI draws goes through one `Style`, so "colours off" is a single
 * switch instead of a check at every call site, and a machine-readable stream
 * (`--print`, `--json`, ACP) can be handed a disabled style and stay byte-exact.
 */

const ESC = "\u001b[";

function wrap(open: string, close: string): (text: string) => string {
  return (text) => `${ESC}${open}m${text}${ESC}${close}m`;
}

/** Every escape this module can emit; also what width maths must ignore. */
const ANSI_PATTERN = /\u001b\[[0-9;]*m/g;

export interface Style {
  /** False renders every helper as identity, so output is plain text. */
  readonly enabled: boolean;
  bold(text: string): string;
  dim(text: string): string;
  italic(text: string): string;
  underline(text: string): string;
  red(text: string): string;
  green(text: string): string;
  yellow(text: string): string;
  blue(text: string): string;
  magenta(text: string): string;
  cyan(text: string): string;
  /** Diff lines: colour plus the +/- marker the renderer already adds. */
  added(text: string): string;
  removed(text: string): string;
  /** Remove every escape, for width maths and for comparing output in tests. */
  strip(text: string): string;
}

const IDENTITY: Style = {
  enabled: false,
  bold: (t) => t,
  dim: (t) => t,
  italic: (t) => t,
  underline: (t) => t,
  red: (t) => t,
  green: (t) => t,
  yellow: (t) => t,
  blue: (t) => t,
  magenta: (t) => t,
  cyan: (t) => t,
  added: (t) => t,
  removed: (t) => t,
  strip: (t) => t.replace(ANSI_PATTERN, ""),
};

export function createStyle(enabled: boolean): Style {
  if (!enabled) return IDENTITY;
  return {
    enabled: true,
    bold: wrap("1", "22"),
    dim: wrap("2", "22"),
    italic: wrap("3", "23"),
    underline: wrap("4", "24"),
    red: wrap("31", "39"),
    green: wrap("32", "39"),
    yellow: wrap("33", "39"),
    blue: wrap("34", "39"),
    magenta: wrap("35", "39"),
    cyan: wrap("36", "39"),
    added: wrap("32", "39"),
    removed: wrap("31", "39"),
    strip: (t) => t.replace(ANSI_PATTERN, ""),
  };
}

/**
 * Whether a stream should be coloured. `NO_COLOR` wins over everything,
 * `FORCE_COLOR` overrides the TTY check (a pager or a captured transcript still
 * wants colours), and a dumb terminal gets none.
 */
export function colorEnabled(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv): boolean {
  if (env.NO_COLOR !== undefined && env.NO_COLOR !== "") return false;
  if (env.FORCE_COLOR !== undefined && env.FORCE_COLOR !== "" && env.FORCE_COLOR !== "0") return true;
  if (env.TERM === "dumb") return false;
  return stream.isTTY === true;
}

/** Unicode box drawing and status glyphs need a UTF-8 locale; otherwise ASCII. */
export function unicodeEnabled(env: NodeJS.ProcessEnv): boolean {
  const locale = env.LC_ALL ?? env.LC_CTYPE ?? env.LANG ?? "";
  if (locale === "") return true; // modern terminals default to UTF-8
  return /utf-?8/i.test(locale);
}

export interface Symbols {
  bullet: string;
  ok: string;
  fail: string;
  arrow: string;
  /** Left gutter of a block (code, diff, tool output). */
  gutter: string;
  /** Continuation marker of a tool result line. */
  elbow: string;
  ellipsis: string;
}

const UNICODE_SYMBOLS: Symbols = {
  bullet: "⏺",
  ok: "✓",
  fail: "✗",
  arrow: "→",
  gutter: "│",
  elbow: "⎿",
  ellipsis: "…",
};

const ASCII_SYMBOLS: Symbols = {
  bullet: "*",
  ok: "ok",
  fail: "x",
  arrow: "->",
  gutter: "|",
  elbow: "└",
  ellipsis: "...",
};

export function symbolsFor(unicode: boolean): Symbols {
  return unicode ? UNICODE_SYMBOLS : ASCII_SYMBOLS;
}

/** A style plus the glyphs that go with it: what every renderer actually needs. */
export interface Theme {
  style: Style;
  symbols: Symbols;
}

export function createTheme(options: { color: boolean; unicode: boolean }): Theme {
  return { style: createStyle(options.color), symbols: symbolsFor(options.unicode) };
}

/** The theme for a real stream: coloured and Unicode on a TTY, plain otherwise. */
export function themeForStream(stream: { isTTY?: boolean }, env: NodeJS.ProcessEnv = process.env): Theme {
  return createTheme({ color: colorEnabled(stream, env), unicode: unicodeEnabled(env) });
}

/** Plain text everywhere; for `--print`, `--json` and any machine-readable sink. */
export function plainTheme(): Theme {
  return createTheme({ color: false, unicode: true });
}
