/** 97차 k27: 한글 나누기의 "나눌 곳 미리 확인"이 DOM 판정과 같은 문서를 받는지.
 *  5회차는 구역이 하나인 문서의 XML 에 pageBreak="1" 글자가 없으면 DOM 을 세우지 않고 "나눌 곳이 없습니다"로 끝낸다.
 *  DOM 은 속성 값을 풀어 읽으므로(문자 참조 &#49; = "1") 글자 꼴만 보면 예전에 나뉘던 문서가 나눌 곳 없음이 된다 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx } from '../src/core/merge/hwpx-split.js';
import { sample } from './doc-helpers.js';

const SAMPLE = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');

/** 구역 XML 에서 첫 맨 위 문단이 끝나는 자리 (hp:p 여닫음 깊이로) */
function endOfFirstTop(x: string): number {
  const re = /<(\/?)hp:p\b[^>]*?(\/?)>/g;
  let depth = 0;
  for (let m = re.exec(x); m; m = re.exec(x)) {
    if (m[2]) { if (!depth) return re.lastIndex; continue; }
    depth += m[1] ? -1 : 1;
    if (!depth) return re.lastIndex;
  }
  return x.length;
}

/** 맨 위 둘째 문단의 강제 쪽 나눔 속성을 attr 꼴로 적은 구역 하나짜리 HWPX */
async function doc(attr: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(SAMPLE));
  const x = (await zip.file('Contents/section0.xml')!.async('string')).replace(/pageBreak="1"/g, 'pageBreak="0"');
  const at = endOfFirstTop(x);
  let seen = 0;
  zip.file('Contents/section0.xml', x.slice(0, at) + x.slice(at).replace(/<hp:p\b([^>]*?)pageBreak="0"/, (m, a) => (seen++ ? m : `<hp:p${a}${attr}`)));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

describe('한글 나누기: 강제 쪽 나눔 속성을 다르게 적은 문서', () => {
  for (const attr of ['pageBreak="1"', "pageBreak='1'", 'pageBreak = "1"', 'pageBreak="&#49;"', 'pageBreak="&#x31;"', 'pageBreak="&#x0031;"']) {
    it(`${attr}: 두 조각으로 나눈다`, async () => {
      const r = await splitHwpx(await doc(attr), 'auto');
      expect(r.parts.length).toBe(2);
      expect(r.pageBreaks).toBe(1);
    }, 30_000);
  }

  it('값이 1 이 아니면(true·0) 예전처럼 나눌 곳이 없다', async () => {
    for (const attr of ['pageBreak="true"', 'pageBreak="0"', 'pageBreak="10"']) {
      await expect(splitHwpx(await doc(attr), 'auto'), attr).rejects.toThrow('나눌 곳이 없습니다');
    }
  }, 30_000);
});
