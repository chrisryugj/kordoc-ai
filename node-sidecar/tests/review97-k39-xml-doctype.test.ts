/** 구역 XML 맨 위에 DOCTYPE 이 있는 문서도 나누고 서식을 읽는다 (97차 k39)
 *
 *  6회차부터 구역 XML 을 손으로 훑는 길(xmlKids)이 DOCTYPE 을 읽지 못하는 꼴로 던져, 나누기·서식 읽기가 "문서 안의 XML 을 읽을 수 없습니다" 로
 *  실패했다. 6회차 전(9906e1d7, 구역을 통째로 xmldom 으로) 코드는 같은 문서를 나눴고 조각에 DOCTYPE 을 그대로 실었다.
 *  실문서 HWPX 2,451개(구역 XML 2,602개)에 DOCTYPE 은 하나도 없다: 한글이 내지 않는 꼴이지만 전에 되던 것은 되게 한다.
 *  안 닫힌 태그는 전에도 실패했다(xmldom 0.9 의 영어 오류 "Opening and ending tag mismatch"): 지금은 할 일을 적은 한국어로 알린다. */

import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx } from '../src/core/merge/hwpx-split.js';
import { readHwpx } from '../src/core/style/hwpx-read.js';
import { xmlKids, xmlRoot, type XmlKid } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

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
const append = (more: string) => (x: string, r: XmlKid) => x.slice(0, r.closeStart) + more + x.slice(r.closeStart);

describe('구역 XML 맨 위의 DOCTYPE', () => {
  const withDoctype = (dt: string) => (x: string, r: XmlKid) => append(SECOND)(x.slice(0, r.start) + dt + x.slice(r.start), xmlRoot(x.slice(0, r.start) + dt + x.slice(r.start)));

  it('DOCTYPE 이 있어도 나뉘고, 조각마다 DOCTYPE 이 그대로 실린다 (안쪽 선언의 > 와 따옴표도 건너뛴다)', async () => {
    const plain = await partsOf(append(SECOND));
    for (const dt of ['<!DOCTYPE hs:sec>', '<!DOCTYPE hs:sec [<!ENTITY org "가온시 > 총무과">]>']) {
      const parts = await partsOf(withDoctype(dt));
      expect(parts.length).toBe(2);
      for (const [i, p] of parts.entries()) {
        expect(p).toContain('<!DOCTYPE hs:sec');
        expect(p.slice(p.indexOf('<hs:sec'))).toBe(plain[i].slice(plain[i].indexOf('<hs:sec')));
      }
    }
  });

  it('서식 읽기도 DOCTYPE 이 든 구역을 읽는다', async () => {
    const plain = await readHwpx(await docOf((x) => x));
    const withDt = await readHwpx(await docOf((x, r) => `${x.slice(0, r.start)}<!DOCTYPE hs:sec>${x.slice(r.start)}`));
    expect(withDt).toEqual(plain);
  });

  it('요소 안의 DOCTYPE·안 닫힌 태그는 할 일을 적은 한국어로 거절한다', async () => {
    const BAD = '문서 안의 XML 을 읽을 수 없습니다. 파일이 손상됐을 수 있습니다. 한글에서 다시 저장해 넣으세요.';
    await expect(partsOf(append(`<!DOCTYPE x>${SECOND}`))).rejects.toThrow(BAD);
    await expect(partsOf(append(SECOND.replace('</hp:run>', '')))).rejects.toThrow(BAD);
  });

  it('훑기: 맨 위에서만 DOCTYPE 을 이름 없는 노드로 건너뛴다', () => {
    const xml = '<?xml version="1.0"?><!DOCTYPE a [<!ENTITY e "x>y">]><a><b/></a>';
    expect(xmlRoot(xml).name).toBe('a');
    expect([...xmlKids(xml, 0, xml.length, true)].map((k) => k.name)).toEqual(['', '', 'a']);
    expect(() => [...xmlKids(xml, 0, xml.length)]).toThrow('문서 안의 XML 을 읽을 수 없습니다');
    expect(() => xmlRoot('<!DOCTYPE a [<a/>')).toThrow('문서 안의 XML 을 읽을 수 없습니다');
  });
});
