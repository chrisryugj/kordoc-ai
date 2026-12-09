/** HWP 저장 보정 (core/hwp-save) — 합성 레코드로 보정 규칙, 실제 엔진으로 열기·저장, 코퍼스가 있으면 한컴 문서 왕복 */
import { chmodSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as CFB from 'cfb';
import init, { HwpDocument } from '@rhwp/core';
import { TAG, ctrlId, inlineControls, readHwp5, readRecords, writeHwp5, writeRecord, type Hwp5 } from '../src/core/hwp-save/hwp5.js';
import { fillTabWidths, hasZeroWidthTabs, restoreFieldKinds, restoreSectionTails, tailStart } from '../src/core/hwp-save/fixups.js';
import { CHANGED_OUTSIDE, EDITOR_RECHECK_NEEDED, EDITOR_REOPEN_NEEDED, editorOpen, editorWrite, fixHwp, nameByBytes } from '../src/core/hwp-save/index.js';
import { BACKUP_FAILED, writeWithBackup } from '../src/core/files/backup.js';

const require = createRequire(import.meta.url);
beforeAll(async () => {
  await init({ module_or_path: readFileSync(join(dirname(require.resolve('@rhwp/core')), 'rhwp_bg.wasm')) });
});

const rec = (tag: number, level: number, data: Buffer | string = '') => writeRecord(tag, level, Buffer.isBuffer(data) ? data : Buffer.from(data));
/** 컨트롤 ID 4글자를 레코드·글자 바이트로 (거꾸로) */
const id = (s: string) => Buffer.from([...s].reverse().join(''), 'latin1');
/** 확장 컨트롤 글자 하나 (코드 + ID + 8바이트 + 코드 = 16바이트) */
const inlineCtrl = (code: number, idStr: string) => {
  const b = Buffer.alloc(16);
  b.writeUInt16LE(code, 0);
  id(idStr).copy(b, 2);
  b.writeUInt16LE(code, 14);
  return b;
};
const text = (s: string) => Buffer.from(s, 'utf16le');
const fake = (sections: Record<string, Buffer>): Hwp5 => ({ cfb: null as never, compressed: false, sections: new Map(Object.entries(sections)) });

describe('hwp5 레코드', () => {
  it('머리·큰 레코드를 그대로 읽고 쓴다', () => {
    const big = Buffer.alloc(5000, 7);
    const buf = Buffer.concat([rec(TAG.PARA_HEADER, 0, 'ab'), rec(TAG.PARA_TEXT, 1, big)]);
    const rs = readRecords(buf);
    expect(rs.map((r) => [r.tag, r.level, r.data.length])).toEqual([[66, 0, 2], [67, 1, 5000]]);
    expect(Buffer.concat(rs.map((r) => r.raw)).equals(buf)).toBe(true);
    expect(ctrlId(id('secd'))).toBe('secd');
  });

  it('다시 쓴 CFB 의 FAT·미니 FAT 남는 칸은 FREESECT (ENDOFCHAIN 이면 rhwp 재저장 때 스트림을 잃는다)', () => {
    const c = CFB.utils.cfb_new();
    const head = Buffer.alloc(256);
    CFB.utils.cfb_add(c, '/FileHeader', head);
    CFB.utils.cfb_add(c, '/PrvText', Buffer.from('미리보기', 'utf16le'));
    CFB.utils.cfb_add(c, '/BodyText/Section0', Buffer.concat([rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, text('본문'))]));
    const h = readHwp5(new Uint8Array(CFB.write(c, { type: 'buffer' }) as Buffer));
    const bytes = Buffer.from(writeHwp5(h, new Map([['BodyText/Section0', Buffer.alloc(6000, 1)]])));
    const size = 2 ** bytes.readUInt16LE(30);
    const sectors = (bytes.length - size) / size;
    const fat = bytes.subarray(size * (bytes.readUInt32LE(76) + 1), size * (bytes.readUInt32LE(76) + 2));
    for (let i = sectors; i < size / 4; i++) expect(fat.readUInt32LE(i * 4)).toBe(0xffffffff);
    expect(readHwp5(bytes).sections.get('BodyText/Section0')!.length).toBe(6000);
  });

  it('문단 글의 확장 컨트롤 글자만 16바이트로 센다', () => {
    const t = Buffer.concat([text('가'), inlineCtrl(9, '\0\0\0\0'), text('나'), inlineCtrl(3, '%%me'), text('\r')]);
    expect(inlineControls(t).map((c) => [c.code, c.at])).toEqual([[9, 2], [3, 20]]);
  });
});

