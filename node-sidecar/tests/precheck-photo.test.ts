/** 결재 전 점검: 문서 속 사진에 남은 촬영 위치를 알리고, 주소를 켠 가리기가 그 위치를 지운다 */

import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { findPhotoLocations, hwpxToHwp, markdownToHwpx } from 'kordoc';
import type { PrecheckResult, RedactResult } from '../src/types/rpc-contract.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const XMP = (at: string) => Buffer.from(`http://ns.adobe.com/xap/1.0/\0<rdf:Description ${at} tiff:Make="A"/>`);
/** XMP 조각 하나만 든 JPEG */
const jpeg = (at: string): Buffer => {
  const body = XMP(at);
  const head = Buffer.from([0xff, 0xd8, 0xff, 0xe1, 0, 0]);
  head.writeUInt16BE(body.length + 2, 4);
  return Buffer.concat([head, body, Buffer.from([0xff, 0xda, 0x00, 0x02, 0x11, 0x22, 0xff, 0xd9])]);
};
const LOCATED = 'exif:GPSLatitude="37,32.5N" exif:GPSLongitude="127,4.9E"';

async function docWith(name: string, pictures: Buffer[]): Promise<string> {
  const zip = await JSZip.loadAsync(await markdownToHwpx('현장 점검 결과\n\n도로 파손 2곳을 확인하였습니다.'));
  pictures.forEach((data, i) => zip.file(`BinData/image${i + 1}.jpg`, data));
  const path = join(env.work, name);
  writeFileSync(path, await zip.generateAsync({ type: 'nodebuffer' }));
  return path;
}
const photoItems = (r: PrecheckResult) => r.items.filter((f) => f.rule === 'PRIVACY_PHOTO_LOCATION');

describe('결재 전 점검: 사진의 촬영 위치', () => {
  it('위치가 남은 사진의 수를 알리고 좌표는 싣지 않는다', async () => {
    const r = await call<PrecheckResult>('precheck', { path: await docWith('사진.hwpx', [jpeg(LOCATED), jpeg(LOCATED), jpeg('')]) });
    expect(r.checked).toContain('사진의 촬영 위치');
    expect(photoItems(r)).toHaveLength(1);
    expect(photoItems(r)[0]).toMatchObject({ severity: 'warning', category: '개인정보' });
    expect(photoItems(r)[0].message).toMatch(/^사진 2장에 찍은 곳의 위치/);
    expect(JSON.stringify(r)).not.toMatch(/37,32|127,4/);
  });

  it('위치가 없는 사진과 HWP 문서는 지적이 없다', async () => {
    const plain = await docWith('위치 없음.hwpx', [jpeg('')]);
    expect(photoItems(await call<PrecheckResult>('precheck', { path: plain }))).toEqual([]);
    const hwp = join(env.work, '위치 없음.hwp');
    writeFileSync(hwp, Buffer.from(await hwpxToHwp(readFileSync(plain))));
    const r = await call<PrecheckResult>('precheck', { path: hwp });
    expect(r.checked).toContain('사진의 촬영 위치');
    expect(photoItems(r)).toEqual([]);
  });

  it('글에 가릴 것이 없어도 주소를 켜고 가리면 위치가 지워진다', async () => {
    const path = await docWith('가리기.hwpx', [jpeg(LOCATED)]);
    const r = await call<RedactResult>('redact', { path, rules: ['address'] });
    expect(r.output_path).toBeTruthy();
    const out = readFileSync(r.output_path!);
    expect(await findPhotoLocations(new Uint8Array(out).buffer as ArrayBuffer)).toEqual([]);
    expect(photoItems(await call<PrecheckResult>('precheck', { path: r.output_path! }))).toEqual([]);
  });
});
