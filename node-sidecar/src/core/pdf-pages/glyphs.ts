/** PDF 쪽 위 글자 자리 (나란히 비교가 바뀐 글자를 칠할 자리) */

import type { PDFiumDocument } from '@hyzyla/pdfium';

const SPACE = /\s/;

/** @hyzyla/pdfium 은 글자 상자 함수를 감싸 두지 않아 모듈 함수를 바로 부른다 (getText 와 같은 방식) */
interface PdfMod {
  _FPDFText_LoadPage(page: number): number;
  _FPDFText_ClosePage(tp: number): void;
  _FPDFText_CountChars(tp: number): number;
  _FPDFText_GetUnicode(tp: number, i: number): number;
  _FPDFText_GetCharBox(tp: number, i: number, l: number, r: number, b: number, t: number): number;
  _FPDF_ClosePage(page: number): void;
  _FPDF_PageToDevice(page: number, sx: number, sy: number, w: number, h: number, rot: number, px: number, py: number, dx: number, dy: number): number;
  HEAPF64: Float64Array;
  HEAPU8: Uint8Array;
  wasmExports: { malloc(n: number): number; free(p: number): void };
}

/** PDF 글자 상자를 읽는 쪽 수 한도 (넘으면 대조표로) */
const PDF_MAX_PAGES = 600;
/** 한 문서의 글자 상자 수 한도: 글자마다 객체 하나라, 한 쪽에 글자 수백만 개를 적은 PDF 하나로 엔진 메모리가 바닥난다. 넘으면 대조표로
 *  (빽빽한 600쪽도 쪽당 3천 자면 180만) */
export const MAX_GLYPHS = 2_000_000;
export const TOO_MANY_GLYPHS = '글자가 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.';
/** 이만큼 쪽마다 한 번 숨을 돌린다 (멈추기·진행 알림·다른 요청이 끼어들게) */
const PDF_YIELD_EVERY = 8;

/** 쪽 크기와 글자들. 글자마다 객체로 넘기면 스레드 사이 복사가 무거워 글자 값(codes)과 상자(boxes: 쪽 번호·x·y·폭·높이 다섯씩)를 숫자 배열로 */
export interface PdfGlyphs { pages: Array<{ width: number; height: number }>; codes: Uint32Array; boxes: Float64Array }

/** 쪽마다 글자 상자 (작업자에서 돈다, work.ts 의 glyphs 요청). 한도를 넘으면 화면에 보일 까닭. stop: 멈췄으면 던진다 */
export async function readGlyphs(doc: PDFiumDocument, stop: () => void): Promise<PdfGlyphs | string> {
  const pages: PdfGlyphs['pages'] = [];
  const codes: number[] = [];
  const boxes: number[] = [];
  const count = doc.getPageCount();
  if (count > PDF_MAX_PAGES) return '쪽이 아주 많은 문서라 나란히 보기를 만들지 않았습니다. 대조표로 보세요.';
  for (let n = 0; n < count; n++) {
    if (n % PDF_YIELD_EVERY === PDF_YIELD_EVERY - 1) await new Promise((r) => setImmediate(r));
    stop();
    const page = doc.getPage(n);
    const { originalWidth: W, originalHeight: H } = page.getOriginalSize();
    pages.push({ width: W, height: H });
    const raw = page as unknown as { module: PdfMod; pageIdx: number };
    const mod = raw.module;
    const tp = mod._FPDFText_LoadPage(raw.pageIdx);
    if (!tp) { mod._FPDF_ClosePage(raw.pageIdx); continue; }
    // 글자 상자(쪽 좌표) → 그린 쪽 위 자리: PDFium 이 쪽 회전(/Rotate)·CropBox 를 반영해 바꾼다(가리기와 같은 방식).
    // 정수로 돌려주므로 10배 크게 잡아 바꾼 뒤 나눈다
    const Q = 10;
    const buf = mod.wasmExports.malloc(48);
    const toDev = (px: number, py: number): [number, number] => {
      mod._FPDF_PageToDevice(raw.pageIdx, 0, 0, Math.round(W * Q), Math.round(H * Q), 0, px, py, buf + 32, buf + 36);
      const v = new Int32Array(mod.HEAPU8.buffer, buf + 32, 2);
      return [v[0] / Q, v[1] / Q];
    };
    try {
      const total = mod._FPDFText_CountChars(tp);
      if (codes.length + total > MAX_GLYPHS) return TOO_MANY_GLYPHS;
      for (let i = 0; i < total; i++) {
        const code = mod._FPDFText_GetUnicode(tp, i) || 32;
        const c = String.fromCodePoint(code);
        if (SPACE.test(c) || c < ' ') continue;
        if (!mod._FPDFText_GetCharBox(tp, i, buf, buf + 8, buf + 16, buf + 24)) continue;
        const [l, r, b, t] = mod.HEAPF64.subarray(buf / 8, buf / 8 + 4);
        const [ax, ay] = toDev(l, t);
        const [bx, by] = toDev(r, b);
        const x0 = Math.min(ax, bx);
        const y0 = Math.min(ay, by);
        const h = Math.max(Math.max(ay, by) - y0, 1);
        codes.push(code);
        boxes.push(n, x0, y0 - h * 0.1, Math.max(Math.max(ax, bx) - x0, 1), h * 1.2);
      }
    } finally {
      mod.wasmExports.free(buf);
      mod._FPDFText_ClosePage(tp);
      mod._FPDF_ClosePage(raw.pageIdx);
    }
  }
  return { pages, codes: Uint32Array.from(codes), boxes: Float64Array.from(boxes) };
}
