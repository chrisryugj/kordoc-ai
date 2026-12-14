/**
 * pdf-lib 으로 쪽을 옮겨(copyPages) 새 PDF 를 만들 때의 안전장치.
 *
 * 1. 지운 쪽이 숨은 채 남지 않게(pruneForeignPages): copyPages 는 링크(/Dest·/A)·입력 칸(/Parent·/Kids·/P)·글 흐름(/B) 참조를
 *    따라 가리킨 쪽을 글꼴·그림째 결과에 복사한다. 쪽 목록에는 없어 뷰어엔 안 보여도 파일 안에 남았다
 *    (3쪽 중 3쪽을 지운 PDF 에 3쪽 글, 채용공고 7쪽만 저장한 파일에 1쪽 전체).
 * 2. 그대로 옮길 수 없는 객체(unreadablePages): pdf-lib 이 읽지 못한 객체(이름에 빈칸이 든 글꼴 "/BaseFont /G마켓 산스 Bold")는
 *    날 바이트로 남아, 옮길 때 그 안의 참조 번호를 새 번호로 바꾸지 못해 결과의 글자가 엉뚱한 글자로 깨졌다.
 *    문서를 통째로 다시 쓰는 길(용량 줄이기·쪽번호)은 번호가 그대로라 괜찮다 → 쪽을 옮기는 길에서 그 객체를 쓰는 쪽만 쪽 그림으로 넣는다.
 * 3. 꺼 둔 레이어(hiddenLayers): 레이어의 켜짐·꺼짐은 문서 카탈로그(/OCProperties)에 있어 쪽만 옮기면 꺼 둔 검토 메모·다른 안이
 *    결과에서 보이고 인쇄됐다 → 꺼진 레이어를 쓰는 쪽도 unreadablePages 가 함께 골라 보이는 그대로 쪽 그림으로 넣는다.
 */

import { PDFArray, PDFDict, PDFDocument, PDFInvalidObject, PDFName, PDFNull, PDFRef, PDFStream, type PDFObject } from 'pdf-lib';

/** 처음 열 때 꺼져 있는 레이어(OCG)의 참조 (ISO 32000 8.11.4: 바탕 BaseState → ON → OFF 차례로 정한다) */
function hiddenLayers(doc: PDFDocument): Set<PDFRef> {
  const ctx = doc.context;
  const dictOf = (d: PDFDict | undefined, key: string) => { const v = d?.lookup(PDFName.of(key)); return v instanceof PDFDict ? v : undefined; };
  const refs = (d: PDFDict | undefined, key: string): PDFRef[] => {
    const v = d?.lookup(PDFName.of(key));
    return v instanceof PDFArray ? v.asArray().filter((o) => o instanceof PDFRef) : [];
  };
  const props = dictOf(doc.catalog, 'OCProperties');
  const conf = dictOf(props, 'D');
  const hidden = new Set<PDFRef>();
  if (!props || !conf) return hidden;
  if (conf.lookup(PDFName.of('BaseState')) === PDFName.of('OFF')) for (const r of refs(props, 'OCGs')) hidden.add(r);
  for (const r of refs(conf, 'ON')) hidden.delete(r);
  for (const r of refs(conf, 'OFF')) hidden.add(r);
  // 자동 상태(/AS)가 화면(View)에 걸린 레이어는 레이어마다 적힌 화면 상태(/Usage /View)가 이긴다: OFF 목록에 없어도 꺼지고, 있어도 켜진다
  const auto = conf.lookup(PDFName.of('AS'));
  for (let i = 0; auto instanceof PDFArray && i < auto.size(); i++) {
    const rule = auto.lookup(i);
    if (!(rule instanceof PDFDict) || rule.lookup(PDFName.of('Event')) !== PDFName.of('View')) continue;
    for (const r of refs(rule, 'OCGs')) {
      const o = ctx.lookup(r);
      const state = o instanceof PDFDict ? dictOf(dictOf(o, 'Usage'), 'View')?.lookup(PDFName.of('ViewState')) : undefined;
      if (state === PDFName.of('OFF')) hidden.add(r);
      else if (state === PDFName.of('ON')) hidden.delete(r);
    }
  }
  return hidden;
}

