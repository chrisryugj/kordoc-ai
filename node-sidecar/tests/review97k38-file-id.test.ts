/** 97차 k38: 같은 파일인지를 파일 번호(dev·ino)로 가리는 자리가, 파일 번호가 없는 드라이브에서 그 드라이브의 모든 파일을 같은 파일로 보았다.
 *  Windows 는 파일 번호를 주지 않는 파일 시스템(일부 공유 폴더·가상 드라이브)에서 ino 를 0 으로 준다(MS-FSCC FileInternalInformation:
 *  "64비트 파일 ID 를 지원하지 않으면 0, 그 값은 무시해야 한다"). 0 끼리 같다고 보아:
 *  - 편집기로 연 문서를 그 드라이브의 다른 파일 이름으로 저장하면 "연 뒤 다른 프로그램에서 고친 파일"이라며 거절했다
 *  - 그 드라이브의 폴더 하나를 지켜보는 동안 다른 폴더는 "이미 지켜보는 폴더"라며 걸리지 않았다
 *  큰 파일 번호(NTFS 는 위 16비트가 그 자리를 다시 쓴 횟수)는 number 로 읽으면 아래 자리가 뭉개져 이웃 파일과 같은 값이 된다.
 *  맥에는 그런 드라이브가 없어 statSync 가 주는 번호만 Windows 꼴로 바꿔 본다 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { tempDir } from './tmp-dirs.js';

/** 경로 조각 → 그 아래 파일이 받을 파일 번호 (0n: 번호를 주지 않는 드라이브) */
const fake = vi.hoisted(() => ({ ino: new Map<string, bigint>() }));
vi.mock('node:fs', async (orig) => {
  const fs = await orig<typeof import('node:fs')>();
  const statSync = ((path: string, opts?: { bigint?: boolean }) => {
    const st = fs.statSync(path, opts as never) as unknown as Record<string, unknown>;
    for (const [part, ino] of fake.ino) {
      if (String(path).includes(part)) {
        // 같은 드라이브(dev 같음)의 파일 번호만 바꾼다. number 로 읽으면 Node 가 하듯 뭉개진 값
        st.dev = opts?.bigint ? 7n : 7;
        st.ino = opts?.bigint ? ino : Number(ino);
      }
    }
    return st;
  }) as typeof fs.statSync;
  return { ...fs, statSync, default: { ...fs, statSync } };
});

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-k38-data-');
const { editorOpen, editorWrite } = await import('../src/core/hwp-save/index.js');
const { sameFile } = await import('../src/core/output/index.js');
const { watchStart, watchStop } = await import('../src/core/watch/index.js');
const { updateSettings } = await import('../src/infra/config.js');

const zip = (s: string) => Buffer.concat([Buffer.from('PK'), Buffer.from(s)]);
const b64 = (s: string) => zip(s).toString('base64');
const started: string[] = [];
afterAll(() => { for (const id of started) watchStop(id); });

describe('파일 번호를 주지 않는 드라이브(ino 0)', () => {
  it('편집기로 연 문서를 그 드라이브의 다른 파일 이름으로 저장해도 바깥 고침으로 보지 않는다', async () => {
    const work = tempDir('kordoc-k38-noid-');
    fake.ino.set(work, 0n);
    const a = join(work, '공문.hwpx');
    const b = join(work, '공문_수정.hwpx');
    writeFileSync(a, zip('원본'));
    writeFileSync(b, zip('지난번 수정본'));
    const o = await editorOpen(a);
    const r = await editorWrite({ path: b, data_b64: b64('편집기 판'), token: o.token, overwrite: true });
    expect(readFileSync(b).toString()).toBe('PK편집기 판');
    expect(readFileSync(r.backup_path!).toString()).toBe('PK지난번 수정본');
    // 연 파일의 기록도 그대로다: 그 뒤 한글에서 고친 판은 여전히 묻는다
    writeFileSync(a, zip('한글에서 고친 판'));
    await expect(editorWrite({ path: a, data_b64: b64('편집기 둘째 판'), token: o.token, overwrite: true })).rejects.toThrow(/다른 프로그램에서 고쳐 저장한 파일/);
  });

  it('다른 파일·다른 폴더를 같은 것으로 보지 않고, 글자만 다른 같은 경로는 같은 것으로 본다', () => {
    const work = tempDir('kordoc-k38-noid-');
    fake.ino.set(work, 0n);
    mkdirSync(join(work, '접수'));
    mkdirSync(join(work, '회신'));
    writeFileSync(join(work, '양식.hwpx'), zip('양식'));
    writeFileSync(join(work, '결과.hwpx'), zip('결과'));
    expect(sameFile(join(work, '양식.hwpx'), join(work, '결과.hwpx'))).toBe(false);
    expect(sameFile(join(work, '접수'), join(work, '회신'))).toBe(false);
    expect(sameFile(join(work, '양식.hwpx'), join(work, '양식.HWPX'))).toBe(true);
    expect(sameFile(join(work, '양식.hwpx'), join(work, '양식.hwpx').normalize('NFD'))).toBe(true);
  });

  it('그 드라이브의 폴더 둘을 함께 지켜볼 수 있다', async () => {
    const work = tempDir('kordoc-k38-noid-');
    fake.ino.set(work, 0n);
    mkdirSync(join(work, '접수'));
    mkdirSync(join(work, '회신'));
    await updateSettings({ convert: { output_dir: '' } } as never);
    const one = await watchStart({ dir: join(work, '접수') });
    started.push(one.id);
    const two = await watchStart({ dir: join(work, '회신') });
    started.push(two.id);
    expect(two.id).not.toBe(one.id);
    // 같은 폴더를 또 거는 것은 여전히 막는다
    await expect(watchStart({ dir: join(work, '접수') })).rejects.toThrow('이미 지켜보는 폴더입니다.');
  });
});

describe('number 로는 다 담지 못하는 큰 파일 번호', () => {
  it('아래 자리만 다른 두 파일을 같은 파일로 보지 않는다', () => {
    const work = tempDir('kordoc-k38-bigid-');
    // 재사용 횟수 100 인 NTFS 파일 번호: 2^53 을 넘어 number 로는 4 단위로만 구분된다
    fake.ino.set(join(work, '가.hwpx'), 0x0064_0000_0000_1234n);
    fake.ino.set(join(work, '나.hwpx'), 0x0064_0000_0000_1235n);
    writeFileSync(join(work, '가.hwpx'), zip('가'));
    writeFileSync(join(work, '나.hwpx'), zip('나'));
    expect(Number(0x0064_0000_0000_1234n)).toBe(Number(0x0064_0000_0000_1235n));
    expect(sameFile(join(work, '가.hwpx'), join(work, '나.hwpx'))).toBe(false);
    expect(sameFile(join(work, '가.hwpx'), join(work, '가.hwpx'))).toBe(true);
  });
});
