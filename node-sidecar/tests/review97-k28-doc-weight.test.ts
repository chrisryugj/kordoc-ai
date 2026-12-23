/** 풀린 본문이 아주 큰 문서 표지 (97차 k28)
 *
 *  2만 행 표 같은 문서는 읽기·점검·미리보기 하나에 메모리 2GB 안팎을 쓴다. 화면이 일을 시작하기 전에 알리려면
 *  문서를 읽지 않고 알아야 한다: ZIP 끝의 목록(중앙 디렉터리)에 적힌 .xml 항목의 풀린 크기 합만 본다. */

import { describe, it, expect, beforeAll } from 'vitest';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { HEAVY_XML_BYTES, zipXmlBytes, zipXmlBytesOfFile } from '../src/core/files/zip-read.js';
import { SAMPLES, sample, setupEnv, call } from './doc-helpers.js';

let work = '';
beforeAll(() => { work = setupEnv().work; });

/** 견본의 구역을 주어진 크기로 불린 문서 (같은 줄을 되풀이해 압축하면 작다) */
async function sized(name: string, xmlBytes: number): Promise<string> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  const others = zipXmlBytes(new Uint8Array(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')))) - Buffer.byteLength(x);
  const at = x.lastIndexOf('</hs:sec>');
  const pad = Math.max(0, xmlBytes - others - Buffer.byteLength(x) - 7);
  zip.file('Contents/section0.xml', `${x.slice(0, at)}<!--${'x'.repeat(pad)}-->${x.slice(at)}`);
  const path = join(work, name);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  return path;
}

describe('doc_weight: 풀린 본문이 아주 큰 문서 표지', () => {
  it('파일 끝의 목록만 읽은 값이 통째로 읽어 센 값과 같다 (견본 문서 모두)', async () => {
    const files = readdirSync(SAMPLES).filter((n) => /\.(hwpx|pdf)$/i.test(n)).map((n) => join(SAMPLES, n));
    expect(files.length).toBeGreaterThan(3);
    for (const f of files) expect(await zipXmlBytesOfFile(f)).toBe(zipXmlBytes(new Uint8Array(readFileSync(f))));
  });

  it('풀린 XML 이 문턱(30MB) 바로 아래면 아니고, 문턱부터 큰 문서다', async () => {
    const below = await sized('below.hwpx', HEAVY_XML_BYTES - 1);
    const at = await sized('at.hwpx', HEAVY_XML_BYTES);
    expect(zipXmlBytes(new Uint8Array(readFileSync(below)))).toBe(HEAVY_XML_BYTES - 1);
    expect(zipXmlBytes(new Uint8Array(readFileSync(at)))).toBe(HEAVY_XML_BYTES);
    expect(await call('doc_weight', { path: below })).toEqual({ heavy: false });
    expect(await call('doc_weight', { path: at })).toEqual({ heavy: true });
    expect(await call('doc_weight', { path: sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx') })).toEqual({ heavy: false });
  }, 60_000);

  it('ZIP 이 아닌 문서·없는 파일·폴더는 던지지 않고 아니라고 답한다 (그 까닭은 실제 기능이 알린다)', async () => {
    const txt = join(work, 'a.txt');
    writeFileSync(txt, '글');
    const tiny = join(work, 'tiny.hwpx');
    writeFileSync(tiny, 'PK');
    for (const path of [txt, tiny, sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), join(work, '없음.hwpx'), work]) {
      expect(await call('doc_weight', { path })).toEqual({ heavy: false });
    }
  });
});
