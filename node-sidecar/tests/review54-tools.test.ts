/** 54차 리뷰: 작업 도구·MCP collect_submissions
 *  COLLECT-CAP 폴더를 펼치다 2,000개 상한에 걸려도 알리지 않아, 상한 밖 제출물의 부서가 미제출로 독촉 글에 들어갔다
 *  COLLECT-USAGE 요약이 엑셀 줄 수를 "수합 401건"이라 했다 */

import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { TOO_MANY_FILES } from '../src/core/files/index.js';

const dir = join(tmpdir(), 'kordoc-r54-tools');
const gathered = {
  output_path: join(dir, '수요조사_수합.xlsx'), rows: 401, submissions: 1, columns: [{ label: '성명', required: true }],
  by_kind: { form: 0, excel: 1, ai: 0 }, separate: [], failed: [], blanks: 0,
  status: [{ dept: '총무과', in_roster: true, submitted: true, files: ['명단.csv'], paths: [join(dir, '명단.csv')], blanks: 0 }, { dept: '기획예산과', in_roster: true, submitted: false, files: [], paths: [], blanks: 0 }],
  missing: ['기획예산과'], reminder: '「수요조사」 제출을 다시 부탁드립니다.', title: '수요조사',
};
const fake = (truncated: boolean): Dispatch => (async (m: string) => {
  if (m === 'scan_paths') return { files: [{ path: join(dir, '명단.csv'), name: '명단.csv', size: 10, format: 'csv' }], skipped: 0, ...(truncated ? { truncated: true } : {}) };
  if (m === 'collect_gather') return gathered;
  throw new Error(`부르지 않을 메서드 ${m}`);
}) as Dispatch;

describe('54차: collect_submissions', () => {
  it('2,000개 상한에 걸렸으면 그렇다고 알리고 미제출 목록을 믿지 말라고 한다', async () => {
    const r = await runWorkTool('collect_submissions', { paths: [dir], roster: ['총무과', '기획예산과'] }, fake(true));
    expect(r.output).toContain(TOO_MANY_FILES);
    expect(r.output).toMatch(/미제출 목록과 독촉 글은 믿을 수 없습니다/);
    expect(r.summary).toMatch(/일부만/);
  });

  it('상한에 안 걸렸으면 그 말이 없고, 요약은 엑셀 줄이 아니라 낸 파일 수', async () => {
    const r = await runWorkTool('collect_submissions', { paths: [dir], roster: ['총무과', '기획예산과'] }, fake(false));
    expect(r.output).not.toContain(TOO_MANY_FILES);
    expect(r.summary).toMatch(/^제출물 1개 수합/);
    expect(r.output).toMatch(/모은 제출물 1개 · 엑셀 401줄/);
  });
});
