/** 50차 리뷰: 저장 도중 엔진이 꺼질 때 남는 것과 긴 이름의 날짜 백업
 *  L4 사용자 폴더에 남는 `.kordoc-<uuid>.tmp` · L5 반쪽 `.bak` 을 다시 만들지 않음 · L6 날짜 백업 이름에서 원래 확장자가 빠짐 */

import { randomUUID } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';

// 백업 복사 도중 엔진이 죽는 것을 흉내 (멈춤 감시의 SIGKILL·앱 끄기 3초 뒤 죽이기): 받는 쪽에 반만 쓰고 끝나지 않는다. 뒤처리도 돌지 않는다
const crash = vi.hoisted(() => ({ on: false, wrote: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const m = await orig<typeof import('node:fs/promises')>();
  return {
    ...m,
    copyFile: async (...a: Parameters<typeof m.copyFile>) => {
      if (!crash.on) return m.copyFile(...a);
      crash.on = false;
      const src = await m.readFile(a[0] as string);
      await m.writeFile(a[1] as string, src.subarray(0, src.length >> 1));
      crash.wrote = String(a[1]);
      return new Promise<void>(() => {});
    },
  };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r50-data-');
const { writeWithBackup } = await import('../src/core/files/backup.js');
const { atomicWriteFile } = await import('../src/core/files/io.js');
const hoursAgo = (p: string, h: number) => { const t = new Date(Date.now() - h * 3600_000); utimesSync(p, t, t); };

describe('L4 저장 도중 꺼져 남은 임시 파일', () => {
  it('다음 저장이 그 폴더의 한 시간 넘은 우리 임시 파일만 지운다', async () => {
    const dir = tempDir('kordoc-r50-');
    const target = join(dir, '보고서.hwpx');
    writeFileSync(target, 'PK원본');
    const left = join(dir, `.kordoc-${randomUUID()}.tmp`); // 꺼진 엔진이 쓰다 남긴 것
    const busy = join(dir, `.kordoc-${randomUUID()}.tmp`); // 다른 엔진이 지금 쓰는 것
    const user = join(dir, '.kordoc-메모.tmp'); // 이름 꼴이 다른 파일
    for (const p of [left, busy, user]) writeFileSync(p, 'x');
    hoursAgo(left, 2);
    hoursAgo(user, 2);
    await atomicWriteFile(target, Buffer.from('PK다시 저장'));
    expect(existsSync(left), '쓰다 만 임시 파일이 사용자 폴더에 남았다').toBe(false);
    expect(existsSync(busy)).toBe(true);
    expect(existsSync(user)).toBe(true);
    expect(readFileSync(target, 'utf-8')).toBe('PK다시 저장');
  });
});

describe('L5 덮기 전 첫 백업을 복사하다 꺼짐', () => {
  it('반쪽 .bak 이 "처음 원본" 자리에 남지 않고, 다음 저장이 온전한 .bak 을 만든다', async () => {
    const dir = tempDir('kordoc-r50-');
    const target = join(dir, '보고서.hwpx');
    const original = Buffer.alloc(3 * 1024 * 1024, 0x41); // 큰 문서 대신 합성 (원리만)
    writeFileSync(target, original);
    crash.on = true;
    void writeWithBackup(target, Buffer.from('PK새 판'), () => atomicWriteFile(target, Buffer.from('PK새 판')));
    await vi.waitFor(() => expect(crash.wrote).not.toBe(''));
    const bak = `${target}.bak`;
    expect(existsSync(bak) ? statSync(bak).size : original.length, '"이름.bak" 이 잘린 사본으로 남았다').toBe(original.length);
    // 엔진이 다시 켜진 뒤 다음 저장 (꺼진 엔진이 남긴 반쪽 임시 파일은 한 시간이 지났다고 치고)
    for (const n of readdirSync(dir)) if (n.startsWith('.kordoc-')) hoursAgo(join(dir, n), 2);
    const made = await writeWithBackup(target, Buffer.from('PK다시 저장'), () => atomicWriteFile(target, Buffer.from('PK다시 저장')));
    expect(made).toBe(bak);
    expect(readFileSync(bak).equals(original), '"이름.bak" 이 처음 원본과 다르다').toBe(true);
    expect(readdirSync(dir).filter((n) => n.startsWith('.kordoc-'))).toEqual([]);
  });
});

describe('L6 긴 이름의 날짜 백업', () => {
  it('원래 확장자와 문서를 가르는 이름 끝이 남는다', async () => {
    const dir = tempDir('kordoc-r50-');
    const head = '2026년도가온시생활밀착형사회기반시설확충사업추진계획보고및관계부서협조요청회의결과정리와후속조치이행계획및예산확보방안검토결과보고';
    const A = join(dir, `${head}_총무과_1차수정본.hwp`);
    const B = join(dir, `${head}_총무과_2차수정본.hwpx`);
    const save = (p: string, s: string) => writeWithBackup(p, Buffer.from(s), async () => writeFileSync(p, s));
    for (const p of [A, B]) {
      writeFileSync(p, '처음 원본');
      await save(p, '앱이 쓴 판'); // 첫 백업: 이름.bak
      writeFileSync(p, '한글에서 고친 판'); // 바깥에서 고침 → 다음 백업은 날짜 백업
    }
    const na = basename((await save(A, '앱이 다시 쓴 판'))!);
    const nb = basename((await save(B, '앱이 다시 쓴 판'))!);
    expect(na).toMatch(/1차수정본\.hwp\.\d{8}-\d{6}\.bak$/);
    expect(nb).toMatch(/2차수정본\.hwpx\.\d{8}-\d{6}\.bak$/);
    for (const n of [na, nb]) expect(Buffer.byteLength(n)).toBeLessThanOrEqual(255);
    expect(readFileSync(join(dir, na), 'utf-8')).toBe('한글에서 고친 판');
  });
});
