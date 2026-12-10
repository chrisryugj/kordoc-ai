/** 53차 리뷰: 변환·서식대로 새로 쓰기의 결과 쓰기, 일괄 변환 진행
 *  결과를 최종 이름에 바로 써서 쓰다 끊기면 반쪽 파일이 남고, 같은 이름 결과를 동시에 만들면 한 이름에 겹쳐 앞 결과를 덮음
 *  W5 convert_batch 가 파일 안 쪽 진행을 내지 않음 */

import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';

// 결과 폴더 안 쓰기만: slowIn 이면 늦게 쓰고(이름을 고른 뒤 파일이 생기기까지 틈), failIn 이면 반만 쓰고 끊긴다(쓰다 꺼짐·공간 부족)
const io = vi.hoisted(() => ({ slowIn: '', failIn: '' }));
vi.mock('node:fs/promises', async (orig) => {
  const real = await orig<typeof import('node:fs/promises')>();
  const writeFile = async (path: Parameters<typeof real.writeFile>[0], data: string | Uint8Array, opts?: Parameters<typeof real.writeFile>[2]) => {
    const p = String(path);
    if (io.failIn && p.startsWith(io.failIn)) {
      const buf = Buffer.from(data);
      await real.writeFile(path, buf.subarray(0, buf.length >> 1));
      throw Object.assign(new Error('ENOSPC: no space left on device, write'), { code: 'ENOSPC' });
    }
    if (io.slowIn && p.startsWith(io.slowIn)) await new Promise((r) => setTimeout(r, 300));
    return real.writeFile(path, data, opts);
  };
  return { ...real, writeFile, default: { ...real, writeFile } };
});

import { startFakeOpenAi, type FakeServer } from './ai-fake-server.js';
import { progressSink, muteNotifications } from '../src/infra/progress.js';
import { updateSettings } from '../src/infra/config.js';
import { convert, convertBatch } from '../src/core/converter/index.js';
import { writeFromTemplate } from '../src/core/ai/template-write.js';
import { sample } from './doc-helpers.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-r53-convert-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata');
mkdirSync(join(dir, 'appdata'), { recursive: true });
muteNotifications();
const HWPX = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const PDF = sample('1-받은공문_도민체육대회 참가 협조 요청.pdf');
const signal = () => new AbortController().signal;
const outDir = (name: string) => { const d = join(dir, name); mkdirSync(d, { recursive: true }); return d; };

let fake: FakeServer;
beforeAll(async () => {
  fake = await startFakeOpenAi({ reply: () => skeleton });
  await updateSettings({
    ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } },
    privacy: { offline: false },
    convert: { output_dir: join(dir, 'default-out'), ocr: 'off' },
  });
});
afterAll(async () => { await fake.close(); io.slowIn = ''; io.failIn = ''; });

let skeleton = '';
async function template(): Promise<string> {
  const path = join(dir, '견본.hwpx');
  writeFileSync(path, Buffer.from(await markdownToHwpx('# 가온천 산책로 정비 계획\n\n## 추진 배경\n\n□ 산책로 노후 민원 32건\n')));
  const b = readFileSync(path);
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep' });
  skeleton = r.success ? r.markdown : '';
  return path;
}

describe('convert 결과 쓰기', () => {
  it('같은 이름 결과를 동시에 만들어도 서로 덮지 않는다 (이름을 먼저 잡는다)', async () => {
    const out = outDir('race');
    io.slowIn = out;
    try {
      const [a, b] = await Promise.all([1, 2].map(() => convert({ path: HWPX, output_dir: out, format: 'md', save: true }, signal())));
      expect(a.output_path).not.toBe(b.output_path);
      for (const r of [a, b]) expect(readFileSync(r.output_path!, 'utf-8')).toContain('체육대회');
    } finally {
      io.slowIn = '';
    }
  }, 30_000);

  it('쓰다 끊기면 반쪽 결과도 잡아 둔 빈 파일도 남기지 않는다', async () => {
    const out = outDir('half');
    io.failIn = out;
    try {
      await expect(convert({ path: HWPX, output_dir: out, format: 'md', save: true }, signal())).rejects.toThrow(/ENOSPC/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual([]);
  }, 30_000);
});

describe('ai_template_write 결과 쓰기', () => {
  it('같은 자리에 동시에 써도 서로 덮지 않는다', async () => {
    const path = await template();
    const out = outDir('tpl-race');
    io.slowIn = out;
    try {
      const target = join(out, '새 문서.hwpx');
      const [a, b] = await Promise.all([1, 2].map(() => writeFromTemplate({ path, instruction: '같은 계획으로', output_path: target }, signal())));
      expect(a.output_path).not.toBe(b.output_path);
      for (const r of [a, b]) expect(readFileSync(r.output_path).length).toBeGreaterThan(1000);
    } finally {
      io.slowIn = '';
    }
  }, 60_000);

  it('쓰다 끊기면 반쪽 파일도 잡아 둔 빈 파일도 남기지 않는다', async () => {
    const path = await template();
    const out = outDir('tpl-half');
    io.failIn = out;
    try {
      await expect(writeFromTemplate({ path, instruction: '같은 계획으로', output_path: join(out, '새 문서.hwpx') }, signal())).rejects.toThrow(/ENOSPC/);
    } finally {
      io.failIn = '';
    }
    expect(readdirSync(out)).toEqual([]);
  }, 60_000);
});

describe('W5 convert_batch 쪽 진행', () => {
  it('파일 안 쪽 진행을 파일 단계 안에서 낸다 (파일 수는 그대로, 글만 덧붙음)', async () => {
    const out = outDir('batch');
    const pdf = join(dir, '받은공문.pdf');
    copyFileSync(PDF, pdf);
    const seen: Array<{ current: number; total: number; message: string }> = [];
    const r = await progressSink.run((d) => seen.push({ current: d.current, total: d.total, message: d.message }), () => convertBatch({ paths: [pdf], output_dir: out, format: 'md' }, signal()));
    expect(r.results[0].ok).toBe(true);
    const pages = seen.filter((d) => /쪽$/.test(d.message));
    expect(pages.length).toBeGreaterThan(0);
    for (const d of pages) {
      expect([d.current, d.total]).toEqual([0, 1]);
      expect(d.message).toMatch(/^받은공문\.pdf 변환 중 \(1\/1\) · 읽는 중 \d+\/\d+쪽$/);
    }
  }, 60_000);
});
