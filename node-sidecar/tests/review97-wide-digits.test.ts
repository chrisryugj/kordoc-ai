/** 전각 숫자(０-９)로 쓴 번호 — 한 덩이로 적힌 것은 kordoc 이 가리지만, 우리 쪽에서 이어 보는 규칙(칸에 나눠 적은 번호·줄바꿈으로
 *  갈린 번호·차량번호)은 반각 숫자만 보아 전각으로 쓴 같은 번호가 외부 AI 로 그대로 나갔다 (r97) */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { redactMarkdownCells } from '../src/core/redact/rules.js';

/** 반각 숫자·줄표를 전각으로 */
const wide = (s: string) => s.replace(/[0-9-]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));
const digits = (s: string) => s.replace(/[0-9]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 0xfee0));

describe('전각 숫자로 쓴 번호 (외부 AI 로 보낼 글)', () => {
  it('표 칸에 나눠 적은 전화·주민등록번호 (마크다운 표)', () => {
    expect(maskForCloud(`| 연락처 | ${digits('010')} | ${digits('1234')} | ${digits('5678')} |`)).not.toContain(digits('1234'));
    expect(maskForCloud(`| 주민등록번호 | ${digits('800101')} | - | ${digits('1234560')} |`)).not.toContain(digits('1234560'));
    const roster = `| 성명 | 주민번호 앞 | 주민번호 뒤 |\n| --- | --- | --- |\n| 홍길동 | ${digits('900101')} | ${digits('1234567')} |`;
    expect(maskForCloud(roster)).not.toContain(digits('1234567'));
  });

  it('HTML 표·JSON 칸 배열에 나눠 적은 번호', () => {
    const html = `<table><tr><td>연락처</td><td>${digits('010')}</td><td>${digits('1234')}</td><td>${digits('5678')}</td></tr></table>`;
    expect(maskForCloud(html)).not.toContain(digits('1234'));
    expect(maskForCloud(JSON.stringify(['연락처', digits('010'), digits('1234'), digits('5678')]))).not.toContain(digits('1234'));
    const grid = JSON.stringify({ cells: [['성명', '주민등록번호', null, null], ['홍길동', digits('800101'), '-', digits('1234560')]] });
    const out = maskForCloud(grid);
    expect(out).not.toContain(digits('1234560'));
    expect(() => JSON.parse(out)).not.toThrow();
  });

  it('줄바꿈으로 갈린 번호 (칸 안 <br>·강제 줄바꿈, 전각 줄표 포함)', () => {
    expect(maskForCloud(`| 홍길동 | ${digits('010-1234-')}<br>${digits('5678')} |`)).not.toContain(digits('1234'));
    expect(maskForCloud(`연락처 ${digits('010-1234-')}\n${digits('5678')}`)).not.toContain(digits('1234'));
    expect(maskForCloud(`주민등록번호 ${digits('900101')}\n-${digits('1234567')}`)).not.toContain(digits('1234567'));
    expect(maskForCloud(`| 홍길동 | ${wide('010-1234-')}<br>${wide('5678')} |`)).not.toContain(wide('1234'));
  });

  it('이름표 달린 차량번호', () => {
    expect(maskForCloud(`차량번호 ${digits('12')}가${digits('3456')}`)).not.toContain(digits('3456'));
  });

  it('가리지 않는 글자는 원래 글자(전각) 그대로 두고, 되돌리기 대응표도 같은 꼴이다', () => {
    const src = `| 홍길동 | ${digits('010-1234-')}<br>${digits('5678')} |`;
    const out = maskForCloud(src);
    expect(out).toContain(`${digits('010')}-●●●●-${digits('5678')}`);
    expect(restoreWith(maskTable(src), `연락처 ${digits('010')}-●●●●-${digits('5678')}`)).toBe(`연락처 ${digits('010-1234-5678')}`);
  });

  it('반각으로 쓴 같은 글과 같은 자리를 가린다 (전각이라 더 가리거나 덜 가리지 않는다)', () => {
    const samples = [
      '| 연락처 | 010 | 1234 | 5678 |',
      '| 구분 | 2024 | 2025 | 2026 |\n| --- | --- | --- | --- |\n| 건수 | 1,204 | 980 | 1,311 |',
      '회의는 2026-10-01\n2026-10-05 이틀 동안 12\n30 명이 참석',
      '| 12<br>30 | 1,000<br>2,000 |',
    ];
    for (const s of samples) {
      const a = maskForCloud(s);
      const b = maskForCloud(digits(s));
      expect(b.replace(/[０-９]/g, (c) => String.fromCharCode(c.charCodeAt(0) - 0xfee0)), s).toBe(a);
    }
  });
});

describe('전각 숫자로 쓴 번호 (가린 사본·결재 전 점검)', () => {
  it('워드·엑셀 표 칸에 나눠 적은 번호도 찾는다', () => {
    const md = `| 주민등록번호 | ${digits('800101')} | - | ${digits('1234560')} |`;
    const r = redactMarkdownCells(md, { rules: ['rrn', 'phone'] });
    expect(r.hits.length).toBe(1);
    expect(r.text).not.toContain(digits('1234560'));
    // 같은 길이로 가리고 남기는 글자는 전각 그대로
    expect(r.text.length).toBe(md.length);
    expect(r.text).toContain(digits('800101'));
  });
});
