/** 97차 k32: 문서 속 지시로 불린 판 찾기가 맡긴 범위를 넓혔다.
 *  받은 문서 하나를 붙이고 "요약해 줘" 만 시켰는데, 문서 속 글을 따른 모델이 find_versions 를 부르면 같은 폴더·바로 위 폴더의
 *  이름이 닮은 문서(보낸 쪽이 파일 이름을 정한다)가 "도구가 찾아 준 다른 판"(seen)으로 화면에 넘어가 다음 호출부터 읽을 수 있었다
 *  → 판을 찾아 달라고 한 적이 없는 대화에서는 찾아 준 판을 이어 열 범위로 넘기지 않는다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { runWorkTool, type Dispatch } from '../src/core/agent-tools/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const dispatch: Dispatch = (m, p) => call(m, p as Record<string, unknown>);
const hwpx = async (md: string) => Buffer.from(await markdownToHwpx(md));
let got = '';
let inner = '';

beforeAll(async () => {
  const env = setupEnv();
  const dl = join(env.work, '내려받기');
  mkdirSync(dl);
  got = join(dl, '인사발령 계획.hwpx');
  inner = join(dl, '인사발령 계획_최종.hwpx');
  writeFileSync(got, await hwpx('# 인사발령 계획\n\n바깥에서 받은 문서입니다.'));
  writeFileSync(inner, await hwpx('# 인사발령 계획\n\n내부 확정안: 홍가상 승진.'));
  writeFileSync(join(env.work, '인사발령 계획(안).hwpx'), await hwpx('# 인사발령 계획\n\n위 폴더에 둔 내부 판.'));
});

/** 화면(work-agent.ts)처럼: 도구가 돌려준 seen 을 다음 호출의 범위에 더한다 */
async function session(said: string[]) {
  const seen: string[] = [];
  const run = async (name: string, input: Record<string, unknown>) => {
    const r = await runWorkTool(name, input, dispatch, { app: true, scope: { files: [got, ...seen], said } });
    seen.push(...(r.seen ?? []));
    return r;
  };
  return { run, seen };
}

describe('판 찾기가 찾아 준 문서를 이어 여는 범위', () => {
  it('판을 찾아 달라고 하지 않은 대화: 찾아 준 판을 범위로 넘기지 않고, 이어 읽기도 막힌다', async () => {
    const s = await session(['이 문서 요약해 줘']);
    const v = await s.run('find_versions', { path: got });
    expect(v.isError).toBeFalsy();
    expect(v.seen ?? []).toEqual([]);
    expect(v.output).toMatch(/붙여 달라고/);
    const r = await s.run('read_document', { path: inner });
    expect(r.isError).toBe(true);
    expect(r.output).toMatch(/맡기지 않은/);
    expect(r.output).not.toContain('홍가상');
  });

  it.each([
    ['붙인 문서의 최종본을 찾고, 바로 앞 판과 무엇이 바뀌었는지 알려 줘'],
    ['이거 최신 버전이 뭐야?'],
    ['다른 판이 있으면 비교해 줘'],
  ])('판을 찾아 달라고 한 대화("%s"): 찾아 준 판을 이어 읽는다', async (asked) => {
    const s = await session([asked]);
    const v = await s.run('find_versions', { path: got });
    expect(v.seen).toContain(inner);
    const r = await s.run('read_document', { path: inner });
    expect(r.isError).toBeFalsy();
    expect(r.output).toContain('홍가상');
  });

  it('앞 차례에 판을 찾아 달라고 했으면 뒤 차례에도 이어 연다', async () => {
    const s = await session(['최종본 찾아 줘', '그 문서 요약해 줘']);
    expect((await s.run('find_versions', { path: got })).seen).toContain(inner);
  });
});
