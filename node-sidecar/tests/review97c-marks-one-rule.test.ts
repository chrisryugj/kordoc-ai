/** 3회차: kordoc 표기 풀기를 한 벌(core/converter/marks)로 모은 것.
 *  2회차에 "글만" 저장·문서 찾기는 병합 칸 표(HTML)와 문단의 표기를 갈라 풀었지만, 받은 공문 줄·결재 전 점검의 앞뒤 글·영수증 줄은
 *  한 목록으로 훑었다:
 *  - 병합 칸의 역슬래시는 원문 글자인데 이스케이프로 읽어 "\\192.168.0.5\총무과" 의 역슬래시 하나, "AT\&T" 의 역슬래시가 빠졌다
 *  - 본문의 원문 글자 "<b>"("\<b>")·"<table>" 을 태그로 지워 "\" 만 남았다
 *  - 받은 공문 줄: 빈칸 줄 "______" 이 사라지고, 병합 칸의 "**" 가 빠졌다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { cleanLines } from '../src/core/inbox/extract.js';
import { linesFromMarkdown } from '../src/core/receipt/parse.js';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

// 한글에 보이는 글 그대로
const LITERAL = {
  '@@경로@@': '자료는 \\\\192.168.0.5\\총무과 2026.10.5까지 올려 주시기 바랍니다.',
  '@@태그@@': '굵은 글씨는 <b>2026.10.6까지</b> 로 감싸고 표는 <table> 로 만든다.',
  '@@빈칸@@': '신청인 ______ (인) AT\\&T',
  '@@별표@@': '**표시는 추정치, ***표시는 잠정치',
};
const MD = `# 계획

@@경로@@

@@태그@@

@@빈칸@@

| 구분 | 내용 |
| --- | --- |
| 경로 | @@경로@@ |
| 태그 | @@태그@@ |

<table><tr><th colspan="2">병합</th></tr><tr><td>경로</td><td>@@경로@@</td></tr><tr><td>태그</td><td>@@태그@@</td></tr><tr><td>빈칸</td><td>@@빈칸@@</td></tr><tr><td>주</td><td>@@별표@@</td></tr></table>
`;

describe('kordoc 표기 풀기: 병합 칸 표와 문단을 같은 규칙으로 가른다', () => {
  let doc: string;
  let md: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '요청.hwpx');
    const buf = await literalHwpx(MD, LITERAL);
    writeFileSync(doc, buf);
    md = (await parse(buf)).markdown;
  });

  it('받은 공문의 줄: 문단·표 칸·병합 칸 모두 문서에 적힌 글자 그대로', () => {
    const lines = cleanLines(md);
    expect(lines).toContain(LITERAL['@@경로@@']);
    expect(lines).toContain(LITERAL['@@태그@@']);
    expect(lines).toContain(LITERAL['@@빈칸@@']);
    expect(lines.filter((l) => l === `| 경로 | ${LITERAL['@@경로@@']} |`)).toHaveLength(2);
    expect(lines.filter((l) => l === `| 태그 | ${LITERAL['@@태그@@']} |`)).toHaveLength(2);
    expect(lines).toContain(`| 빈칸 | ${LITERAL['@@빈칸@@']} |`);
    expect(lines).toContain(`| 주 | ${LITERAL['@@별표@@']} |`);
  });

  it('영수증 줄(글자층 문서의 글): 병합 칸의 역슬래시가 그대로', () => {
    const lines = linesFromMarkdown(md).map((l) => l.text);
    expect(lines.filter((l) => l === `경로 ${LITERAL['@@경로@@']}`)).toHaveLength(2);
    expect(lines).toContain(`빈칸 ${LITERAL['@@빈칸@@']}`);
  });

  it('결재 전 점검: 앞뒤 글이 문서에 적힌 글자 그대로이고 쪽을 찾는다', async () => {
    const r = await call('precheck', { path: doc });
    const dates = (r.items as Array<{ rule: string; context?: string; page?: number }>).filter((f) => f.rule === 'DATE_NO_SPACE');
    expect(dates.map((f) => f.context)).toEqual([
      '\\\\192.168.0.5\\총무과 2026.10.5까지 올려',
      '글씨는 <b>2026.10.6까지</b> 로',
      '\\\\192.168.0.5\\총무과 2026.10.5까지 올려',
      '글씨는 <b>2026.10.6까지</b> 로',
      '\\\\192.168.0.5\\총무과 2026.10.5까지 올려',
      '글씨는 <b>2026.10.6까지</b> 로',
    ]);
    expect(dates.map((f) => f.page)).toEqual([1, 1, 1, 1, 1, 1]);
  });

  it('문서 찾기: 같은 글을 세 자리에서 모두 찾는다', async () => {
    const unc = await call('search_files', { paths: [doc], query: '\\\\192.168.0.5\\총무과' });
    expect(unc.results[0]?.hits).toHaveLength(3);
    const tag = await call('search_files', { paths: [doc], query: '<b>2026.10.6까지</b>' });
    expect(tag.results[0]?.hits).toHaveLength(3);
  });
});
