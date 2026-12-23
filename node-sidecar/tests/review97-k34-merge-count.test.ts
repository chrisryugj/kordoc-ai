/** 97차 k34: 작업 AI 의 명부로 여러 장 만들기(mail_merge)는 20장을 넘으면 "사용자에게 장수를 확인받고 count 에 넣어 다시 부르라"고
 *  돌려주는데, 그 count 를 모델이 스스로 채워 바로 다시 부를 수 있었다: 붙인 폴더의 문서 속 지시를 따른 모델이 수천 장을 만들 수 있다.
 *  → 앱 안 대화에서는 사용자의 요청 글에 그 장수나 "전부 만들어" 같은 말이 있거나, 앞 차례에 장수를 물은 뒤 사용자가 그러라고 답했을 때만 만든다 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';
import { tempDir } from './tmp-dirs.js';

const dir = tempDir('kordoc-ai-k34-merge-');
const form = join(dir, '안내문.hwpx');
let seq = 0;
/** 대화마다 다른 명부 (앞 차례에 물은 기록은 대화·명부·장수로 가른다) */
const roster = () => { const p = join(dir, `명부${++seq}.xlsx`); writeFileSync(p, 'PK'); return p; };
beforeAll(() => writeFileSync(form, 'PK'));

function engine(rows: number) {
  const made = vi.fn();
  const d = (async (m: string) => {
    if (m === 'mail_merge_plan') return { rows, fields: [] };
    if (m === 'mail_merge') { made(); return { outputs: Array.from({ length: rows }, (_, i) => join(dir, `out/${i}.hwpx`)), output_dir: join(dir, 'out'), failed: [] }; }
    throw new Error(m);
  }) as unknown as Dispatch;
  return { d, made };
}
const run = (d: Dispatch, data: string, count: number | undefined, said?: string[]) =>
  runWorkTool('mail_merge', { template_path: form, data_path: data, ...(count === undefined ? {} : { count }) }, d, { app: true, ...(said ? { scope: { files: [dir], said } } : {}) });

describe('mail_merge 장수 확인: 사용자의 말로만', () => {
  it('"요약해 줘" 만 시킨 대화에서 모델이 count 를 채워 불러도 만들지 않는다 (종전: 2,000장을 만들었다)', async () => {
    const { d, made } = engine(2000);
    const r = await run(d, roster(), 2000, ['이 폴더 문서 요약해 줘']);
    expect(made).not.toHaveBeenCalled();
    expect(r.files ?? []).toEqual([]);
    expect(r.output).toMatch(/2,000장/);
    expect(r.output).toMatch(/사용자에게.*물어/);
    expect(r.output).toMatch(/count 를 스스로/);
  });

  it('여러 장을 만들어 달라고 했어도, 장수를 묻지 않고 같은 차례에 count 를 채워 다시 부르면 만들지 않는다', async () => {
    const { d, made } = engine(25);
    const data = roster();
    const said = ['명부로 안내문 만들어 줘'];
    expect((await run(d, data, undefined, said)).summary).toMatch(/장수 확인 필요/);
    await run(d, data, 25, said);
    expect(made).not.toHaveBeenCalled();
  });

  it.each([
    ['명부로 안내문 25장 만들어 줘'],
    ['명부에 있는 25명 안내문 만들어 줘'],
    ['명부 전부 안내문으로 만들어 줘'],
    ['명부에 있는 사람 모두에게 보낼 안내문을 작성해 줘'],
  ])('요청 글에 장수나 전부 만들라는 말이 있으면("%s") 만든다', async (text) => {
    const { d, made } = engine(25);
    const r = await run(d, roster(), 25, [text]);
    expect(made).toHaveBeenCalledTimes(1);
    expect(r.files).toHaveLength(25);
  });

  it('쉼표 든 장수("1,250장")도 알아본다. 다른 수는 아니다', async () => {
    const a = engine(1250);
    await run(a.d, roster(), 1250, ['명부로 1,250장 만들어 줘']);
    expect(a.made).toHaveBeenCalledTimes(1);
    const b = engine(1250);
    await run(b.d, roster(), 1250, ['명부로 250장 만들어 줘']);
    expect(b.made).not.toHaveBeenCalled();
  });

  it('"모두 요약해 줘"의 모두는 만들라는 말이 아니다', async () => {
    const { d, made } = engine(300);
    await run(d, roster(), 300, ['이 폴더 문서 모두 요약해 줘']);
    expect(made).not.toHaveBeenCalled();
  });

  it('앞 차례에 장수를 물었고 사용자가 그러라고 답하면 만든다 ("응 만들어 줘"·"네"·"그대로 진행해")', async () => {
    for (const reply of ['응 만들어 줘', '네', '그대로 진행해', '좋아요 부탁합니다']) {
      const { d, made } = engine(120);
      const data = roster();
      const first = [`${reply} 전 대화 ${seq}: 명부로 안내문 만들어 줘`.slice(reply.length + 1)];
      expect((await run(d, data, undefined, first)).summary).toMatch(/장수 확인 필요/);
      const r = await run(d, data, 120, [...first, reply]);
      expect(made, reply).toHaveBeenCalledTimes(1);
      expect(r.files).toHaveLength(120);
    }
  });

  it('물은 뒤 사용자가 하지 말라고 했거나 다른 일을 시켰으면 만들지 않는다', async () => {
    for (const reply of ['아니 하지 마', '잠깐, 명부부터 확인할게', '그건 됐고 이 문서 요약해 줘']) {
      const { d, made } = engine(120);
      const data = roster();
      const first = [`대화 ${++seq}: 명부로 안내문 만들어 줘`];
      await run(d, data, undefined, first);
      await run(d, data, 120, [...first, reply]);
      expect(made, reply).not.toHaveBeenCalled();
    }
  });

  it('장수를 물은 적이 없는 대화의 "응"은 장수 확인이 아니다', async () => {
    const { d, made } = engine(120);
    await run(d, roster(), 120, ['이 폴더 문서 요약해 줘', '응 고마워']);
    expect(made).not.toHaveBeenCalled();
  });

  it('20장까지는 묻지 않고, 범위 없는 호출(MCP)은 종전대로 count 로 받는다', async () => {
    const small = engine(20);
    await run(small.d, roster(), undefined, ['이 폴더 문서 요약해 줘']);
    expect(small.made).toHaveBeenCalledTimes(1);
    const mcp = engine(300);
    expect((await run(mcp.d, roster(), undefined)).summary).toMatch(/장수 확인 필요/);
    await run(mcp.d, roster(), 300);
    expect(mcp.made).toHaveBeenCalledTimes(1);
  });
});
