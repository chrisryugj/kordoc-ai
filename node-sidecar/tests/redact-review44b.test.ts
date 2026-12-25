/** 44차 리뷰 남은 것: 외부 AI 가림 대응표·되돌리기 속도 (명부 1만 줄에서 대응표 2.3초·되돌리기 3.5초 동안 엔진이 멈췄다) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith, type MaskTable } from '../src/infra/llm/index.js';
import { cpuMs } from './cpu-time.js';

const pad = (n: number, w: number) => String(n).padStart(w, '0');
function roster(n: number): string {
  const rows = ['| 번호 | 성명 | 연락처 | 주소 |', '| --- | --- | --- | --- |'];
  for (let i = 0; i < n; i++) rows.push(`| ${i + 1} | 주민${i} | 010-${pad(2000 + (i % 7000), 4)}-${pad(i % 10000, 4)} | 가온시 한빛로 ${i % 900 + 1} ${i % 30 + 100}동 ${pad(i % 2000, 4)}호 |`);
  return rows.join('\n');
}

describe('44차 남은 것: 가림 대응표·되돌리기', () => {
  it('명부 1만 줄: 대응표·답 되돌리기·칸 500개 되돌리기가 엔진을 오래 멈추지 않고, 되돌린 값이 맞다', () => {
    const doc = roster(10_000);
    const masked = maskForCloud(doc);
    // 대응표는 가리기를 한 번 하고 가린 자리들을 훑는다. 상한은 같은 글을 가리는 시간의 배수로 둔다(느린 CI 맥에서 1초 상한을 넘었다).
    // 글 전체를 모양마다 훑던 때는 대응표가 일곱 배, 되돌리기가 열 배였다
    const once = cpuMs(() => { maskForCloud(doc); });
    let table: MaskTable = [];
    const tTable = cpuMs(() => { table = maskTable(doc); });
    let back = '';
    const tBack = cpuMs(() => { back = restoreWith(table, masked); });
    const cells = masked.split('\n').slice(2, 502).map((l) => l.split('|')[3].trim());
    let restored: string[] = [];
    const tCells = cpuMs(() => { restored = cells.map((c) => restoreWith(table, c)); });
    expect(tTable / once).toBeLessThan(3.5);
    expect(tBack / once).toBeLessThan(1.5);
    expect(tCells / once).toBeLessThan(1.5);
    // 하나뿐인 모양은 원래 값으로 (첫 줄 전화)
    expect(restored[0]).toBe(doc.split('\n')[2].split('|')[3].trim());
    // 주소는 여러 줄이 같은 가림 모양이라 원래도 되돌리지 않는다: 전화만 본다
    expect(back.split('\n')[2]).toContain('010-2000-0000');
    expect(back.split('\n')[2]).not.toContain('010-●');
  }, 60_000);
});
