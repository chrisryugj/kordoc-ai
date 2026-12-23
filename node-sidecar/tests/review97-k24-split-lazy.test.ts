/** 한글 나누기: 구역 XML 을 통째로 DOM 으로 세우지 않는다 (97차 k24)
 *
 *  2만 행 표 HWPX(1.6MB, 구역 XML 66MB)를 쪽 나눔에서 나누면 구역 하나를 통째로 DOM(xmldom, 힙이 XML 의 약 32배)으로 세워
 *  작업자가 5GB 를 넘기고 메모리 부족으로 끝났다. 맨 위 요소의 범위만 찾고, 큰 요소는 자식 묶음 단위로만 DOM 으로 세운다.
 *  시간·메모리 문턱이 아니라 구조로 본다: DOM 파서에 들어간 글의 최대 길이, 그리고 통째로 세운 결과와 조각이 같은지 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { splitHwpx, SPLIT_TUNING } from '../src/core/merge/hwpx-split.js';
import { xmlKids, xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const SAMPLE = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
const BIG = SPLIT_TUNING.big;
afterEach(() => { SPLIT_TUNING.big = BIG; });

/** 견본 구역 끝에 큰 문단 둘을 붙인다: 강제 쪽 나눔으로 시작하는 큰 표 문단(조각의 첫 문단)과 그 뒤의 큰 글 문단 */
async function bigDoc(rows: number): Promise<{ bytes: Uint8Array; xmlLength: number }> {
  const zip = await JSZip.loadAsync(readFileSync(SAMPLE));
  let x = (await zip.file('Contents/section0.xml')!.async('string')).replace(/pageBreak="1"/g, 'pageBreak="0"');
  const cell = (r: number, c: number) => `<hp:tc name="" header="0" borderFillIDRef="1"><hp:subList id="" textDirection="HORIZONTAL"><hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:t>칸 ${r}-${c} &amp; &lt;값&gt;</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0"/></hp:linesegarray></hp:p></hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/></hp:tc>`;
  const row = (r: number) => `<hp:tr>${cell(r, 0)}${cell(r, 1)}</hp:tr>`;
  const table = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="1" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl id="1" rowCnt="${rows}" colCnt="2">${Array.from({ length: rows }, (_, r) => row(r)).join('')}</hp:tbl><hp:t>표 아래 글</hp:t></hp:run><hp:linesegarray><hp:lineseg textpos="0" vertpos="0"/></hp:linesegarray></hp:p>`;
  const text = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0">${Array.from({ length: rows }, (_, i) => `<hp:run charPrIDRef="0"><hp:t>글 ${i}</hp:t></hp:run>`).join('')}</hp:p>`;
  const root = xmlRoot(x);
  x = x.slice(0, root.closeStart) + table + text + x.slice(root.closeStart);
  zip.file('Contents/section0.xml', x);
  return { bytes: new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), xmlLength: x.length };
}

const sectionOf = async (part: Uint8Array) => (await JSZip.loadAsync(part)).file('Contents/section0.xml')!.async('string');

describe('한글 나누기: 구역을 통째로 DOM 으로 세우지 않는다', () => {
  it('큰 문단이 든 문서를 나눌 때 DOM 파서에는 작은 조각만 들어가고, 조각은 통째로 세운 결과와 글자 하나까지 같다', async () => {
    const { bytes, xmlLength } = await bigDoc(1500);
    expect(xmlLength).toBeGreaterThan(900_000);

    // 통째로: 문턱을 없애 문단 하나를 한 번에 DOM 으로
    SPLIT_TUNING.big = Number.MAX_SAFE_INTEGER;
    const whole = await splitHwpx(bytes, 'auto');

    // 나눠서: 문턱 2만 자
    SPLIT_TUNING.big = 20_000;
    const spy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    let lazy;
    let longest = 0;
    try {
      lazy = await splitHwpx(bytes, 'auto');
      // header.xml(조각과 상관없이 한 번 읽는다)은 빼고 구역 조각만
      for (const [src] of spy.mock.calls) if (!src.includes('<hh:head')) longest = Math.max(longest, src.length);
    } finally { spy.mockRestore(); }

    expect(whole.parts.length).toBe(2);
    expect(lazy.parts.length).toBe(2);
    expect(lazy.titles).toEqual(whole.titles);
    // 문턱 + 자식 하나(줄 하나) + 감싼 뿌리 태그를 넘지 않는다: 구역 글 길이의 몇십 분의 일
    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(40_000);
    expect(longest).toBeLessThan(xmlLength / 20);
    for (const i of [0, 1]) expect(await sectionOf(lazy.parts[i])).toBe(await sectionOf(whole.parts[i]));

    // 둘째 조각: 첫 문단(큰 표)의 쪽 나눔 표시는 꺼지고 쪽 설정이 맨 앞에, 줄 배치 정보는 어느 깊이에서도 빠진다
    const second = await sectionOf(lazy.parts[1]);
    expect(second).not.toContain('pageBreak="1"');
    expect(second).not.toContain('linesegarray');
    expect(second).toContain('<hp:secPr');
    expect(second).toContain('칸 1499-1 &amp; &lt;값&gt;');
    expect(second).toContain('글 1499');
    expect(lazy.titles[1]).toBe('칸 0-0 & <값>칸 0-1 & <값>칸 1-0 & <값>칸 1-1 & <값>'.slice(0, 40));
  }, 60_000);

  it('바로 아래 노드 범위 훑기: 따옴표 안의 꺾쇠·주석·CDATA·빈 요소를 건너뛰고 깊이만 센다', () => {
    const xml = '<?xml version="1.0"?><r a="x>y"><!-- <a> --><a b=\'>\'><a/><![CDATA[</a>]]></a>글<b/><?pi </r> ?></r>';
    const root = xmlRoot(xml);
    expect(root.name).toBe('r');
    const got = [...xmlKids(xml, root.openEnd, root.closeStart)].map((k) => [k.name, xml.slice(k.start, k.end)]);
    expect(got).toEqual([['', '<!-- <a> -->'], ['a', '<a b=\'>\'><a/><![CDATA[</a>]]></a>'], ['', '글'], ['b', '<b/>'], ['', '<?pi </r> ?>']]);
    expect(() => [...xmlKids('<a><b></a>', 0, 10)]).toThrow('XML 을 읽을 수 없습니다');
  });
});
