/** 4회차: 결재 전 점검의 앞뒤 글이 병합 칸 표에서 이웃 칸 글과 붙고 태그 조각("<td")이 남던 것.
 *  kordoc 은 병합 칸 표의 한 줄을 "<tr><td>…</td><td>…</td></tr>" 로 빈칸 없이 낸다. 앞뒤 글은 빈칸까지 낱말을 넓혀 잡아서
 *  칸 글에 빈칸이 없으면 줄 머리부터 속성이 든 태그("<td rowspan=…")의 빈칸까지가 한 낱말이 됐다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { contextOf } from '../src/core/gongmun/lint.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

// kordoc 이 내는 병합 칸 표의 한 줄
const ROW = '<tr><td>1팀</td><td>***</td><td>2026.7.2까지</td><td>비번</td><td rowspan="2">지휘팀 출동력확보<br>(2026.7.3까지)</td></tr>';
const at = (s: string) => [ROW.indexOf(s), ROW.indexOf(s) + s.length] as const;

describe('점검 앞뒤 글: 병합 칸 표의 줄은 칸 안에서만 잡는다', () => {
  it('이웃 칸 글과 붙지 않고 태그 조각이 남지 않는다', () => {
    expect(contextOf(ROW, ...at('2026.7.2'))).toBe('2026.7.2까지');
    expect(contextOf(ROW, ...at('2026.7.3'))).toBe('지휘팀 출동력확보 (2026.7.3까지)');
    expect(contextOf(ROW, ...at('출동력확보'))).toBe('지휘팀 출동력확보 (2026.7.3까지)');
    expect(contextOf(ROW, ...at('비번'))).toBe('비번');
  });

  it('문단·GFM 표 줄은 전과 같다', () => {
    const line = '자료는 2026.7.2까지 제출하여 주시기 바랍니다.';
    expect(contextOf(line, line.indexOf('2026'), line.indexOf('까지'))).toBe('자료는 2026.7.2까지 제출하여');
  });

  describe('한글 문서', () => {
    let doc: string;
    beforeAll(async () => {
      const env = setupEnv();
      doc = join(env.work, '근무표.hwpx');
      writeFileSync(doc, Buffer.from(await markdownToHwpx('# 근무 계획\n\n<table><tr><th colspan="2">구분</th><th>기한</th><th>비고</th></tr><tr><td>1팀</td><td>주간</td><td>2026.7.2까지</td><td>비번</td></tr><tr><td>2팀</td><td>야간</td><td>2026.7.3까지</td><td>당번</td></tr></table>\n')));
    });

    it('결재 전 점검: 날짜 지적의 앞뒤 글이 그 칸의 글이고 쪽을 찾는다', async () => {
      const r = await call('precheck', { path: doc });
      const dates = (r.items as Array<{ rule: string; context?: string; page?: number }>).filter((f) => f.rule === 'DATE_NO_SPACE');
      expect(dates.map((f) => f.context)).toEqual(['2026.7.2까지', '2026.7.3까지']);
      expect(dates.map((f) => f.page)).toEqual([1, 1]);
    });
  });
});
