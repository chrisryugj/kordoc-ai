/** 50차 리뷰: 편집기·문서 편집 저장
 *  M1 문서 편집 "덮어쓰기"가 한글 편집기 판을 백업 없이 지움 · L2 연 경로와 저장 경로의 글자 꼴(NFD·NFC) ·
 *  L3 엔진이 다시 켜진 뒤 표 다시 받기가 한 번 실패한 세션 · L7 앞 문서 원본 바이트를 쥐고 있음 */

import { copyFileSync, readFileSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import init, { HwpDocument } from '@rhwp/core';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});
const b64 = (b: Uint8Array | string) => Buffer.from(b).toString('base64');
function blankHwp(t: string): Uint8Array {
  const doc = HwpDocument.createEmpty();
  doc.createBlankDocument();
  doc.insertText(0, 0, 0, t);
  const b = doc.exportHwp();
  doc.free();
  return b;
}
const hwpSave = () => import('../src/core/hwp-save/index.js');

describe('M1 문서 편집 덮어쓰기', () => {
  it('앱의 한글 편집기가 저장한 판을 문서 편집 "덮어쓰기"로 덮을 때 그 판을 백업으로 남긴다', async () => {
    const env = setupEnv();
    const { editorOpen, editorWrite } = await hwpSave();
    const src = join(env.work, '보고서.hwpx');
    copyFileSync(sample('취합/교육수요조사서_총무과.hwpx'), src);
    const s = await call('edit_open', { input_path: src });
    const F = (await call('edit_save', { session_id: s.session_id, output_path: join(env.out, '보고서_편집.hwpx'), fresh: true })).output_path as string;
    // 같은 파일을 앱의 한글 편집기로 열어 고쳐 저장 (editor_write: editor-written.json 에 "앱이 쓴 판"으로 적힌다)
    const o = await editorOpen(F);
    const editorBytes = Buffer.concat([readFileSync(F), Buffer.from('<!-- 한글 편집기에서 고친 판 -->')]);
    await editorWrite({ path: F, data_b64: b64(editorBytes), token: o.token, overwrite: true });
    await expect(call('edit_save', { session_id: s.session_id, output_path: F })).rejects.toThrow(/다른 프로그램에서 고쳐 저장한 파일/);
    // 화면 약속: "덮어쓰면 그쪽에서 고친 판은 백업으로만 남습니다"
    const r = await call('edit_save', { session_id: s.session_id, output_path: F, force: true });
    expect(r.backup_path, '덮어쓰기를 골랐는데 백업이 없다').toBeDefined();
    expect(readFileSync(r.backup_path).equals(editorBytes)).toBe(true);
    await call('edit_close', { session_id: s.session_id });
  }, 60_000);
});

