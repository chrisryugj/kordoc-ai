/** 54차 리뷰: 접수대장 엑셀(inbox_export)·시작 서식(template_starter)이 이름 잡기 없이 결과 자리에 바로 써서,
 *  쓰다 끊기면(공간 부족·꺼짐) 반쯤 쓴 결과가 폴더에 남았다 → 이름을 잡고 원자적으로 쓰고, 실패하면 잡아 둔 빈 파일을 지운다 (53차와 같은 처리).
 *  받은 공문·서식함 목록은 쓴 뒤 sync 없이 바꿔 넣어 정전 때 0바이트 목록이 남을 수 있었다 */

import { describe, it, expect, vi, beforeAll } from 'vitest';
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 결과 폴더 안 쓰기만 반쯤 쓰고 끊는다(쓰다 꺼짐·공간 부족). sync 한 파일은 적어 둔다
const io = vi.hoisted(() => ({ failIn: '', synced: [] as string[] }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    if (io.failIn && String(path).startsWith(io.failIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    return real.writeFile(path, data, opts);
  };
  const open = async (...args: Parameters<typeof real.open>) => {
    const fh = await real.open(...args);
    const sync = fh.sync.bind(fh);
    fh.sync = async () => { io.synced.push(String(args[0])); return sync(); };
    return fh;
  };
  return { ...real, writeFile, open, default: { ...real, writeFile, open } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { call, sample, setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => {
  env = setupEnv();
});

const outDir = (name: string) => { const d = join(env.base, name); mkdirSync(d, { recursive: true }); return d; };
async function failing<T>(dir: string, run: () => Promise<T>): Promise<string> {
  io.failIn = dir;
  try { await run(); return ''; } catch (e) { return (e as Error).message; } finally { io.failIn = ''; }
}

describe('쓰기가 실패하면 결과 자리에 아무것도 남기지 않는다', () => {
  it('시작 서식', async () => {
    const out = outDir('starter');
    expect(await failing(out, () => call('template_starter', { preset: 'official', output_path: join(out, '기안문.hwpx') }))).toMatch(/ENOSPC|공간/);
    expect(readdirSync(out)).toEqual([]);
    // 실패하지 않으면 그 자리에 온전한 파일 하나
    const ok = await call('template_starter', { preset: 'report', output_path: join(out, '보고서.hwpx') });
    expect(readdirSync(out)).toEqual(['보고서.hwpx']);
    expect(ok.output_path).toBe(join(out, '보고서.hwpx'));
  }, 60_000);

  it('접수대장 엑셀', async () => {
    const letter = join(env.work, '공문.txt');
    writeFileSync(letter, ['가온도', '수신 가온시장', '(경유)', '제목 자료 제출 요청', '1. 자료를 12. 18.(금)까지 제출하여 주시기 바랍니다.  끝.', '가온도지사', '시행 총무과-100 (2026. 12. 1.) 접수'].join('\n\n'));
    expect((await call('inbox_add', { paths: [letter] })).items).toHaveLength(1);
    const out = outDir('ledger');
    expect(await failing(out, () => call('inbox_export', { output_path: join(out, '접수대장.xlsx') }))).toMatch(/ENOSPC|공간/);
    expect(readdirSync(out)).toEqual([]);
    const ok = await call('inbox_export', { output_path: join(out, '접수대장.xlsx') });
    expect(ok).toMatchObject({ output_path: join(out, '접수대장.xlsx'), count: 1 });
  }, 60_000);
});

describe('목록 파일은 디스크에 내린(sync) 뒤 바꿔 넣는다', () => {
  it('받은 공문 inbox.json·서식함 index.json', async () => {
    io.synced.length = 0;
    const id = (await call('inbox_list')).items[0].id;
    await call('inbox_update', { id, note: '확인' });
    expect(io.synced.some((p) => /[\\/]inbox\.json\.\d+-[0-9a-f]{8}\.tmp$/.test(p))).toBe(true);
    const tpl = join(env.work, '서식.hwpx');
    copyFileSync(sample('2-결재전점검_연습.hwpx'), tpl);
    await call('template_add', { path: tpl });
    expect(io.synced.some((p) => /[\\/]templates[\\/]index\.json\.\d+-[0-9a-f]{8}\.tmp$/.test(p))).toBe(true);
  }, 60_000);

  it('저장한 서식 styles/index.json', async () => {
    io.synced.length = 0;
    const format = {
      version: 1, margins: { top: 15, bottom: 15, left: 20, right: 20 }, body: { font: '', pt: 15, line_spacing: 160 },
      numbering: { markers: [] }, levels: [], title: { kind: 'none' }, paper: { size: 'A4' },
    };
    await call('style_save', { name: '가온시 보고서', format });
    expect(io.synced.some((p) => /[\\/]styles[\\/]index\.json\.\d+-[0-9a-f]{8}\.tmp$/.test(p))).toBe(true);
  });
});