describe('보정 규칙', () => {
  const para = (level = 0, body = '본문') => [rec(TAG.PARA_HEADER, level), rec(TAG.PARA_TEXT, level + 1, text(body))];
  const memoTail = [rec(TAG.MEMO_LIST, 1, 'm'), rec(TAG.LIST_HEADER, 1, 'l'), ...para(1, '메모')];

  it('구역 끝 묶음: 원본에만 있으면 끝에 되붙이고, 엔진이 지켰으면 그대로', () => {
    const orig = fake({ 'BodyText/Section0': Buffer.concat([...para(), ...para(), ...memoTail]) });
    const lost = Buffer.concat([...para(), ...para()]);
    expect(tailStart(readRecords(orig.sections.get('BodyText/Section0')!))).toBe(4);
    const changed = new Map<string, Buffer>();
    expect(restoreSectionTails(orig, fake({ 'BodyText/Section0': lost }), changed)).toEqual({ restored: 1, lost: false });
    expect(changed.get('BodyText/Section0')!.equals(orig.sections.get('BodyText/Section0')!)).toBe(true);
    const kept = new Map<string, Buffer>();
    expect(restoreSectionTails(orig, orig, kept).restored).toBe(0);
    // 묶음 여럿 중 일부만 남았으면 원본 묶음 전체로 바꾼다
    const part = new Map<string, Buffer>();
    expect(restoreSectionTails(orig, fake({ 'BodyText/Section0': Buffer.concat([...para(), ...para(), memoTail[0]]) }), part).restored).toBe(1);
    expect(part.get('BodyText/Section0')!.equals(orig.sections.get('BodyText/Section0')!)).toBe(true);
    // 문단 자기 아래의 수준 1 레코드(글·글자 모양)는 묶음이 아니다
    expect(tailStart(readRecords(Buffer.concat(para())))).toBe(-1);
    // 구역이 사라졌으면 되붙이지 못했다고 알린다
    expect(restoreSectionTails(orig, fake({}), new Map()).lost).toBe(true);
  });

  it('구역 끝 묶음: 본문에서 메모 필드를 지웠으면 메모 묶음은 되붙이지 않고 바탕쪽만 되붙인다', () => {
    const memoPara = [rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, Buffer.concat([inlineCtrl(3, '%%me'), text('본문'), inlineCtrl(4, '\0%me'), text('\r')]))];
    const master = [rec(TAG.LIST_HEADER, 1, 'b'), ...para(1, '바탕쪽')];
    const orig = fake({ 'BodyText/Section0': Buffer.concat([...memoPara, ...master, ...memoTail]) });
    // 메모를 지운 편집본: 묶음이 다 빠졌으면 바탕쪽만
    const noMemo = Buffer.concat([...para(), ...para()]);
    const c1 = new Map<string, Buffer>();
    expect(restoreSectionTails(orig, fake({ 'BodyText/Section0': noMemo }), c1).restored).toBe(1);
    expect(c1.get('BodyText/Section0')!.equals(Buffer.concat([noMemo, ...master]))).toBe(true);
    // 바탕쪽이 남았으면 할 일이 없다
    expect(restoreSectionTails(orig, fake({ 'BodyText/Section0': Buffer.concat([noMemo, ...master]) }), new Map()).restored).toBe(0);
    // 메모만 있던 문서에서 메모를 지웠으면 아무것도 붙이지 않는다
    const memoOnly = fake({ 'BodyText/Section0': Buffer.concat([...memoPara, ...memoTail]) });
    const c2 = new Map<string, Buffer>();
    expect(restoreSectionTails(memoOnly, fake({ 'BodyText/Section0': noMemo }), c2).restored).toBe(0);
    expect(c2.size).toBe(0);
    // 메모 필드가 남았으면(rhwp 0.8.7 은 글자 ID 를 '%unk' 로 씀) 메모 묶음까지 되붙인다
    const keptBody = Buffer.concat([rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, Buffer.concat([inlineCtrl(3, '%unk'), text('고친 본문'), inlineCtrl(4, '\0%me'), text('\r')]))]);
    const c3 = new Map<string, Buffer>();
    expect(restoreSectionTails(orig, fake({ 'BodyText/Section0': keptBody }), c3).restored).toBe(1);
    expect(c3.get('BodyText/Section0')!.equals(Buffer.concat([keptBody, ...master, ...memoTail]))).toBe(true);
  });

  it('필드 글자 종류: 컨트롤 레코드 내용이 같은 짝의 원본 글자 ID 로 되돌린다', () => {
    const header = Buffer.concat([id('%unk'), Buffer.from([1, 2, 3, 4, 5, 6])]);
    const section = (inlineId: string) => Buffer.concat([
      rec(TAG.PARA_HEADER, 0),
      rec(TAG.PARA_TEXT, 1, Buffer.concat([text('앞'), inlineCtrl(3, inlineId), text('뒤'), inlineCtrl(4, '\0\0\0\0'), text('\r')])),
      rec(TAG.CTRL_HEADER, 1, header),
    ]);
    const changed = new Map<string, Buffer>();
    expect(restoreFieldKinds(fake({ 'BodyText/Section0': section('%%me') }), fake({ 'BodyText/Section0': section('%unk') }), changed)).toBe(1);
    expect(changed.get('BodyText/Section0')!.equals(section('%%me'))).toBe(true);
    // 원본도 글자와 레코드가 같으면 할 일이 없다
    expect(restoreFieldKinds(fake({ 'BodyText/Section0': section('%unk') }), fake({ 'BodyText/Section0': section('%unk') }), new Map())).toBe(0);
  });

  it('새 탭 폭: 폭 0 탭이 든 문단은 탭 폭을 모두 다시 잰다(밀린 폭 포함), 새 탭 종류는 왼쪽 탭', () => {
    const stored = inlineCtrl(9, '\0\0\0\0');
    stored.writeUInt32LE(2500, 2); // 앞 탭에서 밀려 온 폭
    stored.writeUInt16LE(0x0100, 6);
    const t = Buffer.concat([text('A'), inlineCtrl(9, '\0\0\0\0'), text('B'), stored, text('C\r')]);
    const out = fake({ 'BodyText/Section0': Buffer.concat([rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, t)]) });
    expect(hasZeroWidthTabs(out, new Map())).toBe(true);
    const changed = new Map<string, Buffer>();
    // 탭 글자 자리 1·3: 1 → 2 는 20px, 3 → 4 는 10px
    const x: Record<number, number> = { 1: 20, 2: 40, 3: 50, 4: 60 };
    expect(fillTabWidths(out, changed, (_s, _p, o) => ({ pageIndex: 0, y: 10, x: x[o] }), () => 'A\tB\tC')).toBe(2);
    const data = readRecords(changed.get('BodyText/Section0')!)[1].data;
    const tabs = inlineControls(data);
    expect(tabs.map((c) => data.readUInt32LE(c.at + 2))).toEqual([1500, 750]); // px × 75
    expect(tabs.map((c) => data.subarray(c.at + 6, c.at + 8).toString('hex'))).toEqual(['0001', '0001']);
    // 다음 줄로 넘어가는 탭은 재지 않는다
    expect(fillTabWidths(out, new Map(), (_s, _p, o) => ({ pageIndex: 0, y: o === 1 ? 10 : 30, x: 5 }), () => 'A\tB\tC')).toBe(0);
    // 엔진은 코드 포인트로 센다 (보조 평면 글자 뒤 탭)
    const t2 = Buffer.concat([text('A😀'), inlineCtrl(9, '\0\0\0\0'), text('B\r')]);
    const asked: number[] = [];
    fillTabWidths(fake({ 'BodyText/Section0': Buffer.concat([rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, t2)]) }), new Map(), (_s, _p, o) => { asked.push(o); return { pageIndex: 0, y: 0, x: o * 10 }; }, () => 'A😀\tB');
    expect(asked).toEqual([2, 3]);
    // 폭 0 탭이 없으면 엔진을 열 필요가 없다
    expect(hasZeroWidthTabs(fake({ 'BodyText/Section0': Buffer.concat([rec(TAG.PARA_HEADER, 0), rec(TAG.PARA_TEXT, 1, Buffer.concat([text('A'), stored, text('\r')]))]) }), new Map())).toBe(false);
  });
});

