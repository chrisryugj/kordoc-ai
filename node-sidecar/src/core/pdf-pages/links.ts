import { PDFArray, PDFDict, PDFHexString, PDFName, PDFRef, PDFString, type PDFDocument, type PDFObject, type PDFPage } from 'pdf-lib';

// ── 문서 안 링크(목차 링크) ──
// 쪽을 옮기면 링크 대상 쪽(쪽 참조)이 쪽 나무 밖 사본으로 따라와 저장할 때 버려져, 문서 안 링크가 모두 죽었다(123쪽 표준안 105개 → 0, 알림 없음).
// 옮기기 전에 원본 쪽 링크의 대상(이름 붙은 대상은 풀어서)을 쪽 번호 표지로 바꿔 두고, 결과에서 그 쪽이 있으면 결과 쪽으로 다시 잇는다.
// 결과에 없는 쪽을 가리키는 링크는 빼고 그 수를 알린다
const LINK_MARK = 'kordoc-page:';
const marked = new WeakSet<PDFDocument>();

/** 이름 붙은 대상 → 대상 배열 (옛 /Dests 사전, /Names /Dests 이름 나무) */
function namedDest(doc: PDFDocument, name: string): PDFArray | undefined {
  const asArray = (v: PDFObject | undefined): PDFArray | undefined => {
    const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
    if (o instanceof PDFArray) return o;
    if (o instanceof PDFDict) { const d = o.get(PDFName.of('D')); const r = d instanceof PDFRef ? doc.context.lookup(d) : d; return r instanceof PDFArray ? r : undefined; }
    return undefined;
  };
  const old = doc.catalog.lookupMaybe(PDFName.of('Dests'), PDFDict);
  const hit = old?.get(PDFName.of(name));
  if (hit) return asArray(hit);
  const tree = doc.catalog.lookupMaybe(PDFName.of('Names'), PDFDict)?.lookupMaybe(PDFName.of('Dests'), PDFDict);
  const walk = (node: PDFDict | undefined, depth: number): PDFArray | undefined => {
    if (!node || depth > 32) return undefined;
    const names = node.lookupMaybe(PDFName.of('Names'), PDFArray);
    if (names) for (let i = 0; i + 1 < names.size(); i += 2) {
      const k = names.lookup(i);
      if ((k instanceof PDFString || k instanceof PDFHexString) && k.decodeText() === name) return asArray(names.get(i + 1));
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    for (let i = 0; kids && i < kids.size(); i++) { const r = walk(kids.lookupMaybe(i, PDFDict), depth + 1); if (r) return r; }
    return undefined;
  };
  return walk(tree, 0);
}

/** 링크 주석의 대상 자리: /Dest 또는 /A(GoTo) 의 /D */
function destSlot(a: PDFDict): { holder: PDFDict; key: PDFName } | undefined {
  if (a.get(PDFName.of('Dest'))) return { holder: a, key: PDFName.of('Dest') };
  const act = a.lookupMaybe(PDFName.of('A'), PDFDict);
  if (act && act.get(PDFName.of('S'))?.toString() === '/GoTo' && act.get(PDFName.of('D'))) return { holder: act, key: PDFName.of('D') };
  return undefined;
}

export function markLinkTargets(doc: PDFDocument): void {
  if (marked.has(doc)) return;
  marked.add(doc);
  const index = new Map(doc.getPages().map((p, i) => [p.ref.toString(), i]));
  for (const page of doc.getPages()) {
    const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
    for (let k = 0; annots && k < annots.size(); k++) {
      const a = annots.lookupMaybe(k, PDFDict);
      const slot = a && destSlot(a);
      if (!slot) continue;
      const v = slot.holder.get(slot.key);
      const o = v instanceof PDFRef ? doc.context.lookup(v) : v;
      const arr = o instanceof PDFArray ? o : o instanceof PDFString || o instanceof PDFHexString ? namedDest(doc, o.decodeText()) : o instanceof PDFName ? namedDest(doc, o.decodeText()) : undefined;
      const first = arr?.get(0);
      const at = first instanceof PDFRef ? index.get(first.toString()) : undefined;
      if (!arr || at === undefined) continue;
      // 대상 배열은 여러 링크·이름이 같이 쓸 수 있어 새 배열로
      slot.holder.set(slot.key, doc.context.obj([PDFString.of(`${LINK_MARK}${at}`), ...arr.asArray().slice(1)]));
    }
  }
}

/** 결과 쪽의 표지 링크를 결과 쪽으로 다시 잇는다. 결과에 없는 쪽을 가리키면 링크를 빼고 센다 */
export function relink(out: PDFDocument, page: PDFPage, where: ReadonlyMap<number, PDFRef>, count?: { links: number }): void {
  const annots = page.node.lookupMaybe(PDFName.of('Annots'), PDFArray);
  if (!annots) return;
  const keep: PDFObject[] = [];
  for (let k = 0; k < annots.size(); k++) {
    const a = annots.lookupMaybe(k, PDFDict);
    const slot = a && destSlot(a);
    const dest = slot?.holder.lookup(slot.key);
    const arr = dest instanceof PDFArray ? dest : undefined;
    const first = arr?.get(0);
    const m = first instanceof PDFString ? first.decodeText() : '';
    if (!arr || !m.startsWith(LINK_MARK)) { keep.push(annots.get(k)); continue; }
    const target = where.get(Number(m.slice(LINK_MARK.length)));
    if (target) { arr.set(0, target); keep.push(annots.get(k)); } else if (count) count.links++;
  }
  if (keep.length !== annots.size()) page.node.set(PDFName.of('Annots'), out.context.obj(keep));
}
