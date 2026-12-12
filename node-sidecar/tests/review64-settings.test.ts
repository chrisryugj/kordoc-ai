/** 64차: 설정 목록 칸 상한이 말없이 버리거나 비었다
 *  "더 쉬는 날" 101줄 저장이 성공 응답인데 목록째 버려져 앞 1줄만 남았고, org.holidays 는 항목 꼴 검사(ITEM_OK)에 없어
 *  글자 아닌 항목·1MB 한 줄이 그대로 들어갔고, 4,096자 넘는 글 칸도 말없이 버렸다
 *  → 저장 요청이 상한을 넘거나 항목 꼴이 틀리면 저장하지 않고 할 일을 적은 오류. 파일에서 읽을 때는 예전처럼 기본값으로 */

import { describe, it, expect, beforeEach } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { getSettings, reload, updateSettings } from '../src/infra/config.js';
import { tempDir } from './tmp-dirs.js';

let dir = '';
beforeEach(() => {
  dir = tempDir('kordoc-r64-set-');
  mkdirSync(dir, { recursive: true });
  process.env.KORDOC_AI_DATA_DIR = dir;
  delete process.env.KORDOC_AI_POLICY;
  writeFileSync(join(dir, 'settings.json'), JSON.stringify({ org: { holidays: ['2026-06-03 지방선거'] } }));
  reload();
});
const fileHolidays = () => JSON.parse(readFileSync(join(dir, 'settings.json'), 'utf-8')).org.holidays;

describe('설정 목록 칸 상한', () => {
  it('더 쉬는 날 101줄: 저장 오류로 알리고 파일은 그대로', async () => {
    const lines = Array.from({ length: 101 }, (_, i) => `2027-01-${String(1 + (i % 28)).padStart(2, '0')} 학교 휴업일 ${i}`);
    await expect(updateSettings({ org: { holidays: lines } } as never, { byUser: true })).rejects.toThrow(/더 쉬는 날은\(는\) 100개까지 넣을 수 있습니다\(지금 101개\)/);
    expect(fileHolidays()).toEqual(['2026-06-03 지방선거']);
  });

  it('100줄은 그대로 저장된다', async () => {
    const lines = Array.from({ length: 100 }, (_, i) => `2027-02-${String(1 + (i % 28)).padStart(2, '0')} 쉬는 날 ${i}`);
    const s = await updateSettings({ org: { holidays: lines } } as never, { byUser: true });
    expect(s.org.holidays.length).toBe(100);
  });

  it('1MB 한 줄·글자 아닌 항목: 저장 오류', async () => {
    await expect(updateSettings({ org: { holidays: [`2026-06-03 ${'x'.repeat(1_000_000)}`] } } as never, { byUser: true })).rejects.toThrow(/1번째 항목이 글자가 아니거나 200자를 넘습니다/);
    await expect(updateSettings({ org: { holidays: ['2026-06-04 개교기념일', { a: 1 }] } } as never, { byUser: true })).rejects.toThrow(/더 쉬는 날의 2번째 항목/);
    expect(fileHolidays()).toEqual(['2026-06-03 지방선거']);
  });

  it('4,096자 넘는 글 칸: 저장 오류', async () => {
    await expect(updateSettings({ org: { address: '가'.repeat(5000) } } as never, { byUser: true })).rejects.toThrow(/org\.address 칸 글이 4,096자를 넘습니다\(지금 5,000자\)/);
  });

  it('파일에 손으로 넣은 글자 아닌 쉬는 날은 읽을 때 기본값으로(화면이 깨지지 않게)', () => {
    writeFileSync(join(dir, 'settings.json'), JSON.stringify({ org: { holidays: ['2026-06-03 지방선거', 5, null] } }));
    expect(reload().org.holidays).toEqual([]);
    expect(getSettings().org.holidays).toEqual([]);
  });
});
