/** 한글 나누기: 제 여는 태그에서 이름공간을 선언한 문단·요소의 속을 따로 세울 때 그 선언을 잃지 않는다 (97차 k28)
 *
 *  6회차가 조각 첫 문단과 큰 요소를 "여는 태그 + 자식 묶음"으로 나눠 구역 뿌리에 감싸 세우게 바꿨다. 문단이 제 태그에서
 *  이름공간을 선언하고(xmlns:k="…") 자식이 그 접두사를 쓰면, 자식만 따로 세울 때 선언이 없어
 *  "Error constructing the DOM: NamespaceError: prefix is non-null and namespace is null" 로 나누기가 실패했다(전에는 나뉘었다). */

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { splitHwpx, SPLIT_TUNING } from '../src/core/merge/hwpx-split.js';
import { xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const BIG = SPLIT_TUNING.big;
afterEach(() => { SPLIT_TUNING.big = BIG; });

async function partsOf(body: string): Promise<string[]> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  const root = xmlRoot(x);
  zip.file('Contents/section0.xml', x.slice(0, root.openEnd) + body + x.slice(root.closeStart));
  const r = await splitHwpx(new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })), 'pagebreak');
  const out: string[] = [];
  for (const p of r.parts) { const s = await (await JSZip.loadAsync(p)).file('Contents/section0.xml')!.async('string'); const rt = xmlRoot(s); out.push(s.slice(rt.openEnd, rt.closeStart)); }
  return out;
}
const FIRST = '<hp:p id="0" pageBreak="0"><hp:run charPrIDRef="0"><hp:t>첫 쪽</hp:t></hp:run></hp:p>';
const LINES = '<hp:linesegarray><hp:lineseg textpos="0"/></hp:linesegarray>';

describe('한글 나누기: 요소에서 새로 선언한 이름공간', () => {
  it('조각 첫 문단이 접두사를 선언하고 자식이 그 접두사를 써도 나뉘고, 글은 그대로다', async () => {
    const parts = await partsOf(`${FIRST}<hp:p xmlns:k="urn:k" id="1" pageBreak="1"><hp:run charPrIDRef="0"><k:memo k:by="가온"/><hp:t>둘째 쪽</hp:t></hp:run>${LINES}</hp:p>`);
    expect(parts.length).toBe(2);
    expect(parts[1]).toBe('<hp:p xmlns:k="urn:k" id="1" pageBreak="0"><hp:run charPrIDRef="0"><k:memo k:by="가온"/><hp:t>둘째 쪽</hp:t></hp:run></hp:p>');
  });

  it('문단과 그 안의 run 이 겹쳐 선언해도, 잘게 나눠 세워도 통째로 세운 것과 같다', async () => {
    const body = `${FIRST}<hp:p xmlns:k="urn:k" id="1" pageBreak="1"><hp:run xmlns:m="urn:m" charPrIDRef="0"><k:memo><m:who>가온</m:who></k:memo><hp:t>둘째 쪽</hp:t><hp:t>뒤 글 ${'가'.repeat(80)}</hp:t></hp:run>${LINES}</hp:p>`
      + `<hp:p xmlns:k="urn:k" id="2" pageBreak="0"><hp:run charPrIDRef="0"><k:memo/><hp:t>${'나'.repeat(400)}</hp:t></hp:run><hp:run charPrIDRef="0"><k:memo/><hp:t>${'다'.repeat(400)}</hp:t></hp:run>${LINES}</hp:p>`;
    SPLIT_TUNING.big = Number.MAX_SAFE_INTEGER;
    const whole = await partsOf(body);
    SPLIT_TUNING.big = 100;
    const lazy = await partsOf(body);
    expect(whole.length).toBe(2);
    expect(whole[1]).toContain('<k:memo><m:who>가온</m:who></k:memo>');
    expect(whole[1]).not.toContain('linesegarray');
    expect(lazy).toEqual(whole);
  });
});
