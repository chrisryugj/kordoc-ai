/** kordoc 4.26.5~ 는 원문 글자 "&lt;"·"&amp;"·"&copy;" 의 & 를 "\&" 로 낸다 (문단·GFM 표).
 *  "글만" 저장과 문서 찾기가 그 표기를 풀지 못해 "\<태그\>"·"\&copy;" 가 나오고, 문서에 있는 "&lt;태그" 를 찾지 못했다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { markdownToPlain } from '../src/core/converter/plain.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

// 한글 문서에 글자 그대로 적힌 것: "&lt;태그&gt;" · "&amp;" · "&copy;" · 줄 끝 역슬래시
const MD = `원문 \\&lt;태그\\&gt; 와 \\&copy; 는 글자다. A \\&amp; B 는 A \\&amp; B, R&D 는 그대로

폴더는 C:\\\\

| 이름 | 값 |
| --- | --- |
| 글자 | \\&lt;b\\&gt; |
`;

describe('원문 글자 "&lt;" (kordoc 의 "\\&" 표기)', () => {
  let doc: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '원문 글자.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx(MD)));
  });

  it('"글만" 저장: 역슬래시 없이 문서에 적힌 글자 그대로', async () => {
    const r = await call('convert', { path: doc, format: 'txt', save: false });
    expect(r.content).toContain('원문 &lt;태그&gt; 와 &copy; 는 글자다. A &amp; B 는 A &amp; B, R&D 는 그대로');
    expect(r.content).toContain('폴더는 C:\\\n');
    expect(r.content).toContain('글자\t&lt;b&gt;');
  });

  it('문서 찾기: 문서에 적힌 "&lt;태그" 로 찾고, 발췌에 역슬래시가 없다', async () => {
    const r = await call('search_files', { paths: [doc], query: '&lt;태그&gt;' });
    expect(r.results).toHaveLength(1);
    expect(r.results[0].hits[0].excerpt).toContain('원문 &lt;태그&gt; 와 &copy; 는 글자다');
    expect(r.results[0].hits[0].excerpt).not.toMatch(/\\[&<]/);
  });

  it('HTML 표 칸(병합 칸)은 엔티티만 푼다: 칸 글의 역슬래시는 원문 글자', () => {
    // 칸 글: "AT\&T &lt;b&gt;" (kordoc 은 HTML 칸에서 & 를 &amp; 로만 적는다)
    const html = '<table><tr><th colspan="2">구분</th></tr><tr><td>AT\\&amp;T &amp;lt;b&amp;gt;</td><td>R&amp;D</td></tr></table>';
    expect(markdownToPlain(html)).toBe('구분\nAT\\&T &lt;b&gt;\tR&D\n');
  });
});
