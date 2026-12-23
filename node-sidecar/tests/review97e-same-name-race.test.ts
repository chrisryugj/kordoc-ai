/** 97차 5회: 결과 이름을 고르기만 하고 잡아 두지 않는 저장(신구대조표·표 뽑기·날인·용량 줄이기·취합·OCR 글·AI 항목 뽑기·그림 뽑기)은
 *  같은 이름을 고른 두 작업이 겹치면 뒤 작업이 앞 결과를 덮고 둘 다 같은 경로를 성공으로 돌려줬다(본창과 문서 카드 창, 앱과 MCP 엔진).
 *  다른 기능들처럼 이름을 빈 파일로 먼저 잡는다(claim) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, existsSync, mkdirSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { call, sample, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
let docs: string[];
const OLD = sample('1-받은공문_도민체육대회 참가 협조 요청.hwpx');
beforeAll(() => {
  env = setupEnv();
  // 다른 폴더의 같은 이름 문서 둘: 결과는 설정의 저장 폴더 한 곳에 같은 이름으로 간다
  docs = ['가', '나'].map((d) => { mkdirSync(join(env.work, d), { recursive: true }); return join(env.work, d, '계획.hwpx'); });
  copyFileSync(sample('4-보고서_디지털 행정 혁신 추진계획.hwpx'), docs[0]);
  copyFileSync(sample('2-결재전점검_연습.hwpx'), docs[1]);
});

describe('같은 이름을 고른 두 작업이 겹칠 때', () => {
  it('신구조문대비표: 서로 다른 파일로 남는다', async () => {
    const r = await Promise.all(docs.map((d) => call<{ output_path: string }>('compare_hwpx', { old_path: OLD, new_path: d })));
    expect(new Set(r.map((x) => x.output_path)).size).toBe(2);
    for (const x of r) expect(statSync(x.output_path).size).toBeGreaterThan(0);
  }, 60_000);

  it('신구대조표(엑셀): 서로 다른 파일로 남는다', async () => {
    const r = await Promise.all(docs.map((d) => call<{ output_path: string }>('compare', { old_path: OLD, new_path: d, export: 'xlsx' })));
    expect(new Set(r.map((x) => x.output_path)).size).toBe(2);
  }, 60_000);

  it('실패하면 잡아 둔 빈 파일을 남기지 않는다', async () => {
    const before = readdirSync(env.out).length;
    // 두 문서가 같으면 대조표를 만들지 않는다
    await expect(call('compare_hwpx', { old_path: docs[0], new_path: docs[0] })).rejects.toThrow('같습니다');
    expect(readdirSync(env.out).length).toBe(before);
    expect(existsSync(join(env.out, '계획_신구조문대비표 (3).hwpx'))).toBe(false);
  }, 60_000);
});
