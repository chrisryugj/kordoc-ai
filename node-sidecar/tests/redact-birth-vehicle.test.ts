/** 생년월일·차량번호 항목(kordoc 4.26.44~): 미리 찾아보기, 한글 사본, 글 사본, PDF 쪽 글이 같은 자리를 가리고 결재 전 점검이 알린다.
 *  외부 AI 로 보낼 글에서는 차량번호만 가린다(생년월일은 이름처럼 그대로 보낸다) */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hwpxToHwp, markdownToHwpx, parse } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { excerptRange } from '../src/core/redact/cut.js';
import { redactMarkdownCells, redactText } from '../src/core/redact/rules.js';
import { maskForCloud } from '../src/infra/llm/index.js';
import type { RedactRule } from '../src/types/rpc-contract.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const ALL: RedactRule[] = ['rrn', 'phone', 'email', 'card', 'account', 'passport', 'driver', 'brn', 'name', 'address', 'birth', 'vehicle'];
const MD = `# 배차 신청

| 성명 | 생년월일 | 차량번호 |
| --- | --- | --- |
| 김가온 | 1990. 1. 1. | 12가3456 |

주민등록번호 900202-1234567, 접수일 2026. 12. 24.

안내문 300부 2026년 제작, 견인 대상은 123가4567 차량이다.
`;
/** 가려야 할 글과 남아야 할 글 */
const gone = ['1990. 1. 1.', '12가3456', '900202', '123가4567'];
const kept = ['2026. 12. 24.', '300부 2026년'];
const check = (text: string) => {
  for (const g of gone) expect(text, g).not.toContain(g);
  for (const k of kept) expect(text, k).toContain(k);
};
const read = async (path: string) => { const r = await parse(new Uint8Array(readFileSync(path)).buffer as ArrayBuffer); return r.success ? r.markdown : ''; };

