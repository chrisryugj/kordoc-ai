/** 64차: 표 뽑기 결과의 표 번호(index)가 걸러지기 전 0부터의 순번이라 화면 미리보기가 첫 표를 "표 0" 으로 보였고,
 *  배치용 표를 거르면 저장한 시트·제목("표1"·"## 표 1")과 번호가 어긋났다. 저장한 파일의 번호와 같은 1부터 */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { sample } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

const out = tempDir('kordoc-r64-tables-index-');
process.env.KORDOC_AI_DATA_DIR = join(out, 'appdata');
const { muteNotifications } = await import('../src/infra/progress.js');
muteNotifications();
const { tablesExtract } = await import('../src/core/excel/index.js');

describe('표 뽑기 표 번호', () => {
  it('미리보기 번호는 1부터, 저장한 마크다운 제목 번호와 같다 (배치용 표를 걸러도)', async () => {
    const all = await tablesExtract({ path: sample('3-민원서류_정보공개 청구서.hwpx'), format: 'md', output_path: join(out, '전체.md') });
    const data = await tablesExtract({ path: sample('3-민원서류_정보공개 청구서.hwpx'), format: 'md', only_data: true, allow_empty: true, output_path: join(out, '자료.md') });
    for (const [r, file] of [[all, '전체.md'], [data, '자료.md']] as const) {
      if (!r.tables.length) continue;
      expect(r.tables.map((t) => t.index)).toEqual(r.tables.map((_, n) => n + 1));
      const titles = [...readFileSync(join(out, file), 'utf8').matchAll(/^## 표 (\d+)/gm)].map((m) => Number(m[1]));
      expect(titles).toEqual(r.tables.map((t) => t.index));
    }
    expect(all.tables.length).toBeGreaterThan(0);
  });
});
