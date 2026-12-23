/** 4회차: 메신저용 복사·AI 답 글만 보기의 링크 규칙이 앞의 "[" 를 링크 글의 시작으로 읽던 것.
 *  kordoc 은 원문 글자 "[1](참조)" 를 "[1\](참조)" 로 낸다(링크로 읽히지 않게 "]" 를 이스케이프). 링크 글을 "]" 아닌 글자로만 보아
 *  그 "[" 부터 같은 줄 뒤쪽 진짜 링크의 "]" 까지를 링크 글로 읽고, 앞 "[" 와 뒤 링크의 "]" 를 지웠다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { markdownToPlain } from '../src/core/converter/plain.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const R = String.raw;

describe('링크 글은 앞의 "[" 를 넘어가지 않는다', () => {
  it('앞에 이스케이프된 대괄호 글이 있어도 뒤 링크만 푼다', () => {
    expect(markdownToPlain(R`[1\](참조) … [가](http://a.kr)`)).toBe('[1](참조) … 가\n');
    expect(markdownToPlain(R`근거 [1\](참조) 와 [가온시 누리집](http://a.kr) 을 본다`)).toBe('근거 [1](참조) 와 가온시 누리집 을 본다\n');
    expect(markdownToPlain(R`[붙임 1\] 과 [붙임 2\] 는 [누리집](https://a.kr/b) 에 있다`)).toBe('[붙임 1] 과 [붙임 2] 는 누리집 에 있다\n');
  });

  it('표 칸에서도 같다', () => {
    expect(markdownToPlain('| 근거 | 자리 |\n| --- | --- |\n' + R`| [1\](참조) 와 [가](http://a.kr) | [2\] |`)).toBe('근거\t자리\n[1](참조) 와 가\t[2]\n');
  });

  it('링크는 전과 같이 푼다: 여럿·이스케이프된 대괄호가 든 링크 글·짝 맞는 대괄호가 든 링크 글', () => {
    expect(markdownToPlain('[가](http://a.kr) 와 [나](http://b.kr)')).toBe('가 와 나\n');
    expect(markdownToPlain(R`[\[붙임 1\] 계획서](http://a.kr)`)).toBe('[붙임 1] 계획서\n');
    expect(markdownToPlain('[[붙임 1] 계획서](http://a.kr)')).toBe('[붙임 1] 계획서\n');
  });

  it('근거 번호와 괄호 글은 전과 같이 링크가 아니다', () => {
    expect(markdownToPlain('[1](3.5%) 와 [붙임 1](참조), [2](2024.12.31.)')).toBe('[1](3.5%) 와 [붙임 1](참조), [2](2024.12.31.)\n');
  });

  describe('한글 문서', () => {
    let md: string;
    beforeAll(async () => {
      const env = setupEnv();
      const doc = join(env.work, '근거.hwpx');
      writeFileSync(doc, Buffer.from(await markdownToHwpx(R`근거 \[1\]\(참조\) 는 누리집 [가온시](http://a.kr) 에 있다.`)));
      md = (await call('convert', { path: doc, format: 'md', save: false })).content;
    });

    it('kordoc 이 이 꼴로 낸다 (kordoc 을 올려 꼴이 바뀌면 여기서 걸린다)', () => {
      expect(md).toContain(R`근거 [1\](참조) 는 누리집 [가온시](http://a.kr) 에 있다.`);
    });

    it('메신저용 복사: 대괄호가 남고 링크는 글만 남는다', () => {
      expect(markdownToPlain(md)).toBe('근거 [1](참조) 는 누리집 가온시 에 있다.\n');
    });
  });
});
