/** 마침표 있는 줄표 날짜와 없는 줄표 날짜가 함께 있을 때 — 같은 날짜가 "2029-08-15." 와 "2029-08-15" 두 꼴로 있으면 마침표 없는 쪽은
 *  지적만 되고 고칠 값이 빠져 "한 번에 고치기" 에서 남았다: 마침표 있는 자리도 같은 글로 시작해, 지적한 곳보다 문서의 같은 글이
 *  많다고 보았다(다른 곳까지 바꾸지 않으려는 막이). 더 긴 고칠 값이 맡은 자리는 빼고 세고, 긴 것부터 바꾼다 (r97 5회차) */
import { describe, expect, it, beforeAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { lintText } from '../src/core/gongmun/lint.js';
import { call, setupEnv } from './doc-helpers.js';

const TEXT = '가. 접수 마감: 2029-08-15. 끝.\n\n나. 발표: 2029-08-15 예정\n';

describe('같은 줄표 날짜가 마침표 있는 곳과 없는 곳에 함께 있다', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('두 곳 모두 고칠 값이 있다', () => {
    const fixes = lintText(TEXT, { parsed: true }).filter((f) => f.rule === 'DATE_HYPHEN').map((f) => f.fix);
    expect(fixes).toEqual([{ from: '2029-08-15.', to: '2029. 8. 15.' }, { from: '2029-08-15', to: '2029. 8. 15.' }]);
  });

  it('한 번에 고치면 둘 다 바뀌고 마침표가 겹치지 않는다 (보내는 차례와 상관없이)', async () => {
    const src = join(env.work, '날짜 두 꼴.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(TEXT)));
    const found = (await call('lint', { path: src })).findings.filter((f: { fix?: unknown }) => f.fix);
    expect(found).toHaveLength(2);
    for (const order of [found, [...found].reverse()]) {
      const r = await call('lint_fix', { path: src, fixes: order.map((f: { fix: { from: string; to: string } }) => ({ ...f.fix, count: 1 })) });
      const out = await parse(readFileSync(r.output_path));
      if (!out.success) throw new Error(out.error);
      expect(out.markdown).toContain('접수 마감: 2029. 8. 15. 끝.');
      expect(out.markdown).toContain('발표: 2029. 8. 15. 예정');
      expect(r.replaced).toBe(2);
    }
  }, 60_000);
});
