/** 62차 리뷰: 영수증 규칙 뽑기
 *  M5 "1, 234, 567"(쉼표마다 빈칸)을 1,234원 믿음 0.92 로 읽었다
 *  M6 한 사진에 영수증 두 장이면 한 장으로 읽어 다른 장 금액이 알림 없이 빠졌다
 *  M7 스캔 PDF 의 180도 뒤집힌 쪽을 깨진 글에서 금액을 골라 성공으로 읽었다 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { PDFDocument } from 'pdf-lib';
import sharp from 'sharp';
import { dateIn, parseReceipt, type ReceiptLine } from '../src/core/receipt/parse.js';
import { receiptRead } from '../src/core/receipt/read.js';
import { ocrModelsReady } from '../src/core/system/index.js';
import { scratchEnv, RECEIPTS } from './review46-env.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const L = (...rows: Array<string | string[]>): ReceiptLine[] =>
  rows.map((r) => (Array.isArray(r) ? { text: r.join(' '), cells: r, confidence: 0.95 } : { text: r, cells: [r], confidence: 0.95 }));

describe('M5 쉼표 뒤 빈칸', () => {
  it('"1, 234, 567" 은 1,234,567원', () => {
    const r = parseReceipt(L('가온가구', ['합계', '1, 234, 567'], ['신용카드', '1, 234, 567']));
    expect(r.fields.total?.value).toBe('1234567');
    expect(r.fields.total!.confidence).toBeGreaterThan(0.9);
  });

  it('이름표와 한 조각인 "합계 12, 345, 000" 과 "12, 000" 그대로', () => {
    expect(parseReceipt(L('가온', '합계 12, 345, 000')).fields.total?.value).toBe('12345000');
    expect(parseReceipt(L('가온', ['합계', '12, 000'])).fields.total?.value).toBe('12000');
  });
});

describe('M6 한 사진에 영수증 두 장', () => {
  it('합계·날짜가 두 벌이면 알리고 합계·날짜·가게 이름은 0.8 아래', () => {
    const r = parseReceipt(L('가온식당', '2026-11-01', ['합계', '10,000'], '한빛문구', '2026-11-02', ['합계', '20,000']));
    expect(r.multiple).toBe(true);
    expect(r.fields.total!.confidence).toBeLessThan(0.8);
    expect(r.fields.date!.confidence).toBeLessThan(0.8);
  });

  it('합계와 그 결제 줄이 두 벌', () => {
    const r = parseReceipt(L('가온식당', ['합계', '10,000'], ['현금', '10,000'], '한빛문구', ['합계', '20,000'], ['현금', '20,000']));
    expect(r.multiple).toBe(true);
    expect(r.fields.total!.confidence).toBeLessThan(0.8);
  });

  it('사업자번호·날짜가 두 벌 (OCR 이 나란한 두 장을 한 줄로 읽음)', () => {
    const r = parseReceipt(L('가온마트 한빛점 한빛식당', '사업자번호:214-86-00017 105-12-00347대표 최한빛', '[등록]2026-10-28 14:32 일자:2026.10.30.(금)12:41', ['합계', '23,800']));
    expect(r.multiple).toBe(true);
  });

  it('한 장 영수증은 그대로: 할인 전·뒤 합계, 세금계산서의 두 사업자번호, 교환 기한 날짜', () => {
    const discount = parseReceipt(L('가온마트', '2026-11-01', ['합계', '12,000'], ['할인', '2,000'], ['결제금액', '10,000'], ['신용카드', '10,000']));
    expect(discount.multiple).toBeUndefined();
    expect(discount.fields.total).toMatchObject({ value: '10000' });
    expect(discount.fields.total!.confidence).toBeGreaterThan(0.9);
    const invoice = parseReceipt(L('세금계산서', '공급자 등록번호 214-86-00017', '공급받는자 등록번호 105-12-00347', '작성일자 2026-11-01', ['합계금액', '110,000']));
    expect(invoice.multiple).toBeUndefined();
    const exchange = parseReceipt(L('가온옷가게', '2026-11-01', ['합계', '30,000'], ['신용카드', '30,000'], '교환 기한 2026-11-08까지'));
    expect(exchange.multiple).toBeUndefined();
    const split = parseReceipt(L('가온식당', '2026-11-01', ['합계금액', '45,000'], ['현금', '15,000'], ['신용카드', '30,000'], ['승인금액', '30,000']));
    expect(split.multiple).toBeUndefined();
  });
});

describe('M7 뒤집힌 스캔 쪽', () => {
  it('날짜·사업자번호·합계 이름표가 하나도 없으면 영수증으로 읽지 못한 것', () => {
    // 180도 뒤집힌 쪽을 OCR 로 읽은 글 (리뷰 재현)
    const flipped = parseReceipt(L('미7해y문', '82998라:흠금1을', '068L-****-**78-라79:흐금터1E', '008‘82 티E융F', '008‘82 IC을', 't9‘z IAIC금'));
    expect(flipped.anchored).toBe(false);
    expect(parseReceipt(L('가온마트', ['합계', '23,800'])).anchored).toBe(true);
    expect(parseReceipt(L('가온마트', '2026-10-28', '사무용품 23,800')).anchored).toBe(true);
  });

  it.skipIf(!ocrModelsReady())('스캔 PDF 의 바른 쪽은 읽고 뒤집힌 쪽은 실패로 알린다 (깨진 글의 금액을 넣지 않는다)', async () => {
    const env = scratchEnv('r62-flip');
    const png = readFileSync(join(RECEIPTS, 'mart.png'));
    const doc = await PDFDocument.create();
    for (const bytes of [png, await sharp(png).rotate(180).png().toBuffer()]) {
      const img = await doc.embedPng(bytes);
      doc.addPage([img.width, img.height]).drawImage(img, { x: 0, y: 0, width: img.width, height: img.height });
    }
    const path = join(env.work, '스캔영수증.pdf');
    writeFileSync(path, await doc.save());
    const r = await receiptRead({ paths: [path] }, new AbortController().signal);
    expect(r.receipts.map((x) => [x.page, x.ok])).toEqual([[1, true], [2, false]]);
    expect(r.receipts[0].fields.total?.value).toBe('23800');
    expect(r.receipts[1].error).toMatch(/^2쪽: 날짜·사업자번호·합계를 하나도 읽지 못했습니다\. 영수증이 뒤집혔거나/);
    expect(r.receipts[1].fields).toEqual({});
  }, 60_000);
});

describe('L 합계 0원·두 자리 연도 날짜', () => {
  it('합계 0원(전액 포인트)은 합계 0, 포인트 금액이 아니다 (사람이 보게 0.8 아래)', () => {
    for (const rows of [[['합계', '0'], ['포인트사용', '4,500']], ['합계 0원', '포인트사용 4,500']] as Array<Array<string | string[]>>) {
      const t = parseReceipt(L('가온카페', '2026-11-04', ...rows)).fields.total;
      expect(t?.value).toBe('0');
      expect(t!.confidence).toBeLessThan(0.8);
    }
    // 합계가 따로 있으면 그것 (0원 줄은 후보일 뿐)
    expect(parseReceipt(L('가온카페', ['면세합계', '0'], ['합계', '4,500'])).fields.total?.value).toBe('4500');
  });

  it('"26년 11월 04일" 을 2026-11-04 로', () => {
    expect(dateIn('26년 11월 04일')).toBe('2026-11-04');
    expect(dateIn('거래일시 26년 1월 5일 13:22')).toBe('2026-01-05');
    expect(dateIn('2026년 11월 4일')).toBe('2026-11-04');
  });
});
