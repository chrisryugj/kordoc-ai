/** 42차 리뷰: 결재 전 점검·쪽 맞춤 다듬기 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';
import { findPage } from '../src/core/gongmun/pages.js';
import { fitBytes, scanBytes } from '../src/core/page-fit/index.js';
import { topParas } from '../src/core/page-fit/hwpx.js';

describe('42차: 결재 전 점검', () => {
  it('표기법 위반이 많아 kordoc 검사 출력이 64KB 를 넘어도 점검한다 (파이프에서 잘려 점검 전체가 실패하던 것)', async () => {
    const env = setupEnv();
    const rows = Array.from({ length: 400 }, (_, i) => `| ${i + 1} | 총무과 | 2026.${(i % 12) + 1}.${(i % 28) + 1}. | 참석 |`);
    const p = join(env.work, '명단_400.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx(['# 명단', '', '| 연번 | 부서 | 일자 | 비고 |', '| --- | --- | --- | --- |', ...rows].join('\n'))));
    const r = await call('precheck', { path: p });
    expect(r.checked).toContain('표기법');
    expect(r.items.length).toBeGreaterThan(100);
  }, 180_000);
  it('같은 글의 지적이 여럿이면 문서 차례대로 그 글이 나오는 쪽을 하나씩 짚는다 (둘 다 1쪽이라 하던 것)', () => {
    // 쪽 글은 띄어쓰기를 뺀 꼴(pageTexts)
    const pages = ['머리 신청 기간 2026. 1. 5. - 1. 9. 꼬리', '둘째 쪽 신청 기간 2026. 1. 5. - 1. 9. 끝'].map((t) => t.replace(/\s+/g, ''));
    expect([0, 1].map((n) => findPage(pages, '신청 기간 2026. 1. 5. - 1. 9.', n))).toEqual([1, 2]);
    expect(findPage(pages, '신청 기간 2026. 1. 5. - 1. 9.', 5)).toBe(2);
  });

  it('줄여 쓴 앞뒤 글("…")과 떨어진 표 칸(줄 이름·합계)의 지적도 쪽을 찾는다', () => {
    const pages = ['첫 쪽 머리 글', '사업비 표 구분 국비 시비 계 소계 100 200 350 그 아래 문단 신청서를 제출하여 주시기 바랍니다'].map((t) => t.replace(/\s+/g, ''));
    expect(findPage(pages, '…아래 문단 신청서를 제출하여 주시기…')).toBe(2);
    expect(findPage(pages, '소계 · 350')).toBe(2);
  });
});

describe('42차: 쪽 맞춤 다듬기', () => {
  // 쪽 수는 같은데 표가 다른 쪽에서 시작하는 문서: 미리보기와 다른 "표가 4~5쪽에 걸친다" 지적을 냈다
  it.skipIf(!hasCorpus('rhwp/hwpx/pr-1674.hwpx'))('두 조판의 쪽 수가 같아도 최상위 문단 시작 쪽이 다르면 쪽 계산을 믿지 않는다', async () => {
    const r = await scanBytes(new Uint8Array(readFileSync(corpus('rhwp/hwpx/pr-1674.hwpx'))));
    expect(r.unsure).toBeTruthy();
    expect(r.findings).toEqual([]);
  }, 300_000);

  it('넘친 줄을 하나도 못 당겨 사본이 없으면 "다시 하기"(more)를 내지 않는다 (원본을 다시 해도 같은 결과)', async () => {
    const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';
    const make = async (n: number, blocks: number) => {
      const zip = await JSZip.loadAsync(await markdownToHwpx(['# 시험 문서', '', ...Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`)].join('\n\n')));
      const head = await zip.file('Contents/header.xml')!.async('string');
      // 고정 줄 간격·문단 위아래 간격 0: 줄 간격을 줄여 당길 수 없는 문서
      zip.file('Contents/header.xml', head.replace(/<hh:lineSpacing type="PERCENT" value="(\d+)"/g, '<hh:lineSpacing type="FIXED" value="1600"').replace(/(<hc:(?:prev|next)\b[^>]*\svalue=")\d+"/g, '$10"'));
      const sec = await zip.file('Contents/section0.xml')!.async('string');
      const ps = topParas(sec);
      const content = sec.slice(ps[1].start, ps[ps.length - 1].end) + sec.slice(ps[ps.length - 1].start, ps[ps.length - 1].end);
      const copy = content.replace(/^<hp:p\b/, '<hp:p pageBreak="1"').replace(/<hp:p pageBreak="1"([^>]*?)\spageBreak="0"/, '<hp:p pageBreak="1"$1');
      zip.file('Contents/section0.xml', sec.slice(0, ps[ps.length - 1].end) + Array.from({ length: blocks - 1 }, () => copy).join('') + sec.slice(ps[ps.length - 1].end));
      return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    };
    let n = 30;
    for (; n < 80; n++) if ((await scanBytes(await make(n, 1))).findings.some((f) => f.kind === 'spill')) break;
    const b = await make(n, 7);
    expect((await scanBytes(b)).findings.filter((f) => f.kind === 'spill').length).toBeGreaterThanOrEqual(6);
    const r = await fitBytes(b);
    expect(r.bytes).toBeUndefined();
    expect(r.result.more).toBeUndefined();
    expect(r.result.notes.join(' ')).not.toMatch(/다듬은 사본에서/);
  }, 300_000);
});
