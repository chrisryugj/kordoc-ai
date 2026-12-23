/** 서식 읽기: 구역 XML 을 통째로 DOM 으로 세우지 않는다 (97차 k24)
 *
 *  2만 행 표 HWPX(1.6MB, 구역 XML 66MB)를 견본으로 고르면 구역을 통째로 DOM(xmldom, 힙이 XML 의 약 32배)으로 세워
 *  작업자가 3.6GB 를 썼다. 뿌리 바로 아래 요소를 묶음 단위로, 큰 요소(큰 표가 든 문단·run·표)는 다시 그 자식 단위로 세운다.
 *  구조로 본다: DOM 파서에 들어간 글의 최대 길이, 그리고 통째로 세워 읽은 결과와 같은지 */

import { describe, it, expect, vi, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { DOMParser } from '@xmldom/xmldom';
import { readHwpx, READ_TUNING } from '../src/core/style/hwpx-read.js';
import { xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const BIG = READ_TUNING.big;
afterEach(() => { READ_TUNING.big = BIG; });

/** 견본 구역 끝에 큰 표 문단(칸 안에 표 하나 더, 글상자 하나)을 붙인다 */
async function bigDoc(rows: number): Promise<{ bytes: Uint8Array; xmlLength: number }> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  let x = await zip.file('Contents/section0.xml')!.async('string');
  const para = (inner: string) => `<hp:p id="0" paraPrIDRef="1" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="1">${inner}</hp:run></hp:p>`;
  const cell = (r: number, c: number, inner: string) => `<hp:tc name="" header="0" borderFillIDRef="${1 + (r % 2)}"><hp:subList id="">${para(inner)}</hp:subList><hp:cellAddr colAddr="${c}" rowAddr="${r}"/></hp:tc>`;
  const nested = `<hp:tbl id="2" rowCnt="1" colCnt="1"><hp:tr>${cell(0, 0, '<hp:t>안쪽 표 &amp; 글</hp:t>')}</hp:tr></hp:tbl>`;
  const row = (r: number) => `<hp:tr>${cell(r, 0, `<hp:t>칸 ${r}<hp:tab/>&lt;값&gt;</hp:t>`)}${cell(r, 1, r === 7 ? nested : `<hp:t>둘째 ${r}</hp:t>`)}</hp:tr>`;
  const box = '<hp:rect id="9"><hp:drawText><hp:subList id=""><hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>글상자 글</hp:t></hp:run></hp:p></hp:subList></hp:drawText></hp:rect>';
  const table = `<hp:p id="0" paraPrIDRef="0" styleIDRef="0" pageBreak="1" columnBreak="0" merged="0"><hp:run charPrIDRef="0"><hp:tbl id="1" rowCnt="${rows}" colCnt="2">${Array.from({ length: rows }, (_, r) => row(r)).join('')}</hp:tbl>${box}<hp:t>표 아래 글</hp:t></hp:run></hp:p>`;
  const root = xmlRoot(x);
  x = x.slice(0, root.closeStart) + table + para('<hp:t>맨 끝 문단</hp:t>') + x.slice(root.closeStart);
  zip.file('Contents/section0.xml', x);
  return { bytes: new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), xmlLength: x.length };
}

describe('서식 읽기: 구역을 통째로 DOM 으로 세우지 않는다', () => {
  it('큰 표 문단이 든 문서를 읽을 때 DOM 파서에는 작은 조각만 들어가고, 결과는 통째로 세워 읽은 것과 같다', async () => {
    const { bytes, xmlLength } = await bigDoc(1500);
    expect(xmlLength).toBeGreaterThan(800_000);

    READ_TUNING.big = Number.MAX_SAFE_INTEGER;
    const whole = await readHwpx(bytes);

    READ_TUNING.big = 20_000;
    const spy = vi.spyOn(DOMParser.prototype, 'parseFromString');
    let lazy;
    let longest = 0;
    try {
      lazy = await readHwpx(bytes);
      // header.xml 은 빼고 구역 조각만
      for (const [src] of spy.mock.calls) if (!src.includes('<hh:head')) longest = Math.max(longest, src.length);
    } finally { spy.mockRestore(); }

    expect(longest).toBeGreaterThan(0);
    expect(longest).toBeLessThan(40_000);
    expect(longest).toBeLessThan(xmlLength / 20);
    expect(lazy).toEqual(whole);

    // 큰 표·칸 안의 표·글상자·표 뒤 문단을 모두 읽었다
    const big = lazy.tables.find((t) => t.rows === 1500)!;
    expect(big.cells.length).toBe(3000);
    expect(big.cells[2998]).toMatchObject({ row: 1499, col: 0, text: '칸 1499 <값>', borderFill: '2' });
    expect(lazy.tables.some((t) => t.tableDepth === 2 && t.cells[0].text === '안쪽 표 & 글')).toBe(true);
    expect(lazy.paras.some((p) => p.text === '글상자 글' && p.tableDepth === 1)).toBe(true);
    expect(lazy.paras.at(-1)).toMatchObject({ text: '맨 끝 문단', tableDepth: 0 });
    // 강제 쪽 나눔으로 시작한 표 문단부터 다음 쪽
    expect(lazy.paras.at(-1)!.page).toBe(whole.paras.at(-1)!.page);
    expect(lazy.paras.at(-1)!.page).toBeGreaterThan(0);
  }, 60_000);
});
