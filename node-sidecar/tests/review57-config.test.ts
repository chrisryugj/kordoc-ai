/** 57차 리뷰 L8: 설정 저장이 실패하면 임시 파일(settings.json.<pid>.<n>.tmp)이 앱 데이터 폴더에 남았고,
 *  디스크가 찼을 때의 안내에 그 내부 이름이 보였다 ("디스크 공간이 부족합니다 … (settings.json.4242.3)") */

import { describe, it, expect, vi } from 'vitest';
import { mkdirSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';

/** 다음 설정 임시 파일 쓰기에 낼 오류 */
let writeFails: string | null = null;
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  return {
    ...real,
    open: async (...a: Parameters<typeof real.open>) => {
      const fh = await real.open(...a);
      const path = String(a[0]);
      const code = writeFails;
      if (!code || !/settings\.json\.\d+\.\d+\.tmp$/.test(path)) return fh;
      writeFails = null;
      return Object.assign(fh, {
        writeFile: async () => { throw Object.assign(new Error(`${code}: write failed, write '${path}'`), { code, syscall: 'write', path }); },
      });
    },
  };
});

import { reload, updateSettings } from '../src/infra/config.js';
import { toUserError } from '../src/core/errors.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r57-config-');
process.env.KORDOC_AI_DATA_DIR = dir;
reload();

const leftovers = () => readdirSync(dir).filter((f) => f.endsWith('.tmp'));
const shown = (e: unknown) => (toUserError(e) as Error).message;

describe('L8 설정 저장 실패', () => {
  it('바꿔 넣기가 실패해도 임시 파일을 남기지 않는다', async () => {
    await updateSettings({ org: { name: '가온시' } });
    const file = join(dir, 'settings.json');
    rmSync(file);
    mkdirSync(join(file, '막음'), { recursive: true }); // 파일 자리에 폴더: 바꿔 넣기가 실패한다
    try {
      await expect(updateSettings({ org: { name: '가온구' } })).rejects.toThrow();
      expect(leftovers()).toEqual([]);
    } finally {
      rmSync(file, { recursive: true, force: true });
    }
  });

  it('디스크가 차면 설정 저장에 맞는 할 일, 내부 임시 이름은 안 보인다, 임시 파일도 지운다', async () => {
    writeFails = 'ENOSPC';
    const x = await updateSettings({ org: { name: '가온읍' } }).catch((e: unknown) => e);
    expect(shown(x)).toMatch(/^디스크 공간이 부족해 설정을 저장하지 못했습니다\. 앱 데이터 폴더\(.+\)가 있는 디스크의 공간을 비운 뒤 다시 저장하세요\.$/);
    expect(shown(x)).not.toMatch(/\.tmp|settings\.json\.\d/);
    expect(leftovers()).toEqual([]);
  });

  it('그 밖의 쓰기 오류도 안내에 임시 이름 대신 settings.json', async () => {
    writeFails = 'EIO';
    const x = await updateSettings({ org: { name: '가온면' } }).catch((e: unknown) => e);
    expect(shown(x)).toContain('settings.json');
    expect(shown(x)).not.toMatch(/\.tmp|settings\.json\.\d/);
    expect(leftovers()).toEqual([]);
    // 실패 뒤 저장은 그대로 된다
    await updateSettings({ org: { name: '가온동' } });
    expect(leftovers()).toEqual([]);
  });
});
