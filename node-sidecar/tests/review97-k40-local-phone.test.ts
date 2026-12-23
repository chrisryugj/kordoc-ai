/** 지역번호 없는 전화 — "주거복지과장 :홍가온☎2133-7240"·"전화 500-7712 /전송 500-7995"·"이가온 과장(2110-1450)" 처럼 국번부터 적은
 *  담당자 직통 번호는 엔진 전화 규칙(지역번호·휴대전화 앞자리·대표번호로 시작하는 번호만)에 걸리지 않아 네 길 모두에 그대로 남았다
 *  (r97 8회차 k35 가 가린 뒤의 보낼 글을 가림 규칙과 무관한 정규식으로 훑어 찾았다. 실문서 4,147개의 "3~4자리-4자리" 4,633곳 가운데
 *  전화인데 안 가려지던 곳 118 → 가린 뒤 남은 곳 3).
 *  꼴이 같은 연도 범위·문서 번호·규격 번호·쪽 범위·수 범위는 가리지 않는다: 전화라고 알 수 있는 자리(이름표·전화 열·직위와 부서 뒤)에서만 */

import { describe, it, expect, beforeAll, vi } from 'vitest';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import JSZip from 'jszip';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { markdownToHwpx, parse, redactMarkdown as engine, DEFAULT_REDACT_RULES } from 'kordoc';
import { call, setupEnv } from './doc-helpers.js';
import { ocrModelsReady } from '../src/core/system/index.js';
import { localPhoneHits, missedHits, redactForCloud, redactMarkdownCells, redactText } from '../src/core/redact/rules.js';
import { maskTable, restoreWith } from '../src/infra/llm/index.js';

vi.mock('../src/infra/progress.js', async (orig) => ({ ...(await orig<typeof import('../src/infra/progress.js')>()), sendProgress: vi.fn(), sendNotification: vi.fn() }));

const rules = [...DEFAULT_REDACT_RULES, 'address' as const];

/** 네 길의 가린 글 (한글 사본은 엔진이 가린 글에 손질 missedHits 를 더한 글, 미리 찾아보기는 원문에서 찾는다. 쪽 글은 칸 안 줄바꿈이 실제 줄바꿈) */
function paths(md: string, page = true, rs: readonly (typeof rules)[number][] = rules): Record<string, string> {
  const patch = (from: string) => {
    let out = engine(md, { rules: [...rs] }).text;
    for (const h of missedHits(from === 'copy' ? out : md, rs)) out = out.slice(0, h.index) + h.masked + out.slice(h.index + h.length);
    return out;
  };
  return {
    보낼글: redactForCloud(md, { rules: rs }).text,
    글사본: redactMarkdownCells(md, { rules: rs, breaks: true }).text,
    한글사본: patch('copy'),
    한글미리: patch('original'),
    ...(page ? { 쪽글: redactText(md.replace(/<br>/g, '\n'), { rules: rs }).text.replace(/\n/g, '<br>') } : {}),
  };
}

