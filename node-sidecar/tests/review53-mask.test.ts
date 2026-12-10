/** 53차 리뷰: 외부 AI 가림
 *  줄바꿈 양쪽 숫자 붙이기(값이 바뀜) · 칸 안 줄바꿈으로 갈린 주소·전자우편 · 전화 열의 앞 0 빠진 숫자 · 이름표 달린 카드번호 ·
 *  산 번지·줄 끝에서 갈린 번호 · 되돌리지 못한 번호 가운데에 주소 넣기 */

import { describe, it, expect } from 'vitest';
import { maskForCloud, maskTable, restoreWith } from '../src/infra/llm/index.js';
import { extraAddressHits, redactForCloud } from '../src/core/redact/rules.js';
import { DEFAULT_REDACT_RULES } from 'kordoc';

const CLOUD = [...DEFAULT_REDACT_RULES, 'address' as const];
const sourceOf = (s: string) => redactForCloud(s, { rules: CLOUD }).source;

describe('H1: 줄바꿈 양쪽 숫자를 붙여 값을 바꾸지 않는다', () => {
  it.each([
    '| 총무과 | 12<br>30 |',
    '| 기간 | 2026-10-01<br>2026-10-05 |',
    '| 예산 | 1,000<br>2,000 |',
    '| 비율 | 27.4<br>17.0 |',
    '| 증감 | 100<br>-50 |',
    '총 인원 12\n30명',
    '예산 1,000\n2,000',
    JSON.stringify({ cells: [['인원', '12\n30']] }),
  ])('%s', (s) => {
    expect(sourceOf(s)).toBe(s);
    expect(maskForCloud(s)).toBe(s);
  });

  it('칸 안 두 줄 주소는 붙이지 않고 동·호까지 가린다 ("123101동" 으로 붙어 가려지지도 않았다)', () => {
    expect(maskForCloud('| 주소 | 가온시 한빛로 123<br>101동 1004호 |')).toBe('| 주소 | 가온시 ●●● ●●●<br>●●●● ●●●●● |');
  });

  it('번호 꼴로 이어지는 곳은 그대로 붙여 가린다', () => {
    expect(maskForCloud('| 연락처 | 010-1234-<br>5678 |')).toContain('010-●●●●-5678');
    expect(maskForCloud('| 연락처 | 010<br>1234<br>5678 |')).not.toContain('1234');
    expect(maskForCloud('| 주민등록번호 | 900101<br>-1234568 |')).not.toContain('1234568');
    expect(maskForCloud('| 주민등록번호 | 900101<br>1234568 |')).not.toContain('1234568');
    expect(maskForCloud(JSON.stringify({ cells: [['연락처', '010-1234-\n5678']] }))).not.toContain('1234');
  });
});

describe('M1: 칸 안 줄바꿈으로 갈린 주소·전자우편', () => {
  it('도로명 주소', () => {
    expect(maskForCloud('| 주소 | 가온시 한빛로<br>123 |')).toBe('| 주소 | 가온시 ●●●<br>●●● |');
    expect(maskForCloud('| 주소 | 서울특별시 광진구<br>자양로 117 |')).toBe('| 주소 | 서울특별시 광진구<br>●●● ●●● |');
  });

  it('@ 한쪽에서 갈린 전자우편', () => {
    expect(maskForCloud('| 전자우편 | hong<br>@gaon.go.kr |')).toBe('| 전자우편 | h●●●@gaon.go.kr |');
    expect(maskForCloud('| 전자우편 | hong@<br>gaon.go.kr |')).toBe('| 전자우편 | h●●●@gaon.go.kr |');
  });

  it('문서 가리기(칸 글을 고쳐 쓰는 길)의 주소 규칙은 줄바꿈을 넘지 않는다', () => {
    expect(extraAddressHits('| 주소 | 가온시 한빛로<br>123 |')).toEqual([]);
  });
});

