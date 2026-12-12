/** 63차 약점: 외부 AI 가림의 HTML 표 규칙이 표 줄마다 kordoc 규칙 검사를 불러 실문서 가림 시간이 16.2초에서 22.9초로 늘었다
 *  (엑셀 통계 표는 줄마다 숫자 칸이다). 칸을 넘는 번호가 생길 수 없는 줄은 건너뛰고, 남은 줄은 이어 붙여 한 번에 검사한다 */

import { describe, it, expect, vi } from 'vitest';

const calls = vi.hoisted(() => ({ text: 0 }));
vi.mock('kordoc', async (orig) => {
  const m = await orig<typeof import('kordoc')>();
  return { ...m, redactText: (...a: Parameters<typeof m.redactText>) => { calls.text++; return m.redactText(...a); } };
});

const { redactForCloud } = await import('../src/core/redact/rules.js');
const { DEFAULT_REDACT_RULES } = await import('kordoc');
const rules = [...DEFAULT_REDACT_RULES, 'address' as const];

describe('HTML 표 가림의 규칙 검사 횟수', () => {
  it('통계 표 2,000줄: 줄마다 부르지 않는다', () => {
    const rows = Array.from({ length: 2000 }, (_, i) => `<tr><td>${1000 + i}</td><td>-</td><td>${(i * 37) % 9000}</td><td>${(i * 91) % 100000}</td></tr>`).join('');
    const md = `<table><tr><th>구분</th><th>계</th><th>남</th><th>여</th></tr>${rows}</table>`;
    calls.text = 0;
    redactForCloud(md, { rules });
    expect(calls.text).toBeLessThan(10);
  });

  it('명부의 칸에 나눠 적은 번호는 그대로 가리고, 이어 붙인 줄 사이로 번호가 넘어가지 않는다', () => {
    const md = '<table><tr><th>성명</th><th>전화</th><th></th><th></th></tr>'
      + '<tr><td>김가온</td><td>010</td><td>1234</td><td>5678</td></tr>'
      + '<tr><td>박하늘</td><td>02</td><td>450</td><td>7114</td></tr></table>\n'
      + '| 가 | 010 |\n| --- | --- |\n| 1234 | 5678 |';
    const r = redactForCloud(md, { rules });
    expect(r.text).toContain('<td>010</td><td>●●●●</td><td>5678</td>');
    expect(r.text).toContain('<td>02</td><td>●●●</td><td>7114</td>');
    // 앞 줄 끝 "010" 과 다음 줄 "1234 | 5678" 은 다른 줄이다
    expect(r.text).toContain('| 1234 | 5678 |');
  });
});
