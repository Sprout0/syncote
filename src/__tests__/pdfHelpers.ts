import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRef } from 'pdf-lib';

/** One page per width; `links` are [from, to] page numbers (1-based) */
export async function makePdf(widths: number[], links: [number, number][] = []): Promise<ArrayBuffer> {
  const doc = await PDFDocument.create();
  const pages = widths.map((w) => doc.addPage([w, 400]));
  for (const [from, to] of links) {
    const annot = doc.context.register(
      doc.context.obj({ Type: 'Annot', Subtype: 'Link', Rect: [0, 0, 50, 50], Dest: [pages[to - 1].ref, 'Fit'] }),
    );
    const node = pages[from - 1].node;
    const annots = node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (annots) annots.push(annot);
    else node.set(PDFName.of('Annots'), doc.context.obj([annot]));
  }
  return (await doc.save()).slice().buffer;
}

/** Page numbers (1-based) that the links of each page open */
export async function linkTargets(pdf: Blob): Promise<number[][]> {
  const doc = await PDFDocument.load(await pdf.arrayBuffer());
  const refs = doc.getPages().map((p) => p.ref.toString());
  return doc.getPages().map((page) => {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    if (!annots) return [];
    return Array.from({ length: annots.size() }, (_, i) => {
      const dest = annots.lookup(i, PDFDict).lookup(PDFName.of('Dest'), PDFArray);
      return refs.indexOf((dest.get(0) as PDFRef).toString()) + 1;
    });
  });
}
