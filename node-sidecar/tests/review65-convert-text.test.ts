/** 65차: 글 파일(.txt·.md)을 구조 자료(JSON)로 바꾸면 글이 하나도 없는 파일이 "완료"로 나왔고, CSV·TXT 의 웹 페이지 변환은 표와 줄이 무너졌다 */

import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { textBlocks } from '../src/core/converter/text-blocks.js';
import { call, setupEnv } from './doc-helpers.js';
import { budget } from './cpu-time.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let work: string;
beforeAll(() => { work = setupEnv().work; });
const file = (name: string, text: string) => { const p = join(work, name); writeFileSync(p, text); return p; };
const body = (html: string) => html.slice(html.indexOf('<body'));

const MEMO = '# 3층 회의실\n1. 첫째\n\n  총무과 가\n재무과 나\n*중요* 5 * 3\n';
const MD = '# 계획\n\n첫 문단\n이어진 줄\n\n- 하나\n- 둘\n\n| 부서 | 금액 |\n| :--- | ---: |\n| 총무과 | 1,200 |\n| 재무\\|과 | |\n\n```\n# 코드\n| 표 | 아님 |\n```\n\n## 끝 ##\n마지막';

describe('글 파일을 구조 자료(JSON)로', () => {
  it('TXT 는 줄마다 한 문단, 기호는 그대로', async () => {
    const r = await call('convert_batch', { paths: [file('memo.txt', MEMO)], format: 'json' });
    const json = JSON.parse(readFileSync(r.results[0].output_path, 'utf8'));
    expect(json.blocks).toEqual(['# 3층 회의실', '1. 첫째', '  총무과 가', '재무과 나', '*중요* 5 * 3'].map((text) => ({ type: 'paragraph', text })));
  });

  it('MD 는 제목·문단·목록 줄·표를 나눈다', async () => {
    const json = JSON.parse((await call('convert', { path: file('plan.md', MD), format: 'json', save: false })).content);
    expect(json.blocks.map((b: { type: string; text?: string; level?: number }) => [b.type, b.level, b.text])).toEqual([
      ['heading', 1, '계획'], ['paragraph', undefined, '첫 문단\n이어진 줄'], ['paragraph', undefined, '- 하나'], ['paragraph', undefined, '- 둘'],
      ['table', undefined, undefined], ['paragraph', undefined, '# 코드\n| 표 | 아님 |'], ['heading', 2, '끝'], ['paragraph', undefined, '마지막'],
    ]);
    expect(json.blocks[4].table).toMatchObject({ rows: 3, cols: 2, hasHeader: true });
    expect(json.blocks[4].table.cells.map((row: Array<{ text: string }>) => row.map((c) => c.text))).toEqual([['부서', '금액'], ['총무과', '1,200'], ['재무|과', '']]);
  });

  it('한 줄 안에서 열고 닫은 ``` 는 코드 묶음이 아니고, 여는 줄에 적은 글도 남는다', async () => {
    const md = '```npm install``` 을 실행합니다.\n\n# 다음 절\n\n``` 3층 회의실 명단\n가온\n```\n\n```json\n{}\n```\n';
    const json = JSON.parse((await call('convert', { path: file('code.md', md), format: 'json', save: false })).content);
    expect(json.blocks.map((b: { type: string; text: string }) => [b.type, b.text])).toEqual([
      ['paragraph', '```npm install``` 을 실행합니다.'], ['heading', '다음 절'], ['paragraph', '3층 회의실 명단\n가온'], ['paragraph', '{}'],
    ]);
  });

  it('빈칸이 아주 길게 이어진 줄에서 멈추지 않는다', () => {
    const gap = ' '.repeat(100_000);
    const from = performance.now();
    const blocks = [`# 가${gap}나`, `a|b\n---${gap}x`, `a|b\n${gap}x`].flatMap((t) => textBlocks(t, true));
    expect(performance.now() - from).toBeLessThan(budget(2000));
    expect(blocks).toHaveLength(3);
    expect(textBlocks('# 제목 #1 ##', true)[0].text).toBe('제목 #1');
  });

  it('조각(chunks)도 비지 않는다', async () => {
    const chunks = JSON.parse((await call('convert', { path: file('memo2.txt', MEMO), format: 'chunks', save: false })).content);
    expect(JSON.stringify(chunks)).toContain('재무과 나');
  });
});

describe('글 파일을 웹 페이지(HTML)로', () => {
  it('CSV 는 표로', async () => {
    const html = body((await call('convert', { path: file('명부.csv', '부서,성명,금액\r\n총무과,김가온,"1,200"\r\n재무과,이나온,300\r\n'), format: 'html', save: false })).content);
    expect(html.match(/<tr/g)).toHaveLength(3);
    expect(html).toMatch(/<td[^>]*>1,200<\/td>/);
  });

  it('TXT 는 줄 모양 그대로', async () => {
    const html = body((await call('convert', { path: file('memo3.txt', MEMO), format: 'html', save: false })).content);
    expect(html).not.toMatch(/<h1|<ol|<em/);
    expect(html).toMatch(/# 3층 회의실<br/);
    expect(html).toMatch(/재무과 나<br[^>]*>\s*\*중요\* 5 \* 3/);
  });

  it('문서의 문단 안 줄바꿈은 지키고, MD 원고의 줄바꿈은 빈칸이다', async () => {
    const p = join(work, '붙임.hwpx');
    writeFileSync(p, Buffer.from(await markdownToHwpx('붙임 1. 영수증 1부.<br>2. 조서 1부.')));
    expect(body((await call('convert', { path: p, format: 'html', save: false })).content)).toMatch(/영수증 1부\.<br>\s*2\. 조서 1부\./);
    expect(body((await call('convert', { path: file('plan3.md', MD), format: 'html', save: false })).content)).toMatch(/첫 문단\n이어진 줄/);
  });

  it('마크다운(md) 형식과 MD 원본의 HTML 은 전과 같다', async () => {
    const p = file('memo4.txt', MEMO);
    expect((await call('convert', { path: p, format: 'md', save: false })).content).toBe(MEMO);
    expect(body((await call('convert', { path: file('plan2.md', MD), format: 'html', save: false })).content)).toMatch(/<h1[^>]*>계획/);
  });
});
