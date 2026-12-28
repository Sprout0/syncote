import {
  PDFArray,
  PDFDict,
  PDFDocument,
  PDFHexString,
  PDFName,
  PDFNumber,
  PDFRef,
  PDFString,
  type PDFObject,
  type PDFPage,
} from 'pdf-lib';

/**
 * Copies pages of the original PDF into an export, keeping its page-to-page links working.
 *
 * pdf-lib copies a page together with everything it refers to. A link refers to its target page,
 * so copied links would open hidden duplicates of the linked pages (and drag those into the
 * file). Links are therefore unhooked before copying and pointed at the exported pages after.
 */
const TARGET_KEY = PDFName.of('SyncoteTargetPage');
const VIEW_KEY = PDFName.of('SyncoteTargetView');

/** All named destinations of a document (old /Dests dictionary and the /Names tree) */
function namedDestinations(doc: PDFDocument): Map<string, PDFObject> {
  const found = new Map<string, PDFObject>();
  const old = doc.catalog.lookup(PDFName.of('Dests'));
  if (old instanceof PDFDict) {
    for (const [name, value] of old.entries()) found.set(name.decodeText(), value);
  }
  const names = doc.catalog.lookup(PDFName.of('Names'));
  const seen = new Set<PDFObject>();
  const visit = (node: PDFObject | undefined) => {
    if (!(node instanceof PDFDict) || seen.has(node)) return;
    seen.add(node);
    const entries = node.lookup(PDFName.of('Names'));
    if (entries instanceof PDFArray) {
      for (let i = 0; i + 1 < entries.size(); i += 2) {
        const key = entries.lookup(i);
        if (key instanceof PDFString || key instanceof PDFHexString) {
          found.set(key.decodeText(), entries.get(i + 1));
        }
      }
    }
    const kids = node.lookup(PDFName.of('Kids'));
    if (kids instanceof PDFArray) for (let i = 0; i < kids.size(); i += 1) visit(kids.lookup(i));
  };
  if (names instanceof PDFDict) visit(names.lookup(PDFName.of('Dests')));
  return found;
}

function annotationsOf(page: PDFPage): PDFDict[] {
  const annots = page.node.lookup(PDFName.of('Annots'));
  if (!(annots instanceof PDFArray)) return [];
  return Array.from({ length: annots.size() }, (_, i) => annots.lookup(i)).filter(
    (a): a is PDFDict => a instanceof PDFDict,
  );
}

function unhookLinks(doc: PDFDocument, pageIndexes: Iterable<number>): void {
  const pages = doc.getPages();
  const indexByRef = new Map(pages.map((p, i) => [p.ref.toString(), i]));
  let names: Map<string, PDFObject> | null = null;

  const resolve = (dest: PDFObject | undefined): PDFArray | null => {
    let value = dest instanceof PDFRef ? doc.context.lookup(dest) : dest;
    if (value instanceof PDFName || value instanceof PDFString || value instanceof PDFHexString) {
      names ??= namedDestinations(doc);
      const named = names.get(value.decodeText());
      value = named instanceof PDFRef ? doc.context.lookup(named) : named;
    }
    if (value instanceof PDFDict) value = value.lookup(PDFName.of('D'));
    return value instanceof PDFArray ? value : null;
  };

  for (const index of pageIndexes) {
    for (const annot of annotationsOf(pages[index])) {
      annot.delete(PDFName.of('P')); // optional back reference to the page
      const action = annot.lookup(PDFName.of('A'));
      const isGoTo =
        action instanceof PDFDict && action.lookup(PDFName.of('S')) === PDFName.of('GoTo');
      const dest = resolve(annot.get(PDFName.of('Dest')) ?? (isGoTo ? action.get(PDFName.of('D')) : undefined));
      const targetRef = dest && dest.size() > 0 ? dest.get(0) : null;
      const target = targetRef instanceof PDFRef ? indexByRef.get(targetRef.toString()) : undefined;
      if (!dest || target === undefined) continue;
      annot.delete(PDFName.of('Dest'));
      annot.delete(PDFName.of('A'));
      annot.set(TARGET_KEY, PDFNumber.of(target));
      annot.set(VIEW_KEY, doc.context.obj(dest.asArray().slice(1)));
    }
  }
}

/**
 * Copies of the given source pages (0-based; may repeat), in order, not yet added to `out`.
 * Changes `source`: load it for this export only.
 */
export async function copySourcePages(
  out: PDFDocument,
  source: PDFDocument,
  indexes: number[],
): Promise<PDFPage[]> {
  const unique = [...new Set(indexes)];
  unhookLinks(source, unique);
  // One call for all pages, so shared fonts and images are stored once
  const firstCopies = await out.copyPages(source, unique);
  const unused = new Map(unique.map((index, i) => [index, firstCopies[i]]));
  const result: PDFPage[] = [];
  for (const index of indexes) {
    const first = unused.get(index);
    unused.delete(index);
    // The same page again: a separate copy, or drawing on one would show on both
    result.push(first ?? (await out.copyPages(source, [index]))[0]);
  }
  return result;
}

/** Points unhooked links at the exported pages; links to pages left out are removed */
export function reconnectLinks(out: PDFDocument, exported: Map<number, PDFPage>, pages: PDFPage[]): void {
  for (const page of pages) {
    const annots = page.node.lookup(PDFName.of('Annots'));
    if (!(annots instanceof PDFArray)) continue;
    const kept: PDFObject[] = [];
    for (let i = 0; i < annots.size(); i += 1) {
      const annot = annots.lookup(i);
      const target = annot instanceof PDFDict ? annot.lookup(TARGET_KEY) : undefined;
      if (annot instanceof PDFDict && target instanceof PDFNumber) {
        const targetPage = exported.get(target.asNumber());
        if (!targetPage) continue;
        const view = annot.lookup(VIEW_KEY, PDFArray).asArray();
        annot.delete(TARGET_KEY);
        annot.delete(VIEW_KEY);
        annot.set(PDFName.of('Dest'), out.context.obj([targetPage.ref, ...view]));
      }
      kept.push(annots.get(i));
    }
    page.node.set(PDFName.of('Annots'), out.context.obj(kept));
  }
}
