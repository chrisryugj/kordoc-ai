/** 48차 리뷰: 쪽 맞춤 다듬기 (잴 때 다시 압축·못 당길 덩어리·개요 목록 항목·긴 문서·안내 문장·사본 확장자) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { r47Env } from './review47-env.js';

const layouts: number[] = [];
vi.mock('kordoc', async (orig) => {
  const real = await orig<typeof import('kordoc')>();
  return { ...real, renderDocumentToScene: async (...a: Parameters<typeof real.renderDocumentToScene>) => { layouts.push(1); return real.renderDocumentToScene(...a); } };
});
vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { fitBytes, pageFit, scanBytes } from '../src/core/page-fit/index.js';

let env: ReturnType<typeof r47Env>;
beforeAll(() => { env = r47Env('pagefit48'); });

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';
const hwpx = async (md: string) => new Uint8Array(await markdownToHwpx(md));

/** 쪽 나누기로 갈린 덩어리 blocks 개, 덩어리마다 n 줄 */
async function blocksDoc(blocks: number, n: number): Promise<Uint8Array> {
  const md = Array.from({ length: blocks * n }, (_, i) => `${(i % n) + 1}) ${LINE}`).join('\n\n');
  const zip = await JSZip.loadAsync(await hwpx(md));
  let sec = await zip.file('Contents/section0.xml')!.async('string');
  let k = 0;
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run[^>]*><hp:t>1\))/g, (m, a) => (k++ === 0 ? m : `<hp:p${a.replace(/\spageBreak="0"/, '')} pageBreak="1">`));
  zip.file('Contents/section0.xml', sec);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

describe('잴 때 다시 압축하지 않는다', () => {
  it('압축 없이 든 사진(STORE)은 사본에도 STORE 로, 사진 20MB 가 있어도 몇 배 안에 끝난다', async () => {
    const plain = await blocksDoc(5, 47);
    const zip = await JSZip.loadAsync(plain);
    zip.file('BinData/image9.png', randomBytes(20 * 1024 * 1024), { compression: 'STORE' });
    const photo = new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
    let t = performance.now();
    await fitBytes(plain);
    const a = performance.now() - t;
    t = performance.now();
    const r = await fitBytes(photo);
    const b = performance.now() - t;
    expect(b).toBeLessThan(a * 3 + 5000);
    if (r.bytes) {
      const out = await JSZip.loadAsync(r.bytes);
      const magic = (out.files['BinData/image9.png'] as unknown as { _data: { compression: { magic: string } } })._data.compression.magic;
      expect(magic).toBe('\x00\x00');
    }
  });
});

describe('못 당길 덩어리', () => {
  it('덩어리 24개가 모두 못 당기는 문서: 덩어리마다 조판 한 번, 안내는 한 줄로', async () => {
    const b = await blocksDoc(24, 47);
    const s = await scanBytes(b);
    const spills = s.findings.filter((f) => f.kind === 'spill').length;
    layouts.length = 0;
    const r = await fitBytes(b);
    expect(r.result.changes).toEqual([]);
    expect(layouts.length).toBeLessThanOrEqual(2 + Math.min(20, spills) + 2);
    expect(r.result.notes.length).toBeLessThanOrEqual(2);
    expect(r.result.notes[0]).toMatch(/넘어간 내용은/);
  });
});

describe('개요 번호 목록 항목', () => {
  const ITEMS = ['일시: 2026. 3. 5.(목) 14:00', '장소: 가온시청 3층 대회의실', '대상: 부서 서무 담당자 40명', '내용: 표준 서식 사용법과 자동 취합 실습', '준비물: 개인 노트북'];
  async function outlineListDoc(n: number): Promise<Uint8Array> {
    const md = ['# 서무 담당자 교육 계획', '', ...Array.from({ length: n }, (_, i) => `${LINE} (${i + 1})`), 'ITEMS_HERE', ...Array.from({ length: 6 }, () => LINE)].join('\n\n');
    const zip = await JSZip.loadAsync(await hwpx(md));
    const head = await zip.file('Contents/header.xml')!.async('string');
    const outline = /<hh:paraPr\b[^>]*\sid="(\d+)"[^>]*>(?:(?!<\/hh:paraPr>)[\s\S])*?<hh:heading type="OUTLINE" idRef="0" level="3"/.exec(head)![1];
    let sec = await zip.file('Contents/section0.xml')!.async('string');
    const holder = /<hp:p\b[^>]*>(?:(?!<\/hp:p>)[\s\S])*?ITEMS_HERE[\s\S]*?<\/hp:p>/.exec(sec)![0];
    sec = sec.replace(holder, ITEMS.map((t) => holder.replace('ITEMS_HERE', t).replace(/paraPrIDRef="\d+"/, `paraPrIDRef="${outline}"`)).join(''));
    zip.file('Contents/section0.xml', sec);
    return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
  }
  it('개요 번호로 매긴 "일시: …" 같은 항목은 쪽 끝에 남아도 제목으로 보지 않는다 (지적도 고침도 없음)', async () => {
    const flagged: string[] = [];
    for (let n = 20; n < 60; n++) {
      const s = await scanBytes(await outlineListDoc(n));
      for (const f of s.findings) if (f.kind === 'heading' && ITEMS.includes(f.text)) flagged.push(`${n}: ${f.text}`);
    }
    expect(flagged).toEqual([]);
  }, 300_000);
});

