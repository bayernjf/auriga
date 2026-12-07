import type { Theme } from "./theme.js";

/**
 * Markdown → ANSI for streamed model output.
 *
 * The renderer is line-based on purpose: a chunk boundary can fall anywhere, so
 * text is buffered until a newline and only then rendered, with the block state
 * (inside a fence or not) carried across lines. That makes a half-received
 * `**bold` or an unterminated code fence impossible to render wrongly — the
 * incomplete line simply waits.
 */

const FENCE = /^(\s*)(`{3,}|~{3,})\s*(\S*)\s*$/;
const HEADING = /^(#{1,6})\s+(.*)$/;
const RULE = /^\s*(?:-\s*){3,}$|^\s*(?:\*\s*){3,}$|^\s*(?:_\s*){3,}$/;
const QUOTE = /^\s*>\s?(.*)$/;
const LIST_ITEM = /^(\s*)([-*+]|\d+[.)])\s+(.*)$/;
const TABLE_ROW = /^\s*\|.*\|\s*$/;
const TABLE_SEPARATOR = /^\s*\|[\s:|-]+\|\s*$/;

/**
 * Inline spans, matched in one pass so a code span protects its contents from
 * the bold/italic rules. An unterminated marker is left as written: the model
 * may still be streaming that line.
 */
const INLINE = /(`+)([^`]+?)\1|\*\*([^*]+?)\*\*|\*([^*\s][^*]*?)\*|\[([^\]]+)\]\(([^)\s]+)\)/g;

function renderInline(text: string, theme: Theme): string {
  const { style } = theme;
  return text.replace(INLINE, (_match, ticks: string | undefined, code: string | undefined, bold: string | undefined, italic: string | undefined, label: string | undefined, url: string | undefined) => {
    if (ticks !== undefined && code !== undefined) return style.cyan(code);
    if (bold !== undefined) return style.bold(bold);
    if (italic !== undefined) return style.italic(italic);
    if (label !== undefined && url !== undefined) return `${label} ${style.dim(`(${url})`)}`;
    return _match;
  });
}

export class MarkdownStream {
  private theme: Theme;
  private buffer = "";
  private fence: string | undefined;

  constructor(theme: Theme) {
    this.theme = theme;
  }

  /** Feed a chunk; returns the text to write now (often empty mid-line). */
  push(chunk: string): string {
    this.buffer += chunk;
    let out = "";
    for (;;) {
      const nl = this.buffer.indexOf("\n");
      if (nl === -1) break;
      const line = this.buffer.slice(0, nl);
      this.buffer = this.buffer.slice(nl + 1);
      out += `${this.renderLine(line)}\n`;
    }
    return out;
  }

  /** Render what is left when the stream ends without a trailing newline. */
  flush(): string {
    if (this.buffer === "") return "";
    const line = this.buffer;
    this.buffer = "";
    return this.renderLine(line);
  }

  private renderLine(line: string): string {
    const { style, symbols } = this.theme;

    if (this.fence !== undefined) {
      const closing = FENCE.exec(line);
      if (closing && closing[2]!.startsWith(this.fence[0]!) && closing[2]!.length >= this.fence.length && closing[3] === "") {
        this.fence = undefined;
        return style.dim(`${symbols.gutter} end`);
      }
      // Inside a fence nothing is markdown: the bytes are the model's code.
      return `${style.dim(symbols.gutter)} ${line}`;
    }

    const fence = FENCE.exec(line);
    if (fence) {
      this.fence = fence[2]!;
      const lang = fence[3] ?? "";
      return style.dim(`${symbols.gutter} ${lang === "" ? "code" : lang}`);
    }

    if (line.trim() === "") return "";

    if (RULE.test(line)) return style.dim("───");

    const heading = HEADING.exec(line);
    if (heading) {
      const text = renderInline(heading[2]!, this.theme);
      return heading[1]!.length <= 2 ? style.bold(style.cyan(text)) : style.bold(text);
    }

    const quote = QUOTE.exec(line);
    if (quote) return `${style.dim("▏")} ${style.dim(renderInline(quote[1]!, this.theme))}`;

    const item = LIST_ITEM.exec(line);
    if (item) {
      const indent = " ".repeat(item[1]!.length);
      const marker = /^\d/.test(item[2]!) ? `${item[2]!} ` : "• ";
      return `${indent}${style.cyan(marker)}${renderInline(item[3]!, this.theme)}`;
    }

    if (TABLE_ROW.test(line)) {
      if (TABLE_SEPARATOR.test(line)) return style.dim("───");
      const cells = line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => renderInline(c.trim(), this.theme));
      return cells.join(style.dim(" │ "));
    }

    return renderInline(line, this.theme);
  }
}

/** Render a whole document; the streaming path is the same code, chunk by chunk. */
export function renderMarkdown(text: string, theme: Theme): string {
  const stream = new MarkdownStream(theme);
  const out = stream.push(text);
  const tail = stream.flush();
  return tail === "" ? out : `${out}${tail}\n`;
}
