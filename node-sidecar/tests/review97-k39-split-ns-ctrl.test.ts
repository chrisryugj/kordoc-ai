/** 한글 나누기: 문단·run 이 제 태그에서 선언한 접두사를 머리말 컨트롤·쪽 설정 run 이 써도 나뉜다 (97차 k39)
 *
 *  6회차부터 구역 XML 을 손으로 훑어 작은 조각만 xmldom 으로 세운다. 머리말·쪽 번호 컨트롤 하나(trackPageCtrls)와 쪽 설정 run(settingsRun)은
 *  구역 뿌리에만 감싸 세워, 문단·run 이 선언한 접두사를 그 안에서 쓰면 "Error constructing the DOM: NamespaceError: prefix is non-null and
 *  namespace is null" 로 나누기가 실패했다. 6회차 전(9906e1d7, 구역을 통째로 DOM 으로) 코드는 같은 문서를 두 조각으로 나눴다. */

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx, SPLIT_TUNING } from '../src/core/merge/hwpx-split.js';
import { xmlRoot, type XmlKid } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const BIG = SPLIT_TUNING.big;
afterEach(() => { SPLIT_TUNING.big = BIG; });

/** 예제 공문의 구역 XML 을 고친 문서 */
async function docOf(edit: (xml: string, root: XmlKid) => string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  zip.file('Contents/section0.xml', edit(x, xmlRoot(x)));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
async function partsOf(edit: (xml: string, root: XmlKid) => string): Promise<string[]> {
  const r = await splitHwpx(await docOf(edit), 'pagebreak');
  const out: string[] = [];
  for (const p of r.parts) out.push(await (await JSZip.loadAsync(p)).file('Contents/section0.xml')!.async('string'));
  return out;
}
const SECOND = '<hp:p id="91" pageBreak="1"><hp:run charPrIDRef="0"><hp:t>둘째 쪽</hp:t></hp:run></hp:p>';
const HEADER = '<hp:ctrl><hp:header id="1" applyPageType="BOTH"><k:memo k:by="가온"/><hp:subList><hp:p id="5"><hp:run charPrIDRef="0"><hp:t>머리말 글</hp:t></hp:run></hp:p></hp:subList></hp:header></hp:ctrl>';
const append = (more: string) => (x: string, r: XmlKid) => x.slice(0, r.closeStart) + more + x.slice(r.closeStart);

describe('한글 나누기: 문단·run 이 선언한 접두사를 머리말 컨트롤·쪽 설정 run 이 쓸 때', () => {
  it('문단이 선언하고 그 안의 머리말 컨트롤이 쓰면: 나뉘고, 물려받은 머리말은 선언과 함께 둘째 조각에 실린다', async () => {
    const parts = await partsOf(append(`<hp:p xmlns:k="urn:k" id="90" pageBreak="0"><hp:run charPrIDRef="0">${HEADER}<hp:t>머리말을 단 문단</hp:t></hp:run></hp:p>${SECOND}`));
    expect(parts.length).toBe(2);
    expect(parts[0]).toContain('<k:memo k:by="가온"/>');
    expect(parts[1]).toContain('둘째 쪽');
    expect(parts[1]).toContain('머리말 글');
    expect(parts[1]).toMatch(/<hp:ctrl><hp:header id="1" applyPageType="BOTH"><k:memo xmlns:k="urn:k" k:by="가온"\/>/);
  });

  it('run 이 선언해도 같다', async () => {
    const parts = await partsOf(append(`<hp:p id="90" pageBreak="0"><hp:run xmlns:k="urn:k" charPrIDRef="0">${HEADER}<hp:t>머리말을 단 문단</hp:t></hp:run></hp:p>${SECOND}`));
    expect(parts.length).toBe(2);
    expect(parts[1]).toMatch(/<hp:ctrl><hp:header id="1" applyPageType="BOTH"><k:memo xmlns:k="urn:k" k:by="가온"\/>/);
  });

  it('구역 첫 문단이 선언하고 쪽 설정(또는 그 run 의 속성)이 쓰면: 나뉘고, 둘째 조각의 쪽 설정에 선언이 붙는다', async () => {
    for (const [from, to] of [['<hp:secPr ', '<hp:secPr k:by="가온" '], ['<hp:run ', '<hp:run k:by="가온" ']]) {
      const edit = (x: string, r: XmlKid) => append(SECOND)(x, r).replace('<hp:p ', '<hp:p xmlns:k="urn:k" ').replace(from, to);
      const parts = await partsOf(edit);
      expect(parts.length).toBe(2);
      const second = parts[1].slice(parts[1].indexOf('<hp:p id="91"'));
      expect(second).toContain('k:by="가온"');
      expect(second).toContain('xmlns:k="urn:k"');
      expect(second).toContain('<hp:secPr ');
      expect(second).toContain('둘째 쪽');
      // 잘게 나눠 세워도 같은 글
      SPLIT_TUNING.big = 100;
      expect(await partsOf(edit)).toEqual(parts);
      SPLIT_TUNING.big = BIG;
    }
  });
});
