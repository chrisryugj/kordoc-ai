/** 97차 k44: 작업 흔적을 지운 뒤 지운 경로가 되살아나던 남은 두 틈.
 *
 * k42 는 지우기가 앞뒤로 표지(앱 데이터 traces-wiped)를 바꾸고, 기록 쓰기가 표를 읽기 전과 쓴 뒤의 표지를 견주게 했다. 그래도
 *  1) 엔진 둘이 쓰는 중이면(앱의 일괄 저장 + MCP, 또는 MCP 둘) 한 엔진이 되쓴 옛 표를 다른 엔진이 읽어 다시 썼다. 그 엔진은 지운 뒤에
 *     읽기 시작해 표지가 그대로라 알아채지 못한다. 실제 엔진으로 150번 지우면 10~12번, 지우기 전 경로가 모두 남았다.
 *  2) 앞 표지와 뒤 표지 사이에 읽기·쓰기·확인을 모두 마친 쓰기도 알아채지 못했다(지우기가 15ms 걸리게 하면 100번 가운데 3번).
 * → 표에도 표지를 함께 적고, 지금 표지와 다른 표는 없는 것으로 읽는다.
 *
 * 여기서는 모듈을 엔진 수만큼 따로 불러 여러 엔진을 흉내 낸다(쓰기 줄·메모리가 따로다). 지우기에는 늘 임시 폴더를 준다 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const root = mkdtempSync(join(tmpdir(), 'kd-k44-wipe-'));
const docs = join(root, 'docs');
const temp = join(root, 'temp');
for (const d of [docs, temp]) mkdirSync(d, { recursive: true });
let data = '';
beforeEach(() => { data = mkdtempSync(join(root, 'data-')); process.env.KORDOC_AI_DATA_DIR = data; });
afterAll(() => rmSync(root, { recursive: true, force: true }));

const TABLE = 'results-written.json';
const text = (): string => (existsSync(join(data, TABLE)) ? readFileSync(join(data, TABLE), 'utf-8').normalize('NFC') : '');
const doc = (name: string) => { const p = join(docs, name); writeFileSync(p, 'x'); return p; };
const bytes = Buffer.from('x');

/** 엔진 하나: 다음 기록 쓰기를 바꿔 넣기 직전(before)이나 바꿔 넣은 바로 뒤(after)에 세울 수 있다 */
async function anEngine() {
  let hold: { when: 'before' | 'after'; wait: Promise<void>; reached: () => void } | null = null;
  const stand = async (when: 'before' | 'after', path: string) => {
    if (hold?.when !== when || !path.endsWith(TABLE)) return;
    const h = hold;
    hold = null;
    h.reached();
    await h.wait;
  };
  vi.resetModules();
  vi.doMock('../src/core/files/io.js', async (orig) => {
    const io = await orig<typeof import('../src/core/files/io.js')>();
    return {
      ...io,
      atomicWriteFile: async (path: string, body: Uint8Array | string) => {
        await stand('before', path);
        await io.atomicWriteFile(path, body);
        await stand('after', path);
      },
    };
  });
  const backup = await import('../src/core/files/backup.js');
  const { wipeTracesQueued } = await import('../src/core/privacy/wipe.js');
  vi.doUnmock('../src/core/files/io.js');
  return {
    backup,
    wipe: () => wipeTracesQueued({ data, temp }),
    pause(when: 'before' | 'after') {
      let go!: () => void;
      let reached!: () => void;
      const at = new Promise<void>((r) => { reached = r; });
      hold = { when, wait: new Promise<void>((r) => { go = r; }), reached };
      return { at, go };
    },
  };
}

describe('작업 흔적을 지운 뒤의 결과 기록', () => {
  it('엔진 둘이 쓰는 중에 지워도 되살아나지 않는다: 한 엔진이 되쓴 옛 표를 다른 엔진이 읽어 다시 쓰지 않는다', async () => {
    const [app, one, two] = [await anEngine(), await anEngine(), await anEngine()];
    await one.backup.rememberMade(doc('신청서_홍가상_900101.pdf'), bytes);
    expect(text()).toContain('홍가상');

    // 첫 엔진이 옛 표를 읽고 바꿔 넣기 직전일 때 앱이 지우고, 첫 엔진은 그 옛 표를 바꿔 넣은 바로 뒤(아직 알아채기 전)에 선다
    const read = one.pause('before');
    const first = one.backup.rememberMade(doc('첫 엔진의 결과.pdf'), bytes);
    await read.at;
    expect((await app.wipe()).skipped).toBe(0);
    expect(text()).toBe('');
    const wrote = one.pause('after');
    read.go();
    await Promise.race([wrote.at, first]);
    // 그때 둘째 엔진이 표를 읽고, 첫 엔진이 제 줄만 남긴 뒤에 바꿔 넣는다
    const late = two.pause('before');
    const second = two.backup.rememberMade(doc('둘째 엔진의 결과.pdf'), bytes);
    await late.at;
    wrote.go();
    await first;
    late.go();
    await second;

    expect(text()).not.toContain('홍가상');
    expect(text()).toContain('둘째 엔진의 결과');
    // 그 뒤의 기록은 종전대로 쌓이고, 앱이 쓴 판으로 알아본다
    const next = doc('지운 뒤에 만든 결과.pdf');
    await one.backup.rememberMade(next, bytes);
    expect(text()).toContain('둘째 엔진의 결과');
    expect(await two.backup.sameAsLastWritten(next)).toBe(true);
  });

  it('지우기가 표지를 바꾼 뒤 표를 지우기 전에 읽은 쓰기도 옛 경로를 되살리지 않는다', async () => {
    const [app, mcp] = [await anEngine(), await anEngine()];
    await mcp.backup.rememberMade(doc('신청서_홍가상_900101.pdf'), bytes);
    // 지우기의 차례를 손으로: 표지를 바꾸고 → (다른 엔진이 표를 읽음) → 표를 지우고 → (다른 엔진이 바꿔 넣고 확인까지 마침)
    app.backup.markWiped(data);
    const { at, go } = mcp.pause('before');
    const writing = mcp.backup.rememberMade(doc('지우는 중에 만든 결과.pdf'), bytes);
    await at;
    rmSync(join(data, TABLE));
    go();
    await writing;
    expect(text()).not.toContain('홍가상');
    expect(text()).toContain('지우는 중에 만든 결과');
  });

  it('지운 적 없는 앱 데이터의 표(표지 없음)는 그대로 읽고, 표의 글이 이상해도 저장을 막지 않는다', async () => {
    const { backup } = await anEngine();
    const made = doc('앞 판에서 만든 결과.pdf');
    await backup.rememberMade(made, bytes);
    expect(Object.keys(JSON.parse(text()) as object)).toHaveLength(1);
    expect(await backup.sameAsLastWritten(made)).toBe(true);
    for (const odd of ['null', '[]', '"글"', '3', '{"a":', '']) {
      writeFileSync(join(data, TABLE), odd);
      writeFileSync(join(data, 'editor-written.json'), odd);
      const p = doc(`덮을 문서 ${odd.length}.txt`);
      await expect(backup.writeWithBackup(p, bytes, async () => writeFileSync(p, bytes)), odd).resolves.toMatch(/\.bak$/);
    }
  });
});
