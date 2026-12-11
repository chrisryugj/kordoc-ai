/** 60차 리뷰 L6: 읽을 원본의 권한 오류(EACCES·EPERM)에도 "다른 폴더를 고르거나 설정 › 저장 위치를 바꾸세요"를 붙였다.
 *  읽기에서 난 권한 오류(읽기로 열리지 않는 있는 파일·폴더 훑기)는 읽기 권한 문장으로, 쓰기는 그대로 저장 위치 문장으로 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { chmodSync, copyFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { toUserError } from '../src/core/errors.js';
import { call, sample, setupEnv } from './doc-helpers.js';

const shown = (e: unknown) => (toUserError(e) as Error).message;
const failOf = (p: Promise<unknown>) => p.then(() => { throw new Error('실패해야 한다'); }, (e: unknown) => e);
// root 로 돌면 권한이 막히지 않는다 (Windows 는 chmod 로 읽기를 막지 못한다)
const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;

let env: ReturnType<typeof setupEnv>;
const locked: string[] = [];
beforeAll(() => { env = setupEnv(); });
afterAll(() => { for (const p of locked) chmodSync(p, 0o755); });

describe.skipIf(!canDeny)('60차 L6: 읽기 권한 오류는 읽기 권한 문장으로', () => {
  it('읽기로 열리지 않는 파일: 저장 위치를 바꾸라고 하지 않는다', async () => {
    const p = join(env.base, '막힘.hwpx');
    writeFileSync(p, 'x');
    chmodSync(p, 0o000); locked.push(p);
    const msg = shown(await failOf(readFile(p)));
    expect(msg).not.toMatch(/저장 위치/);
    expect(msg).toMatch(/읽을 권한/);
    expect(msg).toContain('(막힘.hwpx)');
  });

  it('훑을 수 없는 폴더: 폴더 읽기 권한 문장', async () => {
    const d = join(env.base, '막힌 폴더');
    mkdirSync(d);
    chmodSync(d, 0o000); locked.push(d);
    const msg = shown(await failOf(readdir(d)));
    expect(msg).not.toMatch(/저장 위치/);
    expect(msg).toMatch(/폴더.*권한/);
  });

  it('쓸 수 없는 폴더에 저장: 전처럼 저장 위치를 바꾸라고 한다', async () => {
    const d = join(env.base, '쓰기 막힘');
    mkdirSync(d);
    chmodSync(d, 0o555); locked.push(d);
    expect(shown(await failOf(writeFile(join(d, '결과.md'), 'x')))).toMatch(/저장 위치/);
  });

  it('일괄 변환에서 읽기 막힌 원본의 실패 문장', async () => {
    const p = join(env.base, '원본막힘.hwpx');
    copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'), p);
    chmodSync(p, 0o000); locked.push(p);
    const r = await call<{ results: Array<{ ok: boolean; error?: string }> }>('convert_batch', { paths: [p], format: 'md', output_dir: env.out });
    expect(r.results[0].ok).toBe(false);
    expect(r.results[0].error).not.toMatch(/저장 위치/);
    expect(r.results[0].error).toMatch(/읽을 권한/);
  });
});
