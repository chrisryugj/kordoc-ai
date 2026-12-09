/** 43차 리뷰: 편집기 저장·복구
 *  덮어쓰기 백업 · 크기·시각이 같은 바깥 고침 · 읽기 전용 · 디스크 부족 안내 · 복구 사본의 "원본이 바뀜" · 각주 뒤 탭 폭 */

import { chmodSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import { tempDir } from './tmp-dirs.js';

const noSpace = vi.hoisted(() => ({ on: false }));
vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof import('node:fs/promises')>();
  return {
    ...m,
    copyFile: async (...a: Parameters<typeof m.copyFile>) => {
      if (noSpace.on) throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' });
      return m.copyFile(...a);
    },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-save43-data-');

import { CHANGED_OUTSIDE, editorOpen, editorWrite, fixHwp } from '../src/core/hwp-save/index.js';
import { TAG, inlineControls, readHwp5, readRecords } from '../src/core/hwp-save/hwp5.js';
import { writeWithBackup } from '../src/core/files/backup.js';
import { READ_ONLY, writeFileB64 } from '../src/core/files/io.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});
const b64 = (s: string) => Buffer.from(s).toString('base64');

describe('43차: 덮어쓰기 저장', () => {
  it('앱의 다른 도구가 고친 판을 "덮어쓰기"로 덮어도 그 판을 백업으로 남긴다', async () => {
    const path = join(tempDir('kordoc-save43-'), '보고서.hwpx');
    writeFileSync(path, 'PK원본');
    const o = await editorOpen(path);
    const other = Buffer.from('PK다른 도구가 고친 판');
    await writeWithBackup(path, other, async () => writeFileSync(path, other));
    await expect(editorWrite({ path, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    const w = await editorWrite({ path, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true, force: true });
    expect(readFileSync(w.backup_path!, 'utf-8')).toBe('PK다른 도구가 고친 판');
  });

  it('크기·수정 시각이 같은 바깥 고침도 묻는다', async () => {
    const path = join(tempDir('kordoc-save43-'), '같은크기.hwpx');
    writeFileSync(path, 'PK원본AB');
    const o = await editorOpen(path);
    const st = statSync(path);
    writeFileSync(path, 'PK원본CD');
    utimesSync(path, st.atime, st.mtime);
    await expect(editorWrite({ path, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('읽기 전용 파일은 덮지 않고 알린다', async () => {
    const path = join(tempDir('kordoc-save43-'), '잠근 문서.hwpx');
    writeFileSync(path, 'PK원본');
    chmodSync(path, 0o444);
    await expect(writeFileB64({ path, data_b64: b64('PK새 판'), overwrite: true })).rejects.toThrow(READ_ONLY);
    expect(readFileSync(path, 'utf-8')).toBe('PK원본');
  });

  it('디스크가 차서 백업을 못 하면 공간이 모자라다고 알린다', async () => {
    const path = join(tempDir('kordoc-save43-'), '꽉찬.hwpx');
    writeFileSync(path, 'PK원본');
    noSpace.on = true;
    try {
      await expect(writeWithBackup(path, Buffer.from('PK새'), async () => writeFileSync(path, 'PK새'))).rejects.toThrow(/공간이 모자라/);
    } finally {
      noSpace.on = false;
    }
    expect(readFileSync(path, 'utf-8')).toBe('PK원본');
  });
});

describe('43차: 복구 사본', () => {
  const fresh = async () => { vi.resetModules(); return import('../src/core/recovery/index.js'); };

  it('앱이 마지막으로 본 원본 그대로면, 파일 서버 시계가 빨라도 "원본이 바뀜"이 아니다', async () => {
    const path = join(tempDir('kordoc-save43-'), '시계.hwpx');
    writeFileSync(path, 'PK원본');
    const ahead = new Date(Date.now() + 5 * 60_000);
    utimesSync(path, ahead, ahead);
    await (await fresh()).recoveryWrite({ path, data_b64: b64('PK사본'), base_mtime_ms: statSync(path).mtimeMs });
    const e = (await (await fresh()).recoveryList(path)).entries[0];
    expect(e.original_newer).toBeUndefined();
  });

  it('마지막 사본보다 앞서 한글에서 고친 원본도 "원본이 바뀜"으로 알린다', async () => {
    const path = join(tempDir('kordoc-save43-'), '앞선고침.hwpx');
    writeFileSync(path, 'PK원본');
    const opened = new Date(Date.now() - 60_000);
    utimesSync(path, opened, opened);
    const base = statSync(path).mtimeMs;
    writeFileSync(path, 'PK한글에서 고친 판');
    const edited = new Date(Date.now() - 30_000);
    utimesSync(path, edited, edited);
    await (await fresh()).recoveryWrite({ path, data_b64: b64('PK사본'), base_mtime_ms: base });
    const e = (await (await fresh()).recoveryList(path)).entries[0];
    expect(e.original_newer).toBe(true);
  });
});

describe('43차: 탭 폭 보정', () => {
  const tabs = (b: Uint8Array) => {
    const r: number[] = [];
    for (const sec of readHwp5(b).sections.values()) {
      for (const x of readRecords(sec)) {
        if (x.tag === TAG.PARA_TEXT && x.level === 1) for (const c of inlineControls(x.data)) if (c.code === 9) r.push(x.data.readUInt32LE(c.at + 2));
      }
    }
    return r;
  };

  it('같은 문단 각주 뒤에 넣은 탭은 앞 글자 폭이 아니라 탭 폭을 적는다', async () => {
    const d = HwpDocument.createEmpty() as unknown as Record<string, (...a: unknown[]) => any>;
    d.createBlankDocument();
    d.insertText(0, 0, 0, '첫 문단');
    d.splitParagraph(0, 0, 4);
    d.insertText(0, 1, 0, '가나다라마바사아자차카타파하');
    const orig = d.exportHwp() as Uint8Array;
    d.insertFootnote(0, 1, 2);
    d.insertText(0, 1, 4, '\t');
    const at = d.textToLogicalOffset(0, 1, 4) as number;
    const x = (o: number) => JSON.parse(d.getCursorRect(0, 1, o)).x as number;
    const want = Math.round((x(at + 1) - x(at)) * 75);
    const saved = d.exportHwp() as Uint8Array;
    d.free();
    expect(tabs(saved)).toEqual([0]);
    expect(tabs((await fixHwp(saved, orig)).bytes)).toEqual([want]);
  });
});
