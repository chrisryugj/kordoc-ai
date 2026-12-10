/** 56차 리뷰 L2 엔진: 글 보기(convert save:false)는 쪽 진행을 내지 않아 화면이 "글을 뽑는 중"만 보였다.
 *  저장하지 않는 변환도 쪽 진행을 낸다 (알림은 그 호출의 stream 으로만 가서 다른 화면에는 안 간다) */

import { describe, it, expect } from 'vitest';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { muteNotifications, progressSink } from '../src/infra/progress.js';
import { convert } from '../src/core/converter/index.js';
import { sample } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r56-convert-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
muteNotifications();

describe('저장하지 않는 변환(글 보기)의 진행', () => {
  it('쪽 진행을 낸다', async () => {
    const seen: string[] = [];
    const r = await progressSink.run((d) => seen.push(`${d.current}/${d.total} ${d.message}`),
      () => convert({ path: sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), format: 'md', save: false }, new AbortController().signal));
    expect(r.content.length).toBeGreaterThan(0);
    expect(r.output_path).toBeUndefined();
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.at(-1)).toMatch(/^(\d+)\/\1 .*읽는 중/);
  });
});
