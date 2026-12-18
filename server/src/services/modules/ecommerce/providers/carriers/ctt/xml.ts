/**
 * A small XML tag reader for CTT's SOAP answers (Ruling 4; no dependency). Elements and attributes
 * keep their order; element names lose their namespace prefix (attribute names keep theirs);
 * entities and CDATA are decoded. It is lenient: a stray closing tag is ignored. Comments,
 * processing instructions and doctypes are skipped.
 */
export type XmlNode = {
  /** Local name (prefix dropped). The root returned by `parseXml` is `#root`. */
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  /** The element's own character data (entities decoded), not its descendants'. */
  text: string;
};

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };

/** Decodes the five named entities and `&#N;` / `&#xN;` in one pass (so `&amp;lt;` stays `&lt;`). */
export function decodeXml(value: string): string {
  return value.replace(/&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g, (match, ref: string) => {
    if (ref[0] !== '#') return ENTITIES[ref];
    const code = ref[1] === 'x' || ref[1] === 'X' ? parseInt(ref.slice(2), 16) : parseInt(ref.slice(1), 10);
    return Number.isFinite(code) && code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : match;
  });
}

const localName = (name: string) => name.slice(name.indexOf(':') + 1);

const TOKEN = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<[?!][\s\S]*?>|<(\/?)([^\s>/]+)((?:\s+[^\s=>/]+\s*=\s*(?:"[^"]*"|'[^']*'))*)\s*(\/?)>|([^<]+)/g;
const ATTR = /([^\s=]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;

export function parseXml(xml: string): XmlNode {
  const root: XmlNode = { name: '#root', attrs: {}, children: [], text: '' };
  const stack: XmlNode[] = [root];
  for (const m of xml.matchAll(TOKEN)) {
    const top = stack[stack.length - 1];
    const [, cdata, closing, rawName, rawAttrs, selfClosing, chars] = m;
    if (cdata !== undefined) top.text += cdata;
    else if (chars !== undefined) top.text += decodeXml(chars);
    else if (rawName !== undefined) {
      const name = localName(rawName);
      if (closing) {
        const at = stack.map((n) => n.name).lastIndexOf(name);
        if (at > 0) stack.length = at;
        continue;
      }
      const attrs: Record<string, string> = {};
      for (const a of (rawAttrs ?? '').matchAll(ATTR)) attrs[a[1]] = decodeXml(a[2] ?? a[3] ?? '');
      const node: XmlNode = { name, attrs, children: [], text: '' };
      top.children.push(node);
      if (!selfClosing) stack.push(node);
    }
  }
  return root;
}

/** The first child element with this local name. */
export const child = (node: XmlNode | undefined, name: string): XmlNode | undefined =>
  node?.children.find((c) => c.name === name);

/** Every child element with this local name, in document order. */
export const children = (node: XmlNode | undefined, name: string): XmlNode[] =>
  node ? node.children.filter((c) => c.name === name) : [];

/** The trimmed text of the named child (of `node` itself without a name); '' when absent or nil. */
export const text = (node: XmlNode | undefined, name?: string): string => {
  const target = name === undefined ? node : child(node, name);
  return target ? target.text.trim() : '';
};

/** The first element with this local name in `node`'s subtree (depth first, `node` included). */
export function find(node: XmlNode | undefined, name: string): XmlNode | undefined {
  if (!node) return undefined;
  if (node.name === name) return node;
  for (const c of node.children) {
    const hit = find(c, name);
    if (hit) return hit;
  }
  return undefined;
}
