/** 44차 리뷰 남은 것: 우리 기관 문서 모음
 *  대표 견본은 서식이 가장 많이 든 문서로(사용자가 고른 갈래는 그대로) · 견본에 없는 서식 경고에 할 일 · 넣기는 작업자 잡 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn(), sendToken: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

/** □ 한 단계만 있는 보고서 (단계 서식을 하나만 읽는다) */
const plain = (t: string) => `# ${t}\n\n□ 시민 불편 해소 필요\n\n□ 처리 기간 단축\n\n□ 다음 달부터 적용\n`;
/** □·ㅇ·- 단계가 여럿인 보고서 */
const rich = (t: string) => `# ${t}\n\n## 추진 배경\n\n□ 시민 불편 해소 필요\n  ㅇ 관련 민원 해마다 늘어남\n    - 2025년 민원 120건\n  ㅇ 처리 기간이 김\n    - 평균 14일\n\n□ 담당 인력 부족\n  ㅇ 담당자 2명\n    - 휴가 때 공백\n\n## 추진 계획\n\n□ 추진 일정: 2026. 11.\n  ㅇ 처리 기간 단축\n    - 7일 안\n  ㅇ 인력 보강\n    - 1명 충원\n`;

describe('44차 남은 것: 우리 기관 문서 모음', () => {
  it('대표 견본은 처음 넣은 문서가 아니라 단계 서식이 가장 많이 든 문서로, 사용자가 고른 대표는 그대로 둔다', async () => {
    const d = join(env.work, 'ex'); mkdirSync(d, { recursive: true });
    const put = async (name: string, md: string) => { const f = join(d, name); writeFileSync(f, Buffer.from(await markdownToHwpx(md, { gongmun: { preset: 'report' } }))); return f; };
    const a = await put('1_글만.hwpx', plain('민원 처리 개선 보고'));
    const b = await put('2_단계.hwpx', rich('누리집 개편 결과 보고'));
    await call('org_corpus_add', { paths: [a] });
    const v = await call('org_corpus_add', { paths: [b] });
    const byName = (n: string) => v.corpus.docs.find((x: { name: string }) => x.name === n);
    const kind = byName('2_단계.hwpx').kind;
    expect(byName('1_글만.hwpx').kind).toBe(kind);
    expect(byName('2_단계.hwpx').exemplar).toBe(true);
    // 사용자가 고르면 서식이 더 든 문서를 넣어도 바꾸지 않는다
    await call('org_corpus_set', { id: byName('1_글만.hwpx').id, exemplar: true });
    const c = await put('3_단계.hwpx', rich('도서관 개관 결과 보고'));
    const w = await call('org_corpus_add', { paths: [c] });
    expect(w.corpus.docs.find((x: { name: string }) => x.name === '1_글만.hwpx').exemplar).toBe(true);
    // 고른 대표를 빼면 다시 서식이 가장 많이 든 문서로
    const x = await call('org_corpus_remove', { id: byName('1_글만.hwpx').id });
    expect(x.docs.find((q: { exemplar: boolean }) => q.exemplar).name).toBe('2_단계.hwpx');
  }, 120_000);

  it('대표 견본에 없는 서식을 가까운 서식으로 대신했으면 대표를 바꾸는 길을 덧붙인다', async () => {
    const list = await call('org_corpus_list');
    const ref = await call('org_corpus_reference', { kind: list.docs[0].kind });
    const r = await call('generate_hwpx', { markdown: '# 제목\n\n> 요약 상자\n\n| 구분 | 내용 |\n| --- | --- |\n| 가 | 나 |\n', preset: list.docs[0].kind, ...ref.apply, preview_only: true, preview_hwpx: true });
    const fallback = r.warnings.filter((w: string) => /가까운 서식으로 대신/.test(w));
    expect(fallback.length).toBeGreaterThan(0);
    expect(fallback.every((w: string) => /대표로 고르세요/.test(w))).toBe(true);
  }, 120_000);
});
