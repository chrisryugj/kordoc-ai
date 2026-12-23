/** 3회차: 수식("$…$")을 표기 풀기가 마크다운 이스케이프로 읽던 자리.
 *  kordoc 은 수식을 LaTeX 그대로 "$" 사이에 낸다(원문의 "$" 는 늘 "\$" 라 맨 "$" 는 수식뿐이다). 그 안의 "\\"(행렬 줄 나눔)·"\{"(집합 괄호)·
 *  "\$" 는 수식 글자인데 이스케이프로 풀어, 글만 저장·메신저용 복사·문서 찾기·AI 에 주는 문서 글에서 행렬의 줄이 붙고 집합 괄호가 묶음 괄호가 됐다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { loadDoc } from '../src/core/ai/docs.js';
import { markdownToPlain } from '../src/core/converter/plain.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const MD = [
  '행렬은 다음과 같고 값은 10:00~17:00 사이에 잰다.',
  '$$\n\\begin{matrix} a & b \\\\ c & d \\end{matrix}\n$$',
  '$$\nA = \\left\\{ x \\right\\} , \\$ 5\n$$',
  '끝 문단',
].join('\n\n');
// kordoc 이 내는 수식 글 (한글 수식 → LaTeX)
const MATRIX = '$\\begin{matrix} a & b \\\\ c & d \\end{matrix}$';
const SET = '$A = \\left \\{ x \\right \\} , \\$ 5$';

describe('수식은 LaTeX 그대로 둔다', () => {
  let doc: string;
  let md: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '수식.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx(MD)));
    md = (await call('convert', { path: doc, format: 'md', save: false })).content;
  });

  it('kordoc 이 수식을 이 꼴로 낸다 (kordoc 을 올려 꼴이 바뀌면 여기서 걸린다)', () => {
    expect(md).toContain(MATRIX);
    expect(md).toContain(SET);
  });

  it('글만 저장·메신저용 복사: 수식의 "\\\\"·"\\{"·"\\$" 가 그대로이고 수식 밖 표기는 푼다', async () => {
    const txt = (await call('convert', { path: doc, format: 'txt', save: false })).content;
    for (const text of [txt, markdownToPlain(md)]) {
      expect(text).toContain(`${MATRIX}\n`);
      expect(text).toContain(`${SET}\n`);
      expect(text).toContain('값은 10:00~17:00 사이에 잰다.');
    }
  });

  it('문서 찾기: 발췌에 수식이 그대로 실린다', async () => {
    const r = await call('search_files', { paths: [doc], query: 'b \\\\ c' });
    expect(r.results[0]?.hits).toHaveLength(1);
    expect(r.results[0].hits[0].excerpt).toContain(MATRIX);
  });

  it('AI 에 주는 문서 글·조각: 수식이 그대로다', async () => {
    const d = await loadDoc(doc, new AbortController().signal);
    expect(d.text).toContain(MATRIX);
    expect(d.text).toContain(SET);
    expect(d.text).toContain('10:00~17:00');
    const passages = d.passages.map((p) => p.text).join('\n');
    expect(passages).toContain(MATRIX);
    expect(passages).toContain(SET);
  });

  it('수식이 아닌 "$" 는 전과 같다: AI 답의 금액 사이 굵게 표시를 걷는다', () => {
    expect(markdownToPlain('가격은 $10 이고 **할인가**는 $8 입니다.')).toBe('가격은 $10 이고 할인가는 $8 입니다.\n');
  });
});
