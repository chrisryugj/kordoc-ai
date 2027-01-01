/** 결재 전 점검: 인쇄하면 흐릴 그림과 읽기 어려운 작은 글자를 쪽 번호와 함께 알린다 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import sharp from 'sharp';
import { hwpxToHwp, markdownToHwpx } from 'kordoc';
import type { PrecheckResult } from '../src/types/rpc-contract.js';
import { pixelSize, printFindings, scanPrint } from '../src/core/gongmun/print-check.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const picture = (w: number, h: number, format: 'png' | 'jpeg' | 'gif' = 'png') =>
  sharp({ create: { width: w, height: h, channels: 3, background: '#3366cc' } }).toFormat(format).toBuffer();

const symbol = (id: string, b: Buffer) => `<symbol id="${id}" viewBox="0 0 100 100" preserveAspectRatio="none"><image width="100" height="100" preserveAspectRatio="none" href="data:image/png;base64,${b.toString('base64')}"/></symbol>`;
const use = (id: string, w: number, h: number) => `<use href="#${id}" x="10" y="20" width="${w}" height="${h}"/>`;
const scan = (svg: string) => scanPrint(svg, 1, new Map());

describe('인쇄 상태: 그림', () => {
  it('픽셀 수를 그림 머리에서 읽는다', async () => {
    for (const f of ['png', 'jpeg', 'gif'] as const) expect(pixelSize(await picture(300, 200, f))).toEqual([300, 200]);
    const bmp = Buffer.alloc(54);
    bmp.write('BM', 0, 'latin1');
    bmp.writeInt32LE(300, 18);
    bmp.writeInt32LE(-200, 22);
    expect(pixelSize(bmp)).toEqual([300, 200]);
    expect(pixelSize(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'))).toBeUndefined();
    expect(pixelSize(Buffer.alloc(3))).toBeUndefined();
  });

  it('제 크기보다 늘려 넣은 그림만 걸린다', async () => {
    const s = symbol('bin0', await picture(300, 200));
    // 300px 를 450pt(15.9cm)로: 48dpi
    expect(scan(s + use('bin0', 450, 300))).toMatchObject([{ kind: 'picture', dpi: 48, px: [300, 200] }]);
    // 제 크기(96dpi)와 작은 로고
    expect(scan(s + use('bin0', 225, 150))).toEqual([]);
    expect(scan(symbol('bin0', await picture(94, 33)) + use('bin0', 95, 33))).toEqual([]);
    // 한 색 바탕으로 쓴 8×8 그림
    expect(scan(symbol('bin0', await picture(8, 8)) + use('bin0', 450, 300))).toEqual([]);
  });

  it('자른 그림은 보이는 부분의 픽셀로, 묶음 안의 그림은 그려진 크기로 본다', async () => {
    const s = symbol('bin0', await picture(1200, 800));
    // 온 그림은 1200px 이지만 그 가운데 1/4 폭(300px)만 450pt 로 보인다
    const cut = `<svg x="0" y="0" width="450" height="300" viewBox="0 0 225 150" preserveAspectRatio="none">${use('bin0', 900, 600)}</svg>`;
    expect(scan(s + cut)).toMatchObject([{ dpi: 48, px: [300, 200] }]);
    const small = symbol('bin0', await picture(300, 200));
    expect(scan(`${small}<g transform="matrix(0.5 0 0 0.5 0 0)">${use('bin0', 450, 300)}</g>`)).toEqual([]);
    expect(scan(`${small}<g transform="matrix(0.5 0 0 0.5 0 0)"><path/></g>${use('bin0', 450, 300)}`)).toHaveLength(1);
  });

  it('쪽마다 되풀이되는 그림은 한 번, 여섯째부터는 수만 알린다', () => {
    const at = (page: number, id: string) => ({ kind: 'picture' as const, page, id, px: [300, 200] as [number, number], cm: [15.875, 10.58] as [number, number], dpi: 48 });
    expect(printFindings([at(1, 'bin0'), at(2, 'bin0')])).toHaveLength(1);
    expect(printFindings([at(1, 'bin0')])[0].message).toBe('300×200픽셀 그림을 15.9×10.6cm로 늘려 넣어 인쇄하면 흐리게 나옵니다(48dpi). 더 큰 원본 그림으로 바꿔 넣으세요.');
    const many = printFindings(Array.from({ length: 7 }, (_, i) => at(i + 1, `bin${i}`)));
    expect(many).toHaveLength(6);
    expect(many[5].message).toContain('2장 더');
  });
});

describe('인쇄 상태: 작은 글자', () => {
  const text = (size: number, t: string, extra = '') => `<text x="1" y="2" font-size="${size}"${extra}>${t}</text>`;
  it('6pt 아래 글을 알리고, 첨자·숨긴 글자·몇 글자는 두다', () => {
    expect(scan(text(5, '점검 및 실적을 기재하십시오'))).toMatchObject([{ kind: 'small', size: 5, text: '점검 및 실적을 기재하십시오' }]);
    expect(scan(text(6, '점검 및 실적을 기재하십시오'))).toEqual([]);
    expect(scan(text(1, '숨긴 제목은 다른 알림의 몫입니다'))).toEqual([]);
    expect(scan(text(5, '담당'))).toEqual([]);
    expect(scan(text(5, '1)').repeat(20))).toEqual([]);
    // 줄여 그린 글자: 10pt 를 절반 높이로
    expect(scan(text(10, '점검 및 실적을 기재하십시오', ' transform="matrix(0.5 0 0 0.5 0 0)"'))).toMatchObject([{ size: 5 }]);
  });
});

describe('결재 전 점검', () => {
  const doc = async (name: string, small = false): Promise<string> => {
    const buf = await markdownToHwpx('현장 점검 결과\n\n![현장](a.png)\n\n담당자 연락처는 010-2345-6789 입니다.', { images: { 'a.png': new Uint8Array(await picture(600, 400)) } });
    const zip = await JSZip.loadAsync(buf);
    const bin = Object.keys(zip.files).find((f) => /^BinData\/.*\.png$/i.test(f))!;
    zip.file(bin, await picture(300, 200));
    if (small) {
      const head = await zip.file('Contents/header.xml')!.async('string');
      zip.file('Contents/header.xml', Buffer.from(head.replace(/(<hh:charPr\b[^>]* height=")\d+"/g, '$1500"'), 'utf8'));
    }
    const path = join(env.work, name);
    writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
    return path;
  };
  const printed = (r: PrecheckResult) => r.items.filter((f) => f.rule.startsWith('PRINT_'));

  it('HWPX 와 HWP 에서 흐릴 그림을 쪽 번호와 함께 알린다', async () => {
    const path = await doc('그림.hwpx');
    const r = await call<PrecheckResult>('precheck', { path });
    expect(r.checked).toContain('인쇄 상태');
    expect(printed(r)).toMatchObject([{ rule: 'PRINT_PICTURE', severity: 'warning', category: '인쇄 상태', page: 1 }]);
    const hwp = join(env.work, '그림.hwp');
    writeFileSync(hwp, Buffer.from(await hwpxToHwp(readFileSync(path))));
    expect(printed(await call<PrecheckResult>('precheck', { path: hwp }))).toMatchObject([{ rule: 'PRINT_PICTURE', page: 1 }]);
  });

  it('작은 글자의 발췌에서도 전화번호를 가린다', async () => {
    const r = await call<PrecheckResult>('precheck', { path: await doc('작은 글자.hwpx', true) });
    const [item] = printed(r).filter((f) => f.rule === 'PRINT_SMALL_TEXT');
    expect(item).toMatchObject({ severity: 'info', page: 1 });
    expect(item.context).toContain('현장 점검 결과');
    expect(JSON.stringify(item)).not.toContain('010-2345-6789');
  });
});
