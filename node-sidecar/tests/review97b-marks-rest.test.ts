/** kordoc 표기("\&"·"\<"·"\$", 병합 칸 표의 엔티티)를 못 풀던 나머지 자리 (1회차는 "글만" 저장·문서 찾기만 고쳤다)
 *  - 결재 전 점검·표기법 검사의 앞뒤 글: "R\&amp;D"(문단·표 칸)·"R&amp;amp;D"(병합 칸)로 보이고 그 글로는 쪽을 찾지 못했다
 *  - AI 에 주는 문서 글·근거 발췌: "\<A안>"·"\&lt;붙임\&gt;"
 *  - 받은 공문의 요청 줄: "US\$5"·"\&lt;붙임\&gt;", 병합 칸의 "R&amp;D"
 *  - 영수증 줄: "\<A안>" 이 태그로 지워져 "\" 만 남고, "US\$5" */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { unescapeMd } from '../src/core/ai/docs.js';
import { cleanLines } from '../src/core/inbox/extract.js';
import { linesFromMarkdown } from '../src/core/receipt/parse.js';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

// 한글에 보이는 글 그대로
const LITERAL = {
  '@@가@@': '1. <A안> 은 A &amp; B 사업으로 US$5 를 2026.10.5까지 낸다.',
  '@@나@@': '2. &lt;붙임&gt; 자료는 2026.10.6까지 제출하여 주시기 바랍니다.',
  '@@다@@': '&lt;B안&gt; 은 2026.10.7까지 R&amp;D 과제',
  '@@라@@': 'C&D 상사는 2026.10.8까지 <회신>',
};
const MD = '# 계획\n\n@@가@@\n\n@@나@@\n\n| 구분 | 내용 |\n| --- | --- |\n| 기한 | @@다@@ |\n\n<table><tr><th colspan="2">병합</th></tr><tr><td>기한</td><td>@@다@@</td></tr><tr><td>업체</td><td>@@라@@</td></tr></table>\n';

describe('kordoc 표기를 푸는 나머지 자리', () => {
  let doc: string;
  let md: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '점검.hwpx');
    const buf = await literalHwpx(MD, LITERAL);
    writeFileSync(doc, buf);
    md = (await parse(buf)).markdown;
  });

  it('결재 전 점검: 앞뒤 글이 문서에 적힌 글자 그대로이고 쪽을 찾는다', async () => {
    const r = await call('precheck', { path: doc });
    const dates = (r.items as Array<{ rule: string; context?: string; page?: number }>).filter((f) => f.rule === 'DATE_NO_SPACE');
    expect(dates.map((f) => f.context)).toEqual([
      '를 2026.10.5까지 낸다.',
      '자료는 2026.10.6까지 제출하여',
      '은 2026.10.7까지 R&amp;D',
      '은 2026.10.7까지 R&amp;D',
      '상사는 2026.10.8까지 <회신>',
    ]);
    expect(dates.map((f) => f.page)).toEqual([1, 1, 1, 1, 1]);
  });

  it('AI 에 주는 문서 글: 문단의 "\\<"·"\\&" 를 푼다', () => {
    const text = unescapeMd(md);
    expect(text).toContain('1. <A안> 은 A &amp; B 사업으로 US$5 를 2026.10.5까지 낸다.');
    expect(text).toContain('2. &lt;붙임&gt; 자료는 2026.10.6까지');
  });

  it('받은 공문의 줄: 문단·표 칸·병합 칸 모두 문서에 적힌 글자 그대로', () => {
    const lines = cleanLines(md);
    expect(lines).toContain('1. <A안> 은 A &amp; B 사업으로 US$5 를 2026.10.5까지 낸다.');
    expect(lines).toContain('2. &lt;붙임&gt; 자료는 2026.10.6까지 제출하여 주시기 바랍니다.');
    expect(lines.filter((l) => l === '| 기한 | &lt;B안&gt; 은 2026.10.7까지 R&amp;D 과제 |')).toHaveLength(2);
    expect(lines).toContain('| 업체 | C&D 상사는 2026.10.8까지 <회신> |');
  });

  it('영수증 줄(글자층 문서의 글): 같은 글', () => {
    const lines = linesFromMarkdown(md).map((l) => l.text);
    expect(lines).toContain('1. <A안> 은 A &amp; B 사업으로 US$5 를 2026.10.5까지 낸다.');
    expect(lines.filter((l) => l === '기한 &lt;B안&gt; 은 2026.10.7까지 R&amp;D 과제')).toHaveLength(2);
    expect(lines).toContain('업체 C&D 상사는 2026.10.8까지 <회신>');
  });
});
