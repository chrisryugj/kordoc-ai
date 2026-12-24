/** 97차 k43: 결재 문서 결문의 틀 표("전화 | 345-7712 | /전송 | 345-7995")에서 한글 사본에만 팩스 번호가 남았다. 사본 손질(missedHits)은 서식 그대로 읽은
 *  글(틀 표가 표로 옴)을 보는데 앞 칸 "/전송" 을 이름표로 보지 않았다. 보낼 글은 결문이 한 줄로 펴져 가려졌다 (지역번호 없는 전화가 든 실제
 *  한글 문서 78개 가운데 6개. 9회차의 길 사이 대조는 모두 펴진 글로 했다). 팀장 이름에 "관리"·"예산" 이 든 결재선 줄이 그 열의 머리로 읽히는
 *  문서에서도 가린다 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse, redactMarkdown as engine, DEFAULT_REDACT_RULES } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { missedHits, redactForCloud, redactMarkdownCells } from '../src/core/redact/rules.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const rules = [...DEFAULT_REDACT_RULES, 'address' as const];
/** 보낼 글·글 파일 사본·한글 사본(엔진이 가린 글에 손질)·미리 찾아보기가 모두 want 인가 */
function same(md: string, want: string): void {
  const copy = engine(md, { rules }).text;
  const patch = (from: string) => {
    let out = copy;
    for (const h of missedHits(from, rules).reverse()) out = out.slice(0, h.index) + h.masked + out.slice(h.index + h.length);
    return out;
  };
  for (const [name, got] of Object.entries({ 보낼글: redactForCloud(md, { rules }).text, 글사본: redactMarkdownCells(md, { rules, breaks: true }).text, 한글사본: patch(copy), 한글미리: patch(md) })) expect(got, name).toBe(want);
}
/** 결문 틀 표 (실제 문서처럼 결재선 줄이 위에 있다) */
const frame = (tel: string, fax: string, label = '/전송', title = '행정팀장') => '<table>\n<tr><th colspan="8"></th><th colspan="26"></th><th colspan="6"></th></tr>\n'
  + `<tr><td colspan="7">담당자</td><td colspan="3">김가온</td><td></td><td colspan="5">${title}</td><td colspan="4">이가람</td><td></td><td colspan="5">소방행정과장</td><td colspan="3">전결 12/31<br>박가을</td><td colspan="11"></td></tr>\n`
  + `<tr><td colspan="2">전화</td><td colspan="7">${tel}</td><td colspan="3">${label}</td><td colspan="5">${fax}</td><td>/</td><td colspan="13">대시민공개</td></tr>\n</table>`;

describe('결재 문서 결문의 틀 표', () => {
  it.each([
    ['전화와 팩스', frame('345-7712', '345-7995'), frame('●●●-7712', '●●●-7995')],
    ['전화 칸이 빈 것', frame('', '345-8097'), frame('', '●●●-8097')],
    ['엔진이 이미 가린 전화 옆', frame('02-345-3119', '346-2175'), frame('02-●●●-3119', '●●●-2175')],
    ['"/ 전송"', frame('345-7712', '345-7995', '/ 전송'), frame('●●●-7712', '●●●-7995', '/ 전송')],
    ['"전송"', frame('345-7712', '345-7995', '전송'), frame('●●●-7712', '●●●-7995', '전송')],
    ['그 열 위의 결재선이 시설관리팀장', frame('345-7712', '345-7995', '/전송', '시설관리팀장'), frame('●●●-7712', '●●●-7995', '/전송', '시설관리팀장')],
    ['그 열 위의 결재선이 예산과장', frame('345-7712', '345-7995', '/전송', '예산과장'), frame('●●●-7712', '●●●-7995', '/전송', '예산과장')],
    ['마크다운 표', '| 전화 | 6789-0219 | /전송 | 6789-0114 |', '| 전화 | ●●●●-0219 | /전송 | ●●●●-0114 |'],
  ])('%s', (_name, md, want) => same(md, want));

  it('같은 줄에 전화 칸이 있고 앞 칸이 "전송" 뿐일 때만이다: 전송을 세거나 재는 표는 그대로', () => {
    const t = (head: string, ...rows: string[]) => `| ${head} |\n|${' --- |'.repeat(head.split('|').length)}\n${rows.map((r) => `| ${r} |`).join('\n')}`;
    for (const md of ['| 전화망 | 전송 | 2048-4096 |', '| 전화 회선 | 전송 | 512-1024 |', '| 전화 | 3,210 | 전송 | 512-1024 |', '| 전화 | 전송 | 512-1024 |', '| 자료 전송 | 2210-2350 |', '| 전송 속도 | 2048-4096 |', '| 전송 건수 | 2210-2350 |', '| 전송 | 김가온 | 2345-7240 |', '| 전송 | 2048-4096 |', '<table>\n<tr><td>전송</td><td>512-1024</td></tr>\n<tr><td>저장</td><td>256-1024</td></tr>\n</table>',
      t('구분 | 용량(MB)', '전송 | 512-1024'), t('접수 경로 | 처리 건수', '전화 | 3210-4050', '전송 | 3210-4050'), t('구분 | 접수 담당', '전화 | 3210-4050'), t('비목 | 예산과장', '전화 | 3210-4250')]) same(md, md);
  });
});

describe('실제 한글 파일', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });
  it('가린 사본에 전화도 팩스도 남지 않고 남은 곳 0', async () => {
    const dir = join(env.work, 'k43-letter');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '휴일근무 명령.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 휴일근무 명령\n\n아래와 같이 근무를 명합니다.\n\n| 전화 | 345-7712 | /전송 | 345-7995 |\n| --- | --- | --- | --- |\n| 시행 | 동물기획과-5627 | 접수 |  |\n', {})));
    const r = await call('redact', { path: src, output_dir: join(dir, 'out') });
    const out = await parse(readFileSync(r.output_path));
    if (!out.success) throw new Error(out.error);
    for (const n of ['345-7712', '345-7995']) expect(out.markdown, n).not.toContain(n);
    expect(out.markdown).toContain('동물기획과-5627');
    expect([r.hits.find((h: { rule: string }) => h.rule === 'phone')?.count, r.residual]).toEqual([2, 0]);
  }, 120_000);
});
