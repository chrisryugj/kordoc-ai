/** 클릭 편집 저장 — 첫 저장 뒤 한글에서 고친 파일을 자동 저장이 말없이 덮지 않는다 */

import { describe, it, expect, vi } from 'vitest';
import { copyFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

describe('edit_save 백업', () => {
  it('앱이 마지막으로 쓴 판이 아니면 덮기 전에 .bak 을 남기고, 앱이 쓴 그대로면 남기지 않는다', async () => {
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
    const second = await call('edit_save', { session_id: s.session_id, output_path: first.output_path });
    expect(second.backup_path).toBeDefined();
    expect(existsSync(second.backup_path)).toBe(true);
    expect(readFileSync(second.backup_path)).toEqual(hangul);
    await call('edit_close', { session_id: s.session_id });
  }, 60_000);
});
