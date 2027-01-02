/** 중간에 끊긴 파일을 넣었을 때의 글: 도장 그림이 끊겼는데 "(인)을 넣고 다시 하세요" 로, 끊긴 HWPX 는 엔진의 개발자용 글로 알리지 않는다 */
import { beforeAll, expect, it } from 'vitest';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hwpxToHwp, markdownToHwpx } from 'kordoc';
import JSZip from 'jszip';
import { call, setupEnv } from './doc-helpers.js';

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');
let env: ReturnType<typeof setupEnv>;
let doc: ArrayBuffer;
beforeAll(async () => {
  env = setupEnv();
  doc = await markdownToHwpx('# 확인서\n\n신청인 김가온 (인)\n');
});
const file = (name: string, bytes: Uint8Array) => {
  const path = join(env.work, name);
  writeFileSync(path, bytes);
  return path;
};

it('중간에 끊긴 도장 그림은 그림을 다시 받으라고 알리고 사본을 만들지 않는다', async () => {
  const path = file('확인서.hwpx', new Uint8Array(doc));
  const out = join(env.out, '확인서_날인.hwpx');
  await expect(call('seal', { path, image_path: file('끊긴 도장.png', PNG.subarray(0, 50)), anchor: '(인)', output_path: out })).rejects.toThrow('도장 그림 파일이 중간에 끊겨 있어');
  expect(existsSync(out)).toBe(false);
  expect(await call('seal', { path, image_path: file('도장.png', PNG), anchor: '(인)', output_path: out })).toMatchObject({ placed: 1 });
});

it('열 수 없는 HWPX 의 구조 검사는 할 일을 알린다', async () => {
  const check = async (name: string, bytes: Uint8Array) => call('validate_hwpx', { path: file(name, bytes) });
  const cut = await check('끊긴 문서.hwpx', new Uint8Array(doc).subarray(0, 3000));
  expect(cut).toMatchObject({ ok: false, issues: [{ message: expect.stringMatching(/저장이 끝나지 않은 파일/) }] });
  const other = await check('이름만.hwpx', new Uint8Array(await hwpxToHwp(doc)));
  expect(other).toMatchObject({ ok: false, issues: [{ message: expect.stringMatching(/내용은 HWPX 문서가 아닙니다/) }] });
  for (const r of [cut, other]) expect(r.issues[0].message).not.toMatch(/ZIP|to-hwpx|포맷|\u2014/);
  expect(await check('정상.hwpx', new Uint8Array(doc))).toEqual({ ok: true, issues: [] });
  // 열린 문서에서 찾은 문제는 엔진의 글 그대로
  const zip = await JSZip.loadAsync(doc);
  zip.remove('Contents/header.xml');
  const missing = await check('머리 없음.hwpx', await zip.generateAsync({ type: 'uint8array' }));
  expect(missing.ok).toBe(false);
  expect(JSON.stringify(missing.issues)).toContain('header.xml');
  expect(missing.issues[0].message).not.toMatch(/저장이 끝나지 않은 파일/);
});
