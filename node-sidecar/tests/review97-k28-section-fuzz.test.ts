/** 구역 XML 을 손으로 훑는 길(xml-kids)과 DOM 으로 통째로 세운 길을 무작위 구역으로 견준다 (97차 k28)
 *
 *  6회차가 한글 나누기·서식 읽기에서 구역을 통째로 DOM 으로 세우지 않게 바꿨다(태그 여닫음 깊이만 세어 범위를 찾고 조각마다 세운다).
 *  XML 을 손으로 훑는 코드는 드문 꼴에서 틀린다: 씨앗으로 만든 구역(fixtures/section-fuzz)마다
 *   (1) 훑어 찾은 바로 아래 노드의 범위·이름이 DOM 의 자식과 같은지,
 *   (2) 문턱을 없애 통째로 세운 나누기·서식 읽기와 문턱을 낮춰 잘게 나눠 세운 것이 글자 하나까지 같은지 본다.
 *  벌 수는 KORDOC_FUZZ 로 늘린다(기본 200벌. 고칠 때는 수천 벌로 돌린다) */

import { describe, it, expect, afterEach } from 'vitest';
import { readFileSync } from 'node:fs';
import JSZip from 'jszip';
import { DOMParser, XMLSerializer } from '@xmldom/xmldom';
import { splitHwpx, SPLIT_TUNING, type SplitMode } from '../src/core/merge/hwpx-split.js';
import { readHwpx, READ_TUNING } from '../src/core/style/hwpx-read.js';
import { xmlKids, xmlRoot } from '../src/core/files/xml-kids.js';
import { genSection } from './fixtures/section-fuzz.js';
import { sample } from './doc-helpers.js';

const COUNT = Number(process.env.KORDOC_FUZZ) || 200;
const BASE = readFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx'));
const TUNING = [SPLIT_TUNING.big, READ_TUNING.big];
afterEach(() => { [SPLIT_TUNING.big, READ_TUNING.big] = TUNING; });

const oddOf = (seed: number) => [0, 0.05, 0.15, 0.3][seed % 4];
const quiet = { onError: () => {} };

/** 구역 하나(셋에 하나는 둘·셋)를 무작위 글로 바꾼 문서 */
async function docOf(seed: number): Promise<Uint8Array> {
  const zip = await JSZip.loadAsync(BASE);
  // 열에 하나는 BOM 을 붙인다 (항목 글을 읽을 때 뗀다)
  zip.file('Contents/section0.xml', (seed % 10 === 0 ? '\ufeff' : '') + genSection(seed, { odd: oddOf(seed) }));
  if (seed % 3 === 0) {
    let hpf = await zip.file('Contents/content.hpf')!.async('string');
    for (const n of seed % 2 ? [1] : [1, 2]) {
      zip.file(`Contents/section${n}.xml`, genSection(seed * 7919 + n, { odd: oddOf(seed) }));
      hpf = hpf.replace(/(<opf:item id="section0"[^>]*\/>)/, `$1<opf:item id="section${n}" href="Contents/section${n}.xml" media-type="application/xml"/>`)
        .replace(/(<opf:itemref idref="section0"[^>]*\/>)/, `$1<opf:itemref idref="section${n}" linear="yes"/>`);
    }
    zip.file('Contents/content.hpf', hpf);
  }
  return new Uint8Array(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
}

async function splitShape(bytes: Uint8Array, mode: SplitMode) {
  try {
    const r = await splitHwpx(bytes, mode);
    const sections: string[] = [];
    for (const p of r.parts) sections.push(await (await JSZip.loadAsync(p)).file('Contents/section0.xml')!.async('string'));
    return { titles: r.titles, pageBreaks: r.pageBreaks, sections };
  } catch (e) { return { error: (e as Error).message }; }
}
const styleShape = async (bytes: Uint8Array) => { const d = await readHwpx(bytes); return JSON.stringify({ ...d, fills: [...d.fills] }); };

describe(`무작위 구역 ${COUNT}벌: 손으로 훑은 것과 DOM 이 같다`, () => {
  it('바로 아래 노드의 범위·이름이 DOM 의 자식과 같고, 조각을 뿌리로 감싸 세워 다시 쓴 글이 통째로 세워 쓴 글과 같다', () => {
    const parser = new DOMParser(quiet);
    const ser = new XMLSerializer();
    let elements = 0;
    for (let seed = 1; seed <= COUNT; seed++) {
      const xml = genSection(seed, { odd: oddOf(seed) });
      const root = xmlRoot(xml);
      const dom = parser.parseFromString(xml, 'text/xml').documentElement!;
      expect(root.name, `씨앗 ${seed}`).toBe(dom.nodeName);
      const open = xml.slice(root.start, root.openEnd);
      const names: string[] = [];
      let pieces = '';
      for (const k of xmlKids(xml, root.openEnd, root.closeStart)) {
        if (k.name) names.push(k.name);
        const w = parser.parseFromString(`${open}${xml.slice(k.start, k.end)}</${root.name}>`, 'text/xml').documentElement!;
        for (let n = w.firstChild; n; n = n.nextSibling) pieces += ser.serializeToString(n);
      }
      const domNames: string[] = [];
      let whole = '';
      for (let n = dom.firstChild; n; n = n.nextSibling) { if (n.nodeType === 1) domNames.push(n.nodeName); whole += ser.serializeToString(n); }
      expect(names, `씨앗 ${seed}`).toEqual(domNames);
      expect(pieces === whole, `씨앗 ${seed}: 조각마다 세워 쓴 글이 통째로 세워 쓴 글과 다르다`).toBe(true);
      elements += names.length;
    }
    expect(elements).toBeGreaterThan(COUNT * 2);
  }, 600_000);

  it('한글 나누기: 통째로 세운 조각과 잘게 나눠 세운 조각이 글자 하나까지 같다 (방식 셋)', async () => {
    let split = 0;
    for (let seed = 1; seed <= COUNT; seed++) {
      const bytes = await docOf(seed);
      for (const mode of ['pagebreak', 'section', 'auto'] as const) {
        SPLIT_TUNING.big = Number.MAX_SAFE_INTEGER;
        const whole = await splitShape(bytes, mode);
        SPLIT_TUNING.big = 60 + (seed % 5) * 60;
        const lazy = await splitShape(bytes, mode);
        if (JSON.stringify(lazy) !== JSON.stringify(whole)) expect(lazy, `씨앗 ${seed} ${mode}`).toEqual(whole);
        if (!('error' in whole)) split++;
      }
    }
    expect(split).toBeGreaterThan(COUNT / 2);
  }, 900_000);

  it('서식 읽기: 통째로 세워 읽은 결과와 잘게 나눠 세워 읽은 결과가 같다', async () => {
    let paras = 0;
    for (let seed = 1; seed <= COUNT; seed++) {
      const bytes = await docOf(seed);
      READ_TUNING.big = Number.MAX_SAFE_INTEGER;
      const whole = await styleShape(bytes);
      READ_TUNING.big = 60 + (seed % 5) * 60;
      const lazy = await styleShape(bytes);
      expect(lazy === whole, `씨앗 ${seed}: 서식 읽기 결과가 다르다`).toBe(true);
      paras += whole.length;
    }
    expect(paras).toBeGreaterThan(0);
  }, 900_000);
});
