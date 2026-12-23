/** 4회차: 문서 찾기가 글 파일(.txt·.csv)의 글자를 kordoc 표기로 읽어 풀던 것.
 *  글 파일은 kordoc 을 거치지 않고 적힌 그대로 온다. 문서 글처럼 풀어 "\\서버\총무과" 가 "\서버\총무과", "C:\_work" 가 "C:_work",
 *  "&amp;" 가 "&" 가 되어, 파일에 적힌 글자로 찾으면 0건이고 발췌도 파일과 달랐다 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const R = String.raw;
const LINES = [R`자료는 \\서버\총무과 에 올린다.`, R`작업 폴더는 C:\_work\(최종) 이다.`, R`웹 글의 A &amp; B 는 그대로 둔다.`, R`시간은 10:00\~17:00 로 적혀 있다.`];

describe('문서 찾기: 글 파일은 적힌 글자 그대로 찾는다', () => {
  let txt: string;
  let csv: string;
  let md: string;
  beforeAll(() => {
    const env = setupEnv();
    txt = join(env.work, '메모.txt');
    csv = join(env.work, '목록.csv');
    md = join(env.work, '안내.md');
    writeFileSync(txt, LINES.join('\n'));
    writeFileSync(csv, `구분,내용\n${LINES.map((l, i) => `${i + 1},${l}`).join('\n')}\n`);
    writeFileSync(md, LINES.join('\n\n'));
  });

  const find = async (path: string, query: string) => ((await call('search_files', { paths: [path], query })).results[0]?.hits ?? []) as Array<{ excerpt: string }>;

  it.each([[R`\\서버\총무과`, LINES[0]], [R`C:\_work\(최종)`, LINES[1]], ['&amp;', LINES[2]], [R`10:00\~17:00`, LINES[3]]])('.txt·.csv: %s', async (query, line) => {
    for (const path of [txt, csv]) {
      const hits = await find(path, query);
      expect(hits).toHaveLength(1);
      expect(hits[0].excerpt).toContain(line);
    }
  });

  it('.txt·.csv: 풀린 꼴로는 찾지 않는다 (파일에 없는 글자다)', async () => {
    expect(await find(txt, 'A & B')).toHaveLength(0);
    expect(await find(csv, '10:00~17:00')).toHaveLength(0);
  });

  it('.md 는 마크다운이라 전과 같이 표기를 풀고 찾는다', async () => {
    expect(await find(md, '10:00~17:00')).toHaveLength(1);
  });
});
