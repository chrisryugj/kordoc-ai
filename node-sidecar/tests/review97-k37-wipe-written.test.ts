/** 작업 흔적 지우기가 "앱이 쓴 판" 기록 파일도 지운다 (97차 k37)
 *
 * 덮어쓰기 전 백업이 쓰는 기록 세 파일(앱 데이터 editor-written.json·results-written.json·watch-written.json)에는
 * 편집기로 저장한 문서·만든 결과·지켜보기 결과의 전체 경로가 남는다("…/신청서_홍가상_900101.hwpx"). 설정 › 보안의
 * "이 PC의 작업 흔적 모두 지우기"는 최근 문서 목록까지 지운다고 안내하는데 이 파일들은 그대로 남아,
 * 공용 PC·반납 PC 에서 다룬 문서 이름을 그대로 읽을 수 있었다.
 */

import { afterAll, describe, expect, it } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { rememberMade, rememberWritten, sameAsLastWritten } from '../src/core/files/backup.js';
import { wipeTraces, wipeTracesQueued } from '../src/core/privacy/wipe.js';
import { flushWritten, writeResult } from '../src/core/watch/written.js';

const root = mkdtempSync(join(tmpdir(), 'kd-k37-wipe-'));
const data = join(root, 'data');
const temp = join(root, 'temp');
const docs = join(root, 'docs');
process.env.KORDOC_AI_DATA_DIR = data;
afterAll(() => rmSync(root, { recursive: true, force: true }));

const NAME = '신청서_홍가상_900101';
const leftovers = () => readdirSync(data).filter((f) => { try { return readFileSync(join(data, f), 'utf-8').normalize('NFC').includes(NAME); } catch { return false; } });

describe('작업 흔적 지우기와 앱이 쓴 판 기록', () => {
  it('편집기 저장·만든 결과·지켜보기 결과의 경로 기록을 지우고, 설정·받은 공문 목록은 남긴다', async () => {
    mkdirSync(docs, { recursive: true });
    mkdirSync(temp, { recursive: true });
    mkdirSync(data, { recursive: true });
    writeFileSync(join(data, 'settings.json'), '{"version":2}');
    writeFileSync(join(data, 'inbox.json'), '[]');
    writeFileSync(join(data, 'watch-written.json.broken-1'), `{"files":{"/x/${NAME}.md":`);
    const edited = join(docs, `${NAME}.hwpx`);
    const made = join(docs, `${NAME}.pdf`);
    const watched = join(docs, `${NAME}.md`);
    writeFileSync(edited, 'a');
    writeFileSync(made, 'b');
    await rememberWritten(edited, Buffer.from('a'));
    await rememberMade(made, Buffer.from('b'));
    await writeResult(watched, '글', (p, t) => writeFile(p, t));
    flushWritten();
    expect(leftovers().sort()).toEqual(['editor-written.json', 'results-written.json', 'watch-written.json', 'watch-written.json.broken-1']);

    const r = wipeTraces({ data, temp });
    expect(r.skipped).toBe(0);
    expect(leftovers()).toEqual([]);
    // traces-wiped: 지운 시각 표지(문서 이름·내용 없음, 97차 k42: 다른 엔진이 옛 표를 되살리지 않게)
    expect(readdirSync(data).sort()).toEqual(['inbox.json', 'settings.json', 'traces-wiped']);
    // 결과 파일은 그대로
    for (const f of [edited, made, watched]) expect(existsSync(f)).toBe(true);
    // 기록이 없으니 다음 덮어쓰기는 모르는 판으로 보아 한 번 백업한다(조이는 쪽)
    expect(await sameAsLastWritten(edited)).toBe(false);
  });

  it('지우기 전에 메모리에만 있던 지켜보기 기록이 지운 뒤 파일로 되살아나지 않는다', async () => {
    const watched = join(docs, `${NAME}_둘.md`);
    await writeResult(watched, '글', (p, t) => writeFile(p, t));
    wipeTraces({ data, temp });
    flushWritten();
    expect(leftovers()).toEqual([]);
    // 지운 뒤의 그 결과는 내용이 같으면 백업 없이, 다르면 한 번 백업하고 덮는다
    expect(await writeResult(watched, '글', (p, t) => writeFile(p, t))).toBeUndefined();
    writeFileSync(watched, '사용자가 고친 글');
    wipeTraces({ data, temp });
    expect(await writeResult(watched, '새 글', (p, t) => writeFile(p, t))).toMatch(/\.bak$/);
    flushWritten();
  });

  it('기록을 쓰는 도중에 지워도(RPC 길) 읽어 둔 옛 경로 표가 되살아나지 않는다', async () => {
    const tick = () => new Promise((r) => setImmediate(r));
    for (const k of [0, 2, 5, 12]) {
      const old = join(docs, `${NAME}_옛${k}.hwpx`);
      const now = join(docs, `다른 문서${k}.hwpx`);
      writeFileSync(old, 'a');
      writeFileSync(now, 'b');
      await rememberWritten(old, Buffer.from('a'));
      const writing = rememberWritten(now, Buffer.from('b'));
      for (let i = 0; i < k; i++) await tick();
      const r = await wipeTracesQueued({ data, temp });
      await writing;
      expect(r.skipped).toBe(0);
      expect(leftovers(), `틈 ${k}`).toEqual([]);
    }
  });
});
