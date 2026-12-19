/** 66차: 결재 전 점검이 서식의 견본 글자(YYYY. MM. DD.·20XX년·010-0000-0000·(예시)·홍길동)를 짚는다 */
import { describe, expect, it, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { placeholderFindings } from '../src/core/gongmun/consistency.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const excerpts = (t: string) => placeholderFindings(t).map((f) => f.excerpt);

describe('서식 견본 글자', () => {
  it('견본 날짜·연도', () => {
    expect(excerpts('시행일: YYYY. MM. DD.\n기간: 20XX년 3월')).toEqual(['YYYY. MM. DD.', '20XX']);
    expect(excerpts('작성일 2026. 00. 00.')).toEqual(['2026. 00. 00.']);
    expect(excerpts('제출 기한: yyyy-mm-dd')).toEqual(['yyyy-mm-dd']);
  });

  it('견본 전화번호·(예시) 표시·견본 이름', () => {
    expect(excerpts('문의: 010-0000-0000, 02-000-0000')).toEqual(['010-0000-0000', '02-000-0000']);
    expect(excerpts('1. 추진 배경(예시)\n【예시】 내용')).toEqual(['(예시)', '【예시】']);
    expect(excerpts('담당자 홍길동 주무관')).toEqual(['홍길동']);
  });

  it('쓰는 법을 보인 안내(예: 홍길동·예시) YYYY)와 실제 값은 짚지 않는다', () => {
    expect(excerpts('성명(예: 홍길동)\n날짜 (예 YYYY. MM. DD.)\n예시) 20XX년')).toEqual([]);
    expect(excerpts('2026. 10. 5. 010-1234-5678 02-2000-0000 2000. 01. 02. 예시를 들면 다음과 같다. 홍길순 MYYYYM')).toEqual([]);
  });

  it('메시지는 무엇을 바꿀지까지', () => {
    const [f] = placeholderFindings('담당 홍길동');
    expect(f.rule).toBe('PLACEHOLDER');
    expect(f.message).toContain('실제 이름으로 바꾸세요');
    expect(f.line).toBe(1);
  });
});

describe('다른 지적의 발췌도 그 줄의 개인정보를 가린다', () => {
  it('표기·자리 표시 지적 줄의 전화번호·주민등록번호가 원문으로 나가지 않는다', async () => {
    const path = join(env.work, '연락처.hwpx');
    writeFileSync(path, Buffer.from(await markdownToHwpx('# 안내\n\n연락처 : 010-2345-6789\n\n담당 홍길동 900101-1234567\n')));
    const r = await call('precheck', { path });
    const json = JSON.stringify(r);
    expect(json).not.toContain('2345-6789');
    expect(json).not.toContain('1234567');
    const colon = r.items.find((f: { rule: string }) => f.rule === 'COLON_SPACE');
    expect(colon?.context).toContain('010-●●●●-6789');
    expect(colon?.page).toBe(1);
    expect(r.items.some((f: { rule: string; excerpt?: string }) => f.rule === 'PLACEHOLDER' && f.excerpt === '홍길동')).toBe(true);
  }, 30000);
});
