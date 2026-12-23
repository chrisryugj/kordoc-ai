/** 한글 나누기: 주석·CDATA 안의 글은 요소가 아니다 (97차 k28)
 *
 *  구역을 통째로 DOM 으로 세우지 않게 바꾸면서 쪽 설정(hp:secPr) 자리를 구역 글에서 글자열로 찾았다.
 *  주석·CDATA·처리 지시 안에 적힌 `<hp:secPr` 도 쪽 설정으로 읽어, DOM 으로 읽던 때와 조각이 달라졌다.
 *  DOM 이 노드로 세우지 않는 빈 CDATA 만 든 요소는 `<a/>` 가 아니라 `<a></a>` 로 썼다. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx } from '../src/core/merge/hwpx-split.js';
import { xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const SAMPLE = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');

/** 견본의 구역 뿌리는 그대로 두고 속만 바꾼 문서를 나눈 조각들의 구역 글 */
async function partsOf(body: string): Promise<string[]> {
  const zip = await JSZip.loadAsync(readFileSync(SAMPLE));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  const root = xmlRoot(x);
  zip.file('Contents/section0.xml', x.slice(0, root.openEnd) + body + x.slice(root.closeStart));
  const r = await splitHwpx(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), 'pagebreak');
  const out: string[] = [];
  for (const p of r.parts) out.push(await (await JSZip.loadAsync(p)).file('Contents/section0.xml')!.async('string'));
  return out;
}
const bodyOf = (sectionXml: string) => { const r = xmlRoot(sectionXml); return sectionXml.slice(r.openEnd, r.closeStart); };
const PAGE_NUM = '<hp:ctrl><hp:pageNum pos="BOTTOM_CENTER" formatType="DIGIT"/></hp:ctrl>';

describe('한글 나누기: 주석·CDATA 안의 글', () => {
  it('구역 첫 문단의 주석에 적힌 <hp:secPr 는 쪽 설정이 아니다: 뒤 조각 맨 앞에 그 주석이 든 run 을 붙이지 않는다', async () => {
    const parts = await partsOf(
      '<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0"><!-- <hp:secPr id=""/> --><hp:t>첫 쪽</hp:t></hp:run></hp:p>'
      + '<hp:p id="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run></hp:p>',
    );
    expect(parts.length).toBe(2);
    expect(bodyOf(parts[1])).toBe('<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run></hp:p>');
  });

  it('조각 첫 문단의 CDATA·처리 지시에 적힌 <hp:secPr 도 아니다: 앞 조각의 쪽 번호를 그 run 에 넣지 않는다', async () => {
    for (const noise of ['<![CDATA[<hp:secPr>]]>', '<?memo <hp:secPr/> ?>']) {
      const parts = await partsOf(
        `<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0">${PAGE_NUM}<hp:t>첫 쪽</hp:t></hp:run></hp:p>`
        + `<hp:p id="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>${noise}둘째 쪽</hp:t></hp:run></hp:p>`,
      );
      expect(parts.length).toBe(2);
      expect(parts[1]).not.toContain('hp:pageNum');
    }
  });

  it('쪽 설정이 든 run 에는 종전대로 앞 조각의 쪽 번호를 넣는다 (run 안 깊은 곳의 쪽 설정도)', async () => {
    const parts = await partsOf(
      `<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0">${PAGE_NUM}<hp:t>첫 쪽</hp:t></hp:run></hp:p>`
      + '<hp:p id="0" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run><hp:run charPrIDRef="1"><hp:rect><hp:secPr id=""/></hp:rect><hp:t>뒤</hp:t></hp:run></hp:p>',
    );
    expect(bodyOf(parts[1])).toContain(`<hp:run charPrIDRef="1">${PAGE_NUM}<hp:rect><hp:secPr id=""/></hp:rect>`);
  });

  it('빈 CDATA 만 든 요소는 DOM 으로 읽고 쓴 것처럼 <a/> 로 쓴다', async () => {
    const parts = await partsOf(
      '<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0"><hp:t>첫 쪽</hp:t></hp:run></hp:p>'
      + '<hp:p id="0" pageBreak="1"><![CDATA[]]><hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray></hp:p><hp:p id="1" pageBreak="0"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run></hp:p>',
    );
    expect(bodyOf(parts[1])).toBe('<hp:p id="0" pageBreak="0"/><hp:p id="1" pageBreak="0"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run></hp:p>');
  });
});
