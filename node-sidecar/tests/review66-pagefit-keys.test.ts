/** 66차: 넘친 줄 당기기가 덩어리를 "구역:첫 문단 번호" 열쇠로, 못 당긴 쪽을 처음 잰 쪽 번호로 적었다.
 *  덩어리 A 끝 빈 줄을 지우면 뒤 덩어리 번호가 당겨져 옛 열쇠가 다른 덩어리를 가리켰다: 못 당긴 B 를 두 번(3·4쪽) 알리고
 *  당길 수 있는 C 는 말없이 건너뛰었다(사본 5쪽에 넘친 줄이 남음, 안내도 다시 하기도 없음) */
import { describe, expect, it, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { fitBytes, scanBytes } from '../src/core/page-fit/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const LINE = '가온시는 문서 업무 시간을 줄이려고 표준 서식과 자동 취합을 함께 도입하며 담당자 교육을 병행한다.';

/** A: nA 줄 + 끝 빈 줄 k 개 | B: 고정 줄 간격(줄일 수 없는) 긴 문단 k 개 | C: nC 줄. 덩어리 사이는 쪽 나누기 */
async function make(nA: number, k: number, bLen: number, nC: number): Promise<Uint8Array> {
  const A = Array.from({ length: nA }, (_, i) => `${i + 1}) ${LINE}`);
  const B = Array.from({ length: k }, (_, i) => `B${i + 1}: ` + Array.from({ length: bLen }, () => LINE).join(' '));
  const C = Array.from({ length: nC }, (_, i) => `C${i + 1}) ${LINE}`);
  const zip = await JSZip.loadAsync(await markdownToHwpx([...A, ...B, ...C].join('\n\n')));
  let head = await zip.file('Contents/header.xml')!.async('string');
  let sec = await zip.file('Contents/section0.xml')!.async('string');
  const pr = /<hp:p\b[^>]*paraPrIDRef="(\d+)"[^>]*><hp:run charPrIDRef="(\d+)"><hp:t>B1:/.exec(sec)!;
  const src = new RegExp(`<hh:paraPr\\b[^>]*\\sid="${pr[1]}"[\\s\\S]*?</hh:paraPr>`).exec(head)![0];
  const fixedId = String(Math.max(...[...head.matchAll(/<hh:paraPr\b[^>]*\sid="(\d+)"/g)].map((m) => Number(m[1]))) + 1);
  const fixedPr = src.replace(/(<hh:paraPr\b[^>]*\sid=")\d+"/, `$1${fixedId}"`)
    .replace(/<hh:lineSpacing type="PERCENT" value="\d+"/g, '<hh:lineSpacing type="FIXED" value="1600"')
    .replace(/(<hc:(?:prev|next)\b[^>]*\svalue=")\d+"/g, '$10"');
  head = head.replace('</hh:paraProperties>', `${fixedPr}</hh:paraProperties>`).replace(/(<hh:paraProperties\b[^>]*itemCnt=")(\d+)"/, (_m, a: string, c: string) => `${a}${Number(c) + 1}"`);
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run charPrIDRef="\d+"><hp:t>B\d+:)/g, (_m, a: string) => `<hp:p${a.replace(/paraPrIDRef="\d+"/, `paraPrIDRef="${fixedId}"`)}>`);
  sec = sec.replace(/<hp:p\b([^>]*)>(?=<hp:run charPrIDRef="\d+"><hp:t>(?:B1:|C1\)))/g, (_m, a: string) => `<hp:p${a.replace(/\spageBreak="\d"/, '')} pageBreak="1">`);
  const blank = `<hp:p paraPrIDRef="${pr[1]}" styleIDRef="0" pageBreak="0" columnBreak="0" merged="0"><hp:run charPrIDRef="${pr[2]}"/></hp:p>`;
  const at = sec.search(/<hp:p\b[^>]*>(?=<hp:run charPrIDRef="\d+"><hp:t>B1:)/);
  sec = sec.slice(0, at) + blank.repeat(k) + sec.slice(at);
  zip.file('Contents/header.xml', head);
  zip.file('Contents/section0.xml', sec);
  return new Uint8Array(await zip.generateAsync({ type: 'uint8array' }));
}

const kinds = (s: Awaited<ReturnType<typeof scanBytes>>) => s.findings.filter((f) => f.kind === 'spill').map((f) => `${f.page}${f.text ? '' : '(빈줄)'}`);

describe('넘친 줄 당기기: 빈 줄을 지운 뒤의 덩어리 열쇠', () => {
  it('빈 줄을 지워도 뒤 덩어리를 제대로 보고, 못 당긴 쪽은 마지막 쪽 번호로 한 번만 알린다', async () => {
    const doc = await make(39, 3, 14, 42);
    // 조건: 2쪽에 A 의 빈 줄만, 4쪽에 B(못 당김), 6쪽에 C(당길 수 있음)가 넘쳤다
    expect(kinds(await scanBytes(doc))).toEqual(['2(빈줄)', '4', '6']);
    const r = await fitBytes(doc, () => {});
    expect(r.result.changes.map((c) => c.kind)).toEqual(['blank', 'spill']);
    expect(r.result.pages_after).toBe(4);
    expect(r.result.notes).toHaveLength(1);
    expect(r.result.notes[0]).toMatch(/^3쪽에 넘어간 내용은/);
    // 사본에는 B 의 넘침만 남는다
    expect(kinds(await scanBytes(r.bytes!))).toEqual(['3']);
  }, 120_000);
});
