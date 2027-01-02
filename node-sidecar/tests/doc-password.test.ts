/** 문서 암호 걸기·풀기 (lock_doc·unlock_doc): 사본만 만들고, 푼 사본은 앱의 다른 도구가 그대로 연다
 *  fixtures/password-hwp3-123456.hwp 는 rhwp samples/ 의 시험 문서(MIT, NOTICE 의 rhwp 항목)이고 암호는 123456 이다 */
import { describe, it, expect, beforeAll } from 'vitest';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { lockDoc, unlockDoc } from '../src/core/hwpx-tools/password.js';
import { docInfo } from '../src/core/files/index.js';
import { convert } from '../src/core/converter/index.js';
import { updateSettings } from '../src/infra/config.js';
import { openRhwp } from '../src/core/render/rhwp.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-password-');
process.env.KORDOC_AI_DATA_DIR = join(dir, 'data');
const PW = 'Gj-2027 #a';
const sig = () => new AbortController().signal;
const src = join(dir, '계획서.hwpx');
beforeAll(async () => {
  await updateSettings({ convert: { output_dir: dir } });
  writeFileSync(src, Buffer.from(await markdownToHwpx('# 비공개 계획\n\n사업비 1,200만 원')));
});
const text = async (path: string, password?: string) => (await convert({ path, format: 'txt', save: false, ...(password ? { password } : {}) }, sig())).content ?? '';

describe('문서 암호', () => {
  it('암호를 건 사본은 암호를 넣어야 열리고, 원본은 그대로다', async () => {
    const before = readFileSync(src);
    const r = await lockDoc({ path: src, password: PW }, sig());
    expect(r).toEqual({ output_path: join(dir, '계획서_암호.hwpx'), warnings: [] });
    expect(readFileSync(src).equals(before)).toBe(true);
    expect(await docInfo(r.output_path)).toMatchObject({ encrypted: true, editable: false });
    expect(await docInfo(r.output_path, PW)).toMatchObject({ encrypted: true, page_count: 1 });
    expect(await text(r.output_path, PW)).toContain('사업비 1,200만 원');
  });

  it('푼 사본은 암호 없이 열리고 고칠 수 있다. 같은 이름이 있으면 덮지 않는다', async () => {
    const locked = join(dir, '계획서_암호.hwpx');
    const a = await unlockDoc({ path: locked, password: PW }, sig());
    const b = await unlockDoc({ path: locked, password: PW }, sig());
    expect(a.output_path).toBe(join(dir, '계획서_암호해제.hwpx'));
    expect(b.output_path).toBe(join(dir, '계획서_암호해제 (2).hwpx'));
    expect(await docInfo(a.output_path)).toMatchObject({ encrypted: false, editable: true });
    expect(await text(a.output_path)).toBe(await text(src));
  });

  it('틀린 암호·맞지 않는 새 암호·다른 형식은 할 일을 알리고 파일을 남기지 않는다', async () => {
    const locked = (await lockDoc({ path: src, password: PW }, sig())).output_path, out = join(dir, '결과.hwpx');
    await expect(unlockDoc({ path: locked, password: 'wrong-1', output_path: out }, sig())).rejects.toThrow('암호가 맞지 않습니다. 다시 확인하세요.');
    await expect(lockDoc({ path: src, password: '1234', output_path: out }, sig())).rejects.toThrow(/5~44자/);
    await expect(lockDoc({ path: locked, password: PW, output_path: out }, sig())).rejects.toThrow(/이미 암호가 걸린/);
    const md = join(dir, 'a.md'); writeFileSync(md, '글');
    await expect(lockDoc({ path: md, password: PW, output_path: out }, sig())).rejects.toThrow(/한글 문서/);
    expect(existsSync(out)).toBe(false);
  });

  it('HWP 는 서식을 지킨 HWPX 사본으로 걸고 푼다', async () => {
    const made = (await openRhwp(new Uint8Array(readFileSync(src)))) as unknown as { exportHwp(): Uint8Array; exportHwpWithPassword(pw: string): Uint8Array };
    const plain = join(dir, '보고.hwp'), secret = join(dir, '보고(대외비).hwp');
    writeFileSync(plain, made.exportHwp());
    writeFileSync(secret, made.exportHwpWithPassword(PW));
    const locked = await lockDoc({ path: plain, password: PW }, sig());
    expect(locked).toEqual({ output_path: join(dir, '보고_암호.hwpx'), warnings: ['HWP 문서라 서식을 그대로 옮긴 HWPX로 저장했습니다.'] });
    expect(await text(locked.output_path, PW)).toContain('사업비 1,200만 원');
    const opened = await unlockDoc({ path: secret, password: PW }, sig());
    expect(await text(opened.output_path)).toContain('사업비 1,200만 원');
    await expect(unlockDoc({ path: secret, password: 'wrong-1' }, sig())).rejects.toThrow('암호가 맞지 않습니다. 다시 확인하세요.');
    await expect(lockDoc({ path: secret, password: PW }, sig())).rejects.toThrow(/이미 암호가 걸린/);
  });

  it('예전 판(HWP 3) 암호 문서도 풀고, 글과 표만 옮긴 것을 알린다', async () => {
    const hwp = join(dir, '옛문서.hwp');
    writeFileSync(hwp, readFileSync(new URL('./fixtures/password-hwp3-123456.hwp', import.meta.url)));
    const r = await unlockDoc({ path: hwp, password: '123456' }, sig());
    expect(r.output_path).toBe(join(dir, '옛문서_암호해제.hwpx'));
    expect(r.warnings.join()).toMatch(/글과 표만/);
    expect((await text(r.output_path)).length).toBeGreaterThan(50);
    await expect(lockDoc({ path: hwp, password: PW }, sig())).rejects.toThrow(/이미 암호가 걸린/);
  });
});
