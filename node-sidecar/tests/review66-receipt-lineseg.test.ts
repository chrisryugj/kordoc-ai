/** 66차: 기관 지출조서 서식에 값을 넣을 때 글이 바뀐 문단의 줄 배치 캐시(linesegarray)를 지운다.
 *  한글이 저장한 서식이면 옛 글 길이의 줄 하나가 남아, 긴 품목 이름이 kordoc 조판(미리보기·PDF)에서 한 줄에 눌려 그려졌다 */
import { describe, it, expect, vi } from 'vitest';
import JSZip from 'jszip';
import { markdownToHwpx } from 'kordoc';
import { fillTemplate } from '../src/core/receipt/template.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<object>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const SEG = '<hp:linesegarray><hp:lineseg textpos="0" vertpos="0" vertsize="1000" textheight="1000" baseline="850" spacing="600" horzpos="0" horzsize="12944" flags="393216"/></hp:linesegarray>';

describe('지출조서 서식 채우기의 줄 배치', () => {
  it('값을 넣은 문단의 linesegarray 는 지우고, 손대지 않은 문단은 둔다', async () => {
    const md = ['# 지출조서', '', '그대로 둘 문단', '', '| 연번 | 일자 | 적요 | 금액 |', '| --- | --- | --- | --- |', '| 1 |  |  |  |', '| 합계 |  |  |  |', ''].join('\n');
    const zip = await JSZip.loadAsync(await markdownToHwpx(md));
    const name = Object.keys(zip.files).find((n) => /section0\.xml$/.test(n))!;
    // 한글이 저장한 서식처럼 문단마다 줄 배치 캐시를 넣는다
    zip.file(name, (await zip.file(name)!.async('string')).replace(/<\/hp:p>/g, `${SEG}</hp:p>`));
    const form = await zip.generateAsync({ type: 'uint8array' });
    const long = '사무용품(복사용지 A4 10박스·토너 2개·파일철 30권) 구입';
    const r = await fillTemplate(form, [{ field: 'seq' }, { field: 'date' }, { field: 'purpose' }, { field: 'amount' }], [{ seq: '1', date: '2026. 11. 4.', purpose: long, amount: '1,234,000' }], { amount: '1,234,000' });
    const xml = await (await JSZip.loadAsync(r.bytes)).file(name)!.async('string');
    const para = (needle: string) => { const at = xml.indexOf(needle); return xml.slice(xml.lastIndexOf('<hp:p ', at), xml.indexOf('</hp:p>', at)); };
    expect(para(long.slice(0, 8))).not.toContain('linesegarray');
    expect(para('2026. 11. 4.')).not.toContain('linesegarray');
    expect(para('그대로 둘 문단')).toContain('linesegarray');
  });
});
