/** 58차 리뷰: 받은 공문
 *  M2 큰 글 파일(.txt·.md)을 통째로 읽어 주 스레드에서 정리·뽑기를 해 50MB 에 엔진이 11초 멈췄다 → 앞부분만 읽는다
 *  L1 접수대장 "요청 사항" 칸이 엑셀 칸 한도 32,767자를 넘었다(요청 600개 공문 54,497자) → 자르고 "외 n건"
 *  L2 HTML 표가 200개를 넘으면 남은 표 태그가 요청 글로 샜다 → 남은 표 태그를 지운다 */

import { describe, it, expect, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { call, setupEnv } from './doc-helpers.js';
import { extractInbox } from '../src/core/inbox/extract.js';
import { budget } from './cpu-time.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const HEAD = '가온시\n수신 각 부서장\n제목 실적 제출\n';
const LINE = '가. 2027. 1. 5.(화)까지 부서별 추진 실적 자료를 서식에 맞추어 제출하여 주시기 바랍니다.\n';

/** inbox_add 동안 이벤트 루프가 가장 오래 멈춘 시간 */
async function stall(path: string): Promise<{ gap: number; r: { items: Array<{ title?: string; requests: unknown[] }>; failed: unknown[] } }> {
  let gap = 0;
  let last = performance.now();
  const timer = setInterval(() => { const now = performance.now(); gap = Math.max(gap, now - last); last = now; }, 10);
  const r = await call('inbox_add', { paths: [path] });
  clearInterval(timer);
  return { gap, r };
}

describe('M2 큰 글 파일', () => {
  it('크기를 두 배로 해도 엔진이 멈추는 시간이 늘지 않는다 (앞부분만 읽음), 제목·요청은 읽는다', async () => {
    const env = setupEnv();
    const sized = (mb: number) => {
      const p = join(env.work, `큰공문_${mb}.txt`);
      writeFileSync(p, HEAD + LINE.repeat(Math.ceil((mb * 1048576) / Buffer.byteLength(LINE))));
      return p;
    };
    const a = await stall(sized(8));
    const b = await stall(sized(16));
    expect(a.r.failed).toEqual([]);
    expect(b.r.items[0]).toMatchObject({ title: '실적 제출' });
    expect(b.r.items[0].requests.length).toBeGreaterThan(0);
    // 통째로 읽으면 두 배 크기에 두 배로 멈춘다 (8MB 1.8초 → 16MB 3.5초 꼴)
    expect(b.gap).toBeLessThan(a.gap * 1.5 + budget(300));
  }, 120_000);
  it('앞부분에서 자를 때 글자 가운데서 자르지 않는다 (UTF-8 한글이 깨지지 않음)', async () => {
    const env = setupEnv();
    const p = join(env.work, '한줄긴공문.md');
    // 줄마다 3바이트 글자: 256KB 경계가 글자 가운데에 걸리게 길이를 맞춘다
    writeFileSync(p, `${HEAD}${LINE}${'가나다라마바사아자차카타파하'.repeat(7000)}\n`.repeat(4));
    const { r } = await stall(p);
    expect(r.failed).toEqual([]);
    expect(r.items[0]).toMatchObject({ title: '실적 제출' });
    expect(r.items[0].requests.length).toBe(1);
  }, 60_000);
});

describe('L1 접수대장 엑셀 칸 한도', () => {
  it('요청 600개 공문의 요청 사항 칸은 32,767자 안에서 자르고 "외 n건"', async () => {
    const env = setupEnv();
    const lines = ['가온시', '수신 각 부서장', '제목 사업별 추진 실적 제출'];
    for (let i = 0; i < 600; i++) {
      const d = new Date(Date.UTC(2027, 0, 1 + i));
      lines.push(`(${i + 1}) 가온시 디지털 행정 혁신 추진 과제 세부 사업 ${i + 1}번의 추진 실적과 예산 집행 현황 및 향후 계획 자료를 서식에 맞추어 ${d.getUTCFullYear()}. ${d.getUTCMonth() + 1}. ${d.getUTCDate()}.까지 제출하여 주시기 바랍니다.`);
    }
    lines.push('끝.');
    const p = join(env.work, '요청많은공문.txt');
    writeFileSync(p, lines.join('\n'));
    const added = await call('inbox_add', { paths: [p] });
    expect(added.items[0].requests.length).toBeGreaterThan(300);
    const x = await call('inbox_export', { output_path: join(env.out, '접수대장.xlsx') });
    const zip = await JSZip.loadAsync(readFileSync(x.output_path));
    const sheet = await zip.file('xl/worksheets/sheet1.xml')!.async('string');
    const texts = [...sheet.matchAll(/<t\b[^>]*>([^<]*)<\/t>/g)].map((m) => m[1].replace(/&(?:amp|lt|gt|quot|apos);/g, '_'));
    const longest = texts.reduce((a, t) => (t.length > a.length ? t : a), '');
    expect(longest.length).toBeLessThanOrEqual(32_767);
    expect(longest).toMatch(/\n외 \d+건$/);
    const kept = longest.split('\n').length - 1;
    expect(Number(/외 (\d+)건$/.exec(longest)![1]) + kept).toBe(added.items[0].requests.length);
  }, 60_000);
});

describe('L2 HTML 표 200개 넘는 공문', () => {
  it('표 300개 뒤 본문이 와도 표 태그가 요청 글로 새지 않는다', () => {
    const table = (i: number) => `<table><tr><td>번호</td><td>부서</td><td>기한</td></tr><tr><td>${i}</td><td>총무과</td><td>12. 20.까지 제출</td></tr></table>\n`;
    const md = Array.from({ length: 300 }, (_, i) => table(i)).join('') + '가온시\n수신 각 부서장\n제목 2027년 예산 자료 제출\n1. 붙임 자료를 12. 20.(금)까지 제출하여 주시기 바랍니다. 끝.\n';
    const r = extractInbox(md, '2026-12-11');
    expect(r.requests.length).toBeGreaterThan(0);
    expect(r.requests.filter((q) => /<\/?t[rdh]\b|<\/?table/i.test(q.text))).toEqual([]);
  });
});
