/** 97차 3회: 편집기로 연 파일을 다른 꼴의 경로로 저장하면 "연 뒤 다른 프로그램에서 고친 판"을 묻지 않고 덮었다.
 *  바깥 고침 기록(표의 files)을 경로 글자로만 찾아서, 같은 파일이어도 글자가 다르면 처음 쓰는 파일로 보았다:
 *  맥(대소문자를 가리지 않는 디스크)에서 저장 창에 대소문자만 다르게 친 이름, 바로 가기(심볼릭 링크)로 열고 진짜 경로로 저장하거나 그 반대.
 *  그쪽에서 고친 내용은 물음 없이 .bak 으로만 남았다 */
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r97c-data-');
const { editorOpen, editorWrite, CHANGED_OUTSIDE } = await import('../src/core/hwp-save/index.js');

const zip = (s: string) => Buffer.concat([Buffer.from('PK'), Buffer.from(s)]);
const b64 = (s: string) => zip(s).toString('base64');

describe('같은 파일의 다른 경로로 저장', () => {
  it.skipIf(process.platform === 'win32')('바로 가기(심볼릭 링크)로 연 문서를 진짜 경로로 저장해도 바깥 고침을 묻는다', async () => {
    const work = tempDir('kordoc-r97c-');
    mkdirSync(join(work, '진짜'));
    mkdirSync(join(work, '바로가기'));
    const real = join(work, '진짜', '공문.hwpx');
    const link = join(work, '바로가기', '공문.hwpx');
    writeFileSync(real, zip('원본'));
    symlinkSync(real, link);
    const o = await editorOpen(link);
    writeFileSync(real, zip('한글에서 고친 판'));
    await expect(editorWrite({ path: real, data_b64: b64('편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(real).toString()).toBe('PK한글에서 고친 판');
    // 덮어쓰기를 고르면 그 판을 백업으로 남기고 쓴다. 그 뒤로는 어느 경로로 저장해도 묻지 않는다
    const forced = await editorWrite({ path: real, data_b64: b64('편집기 판'), token: o.token, overwrite: true, force: true });
    expect(readFileSync(forced.backup_path!).toString()).toBe('PK한글에서 고친 판');
    await editorWrite({ path: link, data_b64: b64('편집기 둘째 판'), token: o.token, overwrite: true });
    await editorWrite({ path: real, data_b64: b64('편집기 셋째 판'), token: o.token, overwrite: true });
    expect(readFileSync(real).toString()).toBe('PK편집기 셋째 판');
  });

  it.skipIf(process.platform === 'win32')('진짜 경로로 연 문서를 바로 가기로 저장해도 묻는다', async () => {
    const work = tempDir('kordoc-r97c-');
    const real = join(work, '공문.hwpx');
    const link = join(work, '공문 바로가기.hwpx');
    writeFileSync(real, zip('원본'));
    symlinkSync(real, link);
    const o = await editorOpen(real);
    writeFileSync(real, zip('한글에서 고친 판'));
    await expect(editorWrite({ path: link, data_b64: b64('편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
  });

  it('대소문자만 다른 이름으로 저장해도(대소문자를 가리지 않는 디스크) 묻는다', async ({ skip }) => {
    const work = tempDir('kordoc-r97c-');
    const opened = join(work, 'Report.hwpx');
    const typed = join(work, 'report.hwpx');
    writeFileSync(opened, zip('원본'));
    if (!existsSync(typed)) skip(); // 대소문자를 가리는 디스크: 다른 파일이다
    const o = await editorOpen(opened);
    writeFileSync(opened, zip('한글에서 고친 판'));
    await expect(editorWrite({ path: typed, data_b64: b64('편집기 판'), token: o.token, overwrite: true })).rejects.toThrow(CHANGED_OUTSIDE);
    expect(readFileSync(opened).toString()).toBe('PK한글에서 고친 판');
  });

  it('다른 파일에 쓰는 것은 묻지 않는다 (다른 이름으로 저장)', async () => {
    const work = tempDir('kordoc-r97c-');
    const a = join(work, '공문.hwpx');
    const b = join(work, '공문_수정.hwpx');
    writeFileSync(a, zip('원본'));
    writeFileSync(b, zip('지난번 수정본'));
    const o = await editorOpen(a);
    writeFileSync(a, zip('한글에서 고친 판'));
    const r = await editorWrite({ path: b, data_b64: b64('편집기 판'), token: o.token, overwrite: true });
    expect(readFileSync(r.backup_path!).toString()).toBe('PK지난번 수정본');
    expect(readFileSync(a).toString()).toBe('PK한글에서 고친 판');
  });
});