/** 레이어가 켜져 있을 때 숨는 내용의 표지(OCMD 의 AllOff·AnyOff·Not). 꺼진 레이어가 하나도 없어도 안 보이는 글이라 쪽만 옮기면 드러난다 */
function invertedMasks(doc: PDFDocument): PDFRef[] {
  if (!doc.catalog.has(PDFName.of('OCProperties'))) return [];
  return doc.context.enumerateIndirectObjects().filter(([, o]) => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('OCMD')
    && (/^\/A(?:ll|ny)Off$/.test(String(o.lookup(PDFName.of('P')))) || /\/Not\b/.test(String(o.lookup(PDFName.of('VE')))))).map(([ref]) => ref);
}

/** 쪽 그림을 그릴 PDF: 위에서 정한 켜짐·꺼짐만 남긴 사본(꺼 둔 레이어가 없으면 받은 그대로). PDFium 은 레이어마다 적힌 화면 상태(/Usage /View)를
 *  /AS 없이도 따르고 OFF 목록보다 앞세우며 다른 설정(/Configs)도 먼저 봐서, OFF 인 검토 메모가 쪽 그림에 그대로 찍혔다. doc 을 바꾼다 */
export async function pinHiddenLayers(doc: PDFDocument, bytes: Uint8Array): Promise<Uint8Array> {
  const hidden = [...hiddenLayers(doc)];
  if (!hidden.length) return bytes;
  for (const [, o] of doc.context.enumerateIndirectObjects()) if (o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('OCG')) o.delete(PDFName.of('Usage'));
  doc.catalog.set(PDFName.of('OCProperties'), doc.context.obj({ OCGs: hidden, D: { OFF: hidden } }));
  return doc.save({ updateFieldAppearances: false });
}

/** 그대로 옮길 수 없는 쪽(0부터): pdf-lib 이 읽지 못해 날 바이트로 든 객체나 꺼 둔 레이어를 쓰는 쪽. 쪽 사전·물려받은 자원에서 닿는 객체만 본다
 *  (다른 쪽은 따라가지 않는다(/Parent·/P·링크가 가리킨 쪽): 그 쪽은 그 쪽대로 본다. 링크를 따라가면 앞뒤 쪽 단추가 든 문서는 한 쪽만 걸려도
 *  모든 쪽이 그림이 됐고 2,000쪽에 15초 걸렸다) */
export function unreadablePages(doc: PDFDocument): Set<number> {
  const ctx = doc.context;
  const bad = new Set<number>();
  const hidden = new Set([...hiddenLayers(doc), ...invertedMasks(doc)]);
  if (!hidden.size && !ctx.enumerateIndirectObjects().some(([, o]) => o instanceof PDFInvalidObject)) return bad;
  const skip = new Set([PDFName.of('Parent'), PDFName.of('P')]);
  doc.getPages().forEach((page, i) => {
    const seen = new Set<string>();
    const stack: PDFObject[] = [];
    for (const [k, v] of page.node.entries()) if (!skip.has(k)) stack.push(v);
    const inherited = page.node.Resources();
    if (inherited) stack.push(inherited);
    while (stack.length) {
      const o = stack.pop()!;
      if (o instanceof PDFRef) {
        const key = o.toString();
        if (seen.has(key)) continue;
        seen.add(key);
        const v = ctx.lookup(o);
        if (hidden.has(o) || v instanceof PDFInvalidObject) { bad.add(i); return; }
        if (v && !(v instanceof PDFDict && v.get(PDFName.of('Type')) === PDFName.of('Page'))) stack.push(v);
      } else if (o instanceof PDFInvalidObject) { bad.add(i); return; }
      else if (o instanceof PDFStream) stack.push(o.dict);
      else if (o instanceof PDFDict) { for (const [k, v] of o.entries()) if (!skip.has(k)) stack.push(v); }
      // 펼쳐 넣으면(push(...)) 칸이 약 12.5만 개 넘는 배열에서 RangeError
      else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
    }
  });
  return bad;
}

/** 쪽을 옮기거나 문서를 다시 쓰면 결과에서 잃는 것 (loadPdf onLost 가 알리고, 결과를 내는 곳이 lossNote 로 싣는다) */
export type PdfLoss = 'bookmarks' | 'signature';

