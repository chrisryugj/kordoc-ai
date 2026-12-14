/** 65차 리뷰: 다른 칸 이름 막이
 *  줄 끝 칸에 인쇄된 이름표("주민등록번호(법인의 경우 법인등록번호)")를 옆 칸 값이 지우고 "다시 읽어 확인함" · "성명 : (서명 또는 인)" 칸에 들어간 직위
 *  명부로 여러 장(mail_merge)·AI 칸 채우기(template_fill)·지출조서 표 밖 칸에는 그 막이가 없었다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { asksOther, isPrintedLabel } from '../src/core/fill/labels.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 가온시 서식\n\n${md}`)));
  return p;
};
/** 줄에 빈칸이 없고 "전화번호" 옆이 줄 끝 이름표인 신청서 (이름 칸 안에 적게 된 서식) */
const LAST_LABEL = '| 신청인 | 전화번호 | 주민등록번호(법인의 경우 법인등록번호) |\n| --- | --- | --- |\n| 비고 | 접수 | |\n| 성명 | | |\n';
const SIGN = '| 구분 | 내용 |\n| --- | --- |\n| 직위 | 성명 :          (서명 또는 인) |\n| 신고인 | 성명 :          (서명 또는 인) |\n';

describe('양식 채우기: 줄 끝에 인쇄된 이름표', () => {
  it('전화번호 값이 줄 끝 "주민등록번호(…)" 이름을 지우지 않고 label_cells 로 알린다', async () => {
    const p = await form('등록신청서.hwpx', LAST_LABEL);
    const r = await call('form_fill', { input_path: p, values: { 전화번호: '02-123-4567', 성명: '박누리' }, output_path: join(env.out, '등록.hwpx') });
    expect(r.label_cells).toEqual([{ key: '전화번호', label: '주민등록번호(법인의 경우 법인등록번호)' }]);
    expect(r.filled.map((f: { label: string }) => f.label)).toEqual(['성명']);
  }, 60_000);

  it('"직위" 값은 "성명 : (서명 또는 인)" 칸에 넣지 않고, 사람을 부르는 "신고인" 값은 넣는다', async () => {
    const p = await form('결정서.hwpx', SIGN);
    const r = await call('form_fill', { input_path: p, values: { 직위: '주무관', 신고인: '박누리' }, output_path: join(env.out, '결정.hwpx') });
    expect(r.label_cells).toEqual([{ key: '직위', label: '성명 : (서명 또는 인)' }]);
    expect(r.filled.map((f: { label: string }) => f.label)).toEqual(['신고인']);
  }, 60_000);

  it('이미 적힌 값은 이름표로 보지 않는다', () => {
    for (const v of ['박누리', '담당자', '대표자', '공무원', '가온시 총무과', '02-123-4567', '전화: 02-123-4567', '주소지원팀', '가온시 중앙로 1 (전화번호: )', '(전화번호: )', '년 월 일', '서울 상호저축은행']) expect(isPrintedLabel(v), v).toBe(false);
    for (const v of ['주민등록번호(법인의 경우 법인등록번호)', '직장전화 : 휴 대 폰 : E-mail :', '회사명 (전화번호: )', '직  업', '☎, 휴대폰, 팩스,']) expect(isPrintedLabel(v), v).toBe(true);
    expect(asksOther('연락처', '전화번호 :')).toBe(false);
    expect(asksOther('주소', '전화번호 :')).toBe(true);
  });
});