describe('L2 경로 글자 꼴', () => {
  it.skipIf(process.platform !== 'darwin')('자소가 갈라진(NFD) 경로로 연 파일을 완성형(NFC) 경로로 저장해도 바깥 고침을 묻고, 앱이 쓴 판도 같은 파일로 본다', async () => {
    const { work } = setupEnv();
    const { CHANGED_OUTSIDE, editorOpen, editorWrite } = await hwpSave();
    const nfd = join(work, '주간 업무 보고.hwpx'.normalize('NFD'));
    const nfc = join(work, '주간 업무 보고.hwpx'.normalize('NFC'));
    writeFileSync(nfd, 'PK원본');
    expect(statSync(nfc).ino).toBe(statSync(nfd).ino); // 같은 파일 (APFS)
    const o = await editorOpen(nfd); // Finder 끌어 놓기·빠른 동작 경로
    writeFileSync(nfd, 'PK한글에서 고쳐 저장한 판');
    // 저장 창에서 친 이름(NFC): 같은 파일이니 묻는다
    await expect(editorWrite({ path: nfc, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(nfc, 'utf-8')).toBe('PK한글에서 고쳐 저장한 판');
    const forced = await editorWrite({ path: nfc, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true, force: true });
    expect(readFileSync(forced.backup_path!, 'utf-8')).toBe('PK한글에서 고쳐 저장한 판');
    // NFC 로 쓴 판을 NFD 경로로 다시 쓰면: 앱이 쓴 그대로라 묻지도, 백업을 또 만들지도 않는다
    const again = await editorWrite({ path: nfd, data_b64: b64('PK편집기 판 2'), token: o.token, overwrite: true });
    expect(again.backup_path).toBeUndefined();
  });
});

describe('L3 엔진이 다시 켜진 뒤 표 다시 받기가 한 번 실패한 세션', () => {
  it('HWPX: 옛 표로는 있는 파일을 묻지 않고 덮지 않고, 표를 다시 받아 저장하면 바깥 고침을 묻는다', async () => {
    const { work } = setupEnv();
    const before = await hwpSave();
    const P = join(work, '주간보고.hwpx');
    writeFileSync(P, 'PK원본');
    const o = await before.editorOpen(P);
    const known = o.mtime_ms!;
    vi.resetModules(); // 엔진 다시 켜짐: 연 표는 엔진 메모리에만 있어 사라진다
    const after = await hwpSave();
    // 다시 켜질 때의 표 다시 받기는 실패했고(파일을 잠깐 못 읽음) 그 뒤 바깥에서 고쳤다
    writeFileSync(P, 'PK한글에서 고친 판');
    utimesSync(P, new Date(), new Date(Date.now() + 5000));
    await expect(after.editorWrite({ path: P, data_b64: b64('PK편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(after.EDITOR_RECHECK_NEEDED);
    expect(readFileSync(P, 'utf-8')).toBe('PK한글에서 고친 판');
    // 화면(lib/editor-write)이 그 거절을 보고 앱이 알던 수정 시각으로 표를 다시 받아 한 번 더 저장한다: 새 표가 바깥 고침을 묻는다
    const re = await after.editorOpen(P, false, known);
    await expect(after.editorWrite({ path: P, data_b64: b64('PK편집기 판'), token: re.token, overwrite: true })).rejects.toThrow(after.CHANGED_OUTSIDE);
    const w = await after.editorWrite({ path: P, data_b64: b64('PK편집기 판'), token: re.token, overwrite: true, force: true });
    expect(readFileSync(w.backup_path!, 'utf-8')).toBe('PK한글에서 고친 판');
    // 없는 이름에 새로 쓰는 것(다른 이름으로 저장)은 옛 표로도 된다
    await expect(after.editorWrite({ path: join(work, '주간보고_수정.hwpx'), data_b64: b64('PK편집기 판'), token: o.token })).resolves.toBeTruthy();
  });

  it('HWP: "잠시 뒤 다시 저장하세요" 뒤 표를 다시 받으면 저장된다', async () => {
    const { work } = setupEnv();
    const before = await hwpSave();
    const P = join(work, '계획.hwp');
    const original = Buffer.from(blankHwp('원래'));
    writeFileSync(P, original);
    const o = await before.editorOpen(P);
    vi.resetModules();
    const after = await hwpSave();
    const data_b64 = b64(blankHwp('편집기에서 고침'));
    await expect(after.editorWrite({ path: P, data_b64, token: o.token, overwrite: true })).rejects.toThrow(after.EDITOR_REOPEN_NEEDED);
    const re = await after.editorOpen(P, false, o.mtime_ms);
    const w = await after.editorWrite({ path: P, data_b64, token: re.token, overwrite: true });
    expect(w.backup_path).toBe(`${P}.bak`);
    expect(readFileSync(P).equals(original)).toBe(false);
  });
});

describe('L7 연 표가 쥔 원본 바이트', () => {
  it('새 문서를 열면 앞 문서 원본을 놓고, 앞 문서 표로 HWP 를 저장하면 표를 다시 받게 한다', async () => {
    const { work } = setupEnv();
    const { EDITOR_REOPEN_NEEDED, editorOpen, editorWrite } = await hwpSave();
    // 큰 문서 대신 합성: 원리만 (101MB 문서 8개를 차례로 열면 809MB 를 쥐고 있었다)
    const A = join(work, '가.hwp'), B = join(work, '나.hwp');
    writeFileSync(A, blankHwp('가 문서'));
    writeFileSync(B, blankHwp('나 문서'));
    const oa = await editorOpen(A);
    const ob = await editorOpen(B);
    // 앞 문서(가)의 원본은 놓았다: 보정 없이 쓰지 않고 다시 받으라고 한다
    await expect(editorWrite({ path: A, data_b64: b64(blankHwp('가 고침')), token: oa.token, overwrite: true })).rejects.toThrow(EDITOR_REOPEN_NEEDED);
    // 지금 문서(나)는 그대로 저장된다
    await expect(editorWrite({ path: B, data_b64: b64(blankHwp('나 고침')), token: ob.token, overwrite: true })).resolves.toBeTruthy();
    // PDF 가져오기를 취소해 앞 문서로 돌아온 때: 화면이 표를 다시 받아 저장한다
    const ra = await editorOpen(A, false, oa.mtime_ms);
    await expect(editorWrite({ path: A, data_b64: b64(blankHwp('가 고침')), token: ra.token, overwrite: true })).resolves.toBeTruthy();
  });
});
