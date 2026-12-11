/** 60차 리뷰: 효과 집계가 하지 않은 일을 세거나 한 일을 빠뜨렸다
 *  M5 표가 없어 아무 파일도 만들지 않은 표 뽑기(allow_empty 의 { tables: [] })도 "표를 엑셀로" 10분으로 셈
 *  M6 화면이 부르는 비교(compare_visual)·결재 전 점검(precheck)이 셈 표에 없어 "문서 비교"·"표기법 검사"가 늘 0건
 *  L12 OCR 은 실패를 던지지 않고 success:false 로 돌려주는데 page_count 가 없어 1쪽으로 셈
 *  L13 합본 PDF 가 넣은 파일 수(paths)를 세어 합치지 못한 파일(failed)도 "파일"로 듦
 *  L14 같은 받은 공문을 다시 넣으면(같은 경로 갱신·다른 파일의 같은 공문) inbox_add 가 그 줄을 또 돌려줘 넣을 때마다 셈
 *  L15 "이번 달" 시작일이 늘 그달 1일: 이달 중간에 처음 기록했거나 기록을 지웠어도 "1일부터"로 보이고 보고서에도 그렇게 나감
 *  L16 since 가 빠진(날짜가 아닌) 기록 파일은 시작일을 "지금"으로 채워, 2024년 기록이 든 채 "오늘부터"로 보임 */

import { afterEach, describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: () => {}, sendNotification: () => {} }));

const fresh = async (seed?: unknown) => {
  const dir = tempDir('kordoc-r60-usage-');
  process.env.KORDOC_AI_DATA_DIR = dir;
  if (seed) writeFileSync(join(dir, 'usage.json'), JSON.stringify(seed));
  vi.resetModules();
  return import('../src/infra/usage.js');
};
/** 이 PC 시각 (시간대와 상관없이 그 날짜) */
const at = (y: number, m: number, d: number, h = 0, mi = 0) => new Date(y, m - 1, d, h, mi);
afterEach(() => { vi.useRealTimers(); });
type Usage = Awaited<ReturnType<typeof fresh>>;
const count = (u: Usage, key: string, range: 'month' | 'all' = 'month') => u.usageReport(range).items.find((i) => i.key === key)?.count ?? 0;

describe('60차: 효과 집계 셈', () => {
  it('M5 표가 없어 파일을 만들지 않은 표 뽑기는 세지 않고, 표를 저장했으면 1문서', async () => {
    const u = await fresh();
    for (let i = 0; i < 3; i++) u.recordUsage('tables_extract', { path: `/x/${i}.hwpx`, format: 'xlsx', only_data: true, allow_empty: true }, { tables: [] });
    expect(count(u, 'tables')).toBe(0);
    u.recordUsage('tables_extract', { path: '/x/a.hwpx', format: 'xlsx' }, { tables: [{ index: 0, kind: 'data', rows: 2, cols: 2, preview: [] }], output_path: '/x/a_표.xlsx' });
    expect(count(u, 'tables')).toBe(1);
    u.flushUsage();
  });

  it('M6 비교 화면(compare_visual)은 "문서 비교", 결재 전 점검(precheck)은 "표기법 검사"로 센다 (단위·기준 시간은 같은 줄 것)', async () => {
    const u = await fresh();
    u.recordUsage('compare_visual', { old_path: '/a.hwpx', new_path: '/b.hwpx' }, { pages: [] });
    u.recordUsage('precheck', { path: '/a.hwpx' }, { items: [], counts: {}, fixable: 0, page_fit: 0, checked: [], skipped: [] });
    const r = u.usageReport('month');
    expect(r.items.find((i) => i.key === 'compare')).toMatchObject({ label: '문서 비교', unit: '건', count: 1, baseline_min: u.TASKS.compare.baseline });
    expect(r.items.find((i) => i.key === 'lint')).toMatchObject({ label: '표기법 검사', unit: '건', count: 1, baseline_min: u.TASKS.lint.baseline });
    expect(u.savedMinutes('compare_visual', {}, {})).toBe(u.TASKS.compare.baseline);
    expect(u.savedMinutes('precheck', { path: '/a.hwpx' }, {})).toBe(u.TASKS.lint.baseline);
    u.flushUsage();
  });

  it('L12 실패한 OCR(success:false)은 세지 않고, 읽은 OCR 은 쪽 수대로', async () => {
    const u = await fresh();
    u.recordUsage('ocr', { input_path: '/x/a.pdf', save: false }, { success: false, output_path: '', markdown: '', engine: 'local', error: '읽지 못함' });
    expect(count(u, 'ocr')).toBe(0);
    expect(u.savedMinutes('ocr', {}, { success: false })).toBe(0);
    u.recordUsage('ocr', { input_path: '/x/b.pdf' }, { success: true, output_path: '/x/b.md', markdown: '글', engine: 'local', page_count: 3 });
    expect(count(u, 'ocr')).toBe(3);
    u.flushUsage();
  });

  it('L13 합본 PDF 에서 합치지 못한 파일은 세지 않는다', async () => {
    const u = await fresh();
    u.recordUsage('bundle_pdf', { paths: ['/a.pdf', '/b.pdf', '/c.hwp'] }, { output_path: '/합본.pdf', page_count: 2, failed: [{ path: '/c.hwp', ok: false, error: '깨짐' }] });
    expect(count(u, 'bundle')).toBe(2);
    u.recordUsage('bundle_pdf', { paths: ['/a.pdf', '/b.pdf'] }, { output_path: '/합본2.pdf', page_count: 2, failed: [] });
    expect(count(u, 'bundle')).toBe(4);
    u.flushUsage();
  });

  it('L14 같은 공문을 다시 넣거나 같은 공문의 다른 파일(PDF)을 넣어도 받은 공문 정리는 1문서', async () => {
    const u = await fresh();
    const inbox = await import('../src/core/inbox/index.js');
    const dir = join(__dirname, '..', 'samples');
    const hwpx = join(dir, '1-받은공문_도민체육대회 참가 협조 요청.hwpx');
    const pdf = join(dir, '1-받은공문_도민체육대회 참가 협조 요청.pdf');
    for (let i = 0; i < 3; i++) u.recordUsage('inbox_add', { paths: [hwpx] }, await inbox.inboxAdd([hwpx]));
    u.recordUsage('inbox_add', { paths: [pdf] }, await inbox.inboxAdd([pdf]));
    expect((await inbox.inboxList()).items).toHaveLength(1);
    expect(count(u, 'inbox')).toBe(1);
    u.flushUsage();
  }, 60_000);
});

