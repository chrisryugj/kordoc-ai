/** 괄호 뒤 상세주소 늘림(r97)의 과잉 가림 — 한글 문서 가리기의 사본 손질이 "●)" 뒤를 모두 주소 뒤로 보아, 이름·주민등록번호가
 *  가려진 괄호("동대표(홍●●) 101동"·"(주민등록번호 900101-●●●●●●●) 2호 서식") 뒤의 동·호까지 주소로 가렸다 (r97 2회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { missedAddressHits } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const found = (s: string) => missedAddressHits(s).map((h) => s.slice(h.index, h.index + h.length));

describe('가린 사본 손질: 주소가 아닌 가린 괄호 뒤는 건드리지 않는다', () => {
  it('이름·주민등록번호가 가려진 괄호 뒤의 동·호', () => {
    for (const s of [
      '동대표(홍●●) 101동, 부대표(이●●) 102동',
      '| 동대표(김●●) 101동 |',
      '제안자(김●●) 1004호',
      '신청인(주민등록번호 900101-●●●●●●●) 2호, 서식 제출',
      '신청인 홍●●(●●●●●●-●●●●●●●) 502호',
      '담당 (●●●) 201호',
      '● 가) 101동 1004호',
    ]) expect(found(s), s).toEqual([]);
  });

  it('엔진이 가린 주소의 괄호 뒤 상세주소는 그대로 찾는다', () => {
    expect(found('주소: 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●) 101동 1004호')).toEqual(['101동 1004호']);
    expect(found('가온시 ●●● ●●(●●●) 1004호')).toEqual(['1004호']);
    expect(found('가온시 ●●● ●● (●●● ●●●) B01호')).toEqual(['B01호']);
  });
});

describe('주소가 아닌 가린 괄호 뒤 (한글 문서 가리기)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('주민등록번호가 가려진 괄호 뒤의 글은 가린 사본에 그대로 남는다', async () => {
    const src = join(env.work, '서식 안내.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 제출 안내\n\n신청인(주민등록번호 900101-1234567) 1004호 회의실 방문, 동대표(주민등록번호 800101-1234560) 101동.\n')));
    const r = await call('redact', { path: src, rules: ['rrn', 'address'] });
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    expect(back.markdown).not.toContain('1234567');
    expect(back.markdown).toContain('1004호 회의실');
    expect(back.markdown).toContain('101동');
    expect(r.hits.find((h: { rule: string }) => h.rule === 'address')).toBeUndefined();
  }, 60_000);
});
