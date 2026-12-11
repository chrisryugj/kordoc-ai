import { expect, it } from 'vitest';
import { recipientFindings } from '../src/core/gongmun/consistency.js';
import { receiptReport } from '../src/core/receipt/report.js';

it('기안문 수신란이 비었을 때만 확인을 요청한다', () => {
  const sample = (name: string) => '가온시\n\n수신 ' + name + '\n\n(경유)\n\n제목 참가 계획 제출';
  expect(recipientFindings(sample(''))[0].rule).toBe('RECIPIENT_EMPTY');
  expect(recipientFindings(sample('내부결재'))).toEqual([]);
  expect(recipientFindings(sample('가온도지사'))).toEqual([]);
  expect(recipientFindings('보고서\n수신\n연락처')).toEqual([]);
});

it('중복 의심 전표와 적요 누락을 알리되 두 번 결제한 금액도 임의로 빼지 않는다', async () => {
  const row = { date: '2026-10-20', vendor: '마트', brn: '', purpose: '용지', amount: '23,800', payment: '카드' };
  const report = (rows: typeof row[]) => receiptReport({ rows, save: false, template: false }, new AbortController().signal);
  const r = await report([row, { ...row, amount: '23800' }, { ...row, amount: '30000', purpose: '' }]);
  expect(r.total).toBe(77600);
  expect(r.warnings.join(' ')).toMatch(/중복/);
  expect(r.warnings.join(' ')).toMatch(/3번.*적요/);
  expect((await report([{ ...row, approval: '1' }, { ...row, approval: '2' }] as typeof row[])).warnings).toEqual([]);
});