describe('M2: 전화 열의 앞 0 빠진 숫자 (엑셀 일반 숫자 칸)', () => {
  const roster = '| 성명 | 연락처 | 부서 |\n| --- | --- | --- |\n| 김가온 | 1023456789 | 총무과 |\n| 박하늘 | 21234567 | 복지과 |';

  it('명부 여러 장 만들기와 같은 규칙으로 전화로 보고 가린다', () => {
    const out = maskForCloud(roster);
    expect(out).toContain('| 김가온 | 10●●●●6789 |');
    expect(out).toContain('| 박하늘 | 2●●●4567 |');
    expect(restoreWith(maskTable(roster), '김가온 연락처는 10●●●●6789 입니다')).toBe('김가온 연락처는 1023456789 입니다');
  });

  it('전화 열이 아니거나 0 을 붙여도 전화가 아닌 숫자는 그대로', () => {
    const plain = '| 부서 | 인원 | 예산 |\n| --- | --- | --- |\n| 총무과 | 1023456789 | 21234567 |';
    expect(maskForCloud(plain)).toBe(plain);
    const rep = '| 기관 | 대표 전화 |\n| --- | --- |\n| 콜센터 | 15881234 |';
    expect(maskForCloud(rep)).toBe(rep);
    const fee = '| 부서 | 전화 요금 | 전화 상담 건수 |\n| --- | --- | --- |\n| 총무과 | 312345678 | 1023456789 |';
    expect(maskForCloud(fee)).toBe(fee);
  });
});

describe('M3: 이름표 달린 카드번호', () => {
  it('빈칸·줄표로 띄운 4-4-4-4', () => {
    expect(maskForCloud('결제 카드 1234 5678 9012 3456')).toBe('결제 카드 1234 ●●●● ●●●● 3456');
    // 이름표가 열 머리 칸에만 있는 표
    expect(maskForCloud('| 성명 | 카드번호 |\n| --- | --- |\n| 김가온 | 1234 5678 9012 3456 |')).toContain('| 김가온 | 1234 ●●●● ●●●● 3456 |');
  });

  it('카드 이름표가 없고 카드번호 검사에도 안 맞으면 그대로', () => {
    for (const s of ['접수 번호 1234 5678 9012 3456', '카드 1111 1111 1111 1111']) expect(maskForCloud(s), s).toBe(s);
  });
});

describe('L1: 놓치던 꼴', () => {
  it('산 번지 주소', () => {
    expect(maskForCloud('주소: 가온시 중앙동 산 12-3')).toBe('주소: 가온시 ●●● ● ●●●●');
  });

  it('줄 끝에서 갈린 주민번호(줄표 없음)·빈칸 꼴 전화·전자우편 도메인', () => {
    expect(maskForCloud('주민등록번호 900101\n1234568')).not.toContain('1234568');
    expect(maskForCloud('연락처 010 2345\n6789')).toBe('연락처 010 ●●●● 6789');
    expect(maskForCloud('전자우편 hong@gaon.\ngo.kr')).toBe('전자우편 h●●●@gaon.go.kr');
  });

  it('번호 이름표가 없거나 목록 줄이면 붙이지 않는다', () => {
    for (const s of ['접수 900101\n1234568', '총 인원 900101\n- 1234567명 참석', '2026\n2025년 대비 증가']) expect(maskForCloud(s), s).toBe(s);
  });
});

describe('R1: 되돌리지 못한 번호의 가운데에 같은 길이 주소를 넣지 않는다', () => {
  const src = '행사장: 가온시 시청로1\n담당 010-1111-5678, 협조 010-2222-5678';

  it('모두 ● 인 꼴은 앞뒤가 숫자·줄표·숫자 옆 점이면 그대로 둔다', () => {
    const table = maskTable(src);
    for (const a of ['문의 010-●●●●-5678', '문의 010.●●●●.5678', '끝자리 ●●●●5678']) expect(restoreWith(table, a), a).toBe(a);
  });

  it('글 사이·문장 끝의 주소는 되돌린다', () => {
    const table = maskTable(src);
    expect(restoreWith(table, '행사장은 가온시 ●●●● 입니다')).toBe('행사장은 가온시 시청로1 입니다');
    expect(restoreWith(table, '행사장은 가온시 ●●●●.')).toBe('행사장은 가온시 시청로1.');
  });
});
