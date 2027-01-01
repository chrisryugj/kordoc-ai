/** 정한 쪽 수 안으로 AI 줄이기: 가짜 OpenAI 호환 서버, 쪽은 진짜 kordoc 조판 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { startFakeOpenAi, lastUser, type ChatBody, type FakeServer } from './ai-fake-server.js';

vi.mock('../src/infra/progress.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../src/infra/progress.js')>()),
  sendProgress: () => {},
  sendToken: () => {},
}));

import { updateSettings } from '../src/infra/config.js';
import { fitPagesWithAi, shortened, trimmable } from '../src/core/ai/fit-pages.js';
import { draftDocument } from '../src/core/ai/draft.js';
import { generateHwpx } from '../src/core/gongmun/index.js';
import { kordocPageCount } from '../src/core/render/kordoc-preview.js';
import { tempDir } from './tmp-dirs.js';

process.env.KORDOC_AI_DATA_DIR = tempDir('kordoc-ai-fitpages-');
const signal = () => new AbortController().signal;
const OPT = { preset: 'report', page_numbers: true, end_mark: true } as const;

type Edit = { line: number | string; head?: string; text: string };
let edits: (rows: Array<{ n: number; text: string }>, body: ChatBody) => unknown = () => [];
let fake: FakeServer;
beforeAll(async () => {
  fake = await startFakeOpenAi({
    reply: (b) => {
      const rows = [...lastUser(b).matchAll(/^(\d+)줄: (.+)$/gm)].map(([, n, text]) => ({ n: Number(n), text }));
      return rows.length ? JSON.stringify({ edits: edits(rows, b) }) : '# 시설 점검 결과 보고\n\n□ 점검을 마침';
    },
  });
  await updateSettings({ ai: { provider: 'openai', openai: { base_url: `${fake.url}/v1`, model: 'test-model' } }, privacy: { offline: false } });
});
afterAll(async () => { await fake.close(); });
beforeEach(() => { edits = () => []; });

const pagesOf = async (markdown: string, opt: object = OPT) =>
  kordocPageCount(Buffer.from((await generateHwpx({ ...opt, markdown, preview_only: true, preview_hwpx: true })).preview_hwpx_b64!, 'base64'));

const SUBJECT = ['경로당', '도서관', '체육관', '주차장', '공원', '복지관', '어린이집', '보건소', '시장', '박물관', '수영장', '공연장', '주민센터', '청소년관', '자전거길', '산책로', '쉼터', '전시관', '화장실', '놀이터', '운동장'];
/** 장 셋, 장마다 □ 하나에 ㅇ 여러 개 */
const report = (per: number) => {
  const out = ['# 2026년 시설 점검 결과 보고', '', '> 시설 점검 결과와 앞으로 할 일을 보고하고자 함'];
  ['현황', '주요 내용', '향후 계획'].forEach((h, c) => {
    out.push('', `## ${h}`, '', `□ ${h} 요약`);
    for (let i = 0; i < per; i++) out.push(`  ㅇ ${SUBJECT[c * per + i]} 시설 점검을 마치고 고칠 곳을 부서별로 나눠 정리함`);
  });
  return `${out.join('\n')}\n`;
};
const MD = report(5);
const pick = (rows: Array<{ n: number; text: string }>, text = ''): Edit[] => rows.filter((r) => r.text.trim().startsWith('ㅇ')).map((r) => ({ line: r.n, head: r.text.trim().slice(2, 12), text }));

