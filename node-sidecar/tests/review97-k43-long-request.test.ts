/** 97차 k43: 요청 글에서 파일 이름을 빼는 정규식(withoutFileNames)이 글자마다 낱말 끝까지 다시 훑어, 띄어쓰기 없는 긴 글(붙여 넣은 인코딩 글 등)이
 *  대화에 있으면 도구를 부를 때마다 엔진이 멈췄다: 5만 자 2초, 20만 자 32초 */
import { describe, it, expect, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { tempDir } from './tmp-dirs.js';

describe('띄어쓰기 없는 긴 글이 든 요청', () => {
  it('20만 자가 있어도 장수 확인이 시간 제한 안에 끝나고, 붙여 쓴 파일 이름은 전처럼 뺀다', async () => {
    const dir = tempDir('kordoc-ai-k43-long-');
    const form = join(dir, '안내문.hwpx');
    const data = join(dir, '명부.xlsx');
    writeFileSync(form, 'PK');
    writeFileSync(data, 'PK');
    const made = vi.fn();
    const d = (async (m: string) => {
      if (m === 'mail_merge_plan') return { rows: 120, fields: [] };
      made();
      return { outputs: [], output_dir: dir, failed: [] };
    }) as unknown as Dispatch;
    const ask = (said: string[]) => runWorkTool('mail_merge', { template_path: form, data_path: data, count: 120 }, d, { app: true, scope: { files: [dir], said, made: [] } });
    const first = '명부로 안내문 만들어 줘';
    await ask([first]);
    await ask([first, '가'.repeat(200_000)]);
    await ask([first, `${'가'.repeat(200_000)}명부_120명_전부_만들어_줘.hwpx`]);
    expect(made).not.toHaveBeenCalled();
    await ask([first, '네']);
    expect(made).toHaveBeenCalledTimes(1);
  });
});