describe('긴 문서', () => {
  it('상한(200쪽)보다 훨씬 긴 문서는 조판 없이 "길어 보지 않았습니다"', async () => {
    const b = await hwpx(Array.from({ length: 16000 }, (_, i) => `${i + 1}) 가온시 ${LINE}`).join('\n\n'));
    layouts.length = 0;
    const r = await scanBytes(b);
    expect(r.unsure).toBe('문서가 길어 보지 않았습니다');
    expect(layouts.length).toBe(0);
  }, 300_000);
});

describe('할 일을 알려 주는 안내', () => {
  it('암호·배포용 HWPX 는 다시 저장이 아니라 암호를 풀거나 일반 문서로 저장하라고 한다', async () => {
    const zip = await JSZip.loadAsync(await hwpx(`# 가온시 보도자료\n\n${LINE}`));
    zip.file('Contents/section0.xml', randomBytes(4096));
    zip.file('Contents/header.xml', randomBytes(2048));
    zip.file('META-INF/manifest.xml', '<?xml version="1.0" encoding="UTF-8"?><odf:manifest xmlns:odf="urn:oasis:names:tc:opendocument:xmlns:manifest:1.0"><odf:file-entry full-path="Contents/section0.xml" media-type="application/xml" size="9000"><odf:encryption-data checksum-type="sha256-1k" checksum="AA=="><odf:algorithm algorithm-name="aes256-cbc" initialisation-vector="AA=="/></odf:encryption-data></odf:file-entry></odf:manifest>');
    const path = join(env.work, '암호.hwpx');
    writeFileSync(path, await zip.generateAsync({ type: 'uint8array' }));
    const msg = await pageFit({ path }).then(() => '', (e: Error) => e.message);
    expect(msg).toMatch(/암호/);
    expect(msg).not.toMatch(/다시 저장한 뒤 해 보세요/);
  });
  it('HWP 3.0 문서는 예전 판이라 HWPX 로 저장해 오라고 한다', async () => {
    const path = join(env.work, '옛판.hwp');
    writeFileSync(path, Buffer.concat([Buffer.from('HWP Document File V3.00 \x1a\x01\x02\x03\x04\x05', 'latin1'), Buffer.alloc(256)]));
    const msg = await pageFit({ path }).then(() => '', (e: Error) => e.message);
    expect(msg).toMatch(/HWP 3|예전 판/);
  });
});

describe('사본 이름', () => {
  it('output_path 를 .hwp 로 줘도 HWPX 사본은 .hwpx 이름으로', async () => {
    let b: Uint8Array | undefined;
    for (let n = 30; n < 60 && !b; n++) {
      const x = await hwpx(['# 시험 문서', '', ...Array.from({ length: n }, (_, i) => `${i + 1}) ${LINE}`)].join('\n\n'));
      if ((await scanBytes(x)).findings.some((f) => f.kind === 'spill')) b = x;
    }
    expect(b).toBeDefined();
    const src = join(env.work, '원본.hwpx');
    writeFileSync(src, b!);
    const r = await pageFit({ path: src, output_path: join(env.out, '다듬음.hwp') });
    expect(r.output_path?.endsWith('.hwpx')).toBe(true);
    expect(readFileSync(r.output_path!).subarray(0, 2).toString('latin1')).toBe('PK');
  }, 300_000);
});
