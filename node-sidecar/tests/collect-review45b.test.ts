/** 45차 리뷰 남은 것: 문서 수합
 *  넣지 않은 시트를 확인 사항에 · 다시 만들기 실패 안내 · AI 로 뽑은 문서의 가림·일부 읽음 표시 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse } from 'kordoc';
import { markdownToHwpx } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { buildXlsx } from '../src/core/excel/xlsx.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));
vi.mock('../src/core/ai/status.js', () => ({ aiStatus: () => ({ configured: true }) }));
const extract = vi.hoisted(() => vi.fn());
vi.mock('../src/core/ai/extract.js', () => ({ extractTable: extract }));

let env: ReturnType<typeof setupEnv>;
let n = 0;
const fresh = () => { const d = join(env.work, `c45b-${n++}`); mkdirSync(d, { recursive: true }); return d; };
const md = async (path: string) => { const r = await parse(readFileSync(path)); if (!r.success) throw new Error(r.error); return r.markdown; };
beforeAll(() => { env = setupEnv(); });

describe('45차 남은 것: 문서 수합', () => {
  it('넣지 않은 시트(머리가 다른 시트)를 결과의 확인 사항에 적는다', async () => {
    const d = fresh();
    const x = join(d, '수요_세무과.xlsx');
    writeFileSync(x, await buildXlsx([
      { name: '제출', rows: [['부서', '희망인원'], ['세무과', '3']] },
      { name: '팀별', rows: [['팀', '과정', '인원'], ['세무1팀', '엑셀', '2']] },
    ]));
    const r = await call('collect_gather', { paths: [x], roster: ['세무과'], output_dir: join(d, 'out') });
    expect(r.columns.find((c: { label: string }) => c.label === '희망인원')?.total).toBe(3);
    expect(await md(r.output_path)).toMatch(/넣지 않은 시트: "팀별"/);
  }, 60_000);

  it('다시 만들기로 읽기 전용 앞 결과를 바꾸지 못하면 이 화면에서 할 일을 말한다', async () => {
    const d = fresh();
    const p = join(d, '수요_총무과.csv');
    writeFileSync(p, '부서,희망인원\n총무과,3\n');
    const first = await call('collect_gather', { paths: [p], roster: ['총무과'], output_dir: d });
    chmodSync(first.output_path, 0o444);
    try {
      await expect(call('collect_gather', { paths: [p], roster: ['총무과'], output_path: first.output_path, overwrite: true })).rejects.toThrow(/읽기 전용.*새 파일로 만들기/);
    } finally { chmodSync(first.output_path, 0o644); }
  }, 60_000);

  it('AI 로 뽑은 문서에 가린 꼴이 남았거나 일부만 읽었으면 확인 사항에 그렇게 적는다', async () => {
    const d = fresh();
    const form = async (name: string, body: string) => { const f = join(d, name); writeFileSync(f, Buffer.from(await markdownToHwpx(body))); return f; };
    const a = await form('신청_총무과.hwpx', '# 교육 신청\n\n| 성명 | 김가온 |\n| --- | --- |\n| 희망인원 | 2 |\n');
    const b = await form('신청_세무과.hwpx', '# 교육 신청\n\n| 성명 | 이가온 |\n| --- | --- |\n| 희망인원 | 3 |\n');
    const c = await form('신청_복지과.hwpx', '# 다른 서식\n\n신청자 박가온, 희망 인원 4명입니다.\n');
    const e = await form('신청_민원과.hwpx', '# 또 다른 서식\n\n신청자 최가온, 희망 인원 5명입니다.\n');
    extract.mockImplementation(async (q: { paths: string[]; columns: string[] }) => ({
      rows: q.paths.map((_, i) => Object.fromEntries(q.columns.map((col) => [col, i === 0 ? '●●●' : '5']))),
      output_path: join(d, 'ai.csv'), failed: [], masked: [q.paths[0]], partial: q.paths.slice(1),
    }));
    const r = await call('collect_gather', { paths: [a, b, c, e], roster: ['총무과', '세무과', '복지과', '민원과'], use_ai: true, output_dir: join(d, 'out') });
    const text = await md(r.output_path);
    expect(text).toMatch(/가린 개인정보 ● 남음/);
    expect(text).toMatch(/일부만 읽음/);
    // 값을 못 읽어 비운 칸이 있어도 ● 남음·일부만 읽음은 함께 적는다 (65차: 비운 칸 알림이 그 둘을 덮었다)
    const was = extract.getMockImplementation()!;
    extract.mockImplementation(async (q: { paths: string[]; columns: string[] }) => ({ ...(await was(q)), blanked: q.paths.map((path) => ({ path, columns: ['희망인원'] })) }));
    const both = await md((await call('collect_gather', { paths: [a, b, c, e], roster: ['총무과', '세무과', '복지과', '민원과'], use_ai: true, output_dir: join(d, 'out2') })).output_path);
    expect(both).toMatch(/비운 칸: 희망인원[^|]*가린 개인정보 ● 남음/);
    expect(both).toMatch(/비운 칸: 희망인원[^|]*일부만 읽음/);
  }, 60_000);
});
