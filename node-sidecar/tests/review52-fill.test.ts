/** 52차 리뷰: 서식 채우기
 *  H2 값이 이름이 앞부분만 같은 다른 칸의 글을 덮고도 "채움"으로 알림 · L7 끝이 잘린 HWPX 를 칸 찾기는 채울 수 있다고 하고 채우기는 늘 손상 오류 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { copyFileSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { markdownToHwpx, parse } from 'kordoc';
import { call, corpus, hasCorpus, setupEnv } from './doc-helpers.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

let env: ReturnType<typeof setupEnv>;
beforeAll(() => { env = setupEnv(); });

const sq = (s: string) => s.replace(/\s+/g, '');
const count = (s: string, w: string) => sq(s).split(sq(w)).length - 1;
const textOf = async (b: Buffer) => {
  const r = await parse(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer, { layoutTables: 'keep' });
  return r.success ? r.markdown : '';
};
const form = async (name: string, md: string) => {
  const p = join(env.work, name);
  writeFileSync(p, Buffer.from(await markdownToHwpx(`# 가온시 서식\n\n${md}`)));
  return p;
};
const labels = (r: { filled: Array<{ label: string }> }) => r.filled.map((f) => sq(f.label));

describe('H2 이름이 앞부분만 같은 다른 칸', () => {
  it('"검침시간" 값이 다른 표의 "검침 시간대" 칸(글 "항목 구분")을 덮지 않고 제 칸에 들어간다', async () => {
    const p = await form('검침.hwpx', '| 항목 | 내용 |\n| --- | --- |\n| 검침 시간대 | 항목 구분 |\n\n| 검침시간 | 비고 |\n| --- | --- |\n| | |\n');
    const r = await call('form_fill', { input_path: p, values: { 검침시간: '09:00' }, dry_run: true });
    expect(labels(r)).toEqual(['검침시간']);
    expect(r.elsewhere).toBeUndefined();
    const after = await textOf(Buffer.from(r.doc_b64, 'base64'));
    expect(count(after, '항목 구분')).toBe(count(await textOf(readFileSync(p)), '항목 구분'));
    expect(after).toMatch(/09:00/);
  }, 60_000);

  it('제 이름 칸이 없어 이름이 다른 빈 칸에 넣었으면 "다른 칸에 넣음"으로 알린다', async () => {
    const p = await form('센터.hwpx', '| 중앙노후준비지원센터장 | |\n| --- | --- |\n| 비고 | |\n');
    const r = await call('form_fill', { input_path: p, values: { 중앙노후준비지원센터: '가온시 센터' }, dry_run: true });
    expect(labels(r)).toEqual(['중앙노후준비지원센터장']);
    expect(r.elsewhere).toEqual([{ key: '중앙노후준비지원센터', label: '중앙노후준비지원센터장' }]);
  }, 60_000);

  it('체크 칸("□신고")에 넣은 값은 제자리라 "다른 칸에 넣음"으로 알리지 않는다', async () => {
    const p = await form('체크.hwpx', '| 구분 | □신고 □변경 |\n| --- | --- |\n| 비고 | |\n');
    const r = await call('form_fill', { input_path: p, values: { 신고: '☑' }, dry_run: true });
    expect(labels(r)).toEqual(['□신고']);
    expect(r.elsewhere).toBeUndefined();
    expect(await textOf(Buffer.from(r.doc_b64, 'base64'))).toMatch(/☑신고/);
  }, 60_000);

  // 법정 서식 실파일: 칸 이름 "신고서"·"신고인"·"신고" 가 한 서식에 있다. 같은 이름 칸 막이가 "신고서" 칸을 막고 다시 채우면 "신고인" 칸이 잡혀
  // 신고인 주소 칸("주소 (전화번호 )")이 날짜로 덮였다
  const licbyl = (key: string) => {
    const f = readdirSync(corpus('licbyl')).find((x) => x.startsWith(key) && x.endsWith('.hwpx'))!;
    const p = join(env.work, `${key}.hwpx`);
    copyFileSync(corpus(`licbyl/${f}`), p);
    return p;
  };
  describe.skipIf(!hasCorpus('licbyl'))('법정 서식 (실문서)', () => {
    // placed: 제 이름 칸이 있어 그 칸에 넣는지. kordoc 4.25.70 부터 "신고"·"신청" 처럼 같은 이름이 처리 절차 상자에만 있는 키는
    // 칸이 없다고 보고 넣지 않는다(unmatched). 어느 쪽이든 이름이 다른 칸의 글은 그대로여야 한다
    it.each([
      ['18269889', '신고', '(전화번호 )', false],
      ['18201177', '검침시간', '항목 구분', true],
      ['17649905', '신청', '(서명 또는 인)', false],
    ] as const)('%s: "%s" 값이 이름이 다른 칸에 들어가지 않는다 (그 칸 글: "%s")', async (key, label, kept, placed) => {
      const p = licbyl(key);
      const r = await call('form_fill', { input_path: p, values: { [label]: '2026. 12. 10.' }, dry_run: true });
      expect(labels(r)).toEqual(placed ? [label] : []);
      if (!placed) expect(r.unmatched).toContain(label);
      expect(r.elsewhere).toBeUndefined();
      const before = await textOf(readFileSync(p));
      const after = await textOf(Buffer.from(r.doc_b64, 'base64'));
      expect(count(after, kept)).toBe(count(before, kept));
      expect(count(after, '2026. 12. 10.')).toBe(count(before, '2026. 12. 10.') + (placed ? 1 : 0));
    }, 60_000);
  });
});

describe('L7 끝이 잘린 HWPX', () => {
  it('칸 찾기가 채우기와 같은 손상 오류로 알린다 (칸을 찾았다고 하고 채우기만 실패하지 않는다)', async () => {
    const p = await form('잘림 원본.hwpx', '| 설치장소 | |\n| --- | --- |\n| 신고인 | |\n');
    const buf = readFileSync(p);
    const cut = join(env.work, '잘린서식.hwpx');
    writeFileSync(cut, buf.subarray(0, buf.length - 200));
    const sc = await call('form_schema', { input_path: cut });
    expect(sc.success).toBe(false);
    expect(sc.fillable).toBe(false);
    const fillErr = await call('form_fill', { input_path: cut, values: { 설치장소: '가온시청' }, dry_run: true }).then(() => '', (e: Error) => e.message);
    expect(fillErr).toMatch(/손상/);
    expect(sc.error).toBe(fillErr);
  }, 60_000);
});
