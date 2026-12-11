/** 60차 리뷰: 효과 집계가 하지 않은 일을 세거나 한 일을 빠뜨렸다
 *  M5 표가 없어 아무 파일도 만들지 않은 표 뽑기(allow_empty 의 { tables: [] })도 "표를 엑셀로" 10분으로 셈
 *  M6 화면이 부르는 비교(compare_visual)·결재 전 점검(precheck)이 셈 표에 없어 "문서 비교"·"표기법 검사"가 늘 0건
 *  L12 OCR 은 실패를 던지지 않고 success:false 로 돌려주는데 page_count 가 없어 1쪽으로 셈
 *  L13 합본 PDF 가 넣은 파일 수(paths)를 세어 합치지 못한 파일(failed)도 "파일"로 듦 */

import { describe, it, expect, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';

const fresh = async () => {
  process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r60-usage-');
  vi.resetModules();
  return import('../src/infra/usage.js');
};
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
});