describe('ai_fit_pages', () => {
  it('정한 쪽에 이미 들어가면 AI 를 부르지 않는다', async () => {
    const n = fake.chats().length;
    const md = report(1);
    expect(await fitPagesWithAi({ ...OPT, markdown: md, pages: 1 }, signal())).toEqual({ markdown: md, pages_before: 1, pages: 1, changes: [] });
    expect(fake.chats().length).toBe(n);
  });

  it('AI 가 고른 차례대로, 들어갈 만큼만 뺀다', async () => {
    edits = (rows) => pick(rows).reverse();
    const r = await fitPagesWithAi({ ...OPT, markdown: MD, pages: 1 }, signal());
    expect([r.pages_before, r.pages]).toEqual([2, 1]);
    expect(await pagesOf(r.markdown)).toBe(1);
    expect(r.changes.length).toBeGreaterThan(0);
    // 마지막에 뺀 줄을 되살리면 다시 넘친다
    const first = r.changes[0].before;
    const lines = MD.split('\n');
    const gone = new Set(r.changes.slice(1).map((c) => c.before));
    expect(first).toContain('점검을 마치고');
    expect(await pagesOf(lines.filter((l) => !gone.has(l.replace(/^\s*(ㅇ|□)\s|^##\s/, ''))).join('\n'))).toBe(2);
    // 남은 줄은 글자 하나 바뀌지 않았다
    for (const l of r.markdown.split('\n')) expect(lines).toContain(l);
  });

  it('장의 글이 다 빠지면 이름뿐인 항목과 장 제목도 같이 뺀다', async () => {
    edits = (rows) => [...pick(rows).slice(14), ...pick(rows).slice(0, 14)];
    const r = await fitPagesWithAi({ ...OPT, markdown: report(7), pages: 1 }, signal());
    expect(r.pages).toBe(1);
    expect(r.markdown).not.toContain('향후 계획');
    expect(r.changes.map((c) => c.before)).toEqual(expect.arrayContaining(['향후 계획', '향후 계획 요약']));
    expect(r.markdown).toContain('## 현황');
  });

  it('줄여 쓴 글은 그 줄에만 넣고 부호와 들여쓰기는 그대로 둔다', async () => {
    const long = ' 점검에서 나온 고칠 곳을 부서별로 나눠 정리하고 부서마다 담당자를 정해 차례로 고쳐 나가기로 함';
    const md = `# 점검 결과 보고\n\n## 현황\n\n□ 점검 요약\n${SUBJECT.slice(0, 12).map((s) => `  ㅇ ${s}${long}`).join('\n')}\n`;
    edits = (rows) => pick(rows).map((e) => ({ ...e, text: `${rows.find((r) => r.n === e.line)!.text.trim().slice(2).split(' ')[0]} 점검에서 나온 고칠 곳을 부서별로 정리함` }));
    const r = await fitPagesWithAi({ ...OPT, markdown: md, pages: 1 }, signal());
    expect([r.pages_before, r.pages]).toEqual([2, 1]);
    expect(r.markdown).toContain('  ㅇ 경로당 점검에서 나온 고칠 곳을 부서별로 정리함');
    expect(r.changes[0].after).toBe('경로당 점검에서 나온 고칠 곳을 부서별로 정리함');
  });

  it('줄 번호가 밀린 답은 옮겨 쓴 앞 글자로 그 줄을 찾고, 못 찾으면 버린다', async () => {
    edits = (rows) => pick(rows).reverse().map((e) => ({ ...e, line: (e.line as number) - 1 }));
    const r = await fitPagesWithAi({ ...OPT, markdown: MD, pages: 1 }, signal());
    expect(r.pages).toBe(1);
    // 번호대로면 첫 ㅇ 대신 "□ … 요약" 이 빠진다
    expect(r.markdown).toContain('□ 현황 요약');
    edits = (rows) => pick(rows).map((e) => ({ ...e, head: '문서에 없는 글' }));
    expect((await fitPagesWithAi({ ...OPT, markdown: MD, pages: 1 }, signal())).markdown).toBe(MD);
  });

  it('표지·목차가 쪽을 차지해 다 빼도 안 들어가면 AI 를 부르지 않고 알린다', async () => {
    const n = fake.chats().length;
    const r = await fitPagesWithAi({ ...OPT, preset: 'gaejosik', markdown: MD, pages: 1 }, signal());
    expect(r.stuck).toBe(true);
    expect([r.markdown, r.changes]).toEqual([MD, []]);
    expect(fake.chats().length).toBe(n);
  });

  it('꼴이 다른 답이면 글을 그대로 둔다', async () => {
    for (const bad of [null, {}, 'x', [null, 3, { line: 9 }, { line: 999, text: '' }, { line: 1, text: '' }, { line: '제목', text: '' }]]) {
      edits = () => bad;
      const r = await fitPagesWithAi({ ...OPT, markdown: MD, pages: 1 }, signal());
      expect([r.markdown, r.changes, r.pages]).toEqual([MD, [], 2]);
    }
  });

  it('쪽 수가 없거나 벗어나면 할 일을 알린다', async () => {
    for (const pages of [0, 1.5, 11, Number.NaN]) await expect(fitPagesWithAi({ ...OPT, markdown: MD, pages }, signal())).rejects.toThrow('1~10쪽');
  });

  it('번호 목록은 가운데를 빼지 않는다', async () => {
    const md = `# 안전 점검 안내\n\n${Array.from({ length: 40 }, (_, i) => `${i + 1}. ${SUBJECT[i % 21]} ${i + 1}호 점검 일정을 미리 알림`).join('\n')}\n`;
    edits = (rows) => rows.map((r) => ({ line: r.n, head: r.text.slice(0, 12), text: '' })).slice(0, 20).concat(rows.slice(-8).map((r) => ({ line: r.n, head: r.text.slice(0, 12), text: '' })));
    const r = await fitPagesWithAi({ preset: 'official', page_numbers: true, end_mark: true, markdown: md, pages: 1 }, signal());
    expect([r.pages_before, r.pages]).toEqual([2, 1]);
    const left = [...r.markdown.matchAll(/^(\d+)\. /gm)].map((m) => Number(m[1]));
    expect(left).toEqual(left.map((_, i) => i + 1));
  });
});

describe('고를 수 있는 줄과 줄인 글', () => {
  it('제목·요지·표·두문·관련·붙임·끝·결론 줄은 고르지 못한다', () => {
    const lines = ['# 제목', '수신: 총무과', '> 요지', '(2026. 1. 1. 총무과)', '## 현황', '1. 관련: 총무과-12', '□ 배경', '  ㅇ 점검함', '| 구분 | 수 |', '※ 참고 글', '⇒ 결론', '붙임 1. 명단 1부.  끝.', '본문은 이걸로 마침. 끝.'];
    expect(trimmable(lines).map((i) => lines[i].trim())).toEqual(['□ 배경', 'ㅇ 점검함', '※ 참고 글']);
  });

  it('없던 숫자·빠진 부정·다른 글·늘어난 글·되돌리지 못한 가림은 버린다', () => {
    const line = '  ㅇ 저녁 강좌는 12월까지 8개를 운영하고 새로 모집하지 않기로 함';
    expect(shortened(line, '저녁 강좌 8개 12월까지 운영, 새로 모집하지 않음')).toBe('  ㅇ 저녁 강좌 8개 12월까지 운영, 새로 모집하지 않음');
    expect(shortened(line, '12줄: ㅇ 저녁 강좌 8개 운영, 모집하지 않음')).toBe('  ㅇ 저녁 강좌 8개 운영, 모집하지 않음');
    expect(shortened(line, '저녁 강좌 9개 12월까지 운영, 새로 모집하지 않음')).toBeUndefined();
    expect(shortened(line, '저녁 강좌는 12월까지 8개를 운영하고 새로 모집')).toBeUndefined();
    expect(shortened('  ㅇ 저녁 강좌는 12월까지 8개를 계속 운영하기로 함', '저녁 강좌 12월까지 8개 운영하지 않음')).toBeUndefined();
    expect(shortened(line, '체육관 수리비를 내년 예산에 넣지 않음')).toBeUndefined();
    expect(shortened(line, `${line} 그리고 더 함`)).toBeUndefined();
    expect(shortened('  ㅇ 문의는 총무과 김가온 010-2345-6789 로 하기 바람', '문의는 총무과 김가온 010-●●●●-6789')).toBeUndefined();
  });
});

describe('쪽 수를 정한 초안', () => {
  it('한 장 보고와 쪽 수를 정한 초안에는 그 서식에 들어가는 항목 수를 알린다', async () => {
    const system = async (p: object) => {
      await draftDocument({ instruction: '시설 점검 결과 보고', org: false, ...p }, signal());
      return fake.chats().at(-1)!.messages.find((m) => m.role === 'system')!.content;
    };
    expect(await system({ kind: 'onepage' })).toContain('A4 1쪽 안에 들어가게 씁니다. 이 서식은 1쪽에 항목이 11개쯤');
    expect(await system({ kind: 'onepage', length: 'long' })).not.toContain('쪽 안에 들어가게');
    expect(await system({ preset: 'gwangjin', pages: 2, length: 'short' })).toContain('2쪽에 항목이 27개쯤');
    const many = await system({ preset: 'official', pages: 3 });
    expect(many).toContain('A4 3쪽 안에');
    expect(many).not.toContain('개쯤');
  });
});
