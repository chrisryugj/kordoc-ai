/** 97차 k42: 결과 열기(open_result)가 "이 대화에서 만든 파일만" 여는지(97차 k34)를 경계 꼴로 다시 본다.
 *  만든 파일인데 못 여는 꼴(명부 여러 장의 폴더 안 파일, 사본을 한 번 더 손질한 파일, 대소문자·자모가 다른 경로, 만든 파일을 가리키는 링크)과
 *  만들지 않은 파일인데 열리는 꼴(만든 파일이 든 폴더, 경로 끝의 "/../", 만든 파일 이름을 앞머리로 가진 다른 파일, 받은 문서를 가리키는 링크)을
 *  하나씩 넣는다. 화면(work-agent)이 made 를 채우는 길은 src/lib/work-agent.test.ts 가 본다 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { mkdirSync, symlinkSync, writeFileSync } from 'node:fs';
import { join, sep } from 'node:path';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-k42-open-');
process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-k42-open-data-');
const got = join(dir, '협조 요청.docx');
const merged = join(dir, '안내문 명부');
const sheets = [1, 2, 3].map((i) => join(merged, `안내문_${i}.hwpx`));
const other = join(merged, '끼워 넣은 문서.docx');
const copy = join(dir, '계획_가림.hwpx');
const again = join(dir, '계획_가림_쪽맞춤.hwpx');
const longer = join(dir, '계획_가림.hwpx.docx');
const linkToMade = join(dir, '바로가기.hwpx');
const linkToGot = join(dir, '받은 문서 바로가기.docx');

beforeAll(() => {
  mkdirSync(merged, { recursive: true });
  for (const f of [got, ...sheets, other, copy, again, longer]) writeFileSync(f, 'PK');
  symlinkSync(copy, linkToMade);
  symlinkSync(got, linkToGot);
});

const made = [...sheets, copy, again];
const said = ['명부로 안내문 만들고 계획은 개인정보를 가려 줘'];
async function open(path: string, list = made): Promise<{ opened: boolean; summary: string }> {
  const d = vi.fn(async () => true) as unknown as Dispatch;
  const r = await runWorkTool('open_result', { path }, d, { app: true, scope: { files: [got, dir, ...list], said, made: list } });
  return { opened: (d as unknown as ReturnType<typeof vi.fn>).mock.calls.length > 0, summary: r.summary };
}

describe('open_result: 만든 파일은 연다', () => {
  it.each([
    ['명부 여러 장의 폴더 안 파일', sheets[1]],
    ['사본을 한 번 더 손질해 만든 파일', again],
    // NTFS 는 자모가 갈라진 이름을 다른 파일로 보아 Windows 에서는 그 경로에 파일이 없다(없는 파일은 열지 않는 것이 맞다)
    ...(process.platform === 'win32' ? [] : [['자모가 갈라진(NFD) 경로', copy.normalize('NFD')]]),
    ['빗금이 겹친 경로', copy.replace(`${sep}계획`, `${sep}${sep}계획`)],
    ['폴더를 돌아 적은 같은 파일', join(merged, '..', '계획_가림.hwpx')],
  ])('%s', async (_name, path) => {
    expect((await open(path)).opened).toBe(true);
  });

  it.skipIf(process.platform !== 'darwin' && process.platform !== 'win32')('대소문자가 다른 경로 (맥·Windows 의 같은 파일)', async () => {
    const upper = join(dir, '계획_가림.HWPX');
    expect((await open(upper)).opened).toBe(true);
  });

  it.skipIf(process.platform === 'win32')('만든 파일을 가리키는 링크', async () => {
    expect((await open(linkToMade)).opened).toBe(true);
  });
});

describe('open_result: 만들지 않은 파일은 열지 않는다', () => {
  it.each([
    ['만든 파일이 든 폴더', merged],
    ['그 폴더에 사용자가 넣어 둔 다른 파일', other],
    ['붙인 받은 문서', got],
    ['만든 파일 경로 끝의 /../ 로 돌아간 받은 문서', `${copy}${sep}..${sep}협조 요청.docx`],
    ['폴더를 돌아 적은 받은 문서', join(merged, '..', '협조 요청.docx')],
    ['만든 파일 이름을 앞머리로 가진 다른 파일', longer],
    ['만든 파일 이름 뒤에 빗금을 붙인 것', `${sheets[0]}${sep}`],
    ['없는 파일', join(dir, '없는 결과.hwpx')],
  ])('%s', async (_name, path) => {
    const r = await open(path);
    expect(r.opened).toBe(false);
    expect(r.summary).toMatch(/하지 못함|맡기지 않은/);
  });

  it.skipIf(process.platform === 'win32')('받은 문서를 가리키는 링크 (이름은 결과 꼴이어도)', async () => {
    expect((await open(linkToGot)).opened).toBe(false);
  });

  it('만든 목록이 폴더를 담고 있어도 그 폴더 안의 다른 파일은 열지 않는다', async () => {
    expect((await open(other, [merged])).opened).toBe(false);
    expect((await open(merged, [merged])).opened).toBe(false);
  });
});
