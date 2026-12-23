/** 1회차 "\&" 고침(5f0d062)을 다시 본 것: "글만" 저장과 문서 찾기가 kordoc 표기를 덜 풀거나 더 풀던 자리
 *  - 원문의 "$" 는 "\$" 로 온다(문단·표 칸 모두): 안 풀어 "US\$5" 가 저장되고 "US$5" 로 찾으면 0건
 *  - 병합 칸 표(HTML)의 칸 글은 역슬래시를 겹쳐 적지 않는다: 겹친 것으로 읽어 공유 폴더 "\\서버\폴더" 의 역슬래시 하나가 빠졌다
 *  - 병합 칸 표의 칸 글을 줄 단계가 마크다운으로 다시 읽어 첫 칸 머리의 "# "·"> " 가 빠졌다
 *  - 본문에 글자로 적힌 "<table>"·"</table>"("\<table>") 을 표 태그로 읽어 그 사이 문단이 통째로 빠졌다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';
import { literalHwpx } from './review97b-literal-doc.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const LITERAL = {
  '@@달러@@': '단가는 US$5 이고 범위는 $10~$20 이다.',
  '@@여는@@': '표는 <table> 태그로 만든다.',
  '@@닫는@@': '끝은 </table> 로 닫는다.',
  '@@경로@@': '\\\\192.168.0.5\\총무과',
  '@@값@@': 'US$5',
  '@@별@@': '# 연번',
  '@@별2@@': '> 비고',
  '@@역달러@@': '\\$HOME 과 AT\\&T',
};
const MD = `@@달러@@

@@여는@@

중요한 본문 문단이다.

@@닫는@@

| 이름 | 값 |
| --- | --- |
| 변수 | @@역달러@@ |

<table><tr><th colspan="2">공유 폴더</th></tr><tr><td>@@경로@@</td><td>@@값@@</td></tr><tr><td>@@별@@</td><td>@@별2@@</td></tr><tr><td>변수</td><td>@@역달러@@</td></tr></table>
`;

describe('"글만" 저장·문서 찾기: 원문 글자 "$"·역슬래시·"<table>"', () => {
  let doc: string;
  let txt: string;
  beforeAll(async () => {
    const env = setupEnv();
    doc = join(env.work, '원문 글자 2.hwpx');
    writeFileSync(doc, await literalHwpx(MD, LITERAL));
    txt = (await call('convert', { path: doc, format: 'txt', save: false })).content;
  });

  it('"$" 앞에 역슬래시가 없다 (문단·표 칸·병합 칸)', () => {
    expect(txt).toContain('단가는 US$5 이고 범위는 $10~$20 이다.');
    expect(txt).toContain('\tUS$5\n');
    expect(txt).not.toContain('\\$1');
  });

  it('원문에 적힌 "\\$"·"\\&" 는 그대로 (문단 표 칸·병합 칸)', () => {
    expect(txt.match(/변수\t\\\$HOME 과 AT\\&T\n/g)).toHaveLength(2);
  });

  it('병합 칸 표의 칸 글: 겹친 역슬래시·칸 머리의 "# "·"> " 가 그대로', () => {
    expect(txt).toContain('\\\\192.168.0.5\\총무과\tUS$5\n');
    expect(txt).toContain('# 연번\t> 비고\n');
  });

  it('글자로 적힌 "<table>" 과 "</table>" 사이 문단이 빠지지 않는다', () => {
    expect(txt).toContain('표는 <table> 태그로 만든다.\n\n중요한 본문 문단이다.\n\n끝은 </table> 로 닫는다.');
  });

  it('문서 찾기: "US$5"·공유 폴더 경로로 찾고, 발췌에 "\\$" 가 없다', async () => {
    const usd = await call('search_files', { paths: [doc], query: 'US$5' });
    expect(usd.results[0]?.hits.length).toBeGreaterThanOrEqual(2);
    expect(usd.results[0].hits[0].excerpt).toContain('단가는 US$5 이고 범위는 $10~$20 이다.');
    const unc = await call('search_files', { paths: [doc], query: '\\\\192.168.0.5\\총무과' });
    expect(unc.results[0]?.hits).toHaveLength(1);
    // 병합 칸의 "AT\&T": "\&" 를 문단처럼 풀면 역슬래시가 빠진다 (병합 칸은 & 를 "&amp;" 로만 적는다)
    const att = await call('search_files', { paths: [doc], query: 'AT\\&T' });
    expect(att.results[0]?.hits).toHaveLength(2);
  });
});
