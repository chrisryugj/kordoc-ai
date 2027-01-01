/** 공문서에서 내부 식별자로 보고 뺀 글을 화면에 어떻게 알리는가 (kordoc 4.26.42 부터 경고를 준다) */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { parse } from 'kordoc';
import { setupEnv } from './doc-helpers.js';
import { generateHwpx } from '../src/core/gongmun/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const make = (line: string) => generateHwpx({ markdown: `# 인구 현황\n\n> 인구 현황을 알리고자 함\n\n## 현황\n\n- ${line}\n`, preset: 'report', preview_only: true, preview_hwpx: true });
const textOf = async (r: Awaited<ReturnType<typeof make>>) => {
  const p = await parse(Buffer.from(r.preview_hwpx_b64!, 'base64'));
  return p.success ? p.markdown : '';
};

describe('공문서에서 뺀 글 알림', () => {
  beforeAll(() => { setupEnv(); });

  it('통계표 번호를 빼면 무엇을 뺐고 어떻게 되살리는지 알린다', async () => {
    const r = await make('인구는 통계청 자료(DT_1IN1502)를 따름');
    expect(await textOf(r)).not.toContain('DT_1IN1502');
    const note = r.warnings.find((w) => w.includes('DT_1IN1502'));
    expect(note).toMatch(/그 글의 앞뒤에 ` 표시를 붙여 다시 만들거나, 만든 문서의 그 자리에 다시 넣으세요\.$/);
    expect(note).not.toMatch(/백틱|원고|[—–]/);
  });

  it('알린 대로 ` 표시를 붙이면 글이 남고 알림도 없다', async () => {
    const r = await make('인구는 통계청 자료`(DT_1IN1502)`를 따름');
    expect(await textOf(r)).toContain('(DT_1IN1502)');
    expect(r.warnings.some((w) => w.includes('DT_1IN1502'))).toBe(false);
  });

  it('본문에 쓴 장비 번호와 시행일은 빼지 않는다', async () => {
    const r = await make('장비 DT_1234 를 사고 개인정보 보호법(20260315) 개정 사항을 반영함');
    const text = await textOf(r);
    expect(text).toContain('DT_1234');
    expect(text).toContain('(20260315)');
  });
});
