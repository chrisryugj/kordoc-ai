/** 97차(4회): 문서 편집 저장(edit_save)의 바깥 고침 판정이 크기·수정 시각만 견줬다.
 *  둘 다 같은 바깥 고침(수정 시각을 지키는 동기화·복사 도구가 내려놓은 판)을 묻지 않고 덮었다. 편집기 저장처럼 내용 지문까지 본다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

async function opened() {
  const env = setupEnv();
  const src = join(env.work, '보고서.hwpx');
  copyFileSync(sample('취합/교육수요조사서_총무과.hwpx'), src);
  const s = await call('edit_open', { input_path: src });
  const first = await call('edit_save', { session_id: s.session_id, output_path: join(env.out, '보고서_편집.hwpx'), fresh: true });
  return { id: s.session_id as string, path: first.output_path as string };
}

describe('edit_save 바깥 고침 판정', () => {
  it('크기와 수정 시각이 같은 바깥 고침도 묻는다', async () => {
    const { id, path } = await opened();
    const before = statSync(path);
    // 같은 크기로 내용만 바꾸고 수정 시각을 되돌린다 (수정 시각을 지키는 동기화 도구가 다른 PC 에서 고친 판을 내려놓은 꼴)
    const other = Buffer.from(readFileSync(path));
    other[other.length - 1] ^= 0xff;
    writeFileSync(path, other);
    utimesSync(path, before.atime, before.mtime);
    expect(statSync(path).size).toBe(before.size);
    expect(Math.abs(statSync(path).mtimeMs - before.mtimeMs)).toBeLessThan(2);
    await expect(call('edit_save', { session_id: id, output_path: path })).rejects.toThrow(/다른 프로그램에서 고쳐 저장한 파일/);
    expect(readFileSync(path)).toEqual(other);
    // 덮어쓰기를 고르면 그 판을 백업으로 남긴다
    const forced = await call('edit_save', { session_id: id, output_path: path, force: true });
    expect(readFileSync(forced.backup_path)).toEqual(other);
    // 그 뒤로는 다시 묻지 않는다
    const again = await call('edit_save', { session_id: id, output_path: path });
    expect(again.backup_path).toBeUndefined();
    await call('edit_close', { session_id: id });
  }, 60_000);
});
