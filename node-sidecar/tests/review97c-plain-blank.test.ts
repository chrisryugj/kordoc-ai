/** 3회차: "글만" 저장이 kordoc 출력의 글자를 꾸밈 표시로 읽어 줄이던 자리
 *  - 빈칸 줄 "______": kordoc 은 빈칸 사이의 밑줄을 이스케이프하지 않는다. "__굵게__" 로 읽어 6개가 2개로 줄었다(문단·표 칸·병합 칸 모두) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToPlain } from '../src/core/converter/plain.js';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const LITERAL = {
  '@@서명@@': '신청인: ______ (인)',
  '@@둘@@': '성명 ____ 생년월일 ____',
  '@@칸@@': '______ (서명)',
};
const MD = `@@서명@@

@@둘@@

| 구분 | 내용 |
| --- | --- |
| 확인 | @@칸@@ |

<table><tr><th colspan="2">확인란</th></tr><tr><td>확인</td><td>@@칸@@</td></tr><tr><td>인적</td><td>@@둘@@</td></tr></table>
`;

describe('"글만" 저장: 빈칸 줄의 밑줄', () => {
  let txt: string;
  beforeAll(async () => {
    const env = setupEnv();
    const doc = join(env.work, '신청서.hwpx');
    writeFileSync(doc, await literalHwpx(MD, LITERAL));
    txt = (await call('convert', { path: doc, format: 'txt', save: false })).content;
  });

  it('문단의 밑줄 수가 그대로다', () => {
    expect(txt).toContain('신청인: ______ (인)\n');
    expect(txt).toContain('성명 ____ 생년월일 ____\n');
  });

  it('표 칸·병합 칸의 밑줄 수가 그대로다', () => {
    expect(txt.match(/확인\t______ \(서명\)\n/g)).toHaveLength(2);
    expect(txt).toContain('인적\t성명 ____ 생년월일 ____\n');
  });

  it('AI 답의 "__굵게__" 는 여전히 걷는다', () => {
    expect(markdownToPlain('이것은 __중요__ 하다. ___강조___')).toBe('이것은 중요 하다. _강조_\n');
  });
});
