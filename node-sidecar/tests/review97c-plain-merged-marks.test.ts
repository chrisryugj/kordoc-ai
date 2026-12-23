/** 3회차: "글만" 저장이 병합 칸 표(HTML)의 칸 글을 마크다운으로 읽던 자리.
 *  병합 칸 표의 칸 글은 원문 글자 그대로다(표기는 엔티티와 "\$" 뿐). 문단처럼 "**"·"__"·"~~"·"`" 를 꾸밈 표시로 걷어
 *  통계표 주석의 별표, 파일 이름의 밑줄, 물결 둘, 낮은 따옴표가 빠졌다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToPlain } from '../src/core/converter/plain.js';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const LITERAL = {
  '@@주석@@': '**표시는 추정치, ***표시는 잠정치',
  '@@파일@@': '__init__.py 와 __main__.py',
  '@@물결@@': '09:00~~12:00, 13:00~~18:00',
  '@@따옴@@': '`가`는 낮은 따옴표, `나`도 같다',
};
const MD = `<table><tr><th colspan="2">통계</th></tr><tr><td>주</td><td>@@주석@@</td></tr><tr><td>파일</td><td>@@파일@@</td></tr><tr><td>시간</td><td>@@물결@@</td></tr><tr><td>부호</td><td>@@따옴@@</td></tr><tr><td>안쪽</td><td><table><tr><td>주</td><td>@@주석@@</td></tr></table></td></tr></table>

| 구분 | 내용 |
| --- | --- |
| 주 | @@주석@@ |
| 파일 | @@파일@@ |
`;

describe('"글만" 저장: 병합 칸 표의 칸 글은 꾸밈 표시가 아니다', () => {
  let txt: string;
  let copied: string;
  beforeAll(async () => {
    const env = setupEnv();
    const doc = join(env.work, '통계표.hwpx');
    writeFileSync(doc, await literalHwpx(MD, LITERAL));
    txt = (await call('convert', { path: doc, format: 'txt', save: false })).content;
    copied = markdownToPlain((await call('convert', { path: doc, format: 'md', save: false })).content);
  });

  it('글만 저장: 밑줄·물결·낮은 따옴표가 그대로다', () => {
    expect(txt).toContain('파일\t__init__.py 와 __main__.py\n');
    expect(txt).toContain('시간\t09:00~~12:00, 13:00~~18:00\n');
    expect(txt).toContain('부호\t`가`는 낮은 따옴표, `나`도 같다\n');
    expect(txt.match(/^파일\t__init__\.py 와 __main__\.py$/gm)).toHaveLength(2);
  });

  it('메신저용 복사: 별표까지 그대로이고(칸 안의 표도) 병합 칸이 없는 표의 같은 글과 결과가 같다', () => {
    expect(copied).toContain('시간\t09:00~~12:00, 13:00~~18:00\n');
    expect(copied).toContain('부호\t`가`는 낮은 따옴표, `나`도 같다\n');
    expect(copied).toContain('안쪽\t주 **표시는 추정치, ***표시는 잠정치\n');
    expect(copied.match(/^주\t\*\*표시는 추정치, \*\*\*표시는 잠정치$/gm)).toHaveLength(2);
    expect(copied.match(/^파일\t__init__\.py 와 __main__\.py$/gm)).toHaveLength(2);
  });
});
