/** 명부 읽기: 열 이름에 전화·팩스가 들었을 뿐인 금액·건수 열("전화 요금"·"팩스 수신 건수")의 숫자를 전화번호 모양으로 바꾸던 것.
 *  전화 요금 21,234,567 이 "02-123-4567" 로 통지서에 들어갔다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe('명부: 전화 낱말이 든 금액·건수 열', () => {
  it('전화 요금·팩스 수신 건수는 숫자 그대로, 연락처는 전화 모양으로', async () => {
    const data = join(env.work, '정산.csv');
    writeFileSync(data, '기관명,연락처,전화 요금,통신비(전화·인터넷) 금액,팩스 수신 건수\n가온동 주민센터,1012345678,21234567,123456789,1234567890\n');
    const r = await call('roster_read', { path: data });
    expect(r.rows[0].cells).toEqual(['가온동 주민센터', '010-1234-5678', '21234567', '123456789', '1234567890']);

    const form = join(env.work, '정산 통지서.hwpx');
    writeFileSync(form, Buffer.from(await markdownToHwpx('# 통신비 정산 통지서\n\n| 항목 | 내용 |\n| --- | --- |\n| 기관명 |   |\n| 연락처 |   |\n| 전화 요금 |   |\n', {})));
    const m = await call('mail_merge', { template_path: form, data_path: data, name_column: '기관명' });
    const made = await parse(readFileSync(m.outputs[0]));
    expect(made.success && made.markdown).toContain('| 전화 요금 | 21234567 |');
    expect(made.success && made.markdown).toContain('| 연락처 | 010-1234-5678 |');
  });
});
