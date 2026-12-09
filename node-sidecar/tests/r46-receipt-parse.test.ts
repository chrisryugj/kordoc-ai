/** 46차: 영수증 규칙 추출(parse.ts). 기준은 기존 시험과 같다: 값이 맞거나, 틀리면 믿음이 0.8 아래(화면이 노랗게) */
import { describe, it, expect } from 'vitest';
import { parseReceipt, type ReceiptLine } from '../src/core/receipt/parse.js';

const L = (...rows: Array<string | string[]>): ReceiptLine[] => rows.map((r) => (Array.isArray(r) ? { text: r.join(' '), cells: r, confidence: 1 } : { text: r, cells: [r], confidence: 1 }));
const okOrLow = (v: { value: string; confidence: number } | undefined, want: string) => (v ? v.value === want || v.confidence < 0.8 : true);

describe('가게 이름: "가맹점" 으로 시작하는 다른 이름표', () => {
  it('R46-R3a 카드 전표의 "가맹점번호" 줄이 "가맹점명" 줄보다 앞이면 가게 이름이 "번호 00123456" (믿음 0.92)', () => {
    const v = parseReceipt(L('신용카드 매출전표', '카드종류 신한카드', '거래일시 2026/11/04 13:22', ['가맹점번호', '00123456'], ['가맹점명', '가온문구'], ['합계', '18,000'])).fields.vendor;
    expect(v).toMatchObject({ value: expect.any(String) });
    expect(okOrLow(v, '가온문구'), JSON.stringify(v)).toBe(true);
  });
  it('R46-R3b "가맹점주소" 줄(번지 없는 주소)이 가게 이름 "주소 서울특별시 광진구" (믿음 0.92)', () => {
    const v = parseReceipt(L('가맹점주소 서울특별시 광진구', '가맹점명 가온문구', '2026-11-04', '합계 18,000')).fields.vendor;
    expect(okOrLow(v, '가온문구'), JSON.stringify(v)).toBe(true);
  });
});

describe('대표자: "대표번호"·"대표전화"', () => {
  it('R46-R4 "대표번호 1588-1234" 가 대표자 "번호", "대표전화" 가 "전화" (서식의 대표자 칸에 들어간다)', () => {
    const a = parseReceipt(L('가온마트', '대표번호 1588-1234', '대표자 김가온', '2026-11-04', '합계 18,000')).fields.owner;
    const b = parseReceipt(L('가온마트', '대표전화 02-123-4567', '2026-11-04', '합계 18,000')).fields.owner;
    expect(okOrLow(a, '김가온'), JSON.stringify(a)).toBe(true);
    expect(b === undefined || b.confidence < 0.8, JSON.stringify(b)).toBe(true);
  });
});

describe('날짜: 날짜 이름표 "일시" 가 "일시불" 에도 걸린다', () => {
  it('R46-R5 카드 전표 "할부 일시불" 다음 줄의 날짜(교환 기한)가 맨 위 거래 날짜를 이긴다 (믿음 0.85)', () => {
    const d = parseReceipt(L('가온문구', '2026-11-04 13:22', '할부 일시불', '2026-11-11 까지 교환가능', '합계 18,000')).fields.date;
    expect(okOrLow(d, '2026-11-04'), JSON.stringify(d)).toBe(true);
  });
});

describe('합계: 같은 등급 후보가 둘이고 하나가 다른 것 + 부가세', () => {
  it('R46-R6 "판매금액 16,364 · 부가세 1,636 · 합계 18,000" 에서 16,364 를 합계로 (믿음 0.88). 판매금액 + 부가세 = 합계라 증거가 있다', () => {
    const t = parseReceipt(L('가온문구', '2026-11-04', ['판매금액', '16,364'], ['부가세', '1,636'], ['합계', '18,000'])).fields.total;
    expect(okOrLow(t, '18000'), JSON.stringify(t)).toBe(true);
  });
});

describe('결제 수단 금액: "현금영수증 …" 줄의 번호를 낸 금액으로', () => {
  it('R46-R7 현금영수증 승인번호·식별번호가 낸 금액에 들어가 맞게 읽은 합계를 0.7 로 낮춘다 (괜한 노란 칸)', () => {
    const a = parseReceipt(L('가온마트', '2026-11-04', ['합계', '18,000'], ['현금', '18,000'], '현금영수증 승인번호 123456789')).fields.total!;
    const b = parseReceipt(L('가온마트', '2026-11-04', ['합계', '18,000'], ['현금', '20,000'], ['거스름돈', '2,000'], '현금영수증(소득공제) 010****1234')).fields.total!;
    expect([a.value, b.value]).toEqual(['18000', '18000']);
    expect([a.confidence, b.confidence]).toEqual([0.97, 0.97]);
  });
});

describe('날짜: 오늘보다 뒤인 날짜', () => {
  it('R46-R10 영수증 날짜가 오늘보다 뒤(연도·일을 잘못 읽음)인데 믿음 0.85 로 받는다 (노란 칸이 아님)', () => {
    const d = new Date(Date.now() + 20 * 86_400_000);
    const ymd = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    const got = parseReceipt(L('가온문구', `거래일시 ${ymd} 13:22`, '합계 18,000')).fields.date!;
    expect(got.value).toBe(ymd);
    // 아직 오지 않은 날의 영수증은 있을 수 없다: 사람이 보게 0.8 아래여야 한다
    expect(got.confidence).toBeLessThan(0.8);
  });
});
