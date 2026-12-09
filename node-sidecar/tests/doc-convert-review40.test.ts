/** 40차 리뷰: 한글로 바꾸기·서식 입히기
 *  자동 서식이 원문 번호·날짜를 바꾸면 서식 없이 · 글 파일은 줄마다 한 문단·기호는 글자로 · CSV 는 표로 · 아주 큰 표는 거절 · 개조식 표지 기관·날짜 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type IRBlock } from 'kordoc';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

import { toHwpx } from '../src/core/to-hwpx/index.js';
import { gongmunOptions, leadDate, restyle } from '../src/core/style/apply.js';
import type { StyleFormat } from '../src/types/rpc-contract.js';
import { call, sample, setupEnv } from './doc-helpers.js';

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const readBack = async (path: string) => {
  const { readFileSync } = await import('node:fs');
  const b = readFileSync(path);
  return parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer);
};
const letters = (s: string) => s.replace(/!\[[^\]]*\]\([^)]*\)/g, '').replace(/<[^>]+>/g, '').replace(/[^가-힣A-Za-z0-9]/g, '');
const kinds = (bs: IRBlock[]) => bs.map((b) => b.type);

describe('40차: 한글로 바꾸기', () => {
  it('자동 서식이 원문 번호·날짜를 바꾸면 서식 없이 바꾼다 (글자가 원문과 같다)', async () => {
    const src = join(env.work, '받은공문.pdf');
    copyFileSync(sample('1-받은공문_도민체육대회 참가 협조 요청.pdf'), src);
    const r = await toHwpx({ path: src, preset: 'auto', output_dir: join(env.work, 'out-auto') });
    expect(r.style).toBe('꾸밈 없이');
    expect(r.warnings.join(' ')).toMatch(/원문의 번호·날짜·제목이 바뀌어 서식 없이/);
    const { parseDoc } = await import('../src/core/converter/index.js');
    const before = await parseDoc(src, {});
    const after = await readBack(r.output_path);
    expect(after.success && letters(after.markdown)).toBe(letters(before.markdown));
  }, 120_000);

  it('글 파일은 줄마다 한 문단이고 마크다운 기호를 글자로 둔다', async () => {
    const src = join(env.work, '메모.txt');
    writeFileSync(src, '# 3층 회의실\n*중요* 참석자는 10분 전까지\n| 칸 | 나눔 |\n끝 줄');
    const r = await toHwpx({ path: src, output_dir: join(env.work, 'out-txt') });
    const back = await readBack(r.output_path);
    expect(back.success).toBe(true);
    if (!back.success) return;
    expect(kinds(back.blocks).filter((k) => k === 'table' || k === 'heading')).toEqual([]);
    const paras = back.blocks.filter((b) => b.type === 'paragraph').map((b) => b.text);
    expect(paras).toEqual(['# 3층 회의실', '*중요* 참석자는 10분 전까지', '| 칸 | 나눔 |', '끝 줄']);
  }, 60_000);

  it('CSV 는 표로 바꾼다 (쉼표 글로 남았다)', async () => {
    const src = join(env.work, '예산.csv');
    writeFileSync(src, '부서,인원,예산\n총무과,12,"1,500"\n기획과,8,900\n');
    const r = await toHwpx({ path: src, output_dir: join(env.work, 'out-csv') });
    const back = await readBack(r.output_path);
    expect(back.success).toBe(true);
    if (!back.success) return;
    const t = back.blocks.find((b) => b.type === 'table')?.table;
    expect(t?.rows).toBe(3);
    expect(t?.cells[1].map((c) => c.text)).toEqual(['총무과', '12', '1,500']);
  }, 60_000);

  it('표 칸이 10만을 넘으면 한글 문서로 바꾸지 않고 까닭을 알린다', async () => {
    const src = join(env.work, '큰표.csv');
    const row = Array.from({ length: 400 }, (_, i) => i).join(',');
    writeFileSync(src, Array.from({ length: 260 }, () => row).join('\n'));
    await expect(toHwpx({ path: src, output_dir: join(env.work, 'out-big') })).rejects.toThrow(/표 칸이 너무 많아\(약 10만 칸\)/);
  }, 60_000);
});

describe('40차: 서식 입히기 표지', () => {
  it('원문 앞쪽 날짜를 표지 날짜로 (없으면 비움)', () => {
    expect(leadDate('# 안전 점검 결과\n\n양천소방서\n\n2026. 6. 9.\n\n본문')).toBe('2026. 6. 9.');
    expect(leadDate('# 제목\n\n본문만 있음')).toBeUndefined();
  });

  it('개조식 표지 기관은 내 기관 정보가 먼저 (견본 기관 이름으로 만들었다)', async () => {
    await call('update_settings', { settings: { org: { name: '가온시', dept: '총무과' } } });
    try {
      const f = {
        version: 1, preset: 'gaejosik', paper: { size: 'A4', width_mm: 210, height_mm: 297, landscape: false },
        margins: { top: 15, bottom: 15, left: 20, right: 20, header: 10, footer: 10 }, body: { font: '휴먼명조', pt: 15, line_spacing: 160, gothic: false },
        numbering: { scheme: 'report', markers: ['□', '○'] }, levels: [], title: { kind: 'center' }, page_numbers: true, summary: '',
        stats: { paragraphs: 6, chars: 100 }, front: { cover: true, toc: false, org: '가온시 행정지원과' },
      } as unknown as StyleFormat;
      const g = gongmunOptions(f, { date: '2026. 6. 9.' });
      expect(g.cover).toEqual({ org: '가온시', dept: '총무과', date: '2026. 6. 9.' });
    } finally {
      await call('update_settings', { settings: { org: { name: '', dept: '' } } });
    }
  });

  it('글 파일을 서식에 맞출 때 줄마다 한 문단으로 (빈 줄 없는 줄들이 한 문단으로 붙었다)', async () => {
    const src = join(env.work, '점검결과.txt');
    writeFileSync(src, '가온시 생활 안전 점검 결과\n점검 기간: 6. 1. ~ 6. 5.\n점검 대상: 공원 12곳\n지적 사항: 놀이 기구 3건\n조치 계획: 7월까지 정비');
    const f = {
      version: 1, preset: 'report', paper: { size: 'A4', width_mm: 210, height_mm: 297, landscape: false },
      margins: { top: 15, bottom: 15, left: 20, right: 20, header: 10, footer: 10 }, body: { font: '휴먼명조', pt: 15, line_spacing: 160, gothic: false },
      numbering: { scheme: 'report', markers: ['□', '○'] }, levels: [], title: { kind: 'center' }, page_numbers: true, summary: '', stats: { paragraphs: 6, chars: 100 },
    } as unknown as StyleFormat;
    const { content } = await restyle(src, f);
    for (const line of ['점검 기간', '점검 대상', '지적 사항', '조치 계획']) {
      expect(content.markdown.split('\n').some((l) => l.includes(line) && !l.includes('가온시 생활'))).toBe(true);
    }
    expect(content.markdown).not.toMatch(/점검 기간[^\n]*점검 대상/);
  }, 60_000);
});
