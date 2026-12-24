/** 표 칸 안에서 줄이 바뀐 주소 — 명부·신청서의 주소 칸은 "서울특별시 광진구 자양로 117,⏎101동 1004호"·"… (자양동, 광진아파트)⏎101동 1004호"
 *  처럼 두 줄로 적는다. 외부 AI 로 보낼 글은 칸 안 줄바꿈을 넘어 가리는데(r97 1회차), 밖에 내보내는 가린 사본(한글·워드·엑셀)은 줄마다 보아
 *  둘째 줄의 동·호와 줄이 갈린 괄호 참고항목이 그대로 남고 남은 곳 0 으로 알렸다 (r97 3회차) */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { markdownToHwpx, parse } from 'kordoc';
import { maskForCloud } from '../src/infra/llm/index.js';
import { dropPreviewDuplicates, joinSplitLines } from '../src/core/redact/index.js';
import { missedAddressHits } from '../src/core/redact/rules.js';
import { call, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const BASE = '서울특별시 광진구 자양로 117 (자양동, 광진아파트)';
const ROSTER = [
  '# 입주자 명부', '',
  '| 성명 | 주소 | 비고 |', '| --- | --- | --- |',
  `| 홍길동 | ${BASE}<br>101동 1004호 | 세대주 |`,
  '| 김가온 | 서울특별시 광진구 자양로 117,<br>102동 1005호<br>(자양동, 광진아파트) | 세대원 |',
  '| 이가온 | 가온시 한빛로<br>123, 202동 303호(중앙동,<br>가온아파트) | 전입 |',
  '| 박가온 | 서울특별시 서초구 서초대로46길<br>60, 101동 201호(서초동,<br>서초아파트)<br>지분 7분의 2 | 상속 |',
  '| 회의실 | 서울특별시 광진구 능동로 120<br>3층 대회의실 | 2호 안건 심의 |',
].join('\n');
const SECRETS = ['자양로', '1004호', '101동', '102동', '1005호', '광진아파트', '한빛로', '303호', '가온아파트', '서초대로', '201호', '서초아파트', '능동로'];

describe('칸 안 줄바꿈을 넘는 주소 (가린 사본)', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });

  it('외부 AI 로 보낼 글: 줄이 갈린 괄호 참고항목까지', () => {
    const out = maskForCloud(ROSTER);
    for (const s of SECRETS) expect(out, s).not.toContain(s);
    expect(out).toContain('3층 대회의실');
    expect(out).toContain('지분 7분의 2');
  });

  it('한글 문서: 둘째 줄의 동·호와 괄호 참고항목을 마저 가리고, 미리 찾아보기와 같은 수로 센다', async () => {
    const src = join(env.work, '입주자 명부.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(ROSTER)));
    const dry = await call('redact', { path: src, rules: ['address'], dry_run: true });
    const r = await call('redact', { path: src, rules: ['address'] });
    expect(r.total).toBe(5);
    expect(dry.total).toBe(5);
    expect(r.residual).toBe(0);
    // 화면에 보이는 견본에 줄바꿈 표지가 실리지 않는다
    expect(JSON.stringify(r.hits)).not.toContain('<br');
    const back = await parse(readFileSync(r.output_path));
    if (!back.success) throw new Error(back.error);
    for (const s of SECRETS) expect(back.markdown, s).not.toContain(s);
    expect(back.markdown).toContain('3층 대회의실');
    expect(back.markdown).toContain('지분 7분의 2');
    expect(back.markdown).toContain('2호 안건 심의');
    // 첫 쪽 글(탐색기 미리보기·검색 색인)에도 남지 않는다
    const zip = await JSZip.loadAsync(readFileSync(r.output_path));
    const preview = await zip.file(/^Preview\/PrvText\.txt$/i)[0]?.async('string');
    expect(preview).toBeTruthy();
    for (const s of SECRETS) expect(preview, s).not.toContain(s);
  }, 60_000);

  it('글 파일(.md 가린 사본): 같은 범위', async () => {
    const src = join(env.work, '입주자 명부.md');
    writeFileSync(src, ROSTER);
    const dry = await call('redact', { path: src, rules: ['address'], dry_run: true });
    const r = await call('redact', { path: src, rules: ['address'] });
    expect([dry.total, r.total, r.residual]).toEqual([5, 5, 0]);
    expect(JSON.stringify(r.hits)).not.toContain('<br');
    const out = readFileSync(r.output_path, 'utf8');
    for (const s of SECRETS) expect(out, s).not.toContain(s);
    expect(out).toContain('<br>3층 대회의실');
  }, 60_000);

  it('남길 글은 줄이 갈린 주소에도 듣는다', async () => {
    const src = join(env.work, '남길 주소.md');
    writeFileSync(src, '| 기관 | 가온시 한빛로<br>123, 202동 303호 |\n| --- | --- |\n| 신청인 | 가온시 시청로 12,<br>101동 1004호 |\n');
    const r = await call('redact', { path: src, rules: ['address'], keep: ['가온시 한빛로 123, 202동 303호'] });
    const out = readFileSync(r.output_path, 'utf8');
    expect(out).toContain('한빛로<br>123, 202동 303호');
    expect(out).not.toContain('시청로');
    expect([r.total, r.kept]).toEqual([1, 1]);
  }, 60_000);

  it('주소가 아닌 가린 값 뒤의 줄, 주소 뒤의 다른 줄은 건드리지 않는다', () => {
    for (const s of [
      '| 동대표 | 홍●●<br>101동 |',
      '| 신청인 | 900101-●●●●●●●<br>1004호 |',
      '| 담당 | 총무과<br>101동 1004호 |',
      '| 장소 | 서울특별시 광진구 ●●● ●●●<br>3층 대회의실 |',
      '| 회의 | 서울특별시 광진구 ●●● ●●● (●●●, ●●●●●)<br>2호 안건 심의 |',
      '| 연락처 | 서울특별시 광진구 ●●● ●●●<br>02-450-7114 |',
    ]) expect(missedAddressHits(s).map((h) => s.slice(h.index, h.index + h.length)), s).toEqual([]);
    const copy = '| 주소 | 서울특별시 광진구 ●●● ●●●,<br>101동 1004호<br>(자양동, 광진아파트) |';
    expect(missedAddressHits(copy).map((h) => [copy.slice(h.index, h.index + h.length), h.tail ?? false])).toEqual([['101동 1004호<br>(자양동, 광진아파트)', true]]);
  });
});

