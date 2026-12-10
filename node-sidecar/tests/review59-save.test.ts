/** 59차: 사용자 문서 저장(atomicWriteFile)은 임시 파일을 디스크에 내린(sync) 뒤 바꿔 넣는다. 맥·리눅스는 폴더도 sync (실패해도 저장은 성공) */

import { describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { tempDir } from './tmp-dirs.js';

const log: string[] = [];
let failDirSync = false;

vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const name = (p: unknown) => (String(p).endsWith('.tmp') ? 'tmp' : basename(String(p)));
  return {
    ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      const fh = await real.open(...args);
      const who = name(args[0]);
      const sync = fh.sync.bind(fh);
      fh.sync = async () => {
        log.push(`sync:${who}`);
        if (failDirSync && who !== 'tmp') throw Object.assign(new Error('EINVAL'), { code: 'EINVAL' });
        return sync();
      };
      return fh;
    },
    rename: async (a: string, b: string) => {
      log.push(`rename:${name(a)}`);
      return real.rename(a, b);
    },
  };
});

const { atomicWriteFile } = await import('../src/core/files/io.js');

describe('59차: 저장은 sync 뒤 바꿔 넣기', () => {
  it('덮어쓰기: 임시 파일 sync → 바꿔 넣기 → (맥·리눅스) 폴더 sync', async () => {
    const dir = tempDir('kordoc-r59-save-');
    const p = join(dir, '보고서.hwpx');
    writeFileSync(p, '앞');
    log.length = 0;
    await atomicWriteFile(p, '뒤');
    expect(readFileSync(p, 'utf-8')).toBe('뒤');
    const syncTmp = log.indexOf('sync:tmp');
    const rename = log.indexOf('rename:tmp');
    expect(syncTmp, log.join(' ')).toBeGreaterThanOrEqual(0);
    expect(syncTmp).toBeLessThan(rename);
    if (process.platform !== 'win32') expect(log.slice(rename)).toContain(`sync:${basename(dir)}`);
  });

  it('새 파일(빈 이름에 붙이기)도 임시 파일을 sync 한다', async () => {
    const dir = tempDir('kordoc-r59-save-');
    log.length = 0;
    await atomicWriteFile(join(dir, '새 문서.hwpx'), '내용', false);
    expect(log).toContain('sync:tmp');
  });

  it.skipIf(process.platform === 'win32')('폴더 sync 가 실패해도 저장은 성공', async () => {
    const dir = tempDir('kordoc-r59-save-');
    const p = join(dir, '보고서.hwpx');
    failDirSync = true;
    try {
      await atomicWriteFile(p, '내용');
    } finally {
      failDirSync = false;
    }
    expect(readFileSync(p, 'utf-8')).toBe('내용');
  });
});
