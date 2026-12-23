/** 전각 숫자(０-９)로 쓴 주소 — 번호 규칙은 전각을 보게 되었지만(r97 1회차) 우리 주소 규칙(도로명·지번 + 동·호, 괄호 참고항목,
 *  괄호 뒤 상세주소)은 반각 숫자만 보아 "가온시 한빛로 １２３, １０１동 １００４호" 가 외부 AI 로 통째로 나가고 가린 사본에도 남았다 (r97 2회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { missedAddressHits, redactMarkdown } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 반각 숫자를 전각으로, dash 면 숫자 사이 줄표도 */
const wide = (s: string, dash = false) => s.replace(/[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0)).replace(dash ? /(?<=[０-９])-(?=[０-９])/g : /$^/g, '－');
const half = (s: string) => s.replace(/[０-９－]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0));

const SAMPLES = [
  '주소: 가온시 한빛로 123, 101동 1004호',
  '가온시 중앙동 123-4 에 거주',
  '가온시 중앙동 산 12-3',
  '서울특별시 광진구 자양로 117 (자양동, 광진아파트) 101동 1004호',
  '대전광역시 유성구 가정로 218 (봉산동 839) / 누리집',
  '| 주소 | 가온시 한빛로<br>123 101호 |',
  '서울특별시 서초구 서초대로46길 60, 101동 201호(서초동, 서초아파트)',
  // 주소가 아닌 글
  '2026년도 추가 3명, 광진구 평가 2회, 필요시 추가로 10일',
  '서울특별시 광진구 자양로 117 (자양동, 광진아파트) 2호 서식',
];

describe('전각 숫자로 쓴 주소 (외부 AI 로 보낼 글)', () => {
  it('반각으로 쓴 같은 글과 같은 자리를 가린다', () => {
    for (const s of SAMPLES) {
      for (const dash of [false, true]) {
        const w = wide(s, dash);
        const out = maskForCloud(w);
        expect(half(out), w).toBe(maskForCloud(s));
        // 가리지 않은 글자는 원래 글자 그대로
        expect(out.length, w).toBe(w.length);
        for (let i = 0; i < w.length; i++) if (out[i] !== '●') expect(out[i], `${w} @${i}`).toBe(w[i]);
      }
    }
    expect(maskForCloud(wide(SAMPLES[0]))).not.toContain('１００４호');
    expect(maskForCloud(wide(SAMPLES[1], true))).not.toContain('１２３');
  });

  it('한 주소 = 한 걸림, 답의 가린 꼴을 원래 값으로 되돌린다', () => {
    const src = wide(SAMPLES[3]);
    const r = redactMarkdown(src, { rules: ['address'] });
    expect(r.hits.length).toBe(1);
    expect(r.text.length).toBe(src.length);
    expect(restoreWith(maskTable(src), maskForCloud(src))).toBe(src);
  });

  it('전각 빈칸으로 띄운 주소: 빈칸은 원래 글자 그대로', () => {
    const src = '가온시　한빛로　１２３　１０１호';
    const out = maskForCloud(src);
    expect(out).not.toContain('１２３');
    expect(out.replace(/●/g, '')).toBe('가온시　　　');
  });
});

describe('전각 숫자로 쓴 주소 (한글 문서 가리기)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('사본 손질이 엔진이 놓친 전각 주소를 찾는다', () => {
    const text = wide(SAMPLES[0]);
    expect(missedAddressHits(text).map((h) => text.slice(h.index, h.index + h.length))).toEqual([wide('한빛로 123, 101동 1004호')]);
    const copy = `주소: 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) ${wide('101동 1004호')}`;
    expect(missedAddressHits(copy).map((h) => copy.slice(h.index, h.index + h.length))).toEqual([wide('101동 1004호')]);
  });

  it('가린 사본에 전각 주소가 남지 않는다', async () => {
    const src = join(env.work, '전각 주소.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(`# 방문 안내\n\n신청인 주소: ${wide('가온시 한빛로 123, 101동 1004호')}\n\n대리인 주소: ${wide(SAMPLES[3])}\n`)));
    const r = await call('redact', { path: src, rules: ['address'] });
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    for (const secret of ['한빛로', '１００４호', '１０１동', '자양로']) expect(back.markdown, secret).not.toContain(secret);
    expect(r.total).toBe(2);
    expect(r.residual).toBe(0);
  }, 60_000);
});
