/** 큰 문서 갈래(풀린 XML 30MB, HEAVY_XML_BYTES)의 문턱 바로 아래·위 문서는 결과가 같다 (97차 k28)
 *
 *  문턱부터는 읽기를 작업자에서 하고(parseBytes) 결재 전 점검·표기 검사가 무거운 일을 차례로 돌린다(6회차).
 *  6회차 시험은 크기를 속여 갈래만 바꿨다. 여기서는 내용이 같고 풀린 크기만 문턱 아래·위인 실제 문서 둘로 견준다. */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { HEAVY_XML_BYTES, zipXmlBytes } from '../src/core/files/zip-read.js';
import { sample, setupEnv, call } from './doc-helpers.js';

const REPORT = sample('4-보고서_디지털 행정 혁신 추진계획.hwpx');
let work = '';
beforeAll(() => { work = setupEnv().work; });

/** 견본 구역 끝에 주석을 넣어 풀린 XML 크기만 맞춘 문서 (글·서식·쪽은 그대로) */
async function sized(name: string, xmlBytes: number): Promise<string> {
  const src = readFileSync(REPORT);
  const zip = await JSZip.loadAsync(src);
  const x = await zip.file('Contents/section0.xml')!.async('string');
  const at = x.lastIndexOf('</hs:sec>');
  const pad = xmlBytes - zipXmlBytes(new Uint8Array(src)) - 7;
  zip.file('Contents/section0.xml', `${x.slice(0, at)}<!--${'x'.repeat(pad)}-->${x.slice(at)}`);
  const path = join(work, name);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  expect(zipXmlBytes(new Uint8Array(readFileSync(path)))).toBe(xmlBytes);
  return path;
}

describe('큰 문서 갈래의 문턱 아래·위', () => {
  it('결재 전 점검·표기 검사·쪽 찾기·문서 정보의 결과가 문턱 바로 아래 문서와 문턱 문서에서 같다', async () => {
    const below = await sized('below.hwpx', HEAVY_XML_BYTES - 1);
    const at = await sized('at.hwpx', HEAVY_XML_BYTES);
    const base = await call('precheck', { path: REPORT, munche: true });
    expect(base.items.length).toBeGreaterThan(0);
    const pre = [await call('precheck', { path: below, munche: true }), await call('precheck', { path: at, munche: true })];
    expect(pre[0]).toEqual(base);
    expect(pre[1]).toEqual(base);
    const lint = (path: string) => call('lint', { path, numbers: true, styles: true, munche: true });
    expect(await lint(at)).toEqual(await lint(below));
    const texts = ['추진', '없는 글 하나'];
    expect(await call('find_pages', { path: at, texts })).toEqual(await call('find_pages', { path: below, texts }));
    const info = async (path: string) => { const { path: _p, name: _n, size: _s, mtime_ms: _m, ...rest } = await call('doc_info', { path }); return rest; };
    expect(await info(at)).toEqual(await info(below));
  }, 300_000);
});
