/** 37차 영수증·지출조서: 합계 고르기·날짜·카드번호·서식 합계 줄·빈 줄·합친 줄·칸 글 표지 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseReceipt, maskCardLines, type ReceiptLine } from '../src/core/receipt/parse.js';
import { call, setupEnv } from './doc-helpers.js';
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
const L = (...rows: Array<string | string[]>): ReceiptLine[] => rows.map((r) => (Array.isArray(r) ? { text: r.join(' '), cells: r, confidence: 1 } : { text: r, cells: [r], confidence: 1 }));
const total = (lines: ReceiptLine[]) => parseReceipt(lines).fields.total!;

describe('parse', () => {
  it('F1 복합결제: 승인금액(카드 몫)이 합계금액을 이기고 0.97', () => {
    const t = total(L('가온식당', '2026-11-04 13:22', ['합계금액', '45,000'], ['현금', '15,000'], ['신용카드', '30,000'], '카드종류 국민카드', ['승인금액', '30,000']));
    expect(t.value === '45000' || t.confidence < 0.8).toBe(true);
  });
  it('현금을 더 내고 거스름돈을 받았으면 합계와 맞는 것으로 본다 (0.7 로 떨어지던 것)', () => {
    const t = total(L('가온식당', '2026-11-04 13:22', ['합계', '45,000'], ['현금', '50,000'], ['거스름돈', '5,000']));
    expect([t.value, t.confidence]).toEqual(['45000', 0.97]);
    const u = total(L('가온식당', '2026-11-04 13:22', ['합계', '45,000'], ['현금', '45,000'], ['받은금액', '50,000'], ['거스름돈', '5,000']));
    expect([u.value, u.confidence]).toEqual(['45000', 0.97]);
  });
  it('취소·반품 전표의 빼기 표시(-45,000·△12,000)는 지켜 음수로 읽는다 (지출 합계에 더해지던 것)', () => {
    expect(total(L('가온식당', '2026-11-04 13:22', '[취소]', ['합계', '-45,000'], ['신용카드', '-45,000'])).value).toBe('-45000');
    expect(total(L('가온마트', '2026-11-04', '반품 영수증', ['합계금액', '△12,000'])).value).toBe('-12000');
    // 날짜·번호 사이 줄표는 빼기가 아니다
    expect(total(L('가온식당', '2026-11-04 13:22', ['합계', '45,000'])).value).toBe('45000');
  });
  it('F1b 할인 뒤 합계가 같은 등급 둘: 앞(할인 전)을 0.88 로', () => {
    const t = total(L('가온마트', '2026-11-04', ['합계', '20,000'], ['에누리', '-2,000'], ['합계', '18,000'], ['신용카드', '18,000']));
    expect(t.value === '18000' || t.confidence < 0.8).toBe(true);
  });
  it('F6 MM/DD/YY 를 YY/MM/DD 로 읽어 2011년, 0.85', () => {
    const d = parseReceipt(L('STARBUCKS', '11/04/26 13:22', 'TOTAL 5,500')).fields.date!;
    expect(d.value === '2011-04-26' && d.confidence >= 0.8).toBe(false);
  });
  it('F7 쪼개지 않은 카드번호는 안 가림', () => {
    expect(maskCardLines(L('CARD NO 9410123456781234'))[0].text).not.toContain('9410123456781234');
  });
});

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
async function fill(name: string, md: string, rows: any[]) {
  const { markdownToHwpx, parse } = await import('kordoc');
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(md)));
  await call('receipt_template_learn', { path: p, save: true });
  const r = await call('receipt_report', { rows, output_dir: env.out });
  const out = (await parse(readFileSync(r.output_path))).markdown;
  await call('receipt_template_clear');
  return { r, out, t: out.split('\n').filter((l: string) => l.startsWith('| ') && !l.startsWith('| ---')) };
}
const rows = [
  { date: '2026-11-01', vendor: '가온25', brn: '', purpose: '사무용품', amount: '61700', payment: '카드', supply: '47000', vat: '4700' },
  { date: '2026-11-02', vendor: '가온문구', brn: '', purpose: '복사지', amount: '45100', payment: '카드' },
];
describe('서식', () => {
  it('F2 화면에 없는 공급가액·부가세가 고친 금액과 어긋난 채 서식에', async () => {
    const { t } = await fill('vat.hwpx', '# 지출조서\n\n| 연번 | 일자 | 거래처 | 공급가액 | 부가세 | 금액 |\n| --- | --- | --- | --- | --- | --- |\n| 1 |  |  |  |  |  |\n| 2 |  |  |  |  |  |\n', rows);
    expect(t[1]).toBe('| 1 | 2026. 11. 1. | 가온25 |  |  | 61,700 |');
  });
  it('F3 "총합계" 합계 줄: 지난달 조서면 줄 이름까지 지워지고 합계 없음', async () => {
    const { t } = await fill('tot.hwpx', '# 지출조서\n\n| 연번 | 사용일자 | 사용처 | 지출금액 | 비고 |\n| --- | --- | --- | --- | --- |\n| 1 | 2026. 10. 1. | 옛1 | 10,000 |  |\n| 2 | 2026. 10. 2. | 옛2 | 20,000 |  |\n| 총합계 |  |  | 30,000 |  |\n', rows);
    expect(t.at(-1)).toBe('| 총합계 |  |  | 106,800 |  |');
  });
  it('F4 빈 줄에 ". ." · "원" 이 인쇄된 서식: 머리줄 사본으로 넣고 빈 줄이 남음', async () => {
    const { t } = await fill('ph.hwpx', '# 지출조서\n\n| 연번 | 사용일자 | 사용처 | 지출금액 | 비고 |\n| --- | --- | --- | --- | --- |\n| 1 | .  . |  | 원 |  |\n| 2 | .  . |  | 원 |  |\n| 합계 |  |  | 원 |  |\n', rows);
    expect(t).toHaveLength(4);
  });
  it('F5 맨 아래 가로로 합친 빈 줄을 채울 줄로 써서 셋째 영수증 값이 빠짐', async () => {
    const { out } = await fill('ft.hwpx', '# 지출조서\n\n<table><tr><th>연번</th><th>일자</th><th>거래처</th><th>금액</th></tr><tr><td>1</td><td></td><td></td><td></td></tr><tr><td>2</td><td></td><td></td><td></td></tr><tr><td colspan="4"></td></tr></table>\n', [...rows, { ...rows[1], vendor: '한결인쇄', amount: '36000' }]);
    expect(out).toContain('한결인쇄');
  });
  it('천원 단위 금액 칸: 1,000 으로 나눠 넣고 알린다', async () => {
    const { r, t } = await fill('k.hwpx', '# 지출조서\n\n| 연번 | 일자 | 거래처 | 금액(천원) |\n| --- | --- | --- | --- |\n| 합계 |  |  |  |\n| 1 |  |  |  |\n| 2 |  |  |  |\n', rows);
    expect(t.slice(1)).toEqual(['| 합계 |  |  | 106.8 |', '| 1 | 2026. 11. 1. | 가온25 | 61.7 |', '| 2 | 2026. 11. 2. | 가온문구 | 45.1 |']);
    expect(r.warnings.join(' ')).toContain('천원 단위');
  });
  it('F8 기본 지출조서: 칸 글의 마크다운이 풀림(별표·밑줄·링크가 하이퍼링크로)', async () => {
    const { parse } = await import('kordoc');
    const r = await call('receipt_report', { rows: [{ ...rows[1], vendor: '__가온__', purpose: '[링크](http://x) 다과' }], output_dir: env.out });
    // 글자 그대로 들어간다(다시 읽은 마크다운은 밑줄을 이스케이프해 \_\_가온\_\_), 하이퍼링크 필드가 없다
    const md = (await parse(readFileSync(r.output_path))).markdown;
    expect(md).toContain('\\_\\_가온\\_\\_');
    const JSZip = (await import('jszip')).default;
    const x = await (await JSZip.loadAsync(readFileSync(r.output_path))).file('Contents/section0.xml')!.async('string');
    expect(/hyperlink/i.test(x)).toBe(false);
    expect(x).toContain('[링크](http://x)');
  });
});
