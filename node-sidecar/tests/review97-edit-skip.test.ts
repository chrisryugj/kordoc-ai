/** 문서 편집(edit_patch): 넣지 못한 까닭이 화면 알림 "넣지 못했습니다: …" 에 그대로 실린다.
 *  문단을 비우고 Enter 를 치면 "블록 비우기/삭제는 미지원 (v1) — 원본 유지" 가 떴다(줄표·내부 낱말, 할 일 없음) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

describe('edit_patch 가 넣지 못한 까닭', () => {
  let sid: string;
  beforeAll(async () => {
    const env = setupEnv();
    const doc = join(env.work, '편집.hwpx');
    writeFileSync(doc, Buffer.from(await markdownToHwpx('# 제목\n\n첫 문단입니다.\n\n| 가 | 나 |\n| --- | --- |\n| 1 | 2 |\n\n끝 문단[^1]\n\n[^1]: 각주 글\n')));
    sid = (await call('edit_open', { input_path: doc })).session_id;
  });

  const reasonOf = async (edit: Record<string, unknown>): Promise<string> => {
    const r = await call('edit_patch', { session_id: sid, edits: [edit], include_doc: false });
    expect(r.applied).toBe(0);
    return r.skipped[0].reason;
  };

  it('문단을 비우면: 할 일을 적은 문장', async () => {
    const why = await reasonOf({ blockIndex: 1, newText: '' });
    expect(why).toBe('문단을 통째로 지우는 것은 여기서 하지 못합니다. 한글 편집기에서 지우세요.');
  });

  it('각주 번호를 지우면: 할 일을 적은 문장', async () => {
    const why = await reasonOf({ blockIndex: 3, newText: '끝 문단' });
    expect(why).toBe('각주 번호는 여기서 지우지 못해 그대로 두었습니다. 각주는 한글 편집기에서 지우세요.');
  });

  it('그 밖의 까닭에도 줄표가 없다', async () => {
    for (const edit of [{ blockIndex: 2, newText: '표를 글로' }, { blockIndex: 2, cells: [{ row: 9, col: 9, text: 'x' }] }]) {
      expect(await reasonOf(edit)).not.toMatch(/[—–]/);
    }
  });
});