describe('생년월일·차량번호', () => {
  let work = '';
  beforeAll(async () => {
    work = setupEnv().work;
    const hwpx = await markdownToHwpx(MD);
    writeFileSync(join(work, '배차.hwpx'), new Uint8Array(hwpx));
    writeFileSync(join(work, '배차.hwp'), new Uint8Array(await hwpxToHwp(hwpx)));
    writeFileSync(join(work, '배차.md'), MD);
  });

  it.each(['배차.hwpx', '배차.hwp', '배차.md'])('사본에서 가리고, 미리 찾아보기와 수가 같다: %s', async (name) => {
    const path = join(work, name);
    const seen = await call('redact', { path, rules: ALL, dry_run: true });
    const count = (rule: string) => seen.hits.find((h: { rule: string }) => h.rule === rule)?.count;
    expect([count('birth'), count('vehicle')]).toEqual([1, 2]);
    const r = await call('redact', { path, rules: ALL });
    check(name.endsWith('.md') ? readFileSync(r.output_path, 'utf8') : await read(r.output_path));
    expect(r.residual).toBe(0);
    expect(r.unchecked_rules).toEqual([]);
  }, 60_000);

  it('고르지 않으면 그대로 둔다', async () => {
    const r = await call('redact', { path: join(work, '배차.hwpx'), rules: ['rrn', 'phone'] });
    const text = await read(r.output_path);
    for (const t of ['1990. 1. 1.', '12가3456', '900202-']) expect(text).toContain(t);
    expect(r.unchecked_rules).toEqual(expect.arrayContaining(['birth', 'vehicle']));
  }, 60_000);

  it('PDF 쪽 글과 칸에 나눠 적은 주민등록번호도 같은 규칙', () => {
    check(redactText(`생년월일 1990. 1. 1.\r\n차량번호 12가3456\r\n주민등록번호 900202-1234567\r\n접수일 2026. 12. 24.\r\n안내문 300부 2026년`, { rules: ALL }).text);
    const split = redactMarkdownCells('| 주민등록번호 | 900202 | - | 1234567 |\n| --- | --- | --- | --- |\n| 비고 | 가 | 나 | 다 |', { rules: ALL }).text;
    expect(split).not.toMatch(/900202|234567/);
  });

  it.each([
    ['이름표가 같은 줄', '| 생년월일 | 1990 | 1 | 1 |\n| --- | --- | --- | --- |\n| 접수일 | 2026 | 12 | 24 |\n'],
    ['이름표 칸을 세로로 합침', '<table>\n<tr><td rowspan="2">생년월일</td><td>1990</td><td>1</td><td>1</td></tr>\n<tr><td>양력</td><td>음력</td><td>해당 없음</td></tr>\n<tr><td>접수일</td><td>2026</td><td>12</td><td>24</td></tr>\n</table>\n'],
    ['이름표가 합친 열 머리', '<table>\n<tr><td rowspan="2">성명</td><td colspan="3">생년월일</td><td colspan="3">접수일</td></tr>\n<tr><td>연</td><td>월</td><td>일</td><td>연</td><td>월</td><td>일</td></tr>\n<tr><td>김가온</td><td>1990</td><td>1</td><td>1</td><td>2026</td><td>12</td><td>24</td></tr>\n</table>\n'],
    ['같은 줄에 전화번호도 나눠 적음', '<table>\n<tr><td>생년월일</td><td>1990</td><td>1</td><td>1</td><td>연락처</td><td>010</td><td>2345</td><td>5678</td></tr>\n<tr><td colspan="4">접수일</td><td colspan="4">2026. 12. 24.</td></tr>\n</table>\n'],
  ])('연·월·일 칸에 나눠 적은 생년월일을 한글 사본과 글 사본에서 같이 가린다: %s', async (_, md) => {
    writeFileSync(join(work, '칸.hwpx'), new Uint8Array(await markdownToHwpx(md)));
    writeFileSync(join(work, '칸.md'), md);
    const cells: string[][] = [];
    for (const name of ['칸.hwpx', '칸.md']) {
      const r = await call('redact', { path: join(work, name), rules: ['birth', 'phone'] });
      const out = name.endsWith('.md') ? readFileSync(r.output_path, 'utf8') : await read(r.output_path);
      expect(r.hits.find((h: { rule: string }) => h.rule === 'birth')?.count, name).toBe(1);
      expect(out, name).not.toMatch(/1990|2345/);
      expect(out, name).toContain('2026');
      cells.push(out.replace(/<[^>]*>|[|\s:-]+/g, ' ').split(/\s+/).filter(Boolean));
    }
    expect(cells[1]).toEqual(cells[0]);
  }, 60_000);

  it('외부 AI 로 보낼 글은 차량번호만 가린다', () => {
    expect(maskForCloud('김가온 생년월일 1990. 1. 1. 차량번호 12가3456')).toBe('김가온 생년월일 1990. 1. 1. 차량번호 12가●●●●');
    expect(maskForCloud('차량번호 １２가３４５６')).not.toMatch(/３４５６|3456/);
    // JSON 칸의 줄바꿈(\n) 바로 뒤에 띄어 쓴 번호판
    expect(maskForCloud('{"text":"차량 목록\\n12가 3456"}')).toBe('{"text":"차량 목록\\n12가 ●●●●"}');
    expect(maskForCloud('{"text":"안건 목록\\n12가 3456"}')).toContain('12가 3456');
  });

  it('발췌를 번호 가운데서 자르지 않는다', () => {
    const text = `${'앞글 '.repeat(40)}차량번호 12가3456 ${'뒷글 '.repeat(40)}`;
    for (let pad = 0; pad < 24; pad++) {
      const [a, b] = excerptRange(text, text.indexOf('뒷글') + 8, text.indexOf('뒷글') + 12, pad);
      expect(maskForCloud(text.slice(a, b)), `앞뒤 ${pad}자`).not.toMatch(/\d{2,4}(?= |$)/);
    }
  });

  it('결재 전 점검이 주의로 알리고 발췌에 값을 싣지 않는다', async () => {
    const r = await call('precheck', { path: join(work, '배차.hwpx') });
    const mine = r.items.filter((f: { rule: string }) => /^PRIVACY_(BIRTH|VEHICLE)$/.test(f.rule));
    expect(mine.map((f: { rule: string; severity: string }) => `${f.rule} ${f.severity}`).sort()).toEqual(['PRIVACY_BIRTH warning', 'PRIVACY_VEHICLE warning', 'PRIVACY_VEHICLE warning']);
    for (const g of gone) expect(JSON.stringify(mine)).not.toContain(g);
  }, 60_000);
});