describe('복구 사본 이름', () => {
  it('바이트에 맞는 확장자로 — PDF 를 가져와 고치던 문서의 사본(HWPX)을 .pdf 이름으로 주면 편집기가 PDF 가져오기 창을 띄운다', () => {
    const zip = new Uint8Array([0x50, 0x4b, 3, 4, 0, 0]);
    const cfb = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
    expect(nameByBytes('받은 공문.pdf', zip)).toBe('받은 공문.hwpx');
    expect(nameByBytes('보고서.hwpx', zip)).toBe('보고서.hwpx');
    expect(nameByBytes('보고서.HWPX', zip)).toBe('보고서.HWPX');
    expect(nameByBytes('옛 문서.hwp', zip)).toBe('옛 문서.hwpx');
    expect(nameByBytes('이름없음', zip)).toBe('이름없음.hwpx');
    // 모르는 바이트는 이름 그대로
    expect(nameByBytes('문서.pdf', new Uint8Array([0x25, 0x50, 0x44, 0x46]))).toBe('문서.pdf');
    // 복합 문서 꼴만으로는 HWP 인지 알 수 없다 (판정은 isHwp5 가 한다): 이름을 망가뜨리지 않는지만 본다
    expect(nameByBytes('문서.hwp', cfb)).toBe('문서.hwp');
  });
});

