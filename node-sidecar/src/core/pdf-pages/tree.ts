/** PDF 작업에 넣는 PDF 의 쪽 나무 살피기: 쪽 수 상한과 겹치거나 도는 쪽 나무 거절 */

import { PDFArray, PDFDict, PDFName, PDFRef, type PDFDocument, type PDFObject } from 'pdf-lib';

/** PDF 작업에 넣는 쪽 수 상한. 화면은 쪽마다 카드(끌어 옮기기·고르기)를 두고 저장은 쪽을 다 옮긴다.
 *  같은 가지를 겹겹이 가리킨 12KB 파일이 100만 쪽으로 열려 쪽 목록만 수십 MB 였다. 근거 실측은 CLAUDE.md "PDF 작업 화면" */
export const MAX_WORK_PAGES = 5000;

/** PDF 작업에 넣는 파일 크기 상한. 쪽 그림 작업자의 메모리는 파일 크기의 약 몇 배(실측은 CLAUDE.md "PDF 작업 화면").
 *  합본 PDF(bundle_pdf)도 넣는 파일 합을 이것까지로 본다 (합본은 넣은 쪽을 모두 한 문서에 들고 있다) */
export const MAX_WORK_BYTES = 500 * 1024 * 1024;

/** 엔진이 파일을 통째로 읽을 수 있는 크기 (Node 의 readFile 은 2GB 를 넘으면 영어 오류) */
export const MAX_READ_BYTES = 2 * 1024 * 1024 * 1024 - 1;

/** PDF 가 너무 커서 한 번에 다루지 않을 때의 안내 (size 바이트) */
export const pdfTooBig = (size: number, max = MAX_WORK_BYTES) =>
  `PDF가 ${Math.round(size / 1048576).toLocaleString('ko-KR')}MB라 한 번에 다루지 않습니다(${Math.round(max / 1048576).toLocaleString('ko-KR')}MB까지). PDF 프로그램에서 쪽을 나눠 저장한 뒤 나눈 파일로 하세요.`;

export const tooManyPages = (n: number) =>
  `${n.toLocaleString('ko-KR')}쪽 PDF는 PDF 작업에서 열지 않습니다(${MAX_WORK_PAGES.toLocaleString('ko-KR')}쪽까지). PDF 프로그램에서 쪽을 나눠 저장한 뒤 나눈 파일을 넣으세요.`;

/** PDF 작업 밖(나누기·뽑기·합치기·합본·쪽 번호·용량 줄이기)에서 쪽이 상한을 넘을 때 */
export const tooManyPagesOutside = (n: number) =>
  `${n.toLocaleString('ko-KR')}쪽 PDF는 한 번에 다루지 않습니다(${MAX_WORK_PAGES.toLocaleString('ko-KR')}쪽까지). PDF 프로그램에서 쪽을 나눠 저장한 뒤 나눈 파일을 넣으세요.`;

const SHARED = 'PDF의 쪽 목록이 손상되어(같은 쪽을 여러 번 가리킴) 열 수 없습니다. PDF 프로그램에서 다른 이름으로 저장하거나 PDF로 인쇄한 사본을 넣으세요.';

/** 쪽 나무 검사가 거절한 것 (용량 줄이기처럼 못 연 PDF 를 다른 길로 넘기는 곳이 이것만은 그대로 알리게) */
export class PageTreeError extends Error {}

/** 쪽 나무를 pdf-lib 이 펼치기 전에 본다. pdf-lib 은 되부름으로 펼쳐 자기를 가리키는 나무에서 "Maximum call stack" 으로 죽고,
 *  같은 가지를 겹쳐 가리키면 그만큼 쪽을 만든다. 같은 쪽·가지 객체를 두 번 만나면(순환 포함) 손상으로 거절하고,
 *  쪽이 상한을 넘으면 거기서 그만 센다. tooMany: 상한 안내 문장 (PDF 작업 밖은 tooManyPagesOutside) */
export function checkPageTree(doc: PDFDocument, tooMany: (n: number) => string = tooManyPages): void {
  const ctx = doc.context;
  const seen = new Set<string>();
  const root = doc.catalog.get(PDFName.of('Pages'));
  const stack: PDFObject[] = root ? [root] : [];
  let leaves = 0;
  while (stack.length) {
    const o = stack.pop()!;
    let node: PDFObject | undefined = o;
    if (o instanceof PDFRef) {
      const key = o.toString();
      if (seen.has(key)) throw new PageTreeError(SHARED);
      seen.add(key);
      node = ctx.lookup(o);
    }
    if (!(node instanceof PDFDict)) continue;
    if (node.get(PDFName.of('Type')) === PDFName.of('Page')) {
      if (++leaves > MAX_WORK_PAGES) throw new PageTreeError(tooMany(Math.max(leaves, countOf(doc))));
      continue;
    }
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    if (kids) for (let i = kids.size() - 1; i >= 0; i--) stack.push(kids.get(i));
  }
}

/** 쪽 나무 뿌리에 적힌 쪽 수 (상한 안내용, 못 읽으면 0) */
function countOf(doc: PDFDocument): number {
  const v = Number(doc.catalog.lookupMaybe(PDFName.of('Pages'), PDFDict)?.get(PDFName.of('Count'))?.toString());
  return Number.isFinite(v) ? v : 0;
}

/** 쪽 나무의 /Count 를 실제 쪽 수로 고친다 (고친 것이 있으면 true). PDFium 은 뿌리 /Count 를 그대로 믿어, 3쪽인데 /Count 2 인 PDF 의
 *  셋째 쪽을 쪽 그림·용량 줄이기·그림 저장에서 말없이 뺐다. 겹치거나 도는 나무는 checkPageTree 가 먼저 거른다 */
export function fixPageCounts(doc: PDFDocument): boolean {
  const ctx = doc.context;
  let changed = false;
  const seen = new Set<PDFObject>();
  const count = (o: PDFObject | undefined): number => {
    const node = o instanceof PDFRef ? ctx.lookup(o) : o;
    if (!(node instanceof PDFDict) || seen.has(node)) return 0;
    seen.add(node);
    if (node.get(PDFName.of('Type')) === PDFName.of('Page')) return 1;
    const kids = node.lookupMaybe(PDFName.of('Kids'), PDFArray);
    let n = 0;
    if (kids) for (let i = 0; i < kids.size(); i++) n += count(kids.get(i));
    if (Number(node.get(PDFName.of('Count'))?.toString()) !== n) {
      node.set(PDFName.of('Count'), ctx.obj(n));
      changed = true;
    }
    return n;
  };
  count(doc.catalog.get(PDFName.of('Pages')));
  return changed;
}
