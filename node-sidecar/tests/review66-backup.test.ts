/** 66차: 덮어쓰기 전 백업(.bak)을 원본 옆 대신 설정한 폴더에 둔다 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-r66-data-');
const { updateSettings } = await import('../src/infra/config.js');
const { writeWithBackup, BACKUP_DIR_FAILED } = await import('../src/core/files/backup.js');

const save = (p: string, s: string) => writeWithBackup(p, Buffer.from(s), async () => writeFileSync(p, s));

describe('백업 위치', () => {
  it('고른 폴더에 남기고, 다른 폴더의 같은 이름 문서와 섞지 않는다. 원본 옆에는 남기지 않는다', async () => {
    const work = tempDir('kordoc-r66-work-');
    const bakDir = join(tempDir('kordoc-r66-bak-'), '백업');
    await updateSettings({ convert: { backup_dir: bakDir } });
    const a = join(work, '가', '보고서.hwpx');
    const b = join(work, '나', '보고서.hwpx');
    mkdirSync(join(work, '가'));
    mkdirSync(join(work, '나'));
    writeFileSync(a, '가 원본');
    writeFileSync(b, '나 원본');
    const madeA = await save(a, '가 새 판');
    const madeB = await save(b, '나 새 판');
    expect(madeA && madeB).toBeTruthy();
    expect(madeA).not.toBe(madeB);
    expect(readFileSync(madeA!, 'utf8')).toBe('가 원본');
    expect(readFileSync(madeB!, 'utf8')).toBe('나 원본');
    expect(readdirSync(bakDir).sort()).toHaveLength(2);
    expect(readdirSync(join(work, '가'))).toEqual(['보고서.hwpx']);
    // 같은 문서를 바깥에서 고친 뒤 다시 덮으면 날짜 백업도 같은 폴더에
    writeFileSync(a, '가 바깥 고침');
    const again = await save(a, '가 셋째 판');
    expect(again!.startsWith(bakDir)).toBe(true);
    expect(readFileSync(again!, 'utf8')).toBe('가 바깥 고침');
    expect(readFileSync(madeA!, 'utf8')).toBe('가 원본');
  });

  it('고른 폴더에 쓸 수 없으면 원본 옆으로 몰래 두지 않고 저장하지 않는다', async () => {
    const work = tempDir('kordoc-r66-work-');
    const blocker = join(work, '파일');
    writeFileSync(blocker, '폴더 자리에 파일');
    await updateSettings({ convert: { backup_dir: join(blocker, '백업') } });
    const p = join(work, '공문.hwpx');
    writeFileSync(p, '원본');
    await expect(save(p, '새 판')).rejects.toThrow(BACKUP_DIR_FAILED(join(blocker, '백업')));
    expect(readFileSync(p, 'utf8')).toBe('원본');
    expect(existsSync(`${p}.bak`)).toBe(false);
  });

  it('비우면 원본 옆 원래 이름', async () => {
    await updateSettings({ convert: { backup_dir: '' } });
    const work = tempDir('kordoc-r66-work-');
    const p = join(work, '공문.hwpx');
    writeFileSync(p, '원본');
    expect(await save(p, '새 판')).toBe(`${p}.bak`);
  });
});