describe('editor_open·editor_write (실제 엔진)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kordoc-hwp-save-'));
  // 편집기가 쓴 판 기록(editor-written.json)이 사용자 앱 데이터에 섞이지 않게
  beforeAll(() => { process.env.KORDOC_AI_DATA_DIR = join(dir, 'appdata'); });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  function blankHwp(t: string): Uint8Array {
    const doc = HwpDocument.createEmpty();
    doc.createBlankDocument();
    doc.insertText(0, 0, 0, t);
    const b = doc.exportHwp();
    doc.free();
    return b;
  }

  it('처음 덮어쓸 때만 .bak, 형식이 다른 바이트·사라진 표는 거절', async () => {
    const path = join(dir, '공문.hwp');
    writeFileSync(path, blankHwp('원래'));
    const o = await editorOpen(path);
    expect(o.tracked).toBe(false);
    const w1 = await editorWrite({ path, data_b64: Buffer.from(blankHwp('고침 1')).toString('base64'), token: o.token, overwrite: true });
    expect(w1.backup_path).toBe(`${path}.bak`);
    const w2 = await editorWrite({ path, data_b64: Buffer.from(blankHwp('고침 2')).toString('base64'), token: o.token, overwrite: true });
    expect(w2.backup_path).toBeUndefined();
    await expect(editorWrite({ path, data_b64: Buffer.from('PK..').toString('base64'), token: o.token, overwrite: true })).rejects.toThrow(/HWP 형식이 아닌/);
    await expect(editorWrite({ path, data_b64: Buffer.from(blankHwp('x')).toString('base64'), token: 'gone', overwrite: true })).rejects.toThrow(EDITOR_REOPEN_NEEDED);
  });

  it('다시 열어 저장할 때: 편집기가 쓴 판 그대로면 백업을 더 만들지 않고, 그 사이 바깥에서 고쳤으면 날짜 붙은 백업을 남긴다', async () => {
    const path = join(dir, '보고.hwp');
    writeFileSync(path, blankHwp('원래'));
    const o1 = await editorOpen(path);
    expect((await editorWrite({ path, data_b64: Buffer.from(blankHwp('편집기 1')).toString('base64'), token: o1.token, overwrite: true })).backup_path).toBe(`${path}.bak`);
    // 다음 실행에서 다시 열어 저장 — 디스크는 편집기가 쓴 판 그대로
    const o2 = await editorOpen(path);
    expect((await editorWrite({ path, data_b64: Buffer.from(blankHwp('편집기 2')).toString('base64'), token: o2.token, overwrite: true })).backup_path).toBeUndefined();
    // 그 뒤 한글에서 고쳐 저장(바깥 변경) → 다시 열어 저장하면 그 판을 날짜 백업으로
    writeFileSync(path, blankHwp('한글에서 한 달 고친 판'));
    // 빈 HWP 는 글과 상관없이 크기가 같아(12,800바이트) 빨리 돌면 수정 시각도 2ms 안이라 「앱이 쓴 판」으로 보였다(시험이 흔들림).
    // 실제 바깥 편집처럼 수정 시각을 뒤로 옮긴다
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    const o3 = await editorOpen(path);
    const w3 = await editorWrite({ path, data_b64: Buffer.from(blankHwp('편집기 3')).toString('base64'), token: o3.token, overwrite: true });
    expect(w3.backup_path).toMatch(/보고\.hwp\.\d{8}-\d{6}\.bak$/);
    expect(readFileSync(w3.backup_path!)).toEqual(Buffer.from(blankHwp('한글에서 한 달 고친 판')));
    expect(readFileSync(`${path}.bak`)).toEqual(Buffer.from(blankHwp('원래')));
  });

  it('편집기로 연 뒤 한글에서 고쳐 저장한 파일은 묻지 않고 덮지 않는다 (force 면 덮고 그 판은 백업), 앱이 쓴 판 뒤로는 그대로', async () => {
    const path = join(dir, '바깥.hwp');
    writeFileSync(path, blankHwp('원래'));
    const o = await editorOpen(path);
    // 앱이 먼저 한 번 저장 → 다음 저장도 그대로 된다
    await editorWrite({ path, data_b64: Buffer.from(blankHwp('앱 1')).toString('base64'), token: o.token, overwrite: true });
    await editorWrite({ path, data_b64: Buffer.from(blankHwp('앱 2')).toString('base64'), token: o.token, overwrite: true });
    // 한글에서 고쳐 저장
    writeFileSync(path, blankHwp('한글에서 고친 판'));
    utimesSync(path, new Date(), new Date(Date.now() + 5000));
    const data_b64 = Buffer.from(blankHwp('앱 3')).toString('base64');
    await expect(editorWrite({ path, data_b64, token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(path)).toEqual(Buffer.from(blankHwp('한글에서 고친 판')));
    const w = await editorWrite({ path, data_b64, token: o.token, overwrite: true, force: true });
    expect(readFileSync(w.backup_path!)).toEqual(Buffer.from(blankHwp('한글에서 고친 판')));
    // 다른 이름으로 저장은 견주지 않는다
    await editorWrite({ path: join(dir, '바깥_수정.hwp'), data_b64, token: o.token, overwrite: true });
    // 엔진이 다시 켜져 표를 다시 받을 때: 앱이 마지막으로 본 판이면 받고, 그사이 바깥에서 고쳤으면 표는 주되 다음 저장이 묻는다
    // (거절하면 HWP 는 세션 내내 "잠시 뒤 다시 저장하세요"로 실패했다)
    expect((await editorOpen(path, false, w.mtime_ms)).token).toBeTruthy();
    writeFileSync(path, blankHwp('또 한글에서 고친 판'));
    utimesSync(path, new Date(), new Date(Date.now() + 9000));
    const re = await editorOpen(path, false, w.mtime_ms);
    await expect(editorWrite({ path, data_b64, token: re.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    const w2 = await editorWrite({ path, data_b64, token: re.token, overwrite: true, force: true });
    expect(readFileSync(w2.backup_path!)).toEqual(Buffer.from(blankHwp('또 한글에서 고친 판')));
  });

  const b64 = (s: string) => Buffer.from(s).toString('base64');

  it('앱의 다른 도구가 같은 파일을 고쳐 쓴 판도 묻지 않고 덮지 않는다', async () => {
    const path = join(dir, '다른도구.hwpx');
    writeFileSync(path, 'PK원본');
    const o = await editorOpen(path);
    // 문서 편집 자동 저장처럼 앱 안 다른 도구가 같은 파일을 씀
    const other = Buffer.from('PK다른 도구가 고친 판');
    await writeWithBackup(path, other, async () => writeFileSync(path, other));
    await expect(editorWrite({ path, data_b64: Buffer.from('PK편집기 판').toString('base64'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(path, 'utf-8')).toBe('PK다른 도구가 고친 판');
  });

  it('다른 이름으로 저장한 파일도 그 뒤 바깥에서 고쳤으면 묻는다', async () => {
    const a = join(dir, '새이름.hwpx');
    const b = join(dir, '새이름_수정.hwpx');
    writeFileSync(a, 'PK원본');
    const o = await editorOpen(a);
    await editorWrite({ path: b, data_b64: Buffer.from('PK편집기 1').toString('base64'), token: o.token, overwrite: true });
    // 편집기가 쓴 판 그대로면 다시 저장된다
    await editorWrite({ path: b, data_b64: Buffer.from('PK편집기 2').toString('base64'), token: o.token, overwrite: true });
    writeFileSync(b, 'PK한글에서 고친 판');
    utimesSync(b, new Date(), new Date(Date.now() + 5000));
    await expect(editorWrite({ path: b, data_b64: Buffer.from('PK편집기 3').toString('base64'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(b, 'utf-8')).toBe('PK한글에서 고친 판');
  });

  it('엔진이 다시 켜져 열 때 받은 표가 없으면 HWPX 도 있는 파일을 덮지 않고, 표를 다시 받아 원본 자리에 저장하면 원본을 .bak 으로 남긴다', async () => {
    const path = join(dir, '다시 켜짐.hwpx');
    writeFileSync(path, 'PK원본');
    const known = statSync(path).mtimeMs;
    // 표 없이 덮으면 그사이 바깥에서 고친 판을 묻지 않고 덮었다(50차 리뷰): 화면이 표를 다시 받아 한 번 더 저장한다
    await expect(editorWrite({ path, data_b64: b64('PK고친 것'), token: 'gone-after-restart', overwrite: true })).rejects.toThrow(EDITOR_RECHECK_NEEDED);
    expect(readFileSync(path, 'utf-8')).toBe('PK원본');
    const re = await editorOpen(path, false, known);
    const w = await editorWrite({ path, data_b64: b64('PK고친 것'), token: re.token, overwrite: true });
    expect(w.backup_path).toBe(`${path}.bak`);
    expect(readFileSync(`${path}.bak`, 'utf-8')).toBe('PK원본');
    expect(readFileSync(path, 'utf-8')).toBe('PK고친 것');
    // 편집기가 쓴 판을 다시 덮을 때는 더 만들지 않는다
    expect((await editorWrite({ path, data_b64: b64('PK또 고침'), token: re.token, overwrite: true })).backup_path).toBeUndefined();
  });

  it('수정 시각과 크기가 같은 외부 수정도 백업한다', async () => {
    const path = join(dir, '동기화된 파일.hwpx');
    await editorWrite({ path, data_b64: b64('PKabc') });
    const saved = statSync(path);
    writeFileSync(path, 'PKxyz');
    utimesSync(path, saved.atimeMs / 1000, saved.mtimeMs / 1000);
    const next = await editorWrite({ path, data_b64: b64('PKnew'), overwrite: true });
    expect(next.backup_path).toBe(path + '.bak');
    expect(readFileSync(path + '.bak', 'utf8')).toBe('PKxyz');
  });

  it('같은 초에 바깥에서 두 번 고친 판을 각각 백업한다', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date(2026, 10, 18, 12, 34, 56));
    try {
      const path = join(dir, '빠른 변경.hwpx');
      writeFileSync(path + '.bak', '최초 원본');
      const backups: string[] = [];
      for (const text of ['PK첫 판', 'PK두 번째 외부 수정']) {
        writeFileSync(path, text);
        const result = await editorWrite({ path, data_b64: b64('PK앱'), overwrite: true });
        expect(result.backup_path).toBeDefined();
        backups.push(result.backup_path!);
      }
      expect(backups.map(p => readFileSync(p, 'utf8'))).toEqual(['PK첫 판', 'PK두 번째 외부 수정']);
      expect(readFileSync(path + '.bak', 'utf8')).toBe('최초 원본');
    } finally {
      vi.useRealTimers();
    }
  });

  it('쓰기가 실패하면 이번에 만든 백업을 지운다: 다시 눌러도 날짜 백업이 쌓이지 않는다', async () => {
    const sub = mkdtempSync(join(dir, 'retry-'));
    const path = join(sub, '실패.hwpx');
    writeFileSync(path, 'PK원본');
    const o = await editorOpen(path);
    for (let i = 0; i < 2; i++) {
      // overwrite 없이 있는 파일에 쓰면 쓰기 단계에서 거절된다 (바꿔 넣기가 막힌 것과 같은 자리)
      await expect(editorWrite({ path, data_b64: b64('PK고친 것'), token: o.token })).rejects.toThrow(/같은 이름의 파일이 있어/);
      expect(readdirSync(sub)).toEqual(['실패.hwpx']);
      await new Promise((r) => setTimeout(r, 1050)); // 날짜 백업 이름(초 단위)이 바뀌게
    }
    expect(readFileSync(path, 'utf-8')).toBe('PK원본');
  });

  it('이름이 길어 날짜 꼬리를 붙이면 한도를 넘어도 줄인 이름으로 백업하고 저장한다', async () => {
    const sub = mkdtempSync(join(dir, 'long-'));
    // 245자: .bak 은 되고 날짜 백업(+20)은 255 를 넘는다. 영문으로 — APFS·NTFS 는 글자 수로, SMB NAS 는 바이트로 센다(한글 이름은 거기서 넘친다)
    const path = join(sub, `${'a'.repeat(240)}.hwpx`);
    writeFileSync(path, 'PK처음 원본');
    const o = await editorOpen(path);
    writeFileSync(`${path}.bak`, 'PK처음 원본');
    writeFileSync(path, 'PK한글에서 고친 판');
    // 연 뒤 바깥에서 고쳤다: 사용자가 덮어쓰기를 골랐을 때(force)
    const w = await editorWrite({ path, data_b64: b64('PK편집기'), token: o.token, overwrite: true, force: true });
    expect(Buffer.byteLength(basename(w.backup_path!))).toBeLessThanOrEqual(255);
    expect(basename(w.backup_path!)).toMatch(/^a+….*\.\d{8}-\d{6}\.bak$/);
    expect(readFileSync(w.backup_path!, 'utf-8')).toBe('PK한글에서 고친 판');
    expect(readFileSync(path, 'utf-8')).toBe('PK편집기');
  });

  // 폴더에 새 파일을 못 만들면(권한) 백업이 하나도 안 된다: 바깥에서 고친 판을 잃느니 저장하지 않고 다른 이름으로 저장하라고 한다
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('백업을 하나도 못 만들면 저장하지 않는다 (지금 파일은 그대로)', async () => {
    const sub = mkdtempSync(join(dir, 'locked-'));
    const path = join(sub, '잠긴 폴더.hwpx');
    writeFileSync(path, 'PK한글에서 고친 판');
    chmodSync(sub, 0o555);
    try {
      await expect(editorWrite({ path, data_b64: b64('PK편집기'), overwrite: true })).rejects.toThrow(BACKUP_FAILED);
      expect(readFileSync(path, 'utf-8')).toBe('PK한글에서 고친 판');
      expect(readdirSync(sub)).toEqual(['잠긴 폴더.hwpx']);
    } finally {
      chmodSync(sub, 0o755);
    }
  });

  // 원본을 못 읽어(Windows 는 한글이 쥔 파일이 EBUSY) 사본을 못 만들 때: 이미 있던 .bak(처음 원본)을 "반쯤 쓴 사본"으로 알고 지우면 안 된다
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('백업을 못 만들어도 앞서 남긴 .bak 은 지우지 않는다', async () => {
    const sub = mkdtempSync(join(dir, 'unreadable-'));
    const path = join(sub, '못 읽음.hwpx');
    writeFileSync(`${path}.bak`, 'PK처음 원본');
    writeFileSync(path, 'PK한글에서 고친 판');
    chmodSync(path, 0o000);
    try {
      await expect(editorWrite({ path, data_b64: b64('PK편집기'), overwrite: true })).rejects.toThrow(BACKUP_FAILED);
      expect(readFileSync(`${path}.bak`, 'utf-8')).toBe('PK처음 원본');
      expect(readdirSync(sub).sort()).toEqual(['못 읽음.hwpx', '못 읽음.hwpx.bak']);
    } finally {
      chmodSync(path, 0o644);
    }
  });

  it('편집기에서 여러 줄 메모를 줄여 고치면 저장본에 고친 글이 남는다 (원래 메모로 되살아나지 않는다)', async () => {
    const memoTexts = (b: Uint8Array) => { const d = new HwpDocument(b); const m = JSON.parse(d.getMemoList()); d.free(); return m.map((x: { text: string }) => x.text); };
    const d0 = HwpDocument.createEmpty();
    d0.createBlankDocument();
    d0.insertText(0, 0, 0, '주민자치회 지원 계획을 다음과 같이 보고합니다.');
    d0.insertMemo(0, 0, 0, 5, JSON.stringify({ author: '팀장', text: '검토: 예산 근거 부족\n담당자 연락처 확인' }));
    const path = join(dir, '메모고침.hwp');
    writeFileSync(path, d0.exportHwp());
    d0.free();
    const o = await editorOpen(path);
    const d = new HwpDocument(new Uint8Array(Buffer.from(o.data_b64, 'base64')));
    d.setMemoText(JSON.parse(d.getMemoList())[0].id, '검토 완료');
    const exported = d.exportHwp();
    d.free();
    const w = await editorWrite({ path, data_b64: Buffer.from(exported).toString('base64'), token: o.token, overwrite: true });
    expect(memoTexts(readFileSync(w.path))).toEqual(['검토 완료']);
  });

  it('편집기에서 메모 달린 글을 지우고 저장하면 메모가 되살아나지 않는다', async () => {
    const SECRET = '내부 검토: 예산 근거 부족';
    const has = (b: Uint8Array) => [...readHwp5(b).sections.values()].some((s) => s.includes(Buffer.from(SECRET, 'utf16le')));
    const d0 = HwpDocument.createEmpty();
    d0.createBlankDocument();
    d0.insertText(0, 0, 0, '주민자치회 지원 계획을 다음과 같이 보고합니다.');
    d0.insertMemo(0, 0, 0, 5, JSON.stringify({ author: '팀장', text: SECRET }));
    const path = join(dir, '메모.hwp');
    writeFileSync(path, d0.exportHwp());
    d0.free();
    const o = await editorOpen(path);
    const d = new HwpDocument(new Uint8Array(Buffer.from(o.data_b64, 'base64')));
    d.deleteText(0, 0, 0, d.getParagraphLength(0, 0));
    d.insertText(0, 0, 0, '새로 쓴 본문입니다.');
    const exported = d.exportHwp();
    d.free();
    expect(has(exported)).toBe(false);
    const w = await editorWrite({ path, data_b64: Buffer.from(exported).toString('base64'), token: o.token, overwrite: true });
    expect(has(readFileSync(w.path))).toBe(false);
    expect(count(readFileSync(w.path), TAG.MEMO_LIST)).toBe(0);
  });
});

// 코퍼스(kordoc bench, rhwp 저장소 샘플)가 있는 PC 에서만: 한컴 문서를 편집기처럼 고쳐 저장하면 손실이 메워진다
const CORPUS = process.env.KORDOC_CORPUS ?? join(homedir(), 'workspace', 'kordoc', 'bench', 'corpus');
const sample = (p: string) => join(CORPUS, p);
function edited(path: string): Uint8Array {
  const doc = new HwpDocument(new Uint8Array(readFileSync(path)));
  for (let s = 0; s < doc.getSectionCount(); s++) { doc.insertText(s, 0, 0, 'X'); doc.deleteText(s, 0, 0, 1); }
  const b = doc.exportHwp();
  doc.free();
  return b;
}
const count = (bytes: Uint8Array, tag: number) => [...readHwp5(bytes).sections.values()].reduce((n, b) => n + readRecords(b).filter((r) => r.tag === tag).length, 0);

describe.skipIf(!existsSync(sample('rhwp/basic/english.hwp')))('한컴 문서 왕복 (코퍼스)', () => {
  it('메모 목록과 메모 필드 종류가 돌아온다', async () => {
    const orig = readFileSync(sample('rhwp/basic/english.hwp'));
    const saved = edited(sample('rhwp/basic/english.hwp'));
    // rhwp 0.8.x 저장은 메모 목록을 잃었다. 0.9.0 은 지킨다(#7908) — 보정은 원본에만 있을 때만 되붙이니 어느 쪽이든 원본과 같아야 한다
    expect(count(saved, TAG.MEMO_LIST)).toBeLessThanOrEqual(count(orig, TAG.MEMO_LIST));
    const fixed = (await fixHwp(saved, orig)).bytes;
    expect(count(fixed, TAG.MEMO_LIST)).toBe(count(orig, TAG.MEMO_LIST));
    const memoChars = (b: Uint8Array) => [...readHwp5(b).sections.values()].flatMap((s) => readRecords(s).filter((r) => r.tag === TAG.PARA_TEXT).flatMap((r) => inlineControls(r.data).filter((c) => c.code === 3).map((c) => ctrlId(r.data, c.at + 2)))).filter((x) => x === '%%me').length;
    expect(memoChars(fixed)).toBe(memoChars(orig));
    // 다시 열린다
    const again = new HwpDocument(fixed);
    expect(again.pageCount()).toBe(new HwpDocument(new Uint8Array(orig)).pageCount());
  });

  it.skipIf(!existsSync(sample('rhwp/exam_math_8.hwp')))('구역 끝 묶음(표·번호 개체)이 돌아온다', async () => {
    const orig = readFileSync(sample('rhwp/exam_math_8.hwp'));
    const fixed = (await fixHwp(edited(sample('rhwp/exam_math_8.hwp')), orig)).bytes;
    expect(count(fixed, TAG.LIST_HEADER)).toBe(count(orig, TAG.LIST_HEADER));
    expect(count(fixed, TAG.CTRL_HEADER)).toBe(count(orig, TAG.CTRL_HEADER));
    // 보정본을 다시 열어 저장해도 스트림(요약 정보·미리보기 등)이 남는다: FAT 의 남는 칸이 FREESECT 여야 한다
    const streams = (b: Uint8Array) => { const c = CFB.read(Buffer.from(b), { type: 'buffer' }); return c.FullPaths.filter((_p, i) => c.FileIndex[i].type === 2).length; };
    const resaved = new HwpDocument(fixed);
    const again = resaved.exportHwp();
    resaved.free();
    expect(streams(again)).toBe(streams(fixed));
  });

  it.skipIf(!existsSync(sample('rhwp/issue5169_viewtext_changetracking.hwp')))('변경 추적 문서는 알리기만 하고 보정하지 않는다 (.bak 은 남김)', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'kordoc-hwp-tracked-'));
    try {
      const path = join(dir, '추적.hwp');
      writeFileSync(path, readFileSync(sample('rhwp/issue5169_viewtext_changetracking.hwp')));
      const o = await editorOpen(path);
      expect(o.tracked).toBe(true);
      const saved = edited(path);
      const w = await editorWrite({ path, data_b64: Buffer.from(saved).toString('base64'), token: o.token, overwrite: true });
      expect(w.backup_path).toBe(`${path}.bak`);
      expect(Buffer.from(readFileSync(path)).equals(Buffer.from(saved))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it.skipIf(!existsSync(sample('rhwp/exam_science.hwp')))('바탕쪽 묶음이 일부만 빠져도 모두 돌아온다', async () => {
    const orig = readFileSync(sample('rhwp/exam_science.hwp'));
    const saved = edited(sample('rhwp/exam_science.hwp'));
    // rhwp 0.8.x 저장은 바탕쪽 묶음 일부를 잃었다. 0.9.0 은 지킨다(#7908)
    expect(count(saved, TAG.LIST_HEADER)).toBeLessThanOrEqual(count(orig, TAG.LIST_HEADER));
    const fixed = (await fixHwp(saved, orig)).bytes;
    for (const tag of [TAG.PARA_HEADER, TAG.LIST_HEADER, TAG.CTRL_HEADER]) expect(count(fixed, tag)).toBe(count(orig, tag));
    // 쪽수는 엔진 저장본 그대로 (이 문서는 엔진 저장에서 이미 4쪽 → 5쪽)
    expect(new HwpDocument(fixed).pageCount()).toBe(new HwpDocument(saved).pageCount());
  });
});