describe('지역번호 없는 전화를 네 길이 같게 가린다', () => {
  // [글, 가린 글] 실문서에서 본 꼴 (이름·번호는 바꿨다)
  const phones: Array<[string, string]> = [
    ['주거복지과장 :홍가온☎2133-7240 전세피해지원팀장 : 김가람☎7250', '주거복지과장 :홍가온☎●●●●-7240 전세피해지원팀장 : 김가람☎7250'],
    ['시설과장 :이가온☎460-2955', '시설과장 :이가온☎●●●-2955'],
    ['조경과장 : 김가온 ☎2133-2101', '조경과장 : 김가온 ☎●●●●-2101'],
    ['집배운송과 황가온 사무관 ☏ 2195-1534', '집배운송과 황가온 사무관 ☏ ●●●●-1534'],
    ['투자관리과 유가온 사무관 (☎ 3480-7836～8)', '투자관리과 유가온 사무관 (☎ ●●●●-7836～8)'],
    ['연락보내는 기관(본부)<br>☎3146-1590~3', '연락보내는 기관(본부)<br>☎●●●●-1590~3'],
    ['전화 6949-0219 /전송 6949-0114', '전화 ●●●●-0219 /전송 ●●●●-0114'],
    ['전화 /전송 300-8097 / / 대시민공개', '전화 /전송 ●●●-8097 / / 대시민공개'],
    ['전화 : 776-3806, 9141 전송 : 776-2761', '전화 : ●●●-3806, 9141 전송 : ●●●-2761'],
    ['○ 전화: 910-6714', '○ 전화: ●●●-6714'],
    ['전화번호안내 788-2001(외부에서)', '전화번호안내 ●●●-2001(외부에서)'],
    ['건설교통위원회 (TEL : 788-2258)', '건설교통위원회 (TEL : ●●●-2258)'],
    ['새서울자원봉사센터 (TEL 757-2591\\~3, FAX 757-2594)', '새서울자원봉사센터 (TEL ●●●-2591\\~3, FAX ●●●-2594)'],
    ['일광빌딩 8층 전화) 586-3411(교5) 팩스) 584-2604', '일광빌딩 8층 전화) ●●●-3411(교5) 팩스) ●●●-2604'],
    ['● 문의처: 통계문의 동향분석실 782-0141(교환 250)', '● 문의처: 통계문의 동향분석실 ●●●-0141(교환 250)'],
    ['구입문의 자료실 782-0141(교환 220)', '구입문의 자료실 ●●●-0141(교환 220)'],
    ['운전자(연락처): 박가온(3146-3255)', '운전자(연락처): 박가온(●●●●-3255)'],
    ['Tel : ＋82 (2) 250-3137', 'Tel : ＋82 (2) ●●●-3137'],
    ['T. 2133-7240 F. 2133-7241', 'T. ●●●●-7240 F. ●●●●-7241'],
    ['내선 2133-7240', '내선 ●●●●-7240'],
    ['직통: 450-7114', '직통: ●●●-7114'],
    ['담당자: 2133-7240', '담당자: ●●●●-7240'],
    ['휴대폰 없음, 연락처 450-7114', '휴대폰 없음, 연락처 ●●●-7114'],
    // 전각 숫자·전각 줄표: 남기는 글자는 원래 글자 그대로
    ['전화 ２１３３－７２４０', '전화 ●●●●－７２４０'],
    // 직위·부서 뒤 괄호, 직위와 이름 바로 뒤
    ['권가온 팀장(2110-1360)', '권가온 팀장(●●●●-1360)'],
    ['이가온 과장 (2110-1420)', '이가온 과장 (●●●●-1420)'],
    ['이가온 (代)과장(2110-1260)', '이가온 (代)과장(●●●●-1260)'],
    ['자료 원문 필요시 문가온 사무관(2110-5026)에게 요청 바람', '자료 원문 필요시 문가온 사무관(●●●●-5026)에게 요청 바람'],
    ['대변인실(2156-9543∼48)', '대변인실(●●●●-9543∼48)'],
    ['국회사무처 회계과(788-2116 2416. 담당자 : 김가온)', '국회사무처 회계과(●●●-2116 2416. 담당자 : 김가온)'],
    ['홍보담당관 김가온 450-7070, 언론팀장 김가람 450-7271, 보도담당 김가을 450-7275', '홍보담당관 김가온 ●●●-7070, 언론팀장 김가람 ●●●-7271, 보도담당 김가을 ●●●-7275'],
    ['김가온 주무관 2133-7240', '김가온 주무관 ●●●●-7240'],
    // 앞 전화에 이어 적은 번호, 뒤가 "…으로 문의"
    ['※ 모사전송(FAX: 02-353-4701, 352-9129) 송신후 전화(02-355-8003, 352-6122)로 확인', '※ 모사전송(FAX: 02-●●●-4701, ●●●-9129) 송신후 전화(02-●●●-8003, ●●●-6122)로 확인'],
    ['청소과 (주간) ☎450-1375, (주말·야간) 450-1770', '청소과 (주간) ☎●●●-1375, (주말·야간) ●●●-1770'],
    ['세무2과 (☎02-450-7446,7448\\~9, 450-1491\\~3)', '세무2과 (☎02-●●●-7446,7448\\~9, ●●●-1491\\~3)'],
    ['전화 02-473-3119 /전송 471-2175', '전화 02-●●●-3119 /전송 ●●●-2175'],
    ['궁금한 점은 “731-8226으로 문의 하시면', '궁금한 점은 “●●●-8226으로 문의 하시면'],
    // 지역번호를 괄호로 적은 번호의 범위 꼬리: 엔진은 "-3" 때문에 번호를 통째로 놓친다
    ['TEL (02)2253-7521-3', 'TEL (02)●●●●-7521-3'],
    ['(02)2253-7521-3', '(02)●●●●-7521-3'],
    ['통계분석과(☎ [042] 481-2226, 2208)로 문의', '통계분석과(☎ [042] ●●●-2226, 2208)로 문의'],
    // 독립 검증이 찾은 놓침: 쉼표에 붙여 이어 적은 번호, 직위 + 이름 뒤 괄호, 쌍점 뒤 이름, 다른 줄표
    ['전화 450-7114,450-7115', '전화 ●●●-7114,●●●-7115'],
    ['담당자 김가온(450-7114)', '담당자 김가온(●●●-7114)'],
    ['총무과장 김가온(450-7114)', '총무과장 김가온(●●●-7114)'],
    ['담당자: 김가온 450-7114', '담당자: 김가온 ●●●-7114'],
    ['전화 2133–7240', '전화 ●●●●–7240'],
    ['전화: 2026-1234', '전화: ●●●●-1234'],
    ['☏ 2079-5640', '☏ ●●●●-5640'],
  ];
  it.each(phones)('%s', (text, want) => {
    const out = paths(text);
    for (const [name, got] of Object.entries(out)) expect(got, name).toBe(want);
  });

  // 표: 앞 칸이 이름표인 칸, 전화 열 (쪽 글에는 표가 없어 네 길에서 쪽 글을 뺀다)
  const tables: Array<[string, Record<string, string>]> = [
    ['| 작성자 | 서기관 임가온 |\n| 電話番號 | 503-9012 |', { '503-9012': '●●●-9012' }],
    ['| 연락처 | 2133-7240 |', { '2133-7240': '●●●●-7240' }],
    ['| 담당자 연락처 | 2133-7240 |', { '2133-7240': '●●●●-7240' }],
    ['<table>\n<tr><td>이가온</td></tr>\n<tr><td>☎ 2123-2226</td><td>주무관</td></tr>\n</table>', { '2123-2226': '●●●●-2226' }],
    ['<table>\n<tr><td>성명</td><td>김가온</td><td>전화번호</td><td>450-7114</td></tr>\n</table>', { '450-7114': '●●●-7114' }],
    ['<table>\n<tr><td>☏</td><td>2133-7240</td></tr>\n</table>', { '2133-7240': '●●●●-7240' }],
    ['| 이름 | 연락처 |\n| --- | --- |\n| 김가온 | 2133-7240 |\n| 김가람 | 450-7114 |', { '2133-7240': '●●●●-7240', '450-7114': '●●●-7114' }],
    ['<table>\n<tr><th>부서</th><th>성명</th><th>사무실 전화</th></tr>\n<tr><td>총무과</td><td>김가온</td><td>450-7114</td></tr>\n</table>', { '450-7114': '●●●-7114' }],
  ];
  it.each(tables)('표: %s', (md, masks) => {
    let want = md;
    for (const [raw, masked] of Object.entries(masks)) want = want.split(raw).join(masked);
    for (const [name, got] of Object.entries(paths(md, false))) expect(got, name).toBe(want);
  });

  it('걸림은 전화번호로 세고, 가린 꼴은 엔진 전화 가림처럼 국번만 가린다', () => {
    const text = '시설과장 :이가온☎460-2955 (대표 02-460-2900)';
    const r = redactForCloud(text, { rules });
    expect(r.hits.map((h) => [h.rule, text.slice(h.index, h.index + h.length), h.masked])).toEqual([['phone', '460-2955', '●●●-2955'], ['phone', '02-460-2900', '02-●●●-2900']]);
    // 가림 글자를 바꿔도 같은 꼴
    expect(redactText('전화 2133-7240', { rules, maskChar: '*' }).text).toBe('전화 ****-7240');
    // 전화 규칙을 고르지 않았으면 가리지 않는다
    expect(redactText('전화 2133-7240', { rules: ['rrn', 'address'] }).text).toBe('전화 2133-7240');
    expect(missedHits('전화 2133-7240', ['rrn', 'address'])).toEqual([]);
  });

  it('엔진이 이미 가린 사본에서도 같은 자리를 찾고, 다 가린 사본에는 남은 곳이 없다', () => {
    const md = '전화 02-473-3119 /전송 471-2175, 471-2176';
    const copy = engine(md, { rules }).text;
    expect(copy).toBe('전화 02-●●●-3119 /전송 471-2175, 471-2176');
    const hits = missedHits(copy, rules);
    expect(hits.map((h) => [h.rule, copy.slice(h.index, h.index + h.length), h.masked])).toEqual([['phone', '471-2175', '●●●-2175'], ['phone', '471-2176', '●●●-2176']]);
    let done = copy;
    for (const h of hits) done = done.slice(0, h.index) + h.masked + done.slice(h.index + h.length);
    expect(missedHits(done, rules)).toEqual([]);
    // 남은 곳 세기(redactText)도 같은 판정: 못 가린 사본은 남은 곳으로 센다
    expect(redactText(copy, { rules }).hits.map((h) => h.rule)).toEqual(['phone', 'phone']);
    expect(redactText(done, { rules }).hits).toEqual([]);
    // 띄어 적은 앞 전화를 엔진이 가린 꼴("02 ●●● 4701")도 앞 전화로 본다
    const spaced = engine('모사전송 (02 353 4701, 352-9129)', { rules }).text;
    expect(spaced).toBe('모사전송 (02 ●●● 4701, 352-9129)');
    expect(missedHits(spaced, rules).map((h) => h.masked)).toEqual(['●●●-9129']);
  });

  it('이름 규칙을 함께 켜 엔진이 이름을 가린 사본에서도 직위·이름 뒤의 번호를 찾는다', () => {
    const all = [...rules, 'name' as const];
    for (const [copy, masked] of [['담당: 김●● 주무관 2133-7240', '●●●●-7240'], ['홍보담당관 이●● 450-7070', '●●●-7070'], ['담당자 김●●(450-7114)', '●●●-7114'], ['담당자: ●●● 450-7114', '●●●-7114']]) {
      expect(missedHits(copy, all).map((h) => h.masked), copy).toEqual([masked]);
      expect(redactText(copy, { rules: all }).hits.map((h) => h.masked), copy).toEqual([masked]);
    }
  });

  it('앞서 가린 글과 상관없이 같은 글은 같은 결과다', () => {
    const table = '| 연락처 | 김가온 | 2133-7240 |';
    const fresh = redactText(table, { rules }).text;
    // 앞 전화 뒤에서 줄이 바뀐 글을 먼저 가려도 (정규식에 남은 자리 때문에 다음 글의 칸 경계를 건너뛰었다)
    redactText('전화 02-353-4701, (주말과 야간 포함)\n352-9129', { rules });
    expect(redactText(table, { rules }).text).toBe(fresh);
    expect(fresh).toBe(table);
  });

  it('답에 실려 온 가린 번호는 원래 번호로 되돌리고, 끝 4자리가 같은 두 번호는 되돌리지 않는다', () => {
    const source = '주거복지과장 :홍가온☎2133-7240, 대표 02-2133-7000';
    const sent = redactForCloud(source, { rules }).text;
    expect(sent).toBe('주거복지과장 :홍가온☎●●●●-7240, 대표 02-●●●●-7000');
    expect(restoreWith(maskTable(source), '담당 과장 연락처는 ●●●●-7240 이고 대표 번호는 02-●●●●-7000 입니다.')).toBe('담당 과장 연락처는 2133-7240 이고 대표 번호는 02-2133-7000 입니다.');
    const two = '과장 ☎2133-7240 팀장 ☎3146-7240';
    expect(restoreWith(maskTable(two), '과장 ●●●●-7240')).toBe('과장 ●●●●-7240');
  });
});

