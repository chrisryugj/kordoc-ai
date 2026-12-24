/** 97차 k42: 다른 엔진이 결과 기록을 쓰는 도중에 작업 흔적을 지우면 지운 경로가 되살아났다.
 *
 * 앱 엔진과 MCP 엔진은 같은 앱 데이터의 editor-written.json·results-written.json 을 쓴다. 기록 쓰기는 표를 읽고 → 한 줄 더해 → 바꿔 넣는데,
 * 97차 k37 의 "쓰기 줄에 서서 지우기"는 같은 엔진의 쓰기만 기다린다. 다른 엔진이 표를 읽은 뒤 바꿔 넣기 전에 지우면, 그 엔진이
 * 읽어 둔 옛 표(지운 경로 전부)를 다시 썼다. 두 엔진을 실제로 띄워(임시 데이터 폴더) 한 엔진이 결과 300개를 잇달아 쓰는 동안
 * 다른 엔진이 지우면 12번 가운데 3번, 지우기 전 경로 58개가 모두 되살아났다.
 * → 지우기는 앞에 표지(앱 데이터 traces-wiped)를 바꾸고, 기록 쓰기는 읽기 전과 쓴 뒤의 표지가 다르면 이번 줄만 남긴다.
 * (엔진 둘이 쓰는 중일 때 남은 틈과 표에 함께 적는 표지는 review97-k44-wipe-revive)
 *
 * 여기서는 모듈을 두 번 불러 두 엔진을 흉내 낸다(쓰기 줄·메모리가 따로다). 지우기에는 늘 임시 폴더를 준다 */
import { afterAll, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'kd-k42-wipe-'));
const data = join(root, 'data');
const temp = join(root, 'temp');
const docs = join(root, 'docs');
for (const d of [data, temp, docs]) mkdirSync(d, { recursive: true });
process.env.KORDOC_AI_DATA_DIR = data;
afterAll(() => rmSync(root, { recursive: true, force: true }));

// wiped: 표에 함께 적은 지우기 표지(97차 k44), 경로가 아니다
const table = (name: string): string[] => (existsSync(join(data, name)) ? Object.keys(JSON.parse(readFileSync(join(data, name), 'utf-8')) as object).filter((k) => k !== 'wiped') : []);
const doc = (name: string, text = 'x') => { const p = join(docs, name); writeFileSync(p, text); return p; };

/** 다른 엔진: 기록 파일을 바꿔 넣기 직전에 멈춰 세울 수 있다 */
async function otherEngine() {
  let hold: Promise<void> | null = null;
  let reached: (() => void) | null = null;
  vi.resetModules();
  vi.doMock('../src/core/files/io.js', async (orig) => {
    const io = await orig<typeof import('../src/core/files/io.js')>();
    return {
      ...io,
      atomicWriteFile: async (path: string, bytes: Uint8Array | string) => {
        if (hold && /-written\.json$/.test(path)) { const wait = hold; hold = null; reached?.(); await wait; }
        return io.atomicWriteFile(path, bytes);
      },
    };
  });
  const backup = await import('../src/core/files/backup.js');
  vi.doUnmock('../src/core/files/io.js');
  return {
    backup,
    /** 다음 기록 쓰기를 바꿔 넣기 직전에 세운다. 돌려주는 at 은 거기 닿았을 때, go 는 풀기 */
    pause() {
      let go!: () => void;
      hold = new Promise<void>((r) => { go = r; });
      const at = new Promise<void>((r) => { reached = r; });
      return { at, go };
    },
  };
}

describe('다른 엔진이 기록을 쓰는 도중의 작업 흔적 지우기', () => {
  it.each([
    ['results-written.json', 'rememberMade'],
    ['editor-written.json', 'rememberWritten'],
  ] as const)('%s: 지운 경로를 다른 엔진이 되살리지 않는다', async (file, fn) => {
    const mcp = await otherEngine();
    vi.resetModules();
    const app = await import('../src/core/privacy/wipe.js');

    const before = doc(`${fn}-신청서_홍가상_900101.pdf`);
    const during = doc(`${fn}-지우는 중에 만든 결과.pdf`);
    const after = doc(`${fn}-지운 뒤에 만든 결과.pdf`, 'c');
    await mcp.backup[fn](before, Buffer.from('a'));
    expect(table(file)).toHaveLength(1);

    // 다른 엔진이 표(지우기 전 경로가 든)를 읽고 바꿔 넣기 직전에 멈춰 있을 때 지운다
    const { at, go } = mcp.pause();
    const writing = mcp.backup[fn](during, Buffer.from('b'));
    await at;
    const r = await app.wipeTracesQueued({ data, temp });
    expect(r.skipped).toBe(0);
    expect(existsSync(join(data, file))).toBe(false);
    go();
    await writing;

    // 지우는 중에 만든 결과의 줄은 남아도 된다(지운 뒤의 새 흔적). 지우기 전 경로는 없어야 한다
    expect(table(file).filter((k) => k.normalize('NFC').includes('홍가상'))).toEqual([]);
    expect(table(file).length).toBeLessThanOrEqual(1);

    // 그 뒤의 기록은 종전대로 쌓인다
    await mcp.backup[fn](after, Buffer.from('c'));
    expect(table(file).some((k) => k.normalize('NFC').includes('지운 뒤에'))).toBe(true);
    expect(await mcp.backup.sameAsLastWritten(after)).toBe(true);
  });

  it('지우지 않았으면 기록은 그대로 쌓인다 (표지가 없는 앱 데이터)', async () => {
    const fresh = mkdtempSync(join(root, 'fresh-'));
    process.env.KORDOC_AI_DATA_DIR = fresh;
    try {
      vi.resetModules();
      const backup = await import('../src/core/files/backup.js');
      for (let i = 0; i < 3; i++) await backup.rememberMade(doc(`쌓임 ${i}.pdf`), Buffer.from(`${i}`));
      expect(Object.keys(JSON.parse(readFileSync(join(fresh, 'results-written.json'), 'utf-8')) as object)).toHaveLength(3);
    } finally {
      process.env.KORDOC_AI_DATA_DIR = data;
    }
  });
});
