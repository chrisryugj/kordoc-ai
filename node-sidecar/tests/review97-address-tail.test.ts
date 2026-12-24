/** 괄호 참고항목 뒤에 붙은 상세주소 — 주소 찾기 화면이 주는 기본 주소 "도로명 건물번호 (법정동, 건물 이름)" 뒤에 상세주소를 이어 적은 꼴.
 *  주소 규칙이 괄호에서 끝나 "101동 1004호" 가 외부 AI 로 나가고 가린 사본에도 남았다 (r97) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { missedAddressHits, redactMarkdown } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';

describe('괄호 참고항목 뒤 상세주소', () => {
  it('외부 AI 로 보낼 글: 동·호·층까지 가린다', () => {
    for (const [tail, secret] of [
      [' 101동 1004호', '1004호'], [' 1004호', '1004호'], [', 101동 1004호', '101동'], [' 5층 502호', '502호'],
      [' 가동 201호', '201호'], [' B01호', 'B01호'], [' 101동', '101동'], [' 1004호에 거주', '1004호'],
    ] as const) {
      const out = maskForCloud(`주소: ${BASE}${tail}`);
      expect(out, tail).not.toContain(secret);
      expect(out, tail).toContain('서울특별시 광진구');
    }
    // 괄호와 붙여 쓴 꼴, 법정동만 든 괄호, 칸 안 줄바꿈
    expect(maskForCloud('가온시 한빛로 123(중앙동) 101동 1004호 홍길동')).not.toContain('1004호');
    expect(maskForCloud(`| 주소 | ${BASE}<br>101동 1004호 |`)).not.toContain('1004호');
  });

  it('주소 뒤의 다른 글은 그대로 둔다', () => {
    for (const tail of [' 2026년 10월 1일 전입', ' 3명 거주', ' 2호선 구의역 3번 출구', ' 제3호 서식', ' 3동 주민센터']) {
      expect(maskForCloud(`${BASE}${tail}`), tail).toContain(tail.trim());
    }
    // 같은 줄에 바로 이어 적은 층은 엔진(kordoc 4.26.11)이 상세주소로 보아 가린다. 뒤 글은 남는다
    expect(maskForCloud(`${BASE} 1층 민원실`)).toBe('서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) ●● 민원실');
  });

  it('한 주소로 가려 답의 가린 꼴을 원래 값으로 되돌린다', () => {
    const src = `주소: ${BASE} 101동 1004호`;
    const r = redactMarkdown(src, { rules: ['address'] });
    expect(r.hits.length).toBe(1);
    expect(r.text.length).toBe(src.length);
    const masked = maskForCloud(src);
    expect(restoreWith(maskTable(src), masked)).toBe(src);
  });

  it('가린 사본 손질: 엔진이 괄호까지 가린 글에서도 남은 상세주소를 찾는다', () => {
    const copy = '주소: 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) 101동 1004호';
    const hits = missedAddressHits(copy);
    expect(hits.length).toBe(1);
    expect(copy.slice(hits[0].index, hits[0].index + hits[0].length)).toBe('101동 1004호');
    // 다 가린 글에서는 더 찾지 않는다
    expect(missedAddressHits('주소: 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) ●●●● ●●●●●')).toEqual([]);
    // 가린 이름표 괄호 뒤의 평범한 글
    expect(missedAddressHits('담당 (●●●) 2026년 3월')).toEqual([]);
  });
});

describe('괄호 참고항목 뒤 상세주소 (한글 문서 가리기)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('가린 사본에 동·호가 남지 않는다', async () => {
    const src = join(env.work, '주소 상세.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(`# 방문 안내\n\n신청인 주소: ${BASE} 101동 1004호\n`)));
    const r = await call('redact', { path: src, rules: ['address'] });
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).toContain('서울특별시 광진구');
    expect(back.markdown).not.toContain('자양로');
    expect(back.markdown).not.toContain('1004호');
    expect(back.markdown).not.toContain('101동');
    expect(r.residual).toBe(0);
  }, 60_000);
});
