/** 한글 나누기: 문단 여는 태그의 속성을 앞에서부터 차례로 읽는다 (97차 k28)
 *
 *  나눌 곳(pageBreak="1")을 여는 태그 글에서 정규식으로 바로 찾았다. 다른 속성의 값이 ` pageBreak=` 로 끝나면
 *  그 값의 닫는 따옴표부터 다음 따옴표까지를 pageBreak 의 값으로 읽어, DOM 으로 읽던 때 나뉘던 문단이 안 나뉘었다. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx } from '../src/core/merge/hwpx-split.js';
import { xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const SAMPLE = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');

/** 견본 구역 끝에 문단들을 붙인 문서 (견본의 강제 쪽 나눔은 끈다) */
async function withParas(paras: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(SAMPLE));
  const x = (await zip.file('Contents/section0.xml')!.async('string')).replace(/pageBreak="1"/g, 'pageBreak="0"');
  const root = xmlRoot(x);
  zip.file('Contents/section0.xml', x.slice(0, root.closeStart) + paras + x.slice(root.closeStart));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
const para = (attrs: string, text: string) => `<hp:p ${attrs}><hp:run charPrIDRef="0"><hp:t>${text}</hp:t></hp:run></hp:p>`;
const titles = async (paras: string) => (await splitHwpx(await withParas(paras), 'pagebreak')).titles.slice(1);

describe('한글 나누기: 문단 속성 읽기', () => {
  it('다른 속성의 값이 " pageBreak=" 로 끝나도 그 뒤의 pageBreak="1" 을 읽는다', async () => {
    expect(await titles(para('id="0" memo=" pageBreak=" pageBreak="1"', '둘째 쪽'))).toEqual(['둘째 쪽']);
  });

  it('값 안에 적힌 pageBreak="1" 꼴 글은 속성이 아니다', async () => {
    // 작은따옴표 값 안의 글, 큰따옴표 값 안의 참조로 적은 글: 둘 다 나누지 않는다
    const doc = para(`id="0" memo='x pageBreak="1" y' pageBreak="0"`, '안 나눔 1') + para('id="0" memo="x pageBreak=&quot;1&quot; y" pageBreak="0"', '안 나눔 2') + para('id="0" pageBreak="1"', '나눔');
    expect(await titles(doc)).toEqual(['나눔']);
  });

  it('드문 꼴의 pageBreak 도 DOM 이 읽는 대로: 작은따옴표, = 둘레 빈칸, 줄바꿈, 문자 참조, 다른 접두사', async () => {
    const doc = [
      para(`id="0" pageBreak='1'`, '작은따옴표'),
      para('id="0" pageBreak = "1"', '빈칸'),
      para('id="0"\n\tpageBreak="1"\n', '줄바꿈'),
      para('id="0" pageBreak="&#49;"', '문자 참조'),
      para('id="0" hp:pageBreak="1" pageBreak="0"', '접두사 붙은 다른 속성'),
      para('id="0" xpageBreak="1"', '이름이 더 긴 속성'),
    ].join('');
    // 끝의 두 문단은 나눌 곳이 아니라 '문자 참조' 조각에 함께 든다
    expect(await titles(doc)).toEqual(['작은따옴표', '빈칸', '줄바꿈', '문자 참조']);
  });
});
