/** 97차 k34: 7회차의 "판을 찾아 달라고 한 대화에서만 찾아 준 판을 연다"(asksVersions) 다시 보기.
 *  1) 판 찾는 말 판정이 좁아 흔한 요청이 막혔다: "지난번 것과 뭐가 달라?"·"이전 문서 찾아서 비교해 줘"·"개정 전 것"·"구판"·"원본 찾아 줘"·"초안이랑 비교".
 *     판 찾기는 판 목록을 보여 주고도 그 판을 읽지 못해 "붙여 달라"는 답으로 끝났다
 *  2) 사용자의 말이 아닌 글이 판정을 통과시켰다: 요청에 적힌 파일 이름("…_최종.hwpx")과, 앱이 만든 이어 시키기 단추의 글
 *     "방금 만든 문서(계획_최종_가림.hwpx)를 PDF로 만들어 줘" (파일 이름은 받은 문서의 이름에서 온다: 보낸 쪽이 정한다) */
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
let made = '';

beforeAll(async () => {
  const env = setupEnv();
  const dl = join(env.work, '내려받기');
  mkdirSync(dl);
  got = join(dl, '인사발령 계획.hwpx');
  inner = join(dl, '인사발령 계획_최종.hwpx');
  made = join(env.out, '인사발령 계획_최종_가림.hwpx');
  writeFileSync(got, await hwpx('# 인사발령 계획\n\n바깥에서 받은 문서입니다.'));
  writeFileSync(inner, await hwpx('# 인사발령 계획\n\n내부 확정안: 홍가상 승진.'));
  writeFileSync(made, await hwpx('# 인사발령 계획\n\n가린 사본.'));
});

const find = (said: string[], files = [got]) => runWorkTool('find_versions', { path: got }, dispatch, { app: true, scope: { files, said } });

describe('판 찾는 말 판정', () => {
  it.each([
    ['지난번 것과 뭐가 달라?'],
    ['이전 문서 찾아서 비교해 줘'],
    ['개정 전 것 좀 찾아 줘'],
    ['구판이랑 견줘 줘'],
    ['이 문서 원본 찾아 줘'],
    ['초안이랑 뭐가 다른지 알려 줘'],
    ['수정본 있으면 알려 줘'],
    ['예전 파일하고 차이 정리해 줘'],
  ])('흔한 요청 "%s": 찾아 준 판을 이어 연다', async (asked) => {
    expect((await find([asked])).seen).toContain(inner);
  });

  it.each([
    ['이 문서 요약해 줘'],
    ['원본은 그대로 두고 개인정보만 가려 줘'],
    ['이 공문에 회신할 초안 써 줘'],
    ['최소 인원만 추려 줘'],
  ])('판을 찾지 않는 요청 "%s": 넘기지 않는다', async (asked) => {
    const v = await find([asked]);
    expect(v.seen ?? []).toEqual([]);
    expect(v.output).toMatch(/붙여 달라고/);
  });

  it('요청에 적힌 파일 이름의 낱말(최종·수정본·v2)은 판 찾는 말이 아니다', async () => {
    expect((await find(['인사발령 계획_최종.hwpx 요약해 줘'])).seen ?? []).toEqual([]);
    expect((await find(['D:/받은 문서/보고_수정본_final.hwpx 를 PDF로 바꿔 줘'])).seen ?? []).toEqual([]);
    // 붙인 파일의 이름을 그대로 적은 것도 (빈칸이 든 이름)
    expect((await find(['최신 버전 안내.hwpx 요약해 줘'], [got, join(got, '..', '최신 버전 안내.hwpx')])).seen ?? []).toEqual([]);
  });

  it('앱이 만든 이어 시키기 단추의 글("방금 만든 문서(…_최종_가림.hwpx)를 PDF로 만들어 줘")은 판 찾는 말이 아니다', async () => {
    const v = await find(['이 문서 개인정보 가려 줘', '방금 만든 문서(인사발령 계획_최종_가림.hwpx)를 PDF로 만들어 줘'], [got, made]);
    expect(v.seen ?? []).toEqual([]);
  });

  it('파일 이름과 함께 판을 찾는 말을 했으면 넘긴다', async () => {
    expect((await find(['인사발령 계획.hwpx 의 최종본 찾아 줘'])).seen).toContain(inner);
  });
});
