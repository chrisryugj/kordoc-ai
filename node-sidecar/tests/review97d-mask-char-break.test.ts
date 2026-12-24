/** 칸 안 줄바꿈 뒤 상세주소(r97 3회차)와 가림 글자 — 가림 글자를 한글 한 글자("모"·"공")로 바꾸면 엔진이 가린 주소("광진구 모모모 모모모")를
 *  가린 주소로 알아보지 못해, 둘째 줄의 동·호("자양로 117,⏎102동 1005호")가 한글 가린 사본에 남고 남은 곳 0 으로 알렸다.
 *  (영문·숫자 가림 글자는 엔진이 받지 않는다) (r97 4회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse, redactMarkdown } from 'kordoc';
import { missedAddressHits } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const ROW = '| 김가온 | 서울특별시 광진구 자양로 117,<br>102동 1005호<br>(자양동, 광진아파트) | 세대원 |';

describe('가림 글자를 바꿔도 줄바꿈 뒤 상세주소를 찾는다', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it.each(['●', '*', '■', 'ㅁ', '모', '공'])('가림 글자 %s', (mc) => {
    const copy = redactMarkdown(ROW, { rules: ['address'], maskChar: mc }).text;
    // 둘째 줄의 동·호는 엔진(kordoc 4.26.11)이 가리고, 셋째 줄의 괄호 참고항목은 우리가 마저 찾는다
    expect(copy).not.toContain('102동 1005호');
    expect(missedAddressHits(copy, mc).map((h) => [copy.slice(h.index, h.index + h.length), h.tail ?? false])).toEqual([['(자양동, 광진아파트)', true]]);
    // 첫 줄만 가려진 글(4.26.10 까지의 사본)에서는 동·호부터
    const old = `| 김가온 | 서울특별시 광진구 ${mc.repeat(3)} ${mc.repeat(3)},<br>102동 1005호<br>(자양동, 광진아파트) | 세대원 |`;
    expect(missedAddressHits(old, mc).map((h) => [old.slice(h.index, h.index + h.length), h.tail ?? false])).toEqual([['102동 1005호<br>(자양동, 광진아파트)', true]]);
  });

  it('주소가 아닌 글 뒤의 줄은 건드리지 않는다', () => {
    for (const s of ['| 담당 | 서울특별시 광진구 모범 부서,<br>102동 1005호 |', '| 동대표 | 홍모모<br>101동 |', '| 장소 | 서울특별시 광진구 모모모 모모모<br>3층 대회의실 |'])
      expect(missedAddressHits(s, '모').map((h) => s.slice(h.index, h.index + h.length)), s).toEqual([]);
  });

  it('한글 문서: 한글 가림 글자로도 둘째 줄이 남지 않는다', async () => {
    const src = join(env.work, '입주자 명부.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(['# 입주자 명부', '', '| 성명 | 주소 | 비고 |', '| --- | --- | --- |', ROW].join('\n'))));
    const r = await call('redact', { path: src, rules: ['address'], mask_char: '모' });
    expect([r.total, r.residual]).toEqual([1, 0]);
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    for (const s of ['자양로', '102동', '1005호', '광진아파트']) expect(back.markdown, s).not.toContain(s);
  }, 60_000);
});
