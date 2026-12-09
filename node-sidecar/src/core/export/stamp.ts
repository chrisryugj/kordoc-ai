/** PDF 표시 — 워터마크(대각선 흐린 글자)·쪽번호("- 1 -")
 *
 * pdf-lib 기본 글꼴엔 한글이 없어 한글 워터마크는 OS 의 TrueType 한글 글꼴(윈도 맑은 고딕, 맥 AppleGothic)을
 * 쓰인 글자만 부분 임베드한다 (Pretendard 같은 CFF 글꼴은 pdf-lib fontkit 이 못 읽음). 영문·쪽번호는 Helvetica.
 * 쪽 회전(/Rotate)을 반영해 보이는 방향 기준으로 그린다.
 */

import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFArray, PDFName, PDFRef, StandardFonts, degrees, rgb, type PDFDocument, type PDFFont, type PDFPage } from 'pdf-lib';

function koreanFontCandidates(): string[] {
  if (process.platform === 'win32') {
    const win = process.env.WINDIR ?? 'C:\\Windows';
    const local = process.env.LOCALAPPDATA ?? join(homedir(), 'AppData', 'Local');
    return [join(win, 'Fonts', 'malgun.ttf'), join(win, 'Fonts', 'NanumGothic.ttf'), join(local, 'Microsoft', 'Windows', 'Fonts', 'NanumGothic.ttf')];
  }
  if (process.platform === 'darwin') {
    return ['/System/Library/Fonts/Supplemental/AppleGothic.ttf', '/Library/Fonts/NanumGothic.ttf', join(homedir(), 'Library', 'Fonts', 'NanumGothic.ttf')];
  }
  return ['/usr/share/fonts/truetype/nanum/NanumGothic.ttf', '/usr/share/fonts/nanum/NanumGothic.ttf'];
}

let koreanFont: Uint8Array | null | undefined;

async function fontFor(doc: PDFDocument, text: string): Promise<PDFFont> {
  if (/^[\x20-\x7e]*$/.test(text)) return doc.embedFont(StandardFonts.HelveticaBold);
  if (koreanFont === undefined) {
    const path = koreanFontCandidates().find((p) => existsSync(p));
    koreanFont = path ? readFileSync(path) : null;
  }
  if (!koreanFont) throw new Error('한글 워터마크에 쓸 글꼴(맑은 고딕·나눔고딕)을 찾지 못했습니다. 글꼴을 설치하거나 영문으로 적으세요.');
  doc.registerFontkit(fontkit);
  return doc.embedFont(koreanFont, { subset: true });
}

/** 쪽에 보이는 상자: 모서리 차례가 뒤집힌 상자([595 842 0 0], 명세가 허락한다)도 바로 놓고, CropBox 는 MediaBox 안으로 자른다
 *  (보이는 곳은 둘이 겹친 곳). 그대로 쓰면 쪽 크기가 -595×-842 로 나오고 쪽 번호가 쪽 밖에 찍혔다 */
export function pageBox(page: PDFPage): { x: number; y: number; width: number; height: number } {
  const flat = (b: { x: number; y: number; width: number; height: number }) => ({
    x0: Math.min(b.x, b.x + b.width), y0: Math.min(b.y, b.y + b.height), x1: Math.max(b.x, b.x + b.width), y1: Math.max(b.y, b.y + b.height),
  });
  const m = flat(page.getMediaBox());
  const c = flat(page.getCropBox());
  const x0 = Math.max(m.x0, c.x0);
  const y0 = Math.max(m.y0, c.y0);
  const x1 = Math.min(m.x1, c.x1);
  const y1 = Math.min(m.y1, c.y1);
  // 겹치는 곳이 없는 잘못된 CropBox 는 MediaBox 로
  return x1 > x0 && y1 > y0 ? { x: x0, y: y0, width: x1 - x0, height: y1 - y0 } : { x: m.x0, y: m.y0, width: m.x1 - m.x0, height: m.y1 - m.y0 };
}

/** 보이는 방향 좌표(u 오른쪽, v 위) → 쪽 좌표 + 글자 회전각 */
function placer(page: PDFPage) {
  const box = pageBox(page);
  const W = box.width;
  const H = box.height;
  const rot = (((page.getRotation().angle % 360) + 360) % 360) as 0 | 90 | 180 | 270;
  const vw = rot % 180 ? H : W;
  const vh = rot % 180 ? W : H;
  const map = (u: number, v: number): { x: number; y: number } => {
    const [x, y] = rot === 90 ? [W - v, u] : rot === 180 ? [W - u, H - v] : rot === 270 ? [v, H - u] : [u, v];
    return { x: box.x + x, y: box.y + y };
  };
  return { vw, vh, rot, map };
}

/** 쪽이 제 /Contents 배열을 갖게 한다: 두 쪽이 배열 하나(간접 참조·복제한 쪽 사전)를 같이 쓰면 한 쪽에 그린 쪽 번호·워터마크가
 *  다른 쪽에도 찍혔다("- 1 -" 과 "- 2 -" 가 두 쪽에 겹침). 내용 흐름 자체는 그대로 두고 배열만 새로 만든다 */
export function ownContents(doc: PDFDocument, page: PDFPage): void {
  const key = PDFName.of('Contents');
  const v = page.node.get(key);
  const arr = v instanceof PDFRef ? doc.context.lookup(v) : v;
  if (arr instanceof PDFArray) page.node.set(key, doc.context.obj(arr.asArray()));
}

export async function stampPdf(doc: PDFDocument, opts: { watermark?: string; page_numbers?: boolean }): Promise<void> {
  const text = opts.watermark?.trim();
  const wmFont = text ? await fontFor(doc, text) : undefined;
  const numFont = opts.page_numbers ? await doc.embedFont(StandardFonts.Helvetica) : undefined;
  doc.getPages().forEach((page, i) => {
    if (text || numFont) ownContents(doc, page);
    const { vw, vh, rot, map } = placer(page);
    if (text && wmFont) {
      const diag = Math.hypot(vw, vh);
      const w1 = wmFont.widthOfTextAtSize(text, 1) || 1;
      const size = Math.min(Math.max((diag * 0.55) / w1, 18), 180);
      const w = w1 * size;
      const a = Math.atan2(vh, vw);
      const [dx, dy, nx, ny] = [Math.cos(a), Math.sin(a), -Math.sin(a), Math.cos(a)];
      const u = vw / 2 - (w / 2) * dx - size * 0.35 * nx;
      const v = vh / 2 - (w / 2) * dy - size * 0.35 * ny;
      page.drawText(text, { ...map(u, v), size, font: wmFont, color: rgb(0.55, 0.55, 0.55), opacity: 0.2, rotate: degrees(rot + (a * 180) / Math.PI) });
    }
    if (numFont) {
      const label = `- ${i + 1} -`;
      const w = numFont.widthOfTextAtSize(label, 10);
      page.drawText(label, { ...map(vw / 2 - w / 2, 18), size: 10, font: numFont, color: rgb(0.2, 0.2, 0.2), rotate: degrees(rot) });
    }
  });
}