/** 엔진(kordoc 4.26.11)은 파일 안을 셀 때 두세 줄 주소를 줄마다 센다: 주소 하나가 미리보기 글까지 "주소 3곳" 이 되었다 */
describe('줄마다 센 주소를 주소마다 한 곳으로', () => {
  const hit = (masked: string, where = 'table') => ({ rule: 'address' as const, masked, where });
  const count = (file: ReturnType<typeof hit>[], text: string[]) => dropPreviewDuplicates(joinSplitLines(file, text.map((t) => hit(t)))).map((h) => h.masked);

  it('줄로 나뉜 것과 미리보기 글이 한 곳이 된다', () => {
    expect(count([hit('광진구 ●●● ●●●,'), hit('●●●● ●●●●●'), hit('광진구 ●●● ●●●, ●●●● ●●●●●', 'preview')], ['광진구 ●●● ●●●,<br>●●●● ●●●●●'])).toEqual(['광진구 ●●● ●●●, ●●●● ●●●●●']);
  });

  it('첫 줄과 이은 글을 함께 센 꼴도 한 곳이고, 같은 모양의 한 줄 주소는 그대로 센다', () => {
    const whole = '●●● ●● (●●●) ●●●● ●●●●';
    expect(count([hit(whole, 'body'), hit('●●● ●● (●●●)'), hit(whole)], [whole, '●●● ●● (●●●)<br>●●●● ●●●●'])).toEqual([whole, whole]);
  });

  it('첫 줄에서 기본 주소만 따로 센 꼴도 그 주소의 것이다', () => {
    const [base, whole] = ['광진구 ●●● ●●●', '광진구 ●●● ●●●, ●●●● ●●●●●'];
    for (const part of [base, `${base},`]) expect(count([hit(part), hit(whole), hit(base)], [`${base}, ●●●●<br>●●●●●`, base])).toHaveLength(2);
  });

  it('같은 주소를 한 줄로도 적었으면 그 몫은 따로 센다', () => {
    const [first, second, whole] = ['광진구 ●●● ●●●,', '●●●● ●●●●●', '광진구 ●●● ●●●, ●●●● ●●●●●'];
    expect(count([hit(whole), hit(first), hit(second)], [whole, `${first}<br>${second}`])).toEqual([whole, whole]);
    expect(count([hit(first), hit(second), hit(whole), hit(first), hit(second), hit(whole)], [`${first}<br>${second}`, whole, `${first}<br>${second}`, whole])).toHaveLength(4);
  });

  it('줄이 나뉜 주소가 없으면 받은 그대로', () => {
    const file = [hit('광진구 ●●● ●●●'), hit('●●●● ●●●●●')];
    expect(joinSplitLines(file, [hit('광진구 ●●● ●●●')])).toBe(file);
  });
});
