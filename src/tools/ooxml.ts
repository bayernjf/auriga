import { decodeXmlEntities } from "./builtin/read-xlsx.js";

/**
 * Text extraction from Office Open XML parts, shared by `read_docx` and
 * `read_pptx`.
 *
 * Both formats are ZIPs of XML and both keep their visible text in a single
 * text-run element per paragraph (`<w:t>` in Word, `<a:t>` in PowerPoint), so
 * one paragraph walker serves both. Lifted from agent-world
 * `packages/server/src/parse-file.ts:82-124`, keeping its two non-obvious
 * choices:
 *
 * - Tabs and line breaks inside a Word paragraph are elements, not characters
 *   (`<w:tab/>`, `<w:br/>`), so they have to be turned into " " / "\n" before
 *   the run text is joined — otherwise paragraphs collapse into one line.
 * - A PowerPoint slide that carries no `<a:p>` at all (a bare text box) still
 *   has `<a:t>` runs; falling back to those beats returning "".
 */

/** Split XML into complete `<block ...>...</block>` elements. */
export function blocks(xml: string, block: string): string[] {
  return xml.match(new RegExp(`<${block}\\b[^>]*>[\\s\\S]*?</${block}>`, "g")) ?? [];
}

/** Inner text of every `<tag ...>...</tag>` occurrence, undecoded. */
export function tagTexts(xml: string, tag: string): string[] {
  const re = new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "g");
  const out: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = re.exec(xml))) out.push(m[1] ?? "");
  return out;
}

/**
 * One paragraph's visible text, in document order.
 *
 * A tab and a line break are *elements inside the run*, not characters, so
 * pulling only `<w:t>` content silently drops them — the source product
 * replaced them in the XML and then still read only `w:t`, which is why its
 * "left\tright" came out as "leftright". Walking the three markers with one
 * alternation keeps their positions, so the space actually lands.
 */
function paragraphText(paragraph: string): string {
  const re = /<w:t\b[^>]*>([\s\S]*?)<\/w:t>|<w:tab\b[^>]*\/>|<w:(?:br|cr)\b[^>]*\/>/g;
  let out = "";
  let m: RegExpExecArray | null;
  while ((m = re.exec(paragraph))) {
    const whole = m[0];
    if (m[1] !== undefined) out += decodeXmlEntities(m[1]);
    else if (whole.startsWith("<w:tab")) out += " ";
    else out += "\n";
  }
  return out;
}

/** Word: one line per `w:p` paragraph. */
export function docxParagraphs(xml: string): string[] {
  return blocks(xml, "w:p").map(paragraphText);
}

/** PowerPoint: one line per `a:p` paragraph within a single slide part. */
export function pptxParagraphs(xml: string): string[] {
  const paras = blocks(xml, "a:p");
  if (paras.length === 0) {
    const bare = tagTexts(xml, "a:t").map(decodeXmlEntities).join(" ").trim();
    return bare === "" ? [] : [bare];
  }
  return paras.map(p => tagTexts(p, "a:t").map(decodeXmlEntities).join(""));
}

/** Numeric slide order — "slide10" must not sort before "slide2". */
export function slideIndex(name: string): number {
  return Number(/slide(\d+)\.xml$/.exec(name)?.[1] ?? 0);
}