describe('60차: 효과 집계 시작일', () => {
  it('L15 이달 15일에 기록을 지우면 이번 달 시작일은 15일, 다음 달에는 그달 1일', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(2026, 12, 3, 9, 0));
    const u = await fresh();
    u.recordUsage('ai_draft', {}, {});
    vi.setSystemTime(at(2026, 12, 15, 9, 0));
    await u.usageReset();
    u.recordUsage('ai_draft', {}, {});
    const month = u.usageReport('month');
    expect(count(u, 'ai_draft')).toBe(1);
    expect(month.since).toBe('2026-12-15');
    expect(u.usageReport('all').since).toBe('2026-12-15');
    vi.setSystemTime(at(2027, 1, 1, 0, 30));
    expect(u.usageReport('month').since).toBe('2027-01-01');
    u.flushUsage();
  });

  it('L15 이달 중간에 처음 쓰기 시작했으면 그날부터, 지난달부터 쓰던 기록은 그달 1일부터', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(2026, 12, 20, 14, 0));
    const u = await fresh();
    u.recordUsage('ai_draft', {}, {});
    expect(u.usageReport('month').since).toBe('2026-12-20');
    u.flushUsage();
    const old = await fresh({ version: 1, since: at(2026, 11, 7).toISOString(), months: { '2026-11': { draft: 3 } } });
    expect(old.usageReport('month').since).toBe('2026-12-01');
    expect(old.usageReport('all').since).toBe('2026-11-07');
  });

  it('L16 since 가 빠졌거나 날짜가 아닌 기록은 가장 이른 달 1일부터 (꼴이 틀린 달 이름은 보지 않음)', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(at(2026, 12, 11, 10, 0));
    for (const since of [undefined, '날짜 아님']) {
      const u = await fresh({ version: 1, ...(since ? { since } : {}), months: { '2025-03': { draft: 2 }, '2024-01': { ai_draft: 5 }, 이상한달: { draft: 1 } } });
      const all = u.usageReport('all');
      expect(count(u, 'ai_draft', 'all')).toBe(5);
      expect(all.since).toBe('2024-01-01');
      expect(u.usageReport('month').since).toBe('2026-12-01');
    }
    // 달 기록도 없으면 지금부터
    const empty = await fresh({ version: 1, months: {} });
    expect(empty.usageReport('all').since).toBe('2026-12-11');
  });
});
