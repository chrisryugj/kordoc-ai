/** 클릭 편집 저장 — 첫 저장 뒤 한글에서 고친 파일을 자동 저장이 말없이 덮지 않는다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

describe('edit_save 백업', () => {
  it('앱이 쓴 그대로면 백업 없이 덮고, 바깥에서 고친 판은 묻고(오류) 덮어쓰기를 고르면 .bak 을 남긴다', async () => {
    const env = setupEnv();
    const src = join(env.work, '보고서.hwpx');
    copyFileSync(sample('취합/교육수요조사서_총무과.hwpx'), src);
    const s = await call('edit_open', { input_path: src });
    const out = join(env.out, '보고서_편집.hwpx');
    const first = await call('edit_save', { session_id: s.session_id, output_path: out, fresh: true });
    const again = await call('edit_save', { session_id: s.session_id, output_path: first.output_path });
    expect(again.backup_path).toBeUndefined();
    // 사용자가 한글에서 열어 고쳐 저장
    const hangul = Buffer.concat([readFileSync(first.output_path), Buffer.from('HANGUL-EDIT')]);
    writeFileSync(first.output_path, hangul);
    // 바깥에서 고친 판은 묻지 않고 덮지 않는다 (자동 저장이 말없이 덮던 것)
    await expect(call('edit_save', { session_id: s.session_id, output_path: first.output_path })).rejects.toThrow(/다른 프로그램에서 고쳐 저장한 파일/);
    expect(readFileSync(first.output_path)).toEqual(hangul);
    // 덮어쓰기를 고르면 그 판을 백업으로 남기고 덮는다
    const second = await call('edit_save', { session_id: s.session_id, output_path: first.output_path, force: true });
    expect(second.backup_path).toBeDefined();
    expect(existsSync(second.backup_path)).toBe(true);
    expect(readFileSync(second.backup_path)).toEqual(hangul);
    await call('edit_close', { session_id: s.session_id });
  }, 60_000);
});
