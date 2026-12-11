import { readFileSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, expect, it } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import { TAG, readHwp5, writeHwp5, writeRecord } from '../src/core/hwp-save/hwp5.js';
import { call, setupEnv } from './doc-helpers.js';

beforeAll(async () => {
  const require = createRequire(import.meta.url);
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

it.each(['unchanged', 'replaced', 'legacy'])('복구할 때 원본 판이 확인된 경우에만 바탕쪽을 보정한다 (%s)', async (kind) => {
  const { work, out } = setupEnv();
  const path = join(work, '원본.hwp');
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, '가온시 조례 개정안');
  const base = doc.exportHwp();
  doc.insertText(0, 0, 0, '수정본 ');
  const data_b64 = Buffer.from(doc.exportHwp()).toString('base64');
  doc.free();
  const section = 'BodyText/Section0';
  const replace = (marker: string) => {
    const h = readHwp5(base);
    const body = Buffer.concat([h.sections.get(section)!, writeRecord(TAG.LIST_HEADER, 1, Buffer.from(marker))]);
    writeFileSync(path, writeHwp5(h, new Map([[section, body]])));
    utimesSync(path, 1736780000, 1736780000);
  };
  replace('MASTER-A');
  const first = await call('editor_open', { path });
  await call('recovery_write', { path, data_b64, base_mtime_ms: first.mtime_ms, base_sha256: kind === 'legacy' ? undefined : first.sha256 });
  if (kind !== 'unchanged') replace('MASTER-B');
  const restored = await call('editor_open', { path, recover: true });
  for (const reopen of [false, true]) {
    const token = reopen ? (await call('editor_open', { path, expect_sha256: restored.sha256, expect_mtime_ms: restored.mtime_ms, with_bytes: false })).token : restored.token;
    if (kind !== 'unchanged') {
      await expect(call('editor_write', { path, token, data_b64: restored.data_b64, overwrite: true })).rejects.toThrow(/다른 프로그램에서 고쳐/);
    }
    const result = await call('editor_write', { path: join(out, String(reopen) + '.hwp'), token, data_b64: restored.data_b64 });
    const saved = readHwp5(readFileSync(result.path)).sections.get(section)!;
    expect(saved.includes('MASTER-B')).toBe(false);
    expect(saved.includes('MASTER-A')).toBe(kind === 'unchanged');
  }
});