/** 전자서명이 들었나: 서명 사전의 /ByteRange 는 객체 묶음에 넣지 않고 파일에 그대로 적는다 (아직 서명하지 않은 칸에는 없다) */
export function isSigned(bytes: Uint8Array): boolean {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let at = buf.indexOf('/ByteRange'); at >= 0; at = buf.indexOf('/ByteRange', at + 1)) {
    if (/^\s*\[/.test(buf.toString('latin1', at + 10, at + 40))) return true;
  }
  return false;
}

/** 책갈피(목차)가 한 줄이라도 있나. 쪽을 옮기면 따라오지 않는다 */
export const hasBookmarks = (doc: PDFDocument): boolean => {
  const o = doc.catalog.lookup(PDFName.of('Outlines'));
  return o instanceof PDFDict && !!o.get(PDFName.of('First'));
};

/** names: 여러 파일을 한 결과에 넣었을 때 해당하는 파일 이름들 */
export function lossNote(kind: PdfLoss, names?: string[]): string {
  const which = names?.length ? `: ${[...new Set(names)].join(', ')}` : '';
  return kind === 'bookmarks'
    ? `원본 PDF의 책갈피는 결과에 옮기지 않았습니다. 필요하면 PDF 프로그램에서 다시 만드세요${which || '.'}`
    : `전자서명이 든 PDF는 결과에서 서명이 풀립니다(서명 모양이 보여도 확인되지 않습니다). 서명이 필요하면 원본을 쓰세요${which || '.'}`;
}

/** 쪽 목록에 없는 쪽 객체를 가리키는 참조를 끊고(사전 항목은 빼고 배열 칸은 null), 문서 뿌리에서 닿지 않는 객체를 버린다.
 *  버린 객체 수를 돌려준다 */
export function pruneForeignPages(doc: PDFDocument): number {
  const ctx = doc.context;
  const kept = new Set(doc.getPages().map((p) => p.ref.toString()));
  const PAGE = PDFName.of('Page');
  const TYPE = PDFName.of('Type');
  const foreign = (v: PDFObject | undefined): boolean => {
    if (!(v instanceof PDFRef) || kept.has(v.toString())) return false;
    const o = ctx.lookup(v);
    return o instanceof PDFDict && o.get(TYPE) === PAGE;
  };
  const cut = (o: PDFObject | undefined, seen: Set<PDFObject>): void => {
    if (!o || seen.has(o)) return;
    seen.add(o);
    if (o instanceof PDFStream) return cut(o.dict, seen);
    if (o instanceof PDFDict) {
      for (const [k, v] of [...o.entries()]) {
        if (foreign(v)) o.delete(k);
        else if (!(v instanceof PDFRef)) cut(v, seen);
      }
    } else if (o instanceof PDFArray) {
      for (let i = 0; i < o.size(); i++) {
        const v = o.get(i);
        if (foreign(v)) o.set(i, PDFNull);
        else if (!(v instanceof PDFRef)) cut(v, seen);
      }
    }
  };
  const seen = new Set<PDFObject>();
  for (const [, o] of ctx.enumerateIndirectObjects()) cut(o, seen);

  // 뿌리(카탈로그·문서 정보)에서 닿는 객체만 남긴다
  const reach = new Set<string>();
  const stack: PDFObject[] = [];
  const { Root, Info, Encrypt } = ctx.trailerInfo;
  for (const r of [Root, Info, Encrypt]) if (r) stack.push(r);
  while (stack.length) {
    const o = stack.pop()!;
    if (o instanceof PDFRef) {
      const k = o.toString();
      if (reach.has(k)) continue;
      reach.add(k);
      const v = ctx.lookup(o);
      if (v) stack.push(v);
    } else if (o instanceof PDFStream) stack.push(o.dict);
    else if (o instanceof PDFDict) for (const [, v] of o.entries()) stack.push(v);
    else if (o instanceof PDFArray) for (const v of o.asArray()) stack.push(v);
  }
  let dropped = 0;
  for (const [ref] of ctx.enumerateIndirectObjects()) {
    if (reach.has(ref.toString())) continue;
    ctx.delete(ref);
    dropped++;
  }
  return dropped;
}

/** 쪽을 옮겨 만든 문서를 저장한다: 글꼴·그림을 먼저 실은 뒤(그래야 뿌리에서 닿는 것으로 보인다) 쪽 밖 객체를 버린다 */
export async function saveCopied(doc: PDFDocument): Promise<Uint8Array> {
  await doc.flush();
  pruneForeignPages(doc);
  return doc.save();
}
