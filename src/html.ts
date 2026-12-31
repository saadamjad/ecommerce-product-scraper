import render from "dom-serializer";
import { type ChildNode, Element, isTag, isText, Text } from "domhandler";
import { findAll, textContent } from "domutils";
import { parseDocument } from "htmlparser2";

const KEEP = new Set([
  "p", "br", "ul", "ol", "li", "strong", "b", "em", "i",
  "h2", "h3", "h4", "h5", "h6", "table", "thead", "tbody", "tr", "th", "td",
]);
const DROP = new Set([
  "script", "style", "noscript", "template", "iframe", "object", "embed", "img", "picture",
  "video", "audio", "svg", "form", "button", "input", "select", "textarea", "head", "title",
]);
const BLOCK = new Set(["div", "section", "article", "blockquote", "h1", "dl", "dt", "dd"]);

/** Plain text, with a space wherever a tag separated words. */
export function htmlToText(html: string | null | undefined): string {
  if (!html) return "";
  const doc = parseDocument(html.replace(/</g, " <"));
  removeDropped(doc.children);
  return textContent(doc.children).replace(/\s+/g, " ").trim();
}

/** Like htmlToText, for titles, where tags such as <b> do not separate words. */
export function decodeText(html: string): string {
  return textContent(parseDocument(html).children).replace(/\s+/g, " ").trim();
}

function removeDropped(nodes: ChildNode[]): void {
  for (let i = nodes.length - 1; i >= 0; i--) {
    const node = nodes[i]!;
    if (!isTag(node)) continue;
    if (DROP.has(node.name)) nodes.splice(i, 1);
    else removeDropped(node.children);
  }
}

/** Keeps basic formatting only: no attributes, links, media or scripts. */
export function cleanDescription(html: string): string {
  const clean = (nodes: ChildNode[]): ChildNode[] =>
    nodes.flatMap((node): ChildNode[] => {
      if (isText(node)) return [new Text(node.data)];
      if (!isTag(node) || DROP.has(node.name)) return [];
      const children = clean(node.children);
      if (KEEP.has(node.name)) {
        const empty = node.name !== "br" && node.name !== "td" && !hasContent(children);
        return empty ? [] : [new Element(node.name, {}, children)];
      }
      return BLOCK.has(node.name) ? [new Text("\n"), ...children, new Text("\n")] : children;
    });
  return (
    render(clean(parseDocument(html).children))
      .replace(/\n\s*\n+/g, "\n\n")
      .trim()
      // WordPress would run [shortcodes], and the importer rewrites backslashes.
      .replaceAll("[", "&#91;")
      .replaceAll("\\", "&#92;")
  );
}

const hasContent = (nodes: ChildNode[]) => textContent(nodes).replace(/\s/g, "") !== "";

/** Contents of every JSON-LD block that parses. */
export function readPage(html: string) {
  const doc = parseDocument(html);
  const elements = findAll((el) => el.name === "script" || el.name === "meta", doc.children);
  const jsonLd: unknown[] = [];
  const meta = new Map<string, string>();
  for (const el of elements) {
    if (el.name === "script") {
      if (el.attribs.type?.toLowerCase() !== "application/ld+json") continue;
      try {
        jsonLd.push(JSON.parse(textContent(el)));
      } catch {
        // Malformed blocks are common; other blocks may still be usable.
      }
    } else {
      const name = el.attribs.property ?? el.attribs.name;
      const content = el.attribs.content?.trim();
      if (name && content && !meta.has(name)) meta.set(name, content);
    }
  }
  return { jsonLd, meta };
}

export function parseSitemap(xml: string): { sitemaps: string[]; pages: string[] } {
  const doc = parseDocument(xml, { xmlMode: true });
  const local = (el: Element) => el.name.replace(/^.*:/, "");
  const locs = (parent: string) =>
    findAll((el) => el.name === "loc", doc.children)
      .filter((el) => el.parent && isTag(el.parent) && local(el.parent) === parent)
      .map((el) => textContent(el).trim());
  return { sitemaps: locs("sitemap"), pages: locs("url") };
}
