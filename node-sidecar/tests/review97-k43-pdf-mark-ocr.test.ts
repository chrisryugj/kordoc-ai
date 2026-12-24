/** 97차 k43: 로고 그림이 있는 결재 문서 PDF 는 글자층과 함께 쪽 그림의 글자도 읽는다(글자 읽기). 글자 읽기가 전화 표지 ☎ 를 숫자로 읽으면
 *  ("☎667-3784" → "3667-3784") 글자층에서 이미 정확한 자리로 가린 번호를 다른 번호로 보아 어림 상자로 한 번 더 칠했다: 실제 회신 공문
 *  (gongmun-local 의 달서구 공문)에서 옆 글 "설명이 필요한 경우 공원녹지과" 까지 검은 띠로 덮이고 전화번호 4곳이 6곳으로 나왔다.
 *  9회차에 지역번호 없는 전화를 가리면서 생겼다 (그 전에는 "3667-3784" 가 규칙에 걸리지 않았다) */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { DEFAULT_REDACT_RULES } from 'kordoc';
import { makePng, setupEnv } from './doc-helpers.js';
import { ocrModelsReady } from '../src/core/system/index.js';
import { redactPdf } from '../src/core/redact/pdf.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 글자층의 글과, 글자 읽기로만 읽히는 그림의 글 */
async function pdfWith(layer: string, picture: string): Promise<Uint8Array> {
  const pdf = await PDFDocument.create();
  const page = pdf.addPage([595, 842]);
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  page.drawText('Park management office notice', { x: 60, y: 780, size: 18, font });
  page.drawText(layer, { x: 60, y: 700, size: 18, font });
  page.drawImage(await pdf.embedPng(await makePng(1200, 240, picture)), { x: 60, y: 480, width: 480, height: 96 });
  return pdf.save();
}
const phones = async (bytes: Uint8Array, keep: (s: string) => boolean = () => false) => (await redactPdf(bytes, { rules: [...DEFAULT_REDACT_RULES], keep, dryRun: true })).hits.filter((h) => h.rule === 'phone').map((h) => h.masked);

describe('글자층과 쪽 그림을 함께 읽는 쪽의 지역번호 없는 전화', () => {
  beforeAll(() => { setupEnv(); });
  it.skipIf(!ocrModelsReady())('전화 표지가 숫자로 읽혀 앞에 붙은 번호는 글자층의 그 번호다: 한 번만 센다', async () => {
    expect(await phones(await pdfWith('TEL 667-3784', 'TEL 3667-3784'))).toEqual(['●●●-3784']);
  }, 180_000);
  it.skipIf(!ocrModelsReady())('글자층의 그 번호를 남기기로 했으면 이것도 남긴다', async () => {
    expect(await phones(await pdfWith('TEL 667-3784', 'TEL 3667-3784'), (s) => s === '667-3784')).toEqual([]);
  }, 180_000);
  it.skipIf(!ocrModelsReady())('글자층에서 가리지 않은 번호면 전처럼 찾는다 (미리 찾기가 0곳이면 가린 사본을 만들 수 없다)', async () => {
    expect(await phones(await pdfWith('Park office 667-3784', 'TEL 3667-3784'))).toEqual(['●●●●-3784']);
  }, 180_000);
  it.skipIf(!ocrModelsReady())('그림에만 있는 다른 번호는 전처럼 찾는다', async () => {
    expect(await phones(await pdfWith('TEL 667-3784', 'TEL 3667-3702'))).toEqual(['●●●-3784', '●●●●-3702']);
    // 글자층의 더 긴 번호 안에 든 숫자와 같은 것은 그 번호가 아니다
    expect(await phones(await pdfWith('Serial 1667-3784', 'TEL 3667-3784'))).toEqual(['●●●●-3784']);
  }, 180_000);
});