describe('꼴이 같은 다른 번호·범위는 가리지 않는다', () => {
  const others = [
    // 연도 범위
    '사업기간 2025-2026', '2025-2026년 추진 계획', '전화 상담 운영 2025-2026', '문의 접수 2025-2026', '종합계획(2023-2027)에 따라', '교수(1997-2009)', '위원회(2024-2026) 활동', '센터 운영 실적(2019-2024)',
    '전화 2025-2026 사업 안내', '연락처 변경 이력 2019-2024',
    // 문서·접수·사건·공고·고시 번호
    '총무과-1234', '시행 디지털보안인증단-2026-5447', '문서번호 2026-1234', '접수번호 2026-1234', '전화 접수번호 2026-1234', '사건 2026-1234', '문의: 사건번호 2026-1234', '공고 제2026-0041호', '고시 제2026-1234호',
    '제 0000-0000 호', '공고 2026-0042', '허가 2026-1234', '등록번호 1234-5678', '관리번호 2026-0012', '일련번호 0001-0002', '과제 2026-1234', '의안 2026-1234',
    // 법령·규격·모델·코드
    '법률 제2020-1234호', '조례 제1234-5678호', 'KS M 5000-2011', 'KS M 5000-3351', '모델 SM-1234-5678', '규격 3000-1500', 'ISBN 978-4-7989-1444-2', 'CLSID:BD9C32DE-3155-4691-8972', '코드 1234-5678',
    '형식 승인 2026-1234', 'Décret n° 2007-1257 du 21 août 2007', 'id=BOE-A-1980-5627',
    // 금액·수량·면적·쪽 범위
    '예산 1000-2000 만원', '참석 인원 1200-1500명', '단가 1000-2000원', '문의 건수 1200-1500건', '전화 상담 실적 1200-1500', '전화 상담 건수 1200-1500', '면적 1200-1500㎡', '100.6 (2016): 1238-1243.',
    'Transplantation. 2006;81(10):1373-1385.', '정원(1200-1500)', '구간(1000-2000)', '예산액(1000-2000)', '인원 1000-2000', '자료 전송 속도 1000-2000', '물품 교환 수량 1000-2000',
    '담당 업무 분장 1000-2000', '도로공사(1200-1500)', '결과(1000-2000)', '효과(1200-1500)',
    // 번지·우편번호·날짜·그 밖
    '자양동 680-63', '(우)133-0123 서울', '우: 133-0123', '납부번호 0611-2587', 'Free blocks: 307-1439', 'Please call 555-1234', '2026-1224 기준', '시행일 2026-0101', '좌석 1234-5678', '차량 1234-5678',
    '☎ 설치 연도 2019-2024', '전화 요금 1000-2000원', '팩스 수신 건수 1200-1500', '김가온(1234-5678)', '이용자(1000-2000)', '총무과 450-7114', '당직실 788-2600', '가온빌딩 450-7114',
    '김가온(2234-5678)', '이용자(2100-2350)', '정원(2200-2500)', '구간(2000-3000)',
    // 독립 검증이 찾은 과잉 꼴: 0·1 로 시작하는 수, 다른 번호의 이름, 세는 말, 낱말 속 "문의", 한 글자 이름표, 날짜·일련번호, 번호 매긴 목록
    '민원 상담 전화는 평일 0900-1800 운영한다.', '프로이트 박사(1856-1939)의 이론', '소결 온도 T: 1200-1500℃ 유지', '데이터센터(1000-2000)', '데이터센터(2000-3500)', '물품 교환 1000-2000',
    '○ 문의: 접수번호 2026-1234로 문의하시기 바랍니다.', '민원번호 2026-1234로 문의', '사건번호 2026-1234로 연락', '(홍길동, 010-1234-5678, 사번 2019-0123)', '전화 02-450-7114 / 접수 2026-1234',
    '02-450-7114, KS M 5000-2011', '010-1234-5678, 생년 1990-0101', '문의 전화 2000-3000통 예상', '문의 전화 2200-3500통 예상', '연구원 인건비 3000-4000만원', '연구원 인건비 3200-4500만원', '문의 2000-3000여 건',
    '문의 2300-3100여 건', '팩스 2200-2500장', '본문의 2000-2500자', '전문의 정원 3058-5058 조정안', '자문의견서 2026-0123', '설문의 표본 2100-3050', '담당 인원수 2000-3000', '주무관 성과급 2000-3000',
    '참고문헌: Wang F. Nature 2010;465:1033-1038.', '참고문헌: Wang F. Nature 2010;465:2033-2038.', '모터 5 HP 1750-3450 rpm', '모터 5 HP 2750-3450 rpm', '그림 3 f) 2200-2550', '문의 답변 2026-0312',
    '전화 민원 번호 2026-1234', '연락처 2026-0312 변경', '(01) 2026-0041 공고', '03) 2200-2550', '항목 (05) 3100-4050', '비상연락처 2026-1224', '전화번호부 2026-0101', '민원 문의 2026-0123',
  ];
  it(`전화가 아닌 꼴 ${others.length}개`, () => {
    expect(others.length).toBeGreaterThanOrEqual(60);
    // 어느 길에서도 지역번호 없는 전화로 걸리지 않는다 (엔진이 잡는 전화·주소·계좌 꼴은 그 규칙대로)
    const local = (hits: Array<{ rule: string; masked: string }>) => hits.filter((h) => h.rule === 'phone' && /^●+[-‐‑–−－]/.test(h.masked)).map((h) => h.masked);
    for (const text of others) {
      expect(localPhoneHits(text), text).toEqual([]);
      const copy = engine(text, { rules }).text;
      for (const hits of [redactForCloud(text, { rules }).hits, redactMarkdownCells(text, { rules, breaks: true }).hits, redactText(text, { rules }).hits, missedHits(text, rules), missedHits(copy, rules)]) expect(local(hits), text).toEqual([]);
    }
  });

  // 표의 수 범위·번호 열
  const tables = [
    '| 구간 | 요금 |\n| --- | --- |\n| 가 | 1000-2000 |\n| 나 | 3000-4000 |',
    '| 부서 | 전화 상담 건수 |\n| --- | --- |\n| 총무과 | 1200-1500 |',
    '| 성명 | 접수번호 |\n| --- | --- |\n| 김가온 | 2026-0123 |',
    '<table>\n<tr><td>청년사업담당관</td><td>최가온</td><td>2133-9495</td></tr>\n</table>',
    '<table>\n<tr><td>전화 요금</td><td>1000-2000</td></tr>\n</table>',
    '<table>\n<tr><td>연락처 변경 건수</td><td>1200-1500</td></tr>\n</table>',
    '<table>\n<tr><td>안료분</td><td>KS M 5000-2111</td></tr>\n</table>',
    '<table>\n<tr><th>노선</th><th>사업기간</th></tr>\n<tr><td>행복도시-홍익대입구</td><td>2020-2026</td></tr>\n</table>',
    // 통계 표의 빈 값 "-" 칸을 사이에 둔 두 수 (칸을 이어 본 줄에는 엔진 규칙만 건다)
    '| 접수 경로 | 2024 | 2025 | 2026 |\n| --- | --- | --- | --- |\n| 전화 | 3210 | - | 2984 |\n| 팩스 | 312 | - | 2024 |',
    '| 구분 | 가 | 나 | 다 |\n| --- | --- | --- | --- |\n| 김가온 주무관 | 2234 | - | 5678 |',
    // 앞 칸이 "전화" 여도 그 열의 머리가 세는 말이면 수다
    '| 접수 경로 | 처리 건수 |\n| --- | --- |\n| 전화 | 3210-4050 |\n| 팩스 | 2312-2500 |',
  ];
  it.each(tables)('표: %s', (md) => {
    for (const [name, got] of Object.entries(paths(md, false))) expect(got, name).toBe(md);
  });

  it('이름표가 다른 줄·다른 칸(이름표뿐인 앞 칸은 빼고)에 있으면 가리지 않는다', () => {
    for (const text of ['전화\n\n제 2133-7240', '문의 사항\n2133-7240', '| 전화 문의가 많은 민원 | 2133-7240 |', '| 연락처 | 김가온 | 2133-7240 |']) {
      expect(redactForCloud(text, { rules }).text, text).toBe(text);
    }
  });

  it('주소 뒤의 줄여 적은 동·호와 겹치면 주소 걸림 하나다', () => {
    const text = '가온시 한빛로 123 가온아파트 103-1512';
    const r = redactForCloud(`연락처 ${text}`, { rules });
    expect(r.hits.map((h) => h.rule)).toEqual(['address']);
    expect(r.text).toBe('연락처 가온시 ●●● ●●● ●●●●● ●●●●●●●●');
  });
});

