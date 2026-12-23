/** 97차 5회: 읽기 전용 파일을 덮다 막히면(지켜보기 결과, 쪽 맞춤 사본 다시 쓰기 등 atomicWriteFile 로 있는 파일을 덮는 길)
 *  "이 위치에 접근할 권한이 없습니다. 다른 폴더를 고르거나 설정 › 저장 위치를 바꾸세요" 가 떴다. 폴더는 멀쩡하고 파일이 읽기 전용이다.
 *  오류 코드는 그대로 두고(지켜보기가 잠김으로 보아 다시 해 본다) 안내만 읽기 전용 파일 문장으로 */

import { describe, it, expect, beforeAll } from 'vitest';
import { chmodSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setupEnv } from './doc-helpers.js';
import { errorText } from '../src/core/errors.js';
import { atomicWriteFile, READ_ONLY } from '../src/core/files/io.js';
import { LOCKED } from '../src/infra/rename.js';
import { writeResult } from '../src/core/watch/written.js';

const canDeny = process.platform !== 'win32' && process.getuid?.() !== 0;
let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

describe.skipIf(!canDeny)('읽기 전용 파일을 덮다 막힘', () => {
  it('폴더 권한 문장이 아니라 읽기 전용 파일 문장으로 알리고, 오류 코드는 그대로다', async () => {
    const f = join(env.work, '결과_hwpx.md');
    writeFileSync(f, '앞 결과');
    chmodSync(f, 0o444);
    try {
      const err = await atomicWriteFile(f, '새 결과').then(() => null, (e: NodeJS.ErrnoException) => e);
      expect(err?.code).toMatch(LOCKED);
      expect(errorText(err)).toBe(`${READ_ONLY} (결과_hwpx.md)`);
      expect(readFileSync(f, 'utf-8')).toBe('앞 결과');
    } finally {
      chmodSync(f, 0o644);
    }
  });

  it('지켜보기 결과 쓰기도 같다', async () => {
    const f = join(env.work, '공문_hwpx.md');
    const write = (p: string, d: string) => atomicWriteFile(p, d);
    await writeResult(f, '앱이 쓴 결과', write);
    chmodSync(f, 0o444);
    try {
      const err = await writeResult(f, '새 결과', write).then(() => null, (e: NodeJS.ErrnoException) => e);
      expect(err?.code).toMatch(LOCKED);
      expect(errorText(err)).toContain('읽기 전용 파일이라 덮어쓰지 않았습니다');
    } finally {
      chmodSync(f, 0o644);
    }
  });

  it('쓸 수 없는 폴더에 새 파일을 만들다 막힌 것은 폴더 권한 문장 그대로다', async () => {
    const dir = join(env.work, '잠근 폴더');
    (await import('node:fs')).mkdirSync(dir);
    chmodSync(dir, 0o555);
    try {
      const err = await atomicWriteFile(join(dir, '새 파일.md'), '글').then(() => null, (e: NodeJS.ErrnoException) => e);
      expect(errorText(err)).toContain('이 위치에 접근할 권한이 없습니다');
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});
