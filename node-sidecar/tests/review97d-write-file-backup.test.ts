/** 97차(4회): write_file 로 있는 파일을 덮을 때도 백업을 남긴다.
 *  한글 편집기가 열리지 않은 문서의 "다른 이름으로 저장"은 editor_write 가 아니라 write_file 로 쓴다(session.tsx saveTo).
 *  저장 창에서 이미 있는 파일을 골라 덮으면 그 파일의 앞 판이 .bak 없이 사라졌다 */

import { describe, it, expect, vi } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('write_file 덮어쓰기 백업', () => {
  it('앱이 쓴 적 없는 파일을 덮으면 앞 판을 .bak 으로 남기고 어디에 남겼는지 돌려준다', async () => {
    const env = setupEnv();
    const path = join(env.work, '회신.hwpx');
    writeFileSync(path, 'PK지난달 회신');
    const r = await call('write_file', { path, data_b64: b64('PK이번 달 회신'), overwrite: true });
    expect(readFileSync(path, 'utf-8')).toBe('PK이번 달 회신');
    expect(r.backup_path).toBe(`${path}.bak`);
    expect(readFileSync(`${path}.bak`, 'utf-8')).toBe('PK지난달 회신');
  });

  it('앱이 방금 쓴 판을 다시 덮을 때는 백업을 또 만들지 않고, 그 뒤 바깥에서 고친 판은 날짜 백업으로 남긴다', async () => {
    const env = setupEnv();
    const path = join(env.work, '초안.hwpx');
    await call('write_file', { path, data_b64: b64('PK1판'), overwrite: true });
    const again = await call('write_file', { path, data_b64: b64('PK2판'), overwrite: true });
    expect(again.backup_path).toBeUndefined();
    expect(existsSync(`${path}.bak`)).toBe(false);
    writeFileSync(path, 'PK한글에서 고친 판');
    const third = await call('write_file', { path, data_b64: b64('PK3판'), overwrite: true });
    expect(readFileSync(third.backup_path, 'utf-8')).toBe('PK한글에서 고친 판');
  });

  it('덮어쓰기가 아니면 있는 파일을 그대로 두고 거절한다 (백업도 만들지 않는다)', async () => {
    const env = setupEnv();
    const path = join(env.work, '회신.hwpx');
    writeFileSync(path, 'PK지난달 회신');
    await expect(call('write_file', { path, data_b64: b64('PK이번 달 회신') })).rejects.toThrow(/같은 이름의 파일이 있어/);
    expect(readFileSync(path, 'utf-8')).toBe('PK지난달 회신');
    expect(existsSync(`${path}.bak`)).toBe(false);
  });
});