describe('실제 파일 가리기: 지역번호 없는 전화', () => {
  let env: ReturnType<typeof setupEnv>;
  beforeAll(() => { env = setupEnv(); });
  const count = (r: { hits: Array<{ rule: string; count: number }> }) => r.hits.find((h) => h.rule === 'phone')?.count ?? 0;
  const DOC = '# 지원사업 추진계획\n\n주거복지과장 : 홍가온 ☎2133-7240 전세피해지원팀장 : 김가람 ☎7250\n\n문의: 주거복지과 (전화 02-2133-7200, 2133-7201)\n\n'
    + '| 구분 | 담당 | 연락처 |\n| --- | --- | --- |\n| 접수 | 김가온 | 2133-7244 |\n| 심사 | 이가람 | 2133-7245 |\n\n사업기간 2025-2026, 공고 제2026-0041호, 규격 KS M 5000-2011\n';
  const NUMBERS = ['2133-7240', '02-2133-7200', '2133-7201', '2133-7244', '2133-7245'];

  it('한글 사본: 미리 찾아보기와 사본이 같은 곳을 세고, 사본·첫 쪽 글에 번호가 남지 않는다', async () => {
    const dir = join(env.work, 'k40-hwpx');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '추진계획.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(DOC, {})));
    const pre = await call('redact', { path: src, dry_run: true });
    expect(count(pre)).toBe(NUMBERS.length);
    const r = await call('redact', { path: src, output_dir: join(dir, 'out') });
    expect(count(r)).toBe(NUMBERS.length);
    expect(r.residual).toBe(0);
    const out = await parse(readFileSync(r.output_path));
    if (!out.success) throw new Error(out.error);
    for (const n of NUMBERS) expect(out.markdown, n).not.toContain(n);
    for (const kept of ['●●●●-7240', '02-●●●●-7200', '●●●●-7201', '●●●●-7244', '☎7250', '2025-2026', '제2026-0041호', '5000-2011']) expect(out.markdown).toContain(kept);
    const zip = await JSZip.loadAsync(readFileSync(r.output_path));
    for (const f of Object.values(zip.files)) {
      if (f.dir || !/\.(xml|txt|hpf)$/i.test(f.name)) continue;
      const text = await f.async('string');
      for (const n of NUMBERS) expect(text, `${f.name}: ${n}`).not.toContain(n);
    }
    // 가린 사본을 다시 보면 걸리는 곳이 없다
    expect((await call('redact', { path: r.output_path, dry_run: true })).total).toBe(0);
  }, 120_000);

  it('한글 사본: 남길 글로 준 번호는 남기고 남긴 곳으로 센다', async () => {
    const dir = join(env.work, 'k40-keep');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '추진계획.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx(DOC, {})));
    const r = await call('redact', { path: src, output_dir: join(dir, 'out'), keep: ['2133-7244'] });
    const out = await parse(readFileSync(r.output_path));
    if (!out.success) throw new Error(out.error);
    expect(out.markdown).toContain('| 접수 | 김가온 | 2133-7244 |');
    expect(out.markdown).not.toContain('2133-7245');
    expect([count(r), r.kept, r.residual]).toEqual([NUMBERS.length - 1, 1, 0]);
  }, 120_000);

  it('한글 사본: 이름 규칙을 함께 켜도 미리 찾아보기와 사본이 같은 곳을 가린다', async () => {
    const dir = join(env.work, 'k40-name');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '담당자.hwpx');
    writeFileSync(src, Buffer.from(await markdownToHwpx('# 담당자 안내\n\n담당: 김가온 주무관 2133-7240\n\n홍보담당관 이가람 450-7070\n\n문의 총무과 ☎2133-7200\n', {})));
    const picked = ['name', 'phone'];
    const pre = await call('redact', { path: src, dry_run: true, rules: picked });
    const r = await call('redact', { path: src, output_dir: join(dir, 'out'), rules: picked });
    expect([count(pre), count(r), r.residual]).toEqual([3, 3, 0]);
    const out = await parse(readFileSync(r.output_path));
    if (!out.success) throw new Error(out.error);
    for (const n of ['2133-7240', '450-7070', '2133-7200']) expect(out.markdown, n).not.toContain(n);
  }, 120_000);

  it('글 파일의 가린 사본(.md)', async () => {
    const dir = join(env.work, 'k40-txt');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, '안내.txt');
    writeFileSync(src, '강북소방서 소방행정과\n전화 6949-0219 /전송 6949-0114\n사업기간 2025-2026\n');
    const r = await call('redact', { path: src, output_dir: join(dir, 'out') });
    const out = readFileSync(r.output_path, 'utf8');
    expect(out).toContain('전화 ●●●●-0219 /전송 ●●●●-0114');
    expect(out).toContain('2025-2026');
    expect([count(r), r.residual]).toEqual([2, 0]);
  }, 60_000);

  it.skipIf(!ocrModelsReady())('PDF 쪽 글', async () => {
    const pdf = await PDFDocument.create();
    const font = await pdf.embedFont(StandardFonts.Helvetica);
    const page = pdf.addPage([595, 842]);
    page.drawText('Housing support office', { x: 60, y: 780, size: 18, font });
    page.drawText('TEL 2133-7240', { x: 60, y: 700, size: 18, font });
    page.drawText('Project period 2025-2026', { x: 60, y: 620, size: 18, font });
    const dir = join(env.work, 'k40-pdf');
    mkdirSync(dir, { recursive: true });
    const src = join(dir, 'notice.pdf');
    writeFileSync(src, await pdf.save());
    const pre = await call('redact', { path: src, dry_run: true });
    expect(count(pre)).toBe(1);
    const r = await call('redact', { path: src, output_dir: join(dir, 'out') });
    expect([count(r), r.total, r.residual]).toEqual([1, 1, 0]);
    expect((await call('redact', { path: r.output_path, dry_run: true })).total).toBe(0);
  }, 180_000);
});
