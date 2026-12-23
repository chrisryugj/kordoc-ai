/** 서식 읽기: 이름공간을 새로 선언한 큰 요소는 자식만 따로 세우지 않는다 (97차 k28)
 *
 *  6회차가 큰 요소(25만 6천 자 넘음)를 자식 묶음 단위로 구역 뿌리에 감싸 세우게 바꿨다. 그 요소가 제 여는 태그에서 이름공간을 선언하면
 *  (xmlns:k="…") 자식만 따로 세울 때 그 선언이 없어 "NamespaceError: prefix is non-null and namespace is null" 로 서식 읽기가 실패했다.
 *  나누기(hwpx-split)는 같은 꼴을 통째로 세운다. */

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { readHwpx, READ_TUNING } from '../src/core/style/hwpx-read.js';
import { xmlRoot } from '../src/core/files/xml-kids.js';
import { sample } from './doc-helpers.js';

const BIG = READ_TUNING.big;
afterEach(() => { READ_TUNING.big = BIG; });

/** 견본 구역 끝에 문단을 붙인 문서 */
async function withPara(para: string): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx')));
  const x = await zip.file('Contents/section0.xml')!.async('string');
  const root = xmlRoot(x);
  zip.file('Contents/section0.xml', x.slice(0, root.closeStart) + para + x.slice(root.closeStart));
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}
const cell = (r: number) => `<hp:tr><hp:tc borderFillIDRef="1"><hp:subList><hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:t>칸 ${r}</hp:t></hp:run></hp:p></hp:subList><hp:cellAddr colAddr="0" rowAddr="${r}"/></hp:tc></hp:tr>`;
const rows = Array.from({ length: 40 }, (_, r) => cell(r)).join('');
const read = async (bytes: Uint8Array) => { const d = await readHwpx(bytes); return { ...d, fills: [...d.fills] }; };

describe('서식 읽기: 이름공간을 새로 선언한 큰 요소', () => {
  it.each([
    ['표가 접두사를 선언하고 그 접두사의 자식을 가진 문서', `<hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><hp:tbl xmlns:k="urn:k" id="1" rowCnt="40" colCnt="1"><k:memo k:by="가온"/>${rows}</hp:tbl></hp:run></hp:p>`],
    ['run 이 기본 이름공간을 바꾼 요소를 품은 문서', `<hp:p id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><box xmlns="urn:d"><item/></box><hp:tbl id="1" rowCnt="40" colCnt="1">${rows}</hp:tbl></hp:run></hp:p>`],
    ['문단이 접두사를 선언한 문서', `<hp:p xmlns:k="urn:k" id="0" paraPrIDRef="0"><hp:run charPrIDRef="0"><k:memo/><hp:tbl id="1" rowCnt="40" colCnt="1">${rows}</hp:tbl></hp:run></hp:p>`],
  ])('%s: 잘게 나눠 세워도 읽히고 통째로 세워 읽은 결과와 같다', async (_name, para) => {
    const bytes = await withPara(para);
    READ_TUNING.big = Number.MAX_SAFE_INTEGER;
    const whole = await read(bytes);
    expect(whole.tables.at(-1)?.cells.length).toBe(40);
    READ_TUNING.big = 300;
    expect(await read(bytes)).toEqual(whole);
  });
});
