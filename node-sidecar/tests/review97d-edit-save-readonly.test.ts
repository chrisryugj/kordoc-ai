/** 97차(4회): 문서 편집 저장(edit_save)이 읽기 전용 파일을 폴더 권한 문제로 알렸다.
 *  권한으로 잠근 파일은 덮이지는 않았지만(임시 파일을 다시 여는 데서 EACCES) "이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나
 *  설정 › 저장 위치를 바꾸세요" 가 떴다. 다른 저장 길처럼 쓰기 전에 파일 권한을 보고 읽기 전용이라고 알린다 */

import { describe, it, expect, vi } from 'vitest';
import { chmodSync, copyFileSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';
import { READ_ONLY } from '../src/core/files/io.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

/** 관리자(root)는 읽기 전용 파일도 쓸 수 있어 권한 확인이 늘 통과한다 */
const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;

async function opened() {
  const env = setupEnv();
  const src = join(env.work, '보고서.hwpx');
  copyFileSync(sample('취합/교육수요조사서_총무과.hwpx'), src);
  const s = await call('edit_open', { input_path: src });
  const first = await call('edit_save', { session_id: s.session_id, output_path: join(env.out, '보고서_편집.hwpx'), fresh: true });
  return { id: s.session_id as string, path: first.output_path as string };
}

describe('edit_save 읽기 전용 파일', () => {
  it.skipIf(!canDeny)('읽기 전용이 된 파일은 덮지 않고 할 일을 알린다', async () => {
    const { id, path } = await opened();
    // 다른 프로그램(또는 사용자)이 그 파일을 고쳐 읽기 전용으로 걸어 둠
    const locked = Buffer.concat([readFileSync(path), Buffer.from('LOCKED')]);
    writeFileSync(path, locked);
    chmodSync(path, 0o444);
    try {
      await expect(call('edit_save', { session_id: id, output_path: path, force: true })).rejects.toThrow(READ_ONLY);
      expect(readFileSync(path)).toEqual(locked);
    } finally {
      chmodSync(path, 0o644);
    }
    await call('edit_close', { session_id: id });
  }, 60_000);
});
