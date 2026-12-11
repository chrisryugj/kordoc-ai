/** 61차 M: 편집기 열기(editor_open)가 문서 전체를 base64 로 두 번 바꿨다(읽기에서 한 번, 되돌려 다시 한 번).
 *  96MB HWP 하나에 엔진 RSS 123 → 1,259MB. 표(token)만 다시 받는 호출(엔진 다시 켜짐·저장 거절 뒤)도 문서 바이트를 통째로 실었다 */

import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});
afterEach(() => { vi.restoreAllMocks(); });

const hash = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
function blankHwp(t: string): Uint8Array {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, t);
  const b = doc.exportHwp();
  doc.free();
  return b;
}

/** 이 길이 이상의 base64 바꾸기(인코딩·디코딩) 수를 센다 */
function countB64(min: number) {
  const seen = { encode: 0, decode: 0 };
  const toString = Buffer.prototype.toString;
  vi.spyOn(Buffer.prototype, 'toString').mockImplementation(function (this: Buffer, ...args: unknown[]) {
    if (args[0] === 'base64' && this.length >= min) seen.encode++;
    return (toString as (...a: unknown[]) => string).apply(this, args);
  });
  const from = Buffer.from;
  vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
    if (typeof args[0] === 'string' && args[1] === 'base64' && args[0].length >= min) seen.decode++;
    return (from as (...a: unknown[]) => Buffer)(...args);
  }) as typeof Buffer.from);
  return seen;
}

describe('61차 editor_open', () => {
  it('문서 바이트는 base64 로 한 번만 바꾼다 (읽기에서 바꿨다 되돌리지 않는다)', async () => {
    const { work } = setupEnv();
    const path = join(work, '보고서.hwp');
    const bytes = blankHwp('편집기 열기 '.repeat(2000));
    writeFileSync(path, bytes);
    const seen = countB64(bytes.length);
    const r = await call('editor_open', { path });
    vi.restoreAllMocks();
    expect(seen).toEqual({ encode: 1, decode: 0 });
    expect(hash(Buffer.from(r.data_b64, 'base64'))).toBe(hash(bytes));
    expect(r.size).toBe(bytes.length);
  });

  it('변경 추적 표시를 읽으려고 문서 전체를 한 벌 더 복사하지 않는다', async () => {
    const { work } = setupEnv();
    const path = join(work, '머리.hwp');
    const bytes = blankHwp('머리 읽기 '.repeat(2000));
    writeFileSync(path, bytes);
    let copies = 0;
    const from = Buffer.from;
    vi.spyOn(Buffer, 'from').mockImplementation(((...args: unknown[]) => {
      if (args[0] instanceof Uint8Array && args[0].length >= bytes.length) copies++;
      return (from as (...a: unknown[]) => Buffer)(...args);
    }) as typeof Buffer.from);
    const r = await call('editor_open', { path, with_bytes: false });
    vi.restoreAllMocks();
    expect(r.tracked).toBe(false);
    expect(copies).toBe(0);
  });

  it('with_bytes: false 면 바이트 없이 표만 주고, 그 표로 HWP 를 저장하면 원본 기준 보정이 그대로 돈다', async () => {
    const { work } = setupEnv();
    const path = join(work, '표만.hwp');
    const bytes = blankHwp('표만 다시 받기');
    writeFileSync(path, bytes);
    const seen = countB64(1000);
    const r = await call('editor_open', { path, with_bytes: false });
    vi.restoreAllMocks();
    expect(r.data_b64).toBe('');
    expect(seen.encode).toBe(0);
    expect(r.size).toBe(bytes.length);
    expect(r.token).toMatch(/^[0-9a-f-]{36}$/);
    expect(r.name).toBe('표만.hwp');
    expect(typeof r.mtime_ms).toBe('number');
    // 원본 바이트를 표에 쥐었다: 놓은 표(EDITOR_REOPEN_NEEDED)가 아니라 저장된다
    const saved = blankHwp('표만 다시 받기 고침');
    const w = await call('editor_write', { path, data_b64: Buffer.from(saved).toString('base64'), token: r.token, overwrite: true, backup: false });
    expect(w.path).toBe(path);
  });

  it('with_bytes 를 주지 않은 기존 호출은 바이트를 그대로 싣는다', async () => {
    const { work } = setupEnv();
    const path = join(work, '그대로.hwpx');
    writeFileSync(path, Buffer.from('PK\u0003\u0004 HWPX 흉내'));
    const r = await call('editor_open', { path });
    expect(Buffer.from(r.data_b64, 'base64').toString()).toBe('PK\u0003\u0004 HWPX 흉내');
    const t = await call('editor_open', { path, with_bytes: true });
    expect(t.data_b64).toBe(r.data_b64);
  });
});
